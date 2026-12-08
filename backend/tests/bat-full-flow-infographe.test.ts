import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";
import { createUserWithRole, extractSessionCookie } from "./helpers.js";

const ADMIN_PASSWORD = process.env.ADMIN_INITIAL_PASSWORD ?? "TestAdmin123!";
const rnd = () => Math.random().toString(36).slice(2, 7);

// GARANTIE DE GÉNÉRICITÉ (demande opérateur 08/12) : TOUT manuscrit arrivant à
// l'étape « BAT Final » doit pouvoir la traverser sans blocage — l'infographe
// (bat:saisie) PRÉPARE/dépose/signe (1re signature) et le DG CONTRE-VALIDE. Ce
// test prend un manuscrit QUELCONQUE (fraîchement créé, aucun identifiant codé en
// dur) et déroule toute l'étape, pour prouver qu'aucun recodage par ouvrage n'est
// nécessaire (D-107/D-108).
function multipart(field: string, filename: string, content: string) {
  const boundary = "----ecl" + rnd();
  const body = `--${boundary}\r\nContent-Disposition: form-data; name="${field}"; filename="${filename}"\r\nContent-Type: application/pdf\r\n\r\n${content}\r\n--${boundary}--\r\n`;
  return { headers: { "content-type": `multipart/form-data; boundary=${boundary}` }, body };
}

