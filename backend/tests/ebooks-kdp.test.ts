import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";

const { buildApp } = await import("../src/app.js");
const { prisma } = await import("../src/lib/prisma.js");
const { createUserWithRole, extractSessionCookie } = await import("./helpers.js");
const { computeEbookChecks, contractCoversDigital, isValidAsin } = await import("../src/lib/ebookKdp.js");

const ADMIN_PASSWORD = process.env.ADMIN_INITIAL_PASSWORD ?? "TestAdmin123!";

describe("Ebooks Amazon KDP — règles de complétude (D-141)", () => {
  const base = {
    digitalRights: true, description: "Un roman.", keywords: ["a", "b", "c", "d", "e", "f", "g"], categories: ["Fiction"],
    priceUsd: 4.99, royaltyOption: "r70" as const, hasEpub: true, hasCover: true,
  };
  const failing = (i: Parameters<typeof computeEbookChecks>[0]) => computeEbookChecks(i).filter((c) => !c.ok).map((c) => c.key);

  it("une fiche complète passe tous les contrôles", () => {
    expect(failing(base)).toEqual([]);
  });

  it("taux 70 % : prix hors 2,99–9,99 $ refusé ; taux 35 % : accepté", () => {
    expect(failing({ ...base, priceUsd: 12 })).toEqual(["prix"]);
    expect(failing({ ...base, priceUsd: 1.99 })).toEqual(["prix"]);
    expect(failing({ ...base, priceUsd: 12, royaltyOption: "r35" })).toEqual([]);
    const msg = computeEbookChecks({ ...base, priceUsd: 12 }).find((c) => c.key === "prix")!.message;
    expect(msg).toContain("12,00 $");
    expect(msg).toContain("2,99 $");
  });

  it("exige 7 mots-clés, 1 à 3 catégories, un résumé ≤ 4000 caractères, l'EPUB et la couverture", () => {
    expect(failing({ ...base, keywords: ["a", "b", " "] })).toEqual(["mots_cles"]);
    expect(failing({ ...base, categories: [] })).toEqual(["categories"]);
    expect(failing({ ...base, description: "x".repeat(4001) })).toEqual(["resume"]);
    expect(failing({ ...base, hasEpub: false, hasCover: false })).toEqual(["epub", "couverture"]);
    expect(failing({ ...base, digitalRights: false })).toEqual(["droits_numeriques"]);
  });

  it("droits numériques : contrat d'édition actif avec format numérique, ou sans restriction", () => {
    expect(contractCoversDigital({ type: "edition", status: "active", formats: ["numérique"] })).toBe(true);
    expect(contractCoversDigital({ type: "edition", status: "active", formats: ["EPUB"] })).toBe(true);
    expect(contractCoversDigital({ type: "coedition", status: "active", formats: [] })).toBe(true);
    expect(contractCoversDigital({ type: "edition", status: "active", formats: ["print", "broché"] })).toBe(false);
    expect(contractCoversDigital({ type: "edition", status: "awaiting_signature", formats: ["numérique"] })).toBe(false);
    expect(contractCoversDigital({ type: "prestation", status: "active", formats: [] })).toBe(false);
  });

  it("ASIN : 10 caractères majuscules/chiffres", () => {
    expect(isValidAsin("B0CXYZ1234")).toBe(true);
    expect(isValidAsin("b0cxyz1234")).toBe(false);
    expect(isValidAsin("B0CXYZ123")).toBe(false);
  });
});

