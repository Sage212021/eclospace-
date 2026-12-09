import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";
import { extractSessionCookie } from "./helpers.js";

const ADMIN_PASSWORD = process.env.ADMIN_INITIAL_PASSWORD ?? "TestAdmin123!";
const rnd = () => Math.random().toString(36).slice(2, 7);

// Convergence amont du BAT exposée à l'écran (D-111) : l'état de validation BAT
// indique CE QUI MANQUE pour ouvrir le bon à tirer, pour un message clair à
// l'infographe (au lieu de « éléments amont manquants » sans détail).
describe("État BAT : convergence amont exposée (D-111)", () => {
  let app: FastifyInstance;
  let adminCookie: string;
  let adminId: string;
  let batStatusId: string;

  const login = async (u: string, p: string) => {
    const r = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { username: u, password: p } });
    return extractSessionCookie(r.cookies.map((c) => `${c.name}=${c.value}`));
  };

  beforeAll(async () => {
    app = await buildApp();
    adminCookie = await login("admin", ADMIN_PASSWORD);
    adminId = (await prisma.user.findUniqueOrThrow({ where: { username: "admin" } })).id;
    batStatusId = (await prisma.workflowStatus.findUniqueOrThrow({ where: { code: "VALIDATION_BAT" } })).id;
  });
  afterAll(async () => { await app.close(); await prisma.$disconnect(); });

  const state = async (id: string) =>
    (await app.inject({ method: "GET", url: `/api/v1/manuscripts/${id}/bat-validation-state`, headers: { cookie: adminCookie } })).json() as {
      bat_convergence_missing?: string[]; bat_can_open?: boolean; bat_open?: boolean;
    };

  it("sans éléments amont : la liste des manquants est renseignée et bat_can_open est faux", async () => {
    const m = await prisma.manuscript.create({
      data: { manuscriptNumber: `MS-CVG-${rnd()}`, title: `Cvg ${rnd()}`, language: "fr", statusId: batStatusId, ownerId: adminId, origin: "soumission", receivedAt: new Date() },
    });
    const s = await state(m.id);
    expect(s.bat_can_open).toBe(false);
    expect(Array.isArray(s.bat_convergence_missing)).toBe(true);
    expect(s.bat_convergence_missing!.length).toBeGreaterThan(0);
    // Au minimum : ISBN/métadonnées + fiche technique + couverture manquants.
    expect(s.bat_convergence_missing).toContain("isbn_metadonnees_incomplet");
    expect(s.bat_convergence_missing).toContain("fiche_technique_incomplete");
    expect(s.bat_convergence_missing).toContain("couverture_non_conforme_ou_sans_droits");
  });

  it("tous les éléments amont prêts : plus de manquants, bat_can_open devient vrai", async () => {
    const genreId = (await prisma.genre.findFirstOrThrow()).id;
    const m = await prisma.manuscript.create({
      data: { manuscriptNumber: `MS-CVG-${rnd()}`, title: `Cvg ${rnd()}`, language: "fr", statusId: batStatusId, ownerId: adminId, origin: "soumission", receivedAt: new Date(), genreId },
    });
    await prisma.productionSpecs.create({ data: { manuscriptId: m.id, trimFormat: "16x24", finalPages: 200, paperInterior: "Offset 80g", paperCover: "Couché 250g", binding: "dos carré collé", spineNeedsRecalc: false } });
    await prisma.imageAsset.create({ data: { manuscriptId: m.id, type: "couverture_1", technicalOk: true, rightsOrigin: "creation_interne" } });
    await prisma.isbn.create({ data: { isbn13: `97899${Math.floor(Math.random() * 1e8).toString().padStart(8, "0")}`, format: "print", manuscriptId: m.id, status: "published", assignedAt: new Date() } });
    await prisma.legalDeposit.create({ data: { manuscriptId: m.id, country: "Cameroun", depository: "BN", copiesRequired: 6 } });
    await prisma.workMetadata.create({ data: { manuscriptId: m.id, summary: "Résumé.", weightGrams: 320 } });

    const s = await state(m.id);
    expect(s.bat_convergence_missing).toEqual([]);
    expect(s.bat_can_open).toBe(true);
    expect(s.bat_open).toBe(false);
  });
});
