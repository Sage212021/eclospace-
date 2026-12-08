import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";
import { createUserWithRole, extractSessionCookie } from "./helpers.js";

const ADMIN_PASSWORD = process.env.ADMIN_INITIAL_PASSWORD ?? "TestAdmin123!";
const rnd = () => Math.random().toString(36).slice(2, 7);

// Relancer le parcours COMPLET (archivage, D-105) : un ouvrage du fonds
// (isBackCatalogue) — entré par la « porte catalogue » et donc sans circuit de
// production — repart à l'inscription et traverse TOUTES les étapes marquées.
describe("Relancer le parcours complet (archivage, D-105)", () => {
  let app: FastifyInstance;
  let adminCookie: string;
  let adminId: string;
  let infographeId: string;

  const login = async (u: string, p: string) => {
    const r = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { username: u, password: p } });
    return extractSessionCookie(r.cookies.map((c) => `${c.name}=${c.value}`));
  };

  async function makeBackCatalogue(opts: { withRefStep?: boolean } = {}) {
    const catStatus = await prisma.workflowStatus.findFirstOrThrow({ where: { code: "SUIVI_POST_PUBLICATION" } });
    const m = await prisma.manuscript.create({
      data: {
        manuscriptNumber: `MS-REL-${rnd()}`, title: `Fonds ${rnd()}`, language: "fr",
        statusId: catStatus.id, ownerId: adminId, origin: "soumission",
        receivedAt: new Date("2024-01-01"), publicationDate: new Date("2024-09-01"), isBackCatalogue: true,
      },
    });
    if (opts.withRefStep) {
      const ref = await prisma.workflowStatus.findFirstOrThrow({ where: { code: "ATTRIBUTION_REFERENCES" } });
      await prisma.manuscript.update({ where: { id: m.id }, data: { statusId: ref.id } });
      await prisma.manuscriptStep.create({ data: { manuscriptId: m.id, statusId: ref.id, responsibleId: adminId, actualStart: new Date() } });
    }
    return m;
  }

  beforeAll(async () => {
    app = await buildApp();
    adminCookie = await login("admin", ADMIN_PASSWORD);
    adminId = (await prisma.user.findUniqueOrThrow({ where: { username: "admin" } })).id;
    const info = await createUserWithRole(`info_${rnd()}`, "RESP_INFOGRAPHIE", "InfoGraph123!");
    infographeId = (await prisma.user.findUniqueOrThrow({ where: { username: info.username } })).id;
  });
  afterAll(async () => { await app.close(); await prisma.$disconnect(); });

  it("relance un ouvrage du fonds : repart à la vérification admin, Réception validée, infographe délégué, date retirée, étapes réinitialisées", async () => {
    const m = await makeBackCatalogue({ withRefStep: true });
    const r = await app.inject({
      method: "POST",
      url: `/api/v1/manuscripts/${m.id}/relaunch-circuit`,
      headers: { cookie: adminCookie },
      payload: { reason: "archivage test", cover_integrator_id: infographeId, clear_publication_date: true },
    });
    expect(r.statusCode).toBe(200);

    const reception = await prisma.workflowStatus.findFirstOrThrow({ where: { code: "RECEPTION" } });
    const verif = await prisma.workflowStatus.findFirstOrThrow({ where: { stepOrder: reception.stepOrder + 1 } });
    const after = await prisma.manuscript.findUniqueOrThrow({ where: { id: m.id } });
    expect(after.statusId).toBe(verif.id); // repart au tout début (après la Réception auto-validée)
    expect(after.coverIntegratorId).toBe(infographeId);
    expect(after.publicationDate).toBeNull();
    expect(after.isBackCatalogue).toBe(true); // reste exempté des pré-requis éditoriaux

    // Réception validée (l'inscription vaut validation).
    const recStep = await prisma.manuscriptStep.findUniqueOrThrow({ where: { manuscriptId_statusId: { manuscriptId: m.id, statusId: reception.id } } });
    expect(recStep.validatedAt).not.toBeNull();

    // L'ancienne étape Références est réinitialisée (ni validée ni démarrée) → re-parcourue.
    const ref = await prisma.workflowStatus.findFirstOrThrow({ where: { code: "ATTRIBUTION_REFERENCES" } });
    const refStep = await prisma.manuscriptStep.findUniqueOrThrow({ where: { manuscriptId_statusId: { manuscriptId: m.id, statusId: ref.id } } });
    expect(refStep.validatedAt).toBeNull();
    expect(refStep.actualStart).toBeNull();
  });

  it("ouvrage DÉJÀ publié : conserve/renseigne la vraie date de publication (elle fait foi)", async () => {
    const m = await makeBackCatalogue({ withRefStep: true });
    const r = await app.inject({
      method: "POST", url: `/api/v1/manuscripts/${m.id}/relaunch-circuit`, headers: { cookie: adminCookie },
      payload: { reason: "archivage ouvrage paru", publication_date: "2024" },
    });
    expect(r.statusCode).toBe(200);
    const after = await prisma.manuscript.findUniqueOrThrow({ where: { id: m.id } });
    expect(after.publicationDate).not.toBeNull();
    expect(after.publicationDate!.getUTCFullYear()).toBe(2024);
  });

  it("refuse une date de publication future (400)", async () => {
    const m = await makeBackCatalogue();
    const r = await app.inject({
      method: "POST", url: `/api/v1/manuscripts/${m.id}/relaunch-circuit`, headers: { cookie: adminCookie },
      payload: { reason: "test", publication_date: "2999" },
    });
    expect(r.statusCode).toBe(400);
    expect(r.json().code).toBe("future_publication_date");
  });

  it("refuse « retirer la date » ET une date en même temps (400)", async () => {
    const m = await makeBackCatalogue();
    const r = await app.inject({
      method: "POST", url: `/api/v1/manuscripts/${m.id}/relaunch-circuit`, headers: { cookie: adminCookie },
      payload: { reason: "test", clear_publication_date: true, publication_date: "2024" },
    });
    expect(r.statusCode).toBe(400);
    expect(r.json().code).toBe("publication_date_conflict");
  });

  it("refuse un infographe qui n'en est pas un (400)", async () => {
    const m = await makeBackCatalogue();
    const r = await app.inject({
      method: "POST", url: `/api/v1/manuscripts/${m.id}/relaunch-circuit`, headers: { cookie: adminCookie },
      payload: { reason: "test", cover_integrator_id: adminId },
    });
    expect(r.statusCode).toBe(400);
    expect(r.json().code).toBe("invalid_integrator");
  });

  it("refuse de relancer un ouvrage qui n'est PAS du fonds (409)", async () => {
    const recept = await prisma.workflowStatus.findFirstOrThrow({ where: { code: "RECEPTION" } });
    const m = await prisma.manuscript.create({
      data: { manuscriptNumber: `MS-NRM-${rnd()}`, title: `Normal ${rnd()}`, language: "fr", statusId: recept.id, ownerId: adminId, origin: "soumission", receivedAt: new Date(), isBackCatalogue: false },
    });
    const r = await app.inject({ method: "POST", url: `/api/v1/manuscripts/${m.id}/relaunch-circuit`, headers: { cookie: adminCookie }, payload: { reason: "test" } });
    expect(r.statusCode).toBe(409);
    expect(r.json().code).toBe("not_archivable");
  });

  it("exige un motif (400)", async () => {
    const m = await makeBackCatalogue();
    const r = await app.inject({ method: "POST", url: `/api/v1/manuscripts/${m.id}/relaunch-circuit`, headers: { cookie: adminCookie }, payload: {} });
    expect(r.statusCode).toBe(400);
  });
});
