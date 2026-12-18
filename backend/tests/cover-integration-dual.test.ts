import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";
import { createUserWithRole, extractSessionCookie } from "./helpers.js";
import type { FastifyInstance } from "fastify";

// Régression (remontée vidéo opérateur 18/12) : l'infographe clique « ✔️ Intégrée »
// sur une correction de COUVERTURE et « ça reste figé, ça ne réagit pas », ce qui
// l'empêche de déposer les fichiers finaux.
//
// Cause : l'écran « Mes intégrations » propose l'ouvrage à DEUX profils — l'infographe
// DÉSIGNÉ (coverIntegratorId) ET le responsable de l'étape Infographie — mais
// l'habilitation serveur ne retenait que le désigné DÈS QU'IL ÉTAIT RENSEIGNÉ,
// refusant (403) le responsable d'étape alors que le bouton lui était proposé.
//
// Correctif : l'habilitation accepte désormais l'UN OU L'AUTRE (comme la liste).

describe("Couverture — l'infographe responsable d'étape peut intégrer même si un autre est désigné", () => {
  let app: FastifyInstance;
  let adminCookie: string;
  let adminId: string;
  let stepInfographId: string; // responsable de l'étape Infographie
  let stepInfographCookie: string;
  let designatedId: string; // infographe DÉSIGNÉ (coverIntegratorId), une autre personne
  let designatedCookie: string;
  let manuscriptId: string;
  let idCoverA: string;
  let idCoverB: string;
  const s = Math.random().toString(36).slice(2, 7);

  const login = async (username: string, password: string) => {
    const r = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { username, password } });
    return extractSessionCookie(r.cookies.map((c) => `${c.name}=${c.value}`));
  };

  beforeAll(async () => {
    app = await buildApp();
    adminCookie = await login("admin", process.env.ADMIN_INITIAL_PASSWORD ?? "TestAdmin123!");
    adminId = (await prisma.user.findUniqueOrThrow({ where: { username: "admin" } })).id;

    stepInfographId = (await createUserWithRole(`covstep_${s}`, "RESP_INFOGRAPHIE", "Step1!pass")).id;
    stepInfographCookie = await login(`covstep_${s}`, "Step1!pass");
    designatedId = (await createUserWithRole(`covdes_${s}`, "RESP_INFOGRAPHIE", "Des1!pass")).id;
    designatedCookie = await login(`covdes_${s}`, "Des1!pass");

    const st = await prisma.workflowStatus.findUniqueOrThrow({ where: { code: "CORRECTION" } });
    const m = await prisma.manuscript.create({ data: { manuscriptNumber: `MS-COVD-${s}`, title: `CovDual ${s}`, language: "fr", statusId: st.id, ownerId: adminId, receivedAt: new Date(), createdBy: adminId, updatedBy: adminId } });
    manuscriptId = m.id;

    // Étape Infographie confiée à stepInfograph…
    const infoStatus = await prisma.workflowStatus.findUniqueOrThrow({ where: { code: "INFOGRAPHIE" } });
    await prisma.manuscriptStep.create({ data: { manuscriptId, statusId: infoStatus.id, responsibleId: stepInfographId } });
    // …mais un AUTRE infographe est DÉSIGNÉ comme intégrateur de couverture.
    await app.inject({ method: "PUT", url: `/api/v1/manuscripts/${manuscriptId}/cover-integrator`, headers: { cookie: adminCookie }, payload: { user_id: designatedId } });

    const jobCover = await prisma.aiReadingJob.create({ data: { manuscriptId, workType: "couverture", promptKey: "couverture", promptVersion: 1, model: "claude-haiku-4-5", status: "termine", launchedBy: adminId, reportText: "rapport couverture" } });
    const covA = await prisma.correctionAnomaly.create({ data: { jobId: jobCover.id, manuscriptId, number: 1, severity: "C1", face: "1ere", proposal: "corriger le titre", status: "acceptee" } });
    const covB = await prisma.correctionAnomaly.create({ data: { jobId: jobCover.id, manuscriptId, number: 2, severity: "C2", face: "4eme", proposal: "corriger le résumé", status: "acceptee" } });
    idCoverA = covA.id; idCoverB = covB.id;
  });

  afterAll(async () => {
    await prisma.correctionAnomaly.deleteMany({ where: { manuscriptId } }).catch(() => {});
    await prisma.aiReadingJob.deleteMany({ where: { manuscriptId } }).catch(() => {});
    await prisma.manuscriptStep.deleteMany({ where: { manuscriptId } }).catch(() => {});
    await prisma.manuscript.deleteMany({ where: { id: manuscriptId } }).catch(() => {});
    await prisma.userRole.deleteMany({ where: { userId: { in: [stepInfographId, designatedId] } } }).catch(() => {});
    await prisma.user.deleteMany({ where: { id: { in: [stepInfographId, designatedId] } } }).catch(() => {});
    await app.close();
    await prisma.$disconnect();
  });

  it("l'ouvrage est proposé AUX DEUX dans « Mes intégrations » (branche couverture)", async () => {
    for (const cookie of [stepInfographCookie, designatedCookie]) {
      const r = await app.inject({ method: "GET", url: "/api/v1/my-correction-integrations", headers: { cookie } });
      const rows = r.json().manuscripts as Array<{ id: string; branch: string }>;
      expect(rows.some((x) => x.id === manuscriptId && x.branch === "couverture")).toBe(true);
    }
  });

  it("le responsable de l'étape Infographie peut cocher « Intégrée » (plus de 403 « figé »)", async () => {
    const r = await app.inject({ method: "PATCH", url: `/api/v1/correction-anomalies/${idCoverA}/integration`, headers: { cookie: stepInfographCookie }, payload: { integration_status: "integree" } });
    expect(r.statusCode).toBe(200);
    const row = await prisma.correctionAnomaly.findUniqueOrThrow({ where: { id: idCoverA } });
    expect(row.integrationStatus).toBe("integree");
    expect(row.integratedById).toBe(stepInfographId);
  });

  it("l'infographe DÉSIGNÉ peut aussi cocher « Intégrée »", async () => {
    const r = await app.inject({ method: "PATCH", url: `/api/v1/correction-anomalies/${idCoverB}/integration`, headers: { cookie: designatedCookie }, payload: { integration_status: "integree" } });
    expect(r.statusCode).toBe(200);
    const row = await prisma.correctionAnomaly.findUniqueOrThrow({ where: { id: idCoverB } });
    expect(row.integrationStatus).toBe("integree");
    expect(row.integratedById).toBe(designatedId);
  });

  it("un tiers sans lien avec l'ouvrage reste refusé (403)", async () => {
    const outsiderId = (await createUserWithRole(`covout_${s}`, "RESP_INFOGRAPHIE", "Out1!pass")).id;
    const outsiderCookie = await login(`covout_${s}`, "Out1!pass");
    const r = await app.inject({ method: "PATCH", url: `/api/v1/correction-anomalies/${idCoverA}/integration`, headers: { cookie: outsiderCookie }, payload: { integration_status: "a_revoir", note: "à revoir" } });
    expect(r.statusCode).toBe(403);
    expect(r.json().code).toBe("not_integrator");
    await prisma.userRole.deleteMany({ where: { userId: outsiderId } }).catch(() => {});
    await prisma.user.deleteMany({ where: { id: outsiderId } }).catch(() => {});
  });

  it("la clôture d'intégration couverture est ouverte au responsable d'étape (habilitation)", async () => {
    // closed:false (réouverture) n'exige pas le fichier final : teste l'habilitation seule.
    const r = await app.inject({ method: "PUT", url: `/api/v1/manuscripts/${manuscriptId}/integration-closure`, headers: { cookie: stepInfographCookie }, payload: { branch: "couverture", closed: false } });
    expect(r.statusCode).toBe(200);
  });
});
