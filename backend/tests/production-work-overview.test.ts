import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";
import { createUserWithRole, extractSessionCookie } from "./helpers.js";
import type { FastifyInstance } from "fastify";

// D-138 — Vue de SUPERVISION « Travaux de production par infographe », réservée au
// DG : il voit la charge de production de chaque infographe / maquettiste, au lieu
// d'un tableau personnel vide. Même calcul que la vue personnelle, par personne.

describe("Supervision production par infographe (DG)", () => {
  let app: FastifyInstance;
  let dgCookie: string;
  let adminId: string;
  let infoId: string;
  let correcteurId: string;
  let manuscriptId: string;
  const s = Math.random().toString(36).slice(2, 7);

  const login = async (username: string, password: string) => {
    const r = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { username, password } });
    return extractSessionCookie(r.cookies.map((c) => `${c.name}=${c.value}`));
  };

  beforeAll(async () => {
    app = await buildApp();
    dgCookie = await login("admin", process.env.ADMIN_INITIAL_PASSWORD ?? "TestAdmin123!"); // admin = ADMIN_GENERAL
    adminId = (await prisma.user.findUniqueOrThrow({ where: { username: "admin" } })).id;

    infoId = (await createUserWithRole(`povinfo_${s}`, "RESP_INFOGRAPHIE", "Info1!pass")).id;
    correcteurId = (await createUserWithRole(`povcorr_${s}`, "CORRECTEUR", "Corr1!pass")).id;

    // Ouvrage positionné à l'étape Infographie, confiée à l'infographe (tâche active).
    const infoStatus = await prisma.workflowStatus.findUniqueOrThrow({ where: { code: "INFOGRAPHIE" } });
    const m = await prisma.manuscript.create({ data: { manuscriptNumber: `MS-POV-${s}`, title: `Supervision ${s}`, language: "fr", statusId: infoStatus.id, ownerId: adminId, receivedAt: new Date(), createdBy: adminId, updatedBy: adminId } });
    manuscriptId = m.id;
    await prisma.manuscriptStep.create({ data: { manuscriptId, statusId: infoStatus.id, responsibleId: infoId, plannedStart: new Date() } });
  });

  afterAll(async () => {
    await prisma.manuscriptStep.deleteMany({ where: { manuscriptId } }).catch(() => {});
    await prisma.manuscript.deleteMany({ where: { id: manuscriptId } }).catch(() => {});
    await prisma.userRole.deleteMany({ where: { userId: { in: [infoId, correcteurId] } } }).catch(() => {});
    await prisma.user.deleteMany({ where: { id: { in: [infoId, correcteurId] } } }).catch(() => {});
    await app.close();
    await prisma.$disconnect();
  });

  it("refuse la vue de supervision à un non-DG (403)", async () => {
    const corrCookie = await login(`povcorr_${s}`, "Corr1!pass");
    const r = await app.inject({ method: "GET", url: "/api/v1/production-work/overview", headers: { cookie: corrCookie } });
    expect(r.statusCode).toBe(403);
  });

  it("le DG voit la charge de production, groupée par infographe", async () => {
    const r = await app.inject({ method: "GET", url: "/api/v1/production-work/overview", headers: { cookie: dgCookie } });
    expect(r.statusCode).toBe(200);
    const people = r.json().people as Array<{ id: string; name: string; items: Array<{ manuscript_id: string; step_code: string; bucket: string }> }>;
    // L'infographe figure dans la liste…
    const mine = people.find((p) => p.id === infoId);
    expect(mine).toBeTruthy();
    // …et son ouvrage à l'étape Infographie apparaît comme travail de production.
    expect(mine!.items.some((it) => it.manuscript_id === manuscriptId && it.step_code === "INFOGRAPHIE")).toBe(true);
  });
});
