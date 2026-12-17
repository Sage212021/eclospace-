import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  CourrierSens,
  CourrierConfidentialite,
  CourrierPriorite,
  AffectationRole,
  MouvementType,
  PreuveType,
  CourrierValidationDecision,
  type CourrierStatut,
} from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { requirePermission } from "../lib/permissions.js";
import { writeAuditLog } from "../lib/audit.js";
import { nextCourrierNumber, serieForSens } from "../lib/courrierNumber.js";
import { notifyRole, notifyUsers } from "../lib/notify.js";
import {
  buildCourrierCtx,
  canViewContent,
  inScope,
  scopeWhere,
  type CourrierAccessView,
  type CourrierCtx,
} from "../lib/courrierAccess.js";
import {
  getCourrierGovernance,
  setCourrierGovernance,
  getCourrierCircuits,
  setCourrierCircuits,
  requiredStepsFor,
  DEFAULT_GOVERNANCE,
  DEFAULT_CIRCUITS,
  type CourrierCircuits,
} from "../lib/courrierSettings.js";
import { getCourrierTemplates, setCourrierTemplates, type CourrierTemplate } from "../lib/courrierTemplates.js";
import { reindexCourrier, extractDocumentText } from "../lib/courrierSearch.js";
import { storeFile, readStoredFile } from "../lib/storage.js";

// ════════════════════════════════════════════════════════════════════════════
// MODULE COURRIER — Bureau d'ordre / Service de courrier (Lot 1 « Socle », D-123).
// Spécification : docs/07_Module_Courrier.md. Traçabilité complète du courrier
// (arrivée / départ / interne) : enregistrement officiel + numéro légal immuable,
// embranchement vers les directions (un seul responsable principal), remises
// horodatées avec identité du déposant, preuves de décharge, validation/signature,
// dossiers de correspondance, suppléances datées. Confidentialité contrôlée au
// serveur (lib/courrierAccess). Toute écriture est journalisée (AuditLog).
// ════════════════════════════════════════════════════════════════════════════

const BUREAU_ROLE = "RESP_RH"; // Guichet unique = RH (D-127, remplace le Secrétariat éditorial)
const DG_ROLE = "DIR_GENERAL";

// ─── Machine à états (transitions contrôlées, docs/07 §4) ─────────────────────
// enregistrer / affectation / preuve avancent eux-mêmes certains statuts ; le
// reste (traiter, expédier, clore, suspendre, annuler) passe par POST /:id/statut.
const FLOW: Record<"arrivee" | "depart" | "interne", Partial<Record<CourrierStatut, CourrierStatut[]>>> = {
  arrivee: {
    recu: ["enregistre", "annule"],
    enregistre: ["affecte", "en_traitement", "traite", "suspendu", "annule"],
    affecte: ["en_traitement", "en_attente_contribution", "reponse_a_preparer", "traite", "suspendu", "annule"],
    en_traitement: ["en_attente_contribution", "reponse_a_preparer", "traite", "suspendu", "annule"],
    en_attente_contribution: ["en_traitement", "reponse_a_preparer", "traite", "suspendu", "annule"],
    reponse_a_preparer: ["en_traitement", "traite", "suspendu", "annule"],
    traite: ["clos", "suspendu", "annule"],
    suspendu: ["en_traitement", "traite", "clos", "annule"],
  },
  depart: {
    brouillon: ["soumis", "annule"],
    soumis: ["a_corriger", "en_validation", "suspendu", "annule"],
    a_corriger: ["soumis", "annule"],
    en_validation: ["a_signer", "a_corriger", "suspendu", "annule"],
    a_signer: ["pret_a_expedier", "a_corriger", "annule"],
    pret_a_expedier: ["expedie", "annule"],
    expedie: ["decharge", "clos"],
    decharge: ["clos"],
    suspendu: ["soumis", "en_validation", "clos", "annule"],
  },
  interne: {
    brouillon: ["enregistre", "soumis", "annule"],
    soumis: ["enregistre", "a_corriger", "annule"],
    a_corriger: ["soumis", "annule"],
    enregistre: ["affecte", "en_traitement", "traite", "suspendu", "annule"],
    affecte: ["en_traitement", "traite", "suspendu", "annule"],
    en_traitement: ["traite", "suspendu", "annule"],
    traite: ["clos", "annule"],
    suspendu: ["en_traitement", "traite", "clos", "annule"],
  },
};

function canTransition(sens: CourrierSens, from: CourrierStatut, to: CourrierStatut): boolean {
  return (FLOW[sens][from] ?? []).includes(to);
}

function toAccessView(c: {
  createdBy: string | null;
  serviceEmetteurId: string | null;
  confidentialite: CourrierConfidentialite;
  affectations: { userId: string | null; directionId: string | null }[];
}): CourrierAccessView {
  return {
    createdBy: c.createdBy,
    serviceEmetteurId: c.serviceEmetteurId,
    confidentialite: c.confidentialite,
    affectations: c.affectations.map((a) => ({ userId: a.userId, directionId: a.directionId })),
  };
}

// Résout des identifiants d'utilisateurs en { nom, pôle } (traçabilité « qui a fait quoi »).
async function resolveActors(ids: (string | null | undefined)[]) {
  const uniq = [...new Set(ids.filter((x): x is string => !!x))];
  const map = new Map<string, { name: string; dept: string | null }>();
  if (uniq.length === 0) return map;
  const users = await prisma.user.findMany({
    where: { id: { in: uniq } },
    select: {
      id: true,
      username: true,
      employee: { select: { firstName: true, lastName: true, department: { select: { name: true } } } },
    },
  });
  for (const u of users) {
    const name = u.employee ? `${u.employee.firstName} ${u.employee.lastName}`.trim() : u.username;
    map.set(u.id, { name: name || u.username, dept: u.employee?.department?.name ?? null });
  }
  return map;
}

const courrierInclude = {
  affectations: { where: { deletedAt: null } },
  mouvements: { orderBy: { survenuLe: "asc" } },
  preuves: { orderBy: { createdAt: "asc" } },
  validations: { orderBy: { decideLe: "asc" } },
  dossier: { select: { id: true, numero: true, intitule: true } },
} as const;

type CourrierFull = Awaited<ReturnType<typeof loadCourrier>>;
async function loadCourrier(id: string) {
  return prisma.courrier.findFirst({ where: { id, deletedAt: null }, include: courrierInclude });
}

// Sérialisation masquée selon la confidentialité : hors habilitation, on ne
// renvoie QUE les métadonnées de registre (jamais l'objet, le correspondant ni
// les pièces) — critères de recette n°4, 5, 13.
function serialize(c: NonNullable<CourrierFull>, ctx: CourrierCtx, actors?: Map<string, { name: string; dept: string | null }>) {
  const view = toAccessView(c);
  const visible = canViewContent(view, ctx);
  const base = {
    id: c.id,
    numero: c.numero,
    ref_provisoire: c.refProvisoire,
    sens: c.sens,
    priorite: c.priorite,
    confidentialite: c.confidentialite,
    statut: c.statut,
    dossier: c.dossier ? { id: c.dossier.id, numero: c.dossier.numero, intitule: c.dossier.intitule } : null,
    service_emetteur_id: c.serviceEmetteurId,
    canal: c.canal,
    recu_le: c.recuLe,
    depose_le: c.deposeLe,
    envoye_le: c.envoyeLe,
    cloture_le: c.clotureLe,
    archive_le: c.archiveLe,
    created_at: c.createdAt,
    content_visible: visible,
  };
  if (!visible) {
    return { ...base, objet: "🔒 Contenu protégé", correspondant: null, masque: true as const };
  }
  return {
    ...base,
    objet: c.objet,
    corps: c.corps,
    categorie_interne: c.categorieInterne,
    date_effet: c.dateEffet,
    date_limite: c.dateLimite,
    resultat_cloture: c.resultatCloture,
    motif: c.motif,
    correspondant: {
      partner_id: c.correspondantPartnerId,
      nom: c.correspondantNom,
      structure: c.correspondantStructure,
      type: c.correspondantType,
      contact: c.correspondantContact,
    },
    affectations: c.affectations.map((a) => ({
      id: a.id,
      direction_id: a.directionId,
      user_id: a.userId,
      user_nom: a.userId ? actors?.get(a.userId)?.name ?? null : null,
      role: a.role,
      consigne: a.consigne,
      echeance: a.echeance,
      contribution_statut: a.contributionStatut,
      affecte_le: a.affecteLe,
      accuse_le: a.accuseLe,
      accuse_type: a.accuseType,
    })),
    mouvements: c.mouvements.map((m) => ({
      id: m.id,
      type: m.type,
      survenu_le: m.survenuLe,
      agent_nom: m.auteurUserId ? actors?.get(m.auteurUserId)?.name ?? null : null,
      deposant_nom: m.deposantNom,
      deposant_qualite: m.deposantQualite,
      deposant_structure: m.deposantStructure,
      deposant_contact: m.deposantContact,
      destinataire: m.destinataire,
      mode_remise: m.modeRemise,
      reference: m.reference,
    })),
    preuves: c.preuves.map((p) => ({
      id: p.id,
      type: p.type,
      document_id: p.documentId,
      enregistree_sans_scan: p.enregistreeSansScan,
      recue_le: p.recueLe,
      deposant_nom: p.deposantNom,
      reference: p.reference,
    })),
    validations: c.validations.map((v) => ({
      id: v.id,
      etape: v.etape,
      validateur_nom: v.validateurUserId ? actors?.get(v.validateurUserId)?.name ?? null : null,
      decision: v.decision,
      commentaire: v.commentaire,
      decide_le: v.decideLe,
      signataire_nom: v.signataireUserId ? actors?.get(v.signataireUserId)?.name ?? null : null,
      invalidee_le: v.invalideeLe,
      invalidee_motif: v.invalideeMotif,
    })),
  };
}

const correspondantSchema = z.object({
  partner_id: z.string().uuid().optional(),
  nom: z.string().max(200).optional(),
  structure: z.string().max(200).optional(),
  type: z.string().max(60).optional(),
  contact: z.string().max(200).optional(),
});

const CATEGORIE_INTERNE = ["note_service", "circulaire", "transmission", "information"] as const;

const createSchema = z.object({
  sens: z.nativeEnum(CourrierSens),
  objet: z.string().min(1).max(500),
  confidentialite: z.nativeEnum(CourrierConfidentialite).default("normal"),
  priorite: z.nativeEnum(CourrierPriorite).default("normale"),
  correspondant: correspondantSchema.optional(),
  service_emetteur_id: z.string().uuid().optional(),
  dossier_id: z.string().uuid().optional(),
  canal: z.string().max(60).optional(),
  recu_le: z.string().min(4).optional(), // ISO (date + heure)
  // Communication interne (Lot 3) : type, corps rédigé, dates d'effet/limite.
  categorie_interne: z.enum(CATEGORIE_INTERNE).optional(),
  corps: z.string().max(8000).optional(),
  date_effet: z.string().min(4).optional(),
  date_limite: z.string().min(4).optional(),
});

