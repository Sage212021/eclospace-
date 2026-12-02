import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";
import { createUserWithRole, extractSessionCookie } from "./helpers.js";

// Caisse secondaire (régie d'avance) — suivi simple du solde (D-091) :
// solde = Σ approvisionnements − Σ dépenses (mouvements non annulés) ; une dépense
// ne peut pas rendre la caisse négative ; annulation logique d'un mouvement.

const PWD = "CaisseTest123!";
const rnd = () => Math.random().toString(36).slice(2, 7);

describe("caisse secondaire — suivi du solde", () => {
  let app: FastifyInstance;
  let admin = "";
  let magasinier = "";
  let registerId = "";
  const movementIds: string[] = [];

  const login = async (u: string, p = PWD) => {
    const r = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { username: u, password: p } });
    return extractSessionCookie(r.cookies.map((c) => `${c.name}=${c.value}`));
  };

  beforeAll(async () => {
    app = await buildApp();
    const mag = `mag_${rnd()}`;
    await createUserWithRole(mag, "MAGASINIER", PWD);
    admin = await login("admin", "TestAdmin123!");
    magasinier = await login(mag);
    const list = await app.inject({ method: "GET", url: "/api/v1/cash-registers", headers: { cookie: admin } });
    registerId = (list.json() as { id: string; code: string }[]).find((r) => r.code === "CAISSE_SEC")!.id;
  });

  afterAll(async () => {
    await prisma.cashMovement.deleteMany({ where: { id: { in: movementIds } } });
    await app.close();
  });

  async function record(payload: Record<string, unknown>, cookie = admin) {
    const r = await app.inject({ method: "POST", url: `/api/v1/cash-registers/${registerId}/movements`, headers: { cookie }, payload });
    if (r.statusCode === 201) movementIds.push(r.json().id);
    return r;
  }
  async function balance() {
    const r = await app.inject({ method: "GET", url: `/api/v1/cash-registers/${registerId}/movements`, headers: { cookie: admin } });
    return (r.json() as { balance: number }).balance;
  }

  it("le solde = approvisionnements − dépenses", async () => {
    const start = await balance();
    await record({ type: "approvisionnement", amount: 100_000, label: "Dotation DG" });
    await record({ type: "depense", amount: 30_000, label: "Fournitures" });
    expect(await balance()).toBeCloseTo(start + 70_000, 2);
  });

  it("une dépense supérieure au solde est refusée (409, solde insuffisant)", async () => {
    const current = await balance();
    const r = await record({ type: "depense", amount: current + 1_000, label: "Trop cher" });
    expect(r.statusCode).toBe(409);
    expect(r.json().code).toBe("insufficient_balance");
    // Le solde n'a pas bougé.
    expect(await balance()).toBeCloseTo(current, 2);
  });

  it("annuler un mouvement le retire du solde", async () => {
    const before = await balance();
    const appro = await record({ type: "approvisionnement", amount: 50_000, label: "À annuler" });
    expect(appro.statusCode).toBe(201);
    expect(await balance()).toBeCloseTo(before + 50_000, 2);
    const cancel = await app.inject({
      method: "POST",
      url: `/api/v1/cash-registers/${registerId}/movements/${appro.json().id}/cancel`,
      headers: { cookie: admin },
      payload: { reason: "Erreur de saisie" },
    });
    expect(cancel.statusCode).toBe(200);
    // Retour au solde d'avant l'approvisionnement annulé.
    expect(await balance()).toBeCloseTo(before, 2);
  });

  it("un rôle non habilité (finance:saisie) ne peut pas enregistrer de mouvement (403)", async () => {
    const r = await app.inject({ method: "POST", url: `/api/v1/cash-registers/${registerId}/movements`, headers: { cookie: magasinier }, payload: { type: "approvisionnement", amount: 1_000, label: "X" } });
    expect(r.statusCode).toBe(403);
  });

  it("un montant nul ou négatif est refusé (400)", async () => {
    const r = await record({ type: "approvisionnement", amount: 0, label: "Zéro" });
    expect(r.statusCode).toBe(400);
  });
});
