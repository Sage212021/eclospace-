import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";
import { extractSessionCookie, createUserWithRole } from "./helpers.js";
import { runCourrierRelances } from "../src/lib/courrierRelances.js";

// ════════════════════════════════════════════════════════════════════════════
// MODULE COURRIER — Lot 2 « Pilotage & validation » (D-124).
// Couvre : critère de recette n°8 (prolongation = motif + approbation habilitée),
// circuits de validation CONFIGURABLES (bloquent l'expédition sans les validations
// requises), relances/escalades automatiques avec anti-doublon, statistiques.
// ════════════════════════════════════════════════════════════════════════════

const PWD = "Courrier2#2026";
const rnd = () => Math.random().toString(36).slice(2, 7);

async function login(app: FastifyInstance, username: string, password: string): Promise<string> {
  const r = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { username, password } });
  if (r.statusCode !== 200) throw new Error(`login ${username} → ${r.statusCode}`);
  return extractSessionCookie(r.cookies.map((c) => `${c.name}=${c.value}`));
}

describe("Module Courrier — Lot 2 (pilotage & validation)", () => {
  let app: FastifyInstance;
  const s = rnd();
  let bureauCookie: string;
  let dgCookie: string;
  let dirCookie: string;
  let bureauId: string;
  let dgId: string;
  let dirId: string;
  const createdCourriers: string[] = [];

  beforeAll(async () => {
    app = await buildApp();
    bureauId = (await createUserWithRole(`c2_bureau_${s}`, "ASSISTANT_EDITORIAL", PWD)).id;
    dgId = (await createUserWithRole(`c2_dg_${s}`, "DIR_GENERAL", PWD)).id;
    dirId = (await createUserWithRole(`c2_dir_${s}`, "RESP_FINANCE", PWD)).id;
    bureauCookie = await login(app, `c2_bureau_${s}`, PWD);
    dgCookie = await login(app, `c2_dg_${s}`, PWD);
    dirCookie = await login(app, `c2_dir_${s}`, PWD);
  });

  afterAll(async () => {
    // Restaurer l'absence de configuration (circuit vide, gouvernance par défaut).
    await prisma.setting.deleteMany({ where: { key: { in: ["courrier_validation_circuits", "courrier_governance"] } } }).catch(() => {});
    const ids = createdCourriers;
    await prisma.courrierAlert.deleteMany({ where: { courrierId: { in: ids } } }).catch(() => {});
    await prisma.courrierAffectation.deleteMany({ where: { courrierId: { in: ids } } }).catch(() => {});
    await prisma.courrierValidation.deleteMany({ where: { courrierId: { in: ids } } }).catch(() => {});
    await prisma.courrierPreuve.deleteMany({ where: { courrierId: { in: ids } } }).catch(() => {});
    await prisma.courrierMouvement.deleteMany({ where: { courrierId: { in: ids } } }).catch(() => {});
    await prisma.courrier.deleteMany({ where: { id: { in: ids } } }).catch(() => {});
    for (const u of [`c2_bureau_${s}`, `c2_dg_${s}`, `c2_dir_${s}`]) {
      const user = await prisma.user.findUnique({ where: { username: u } });
      if (user) {
        await prisma.notification.deleteMany({ where: { userId: user.id } }).catch(() => {});
        await prisma.userRole.deleteMany({ where: { userId: user.id } });
        await prisma.auditLog.deleteMany({ where: { userId: user.id } }).catch(() => {});
        await prisma.user.delete({ where: { id: user.id } }).catch(() => {});
      }
    }
    await app.close();
    await prisma.$disconnect();
  });

  async function create(cookie: string, body: Record<string, unknown>) {
    const r = await app.inject({ method: "POST", url: "/api/v1/courrier", headers: { cookie }, payload: body });
    if (r.statusCode === 201) createdCourriers.push((r.json() as { id: string }).id);
    return r;
  }

  // ─── Critère 8 : prolongation = motif + approbation habilitée ────────────────
  it("8) une prolongation d'échéance exige un motif ET une approbation habilitée", async () => {
    const c = await create(bureauCookie, { sens: "arrivee", objet: `À traiter ${s}` });
    const id = (c.json() as { id: string }).id;
    await app.inject({ method: "POST", url: `/api/v1/courrier/${id}/enregistrer`, headers: { cookie: bureauCookie }, payload: {} });
    const aff = await app.inject({ method: "POST", url: `/api/v1/courrier/${id}/affectation`, headers: { cookie: bureauCookie }, payload: { cibles: [{ user_id: dirId, role: "principal", echeance: "2026-12-20" }] } });
    const affId = (aff.json() as { affectations: { id: string; role: string }[] }).affectations.find((a) => a.role === "principal")!.id;

    // Sans motif → refusé.
    const noMotif = await app.inject({ method: "POST", url: `/api/v1/courrier/${id}/affectation/${affId}/prolongation`, headers: { cookie: bureauCookie }, payload: { nouvelle_echeance: "2026-12-30" } });
    expect(noMotif.statusCode).toBe(400);
    // Par une direction NON habilitée (saisie seule, pas validation) → 403.
    const notAllowed = await app.inject({ method: "POST", url: `/api/v1/courrier/${id}/affectation/${affId}/prolongation`, headers: { cookie: dirCookie }, payload: { nouvelle_echeance: "2026-12-30", motif: "Dossier volumineux" } });
    expect(notAllowed.statusCode).toBe(403);
    // Échéance non postérieure → refusé.
    const notLater = await app.inject({ method: "POST", url: `/api/v1/courrier/${id}/affectation/${affId}/prolongation`, headers: { cookie: bureauCookie }, payload: { nouvelle_echeance: "2026-12-10", motif: "x" } });
    expect(notLater.statusCode).toBe(400);
    // Habilité + motif + échéance postérieure → OK.
    const ok = await app.inject({ method: "POST", url: `/api/v1/courrier/${id}/affectation/${affId}/prolongation`, headers: { cookie: bureauCookie }, payload: { nouvelle_echeance: "2026-12-30", motif: "Pièces complémentaires attendues" } });
    expect(ok.statusCode).toBe(200);
    const after = await prisma.courrierAffectation.findUniqueOrThrow({ where: { id: affId } });
    expect(after.prolongationCount).toBe(1);
    expect(after.prolongationMotif).toBe("Pièces complémentaires attendues");
    expect(after.echeanceInitiale?.toISOString().slice(0, 10)).toBe("2026-12-20");
    expect(after.echeance?.toISOString().slice(0, 10)).toBe("2026-12-30");
  });

  // ─── Circuits de validation CONFIGURABLES ────────────────────────────────────
  it("bloque l'expédition tant que les validations du circuit configuré ne sont pas faites", async () => {
    // Configurer : un départ NORMAL exige l'étape « Validation DG ».
    const put = await app.inject({
      method: "PUT",
      url: "/api/v1/courrier/parametres/circuits",
      headers: { cookie: dgCookie },
      payload: { depart: { normal: [{ etape: "Validation DG" }], confidentiel: [{ etape: "Validation DG" }], secret: [{ etape: "Validation DG" }] }, interne: { normal: [], confidentiel: [], secret: [] } },
    });
    expect(put.statusCode).toBe(200);

    const c = await create(dirCookie, { sens: "depart", objet: `Lettre officielle ${s}` });
    const id = (c.json() as { id: string }).id;
    await app.inject({ method: "POST", url: `/api/v1/courrier/${id}/statut`, headers: { cookie: bureauCookie }, payload: { statut: "soumis" } });
    await app.inject({ method: "POST", url: `/api/v1/courrier/${id}/statut`, headers: { cookie: bureauCookie }, payload: { statut: "en_validation" } });
    // Une validation d'une AUTRE étape fait avancer à « à signer » mais ne satisfait pas le circuit.
    await app.inject({ method: "POST", url: `/api/v1/courrier/${id}/validation`, headers: { cookie: dgCookie }, payload: { etape: "Revue interne", decision: "approuve" } });
    const blocked = await app.inject({ method: "POST", url: `/api/v1/courrier/${id}/statut`, headers: { cookie: bureauCookie }, payload: { statut: "pret_a_expedier" } });
    expect(blocked.statusCode).toBe(409);
    expect((blocked.json() as { message: string }).message).toContain("Validation DG");
    // Ajouter l'étape requise → l'expédition est débloquée.
    await app.inject({ method: "POST", url: `/api/v1/courrier/${id}/validation`, headers: { cookie: dgCookie }, payload: { etape: "Validation DG", decision: "approuve" } });
    const okNow = await app.inject({ method: "POST", url: `/api/v1/courrier/${id}/statut`, headers: { cookie: bureauCookie }, payload: { statut: "pret_a_expedier" } });
    expect(okNow.statusCode).toBe(200);

    // Le détail expose le circuit requis avec l'état « fait ».
    const detail = await app.inject({ method: "GET", url: `/api/v1/courrier/${id}`, headers: { cookie: bureauCookie } });
    const circuit = (detail.json() as { circuit_requis: { etape: string; fait: boolean }[] }).circuit_requis;
    expect(circuit.find((x) => x.etape === "Validation DG")?.fait).toBe(true);

    // Remettre un circuit VIDE pour ne pas bloquer l'expédition des autres tests
    // (le socle Lot 1 n'impose aucun circuit par défaut).
    await app.inject({ method: "PUT", url: "/api/v1/courrier/parametres/circuits", headers: { cookie: dgCookie }, payload: { depart: { normal: [], confidentiel: [], secret: [] }, interne: { normal: [], confidentiel: [], secret: [] } } });
  });

  // ─── Relances / anti-doublon ──────────────────────────────────────────────────
  it("relance automatiquement un courrier en retard, une seule fois par fenêtre (anti-doublon)", async () => {
    const c = await create(bureauCookie, { sens: "arrivee", objet: `Retard ${s}` });
    const id = (c.json() as { id: string }).id;
    await app.inject({ method: "POST", url: `/api/v1/courrier/${id}/enregistrer`, headers: { cookie: bureauCookie }, payload: {} });
    // Échéance dépassée pour le responsable.
    await app.inject({ method: "POST", url: `/api/v1/courrier/${id}/affectation`, headers: { cookie: bureauCookie }, payload: { cibles: [{ user_id: dirId, role: "principal", echeance: "2026-12-01" }] } });

    const before = await prisma.notification.count({ where: { userId: dirId, entityType: "courrier", entityId: id } });
    const r1 = await runCourrierRelances(new Date("2026-12-16T09:00:00Z"));
    expect(r1.sent).toBeGreaterThanOrEqual(1);
    const mid = await prisma.notification.count({ where: { userId: dirId, entityType: "courrier", entityId: id } });
    expect(mid).toBeGreaterThan(before);
    // Deuxième passage le même jour : aucune relance en double pour cette fenêtre.
    const r2 = await runCourrierRelances(new Date("2026-12-16T10:00:00Z"));
    const after = await prisma.notification.count({ where: { userId: dirId, entityType: "courrier", entityId: id } });
    expect(after).toBe(mid);
    expect(r2.sent).toBe(0);
    // Un enregistrement d'alerte anti-doublon existe.
    const alerts = await prisma.courrierAlert.count({ where: { courrierId: id } });
    expect(alerts).toBeGreaterThanOrEqual(1);
  });

  // ─── Statistiques ─────────────────────────────────────────────────────────────
  it("fournit des statistiques structurées (tableau de bord DG) + export journalisé", async () => {
    const res = await app.inject({ method: "GET", url: "/api/v1/courrier/statistiques", headers: { cookie: dgCookie } });
    expect(res.statusCode).toBe(200);
    const st = res.json() as Record<string, unknown>;
    expect(st).toHaveProperty("par_sens");
    expect(st).toHaveProperty("delai_moyen_traitement_jours");
    expect(st).toHaveProperty("decharges_attendues");
    const before = await prisma.auditLog.count({ where: { action: "export", entityType: "courrier_statistiques" } });
    await app.inject({ method: "GET", url: "/api/v1/courrier/statistiques?export=1", headers: { cookie: dgCookie } });
    const after = await prisma.auditLog.count({ where: { action: "export", entityType: "courrier_statistiques" } });
    expect(after).toBe(before + 1);
  });

  // ─── Paramètres de gouvernance ──────────────────────────────────────────────
  it("expose et met à jour les paramètres de gouvernance (administration)", async () => {
    const get = await app.inject({ method: "GET", url: "/api/v1/courrier/parametres", headers: { cookie: dgCookie } });
    expect(get.statusCode).toBe(200);
    expect((get.json() as { governance: { escaladeApresJours: number } }).governance.escaladeApresJours).toBeGreaterThan(0);
    // Une direction (pas administration) ne peut pas modifier.
    const forbidden = await app.inject({ method: "PUT", url: "/api/v1/courrier/parametres/gouvernance", headers: { cookie: dirCookie }, payload: { escaladeApresJours: 10 } });
    expect(forbidden.statusCode).toBe(403);
    const ok = await app.inject({ method: "PUT", url: "/api/v1/courrier/parametres/gouvernance", headers: { cookie: dgCookie }, payload: { escaladeApresJours: 10 } });
    expect(ok.statusCode).toBe(200);
    expect((ok.json() as { escaladeApresJours: number }).escaladeApresJours).toBe(10);
  });
});
