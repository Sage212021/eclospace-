import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";
import { createUserWithRole, extractSessionCookie, uniqueIsbnPrefix } from "./helpers.js";
import type { FastifyInstance } from "fastify";

const ADMIN_PASSWORD = process.env.ADMIN_INITIAL_PASSWORD ?? "TestAdmin123!";

async function loginCookie(app: FastifyInstance, username: string, password: string) {
  const response = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { username, password } });
  return extractSessionCookie(response.cookies.map((c) => `${c.name}=${c.value}`));
}

// D-140 (demande opérateur 20/12/2026) — contre-validation du BAT par la
// Direction générale :
//   • « Transmettre à (Contractualisation) » propose le Responsable juridique,
//     le Directeur éditorial ET le Directeur général lui-même (« Moi-même »),
//     avec tous les rôles de chaque personne ;
//   • la DG peut REFUSER la contre-validation avec un motif : la 1re signature
//     est retirée, le bon à tirer signé annulé, l'infographe prévenu.
describe("BAT Final — contre-validation DG : destinataires de la contractualisation et refus motivé", () => {
  let app: FastifyInstance;
  let adminCookie: string;
  let adminId: string;
  let genreId: string;
  let infographeCookie: string;
  let infographeId: string;
  let dgCookie: string;
  let dgId: string;
  let juristeId: string;
  let dirEditoId: string;

  beforeAll(async () => {
    app = await buildApp();
    const admin = await prisma.user.findUniqueOrThrow({ where: { username: "admin" } });
    adminId = admin.id;
    adminCookie = await loginCookie(app, "admin", ADMIN_PASSWORD);
    const genre = await prisma.genre.findUniqueOrThrow({ where: { code: "ROMAN" } });
    genreId = genre.id;

    const info = await createUserWithRole("infographe_bat_cv", "RESP_INFOGRAPHIE", "InfoCv123!");
    infographeId = info.id;
    const dg = await createUserWithRole("dg_bat_cv", "DIR_GENERAL", "DirCv123!");
    dgId = dg.id;
    // La DG cumule ici le rôle de Responsable juridique (cas réel d'Éclosion).
    await createUserWithRole("dg_bat_cv", "RESP_JURIDIQUE", "DirCv123!");
    juristeId = (await createUserWithRole("juriste_bat_cv", "RESP_JURIDIQUE", "JurCv123!")).id;
    dirEditoId = (await createUserWithRole("diredito_bat_cv", "DIR_EDITORIAL", "EdiCv123!")).id;
    infographeCookie = await loginCookie(app, "infographe_bat_cv", "InfoCv123!");
    dgCookie = await loginCookie(app, "dg_bat_cv", "DirCv123!");
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  // Assemble un manuscrit avec un BAT SIGNÉ, puis le place à l'étape
  // VALIDATION_BAT (prêt pour la double validation).
  async function manuscriptAtSignedBat(baseTitle: string, opts: { sign?: boolean } = {}) {
    const sign = opts.sign ?? true;
    // Titre unique par exécution : l'anti-doublon refuse un titre déjà enregistré.
    const title = `${baseTitle} ${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    const createResponse = await app.inject({
      method: "POST",
      url: "/api/v1/manuscripts",
      headers: { cookie: adminCookie },
      payload: { title, genre_id: genreId, language: "fr", owner_id: adminId, author: { first_name: "Auteur", last_name: title } },
    });
    const manuscript = createResponse.json();
    if (!manuscript?.id) throw new Error(`manuscript create failed ${createResponse.statusCode}: ${createResponse.body.slice(0, 300)}`);

    const partnerId = (await prisma.workContributor.findFirstOrThrow({ where: { manuscriptId: manuscript.id } })).partnerId;
    const contract = (
      await app.inject({
        method: "POST",
        url: "/api/v1/contracts",
        headers: { cookie: adminCookie },
        payload: { type: "edition", manuscript_id: manuscript.id, partner_id: partnerId, financial_terms: {} },
      })
    ).json();
    for (const status of ["legal_review", "direction_approval", "awaiting_signature", "active"]) {
      await app.inject({ method: "PATCH", url: `/api/v1/contracts/${contract.id}/status`, headers: { cookie: adminCookie }, payload: { status } });
    }

    const pool = await app.inject({
      method: "POST",
      url: "/api/v1/isbn-pools",
      headers: { cookie: adminCookie },
      payload: { prefix: uniqueIsbnPrefix(1), digit_width: 1, range_start: 0, range_end: 9 },
    });
    await app.inject({ method: "POST", url: `/api/v1/manuscripts/${manuscript.id}/isbn`, headers: { cookie: adminCookie }, payload: { format: "print", pool_id: pool.json().id } });
    await app.inject({ method: "POST", url: `/api/v1/manuscripts/${manuscript.id}/legal-deposits`, headers: { cookie: adminCookie }, payload: { country: "France", depository: "BnF", copies_required: 2 } });
    await app.inject({ method: "PATCH", url: `/api/v1/manuscripts/${manuscript.id}/metadata`, headers: { cookie: adminCookie }, payload: { summary: "Résumé complet", weight_grams: 350, thema_codes: ["FBA"] } });
    await app.inject({
      method: "PATCH",
      url: `/api/v1/manuscripts/${manuscript.id}/production-specs`,
      headers: { cookie: adminCookie },
      payload: { trim_format: "14x21", final_pages: 200, paper_interior: "Offset 80g", paper_interior_gsm: 80, paper_cover: "Couché 250g", binding: "broche" },
    });
    await app.inject({ method: "PATCH", url: `/api/v1/manuscripts/${manuscript.id}/production-specs`, headers: { cookie: adminCookie }, payload: { lamination: "mate" } });
    await app.inject({
      method: "POST",
      url: `/api/v1/manuscripts/${manuscript.id}/image-assets`,
      headers: { cookie: adminCookie },
      payload: { type: "couverture_1", resolution_dpi: 300, color_mode: "cmjn", rights_origin: "creation_interne" },
    });

    const document = await prisma.document.create({ data: { entityType: "manuscript", entityId: manuscript.id, category: "bat", title: "Fichiers BAT" } });
    const interiorVersion = await prisma.documentVersion.create({ data: { documentId: document.id, versionNumber: 1, filePath: "interior.pdf", fileSize: 1000, mimeType: "application/pdf", sha256Hash: `int-${manuscript.id}`, status: "validated" } });
    const coverVersion = await prisma.documentVersion.create({ data: { documentId: document.id, versionNumber: 2, filePath: "cover.pdf", fileSize: 500, mimeType: "application/pdf", sha256Hash: `cov-${manuscript.id}`, status: "validated" } });

    const bat = (
      await app.inject({
        method: "POST",
        url: `/api/v1/manuscripts/${manuscript.id}/bat`,
        headers: { cookie: adminCookie },
        payload: { interior_version_id: interiorVersion.id, cover_version_id: coverVersion.id },
      })
    ).json();

    if (sign) {
      for (const item of bat.checklist.items) {
        await app.inject({ method: "PATCH", url: `/api/v1/checklist-items/${item.id}`, headers: { cookie: adminCookie }, payload: { checked: true } });
      }
      await app.inject({ method: "PATCH", url: `/api/v1/bat/${bat.id}/status`, headers: { cookie: adminCookie }, payload: { status: "awaiting_signature" } });
      await prisma.batRecord.update({ where: { id: bat.id }, data: { signedScanVersionId: interiorVersion.id } });
      await app.inject({ method: "POST", url: `/api/v1/bat/${bat.id}/sign`, headers: { cookie: adminCookie }, payload: { author_approval: true } });
    }

    // Place l'ouvrage à l'étape VALIDATION_BAT.
    const batStatus = await prisma.workflowStatus.findUniqueOrThrow({ where: { code: "VALIDATION_BAT" } });
    await prisma.manuscript.update({ where: { id: manuscript.id }, data: { statusId: batStatus.id } });

    return { manuscript, batStatusId: batStatus.id };
  }

  it("propose au DG le Responsable juridique, le Directeur éditorial et lui-même (« Moi-même » en tête, tous ses rôles)", async () => {
    const { manuscript } = await manuscriptAtSignedBat("BAT CV Destinataires");
    await app.inject({ method: "POST", url: `/api/v1/manuscripts/${manuscript.id}/steps/VALIDATION_BAT/validate`, headers: { cookie: infographeCookie }, payload: {} });

    const res = await app.inject({ method: "GET", url: `/api/v1/manuscripts/${manuscript.id}/next-assignees`, headers: { cookie: dgCookie } });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.next_step.code).toBe("CONTRACTUALISATION");
    const ids = body.assignees.map((a: { id: string }) => a.id);
    expect(ids).toContain(juristeId);
    expect(ids).toContain(dirEditoId);
    expect(ids).toContain(dgId);
    // Un infographe n'est jamais proposé pour la contractualisation.
    expect(ids).not.toContain(infographeId);
    // « Moi-même » en premier, avec ses deux casquettes.
    expect(body.assignees[0].id).toBe(dgId);
    expect(body.assignees[0].is_me).toBe(true);
    expect(body.assignees[0].roles).toEqual(expect.arrayContaining(["Directeur général", "Responsable juridique"]));
  });

  it("la DG contre-valide en confiant la contractualisation au Directeur éditorial", async () => {
    const { manuscript } = await manuscriptAtSignedBat("BAT CV Confie DirEdito");
    await app.inject({ method: "POST", url: `/api/v1/manuscripts/${manuscript.id}/steps/VALIDATION_BAT/validate`, headers: { cookie: infographeCookie }, payload: {} });

    const counter = await app.inject({
      method: "POST",
      url: `/api/v1/manuscripts/${manuscript.id}/steps/VALIDATION_BAT/validate`,
      headers: { cookie: dgCookie },
      payload: { assignee_id: dirEditoId },
    });
    expect(counter.statusCode).toBe(200);
    expect(counter.json().advanced).toBe(true);

    const contract = await prisma.workflowStatus.findUniqueOrThrow({ where: { code: "CONTRACTUALISATION" } });
    const step = await prisma.manuscriptStep.findUniqueOrThrow({ where: { manuscriptId_statusId: { manuscriptId: manuscript.id, statusId: contract.id } } });
    expect(step.responsibleId).toBe(dirEditoId);
  });

  it("refus de contre-validation : motif obligatoire, réservé à la DG", async () => {
    const { manuscript } = await manuscriptAtSignedBat("BAT CV Refus Garde");
    await app.inject({ method: "POST", url: `/api/v1/manuscripts/${manuscript.id}/steps/VALIDATION_BAT/validate`, headers: { cookie: infographeCookie }, payload: {} });

    const noReason = await app.inject({ method: "POST", url: `/api/v1/manuscripts/${manuscript.id}/bat-counter-validation/refuse`, headers: { cookie: dgCookie }, payload: { reason: "" } });
    expect(noReason.statusCode).toBe(400);

    const byInfographe = await app.inject({ method: "POST", url: `/api/v1/manuscripts/${manuscript.id}/bat-counter-validation/refuse`, headers: { cookie: infographeCookie }, payload: { reason: "Je me refuse moi-même" } });
    expect(byInfographe.statusCode).toBe(403);
  });

  it("refus de contre-validation : 1re signature retirée, BAT signé annulé, infographe prévenu, ouvrage maintenu au BAT", async () => {
    const { manuscript, batStatusId } = await manuscriptAtSignedBat("BAT CV Refus Effet");
    await app.inject({ method: "POST", url: `/api/v1/manuscripts/${manuscript.id}/steps/VALIDATION_BAT/validate`, headers: { cookie: infographeCookie }, payload: {} });

    const refuse = await app.inject({
      method: "POST",
      url: `/api/v1/manuscripts/${manuscript.id}/bat-counter-validation/refuse`,
      headers: { cookie: dgCookie },
      payload: { reason: "La couverture ne correspond pas à l'intérieur." },
    });
    expect(refuse.statusCode).toBe(200);
    expect(refuse.json().refused).toBe(true);
    expect(refuse.json().bat_cancelled).toBe(true);

    const after = await prisma.manuscript.findUniqueOrThrow({ where: { id: manuscript.id }, select: { statusId: true } });
    expect(after.statusId).toBe(batStatusId);
    const step = await prisma.manuscriptStep.findUniqueOrThrow({ where: { manuscriptId_statusId: { manuscriptId: manuscript.id, statusId: batStatusId } } });
    expect(step.preValidatedAt).toBeNull();
    expect(step.preValidatedBy).toBeNull();
    const bat = await prisma.batRecord.findFirstOrThrow({ where: { manuscriptId: manuscript.id }, orderBy: { cycleNumber: "desc" } });
    expect(bat.status).toBe("cancelled");

    const notif = await prisma.notification.findFirst({ where: { userId: infographeId, entityId: manuscript.id, title: { startsWith: "BAT refusé" } } });
    expect(notif).not.toBeNull();
    expect(notif!.body).toContain("La couverture ne correspond pas");

    // Un second refus n'a plus d'objet (plus de 1re signature).
    const again = await app.inject({ method: "POST", url: `/api/v1/manuscripts/${manuscript.id}/bat-counter-validation/refuse`, headers: { cookie: dgCookie }, payload: { reason: "Encore une fois" } });
    expect(again.statusCode).toBe(409);
    expect(again.json().code).toBe("not_pre_validated");
  });
});
