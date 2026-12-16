import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";
import { extractSessionCookie, createUserWithRole } from "./helpers.js";

// ════════════════════════════════════════════════════════════════════════════
// MODULE COURRIER — Lot 3 « Communication interne » (D-125).
// Couvre : diffusion d'une note interne (numéro INT + ventilation + notification),
// accusé de consultation/réception (traçabilité, ≠ validation), modèles
// institutionnels, confidentialité du corps de la note.
// ════════════════════════════════════════════════════════════════════════════

const PWD = "Courrier3#2026";
const rnd = () => Math.random().toString(36).slice(2, 7);

async function login(app: FastifyInstance, username: string, password: string): Promise<string> {
  const r = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { username, password } });
  if (r.statusCode !== 200) throw new Error(`login ${username} → ${r.statusCode}`);
  return extractSessionCookie(r.cookies.map((c) => `${c.name}=${c.value}`));
}

describe("Module Courrier — Lot 3 (communication interne)", () => {
  let app: FastifyInstance;
  const s = rnd();
  let bureauCookie: string;
  let dgCookie: string;
  let dirCookie: string;
  let otherCookie: string;
  let dirId: string;
  const createdCourriers: string[] = [];

  beforeAll(async () => {
    app = await buildApp();
    await createUserWithRole(`c3_bureau_${s}`, "ASSISTANT_EDITORIAL", PWD);
    await createUserWithRole(`c3_dg_${s}`, "DIR_GENERAL", PWD);
    dirId = (await createUserWithRole(`c3_dir_${s}`, "RESP_FINANCE", PWD)).id;
    await createUserWithRole(`c3_other_${s}`, "RESP_COMMERCIAL", PWD);
    bureauCookie = await login(app, `c3_bureau_${s}`, PWD);
    dgCookie = await login(app, `c3_dg_${s}`, PWD);
    dirCookie = await login(app, `c3_dir_${s}`, PWD);
    otherCookie = await login(app, `c3_other_${s}`, PWD);
  });

  afterAll(async () => {
    const ids = createdCourriers;
    await prisma.courrierAffectation.deleteMany({ where: { courrierId: { in: ids } } }).catch(() => {});
    await prisma.courrier.deleteMany({ where: { id: { in: ids } } }).catch(() => {});
    await prisma.setting.deleteMany({ where: { key: "courrier_templates" } }).catch(() => {});
    for (const u of [`c3_bureau_${s}`, `c3_dg_${s}`, `c3_dir_${s}`, `c3_other_${s}`]) {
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

  function track(r: { statusCode: number; json: () => unknown }) {
    if (r.statusCode === 201) createdCourriers.push((r.json() as { id: string }).id);
    return r;
  }

  // ─── Diffusion d'une note interne ────────────────────────────────────────────
  it("diffuse une note de service : numéro INT, destinataires ventilés + notifiés", async () => {
    const before = await prisma.notification.count({ where: { userId: dirId } });
    const r = track(await app.inject({
      method: "POST",
      url: "/api/v1/courrier/interne",
      headers: { cookie: bureauCookie },
      payload: { categorie_interne: "note_service", objet: `Horaires ${s}`, corps: "Nouveaux horaires à compter du 1er.", destinataires: [{ user_id: dirId, role: "informe" }] },
    }));
    expect(r.statusCode).toBe(201);
    const body = r.json() as { id: string; numero: string; sens: string; categorie_interne: string; statut: string; corps: string };
    expect(body.numero).toMatch(/^INT-\d{4}-\d{4}$/);
    expect(body.sens).toBe("interne");
    expect(body.categorie_interne).toBe("note_service");
    expect(body.statut).toBe("affecte");
    expect(body.corps).toContain("Nouveaux horaires");
    const after = await prisma.notification.count({ where: { userId: dirId } });
    expect(after).toBeGreaterThan(before);
  });

  // ─── Accusé de consultation ≠ validation ─────────────────────────────────────
  it("un destinataire accuse réception/consultation (traçabilité, sans valeur de validation)", async () => {
    const r = track(await app.inject({
      method: "POST",
      url: "/api/v1/courrier/interne",
      headers: { cookie: bureauCookie },
      payload: { categorie_interne: "circulaire", objet: `Circulaire ${s}`, corps: "À appliquer.", destinataires: [{ user_id: dirId, role: "informe" }] },
    }));
    const id = (r.json() as { id: string }).id;

    // Le destinataire accuse consultation.
    const acc = await app.inject({ method: "POST", url: `/api/v1/courrier/${id}/accuser`, headers: { cookie: dirCookie }, payload: { type: "consultation" } });
    expect(acc.statusCode).toBe(200);
    const detail = acc.json() as { affectations: { user_id: string | null; accuse_le: string | null; accuse_type: string | null }[]; validations?: unknown[] };
    const mine = detail.affectations.find((a) => a.user_id === dirId)!;
    expect(mine.accuse_le).toBeTruthy();
    expect(mine.accuse_type).toBe("consultation");
    // Un accusé n'est PAS une validation : aucune validation créée.
    expect((detail.validations ?? []).length).toBe(0);

    // Un second accusé est refusé (déjà accusé).
    const again = await app.inject({ method: "POST", url: `/api/v1/courrier/${id}/accuser`, headers: { cookie: dirCookie }, payload: { type: "consultation" } });
    expect(again.statusCode).toBe(409);

    // Un non-destinataire ne peut pas accuser.
    const notRecipient = await app.inject({ method: "POST", url: `/api/v1/courrier/${id}/accuser`, headers: { cookie: otherCookie }, payload: { type: "reception" } });
    expect([404, 409]).toContain(notRecipient.statusCode);
  });

  // ─── Confidentialité du corps d'une note interne ─────────────────────────────
  it("le corps d'une note interne confidentielle est masqué aux non-habilités", async () => {
    const r = track(await app.inject({
      method: "POST",
      url: "/api/v1/courrier/interne",
      headers: { cookie: dgCookie },
      payload: { categorie_interne: "note_service", objet: `Confidentiel ${s}`, corps: "SECRET-CORPS-INTERNE", confidentialite: "confidentiel", destinataires: [{ user_id: dirId, role: "informe" }] },
    }));
    const id = (r.json() as { id: string }).id;
    // Le destinataire voit le corps.
    const ok = await app.inject({ method: "GET", url: `/api/v1/courrier/${id}`, headers: { cookie: dirCookie } });
    expect((ok.json() as { corps: string }).corps).toContain("SECRET-CORPS-INTERNE");
    // Un non-habilité (hors périmètre) n'a aucun accès.
    const hidden = await app.inject({ method: "GET", url: `/api/v1/courrier/${id}`, headers: { cookie: otherCookie } });
    expect(hidden.statusCode).toBe(404);
  });

  // ─── Modèles institutionnels ─────────────────────────────────────────────────
  it("expose des modèles par défaut et permet de les configurer (administration)", async () => {
    const get = await app.inject({ method: "GET", url: "/api/v1/courrier/modeles", headers: { cookie: bureauCookie } });
    expect(get.statusCode).toBe(200);
    const modeles = get.json() as { key: string; categorie: string }[];
    expect(modeles.some((m) => m.key === "note_service")).toBe(true);
    expect(modeles.some((m) => m.categorie === "circulaire")).toBe(true);

    // Une direction (pas administration) ne peut pas modifier les modèles.
    const forbidden = await app.inject({ method: "PUT", url: "/api/v1/courrier/modeles", headers: { cookie: dirCookie }, payload: { modeles: [] } });
    expect(forbidden.statusCode).toBe(403);
    // La DG peut.
    const put = await app.inject({ method: "PUT", url: "/api/v1/courrier/modeles", headers: { cookie: dgCookie }, payload: { modeles: [{ key: "perso", label: "Modèle maison", categorie: "note_service", objetModele: "Objet [x]", corpsModele: "Corps [y]" }] } });
    expect(put.statusCode).toBe(200);
    expect((put.json() as { key: string }[])[0].key).toBe("perso");
  });
});