export default async function courrierRoutes(fastify: FastifyInstance) {
  // ─── Données du formulaire (départements, dossiers ouverts, correspondants) ──
  fastify.get("/api/v1/courrier/form/context", { preHandler: requirePermission("courrier", "consultation") }, async (request, reply) => {
    const ctx = await buildCourrierCtx(request.user!);
    const [departments, dossiers, partners] = await Promise.all([
      prisma.department.findMany({ where: { deletedAt: null, isActive: true }, orderBy: { name: "asc" }, select: { id: true, code: true, name: true } }),
      prisma.correspondanceDossier.findMany({ where: { deletedAt: null, statutGlobal: "ouvert" }, orderBy: { ouvertLe: "desc" }, take: 200, select: { id: true, numero: true, intitule: true } }),
      prisma.partner.findMany({ where: { deletedAt: null }, orderBy: [{ lastName: "asc" }, { firstName: "asc" }], take: 500, select: { id: true, firstName: true, lastName: true, penName: true, category: true } }),
    ]);
    return reply.send({
      my_department_id: ctx.departmentId,
      is_bureau: ctx.isBureau,
      is_dg: ctx.isDG,
      can_validate: ctx.canValidate,
      departments,
      dossiers,
      partners: partners.map((p) => ({ id: p.id, nom: `${p.firstName} ${p.lastName}`.trim(), pen_name: p.penName, category: p.category })),
    });
  });

  // ─── Créer un projet / brouillon (toutes directions) ─────────────────────────
  // Un courrier naît SANS numéro officiel : arrivée = « reçu », départ/interne =
  // « brouillon ». Le numéro est attribué plus tard par le bureau d'ordre
  // (POST /:id/enregistrer) — critère de recette n°1 (une direction seule ne peut
  // pas s'auto-attribuer un numéro officiel : elle n'a pas courrier:validation).
  fastify.post("/api/v1/courrier", { preHandler: requirePermission("courrier", "saisie") }, async (request, reply) => {
    const parsed = createSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ code: "invalid_body", message: "Formulaire incomplet.", details: parsed.error.flatten() });
    const b = parsed.data;
    const me = request.user!.id;
    const statut: CourrierStatut = b.sens === "arrivee" ? "recu" : "brouillon";
    const refProvisoire = `PROV-${new Date().getFullYear()}-${Math.random().toString(36).slice(2, 7).toUpperCase()}`;

    const created = await prisma.courrier.create({
      data: {
        sens: b.sens,
        objet: b.objet,
        confidentialite: b.confidentialite,
        priorite: b.priorite,
        statut,
        refProvisoire,
        correspondantPartnerId: b.correspondant?.partner_id ?? null,
        correspondantNom: b.correspondant?.nom ?? null,
        correspondantStructure: b.correspondant?.structure ?? null,
        correspondantType: b.correspondant?.type ?? null,
        correspondantContact: b.correspondant?.contact ?? null,
        serviceEmetteurId: b.service_emetteur_id ?? null,
        dossierId: b.dossier_id ?? null,
        canal: b.canal ?? null,
        recuLe: b.sens === "arrivee" ? (b.recu_le ? new Date(b.recu_le) : new Date()) : null,
        categorieInterne: b.sens === "interne" ? b.categorie_interne ?? null : null,
        corps: b.corps ?? null,
        dateEffet: b.date_effet ? new Date(b.date_effet) : null,
        dateLimite: b.date_limite ? new Date(b.date_limite) : null,
        createdBy: me,
      },
      include: courrierInclude,
    });
    await writeAuditLog({ userId: me, action: "create", entityType: "courrier", entityId: created.id, newValues: { sens: b.sens, statut, confidentialite: b.confidentialite }, ipAddress: request.ip });
    await reindexCourrier(created.id).catch(() => {});
    const ctx = await buildCourrierCtx(request.user!);
    return reply.code(201).send(serialize(created, ctx));
  });

  // ─── Enregistrement officiel + attribution du numéro (bureau d'ordre) ─────────
  // Critère n°2 : le Secrétariat enregistre, obtient un numéro ARR unique.
  // Critère n°6 : numérotation atomique (deux dépôts simultanés ≠ même numéro).
  const enregistrerSchema = z.object({ recu_le: z.string().min(4).optional() });
  fastify.post("/api/v1/courrier/:id/enregistrer", { preHandler: requirePermission("courrier", "validation") }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const b = enregistrerSchema.safeParse(request.body ?? {});
    if (!b.success) return reply.code(400).send({ code: "invalid_body", message: "Données invalides." });
    const me = request.user!.id;

    const result = await prisma.$transaction(async (tx) => {
      const c = await tx.courrier.findFirst({ where: { id, deletedAt: null } });
      if (!c) return { error: 404 as const };
      if (c.numero) return { error: 409 as const, message: `Déjà enregistré sous le numéro ${c.numero}.` };
      // L'arrivée s'enregistre depuis « reçu » ; le départ/interne depuis un état
      // prêt (soumis/en validation/à signer/prêt à expédier).
      const okFrom: CourrierStatut[] = c.sens === "arrivee" ? ["recu"] : ["soumis", "en_validation", "a_signer", "pret_a_expedier", "enregistre"];
      if (!okFrom.includes(c.statut)) return { error: 409 as const, message: `Enregistrement impossible depuis le statut « ${c.statut} ».` };
      const numero = await nextCourrierNumber(serieForSens(c.sens), tx);
      const nextStatut: CourrierStatut = c.sens === "arrivee" ? "enregistre" : c.statut === "pret_a_expedier" ? "pret_a_expedier" : "enregistre";
      const updated = await tx.courrier.update({
        where: { id },
        data: {
          numero,
          statut: nextStatut,
          recuLe: c.sens === "arrivee" ? (b.data.recu_le ? new Date(b.data.recu_le) : c.recuLe ?? new Date()) : c.recuLe,
          updatedBy: me,
        },
      });
      return { numero, updated };
    });

    if ("error" in result) {
      if (result.error === 404) return reply.code(404).send({ code: "not_found", message: "Courrier introuvable." });
      return reply.code(409).send({ code: "conflict", message: result.message });
    }
    await writeAuditLog({ userId: me, action: "status_change", entityType: "courrier", entityId: id, newValues: { numero: result.numero, statut: result.updated.statut }, ipAddress: request.ip });
    await reindexCourrier(id).catch(() => {});
    const full = await loadCourrier(id);
    const ctx = await buildCourrierCtx(request.user!);
    return reply.send(serialize(full!, ctx));
  });

  // ─── Affecter / embrancher (principal / consultés / informés) ────────────────
  // Critère n°3 : une seule affectation role=principal active par courrier.
  const affectationSchema = z.object({
    cibles: z
      .array(
        z.object({
          direction_id: z.string().uuid().optional(),
          user_id: z.string().uuid().optional(),
          role: z.nativeEnum(AffectationRole),
          consigne: z.string().max(1000).optional(),
          echeance: z.string().min(4).optional(),
        }),
      )
      .min(1),
  });
  fastify.post("/api/v1/courrier/:id/affectation", { preHandler: requirePermission("courrier", "validation") }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const parsed = affectationSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ code: "invalid_body", message: "Affectation incomplète.", details: parsed.error.flatten() });
    const cibles = parsed.data.cibles;
    const me = request.user!.id;

    for (const t of cibles) {
      if (!t.direction_id && !t.user_id) return reply.code(400).send({ code: "invalid_target", message: "Chaque affectation vise une direction ou une personne." });
    }

    const result = await prisma.$transaction(async (tx) => {
      const c = await tx.courrier.findFirst({ where: { id, deletedAt: null }, include: { affectations: { where: { deletedAt: null } } } });
      if (!c) return { error: 404 as const };
      const newPrincipals = cibles.filter((t) => t.role === "principal").length;
      const existingPrincipal = c.affectations.some((a) => a.role === "principal");
      if (newPrincipals > 1 || (newPrincipals >= 1 && existingPrincipal)) {
        return { error: 409 as const, message: "Un courrier n'a qu'un seul responsable principal. Retirez l'actuel avant d'en désigner un autre." };
      }
      await tx.courrierAffectation.createMany({
        data: cibles.map((t) => ({
          courrierId: id,
          directionId: t.direction_id ?? null,
          userId: t.user_id ?? null,
          role: t.role,
          consigne: t.consigne ?? null,
          echeance: t.echeance ? new Date(t.echeance) : null,
          affectePar: me,
        })),
      });
      const advance = (["recu", "enregistre"] as CourrierStatut[]).includes(c.statut);
      const updated = await tx.courrier.update({ where: { id }, data: { statut: advance ? "affecte" : c.statut, updatedBy: me } });
      return { updated, affectedUserIds: cibles.map((t) => t.user_id).filter((x): x is string => !!x) };
    });

    if ("error" in result) {
      if (result.error === 404) return reply.code(404).send({ code: "not_found", message: "Courrier introuvable." });
      return reply.code(409).send({ code: "principal_unique", message: result.message });
    }
    await writeAuditLog({ userId: me, action: "update", entityType: "courrier", entityId: id, newValues: { affectations: cibles.length }, ipAddress: request.ip });
    // Notifie les personnes nommément affectées (sans exposer le contenu protégé).
    if (result.affectedUserIds.length > 0) {
      await notifyUsers({
        userIds: result.affectedUserIds,
        type: "affectation",
        priority: "medium",
        title: "Nouveau courrier qui vous est affecté",
        body: "Un courrier vous a été affecté dans le Service de courrier. Ouvrez « Mes courriers reçus » pour le traiter.",
        entityType: "courrier",
        entityId: id,
      }).catch(() => {});
    }
    const full = await loadCourrier(id);
    const ctx = await buildCourrierCtx(request.user!);
    const actors = await resolveActors([...full!.affectations.map((a) => a.userId)]);
    return reply.send(serialize(full!, ctx, actors));
  });

  // ─── Retirer une affectation (ex. changer de responsable principal) ──────────
  fastify.delete("/api/v1/courrier/:id/affectation/:affId", { preHandler: requirePermission("courrier", "validation") }, async (request, reply) => {
    const { id, affId } = request.params as { id: string; affId: string };
    const me = request.user!.id;
    const aff = await prisma.courrierAffectation.findFirst({ where: { id: affId, courrierId: id, deletedAt: null } });
    if (!aff) return reply.code(404).send({ code: "not_found", message: "Affectation introuvable." });
    await prisma.courrierAffectation.update({ where: { id: affId }, data: { deletedAt: new Date(), deletedBy: me } });
    await writeAuditLog({ userId: me, action: "update", entityType: "courrier", entityId: id, oldValues: { affectation_retiree: affId, role: aff.role }, ipAddress: request.ip });
    const full = await loadCourrier(id);
    const ctx = await buildCourrierCtx(request.user!);
    return reply.send(serialize(full!, ctx));
  });

  // ─── Mouvement / remise (horodaté + identité du déposant) ────────────────────
  const mouvementSchema = z.object({
    type: z.nativeEnum(MouvementType),
    survenu_le: z.string().min(4).optional(),
    deposant_nom: z.string().max(200).optional(),
    deposant_qualite: z.string().max(200).optional(),
    deposant_structure: z.string().max(200).optional(),
    deposant_contact: z.string().max(200).optional(),
    destinataire: z.string().max(200).optional(),
    mode_remise: z.string().max(60).optional(),
    reference: z.string().max(200).optional(),
  });
  fastify.post("/api/v1/courrier/:id/mouvement", { preHandler: requirePermission("courrier", "saisie") }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const parsed = mouvementSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ code: "invalid_body", message: "Mouvement incomplet.", details: parsed.error.flatten() });
    const b = parsed.data;
    const me = request.user!.id;
    const c = await prisma.courrier.findFirst({ where: { id, deletedAt: null } });
    if (!c) return reply.code(404).send({ code: "not_found", message: "Courrier introuvable." });
    const mv = await prisma.courrierMouvement.create({
      data: {
        courrierId: id,
        type: b.type,
        survenuLe: b.survenu_le ? new Date(b.survenu_le) : new Date(),
        auteurUserId: me,
        deposantNom: b.deposant_nom ?? null,
        deposantQualite: b.deposant_qualite ?? null,
        deposantStructure: b.deposant_structure ?? null,
        deposantContact: b.deposant_contact ?? null,
        destinataire: b.destinataire ?? null,
        modeRemise: b.mode_remise ?? null,
        reference: b.reference ?? null,
        createdBy: me,
      },
    });
    await writeAuditLog({ userId: me, action: "create", entityType: "courrier_mouvement", entityId: mv.id, newValues: { courrierId: id, type: b.type }, ipAddress: request.ip });
    const full = await loadCourrier(id);
    const ctx = await buildCourrierCtx(request.user!);
    const actors = await resolveActors(full!.mouvements.map((m) => m.auteurUserId));
    return reply.code(201).send(serialize(full!, ctx, actors));
  });

  // ─── Preuve / décharge (scan versionné OU enregistrement horodaté) ───────────
  // Critère n°9 : une preuve d'EXPÉDITION ne marque jamais le courrier « reçu ».
  // La décharge d'un départ (expedié) passe en « déchargé » ; l'accusé d'arrivée
  // ne change pas le statut (il est remis au déposant, la traçabilité suffit).
  const preuveSchema = z.object({
    type: z.nativeEnum(PreuveType),
    document_id: z.string().uuid().optional(),
    enregistree_sans_scan: z.boolean().default(false),
    recue_le: z.string().min(4).optional(),
    deposant_nom: z.string().max(200).optional(),
    reference: z.string().max(200).optional(),
  });
  fastify.post("/api/v1/courrier/:id/preuve", { preHandler: requirePermission("courrier", "saisie") }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const parsed = preuveSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ code: "invalid_body", message: "Preuve incomplète.", details: parsed.error.flatten() });
    const b = parsed.data;
    if (!b.document_id && !b.enregistree_sans_scan) {
      return reply.code(400).send({ code: "preuve_vide", message: "Fournissez un scan OU cochez « enregistrée sans scan » (avec les références)." });
    }
    const me = request.user!.id;
    const c = await prisma.courrier.findFirst({ where: { id, deletedAt: null } });
    if (!c) return reply.code(404).send({ code: "not_found", message: "Courrier introuvable." });

    const preuve = await prisma.courrierPreuve.create({
      data: {
        courrierId: id,
        type: b.type,
        documentId: b.document_id ?? null,
        enregistreeSansScan: b.enregistree_sans_scan,
        recueLe: b.recue_le ? new Date(b.recue_le) : new Date(),
        agentUserId: me,
        deposantNom: b.deposant_nom ?? null,
        reference: b.reference ?? null,
        createdBy: me,
      },
    });
    // Avancement explicite : décharge d'un départ expédié → « déchargé ». JAMAIS
    // de passage à « reçu » (un départ reste un départ).
    if (c.sens === "depart" && c.statut === "expedie" && (b.type === "decharge_depart" || b.type === "recepisse" || b.type === "suivi_transporteur" || b.type === "confirmation_documentee")) {
      await prisma.courrier.update({ where: { id }, data: { statut: "decharge", updatedBy: me } });
    }
    await writeAuditLog({ userId: me, action: "create", entityType: "courrier_preuve", entityId: preuve.id, newValues: { courrierId: id, type: b.type }, ipAddress: request.ip });
    const full = await loadCourrier(id);
    const ctx = await buildCourrierCtx(request.user!);
    return reply.code(201).send(serialize(full!, ctx));
  });

  // ─── Validation / signature (circuit) ────────────────────────────────────────
  const validationSchema = z.object({
    etape: z.string().min(1).max(100),
    decision: z.nativeEnum(CourrierValidationDecision),
    commentaire: z.string().max(1000).optional(),
    version_validee_id: z.string().uuid().optional(),
    signataire_user_id: z.string().uuid().optional(),
  });
  fastify.post("/api/v1/courrier/:id/validation", { preHandler: requirePermission("courrier", "validation") }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const parsed = validationSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ code: "invalid_body", message: "Validation incomplète.", details: parsed.error.flatten() });
    const b = parsed.data;
    const me = request.user!.id;
    const c = await prisma.courrier.findFirst({ where: { id, deletedAt: null } });
    if (!c) return reply.code(404).send({ code: "not_found", message: "Courrier introuvable." });

    const v = await prisma.courrierValidation.create({
      data: {
        courrierId: id,
        etape: b.etape,
        validateurUserId: me,
        decision: b.decision,
        commentaire: b.commentaire ?? null,
        versionValideeId: b.version_validee_id ?? null,
        signataireUserId: b.signataire_user_id ?? null,
      },
    });
    // Le circuit avance selon la décision (départ/interne).
    let nextStatut: CourrierStatut | null = null;
    if (b.decision === "retourne" || b.decision === "refuse") nextStatut = "a_corriger";
    else if (b.decision === "approuve" && c.statut === "en_validation") nextStatut = "a_signer";
    if (nextStatut && canTransition(c.sens, c.statut, nextStatut)) {
      await prisma.courrier.update({ where: { id }, data: { statut: nextStatut, updatedBy: me } });
    }
    await writeAuditLog({ userId: me, action: "validate", entityType: "courrier", entityId: id, newValues: { etape: b.etape, decision: b.decision }, ipAddress: request.ip });
    const full = await loadCourrier(id);
    const ctx = await buildCourrierCtx(request.user!);
    const actors = await resolveActors([v.validateurUserId, v.signataireUserId]);
    return reply.code(201).send(serialize(full!, ctx, actors));
  });

  // ─── Modifier le contenu : invalide toute validation approuvée (critère n°7) ──
  const editSchema = z.object({
    objet: z.string().min(1).max(500).optional(),
    confidentialite: z.nativeEnum(CourrierConfidentialite).optional(),
    priorite: z.nativeEnum(CourrierPriorite).optional(),
    correspondant: correspondantSchema.optional(),
    dossier_id: z.string().uuid().nullable().optional(),
    corps: z.string().max(8000).optional(),
    categorie_interne: z.enum(CATEGORIE_INTERNE).optional(),
    date_effet: z.string().min(4).nullable().optional(),
    date_limite: z.string().min(4).nullable().optional(),
  });
  fastify.patch("/api/v1/courrier/:id", { preHandler: requirePermission("courrier", "saisie") }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const parsed = editSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ code: "invalid_body", message: "Modification invalide.", details: parsed.error.flatten() });
    const b = parsed.data;
    const me = request.user!.id;
    const c = await prisma.courrier.findFirst({ where: { id, deletedAt: null }, include: { validations: { where: { invalideeLe: null, decision: "approuve" } } } });
    if (!c) return reply.code(404).send({ code: "not_found", message: "Courrier introuvable." });

    await prisma.$transaction(async (tx) => {
      await tx.courrier.update({
        where: { id },
        data: {
          objet: b.objet ?? undefined,
          confidentialite: b.confidentialite ?? undefined,
          priorite: b.priorite ?? undefined,
          correspondantPartnerId: b.correspondant?.partner_id ?? undefined,
          correspondantNom: b.correspondant?.nom ?? undefined,
          correspondantStructure: b.correspondant?.structure ?? undefined,
          correspondantType: b.correspondant?.type ?? undefined,
          correspondantContact: b.correspondant?.contact ?? undefined,
          dossierId: b.dossier_id === undefined ? undefined : b.dossier_id,
          corps: b.corps ?? undefined,
          categorieInterne: b.categorie_interne ?? undefined,
          dateEffet: b.date_effet === undefined ? undefined : b.date_effet ? new Date(b.date_effet) : null,
          dateLimite: b.date_limite === undefined ? undefined : b.date_limite ? new Date(b.date_limite) : null,
          updatedBy: me,
        },
      });
      // Toute modification APRÈS une validation approuvée l'invalide et relance
      // le circuit (retour à « à corriger »).
      if (c.validations.length > 0) {
        await tx.courrierValidation.updateMany({
          where: { courrierId: id, invalideeLe: null, decision: "approuve" },
          data: { invalideeLe: new Date(), invalideeMotif: "Contenu modifié après validation" },
        });
        if (c.sens !== "arrivee" && (["en_validation", "a_signer", "pret_a_expedier"] as CourrierStatut[]).includes(c.statut)) {
          await tx.courrier.update({ where: { id }, data: { statut: "a_corriger" } });
        }
      }
    });
    await writeAuditLog({ userId: me, action: "update", entityType: "courrier", entityId: id, newValues: { modifie: Object.keys(b), validation_invalidee: c.validations.length > 0 }, ipAddress: request.ip });
    await reindexCourrier(id).catch(() => {});
    const full = await loadCourrier(id);
    const ctx = await buildCourrierCtx(request.user!);
    return reply.send(serialize(full!, ctx));
  });

  // ─── Transition de statut (traiter, expédier, clore, suspendre, annuler) ─────
  // Critère n°10 : clôture sans résultat NI motif bloquée.
  // Critère n°11 : annulation conserve le numéro et l'historique (jamais de suppression).
  const statutSchema = z.object({
    statut: z.enum([
      "en_traitement",
      "en_attente_contribution",
      "reponse_a_preparer",
      "traite",
      "soumis",
      "en_validation",
      "a_signer",
      "pret_a_expedier",
      "expedie",
      "decharge",
      "clos",
      "suspendu",
      "annule",
    ]),
    resultat_cloture: z.string().max(1000).optional(),
    motif: z.string().max(1000).optional(),
  });
  fastify.post("/api/v1/courrier/:id/statut", { preHandler: requirePermission("courrier", "saisie") }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const parsed = statutSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ code: "invalid_body", message: "Transition invalide.", details: parsed.error.flatten() });
    const b = parsed.data;
    const target = b.statut as CourrierStatut;
    const me = request.user!.id;
    const c = await prisma.courrier.findFirst({ where: { id, deletedAt: null } });
    if (!c) return reply.code(404).send({ code: "not_found", message: "Courrier introuvable." });

    if (!canTransition(c.sens, c.statut, target)) {
      return reply.code(409).send({ code: "transition_invalide", message: `Transition « ${c.statut} » → « ${target} » non autorisée pour un courrier ${c.sens}.` });
    }
    // Clôture : résultat OU motif obligatoire.
    if (target === "clos" && !b.resultat_cloture?.trim() && !b.motif?.trim()) {
      return reply.code(400).send({ code: "cloture_sans_motif", message: "Clôture impossible : indiquez un résultat de traitement ou un motif de clôture." });
    }
    // Suspension / annulation : motif obligatoire.
    if ((target === "suspendu" || target === "annule") && !b.motif?.trim()) {
      return reply.code(400).send({ code: "motif_requis", message: `${target === "annule" ? "Annulation" : "Suspension"} impossible : un motif est obligatoire.` });
    }
    // Circuit de validation CONFIGURABLE (Lot 2) : on ne peut passer « prêt à
    // expédier » qu'une fois toutes les étapes de validation/signature requises
    // approuvées (et non invalidées). Le circuit dépend du sens + de la
    // confidentialité (paramétrable par la DG, docs/07 §4/§9).
    if (target === "pret_a_expedier") {
      const circuits = await getCourrierCircuits();
      const required = requiredStepsFor(circuits, c.sens, c.confidentialite);
      if (required.length) {
        const vals = await prisma.courrierValidation.findMany({ where: { courrierId: id, invalideeLe: null, decision: "approuve" }, select: { etape: true } });
        const approved = new Set(vals.map((v) => v.etape));
        const missing = required.filter((s) => !approved.has(s.etape));
        if (missing.length) {
          return reply.code(409).send({ code: "circuit_incomplet", message: `Expédition impossible : validation(s) requise(s) manquante(s) — ${missing.map((m) => `« ${m.etape} »${m.signataire ? " (signature)" : ""}`).join(", ")}.` });
        }
      }
    }

    const data: Record<string, unknown> = { statut: target, updatedBy: me };
    if (target === "clos") {
      data.clotureLe = new Date();
      if (b.resultat_cloture) data.resultatCloture = b.resultat_cloture;
      if (b.motif) data.motif = b.motif;
    } else if (target === "suspendu" || target === "annule") {
      data.motif = b.motif;
    } else if (target === "expedie") {
      data.envoyeLe = new Date();
    }
    await prisma.courrier.update({ where: { id }, data });
    await writeAuditLog({ userId: me, action: "status_change", entityType: "courrier", entityId: id, oldValues: { statut: c.statut }, newValues: { statut: target, motif: b.motif ?? null }, ipAddress: request.ip });
    const full = await loadCourrier(id);
    const ctx = await buildCourrierCtx(request.user!);
    return reply.send(serialize(full!, ctx));
  });

  // ─── Demande de rédaction (DG → secrétariat) ─────────────────────────────────
  // La DG demande au bureau d'ordre de préparer un départ : on crée le brouillon
  // de départ au nom de la DG et on alerte le Secrétariat. Le projet garde ensuite
  // son propre circuit (brouillon → … → expédié).
  const demandeSchema = z.object({
    objet: z.string().min(1).max(500),
    correspondant: correspondantSchema.optional(),
    consigne: z.string().max(1000).optional(),
    priorite: z.nativeEnum(CourrierPriorite).default("haute"),
    confidentialite: z.nativeEnum(CourrierConfidentialite).default("normal"),
  });
  fastify.post("/api/v1/courrier/demande", { preHandler: requirePermission("courrier", "saisie") }, async (request, reply) => {
    const parsed = demandeSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ code: "invalid_body", message: "Demande incomplète.", details: parsed.error.flatten() });
    const b = parsed.data;
    const me = request.user!.id;
    const created = await prisma.courrier.create({
      data: {
        sens: "depart",
        objet: b.objet,
        confidentialite: b.confidentialite,
        priorite: b.priorite,
        statut: "brouillon",
        refProvisoire: `DEM-DG-${new Date().getFullYear()}-${Math.random().toString(36).slice(2, 7).toUpperCase()}`,
        correspondantPartnerId: b.correspondant?.partner_id ?? null,
        correspondantNom: b.correspondant?.nom ?? null,
        correspondantStructure: b.correspondant?.structure ?? null,
        correspondantType: b.correspondant?.type ?? null,
        correspondantContact: b.correspondant?.contact ?? null,
        canal: "demande_dg",
        createdBy: me,
      },
    });
    if (b.consigne) {
      await prisma.courrierAffectation.create({ data: { courrierId: created.id, role: "informe", consigne: b.consigne, affectePar: me } });
    }
    await writeAuditLog({ userId: me, action: "create", entityType: "courrier", entityId: created.id, newValues: { demande_dg: true }, ipAddress: request.ip });
    await notifyRole({ roleCode: BUREAU_ROLE, type: "affectation", priority: "high", title: "Demande de courrier de la Direction générale", body: `La DG demande la préparation d'un courrier : « ${b.objet} ». Ouvrez « Mes demandes DG ».`, entityType: "courrier", entityId: created.id }).catch(() => {});
    const ctx = await buildCourrierCtx(request.user!);
    return reply.code(201).send(serialize({ ...created, affectations: [], mouvements: [], preuves: [], validations: [], dossier: null } as unknown as NonNullable<CourrierFull>, ctx));
  });

  // ─── Liste filtrée (par rubrique + droits + confidentialité) ─────────────────
  fastify.get("/api/v1/courrier", { preHandler: requirePermission("courrier", "consultation") }, async (request, reply) => {
    const q = request.query as Record<string, string | undefined>;
    const ctx = await buildCourrierCtx(request.user!);
    const where = scopeWhere(ctx);
    const and: Record<string, unknown>[] = [];
    if (q.sens) and.push({ sens: q.sens });
    if (q.statut) and.push({ statut: q.statut });
    if (q.dossier_id) and.push({ dossierId: q.dossier_id });
    if (q.rubrique === "arrivees_a_ventiler") and.push({ sens: "arrivee", statut: { in: ["recu", "enregistre"] } });
    if (q.rubrique === "mes_recus") and.push({ affectations: { some: { userId: ctx.userId, deletedAt: null } } });
    if (q.rubrique === "demandes_dg") and.push({ canal: "demande_dg" });
    if (q.recherche?.trim()) {
      const term = q.recherche.trim();
      and.push({ OR: [{ numero: { contains: term, mode: "insensitive" } }, { objet: { contains: term, mode: "insensitive" } }, { correspondantNom: { contains: term, mode: "insensitive" } }, { correspondantStructure: { contains: term, mode: "insensitive" } }] });
    }
    const finalWhere = and.length ? { AND: [where, ...and] } : where;
    const rows = await prisma.courrier.findMany({ where: finalWhere, include: courrierInclude, orderBy: { createdAt: "desc" }, take: 300 });
    return reply.send(rows.map((c) => serialize(c, ctx)));
  });

  // ─── Détail d'un courrier (masqué selon les droits) ──────────────────────────
  fastify.get("/api/v1/courrier/:id", { preHandler: requirePermission("courrier", "consultation") }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const c = await loadCourrier(id);
    if (!c) return reply.code(404).send({ code: "not_found", message: "Courrier introuvable." });
    const ctx = await buildCourrierCtx(request.user!);
    // Hors périmètre : on ne révèle même pas l'existence détaillée (404).
    if (!inScope(toAccessView(c), ctx)) {
      await writeAuditLog({ userId: ctx.userId, action: "access_denied", entityType: "courrier", entityId: id, ipAddress: request.ip });
      return reply.code(404).send({ code: "not_found", message: "Courrier introuvable." });
    }
    // « Écrire à la RH » : le statut passe « Lu » dès qu'un agent RH ouvre le
    // courrier (marquage sur l'affectation principale, une seule fois).
    if (c.canal === "dg_vers_rh" && request.user!.roles.includes(BUREAU_ROLE)) {
      const princ = c.affectations.find((a) => a.role === "principal" && !a.accuseLe);
      if (princ) {
        await prisma.courrierAffectation.update({ where: { id: princ.id }, data: { accuseLe: new Date(), accuseType: "consultation", accusePar: ctx.userId } }).catch(() => {});
      }
    }
    const actors = await resolveActors([
      c.createdBy,
      ...c.affectations.map((a) => a.userId),
      ...c.mouvements.map((m) => m.auteurUserId),
      ...c.validations.map((v) => v.validateurUserId),
      ...c.validations.map((v) => v.signataireUserId),
    ]);
    const payload = serialize(c, ctx, actors);
    if (payload.content_visible) {
      await writeAuditLog({ userId: ctx.userId, action: c.confidentialite === "normal" ? "update" : "view_sensitive", entityType: "courrier", entityId: id, ipAddress: request.ip }).catch(() => {});
    }
    // Circuit de validation requis (Lot 2) : étapes attendues + état (fait/à faire),
    // pour que l'écran sache ce qui bloque l'expédition. Métadonnée non sensible.
    let circuitRequis: { etape: string; signataire: boolean; fait: boolean }[] = [];
    if (payload.content_visible && (c.sens === "depart" || c.sens === "interne")) {
      const circuits = await getCourrierCircuits();
      const required = requiredStepsFor(circuits, c.sens, c.confidentialite);
      const approved = new Set(c.validations.filter((v) => v.invalideeLe === null && v.decision === "approuve").map((v) => v.etape));
      circuitRequis = required.map((s) => ({ etape: s.etape, signataire: Boolean(s.signataire), fait: approved.has(s.etape) }));
    }
    return reply.send({ ...payload, circuit_requis: circuitRequis });
  });

  // ─── Registre chronologique (filtrable, imprimable, exportable) ──────────────
  // Critère n°14 : imprimable/exportable par les autorisés. L'export est journalisé.
  fastify.get("/api/v1/courrier/registre", { preHandler: requirePermission("courrier", "consultation") }, async (request, reply) => {
    const q = request.query as Record<string, string | undefined>;
    const ctx = await buildCourrierCtx(request.user!);
    const where = scopeWhere(ctx);
    const and: Record<string, unknown>[] = [];
    if (q.sens) and.push({ sens: q.sens });
    if (q.du) and.push({ createdAt: { gte: new Date(q.du) } });
    if (q.au) and.push({ createdAt: { lte: new Date(`${q.au}T23:59:59`) } });
    const finalWhere = and.length ? { AND: [where, ...and] } : where;
    const rows = await prisma.courrier.findMany({ where: finalWhere, include: courrierInclude, orderBy: { createdAt: "asc" }, take: 2000 });
    if (q.export === "1") {
      await writeAuditLog({ userId: ctx.userId, action: "export", entityType: "courrier_registre", entityId: `${q.sens ?? "tous"}:${q.du ?? ""}:${q.au ?? ""}`, newValues: { lignes: rows.length }, ipAddress: request.ip });
    }
    // Le registre ne divulgue pas les métadonnées protégées (serialize masque).
    return reply.send(rows.map((c) => serialize(c, ctx)));
  });

  // ─── Tableau de bord (indicateurs) ───────────────────────────────────────────
  fastify.get("/api/v1/courrier/tableau-de-bord", { preHandler: requirePermission("courrier", "consultation") }, async (request, reply) => {
    const ctx = await buildCourrierCtx(request.user!);
    const where = scopeWhere(ctx);
    const rows = await prisma.courrier.findMany({ where, select: { sens: true, statut: true, priorite: true, createdAt: true } });
    const now = Date.now();
    const closDepuis = (c: { statut: CourrierStatut }) => (["clos", "annule"] as CourrierStatut[]).includes(c.statut);
    const indicateurs = {
      total: rows.length,
      par_sens: { arrivee: rows.filter((r) => r.sens === "arrivee").length, depart: rows.filter((r) => r.sens === "depart").length, interne: rows.filter((r) => r.sens === "interne").length },
      en_cours: rows.filter((r) => !closDepuis(r) && r.statut !== "suspendu").length,
      suspendus: rows.filter((r) => r.statut === "suspendu").length,
      clos: rows.filter((r) => r.statut === "clos").length,
      annules: rows.filter((r) => r.statut === "annule").length,
      urgents_ouverts: rows.filter((r) => r.priorite === "urgente" && !closDepuis(r)).length,
      arrivees_a_ventiler: rows.filter((r) => r.sens === "arrivee" && (["recu", "enregistre"] as CourrierStatut[]).includes(r.statut)).length,
      // Âge moyen (jours) des courriers encore ouverts — indicateur de délai simple.
      age_moyen_ouverts_jours: (() => {
        const ouverts = rows.filter((r) => !closDepuis(r));
        if (ouverts.length === 0) return 0;
        const somme = ouverts.reduce((s, r) => s + (now - r.createdAt.getTime()), 0);
        return Math.round(somme / ouverts.length / 86400000);
      })(),
    };
    return reply.send(indicateurs);
  });

  // ─── Dossiers de correspondance ──────────────────────────────────────────────
  fastify.get("/api/v1/courrier/dossiers", { preHandler: requirePermission("courrier", "consultation") }, async (_request, reply) => {
    const dossiers = await prisma.correspondanceDossier.findMany({
      where: { deletedAt: null },
      orderBy: { ouvertLe: "desc" },
      take: 500,
      include: { _count: { select: { courriers: { where: { deletedAt: null } } } } },
    });
    return reply.send(dossiers.map((d) => ({ id: d.id, numero: d.numero, intitule: d.intitule, affaire: d.affaire, statut_global: d.statutGlobal, ouvert_le: d.ouvertLe, clos_le: d.closLe, nb_courriers: d._count.courriers })));
  });
  const dossierSchema = z.object({ intitule: z.string().min(1).max(300), affaire: z.string().max(300).optional() });
  fastify.post("/api/v1/courrier/dossiers", { preHandler: requirePermission("courrier", "saisie") }, async (request, reply) => {
    const parsed = dossierSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ code: "invalid_body", message: "Dossier incomplet.", details: parsed.error.flatten() });
    const me = request.user!.id;
    const created = await prisma.$transaction(async (tx) => {
      const numero = await nextCourrierNumber("DOS", tx);
      return tx.correspondanceDossier.create({ data: { numero, intitule: parsed.data.intitule, affaire: parsed.data.affaire ?? null, createdBy: me } });
    });
    await writeAuditLog({ userId: me, action: "create", entityType: "correspondance_dossier", entityId: created.id, newValues: { numero: created.numero }, ipAddress: request.ip });
    return reply.code(201).send({ id: created.id, numero: created.numero, intitule: created.intitule, affaire: created.affaire, statut_global: created.statutGlobal });
  });

  // ─── Répertoire des correspondants (réutilise les Partenaires + instantanés) ──
  fastify.get("/api/v1/courrier/correspondants", { preHandler: requirePermission("courrier", "consultation") }, async (request, reply) => {
    const term = (request.query as { q?: string }).q?.trim() ?? "";
    const partners = await prisma.partner.findMany({
      where: {
        deletedAt: null,
        ...(term ? { OR: [{ firstName: { contains: term, mode: "insensitive" } }, { lastName: { contains: term, mode: "insensitive" } }, { penName: { contains: term, mode: "insensitive" } }] } : {}),
      },
      orderBy: [{ lastName: "asc" }, { firstName: "asc" }],
      take: 300,
      select: { id: true, firstName: true, lastName: true, penName: true, category: true, email: true, phone: true },
    });
    return reply.send(partners.map((p) => ({ id: p.id, nom: `${p.firstName} ${p.lastName}`.trim(), pen_name: p.penName, category: p.category, email: p.email, phone: p.phone })));
  });
  const correspondantCreateSchema = z.object({
    nom: z.string().min(1).max(120),
    structure: z.string().max(200).optional(),
    email: z.string().email().max(200).optional(),
    phone: z.string().max(60).optional(),
  });
  fastify.post("/api/v1/courrier/correspondants", { preHandler: requirePermission("courrier", "saisie") }, async (request, reply) => {
    const parsed = correspondantCreateSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ code: "invalid_body", message: "Correspondant incomplet.", details: parsed.error.flatten() });
    const b = parsed.data;
    const me = request.user!.id;
    // Un correspondant institutionnel est enregistré comme fiche Partenaire
    // (catégorie « autre ») : nom en raison sociale, structure en complément.
    const created = await prisma.partner.create({
      data: { category: "autre", firstName: b.structure ?? "", lastName: b.nom, email: b.email ?? null, phone: b.phone ?? null, createdBy: me },
      select: { id: true, firstName: true, lastName: true, category: true, email: true, phone: true },
    });
    await writeAuditLog({ userId: me, action: "create", entityType: "partner", entityId: created.id, newValues: { via: "courrier" }, ipAddress: request.ip });
    return reply.code(201).send({ id: created.id, nom: `${created.firstName} ${created.lastName}`.trim(), category: created.category, email: created.email, phone: created.phone });
  });

  // ─── Suppléances / délégations datées ────────────────────────────────────────
  // Critère n°15 : une délégation expire automatiquement à sa date de fin et
  // reste historisée. L'activité est déduite des dates (debut ≤ maintenant ≤ fin
  // et non révoquée) — rien à désactiver manuellement.
  fastify.get("/api/v1/courrier/delegations", { preHandler: requirePermission("courrier", "consultation") }, async (_request, reply) => {
    const rows = await prisma.courrierDelegation.findMany({ orderBy: { debut: "desc" }, take: 300 });
    const now = new Date();
    const actors = await resolveActors(rows.flatMap((r) => [r.titulaireUserId, r.suppleantUserId]));
    return reply.send(
      rows.map((r) => ({
        id: r.id,
        titulaire: actors.get(r.titulaireUserId)?.name ?? r.titulaireUserId,
        suppleant: actors.get(r.suppleantUserId)?.name ?? r.suppleantUserId,
        perimetre: r.perimetre,
        debut: r.debut,
        fin: r.fin,
        motif: r.motif,
        active: !r.revoqueLe && r.debut <= now && r.fin >= now,
        revoque_le: r.revoqueLe,
      })),
    );
  });
  const delegationSchema = z.object({
    titulaire_user_id: z.string().uuid(),
    suppleant_user_id: z.string().uuid(),
    perimetre: z.string().max(120).optional(),
    debut: z.string().min(4),
    fin: z.string().min(4),
    motif: z.string().max(500).optional(),
  });
  // La délégation est un acte d'administration (le périmètre « direction générale »
  // n'est posé que par la DG — contrôlé par courrier:administration + rôle DG).
  fastify.post("/api/v1/courrier/delegations", { preHandler: requirePermission("courrier", "administration") }, async (request, reply) => {
    const parsed = delegationSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ code: "invalid_body", message: "Délégation incomplète.", details: parsed.error.flatten() });
    const b = parsed.data;
    const debut = new Date(b.debut);
    const fin = new Date(b.fin);
    if (fin <= debut) return reply.code(400).send({ code: "dates_invalides", message: "La date de fin doit être postérieure à la date de début." });
    const me = request.user!.id;
    const roles = request.user!.roles;
    if (b.perimetre && /g[ée]n[ée]rale/i.test(b.perimetre) && !roles.includes(DG_ROLE) && !roles.includes("ADMIN_GENERAL")) {
      return reply.code(403).send({ code: "dg_only", message: "Seule la Direction générale peut déléguer son propre périmètre." });
    }
    const created = await prisma.courrierDelegation.create({ data: { titulaireUserId: b.titulaire_user_id, suppleantUserId: b.suppleant_user_id, perimetre: b.perimetre ?? null, debut, fin, motif: b.motif ?? null, createdBy: me } });
    await writeAuditLog({ userId: me, action: "create", entityType: "courrier_delegation", entityId: created.id, newValues: { titulaire: b.titulaire_user_id, suppleant: b.suppleant_user_id, debut: b.debut, fin: b.fin }, ipAddress: request.ip });
    return reply.code(201).send({ id: created.id, active: created.debut <= new Date() && created.fin >= new Date() });
  });
  fastify.post("/api/v1/courrier/delegations/:id/revoke", { preHandler: requirePermission("courrier", "administration") }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const me = request.user!.id;
    const d = await prisma.courrierDelegation.findUnique({ where: { id } });
    if (!d) return reply.code(404).send({ code: "not_found", message: "Délégation introuvable." });
    await prisma.courrierDelegation.update({ where: { id }, data: { revoqueLe: new Date() } });
    await writeAuditLog({ userId: me, action: "update", entityType: "courrier_delegation", entityId: id, newValues: { revoque: true }, ipAddress: request.ip });
    return reply.send({ ok: true });
  });

  // ─── Prolongation d'échéance d'une affectation (Lot 2 — critère de recette n°8) ─
  // Exige un MOTIF et une APPROBATION HABILITÉE (courrier:validation). On conserve
  // l'échéance initiale et la trace (qui, quand, pourquoi).
  const prolongationSchema = z.object({ nouvelle_echeance: z.string().min(4), motif: z.string().min(1).max(1000) });
  fastify.post("/api/v1/courrier/:id/affectation/:affId/prolongation", { preHandler: requirePermission("courrier", "validation") }, async (request, reply) => {
    const { id, affId } = request.params as { id: string; affId: string };
    const parsed = prolongationSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ code: "motif_requis", message: "Une prolongation exige une nouvelle échéance ET un motif." });
    const b = parsed.data;
    const me = request.user!.id;
    const aff = await prisma.courrierAffectation.findFirst({ where: { id: affId, courrierId: id, deletedAt: null } });
    if (!aff) return reply.code(404).send({ code: "not_found", message: "Affectation introuvable." });
    const nouvelle = new Date(b.nouvelle_echeance);
    if (Number.isNaN(nouvelle.getTime())) return reply.code(400).send({ code: "date_invalide", message: "Nouvelle échéance invalide." });
    if (aff.echeance && nouvelle <= aff.echeance) {
      return reply.code(400).send({ code: "echeance_non_prolongee", message: "La nouvelle échéance doit être POSTÉRIEURE à l'échéance actuelle." });
    }
    const updated = await prisma.courrierAffectation.update({
      where: { id: affId },
      data: {
        echeanceInitiale: aff.echeanceInitiale ?? aff.echeance ?? null,
        echeance: nouvelle,
        prolongeeLe: new Date(),
        prolongeePar: me,
        prolongationMotif: b.motif,
        prolongationCount: { increment: 1 },
      },
    });
    await writeAuditLog({ userId: me, action: "update", entityType: "courrier_affectation", entityId: affId, oldValues: { echeance: aff.echeance }, newValues: { echeance: nouvelle, motif: b.motif, prolongation: updated.prolongationCount }, ipAddress: request.ip });
    if (aff.userId) {
      await notifyUsers({ userIds: [aff.userId], type: "echeance", priority: "medium", title: "Échéance prolongée", body: `L'échéance de votre courrier a été prolongée au ${nouvelle.toLocaleDateString("fr-FR")} (motif : ${b.motif}).`, entityType: "courrier", entityId: id }).catch(() => {});
    }
    const full = await loadCourrier(id);
    const ctx = await buildCourrierCtx(request.user!);
    const actors = await resolveActors(full!.affectations.map((a) => a.userId));
    return reply.send(serialize(full!, ctx, actors));
  });

  // ─── Paramètres de gouvernance + circuits de validation (administration) ─────
  fastify.get("/api/v1/courrier/parametres", { preHandler: requirePermission("courrier", "consultation") }, async (_request, reply) => {
    const [governance, circuits] = await Promise.all([getCourrierGovernance(), getCourrierCircuits()]);
    return reply.send({ governance, circuits, defaults: { governance: DEFAULT_GOVERNANCE, circuits: DEFAULT_CIRCUITS } });
  });
  const governancePatchSchema = z.object({
    seuilsAlerteJours: z.array(z.number().int().positive()).optional(),
    relanceRetardTousLesJours: z.number().int().positive().optional(),
    escaladeApresJours: z.number().int().positive().optional(),
    dechargeAttendueApresJours: z.number().int().positive().optional(),
    dechargeRelanceTousLesJours: z.number().int().positive().optional(),
    conservationJoursParSens: z.object({ arrivee: z.number().int().positive(), depart: z.number().int().positive(), interne: z.number().int().positive() }).partial().optional(),
  });
  fastify.put("/api/v1/courrier/parametres/gouvernance", { preHandler: requirePermission("courrier", "administration") }, async (request, reply) => {
    const parsed = governancePatchSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ code: "invalid_body", message: "Paramètres invalides.", details: parsed.error.flatten() });
    const next = await setCourrierGovernance(parsed.data, { id: request.user!.id, ip: request.ip });
    return reply.send(next);
  });
  const stepSchema = z.object({ etape: z.string().min(1).max(100), signataire: z.boolean().optional() });
  const circuitBySensSchema = z.object({ normal: z.array(stepSchema), confidentiel: z.array(stepSchema), secret: z.array(stepSchema) });
  const circuitsSchema = z.object({ depart: circuitBySensSchema, interne: circuitBySensSchema });
  fastify.put("/api/v1/courrier/parametres/circuits", { preHandler: requirePermission("courrier", "administration") }, async (request, reply) => {
    const parsed = circuitsSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ code: "invalid_body", message: "Circuits invalides.", details: parsed.error.flatten() });
    const next = await setCourrierCircuits(parsed.data as CourrierCircuits, { id: request.user!.id, ip: request.ip });
    return reply.send(next);
  });

  // ─── Statistiques & tableau de bord DG (docs/07 §8) ──────────────────────────
  // Indicateurs calculés à partir d'événements horodatés, dans le PÉRIMÈTRE de
  // l'utilisateur (la DG/le bureau voient tout). Export journalisé (critère n°14).
  fastify.get("/api/v1/courrier/statistiques", { preHandler: requirePermission("courrier", "consultation") }, async (request, reply) => {
    const q = request.query as Record<string, string | undefined>;
    const ctx = await buildCourrierCtx(request.user!);
    const where = scopeWhere(ctx);
    const and: Record<string, unknown>[] = [];
    if (q.du) and.push({ createdAt: { gte: new Date(q.du) } });
    if (q.au) and.push({ createdAt: { lte: new Date(`${q.au}T23:59:59`) } });
    const finalWhere = and.length ? { AND: [where, ...and] } : where;
    const rows = await prisma.courrier.findMany({
      where: finalWhere,
      select: { id: true, sens: true, statut: true, priorite: true, confidentialite: true, createdAt: true, clotureLe: true, envoyeLe: true, correspondantStructure: true, correspondantNom: true, affectations: { where: { deletedAt: null }, select: { role: true, directionId: true, echeance: true } }, preuves: { select: { id: true }, take: 1 } },
    });
    const gov = await getCourrierGovernance();
    const now = Date.now();
    const closed = (s: string) => s === "clos" || s === "annule";
    const openRows = rows.filter((r) => !closed(r.statut));

    // Délais moyens (jours) création → clôture, sur les courriers clos.
    const clos = rows.filter((r) => r.statut === "clos" && r.clotureLe);
    const delaiMoyenJours = clos.length ? Math.round(clos.reduce((s, r) => s + (r.clotureLe!.getTime() - r.createdAt.getTime()), 0) / clos.length / 86400000) : 0;

    // Taux traités dans les délais : clos dont la clôture ≤ échéance principale (quand elle existe).
    const closWithDeadline = clos.filter((r) => r.affectations.some((a) => a.echeance));
    const dansLesDelais = closWithDeadline.filter((r) => {
      const ech = r.affectations.map((a) => a.echeance).filter((e): e is Date => !!e).sort((a, b) => b.getTime() - a.getTime())[0];
      return ech && r.clotureLe! <= ech;
    }).length;
    const tauxDansLesDelais = closWithDeadline.length ? Math.round((dansLesDelais / closWithDeadline.length) * 100) : null;

    // Décharges attendues / en retard (départs expédiés sans preuve).
    const dechargesAttendues = rows.filter((r) => r.sens === "depart" && r.statut === "expedie" && r.preuves.length === 0);
    const dechargesEnRetard = dechargesAttendues.filter((r) => r.envoyeLe && (now - r.envoyeLe.getTime()) / 86400000 >= gov.dechargeAttendueApresJours).length;

    // Volumes par direction (sur l'affectation principale).
    const parDirection: Record<string, number> = {};
    for (const r of rows) {
      const principal = r.affectations.find((a) => a.role === "principal");
      const key = principal?.directionId ?? "—";
      parDirection[key] = (parDirection[key] ?? 0) + 1;
    }
    // Top correspondants.
    const parCorrespondant: Record<string, number> = {};
    for (const r of rows) {
      const key = (r.correspondantStructure || r.correspondantNom || "—").trim() || "—";
      parCorrespondant[key] = (parCorrespondant[key] ?? 0) + 1;
    }
    const topCorrespondants = Object.entries(parCorrespondant).sort((a, b) => b[1] - a[1]).slice(0, 10).map(([nom, n]) => ({ nom, n }));

    const count = (pred: (r: (typeof rows)[number]) => boolean) => rows.filter(pred).length;
    const stats = {
      total: rows.length,
      par_sens: { arrivee: count((r) => r.sens === "arrivee"), depart: count((r) => r.sens === "depart"), interne: count((r) => r.sens === "interne") },
      par_confidentialite: { normal: count((r) => r.confidentialite === "normal"), confidentiel: count((r) => r.confidentialite === "confidentiel"), secret: count((r) => r.confidentialite === "secret") },
      en_cours: openRows.filter((r) => r.statut !== "suspendu").length,
      suspendus: count((r) => r.statut === "suspendu"),
      clos: count((r) => r.statut === "clos"),
      annules: count((r) => r.statut === "annule"),
      en_retard: openRows.filter((r) => r.affectations.some((a) => a.echeance && a.echeance.getTime() < now)).length,
      delai_moyen_traitement_jours: delaiMoyenJours,
      taux_dans_les_delais_pct: tauxDansLesDelais,
      decharges_attendues: dechargesAttendues.length,
      decharges_en_retard: dechargesEnRetard,
      sans_responsable: count((r) => !r.affectations.some((a) => a.role === "principal") && !closed(r.statut)),
      sans_echeance: openRows.filter((r) => r.affectations.length > 0 && !r.affectations.some((a) => a.echeance)).length,
      par_direction: parDirection,
      top_correspondants: topCorrespondants,
    };
    if (q.export === "1") {
      await writeAuditLog({ userId: ctx.userId, action: "export", entityType: "courrier_statistiques", entityId: `${q.du ?? ""}:${q.au ?? ""}`, newValues: { total: rows.length }, ipAddress: request.ip });
    }
    return reply.send(stats);
  });

  // ════════════════════════════════════════════════════════════════════════
  // LOT 3 — COMMUNICATION INTERNE (notes de service, circulaires, accusés).
  // ════════════════════════════════════════════════════════════════════════

  // ─── Modèles institutionnels ─────────────────────────────────────────────
  fastify.get("/api/v1/courrier/modeles", { preHandler: requirePermission("courrier", "consultation") }, async (_request, reply) => {
    const modeles = await getCourrierTemplates();
    return reply.send(modeles);
  });
  const templateSchema = z.object({ key: z.string().min(1).max(60), label: z.string().min(1).max(120), categorie: z.string().max(60), objetModele: z.string().max(500), corpsModele: z.string().max(8000) });
  fastify.put("/api/v1/courrier/modeles", { preHandler: requirePermission("courrier", "administration") }, async (request, reply) => {
    const parsed = z.object({ modeles: z.array(templateSchema).max(50) }).safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ code: "invalid_body", message: "Modèles invalides.", details: parsed.error.flatten() });
    const next = await setCourrierTemplates(parsed.data.modeles as CourrierTemplate[], { id: request.user!.id, ip: request.ip });
    return reply.send(next);
  });

  // ─── Diffuser une note interne (créer + numéro INT + ventiler) ───────────
  // Un pôle rédige une note de service / circulaire / transmission / information
  // et la diffuse à des directions/personnes (action, avis ou information). La
  // consultation d'une note ne vaut NI approbation NI validation (docs/07 §4.4).
  const interneSchema = z.object({
    categorie_interne: z.enum(CATEGORIE_INTERNE),
    objet: z.string().min(1).max(500),
    corps: z.string().max(8000).optional(),
    confidentialite: z.nativeEnum(CourrierConfidentialite).default("normal"),
    priorite: z.nativeEnum(CourrierPriorite).default("normale"),
    service_emetteur_id: z.string().uuid().optional(),
    date_effet: z.string().min(4).optional(),
    date_limite: z.string().min(4).optional(),
    destinataires: z
      .array(z.object({ direction_id: z.string().uuid().optional(), user_id: z.string().uuid().optional(), role: z.nativeEnum(AffectationRole).default("informe") }))
      .default([]),
  });
  fastify.post("/api/v1/courrier/interne", { preHandler: requirePermission("courrier", "saisie") }, async (request, reply) => {
    const parsed = interneSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ code: "invalid_body", message: "Note interne incomplète.", details: parsed.error.flatten() });
    const b = parsed.data;
    const me = request.user!.id;
    for (const t of b.destinataires) {
      if (!t.direction_id && !t.user_id) return reply.code(400).send({ code: "invalid_target", message: "Chaque destinataire vise une direction ou une personne." });
    }
    const principals = b.destinataires.filter((t) => t.role === "principal").length;
    if (principals > 1) return reply.code(409).send({ code: "principal_unique", message: "Une note n'a qu'un seul responsable principal." });

    const result = await prisma.$transaction(async (tx) => {
      const numero = await nextCourrierNumber("INT", tx);
      const created = await tx.courrier.create({
        data: {
          sens: "interne",
          objet: b.objet,
          corps: b.corps ?? null,
          categorieInterne: b.categorie_interne,
          confidentialite: b.confidentialite,
          priorite: b.priorite,
          statut: b.destinataires.length ? "affecte" : "enregistre",
          numero,
          serviceEmetteurId: b.service_emetteur_id ?? null,
          dateEffet: b.date_effet ? new Date(b.date_effet) : null,
          dateLimite: b.date_limite ? new Date(b.date_limite) : null,
          createdBy: me,
        },
      });
      if (b.destinataires.length) {
        await tx.courrierAffectation.createMany({
          data: b.destinataires.map((t) => ({ courrierId: created.id, directionId: t.direction_id ?? null, userId: t.user_id ?? null, role: t.role, affectePar: me })),
        });
      }
      return created;
    });
    await writeAuditLog({ userId: me, action: "create", entityType: "courrier", entityId: result.id, newValues: { interne: b.categorie_interne, numero: result.numero, destinataires: b.destinataires.length }, ipAddress: request.ip });
    await reindexCourrier(result.id).catch(() => {});
    const recipientIds = [...new Set(b.destinataires.map((t) => t.user_id).filter((x): x is string => !!x))];
    if (recipientIds.length) {
      await notifyUsers({ userIds: recipientIds, type: "annonce", priority: b.priorite === "urgente" ? "high" : "medium", title: `📣 ${b.categorie_interne === "circulaire" ? "Circulaire" : b.categorie_interne === "note_service" ? "Note de service" : "Note interne"} : ${b.objet}`, body: "Une note interne vous est diffusée. Ouvrez « Courrier interne » pour la consulter et en accuser réception.", entityType: "courrier", entityId: result.id }).catch(() => {});
    }
    const full = await loadCourrier(result.id);
    const ctx = await buildCourrierCtx(request.user!);
    const actors = await resolveActors(full!.affectations.map((a) => a.userId));
    return reply.code(201).send(serialize(full!, ctx, actors));
  });

  // ─── Accusé de consultation / réception (par le destinataire) ─────────────
  // Le destinataire nommé reconnaît avoir pris connaissance / reçu. Cela
  // n'emporte NI approbation NI validation : c'est une simple traçabilité.
  const accuseSchema = z.object({ type: z.enum(["consultation", "reception"]).default("consultation") });
  fastify.post("/api/v1/courrier/:id/accuser", { preHandler: requirePermission("courrier", "consultation") }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const parsed = accuseSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ code: "invalid_body", message: "Type d'accusé invalide." });
    const me = request.user!.id;
    const c = await loadCourrier(id);
    if (!c) return reply.code(404).send({ code: "not_found", message: "Courrier introuvable." });
    const ctx = await buildCourrierCtx(request.user!);
    if (!inScope(toAccessView(c), ctx)) return reply.code(404).send({ code: "not_found", message: "Courrier introuvable." });
    // On n'accuse QUE sa propre affectation (le destinataire nommé).
    const mine = c.affectations.find((a) => a.userId === me && !a.accuseLe);
    if (!mine) return reply.code(409).send({ code: "rien_a_accuser", message: "Aucune affectation à votre nom en attente d'accusé sur ce courrier." });
    await prisma.courrierAffectation.update({ where: { id: mine.id }, data: { accuseLe: new Date(), accuseType: parsed.data.type, accusePar: me, contributionStatut: mine.role === "informe" ? "sans_objet" : mine.contributionStatut } });
    await writeAuditLog({ userId: me, action: "update", entityType: "courrier_affectation", entityId: mine.id, newValues: { accuse: parsed.data.type }, ipAddress: request.ip });
    const full = await loadCourrier(id);
    const actors = await resolveActors(full!.affectations.map((a) => a.userId));
    return reply.send(serialize(full!, ctx, actors));
  });

  // ════════════════════════════════════════════════════════════════════════
  // LOT 4 — GED AVANCÉE (recherche plein texte, texte des pièces, archivage).
  // ════════════════════════════════════════════════════════════════════════

  // ─── Recherche plein texte (PostgreSQL natif) ────────────────────────────
  // Bornée aux courriers dont l'utilisateur peut VOIR LE CONTENU : un courrier
  // protégé ne remonte jamais à un non-habilité (critère n°13, pas de fuite).
  fastify.get("/api/v1/courrier/recherche", { preHandler: requirePermission("courrier", "consultation") }, async (request, reply) => {
    const q = (request.query as { q?: string }).q?.trim() ?? "";
    if (q.length < 2) return reply.send([]);
    const ctx = await buildCourrierCtx(request.user!);
    // 1) Candidats par index plein texte (ts_rank), bornés.
    const hits = await prisma.$queryRaw<{ id: string }[]>`
      SELECT "id"
      FROM "courriers"
      WHERE "deleted_at" IS NULL
        AND "search_tsv" @@ plainto_tsquery('french', ${q})
      ORDER BY ts_rank("search_tsv", plainto_tsquery('french', ${q})) DESC
      LIMIT 100
    `;
    if (hits.length === 0) return reply.send([]);
    const ids = hits.map((h) => h.id);
    const order = new Map(ids.map((id, i) => [id, i]));
    // 2) Recharge dans le périmètre d'accès, puis ne garde que les contenus visibles.
    const rows = await prisma.courrier.findMany({ where: { AND: [scopeWhere(ctx), { id: { in: ids } }] }, include: courrierInclude });
    const visibles = rows
      .filter((c) => canViewContent(toAccessView(c), ctx))
      .sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
    return reply.send(visibles.map((c) => serialize(c, ctx)));
  });

  // ─── Indexer / extraire le texte d'une pièce (GED) ───────────────────────
  // Deux voies : fournir le texte (ex. résultat d'un OCR externe pour un scan),
  // OU demander l'extraction automatique (PDF à couche texte / fichier texte).
  const pieceTexteSchema = z.object({ texte: z.string().max(400_000).optional(), extraire: z.boolean().optional() });
  fastify.post("/api/v1/courrier/:id/pieces/:documentId/texte", { preHandler: requirePermission("courrier", "saisie") }, async (request, reply) => {
    const { id, documentId } = request.params as { id: string; documentId: string };
    const parsed = pieceTexteSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ code: "invalid_body", message: "Texte de pièce invalide." });
    const me = request.user!.id;
    const c = await loadCourrier(id);
    if (!c) return reply.code(404).send({ code: "not_found", message: "Courrier introuvable." });
    const ctx = await buildCourrierCtx(request.user!);
    if (!inScope(toAccessView(c), ctx)) return reply.code(404).send({ code: "not_found", message: "Courrier introuvable." });
    // La pièce doit appartenir à ce courrier (Document entity_type="courrier").
    const doc = await prisma.document.findFirst({ where: { id: documentId, entityType: "courrier", entityId: id, deletedAt: null }, select: { id: true } });
    if (!doc) return reply.code(404).send({ code: "piece_introuvable", message: "Pièce introuvable pour ce courrier." });

    let texte = parsed.data.texte?.trim() ?? "";
    let source = "manuel";
    if (!texte && parsed.data.extraire) {
      const extracted = await extractDocumentText(documentId);
      if (!extracted) return reply.code(422).send({ code: "extraction_impossible", message: "Impossible d'extraire le texte (scan image sans couche texte, ou format non pris en charge). Fournissez le texte manuellement si un OCR externe est disponible." });
      texte = extracted.text;
      source = extracted.source;
    }
    if (!texte) return reply.code(400).send({ code: "texte_requis", message: "Fournissez un texte, ou demandez l'extraction automatique." });

    await prisma.courrierPieceText.upsert({
      where: { documentId },
      update: { extrait: texte.slice(0, 200_000), source, extractedAt: new Date() },
      create: { courrierId: id, documentId, extrait: texte.slice(0, 200_000), source },
    });
    await reindexCourrier(id).catch(() => {});
    await writeAuditLog({ userId: me, action: "update", entityType: "courrier_piece_text", entityId: documentId, newValues: { source, length: texte.length }, ipAddress: request.ip });
    return reply.send({ ok: true, source, length: texte.length });
  });

  // ─── Réindexer un courrier (reconstruit son texte indexé) ─────────────────
  fastify.post("/api/v1/courrier/:id/reindexer", { preHandler: requirePermission("courrier", "saisie") }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const c = await loadCourrier(id);
    if (!c) return reply.code(404).send({ code: "not_found", message: "Courrier introuvable." });
    const ctx = await buildCourrierCtx(request.user!);
    if (!inScope(toAccessView(c), ctx)) return reply.code(404).send({ code: "not_found", message: "Courrier introuvable." });
    await reindexCourrier(id);
    return reply.send({ ok: true });
  });

  // ─── Archiver un courrier clos/annulé ────────────────────────────────────
  fastify.post("/api/v1/courrier/:id/archiver", { preHandler: requirePermission("courrier", "administration") }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const me = request.user!.id;
    const c = await prisma.courrier.findFirst({ where: { id, deletedAt: null } });
    if (!c) return reply.code(404).send({ code: "not_found", message: "Courrier introuvable." });
    if (!(["clos", "annule"] as CourrierStatut[]).includes(c.statut)) {
      return reply.code(409).send({ code: "non_clos", message: "Seul un courrier clos ou annulé peut être archivé." });
    }
    if (c.archiveLe) return reply.code(409).send({ code: "deja_archive", message: "Courrier déjà archivé." });
    await prisma.courrier.update({ where: { id }, data: { archiveLe: new Date(), archivePar: me } });
    await writeAuditLog({ userId: me, action: "status_change", entityType: "courrier", entityId: id, newValues: { archive: true }, ipAddress: request.ip });
    const full = await loadCourrier(id);
    const ctx = await buildCourrierCtx(request.user!);
    return reply.send(serialize(full!, ctx));
  });

  // ─── Archives + éligibilité à l'épuration (conservation, suppression logique seule) ─
  // Liste les courriers archivés et calcule, selon les durées de conservation
  // paramétrées (gouvernance), ceux dont la durée est dépassée — SANS rien
  // supprimer : la purge reste une décision de gouvernance (V2 §8/§9).
  fastify.get("/api/v1/courrier/archives", { preHandler: requirePermission("courrier", "consultation") }, async (request, reply) => {
    const ctx = await buildCourrierCtx(request.user!);
    const gov = await getCourrierGovernance();
    const rows = await prisma.courrier.findMany({
      where: { AND: [scopeWhere(ctx), { archiveLe: { not: null } }] },
      include: courrierInclude,
      orderBy: { archiveLe: "desc" },
      take: 500,
    });
    const now = Date.now();
    const conservationDays = (sens: string) => (sens === "arrivee" ? gov.conservationJoursParSens.arrivee : sens === "depart" ? gov.conservationJoursParSens.depart : gov.conservationJoursParSens.interne);
    return reply.send(
      rows.map((c) => {
        const base = serialize(c, ctx);
        const jours = conservationDays(c.sens);
        const refDate = c.clotureLe ?? c.archiveLe ?? c.createdAt;
        const eligibleLe = new Date(refDate.getTime() + jours * 86400000);
        return { ...base, conservation_jours: jours, epuration_eligible_le: eligibleLe, epuration_eligible: eligibleLe.getTime() <= now };
      }),
    );
  });

  // ════════════════════════════════════════════════════════════════════════
  // PIÈCES JOINTES SCANNÉES (dépôt des documents : courrier arrivé/parti,
  // décharges, note interne). Réutilise la GED (Document/DocumentVersion avec
  // entity_type="courrier"). Le « genre » est encodé en préfixe du titre
  // (comme les pièces de correction) : [courrier:<kind>].
  // ════════════════════════════════════════════════════════════════════════
  const PIECE_KINDS = ["courrier_arrive", "courrier_depart", "decharge", "piece_interne", "autre"] as const;
  const PIECE_KIND_LABEL: Record<string, string> = {
    courrier_arrive: "Courrier arrivé (scan)",
    courrier_depart: "Courrier au départ (scan)",
    decharge: "Décharge / accusé (scan)",
    piece_interne: "Note interne (scan)",
    autre: "Pièce jointe",
  };
  function parsePieceKind(title: string): { kind: string; name: string } {
    const m = /^\[courrier:([a-z_]+)\]\s*(.*)$/.exec(title);
    return m ? { kind: m[1], name: m[2] } : { kind: "autre", name: title };
  }

  // Dépôt d'un scan sur un courrier (multipart). Champs : kind, title?, et pour
  // une décharge : preuve (bool) + preuve_type/deposant_nom/reference pour créer
  // aussi l'entrée de preuve ; index (bool) pour indexer le texte extrait.
  fastify.post("/api/v1/courrier/:id/pieces", { preHandler: requirePermission("courrier", "saisie") }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const c = await loadCourrier(id);
    if (!c) return reply.code(404).send({ code: "not_found", message: "Courrier introuvable." });
    const ctx = await buildCourrierCtx(request.user!);
    if (!inScope(toAccessView(c), ctx)) return reply.code(404).send({ code: "not_found", message: "Courrier introuvable." });
    const file = await request.file();
    if (!file) return reply.code(400).send({ code: "fichier_requis", message: "Aucun fichier reçu." });
    const field = (name: string): string | undefined => (file.fields[name] as { value?: string } | undefined)?.value;
    const kind = PIECE_KINDS.includes((field("kind") ?? "") as (typeof PIECE_KINDS)[number]) ? (field("kind") as string) : "autre";
    const me = request.user!.id;
    const buffer = await file.toBuffer();
    const stored = await storeFile(buffer, file.filename);
    const title = `[courrier:${kind}] ${field("title")?.trim() || file.filename}`;

    const doc = await prisma.document.create({
      data: { entityType: "courrier", entityId: id, category: "piece_etape", confidentiality: "interne", title, createdBy: me, updatedBy: me },
    });
    await prisma.documentVersion.create({
      data: { documentId: doc.id, versionNumber: 1, filePath: stored.filePath, fileSize: stored.fileSize, mimeType: file.mimetype, sha256Hash: stored.sha256Hash, changeSummary: PIECE_KIND_LABEL[kind], uploadedBy: me },
    });
    // Décharge : créer aussi l'entrée de preuve rattachée au scan.
    if (kind === "decharge" && field("preuve") === "true") {
      const pt = (field("preuve_type") ?? "decharge_depart") as PreuveType;
      await prisma.courrierPreuve.create({
        data: { courrierId: id, type: (["accuse_arrivee", "decharge_depart", "recepisse", "suivi_transporteur", "confirmation_documentee", "transfert_interne"].includes(pt) ? pt : "decharge_depart") as PreuveType, documentId: doc.id, recueLe: new Date(), agentUserId: me, deposantNom: field("deposant_nom") ?? null, reference: field("reference") ?? null, createdBy: me },
      });
    }
    // Indexation best-effort du texte (PDF à couche texte / fichier texte).
    if (field("index") !== "false") {
      const extracted = await extractDocumentText(doc.id).catch(() => null);
      if (extracted) {
        await prisma.courrierPieceText.upsert({ where: { documentId: doc.id }, update: { extrait: extracted.text.slice(0, 200_000), source: extracted.source, extractedAt: new Date() }, create: { courrierId: id, documentId: doc.id, extrait: extracted.text.slice(0, 200_000), source: extracted.source } });
        await reindexCourrier(id).catch(() => {});
      }
    }
    await writeAuditLog({ userId: me, action: "create", entityType: "courrier_piece", entityId: doc.id, newValues: { courrierId: id, kind }, ipAddress: request.ip });
    return reply.code(201).send({ id: doc.id, kind, title: parsePieceKind(title).name, mime: file.mimetype });
  });

  // Liste des pièces d'un courrier (métadonnées + dernière version téléchargeable).
  fastify.get("/api/v1/courrier/:id/pieces", { preHandler: requirePermission("courrier", "consultation") }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const c = await loadCourrier(id);
    if (!c) return reply.code(404).send({ code: "not_found", message: "Courrier introuvable." });
    const ctx = await buildCourrierCtx(request.user!);
    // Les pièces sont du CONTENU : réservées aux habilités (confidentialité serveur).
    if (!canViewContent(toAccessView(c), ctx)) return reply.send([]);
    const docs = await prisma.document.findMany({
      where: { entityType: "courrier", entityId: id, deletedAt: null },
      orderBy: { createdAt: "asc" },
      select: { id: true, title: true, createdAt: true, versions: { orderBy: { versionNumber: "desc" }, take: 1, select: { id: true, mimeType: true, fileSize: true } } },
    });
    const indexed = new Set((await prisma.courrierPieceText.findMany({ where: { courrierId: id }, select: { documentId: true } })).map((x) => x.documentId));
    return reply.send(
      docs.map((d) => {
        const k = parsePieceKind(d.title);
        return { id: d.id, kind: k.kind, kind_label: PIECE_KIND_LABEL[k.kind] ?? "Pièce", nom: k.name, mime: d.versions[0]?.mimeType ?? null, taille: d.versions[0]?.fileSize ?? null, version_id: d.versions[0]?.id ?? null, depose_le: d.createdAt, indexe: indexed.has(d.id) };
      }),
    );
  });

  // Téléchargement d'une pièce (dernière version) — habilité uniquement.
  fastify.get("/api/v1/courrier/:id/pieces/:documentId/download", { preHandler: requirePermission("courrier", "consultation") }, async (request, reply) => {
    const { id, documentId } = request.params as { id: string; documentId: string };
    const c = await loadCourrier(id);
    if (!c) return reply.code(404).send({ code: "not_found", message: "Courrier introuvable." });
    const ctx = await buildCourrierCtx(request.user!);
    if (!canViewContent(toAccessView(c), ctx)) return reply.code(403).send({ code: "forbidden", message: "Contenu protégé." });
    const doc = await prisma.document.findFirst({ where: { id: documentId, entityType: "courrier", entityId: id, deletedAt: null }, select: { versions: { orderBy: { versionNumber: "desc" }, take: 1 } } });
    const v = doc?.versions[0];
    if (!v) return reply.code(404).send({ code: "not_found", message: "Pièce introuvable." });
    const buffer = await readStoredFile(v.filePath);
    await writeAuditLog({ userId: ctx.userId, action: "view_sensitive", entityType: "courrier_piece", entityId: documentId, ipAddress: request.ip }).catch(() => {});
    reply.header("content-type", v.mimeType);
    return reply.send(buffer);
  });

  // ════════════════════════════════════════════════════════════════════════
  // DG → RH : « Écrire à la RH » (raccourci Pilotage). Passe par le module
  // Courrier (courrier INTERNE, aucun circuit parallèle). Réservé au DG.
  // ════════════════════════════════════════════════════════════════════════
  const DG_WRITE_ROLES = ["DIR_GENERAL", "ADMIN_GENERAL"];

  // Statut lisible par le DG : Envoyé → Lu → Traité (d'après le courrier interne).
  function rhDemandeStatut(c: { statut: CourrierStatut; clotureLe: Date | null; affectations: { role: string; accuseLe: Date | null }[] }): { etat: "envoye" | "lu" | "traite"; lu_le: Date | null; traite_le: Date | null } {
    const princ = c.affectations.find((a) => a.role === "principal");
    const lu = princ?.accuseLe ?? null;
    const traite = c.statut === "clos" ? c.clotureLe : null;
    return { etat: traite ? "traite" : lu ? "lu" : "envoye", lu_le: lu, traite_le: traite };
  }

  const ecrireRhSchema = z.object({
    objet: z.string().min(1).max(500),
    message: z.string().min(1).max(8000),
    priorite: z.enum(["normale", "urgente"]).default("normale"),
  });
  fastify.post("/api/v1/courrier/ecrire-rh", { preHandler: requirePermission("courrier", "saisie") }, async (request, reply) => {
    const me = request.user!.id;
    // Contrôle côté API : réservé au DG (en plus du masquage côté interface).
    if (!request.user!.roles.some((r) => DG_WRITE_ROLES.includes(r))) {
      return reply.code(403).send({ code: "dg_seulement", message: "Ce raccourci est réservé à la Direction générale." });
    }
    const parsed = ecrireRhSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ code: "invalid_body", message: "Objet et message sont obligatoires." });
    const b = parsed.data;

    // Département RH (destinataire) + département du DG (service émetteur).
    const rhDept = await prisma.department.findFirst({ where: { code: "RH", deletedAt: null }, select: { id: true } });
    if (!rhDept) return reply.code(409).send({ code: "rh_absente", message: "Le service RH n'est pas configuré. Prévenez l'administrateur." });
    const moi = await prisma.user.findUnique({ where: { id: me }, select: { employee: { select: { departmentId: true } } } });

    const result = await prisma.$transaction(async (tx) => {
      const numero = await nextCourrierNumber("INT", tx);
      const created = await tx.courrier.create({
        data: {
          sens: "interne",
          objet: b.objet,
          corps: b.message,
          categorieInterne: "information",
          confidentialite: "normal",
          priorite: b.priorite === "urgente" ? "urgente" : "normale",
          statut: "affecte",
          numero,
          canal: "dg_vers_rh",
          serviceEmetteurId: moi?.employee?.departmentId ?? null,
          createdBy: me,
        },
      });
      await tx.courrierAffectation.create({ data: { courrierId: created.id, directionId: rhDept.id, role: "principal", consigne: "Message de la Direction générale", affectePar: me } });
      return created;
    });
    await reindexCourrier(result.id).catch(() => {});
    await writeAuditLog({ userId: me, action: "create", entityType: "courrier", entityId: result.id, newValues: { ecrire_rh: true, numero: result.numero, priorite: b.priorite }, ipAddress: request.ip });
    // Notifier les agents RH (in-app + temps réel Socket.IO + push).
    await notifyRole({ roleCode: BUREAU_ROLE, type: "annonce", priority: b.priorite === "urgente" ? "high" : "medium", title: `✉️ Message de la Direction générale${b.priorite === "urgente" ? " — URGENT" : ""}`, body: `La DG vous écrit : « ${b.objet} ». Ouvrez le Service de courrier pour le lire et le traiter.`, entityType: "courrier", entityId: result.id }).catch(() => {});
    return reply.code(201).send({ id: result.id, numero: result.numero, etat: "envoye" });
  });

  // Suivi, pour le DG, de ses messages à la RH (Envoyé → Lu → Traité).
  fastify.get("/api/v1/courrier/mes-demandes-rh", { preHandler: requirePermission("courrier", "consultation") }, async (request, reply) => {
    const me = request.user!.id;
    const rows = await prisma.courrier.findMany({
      where: { deletedAt: null, canal: "dg_vers_rh", createdBy: me },
      orderBy: { createdAt: "desc" },
      take: 200,
      select: { id: true, numero: true, objet: true, priorite: true, statut: true, createdAt: true, clotureLe: true, affectations: { where: { deletedAt: null }, select: { role: true, accuseLe: true } } },
    });
    return reply.send(
      rows.map((c) => {
        const st = rhDemandeStatut(c);
        return { id: c.id, numero: c.numero, objet: c.objet, priorite: c.priorite, etat: st.etat, envoye_le: c.createdAt, lu_le: st.lu_le, traite_le: st.traite_le };
      }),
    );
  });
}
