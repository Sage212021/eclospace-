import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";
import { createUserWithRole, extractSessionCookie } from "./helpers.js";

// « Mes travaux de production » (demande opérateur 01/10) : espace unique listant
// les travaux de production confiés à l'utilisateur, classés par état, avec la
// tâche active et la progression. N'affiche QUE les travaux de l'utilisateur.

const rnd = () => Math.random().toString(36).slice(2, 7);

describe("mes travaux de production", () => {
  let app: FastifyInstance;
  let adminId: string;

  beforeAll(async () => {
    app = await buildApp();
    adminId = (await prisma.user.findUniqueOrThrow({ where: { username: "admin" } })).id;
  });
  afterAll(async () => { await app.close(); await prisma.$disconnect(); });

  async function login(u: string, p: string) {
    const r = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { username: u, password: p } });
    return extractSessionCookie(r.cookies.map((c) => `${c.name}=${c.value}`));
  }
  async function manuscriptAt(code: string, responsibleId: string, opts: { started?: boolean; validatedBy?: string } = {}) {
    const status = await prisma.workflowStatus.findFirstOrThrow({ where: { code } });
    const m = await prisma.manuscript.create({
      data: { manuscriptNumber: `MS-PW-${rnd()}`, title: `Prod ${rnd()}`, statusId: status.id, ownerId: adminId, origin: "soumission", language: "fr", receivedAt: new Date() },
    });
    await prisma.manuscriptStep.create({
      data: {
        manuscriptId: m.id, statusId: status.id, responsibleId,
        actualStart: opts.started || opts.validatedBy ? new Date() : null,
        ...(opts.validatedBy ? { validationBy: opts.validatedBy, validatedAt: new Date() } : {}),
      },
    });
    return m;
  }

  it("classe les travaux : à traiter / en cours / terminés, et reste personnel", async () => {
    const maq = await createUserWithRole(`maq_${rnd()}`, "MAQUETTISTE", "Pwd123!");
    const other = await createUserWithRole(`maq2_${rnd()}`, "MAQUETTISTE", "Pwd123!");
    const cookie = await login(maq.username, "Pwd123!");

    const aTraiter = await manuscriptAt("MISE_EN_PAGE", maq.id, { started: false });
    const enCours = await manuscriptAt("MISE_EN_PAGE", maq.id, { started: true });
    const termine = await manuscriptAt("MISE_EN_PAGE", maq.id, { validatedBy: maq.id });
    const autrui = await manuscriptAt("MISE_EN_PAGE", other.id, { started: true });

    const res = await app.inject({ method: "GET", url: "/api/v1/my-production-work", headers: { cookie } });
    expect(res.statusCode).toBe(200);
    const rows = res.json() as { manuscript_id: string; bucket: string; progression: { done: number; total: number } }[];
    const byId = (id: string) => rows.find((r) => r.manuscript_id === id);

    expect(byId(aTraiter.id)?.bucket).toBe("a_traiter");
    expect(byId(enCours.id)?.bucket).toBe("en_cours");
    expect(byId(termine.id)?.bucket).toBe("termine");
    // Un travail confié à quelqu'un d'autre n'apparaît pas.
    expect(byId(autrui.id)).toBeUndefined();
    // Progression : segment de production à 6 étapes ; le terminé en compte 1.
    expect(byId(termine.id)?.progression.total).toBe(6);
    expect(byId(termine.id)?.progression.done).toBe(1);
    expect(byId(aTraiter.id)?.progression.done).toBe(0);
  });

  it("compte les « Livrés » PAR ÉTAPE : une étape amont (Maquette) n'est pas avalée par l'étape avancée (D-121)", async () => {
    const maq = await createUserWithRole(`maq_${rnd()}`, "MAQUETTISTE", "Pwd123!");
    const cookie = await login(maq.username, "Pwd123!");
    const stMaq = await prisma.workflowStatus.findFirstOrThrow({ where: { code: "MISE_EN_PAGE" } });
    const stInfo = await prisma.workflowStatus.findFirstOrThrow({ where: { code: "INFOGRAPHIE" } });
    const stRef = await prisma.workflowStatus.findFirstOrThrow({ where: { code: "ATTRIBUTION_REFERENCES" } });
    // Ouvrage désormais plus loin (Références), dont la Maquette ET l'Infographie
    // ont été validées par moi : les DEUX étapes amont doivent compter en « livré ».
    const m = await prisma.manuscript.create({
      data: { manuscriptNumber: `MS-MAQ-${rnd()}`, title: `Maq ${rnd()}`, statusId: stRef.id, ownerId: adminId, origin: "soumission", language: "fr", receivedAt: new Date() },
    });
    await prisma.manuscriptStep.create({ data: { manuscriptId: m.id, statusId: stMaq.id, validationBy: maq.id, validatedAt: new Date(), actualEnd: new Date() } });
    await prisma.manuscriptStep.create({ data: { manuscriptId: m.id, statusId: stInfo.id, validationBy: maq.id, validatedAt: new Date(), actualEnd: new Date() } });

    const rows = await (await app.inject({ method: "GET", url: "/api/v1/my-production-work", headers: { cookie } })).json() as { manuscript_id: string; step_code: string; bucket: string }[];
    const maqRow = rows.find((r) => r.manuscript_id === m.id && r.step_code === "MISE_EN_PAGE");
    const infoRow = rows.find((r) => r.manuscript_id === m.id && r.step_code === "INFOGRAPHIE");
    expect(maqRow, "la Maquette validée doit compter en « livré » (plus avalée)").toBeTruthy();
    expect(maqRow?.bucket).toBe("termine");
    expect(infoRow?.bucket).toBe("termine");
  });

  async function coverManuscript(coverIntegratorId: string) {
    const status = await prisma.workflowStatus.findFirstOrThrow({ where: { code: "CORRECTION" } });
    return prisma.manuscript.create({
      data: { manuscriptNumber: `MS-INT-${rnd()}`, title: `Intégration ${rnd()}`, statusId: status.id, ownerId: adminId, origin: "soumission", language: "fr", receivedAt: new Date(), coverIntegratorId },
    });
  }

  it("inclut l'intégration de couverture UNIQUEMENT quand le correcteur a envoyé un rapport", async () => {
    const info = await createUserWithRole(`info_${rnd()}`, "RESP_INFOGRAPHIE", "Pwd123!");
    const cookie = await login(info.username, "Pwd123!");

    // Sans rapport ni correction → rien à faire → ABSENT de la liste.
    const vide = await coverManuscript(info.id);
    // Une simple FICHE de document sans fichier ne suffit pas (le correcteur n'a
    // rien déposé) → toujours ABSENT.
    const ficheVide = await coverManuscript(info.id);
    await prisma.document.create({
      data: { entityType: "manuscript", entityId: ficheVide.id, category: "piece_etape", title: "[correction:couverture_1] (vide)", createdBy: adminId, updatedBy: adminId },
    });
    // Avec un rapport de couverture réellement DÉPOSÉ (fichier) par le correcteur → PRÉSENT.
    const avecRapport = await coverManuscript(info.id);
    const doc = await prisma.document.create({
      data: { entityType: "manuscript", entityId: avecRapport.id, category: "piece_etape", title: "[correction:couverture_1] rapport.pdf", createdBy: adminId, updatedBy: adminId },
    });
    await prisma.documentVersion.create({
      data: { documentId: doc.id, versionNumber: 1, filePath: `test/cov-${avecRapport.id}.pdf`, fileSize: 10, mimeType: "application/pdf", sha256Hash: "0".repeat(64), changeSummary: "Rapport couverture", uploadedBy: adminId },
    });

    const res = await app.inject({ method: "GET", url: "/api/v1/my-production-work", headers: { cookie } });
    const rows = res.json() as { manuscript_id: string; kind: string; step_label: string }[];
    expect(rows.find((r) => r.manuscript_id === vide.id)).toBeUndefined();
    expect(rows.find((r) => r.manuscript_id === ficheVide.id)).toBeUndefined();
    const row = rows.find((r) => r.manuscript_id === avecRapport.id);
    expect(row?.kind).toBe("integration");
    expect(row?.step_label).toContain("Intégration de correction");
  });

  async function depositCoverReport(manuscriptId: string) {
    const doc = await prisma.document.create({
      data: { entityType: "manuscript", entityId: manuscriptId, category: "piece_etape", title: "[correction:couverture_1] rapport.pdf", createdBy: adminId, updatedBy: adminId },
    });
    await prisma.documentVersion.create({
      data: { documentId: doc.id, versionNumber: 1, filePath: `test/cov-${manuscriptId}.pdf`, fileSize: 10, mimeType: "application/pdf", sha256Hash: "0".repeat(64), changeSummary: "Rapport couverture", uploadedBy: adminId },
    });
  }

  it("anti-doublon : une intégration de couverture OUVERTE masque l'étape Infographie active (un seul endroit, D-099)", async () => {
    const info = await createUserWithRole(`info_${rnd()}`, "RESP_INFOGRAPHIE", "Pwd123!");
    const cookie = await login(info.username, "Pwd123!");
    const status = await prisma.workflowStatus.findFirstOrThrow({ where: { code: "INFOGRAPHIE" } });
    const m = await prisma.manuscript.create({
      data: { manuscriptNumber: `MS-DBL-${rnd()}`, title: `Doublon ${rnd()}`, statusId: status.id, ownerId: adminId, origin: "soumission", language: "fr", receivedAt: new Date(), coverIntegratorId: info.id },
    });
    await prisma.manuscriptStep.create({ data: { manuscriptId: m.id, statusId: status.id, responsibleId: info.id, actualStart: new Date() } });
    await depositCoverReport(m.id); // intégration de couverture OUVERTE

    const res = await app.inject({ method: "GET", url: "/api/v1/my-production-work", headers: { cookie } });
    const rows = (res.json() as { manuscript_id: string; kind: string; step_code: string }[]).filter((r) => r.manuscript_id === m.id);
    // Figure UNE fois, dans l'intégration — PAS aussi comme étape Infographie.
    expect(rows.some((r) => r.kind === "integration" && r.step_code === "INTEGRATION_COUVERTURE")).toBe(true);
    expect(rows.some((r) => r.step_code === "INFOGRAPHIE")).toBe(false);
  });

  it("intégration de couverture CLOSE → comptée en « livré » (termine)", async () => {
    const info = await createUserWithRole(`info_${rnd()}`, "RESP_INFOGRAPHIE", "Pwd123!");
    const cookie = await login(info.username, "Pwd123!");
    const status = await prisma.workflowStatus.findFirstOrThrow({ where: { code: "INFOGRAPHIE" } });
    const m = await prisma.manuscript.create({
      data: { manuscriptNumber: `MS-INTC-${rnd()}`, title: `IntClose ${rnd()}`, statusId: status.id, ownerId: adminId, origin: "soumission", language: "fr", receivedAt: new Date(), coverIntegratorId: info.id, coverIntegrationClosedAt: new Date() },
    });
    await depositCoverReport(m.id);

    const res = await app.inject({ method: "GET", url: "/api/v1/my-production-work", headers: { cookie } });
    const intg = (res.json() as { manuscript_id: string; kind: string; bucket: string }[]).find((r) => r.manuscript_id === m.id && r.kind === "integration");
    expect(intg?.bucket).toBe("termine");
  });

  it("chaîne : Impression scopée PAR INFOGRAPHE + traçabilité pour le pôle qui traite (D-119, affine D-100)", async () => {
    const info = await createUserWithRole(`info_${rnd()}`, "RESP_INFOGRAPHIE", "Pwd123!");
    const other = await createUserWithRole(`info2_${rnd()}`, "RESP_INFOGRAPHIE", "Pwd123!");
    const cookieInfo = await login(info.username, "Pwd123!");
    const cookieOther = await login(other.username, "Pwd123!");
    const cookieAdmin = await login("admin", process.env.ADMIN_INITIAL_PASSWORD ?? "TestAdmin123!");
    const status = await prisma.workflowStatus.findFirstOrThrow({ where: { code: "IMPRESSION" } });
    // Ouvrage à l'Impression, PRODUIT par l'infographe `info` (coverIntegratorId).
    const m = await prisma.manuscript.create({
      data: { manuscriptNumber: `MS-IMP-${rnd()}`, title: `Impr ${rnd()}`, statusId: status.id, ownerId: adminId, origin: "soumission", language: "fr", receivedAt: new Date(), coverIntegratorId: info.id },
    });
    const rowOf = async (cookie: string) =>
      (await (await app.inject({ method: "GET", url: "/api/v1/my-production-work", headers: { cookie } })).json() as { manuscript_id: string; step_code: string; locked?: boolean; open_target?: string; detail?: string | null }[]).find((r) => r.manuscript_id === m.id && r.step_code === "IMPRESSION");

    // L'infographe qui l'a produit le SUIT jusqu'au bout, en LECTURE SEULE.
    const rInfo = await rowOf(cookieInfo);
    expect(rInfo, "l'infographe voit son propre ouvrage à l'Impression").toBeTruthy();
    expect(rInfo?.locked).toBe(true);
    expect(rInfo?.open_target).toBe("stock");
    expect(rInfo?.detail ?? "").toContain("suivi");

    // Un AUTRE infographe ne voit PAS cet ouvrage (ce n'est pas le sien).
    expect(await rowOf(cookieOther), "un autre infographe ne voit pas l'ouvrage d'autrui").toBeUndefined();

    // Le pôle qui TRAITE (DG) voit l'ouvrage, NON verrouillé, avec la traçabilité.
    const rAdmin = await rowOf(cookieAdmin);
    expect(rAdmin, "le pôle qui traite voit tout le lot").toBeTruthy();
    expect(rAdmin?.locked).toBe(false);
    expect(rAdmin?.detail ?? "").toContain("Reçu de");
  });

  it("pôle qui traite : voit TOUT le lot mais n'AGIT que sur ses tâches confiées (D-119)", async () => {
    const ed1 = await createUserWithRole(`ed1_${rnd()}`, "DIR_EDITORIAL", "Pwd123!");
    const ed2 = await createUserWithRole(`ed2_${rnd()}`, "DIR_EDITORIAL", "Pwd123!");
    const cookie1 = await login(ed1.username, "Pwd123!");
    const status = await prisma.workflowStatus.findFirstOrThrow({ where: { code: "CONTRACTUALISATION" } });
    const mkAt = async (respId: string) => {
      const m = await prisma.manuscript.create({
        data: { manuscriptNumber: `MS-CT-${rnd()}`, title: `Contr ${rnd()}`, statusId: status.id, ownerId: adminId, origin: "soumission", language: "fr", receivedAt: new Date() },
      });
      await prisma.manuscriptStep.create({ data: { manuscriptId: m.id, statusId: status.id, responsibleId: respId } });
      return m;
    };
    const mine = await mkAt(ed1.id); // confié à MOI
    const autrui = await mkAt(ed2.id); // confié à un AUTRE éditeur

    const rows = await (await app.inject({ method: "GET", url: "/api/v1/my-production-work", headers: { cookie: cookie1 } })).json() as { manuscript_id: string; step_code: string; locked?: boolean; detail?: string | null }[];
    const rowOf = (id: string) => rows.find((r) => r.manuscript_id === id && r.step_code === "CONTRACTUALISATION");

    // ed1 VOIT les deux (tout le lot)...
    expect(rowOf(mine.id), "voit sa propre tâche").toBeTruthy();
    expect(rowOf(autrui.id), "voit aussi la tâche d'autrui (lot complet)").toBeTruthy();
    // ...mais n'AGIT que sur la sienne (l'autre reste en consultation, « confié à »).
    expect(rowOf(mine.id)?.locked).toBe(false);
    expect(rowOf(autrui.id)?.locked).toBe(true);
    expect(rowOf(autrui.id)?.detail ?? "").toContain("confié à");
  });

  it("place en « en attente » une infographie dont la convergence n'est pas atteinte", async () => {
    const info = await createUserWithRole(`info_${rnd()}`, "RESP_INFOGRAPHIE", "Pwd123!");
    const cookie = await login(info.username, "Pwd123!");
    // Pas de fiche technique ni de couverture conforme → convergence incomplète.
    const m = await manuscriptAt("INFOGRAPHIE", info.id, { started: true });

    const res = await app.inject({ method: "GET", url: "/api/v1/my-production-work", headers: { cookie } });
    const row = (res.json() as { manuscript_id: string; bucket: string; blocked_reason: string | null }[]).find((r) => r.manuscript_id === m.id);
    expect(row?.bucket).toBe("en_attente");
    expect(row?.blocked_reason).toBeTruthy();
  });
});
