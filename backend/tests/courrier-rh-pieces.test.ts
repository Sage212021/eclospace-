import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";
import { extractSessionCookie, createUserWithRole } from "./helpers.js";

// ════════════════════════════════════════════════════════════════════════════
// MODULE COURRIER — Guichet unique RH (verrouillage) + dépôt des pièces scannées (D-127).
// Décision opérateur (16/12/2026) : le guichet unique est tenu par la RH (RESP_RH),
// plus par le Secrétariat éditorial, qui redevient un service ordinaire. On vérifie
// le verrouillage ET le dépôt/téléchargement des pièces (scans).
// ════════════════════════════════════════════════════════════════════════════

const PWD = "CourrierRH#2026";
const rnd = () => Math.random().toString(36).slice(2, 7);

async function login(app: FastifyInstance, username: string, password: string): Promise<string> {
  const r = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { username, password } });
  if (r.statusCode !== 200) throw new Error(`login ${username} → ${r.statusCode}`);
  return extractSessionCookie(r.cookies.map((c) => `${c.name}=${c.value}`));
}

function multipart(fields: Record<string, string>, fileName: string, contentType: string, content: Buffer) {
  const boundary = "----ecl" + Math.random().toString(36).slice(2);
  const parts: Buffer[] = [];
  for (const [k, v] of Object.entries(fields)) parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${fileName}"\r\nContent-Type: ${contentType}\r\n\r\n`));
  parts.push(content, Buffer.from(`\r\n--${boundary}--\r\n`));
  return { body: Buffer.concat(parts), contentType: `multipart/form-data; boundary=${boundary}` };
}