describe("BAT Final — parcours complet générique (infographe prépare, DG contre-valide)", () => {
  let app: FastifyInstance;
  let adminCookie: string;
  let adminId: string;
  let infoCookie: string;
  let batStatusId: string;

  const login = async (u: string, p: string) => {
    const r = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { username: u, password: p } });
    return extractSessionCookie(r.cookies.map((c) => `${c.name}=${c.value}`));
  };

  const deposit = async (manuscriptId: string, filename: string) => {
    const mp = multipart("file", filename, `contenu ${filename}`);
    const r = await app.inject({ method: "POST", url: `/api/v1/manuscripts/${manuscriptId}/step-attachments`, headers: { cookie: infoCookie, ...mp.headers }, payload: mp.body });
    expect(r.statusCode, `dépôt ${filename}`).toBe(201);
  };

  beforeAll(async () => {
    app = await buildApp();
    adminCookie = await login("admin", ADMIN_PASSWORD);
    adminId = (await prisma.user.findUniqueOrThrow({ where: { username: "admin" } })).id;
    const info = await createUserWithRole(`info_${rnd()}`, "RESP_INFOGRAPHIE", "InfoGraph123!");
    infoCookie = await login(info.username, "InfoGraph123!");
    batStatusId = (await prisma.workflowStatus.findUniqueOrThrow({ where: { code: "VALIDATION_BAT" } })).id;
  });
  afterAll(async () => { await app.close(); await prisma.$disconnect(); });

  it("un manuscrit quelconque traverse toute l'étape BAT sans blocage, puis passe en contractualisation", async () => {
    // Manuscrit QUELCONQUE à l'étape BAT Final, avec ses pré-requis AMONT remplis
    // (identiques pour tous : fiche technique, couverture conforme, ISBN/dépôt
    // légal/métadonnées/genre). Ces pré-requis sont NORMAUX (on ne fait pas un bon
    // à tirer sans format/pages/papier) — ils ne sont pas spécifiques à un ouvrage.
    const genreId = (await prisma.genre.findFirstOrThrow()).id;
    const m = await prisma.manuscript.create({
      data: { manuscriptNumber: `MS-BATE-${rnd()}`, title: `BAT e2e ${rnd()}`, language: "fr", statusId: batStatusId, ownerId: adminId, origin: "soumission", receivedAt: new Date(), genreId },
    });
    await prisma.productionSpecs.create({ data: { manuscriptId: m.id, trimFormat: "16x24", finalPages: 200, paperInterior: "Offset 80g", paperCover: "Couché 250g", binding: "dos carré collé", spineNeedsRecalc: false } });
    await prisma.imageAsset.create({ data: { manuscriptId: m.id, type: "couverture_1", technicalOk: true, rightsOrigin: "creation_interne" } });
    await prisma.isbn.create({ data: { isbn13: `97899${Math.floor(Math.random() * 1e8).toString().padStart(8, "0")}`, format: "print", manuscriptId: m.id, status: "published", assignedAt: new Date() } });
    await prisma.legalDeposit.create({ data: { manuscriptId: m.id, country: "Cameroun", depository: "Bibliothèque Nationale", copiesRequired: 6 } });
    await prisma.workMetadata.create({ data: { manuscriptId: m.id, summary: "Résumé de présentation.", weightGrams: 320 } });

    // 1) L'infographe dépose l'intérieur + la couverture (Documents de l'étape).
    await deposit(m.id, "interieur.pdf");
    await deposit(m.id, "couverture.pdf");
    const atts = (await app.inject({ method: "GET", url: `/api/v1/manuscripts/${m.id}/step-attachments`, headers: { cookie: infoCookie } })).json() as { title: string; version_id: string }[];
    const interiorId = atts.find((a) => a.title.includes("interieur"))!.version_id;
    const coverId = atts.find((a) => a.title.includes("couverture"))!.version_id;
    expect(interiorId).toBeTruthy();
    expect(coverId).toBeTruthy();

    // 2) L'infographe ouvre le bon à tirer.
    const openRes = await app.inject({ method: "POST", url: `/api/v1/manuscripts/${m.id}/bat`, headers: { cookie: infoCookie }, payload: { interior_version_id: interiorId, cover_version_id: coverId } });
    expect(openRes.statusCode, "ouverture du BAT par l'infographe").toBeLessThan(300);
    const bat = openRes.json() as { id: string; checklist: { items: { id: string }[] } };

    // 3) Coche toute la liste de contrôle.
    for (const item of bat.checklist.items) {
      const c = await app.inject({ method: "PATCH", url: `/api/v1/checklist-items/${item.id}`, headers: { cookie: infoCookie }, payload: { checked: true } });
      expect(c.statusCode).toBeLessThan(300);
    }

    // 4) Passe en attente de signature, dépose le scan signé par l'auteur, signe.
    const st = await app.inject({ method: "PATCH", url: `/api/v1/bat/${bat.id}/status`, headers: { cookie: infoCookie }, payload: { status: "awaiting_signature" } });
    expect(st.statusCode).toBeLessThan(300);
    const scan = multipart("file", "bat-signe.pdf", "scan du BAT signe par l'auteur");
    const scanRes = await app.inject({ method: "POST", url: `/api/v1/bat/${bat.id}/signed-scan`, headers: { cookie: infoCookie, ...scan.headers }, payload: scan.body });
    expect(scanRes.statusCode, "dépôt du scan signé").toBeLessThan(300);
    const signRes = await app.inject({ method: "POST", url: `/api/v1/bat/${bat.id}/sign`, headers: { cookie: infoCookie }, payload: { author_approval: true } });
    expect(signRes.statusCode, "signature du BAT par l'infographe").toBeLessThan(300);

    // 5) 1re SIGNATURE (pré-validation de l'étape) par l'infographe : l'ouvrage
    //    RESTE au BAT (en attente de la contre-validation du DG).
    const pre = await app.inject({ method: "POST", url: `/api/v1/manuscripts/${m.id}/steps/VALIDATION_BAT/validate`, headers: { cookie: infoCookie }, payload: {} });
    expect(pre.statusCode, "1re signature par l'infographe").toBeLessThan(300);
    const afterPre = await prisma.manuscript.findUniqueOrThrow({ where: { id: m.id } });
    expect(afterPre.statusId, "reste au BAT après la 1re signature").toBe(batStatusId);
    const step = await prisma.manuscriptStep.findUniqueOrThrow({ where: { manuscriptId_statusId: { manuscriptId: m.id, statusId: batStatusId } } });
    expect(step.preValidatedAt, "1re signature enregistrée").not.toBeNull();
    expect(step.validatedAt, "pas encore contre-validé").toBeNull();

    // 6) CONTRE-VALIDATION par le DG → passage à la contractualisation.
    const counter = await app.inject({ method: "POST", url: `/api/v1/manuscripts/${m.id}/steps/VALIDATION_BAT/validate`, headers: { cookie: adminCookie }, payload: {} });
    expect(counter.statusCode, "contre-validation par le DG").toBeLessThan(300);
    const afterCounter = await prisma.manuscript.findUniqueOrThrow({ where: { id: m.id }, include: { status: true } });
    expect(afterCounter.statusId, "a quitté le BAT").not.toBe(batStatusId);
    expect(afterCounter.status.code, "passé à la contractualisation").toBe("CONTRACTUALISATION");
  });
});
