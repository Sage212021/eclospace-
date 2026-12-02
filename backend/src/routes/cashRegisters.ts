import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { prisma } from "../lib/prisma.js";
import { requirePermission } from "../lib/permissions.js";
import { writeAuditLog } from "../lib/audit.js";

// Caisse secondaire (régie d'avance / petite caisse) — suivi simple du solde (D-091).
// La DG approvisionne la caisse ; des dépenses en sortent ; le solde =
// Σ approvisionnements − Σ dépenses (mouvements NON annulés et NON supprimés).
// Une correction se fait par ANNULATION LOGIQUE d'un mouvement (jamais de
// modification rétroactive d'un montant), consignée à l'audit. Réutilise le
// module de permission « finance » (consultation pour voir, saisie pour écrire,
// administration pour annuler un mouvement).

const fmt = new Intl.NumberFormat("fr-FR");

type MovementRow = { type: string; amount: unknown; cancelledAt: Date | null; deletedAt: Date | null };

// Solde d'une caisse = Σ approvisionnements − Σ dépenses sur les mouvements actifs.
function balanceOf(movements: MovementRow[]): number {
  let bal = 0;
  for (const m of movements) {
    if (m.cancelledAt || m.deletedAt) continue;
    const a = Number(m.amount);
    bal += m.type === "approvisionnement" ? a : -a;
  }
  return Math.round(bal * 100) / 100;
}

