import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";
import { createUserWithRole, extractSessionCookie } from "./helpers.js";
import type { FastifyInstance } from "fastify";

// Décision opérateur (18/12/2026, D-130 corrigée en D-131) : « l'infographe est
// en même temps le MAQUETTISTE ». On donne au Maquettiste (pôle Maquette / mise
// en page) la même « cote » que l'infographe pour la CORRECTION DE COUVERTURE :
// il peut être DÉSIGNÉ intégrateur de couverture, figurer dans la liste des
// candidats, et cocher « Intégrée ».

describe("Couverture — le maquettiste a la même cote que l'infographe", () => {
  let app: FastifyInstance;
  let adminCookie: string;
  let adminId: string;
  let maqId: string;
  let maqCookie: string;
  let manuscriptId: string;
  let idCoverA: string;
  const s = Math.random().toString(36).slice(2, 7);

  const login = async (username: string, password: string) => {
    const r = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { username, password } });
    return extractSessionCookie(r.cookies.map((c) => `${c.name}=${c.value}`));
  };

  beforeAll(async () => {
    app = await buildApp();
    adminCookie = await login("admin", process.env.ADMIN_INITIAL_PASSWORD ?? "TestAdmin123!");
    adminId = (await prisma.user.findUniqueOrThrow({ where: { username: "admin" } })).id;

    maqId = (await createUserWithRole(`maq_${s}`, "MAQUETTISTE", "Maq1!pass")).id;
    maqCookie = await login(`maq_${s}`, "Maq1!pass");

    const st = await prisma.workflowStatus.findUniqueOrThrow({ where: { code: "CORRECTION" } });
    const m = await prisma.manuscript.create({ data: { manuscriptNumber: `MS-COVQ-${s}`, title: `CovMaq ${s}`, language: "fr", statusId: st.id, ownerId: adminId, receivedAt: new Date(), createdBy: adminId, updatedBy: adminId } });
    manuscriptId = m.id;

    const jobCover = await prisma.aiReadingJob.create({ data: { manuscriptId, workType: "couverture", promptKey: "couverture", promptVersion: 1, model: "claude-haiku-4-5", status: "termine", launchedBy: adminId, reportText: "rapport couverture" } });
    const covA = await prisma.correctionAnomaly.create({ data: { jobId: jobCover.id, manuscriptId, number: 1, severity: "C1", face: "1ere", proposal: "corriger le titre", status: "acceptee" } });
    idCoverA = covA.id;
  });

  afterAll(async () => {
    await prisma.correctionAnomaly.deleteMany({ where: { manuscriptId } }).catch(() => {});
    await prisma.aiReadingJob.deleteMany({ where: { manuscriptId } }).catch(() => {});
    await prisma.manuscript.deleteMany({ where: { id: manuscriptId } }).catch(() => {});
    await prisma.userRole.deleteMany({ where: { userId: maqId } }).catch(() => {});
    await prisma.user.deleteMany({ where: { id: maqId } }).catch(() => {});
    await app.close();
    await prisma.$disconnect();
  });

  it("le maquettiste figure dans la liste des intégrateurs de couverture possibles", async () => {
    const list = (await app.inject({ method: "GET", url: "/api/v1/cover-integrators", headers: { cookie: adminCookie } })).json() as Array<{ id: string }>;
    expect(list.some((u) => u.id === maqId)).toBe(true);
  });

  it("on peut DÉSIGNER le maquettiste comme intégrateur de couverture (plus de invalid_integrator)", async () => {
    const r = await app.inject({ method: "PUT", url: `/api/v1/manuscripts/${manuscriptId}/cover-integrator`, headers: { cookie: adminCookie }, payload: { user_id: maqId } });
    expect(r.statusCode).toBe(200);
    const get = (await app.inject({ method: "GET", url: `/api/v1/manuscripts/${manuscriptId}/cover-integrator`, headers: { cookie: adminCookie } })).json();
    expect(get.integrator?.id).toBe(maqId);
  });

  it("le maquettiste désigné voit l'ouvrage dans « Mes intégrations » et coche « Intégrée »", async () => {
    const mine = (await app.inject({ method: "GET", url: "/api/v1/my-correction-integrations", headers: { cookie: maqCookie } })).json().manuscripts as Array<{ id: string; branch: string }>;
    expect(mine.some((x) => x.id === manuscriptId && x.branch === "couverture")).toBe(true);

    const r = await app.inject({ method: "PATCH", url: `/api/v1/correction-anomalies/${idCoverA}/integration`, headers: { cookie: maqCookie }, payload: { integration_status: "integree" } });
    expect(r.statusCode).toBe(200);
    const row = await prisma.correctionAnomaly.findUniqueOrThrow({ where: { id: idCoverA } });
    expect(row.integrationStatus).toBe("integree");
    expect(row.integratedById).toBe(maqId);
  });
});
