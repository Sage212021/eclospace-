import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";
import { extractSessionCookie, createUserWithRole } from "./helpers.js";

// ════════════════════════════════════════════════════════════════════════════
// DG → RH : « Écrire à la RH » (D-128). Le message part comme courrier INTERNE,
// la RH est notifiée, le DG suit Envoyé → Lu → Traité. Réservé au DG (API + UI).
// ════════════════════════════════════════════════════════════════════════════

const PWD = "EcrireRH#2026";
const rnd = () => Math.random().toString(36).slice(2, 7);

async function login(app: FastifyInstance, username: string, password: string): Promise<string> {
  const r = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { username, password } });
  if (r.statusCode !== 200) throw new Error(`login ${username} → ${r.statusCode}`);
  return extractSessionCookie(r.cookies.map((c) => `${c.name}=${c.value}`));
}

describe("Courrier — Écrire à la RH (DG → RH, D-128)", () => {
  let app: FastifyInstance;
  const s = rnd();
  let dgCookie: string;
  let rhCookie: string;
  let autreCookie: string; // direction non-DG
  let rhId: string;
  const created: string[] = [];

  beforeAll(async () => {
    app = await buildApp();
    await createUserWithRole(`erh_dg_${s}`, "DIR_GENERAL", PWD);
    rhId = (await createUserWithRole(`erh_rh_${s}`, "RESP_RH", PWD)).id;
    await createUserWithRole(`erh_autre_${s}`, "RESP_FINANCE", PWD);
    dgCookie = await login(app, `erh_dg_${s}`, PWD);
    rhCookie = await login(app, `erh_rh_${s}`, PWD);
    autreCookie = await login(app, `erh_autre_${s}`, PWD);
  });

  afterAll(async () => {
    await prisma.courrierAffectation.deleteMany({ where: { courrierId: { in: created } } }).catch(() => {});
    await prisma.courrier.deleteMany({ where: { id: { in: created } } }).catch(() => {});
    for (const u of [`erh_dg_${s}`, `erh_rh_${s}`, `erh_autre_${s}`]) {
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

  it("un non-DG ne peut pas écrire à la RH (API refuse)", async () => {
    const r = await app.inject({ method: "POST", url: "/api/v1/courrier/ecrire-rh", headers: { cookie: autreCookie }, payload: { objet: "Test", message: "Test" } });
    expect(r.statusCode).toBe(403);
  });

  it("le DG écrit → la RH est notifiée → Lu à l'ouverture → Traité à la clôture", async () => {
    // Le DG envoie.
    const rhNotifsBefore = await prisma.notification.count({ where: { userId: rhId } });
    const send = await app.inject({ method: "POST", url: "/api/v1/courrier/ecrire-rh", headers: { cookie: dgCookie }, payload: { objet: `Point RH ${s}`, message: "Merci de préparer la note de service.", priorite: "urgente" } });
    expect(send.statusCode).toBe(201);
    const { id, numero, etat } = send.json() as { id: string; numero: string; etat: string };
    created.push(id);
    expect(numero).toMatch(/^INT-\d{4}-\d{4}$/);
    expect(etat).toBe("envoye");

    // La RH est notifiée.
    const rhNotifsAfter = await prisma.notification.count({ where: { userId: rhId } });
    expect(rhNotifsAfter).toBeGreaterThan(rhNotifsBefore);

    // Suivi DG : au départ « Envoyé ».
    const suivi1 = await app.inject({ method: "GET", url: "/api/v1/courrier/mes-demandes-rh", headers: { cookie: dgCookie } });
    const row1 = (suivi1.json() as { id: string; etat: string; lu_le: string | null }[]).find((x) => x.id === id)!;
    expect(row1.etat).toBe("envoye");
    expect(row1.lu_le).toBeNull();

    // La RH ouvre le courrier → passe « Lu ».
    const open = await app.inject({ method: "GET", url: `/api/v1/courrier/${id}`, headers: { cookie: rhCookie } });
    expect(open.statusCode).toBe(200);
    const suivi2 = await app.inject({ method: "GET", url: "/api/v1/courrier/mes-demandes-rh", headers: { cookie: dgCookie } });
    const row2 = (suivi2.json() as { id: string; etat: string; lu_le: string | null }[]).find((x) => x.id === id)!;
    expect(row2.etat).toBe("lu");
    expect(row2.lu_le).toBeTruthy();

    // La RH clôture (traite) → passe « Traité ».
    const close = await app.inject({ method: "POST", url: `/api/v1/courrier/${id}/statut`, headers: { cookie: rhCookie }, payload: { statut: "traite" } });
    expect(close.statusCode).toBe(200);
    const clos = await app.inject({ method: "POST", url: `/api/v1/courrier/${id}/statut`, headers: { cookie: rhCookie }, payload: { statut: "clos", resultat_cloture: "Note préparée." } });
    expect(clos.statusCode).toBe(200);
    const suivi3 = await app.inject({ method: "GET", url: "/api/v1/courrier/mes-demandes-rh", headers: { cookie: dgCookie } });
    const row3 = (suivi3.json() as { id: string; etat: string; traite_le: string | null }[]).find((x) => x.id === id)!;
    expect(row3.etat).toBe("traite");
    expect(row3.traite_le).toBeTruthy();
  });
});
