import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";
import { createUserWithRole, extractSessionCookie } from "./helpers.js";

const ADMIN_PASSWORD = process.env.ADMIN_INITIAL_PASSWORD ?? "TestAdmin123!";

async function loginCookie(app: FastifyInstance, username: string, password: string) {
  const response = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { username, password } });
  return extractSessionCookie(response.cookies.map((c) => `${c.name}=${c.value}`));
}

// Contrat d'auteur établi PAR ANTICIPATION (D-142) : le Directeur éditorial peut
// établir un contrat d'édition avant la Contractualisation (à partir de la
// Planification), avec un motif ; l'étape est figée sur le contrat, tout est
// journalisé, la DG est prévenue ; la Contractualisation reste inchangée.
describe("Contrat établi spécialement, par anticipation (D-142, D-143)", () => {
  let app: FastifyInstance;
  let adminCookie: string;
  let adminId: string;
  let genreId: string;
  let edCookie: string;
  let edId: string;
  let edOtherCookie: string;
  let juridiqueCookie: string;
  let dgId: string;
  const s = Math.random().toString(36).slice(2, 7);

  beforeAll(async () => {
    app = await buildApp();
    adminId = (await prisma.user.findUniqueOrThrow({ where: { username: "admin" } })).id;
    adminCookie = await loginCookie(app, "admin", ADMIN_PASSWORD);
    genreId = (await prisma.genre.findUniqueOrThrow({ where: { code: "ROMAN" } })).id;
    edId = (await createUserWithRole(`ed_anti_${s}`, "DIR_EDITORIAL", "EdAnti123!")).id;
    edCookie = await loginCookie(app, `ed_anti_${s}`, "EdAnti123!");
    await createUserWithRole(`ed2_anti_${s}`, "DIR_EDITORIAL", "EdAnti123!");
    edOtherCookie = await loginCookie(app, `ed2_anti_${s}`, "EdAnti123!");
    await createUserWithRole(`jur_anti_${s}`, "RESP_JURIDIQUE", "JurAnti123!");
    juridiqueCookie = await loginCookie(app, `jur_anti_${s}`, "JurAnti123!");
    dgId = (await createUserWithRole(`dg_anti_${s}`, "DIR_GENERAL", "DgAnti123!")).id;
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  async function manuscriptAt(stepCode: string) {
    const title = `Anticipation ${stepCode} ${s}-${Math.random().toString(36).slice(2, 6)}`;
    const m = (await app.inject({
      method: "POST", url: "/api/v1/manuscripts", headers: { cookie: adminCookie },
      payload: { title, genre_id: genreId, language: "fr", owner_id: adminId, author: { first_name: "Auteur", last_name: title } },
    })).json();
    if (!m?.id) throw new Error(`création du manuscrit : ${JSON.stringify(m).slice(0, 300)}`);
    const st = await prisma.workflowStatus.findUniqueOrThrow({ where: { code: stepCode } });
    await prisma.manuscript.update({ where: { id: m.id }, data: { statusId: st.id } });
    const partnerId = (await prisma.workContributor.findFirstOrThrow({ where: { manuscriptId: m.id } })).partnerId;
    return { manuscriptId: m.id as string, partnerId };
  }

  const create = (cookie: string, payload: object) =>
    app.inject({ method: "POST", url: "/api/v1/contracts", headers: { cookie }, payload });

  it("le Directeur éditorial établit un contrat d'édition en cours de production, avec motif : étape figée, journal, DG prévenue", async () => {
    const { manuscriptId, partnerId } = await manuscriptAt("CORRECTION");
    const res = await create(edCookie, { type: "edition", manuscript_id: manuscriptId, partner_id: partnerId, financial_terms: {}, anticipation_reason: "L'auteur demande son contrat pour un dossier de subvention." });
    expect(res.statusCode).toBe(201);
    const c = res.json();
    expect(c.anticipated).toBe(true);
    expect(c.creationStepCode).toBe("CORRECTION");
    expect(c.creationStepLabel).toBe("Correction éditoriale");
    expect(c.anticipationReason).toContain("subvention");
    expect(c.createdBy).toBe(edId);

    const audit = await prisma.auditLog.findFirst({ where: { entityType: "contract", entityId: c.id, action: "create" } });
    expect(JSON.stringify(audit?.newValues)).toContain("Correction éditoriale");
    expect(JSON.stringify(audit?.newValues)).toContain("anticipated");

    const notif = await prisma.notification.findFirst({ where: { userId: dgId, entityId: manuscriptId } });
    expect(notif?.title).toContain("établi spécialement");
    expect(notif?.body).toContain("Correction éditoriale");
  });

  it("le motif est obligatoire (400, message explicite)", async () => {
    const { manuscriptId, partnerId } = await manuscriptAt("MISE_EN_PAGE");
    const res = await create(edCookie, { type: "edition", manuscript_id: manuscriptId, partner_id: partnerId, financial_terms: {} });
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toContain("Mise en page");
    expect(res.json().message).toContain("motif");
  });

  it("seul un contrat d'édition peut être anticipé", async () => {
    const { manuscriptId, partnerId } = await manuscriptAt("PLANIFICATION");
    const res = await create(edCookie, { type: "prestation", manuscript_id: manuscriptId, partner_id: partnerId, financial_terms: {}, anticipation_reason: "Motif suffisant" });
    expect(res.statusCode).toBe(403);
  });

  it("refusé avant la décision éditoriale, avec l'étape dans le message", async () => {
    const { manuscriptId, partnerId } = await manuscriptAt("COMITE_LECTURE");
    const res = await create(edCookie, { type: "edition", manuscript_id: manuscriptId, partner_id: partnerId, financial_terms: {}, anticipation_reason: "Motif suffisant" });
    expect(res.statusCode).toBe(403);
    expect(res.json().message).toContain("Comité de lecture");
  });

  it("après la Contractualisation, le Directeur éditorial non délégué reste refusé (circuit normal inchangé)", async () => {
    const { manuscriptId, partnerId } = await manuscriptAt("IMPRESSION");
    const res = await create(edCookie, { type: "edition", manuscript_id: manuscriptId, partner_id: partnerId, financial_terms: {}, anticipation_reason: "Motif suffisant" });
    expect(res.statusCode).toBe(403);
  });

  it("l'auteur du contrat anticipé peut le compléter ; un autre Directeur éditorial non", async () => {
    const { manuscriptId, partnerId } = await manuscriptAt("INFOGRAPHIE");
    const c = (await create(edCookie, { type: "edition", manuscript_id: manuscriptId, partner_id: partnerId, financial_terms: {}, anticipation_reason: "Demande de l'auteur" })).json();
    const mine = await app.inject({ method: "PUT", url: `/api/v1/contracts/${c.id}/article-overrides`, headers: { cookie: edCookie }, payload: { article: 5, text: "Texte adapté" } });
    const other = await app.inject({ method: "PUT", url: `/api/v1/contracts/${c.id}/article-overrides`, headers: { cookie: edOtherCookie }, payload: { article: 5, text: "Texte adapté" } });
    expect(other.statusCode).toBe(403);
    expect(mine.statusCode).toBe(200);
    // La liste signale à chacun s'il peut compléter le contrat.
    const listMine = (await app.inject({ method: "GET", url: `/api/v1/contracts?manuscript=${manuscriptId}`, headers: { cookie: edCookie } })).json();
    const listOther = (await app.inject({ method: "GET", url: `/api/v1/contracts?manuscript=${manuscriptId}`, headers: { cookie: edOtherCookie } })).json();
    expect(listMine[0].viewerCanEdit).toBe(true);
    expect(listMine[0].creationStepLabel).toBe("Infographie");
    expect(listOther[0].viewerCanEdit).toBe(false);
  });

  it("D-143 — le Juridique reste en procédure normale : aucune mention « établi spécialement », aucun motif, pas de notification DG", async () => {
    const { manuscriptId, partnerId } = await manuscriptAt("CORRECTION");
    const before = await prisma.notification.count({ where: { userId: dgId, entityId: manuscriptId } });
    const res = await create(juridiqueCookie, { type: "edition", manuscript_id: manuscriptId, partner_id: partnerId, financial_terms: {}, anticipation_reason: "ne doit pas être conservé" });
    expect(res.statusCode).toBe(201);
    expect(res.json().anticipated).toBe(false);
    expect(res.json().anticipationReason).toBeNull();
    expect(res.json().creationStepLabel).toBe("Correction éditoriale");
    expect(await prisma.notification.count({ where: { userId: dgId, entityId: manuscriptId } })).toBe(before);
  });

  it("un contrat établi à la Contractualisation n'est pas marqué « établi spécialement »", async () => {
    const { manuscriptId, partnerId } = await manuscriptAt("CONTRACTUALISATION");
    const res = await create(juridiqueCookie, { type: "edition", manuscript_id: manuscriptId, partner_id: partnerId, financial_terms: {} });
    expect(res.statusCode).toBe(201);
    expect(res.json().anticipated).toBe(false);
    expect(res.json().creationStepCode).toBe("CONTRACTUALISATION");
  });
});