export default async function cashRegisterRoutes(fastify: FastifyInstance) {
  // Liste des caisses (actives) avec leur solde courant.
  fastify.get("/api/v1/cash-registers", { preHandler: requirePermission("finance", "consultation") }, async (_request, reply) => {
    const registers = await prisma.cashRegister.findMany({
      where: { deletedAt: null, active: true },
      orderBy: { createdAt: "asc" },
      include: { movements: { where: { deletedAt: null }, select: { type: true, amount: true, cancelledAt: true, deletedAt: true } } },
    });
    return reply.send(
      registers.map((r) => ({
        id: r.id,
        code: r.code,
        name: r.name,
        currency: r.currency,
        balance: balanceOf(r.movements),
        movements_count: r.movements.filter((m) => !m.cancelledAt).length,
      })),
    );
  });

  // Historique des mouvements d'une caisse, du plus récent au plus ancien, avec le
  // solde courant et, pour chaque ligne (hors annulée), le solde après ce mouvement.
  fastify.get("/api/v1/cash-registers/:id/movements", { preHandler: requirePermission("finance", "consultation") }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const register = await prisma.cashRegister.findFirst({ where: { id, deletedAt: null } });
    if (!register) return reply.code(404).send({ code: "not_found", message: "Caisse introuvable." });
    const movements = await prisma.cashMovement.findMany({
      where: { cashRegisterId: id, deletedAt: null },
      orderBy: [{ occurredAt: "asc" }, { createdAt: "asc" }],
    });
    // Solde cumulé en remontant du plus ancien au plus récent (mouvements annulés
    // ignorés dans le cumul).
    let running = 0;
    const withRunning = movements.map((m) => {
      const a = Number(m.amount);
      if (!m.cancelledAt) running = Math.round((running + (m.type === "approvisionnement" ? a : -a)) * 100) / 100;
      return {
        id: m.id,
        type: m.type,
        amount: a,
        label: m.label,
        source: m.source,
        occurred_at: m.occurredAt,
        cancelled_at: m.cancelledAt,
        cancel_reason: m.cancelReason,
        created_by_name: m.createdByName,
        balance_after: m.cancelledAt ? null : running,
      };
    });
    return reply.send({
      id: register.id,
      code: register.code,
      name: register.name,
      currency: register.currency,
      balance: running,
      // Du plus récent au plus ancien pour l'affichage.
      movements: withRunning.reverse(),
    });
  });

  // Enregistrer un mouvement : approvisionnement (entrée) ou dépense (sortie).
  fastify.post("/api/v1/cash-registers/:id/movements", { preHandler: requirePermission("finance", "saisie") }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const parsed = z
      .object({
        type: z.enum(["approvisionnement", "depense"]),
        amount: z.number().positive(),
        label: z.string().trim().min(1).max(200),
        source: z.string().trim().max(120).optional(),
        occurred_at: z.string().datetime().optional(),
      })
      .safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ code: "validation_error", message: "Mouvement invalide : type, montant (> 0) et libellé sont requis." });

    const register = await prisma.cashRegister.findFirst({
      where: { id, deletedAt: null, active: true },
      include: { movements: { where: { deletedAt: null }, select: { type: true, amount: true, cancelledAt: true, deletedAt: true } } },
    });
    if (!register) return reply.code(404).send({ code: "not_found", message: "Caisse introuvable." });

    const amount = Math.round(parsed.data.amount * 100) / 100;
    const current = balanceOf(register.movements);
    // Une dépense ne peut pas rendre la caisse négative : erreur explicite.
    if (parsed.data.type === "depense" && amount > current) {
      return reply.code(409).send({
        code: "insufficient_balance",
        message: `Solde insuffisant : dépense de ${fmt.format(amount)} pour un solde de ${fmt.format(current)} ${register.currency}. Approvisionnez la caisse d'abord.`,
      });
    }

    const occurredAt = parsed.data.occurred_at ? new Date(parsed.data.occurred_at) : new Date();
    const movement = await prisma.cashMovement.create({
      data: {
        cashRegisterId: id,
        type: parsed.data.type,
        amount,
        label: parsed.data.label.trim(),
        source: parsed.data.type === "approvisionnement" ? (parsed.data.source?.trim() || "Direction générale") : parsed.data.source?.trim() || null,
        occurredAt,
        createdBy: request.user!.id,
        createdByName: request.user!.username,
      },
    });
    await writeAuditLog({
      userId: request.user!.id,
      action: "create",
      entityType: "cash_movement",
      entityId: movement.id,
      newValues: { register: register.code, type: movement.type, amount, label: movement.label },
      ipAddress: request.ip,
    });
    const newBalance = parsed.data.type === "approvisionnement" ? Math.round((current + amount) * 100) / 100 : Math.round((current - amount) * 100) / 100;
    return reply.code(201).send({ id: movement.id, balance: newBalance });
  });

  // Annuler (logiquement) un mouvement — correction. Le mouvement sort du solde,
  // avec motif obligatoire. Réservé à l'administration Finance (ou la DG).
  fastify.post("/api/v1/cash-registers/:id/movements/:movementId/cancel", { preHandler: requirePermission("finance", "administration") }, async (request, reply) => {
    const { id, movementId } = request.params as { id: string; movementId: string };
    const parsed = z.object({ reason: z.string().trim().min(3).max(300) }).safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ code: "validation_error", message: "Un motif d'annulation (3 caractères minimum) est requis." });
    const movement = await prisma.cashMovement.findFirst({ where: { id: movementId, cashRegisterId: id, deletedAt: null } });
    if (!movement) return reply.code(404).send({ code: "not_found", message: "Mouvement introuvable." });
    if (movement.cancelledAt) return reply.code(409).send({ code: "already_cancelled", message: "Ce mouvement est déjà annulé." });
    await prisma.cashMovement.update({
      where: { id: movementId },
      data: { cancelledAt: new Date(), cancelledBy: request.user!.id, cancelReason: parsed.data.reason.trim() },
    });
    await writeAuditLog({
      userId: request.user!.id,
      action: "status_change",
      entityType: "cash_movement",
      entityId: movementId,
      oldValues: { cancelled: false },
      newValues: { cancelled: true, reason: parsed.data.reason.trim() },
      ipAddress: request.ip,
    });
    return reply.send({ ok: true });
  });
}
