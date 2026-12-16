import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";
import { extractSessionCookie, createUserWithRole } from "./helpers.js";

// ════════════════════════════════════════════════════════════════════════════
// MODULE COURRIER — Lot 4 « GED avancée » (D-126).
// Couvre : recherche plein texte native (objet/corps + texte indexé des pièces),
// confidentialité (un courrier protégé ne fuit pas dans la recherche d'un
// non-habilité), archivage avancé + éligibilité à l'épuration (conservation).
// ════════════════════════════════════════════════════════════════════════════

const PWD = "Courrier4#2026";
const rnd = () => Math.random().toString(36).slice(2, 7);

async function login(app: FastifyInstance, username: string, password: string): Promise<string> {
  const r = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { username, password } });
  if (r.statusCode !== 200) throw new Error(`login ${username} → ${r.statusCode}`);
  return extractSessionCookie(r.cookies.map((c) => `${c.name}=${c.value}`));
}

describe("Module Courrier — Lot 4 (GED avancée)", () => {
  let app: FastifyInstance;
  const s = rnd();
  let bureauCookie: string;
  let dgCookie: string;
  let otherCookie: string;
  const createdCourriers: string[] = [];
  const createdDocs: string[] = [];

  beforeAll(async () => {
    app = await buildApp();
    await createUserWithRole(`c4_bureau_${s}`, "ASSISTANT_EDITORIAL", PWD);
    await createUserWithRole(`c4_dg_${s}`, "DIR_GENERAL", PWD);
    await createUserWithRole(`c4_other_${s}`, "RESP_COMMERCIAL", PWD);
    bureauCookie = await login(app, `c4_bureau_${s}`, PWD);
    dgCookie = await login(app, `c4_dg_${s}`, PWD);
    otherCookie = await login(app, `c4_other_${s}`, PWD);
  });

  afterAll(async () => {
    const ids = createdCourriers;
    await prisma.courrierPieceText.deleteMany({ where: { courrierId: { in: ids } } }).catch(() => {});
    await prisma.courrierAffectation.deleteMany({ where: { courrierId: { in: ids } } }).catch(() => {});
    await prisma.courrier.deleteMany({ where: { id: { in: ids } } }).catch(() => {});
    for (const u of [`c4_bureau_${s}`, `c4_dg_${s}`, `c4_other_${s}`]) {
      const user = await prisma.user.findUnique({ where: { username: u } });
      if (user) {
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

  // ─── Recherche plein texte sur les métadonnées / le corps ────────────────────
  it("trouve un courrier par un mot de son objet (indexation automatique à la création)", async () => {
    const mot = `zorglub${s}`;
    const r = await create(bureauCookie, { sens: "arrivee", objet: `Dossier ${mot} urgent` });
    expect(r.statusCode).toBe(201);
    const id = (r.json() as { id: string }).id;
    const res = await app.inject({ method: "GET", url: `/api/v1/courrier/recherche?q=${mot}`, headers: { cookie: bureauCookie } });
    expect(res.statusCode).toBe(200);
    const hits = res.json() as { id: string }[];
    expect(hits.some((h) => h.id === id)).toBe(true);
  });

  // ─── Indexation du texte d'une pièce → recherche ─────────────────────────────
  it("indexe le texte fourni d'une pièce et le rend trouvable par la recherche", async () => {
    const r = await create(bureauCookie, { sens: "arrivee", objet: `Avec pièce ${s}` });
    const id = (r.json() as { id: string }).id;
    // Pièce jointe (Document rattaché au courrier) + version.
    const admin = await prisma.user.findFirstOrThrow({ where: { username: "admin" } });
    const doc = await prisma.document.create({ data: { entityType: "courrier", entityId: id, category: "piece_etape", title: `Scan ${s}`, createdBy: admin.id, updatedBy: admin.id } });
    createdDocs.push(doc.id);
    await prisma.documentVersion.create({ data: { documentId: doc.id, versionNumber: 1, filePath: `test/scan-${s}.pdf`, fileSize: 10, mimeType: "application/pdf", sha256Hash: "0".repeat(64), uploadedBy: admin.id } });

    const motPiece = `cryptonite${s}`;
    const put = await app.inject({ method: "POST", url: `/api/v1/courrier/${id}/pieces/${doc.id}/texte`, headers: { cookie: bureauCookie }, payload: { texte: `Contenu scanné contenant ${motPiece} important.` } });
    expect(put.statusCode).toBe(200);
    expect((put.json() as { source: string }).source).toBe("manuel");

    const res = await app.inject({ method: "GET", url: `/api/v1/courrier/recherche?q=${motPiece}`, headers: { cookie: bureauCookie } });
    expect((res.json() as { id: string }[]).some((h) => h.id === id)).toBe(true);
  });

  // ─── Confidentialité : pas de fuite dans la recherche ────────────────────────
  it("un courrier secret ne remonte pas dans la recherche d'un non-habilité, mais oui pour la DG", async () => {
    const mot = `topsecret${s}`;
    const r = await create(dgCookie, { sens: "arrivee", objet: `Note ${mot}`, corps: `Corps ${mot}`, confidentialite: "secret" });
    const id = (r.json() as { id: string }).id;
    // La DG le trouve.
    const dg = await app.inject({ method: "GET", url: `/api/v1/courrier/recherche?q=${mot}`, headers: { cookie: dgCookie } });
    expect((dg.json() as { id: string }[]).some((h) => h.id === id)).toBe(true);
    // Une direction non concernée ne le trouve PAS (pas de fuite — critère 13).
    const other = await app.inject({ method: "GET", url: `/api/v1/courrier/recherche?q=${mot}`, headers: { cookie: otherCookie } });
    expect((other.json() as { id: string }[]).some((h) => h.id === id)).toBe(false);
  });

  // ─── Archivage avancé + éligibilité à l'épuration ────────────────────────────
  it("archive un courrier clos et calcule l'éligibilité à l'épuration (sans rien supprimer)", async () => {
    const r = await create(bureauCookie, { sens: "arrivee", objet: `À archiver ${s}` });
    const id = (r.json() as { id: string }).id;
    await app.inject({ method: "POST", url: `/api/v1/courrier/${id}/enregistrer`, headers: { cookie: bureauCookie }, payload: {} });
    await app.inject({ method: "POST", url: `/api/v1/courrier/${id}/statut`, headers: { cookie: bureauCookie }, payload: { statut: "traite" } });

    // Un courrier non clos ne peut pas être archivé.
    const tooEarly = await app.inject({ method: "POST", url: `/api/v1/courrier/${id}/archiver`, headers: { cookie: dgCookie } });
    expect(tooEarly.statusCode).toBe(409);

    await app.inject({ method: "POST", url: `/api/v1/courrier/${id}/statut`, headers: { cookie: bureauCookie }, payload: { statut: "clos", resultat_cloture: "Classé." } });
    const arch = await app.inject({ method: "POST", url: `/api/v1/courrier/${id}/archiver`, headers: { cookie: dgCookie } });
    expect(arch.statusCode).toBe(200);
    expect((arch.json() as { archive_le: string | null }).archive_le).toBeTruthy();
    // Deux fois → refusé.
    const twice = await app.inject({ method: "POST", url: `/api/v1/courrier/${id}/archiver`, headers: { cookie: dgCookie } });
    expect(twice.statusCode).toBe(409);
    // Toujours présent en base (suppression logique seule).
    expect((await prisma.courrier.findUnique({ where: { id } }))?.deletedAt).toBeNull();

    const archives = await app.inject({ method: "GET", url: "/api/v1/courrier/archives", headers: { cookie: dgCookie } });
    expect(archives.statusCode).toBe(200);
    const row = (archives.json() as { id: string; conservation_jours: number; epuration_eligible: boolean; epuration_eligible_le: string }[]).find((x) => x.id === id);
    expect(row).toBeTruthy();
    expect(row!.conservation_jours).toBeGreaterThan(0);
    // Fraîchement clôturé → PAS encore éligible à l'épuration.
    expect(row!.epuration_eligible).toBe(false);
  });
});