describe("Ebooks Amazon KDP — écran Marketing (D-141)", () => {
  let app: FastifyInstance;
  let adminCookie: string;
  let digitalMsId: string;
  let printOnlyMsId: string;
  const s = Math.random().toString(36).slice(2, 7);

  const login = async (u: string, p: string) => {
    const r = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { username: u, password: p } });
    return extractSessionCookie(r.cookies.map((c) => `${c.name}=${c.value}`));
  };
  const upload = (msId: string, kind: string, filename: string, mime: string) => {
    const boundary = "----ecl" + Math.random().toString(36).slice(2);
    const payload = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${mime}\r\n\r\n`),
      Buffer.from(`contenu ${kind} ${Math.random()}`),
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    return app.inject({
      method: "POST", url: `/api/v1/marketing/ebooks/${msId}/files/${kind}`,
      headers: { cookie: adminCookie, "content-type": `multipart/form-data; boundary=${boundary}` }, payload,
    });
  };

  beforeAll(async () => {
    app = await buildApp();
    adminCookie = await login("admin", ADMIN_PASSWORD);
    // Compte KDP : ligne unique — on repart d'un compte vierge (base de test).
    await prisma.kdpAccount.deleteMany();
    const adminId = (await prisma.user.findUniqueOrThrow({ where: { username: "admin" } })).id;
    const status = await prisma.workflowStatus.findFirstOrThrow();
    const author = await prisma.partner.create({ data: { firstName: "Awa", lastName: `Ebook-${s}`, category: "auteur" } });
    const mk = async (suffix: string, formats: string[]) => {
      const ms = await prisma.manuscript.create({ data: { manuscriptNumber: `EBK-${suffix}-${s}`, title: `Ebook ${suffix} ${s}`, language: "fr", statusId: status.id, ownerId: adminId, receivedAt: new Date() } });
      await prisma.workContributor.create({ data: { manuscriptId: ms.id, partnerId: author.id, role: "author", displayOrder: 0 } });
      await prisma.contract.create({ data: { contractNumber: `CT-EBK-${suffix}-${s}`, type: "edition", manuscriptId: ms.id, partnerId: author.id, formats, financialTerms: {}, status: "active" } });
      return ms.id;
    };
    digitalMsId = await mk("NUM", ["broché", "numérique"]);
    printOnlyMsId = await mk("PAP", ["broché"]);
    await prisma.workMetadata.create({ data: { manuscriptId: digitalMsId, summary: "Résumé de la fiche ouvrage." } });
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  it("compte KDP : aucun mot de passe, suivi des 4 étapes jusqu'à « complet »", async () => {
    const put1 = await app.inject({ method: "PATCH", url: "/api/v1/marketing/kdp/account", headers: { cookie: adminCookie }, payload: { account_email: "kdp@exemple.cm", step_account: true, step_company: true } });
    expect(put1.statusCode).toBe(200);
    expect(put1.json().complete).toBe(false);
    expect(put1.json()).not.toHaveProperty("password");
    const put2 = await app.inject({ method: "PATCH", url: "/api/v1/marketing/kdp/account", headers: { cookie: adminCookie }, payload: { step_bank: true, step_tax: true, withholding_rate: 30 } });
    expect(put2.json().complete).toBe(true);
    expect(put2.json().account_email).toBe("kdp@exemple.cm");
    expect(put2.json().withholding_rate).toBe(30);
    const bad = await app.inject({ method: "PATCH", url: "/api/v1/marketing/kdp/account", headers: { cookie: adminCookie }, payload: { account_email: "pas-un-email" } });
    expect(bad.statusCode).toBe(400);
  });

  it("liste : l'ouvrage aux droits numériques apparaît, l'ouvrage papier seul non", async () => {
    const res = await app.inject({ method: "GET", url: "/api/v1/marketing/ebooks", headers: { cookie: adminCookie } });
    const ids = (res.json().items as { manuscript: { id: string } }[]).map((i) => i.manuscript.id);
    expect(ids).toContain(digitalMsId);
    expect(ids).not.toContain(printOnlyMsId);
  });

  it("fiche : préremplie depuis la fiche ouvrage ; « prêt » refusé (409) tant qu'elle est incomplète", async () => {
    const get = await app.inject({ method: "GET", url: `/api/v1/marketing/ebooks/${digitalMsId}`, headers: { cookie: adminCookie } });
    expect(get.json().listing.description).toBe("Résumé de la fiche ouvrage.");
    expect(get.json().digital_rights).toBe(true);
    await app.inject({ method: "PATCH", url: `/api/v1/marketing/ebooks/${digitalMsId}`, headers: { cookie: adminCookie }, payload: { price_usd: 12 } });
    const st = await app.inject({ method: "POST", url: `/api/v1/marketing/ebooks/${digitalMsId}/status`, headers: { cookie: adminCookie }, payload: { status: "pret" } });
    expect(st.statusCode).toBe(409);
    expect(st.json().message).toContain("hors fourchette");
    expect(st.json().message).toContain("mot(s)-clé(s)");
  });

  it("fichiers : EPUB et couverture versionnés, mauvais format refusé", async () => {
    const wrong = await upload(digitalMsId, "epub", "livre.pdf", "application/pdf");
    expect(wrong.statusCode).toBe(400);
    expect(wrong.json().message).toContain("livre.pdf");
    expect((await upload(digitalMsId, "epub", "livre.epub", "application/epub+zip")).statusCode).toBe(201);
    const second = await upload(digitalMsId, "epub", "livre-v2.epub", "application/epub+zip");
    expect(second.json().files.epub.version).toBe(2);
    const cover = await upload(digitalMsId, "cover", "couv.jpg", "image/jpeg");
    expect(cover.statusCode).toBe(201);
    const dl = await app.inject({ method: "GET", url: `/api/v1/marketing/ebooks/${digitalMsId}/files/epub`, headers: { cookie: adminCookie } });
    expect(dl.statusCode).toBe(200);
    expect(dl.headers["content-type"]).toContain("epub");
  });

  it("parcours complet : prêt → déposé → en ligne (ASIN obligatoire) → retiré", async () => {
    const put = await app.inject({
      method: "PATCH", url: `/api/v1/marketing/ebooks/${digitalMsId}`, headers: { cookie: adminCookie },
      payload: { price_usd: 4.99, price_eur: 4.99, keywords: ["roman", "afrique", "famille", "exil", "amour", "Cameroun", "contemporain"], categories: ["Fiction > Littéraire"] },
    });
    expect(put.json().ready).toBe(true);
    const go = (body: object) => app.inject({ method: "POST", url: `/api/v1/marketing/ebooks/${digitalMsId}/status`, headers: { cookie: adminCookie }, payload: body });

    const early = await go({ status: "en_ligne", asin: "B0CXYZ1234" });
    expect(early.statusCode).toBe(409);
    expect((await go({ status: "pret" })).json().listing.status).toBe("pret");
    const dep = await go({ status: "depose" });
    expect(dep.json().listing.status).toBe("depose");
    expect(dep.json().listing.submitted_at).toBeTruthy();
    const badAsin = await go({ status: "en_ligne", asin: "123" });
    expect(badAsin.statusCode).toBe(409);
    expect(badAsin.json().message).toContain("ASIN");
    const live = await go({ status: "en_ligne", asin: "b0cxyz1234", amazon_url: "https://www.amazon.fr/dp/B0CXYZ1234" });
    expect(live.statusCode).toBe(200);
    expect(live.json().listing.asin).toBe("B0CXYZ1234");
    expect((await go({ status: "retire" })).json().listing.status).toBe("retire");

    const audits = await prisma.auditLog.count({ where: { entityType: "ebook_listing", action: "status_change" } });
    expect(audits).toBeGreaterThanOrEqual(4);
  });

  it("une fiche « prête » rendue incomplète redevient « à préparer »", async () => {
    const go = (body: object) => app.inject({ method: "POST", url: `/api/v1/marketing/ebooks/${digitalMsId}/status`, headers: { cookie: adminCookie }, payload: body });
    await go({ status: "a_preparer" });
    expect((await go({ status: "pret" })).json().listing.status).toBe("pret");
    const put = await app.inject({ method: "PATCH", url: `/api/v1/marketing/ebooks/${digitalMsId}`, headers: { cookie: adminCookie }, payload: { categories: [] } });
    expect(put.json().listing.status).toBe("a_preparer");
  });

  it("ouvrage sans droits numériques : bloqué avec un message explicite", async () => {
    await app.inject({ method: "PATCH", url: `/api/v1/marketing/ebooks/${printOnlyMsId}`, headers: { cookie: adminCookie }, payload: { description: "x" } });
    const st = await app.inject({ method: "POST", url: `/api/v1/marketing/ebooks/${printOnlyMsId}/status`, headers: { cookie: adminCookie }, payload: { status: "pret" } });
    expect(st.statusCode).toBe(409);
    expect(st.json().message).toContain("format numérique");
  });

  it("permissions : lecture sans marketing → 403 ; écriture sans marketing:saisie → 403", async () => {
    await createUserWithRole(`ebk_corr_${s}`, "CORRECTEUR", "Correcteur123!");
    const corr = await login(`ebk_corr_${s}`, "Correcteur123!");
    expect((await app.inject({ method: "GET", url: "/api/v1/marketing/ebooks", headers: { cookie: corr } })).statusCode).toBe(403);
    await createUserWithRole(`ebk_com_${s}`, "RESP_COMMERCIAL", "Commercial123!");
    const com = await login(`ebk_com_${s}`, "Commercial123!");
    expect((await app.inject({ method: "GET", url: "/api/v1/marketing/kdp/account", headers: { cookie: com } })).statusCode).toBe(200);
    expect((await app.inject({ method: "PATCH", url: "/api/v1/marketing/kdp/account", headers: { cookie: com }, payload: { step_tax: false } })).statusCode).toBe(403);
    expect((await app.inject({ method: "PATCH", url: `/api/v1/marketing/ebooks/${digitalMsId}`, headers: { cookie: com }, payload: { drm: true } })).statusCode).toBe(403);
  });
});