describe("Module Courrier — guichet RH + pièces scannées (D-127)", () => {
  let app: FastifyInstance;
  const s = rnd();
  let rhCookie: string; // RESP_RH = guichet unique
  let secrCookie: string; // ASSISTANT_EDITORIAL = service ordinaire (verrouillé)
  let otherCookie: string; // RESP_COMMERCIAL = direction non concernée
  const createdCourriers: string[] = [];

  beforeAll(async () => {
    app = await buildApp();
    await createUserWithRole(`rh_guichet_${s}`, "RESP_RH", PWD);
    await createUserWithRole(`rh_secr_${s}`, "ASSISTANT_EDITORIAL", PWD);
    await createUserWithRole(`rh_other_${s}`, "RESP_COMMERCIAL", PWD);
    rhCookie = await login(app, `rh_guichet_${s}`, PWD);
    secrCookie = await login(app, `rh_secr_${s}`, PWD);
    otherCookie = await login(app, `rh_other_${s}`, PWD);
  });

  afterAll(async () => {
    const ids = createdCourriers;
    await prisma.courrierPieceText.deleteMany({ where: { courrierId: { in: ids } } }).catch(() => {});
    await prisma.courrierPreuve.deleteMany({ where: { courrierId: { in: ids } } }).catch(() => {});
    await prisma.courrierAffectation.deleteMany({ where: { courrierId: { in: ids } } }).catch(() => {});
    await prisma.courrier.deleteMany({ where: { id: { in: ids } } }).catch(() => {});
    for (const u of [`rh_guichet_${s}`, `rh_secr_${s}`, `rh_other_${s}`]) {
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

  // ─── Verrouillage : seul le guichet RH enregistre ────────────────────────────
  it("le Secrétariat peut saisir mais NE PEUT PLUS enregistrer (verrouillé) ; la RH le peut", async () => {
    // Le Secrétariat (service ordinaire) crée un brouillon d'arrivée (saisie OK).
    const r = await create(secrCookie, { sens: "arrivee", objet: `Pli reçu ${s}` });
    expect(r.statusCode).toBe(201);
    const id = (r.json() as { id: string }).id;
    // … mais ne peut pas lui attribuer de numéro (plus de validation).
    const blocked = await app.inject({ method: "POST", url: `/api/v1/courrier/${id}/enregistrer`, headers: { cookie: secrCookie }, payload: {} });
    expect(blocked.statusCode).toBe(403);
    // Le guichet RH, lui, enregistre.
    const ok = await app.inject({ method: "POST", url: `/api/v1/courrier/${id}/enregistrer`, headers: { cookie: rhCookie }, payload: {} });
    expect(ok.statusCode).toBe(200);
    expect((ok.json() as { numero: string }).numero).toMatch(/^ARR-\d{4}-\d{4}$/);
  });

  // ─── La RH voit tout (guichet), une direction ne voit que le sien ────────────
  it("la RH voit tous les courriers (guichet) ; une direction non concernée ne voit pas celui d'une autre", async () => {
    const r = await create(secrCookie, { sens: "arrivee", objet: `Interne secrétariat ${s}` });
    const id = (r.json() as { id: string }).id;
    // La RH (guichet) voit le détail.
    const rh = await app.inject({ method: "GET", url: `/api/v1/courrier/${id}`, headers: { cookie: rhCookie } });
    expect(rh.statusCode).toBe(200);
    // Une direction non concernée ne le voit pas (hors périmètre).
    const other = await app.inject({ method: "GET", url: `/api/v1/courrier/${id}`, headers: { cookie: otherCookie } });
    expect(other.statusCode).toBe(404);
  });

  // ─── Dépôt d'une pièce scannée (courrier arrivé) + liste + téléchargement ────
  it("dépose un scan de courrier arrivé, le liste et le télécharge", async () => {
    const r = await create(rhCookie, { sens: "arrivee", objet: `Avec scan ${s}` });
    const id = (r.json() as { id: string }).id;
    const mp = multipart({ kind: "courrier_arrive" }, "pli.txt", "text/plain", Buffer.from(`Texte du pli scanné motcle${s}`));
    const up = await app.inject({ method: "POST", url: `/api/v1/courrier/${id}/pieces`, headers: { cookie: rhCookie, "content-type": mp.contentType }, payload: mp.body });
    expect(up.statusCode).toBe(201);
    expect((up.json() as { kind: string }).kind).toBe("courrier_arrive");

    const list = await app.inject({ method: "GET", url: `/api/v1/courrier/${id}/pieces`, headers: { cookie: rhCookie } });
    const pieces = list.json() as { id: string; kind: string; indexe: boolean }[];
    expect(pieces.length).toBe(1);
    expect(pieces[0].kind).toBe("courrier_arrive");
    // Un fichier texte est indexé → recherche plein texte le retrouve.
    const search = await app.inject({ method: "GET", url: `/api/v1/courrier/recherche?q=motcle${s}`, headers: { cookie: rhCookie } });
    expect((search.json() as { id: string }[]).some((h) => h.id === id)).toBe(true);

    // Téléchargement de la pièce.
    const dl = await app.inject({ method: "GET", url: `/api/v1/courrier/${id}/pieces/${pieces[0].id}/download`, headers: { cookie: rhCookie } });
    expect(dl.statusCode).toBe(200);
    expect(dl.body).toContain("pli scanné");

    // Une direction non concernée ne peut ni lister ni télécharger la pièce.
    const otherList = await app.inject({ method: "GET", url: `/api/v1/courrier/${id}/pieces`, headers: { cookie: otherCookie } });
    expect((otherList.json() as unknown[]).length).toBe(0);
    const otherDl = await app.inject({ method: "GET", url: `/api/v1/courrier/${id}/pieces/${pieces[0].id}/download`, headers: { cookie: otherCookie } });
    expect([403, 404]).toContain(otherDl.statusCode);
  });

  // ─── Décharge avec scan : crée aussi l'entrée de preuve ──────────────────────
  it("dépose une décharge scannée qui crée l'entrée de preuve rattachée", async () => {
    const r = await create(rhCookie, { sens: "depart", objet: `Départ à décharger ${s}` });
    const id = (r.json() as { id: string }).id;
    const mp = multipart({ kind: "decharge", preuve: "true", preuve_type: "decharge_depart", deposant_nom: "Coursier Jean", reference: "BORD-77" }, "decharge.txt", "text/plain", Buffer.from("décharge signée"));
    const up = await app.inject({ method: "POST", url: `/api/v1/courrier/${id}/pieces`, headers: { cookie: rhCookie, "content-type": mp.contentType }, payload: mp.body });
    expect(up.statusCode).toBe(201);
    const docId = (up.json() as { id: string }).id;
    const preuves = await prisma.courrierPreuve.findMany({ where: { courrierId: id } });
    expect(preuves.length).toBe(1);
    expect(preuves[0].documentId).toBe(docId);
    expect(preuves[0].reference).toBe("BORD-77");
  });
});
