import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";
import { extractSessionCookie } from "./helpers.js";
import { applyCatalogueLegends } from "../prisma/catalogueLegends.js";
import type { FastifyInstance } from "fastify";

const ADMIN_PASSWORD = process.env.ADMIN_INITIAL_PASSWORD ?? "TestAdmin123!";

// Légendes bilingues du catalogue (fiche partageable) — demande opérateur
// 19/11/2026. Le seed installe les légendes FR/EN + libellés de fiche exacts
// (collection, genre, pages, ISBN). La route catalogue les expose dans les deux
// langues, et l'enregistrement du résumé accepte chaque langue séparément.

async function loginCookie(app: FastifyInstance, username: string, password: string) {
  const res = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { username, password } });
  return extractSessionCookie(res.cookies.map((c) => `${c.name}=${c.value}`));
}

describe("catalogue — légendes bilingues (D-068)", () => {
  let app: FastifyInstance;
  let adminCookie: string;

  beforeAll(async () => {
    app = await buildApp();
    adminCookie = await loginCookie(app, "admin", ADMIN_PASSWORD);
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  const byNum = (num: string) =>
    prisma.manuscript.findUnique({
      where: { manuscriptNumber: num },
      include: { isbns: true, genre: true },
    });

  it("installe la légende bilingue de L'enfant bâtard (FR + EN + libellés)", async () => {
    const m = await byNum("LG-CAT-0045");
    expect(m).toBeTruthy();
    expect(m!.title).toBe("L'enfant bâtard");
    expect(m!.summary).toMatch(/poids des circonstances de sa naissance/);
    expect(m!.summaryEn).toMatch(/burden of the circumstances of their birth/);
    expect(m!.legendCollectionFr).toBe("Canari");
    expect(m!.legendCollectionEn).toBe("Canari");
    expect(m!.legendGenreFr).toBe("Ouvrage de sensibilisation sociale");
    expect(m!.legendGenreEn).toBe("Social Awareness Book");
    expect(m!.legendIsbn).toBe("978-9956-0-7767-0");
    expect(m!.legendAuthor).toBe("Tchebal Dafrik");
    expect(m!.genre?.code).toBe("SENSIBILISATION");
  });

  it("corrige l'ISBN provisoire de Félonica vers l'ISBN officiel + pages", async () => {
    const m = await byNum("LG-CAT-0075");
    expect(m).toBeTruthy();
    expect(m!.title).toBe("Félonica, la femme de chez nous");
    expect(m!.isbns.some((i) => i.isbn13 === "9789956078561")).toBe(true);
    expect(m!.isbns.some((i) => i.isbn13.startsWith("978200190"))).toBe(false);
    expect(m!.legendPages).toBe(164);
    expect(m!.legendIsbn).toBe("978-9956-0-7856-1");
  });

  it("installe Victimes avec le résumé FR ORIGINAL (4e de couverture) + EN", async () => {
    const m = await byNum("LG-CAT-0051");
    expect(m).toBeTruthy();
    expect(m!.title).toBe("Victimes");
    expect(m!.summaryEn).toMatch(/today's victims became tomorrow's perpetrators/);
    // Résumé FR = texte original transmis (remplace l'ancienne traduction).
    expect(m!.summary).toMatch(/Des victimes, la société en récolte par milliers/);
    expect(m!.summary).not.toMatch(/devenaient les bourreaux de demain/);
    expect(m!.legendGenreFr).toBe("Ouvrage de sensibilisation sociale");
    expect(m!.genre?.code).toBe("SENSIBILISATION");
  });

  it("remplace l'ANCIEN résumé FR connu de Victimes, mais préserve une saisie écran différente", async () => {
    const m = await byNum("LG-CAT-0051");
    expect(m).toBeTruthy();
    // 1) Remet l'ancien texte connu (signature « bourreaux de demain ») → doit être remplacé.
    await prisma.manuscript.update({ where: { id: m!.id }, data: { summary: "Et si les victimes d'aujourd'hui devenaient les bourreaux de demain ? Ancien texte." } });
    await applyCatalogueLegends(prisma);
    const afterKnown = await prisma.manuscript.findUniqueOrThrow({ where: { id: m!.id }, select: { summary: true } });
    expect(afterKnown.summary).toMatch(/Des victimes, la société en récolte par milliers/);
    // 2) Saisie manuelle différente (sans la signature) → préservée.
    await prisma.manuscript.update({ where: { id: m!.id }, data: { summary: "Résumé saisi à la main par le Marketing." } });
    await applyCatalogueLegends(prisma);
    const afterManual = await prisma.manuscript.findUniqueOrThrow({ where: { id: m!.id }, select: { summary: true } });
    expect(afterManual.summary).toBe("Résumé saisi à la main par le Marketing.");
    // Rétablit le texte original pour les autres tests.
    await applyCatalogueLegends(prisma); // ne retouche pas (saisie manuelle préservée)
    await prisma.manuscript.update({ where: { id: m!.id }, data: { summary: "Et si les victimes d'aujourd'hui devenaient les bourreaux de demain ? Ancien texte." } });
    await applyCatalogueLegends(prisma);
  });

  it("installe la légende de Paternité charnelle (FR + EN + libellés, collection Canari)", async () => {
    const m = await byNum("LG-CAT-0111");
    expect(m).toBeTruthy();
    expect(m!.title).toBe("Paternité charnelle");
    expect(m!.summary).toMatch(/manque d'amour d'un père/);
    expect(m!.summaryEn).toMatch(/father's absent love/);
    expect(m!.legendCollectionFr).toBe("Canari");
    expect(m!.legendGenreFr).toBe("Ouvrage de sensibilisation sociale");
    expect(m!.legendIsbn).toBe("978-9956-0-7861-5");
    expect(m!.legendAuthor).toBe("Zang Zang Elie Denis");
    expect(m!.genre?.code).toBe("SENSIBILISATION");
  });

  it("installe la légende de Bozayeur (FR + EN, ISBN officiel, prix 2 500 FCFA)", async () => {
    const m = await byNum("LG-CAT-0113");
    expect(m).toBeTruthy();
    expect(m!.title).toBe("Bozayeur");
    expect(m!.summary).toMatch(/Bikoé Junior/);
    expect(m!.summaryEn).toMatch(/exile were less a deliverance/);
    expect(m!.legendCollectionFr).toBe("Canari");
    expect(m!.legendGenreFr).toBe("Ouvrage de sensibilisation sociale");
    expect(m!.genre?.code).toBe("SENSIBILISATION");
    expect(m!.legendIsbn).toBe("978-9956-0-7783-0");
    expect(m!.legendAuthor).toBe("Arthur Bilounga");
    expect(m!.isbns.some((i) => i.isbn13 === "9789956077830")).toBe(true);
    // Année corrigée (confirmée 2022).
    expect(m!.publicationDate?.getUTCFullYear()).toBe(2022);
  });

  it("rattache une légende par le TITRE (fiche du fonds : réf. MS-… + ISBN provisoire)", async () => {
    // Simule un ouvrage du fonds : référence MS-…, titre en MAJUSCULES sans accent,
    // aucun ISBN officiel — donc introuvable par num ou ISBN, seulement par titre.
    const admin = await prisma.user.findUniqueOrThrow({ where: { username: "admin" } });
    const status = await prisma.workflowStatus.findFirstOrThrow();
    const ms = await prisma.manuscript.create({
      data: { manuscriptNumber: `MS-TTL-${Math.random().toString(36).slice(2, 7)}`, title: "PATERNITE CHARNELLE", statusId: status.id, ownerId: admin.id, origin: "soumission", language: "fr", receivedAt: new Date() },
    });
    try {
      await applyCatalogueLegends(prisma);
      const after = await prisma.manuscript.findUniqueOrThrow({ where: { id: ms.id }, select: { summary: true, legendAuthor: true, legendGenreFr: true, legendCollectionFr: true } });
      expect(after.legendAuthor).toBe("Zang Zang Elie Denis");
      expect(after.legendGenreFr).toBe("Ouvrage de sensibilisation sociale");
      expect(after.legendCollectionFr).toBe("Canari");
      expect(after.summary).toMatch(/Jade/);
    } finally {
      await prisma.manuscript.delete({ where: { id: ms.id } });
    }
  });

  it("installe les légendes des 4 nouveaux ouvrages (FR + EN)", async () => {
    const tourmente = await byNum("LG-CAT-0074");
    expect(tourmente!.title).toBe("Dans la tourmente…");
    expect(tourmente!.legendAuthor).toBe("Aline Fomete");
    expect(tourmente!.legendGenreFr).toBe("Roman");
    expect(tourmente!.summary).toMatch(/Derrière chaque silence/);
    expect(tourmente!.summaryEn).toMatch(/Behind every silence/);

    const bal = await byNum("LG-CAT-0112");
    expect(bal!.title).toBe("Le bal des vampires");
    expect(bal!.legendAuthor).toBe("Émile Kwegueng");
    expect(bal!.legendGenreFr).toMatch(/sociopolitique/);
    expect(bal!.summary).toMatch(/Mu-Yenga/);
    expect(bal!.summaryEn).toMatch(/Mu-Yenga/);

    const antenne = await byNum("LG-CAT-0076");
    expect(antenne!.title).toBe("L'Antenne de nos 30 ans");
    expect(antenne!.legendAuthor).toBe("Sous la direction de Rashel Malongo");
    expect(antenne!.legendGenreFr).toMatch(/collectif/);
    expect(antenne!.summary).toMatch(/journaliste/);
    expect(antenne!.summaryEn).toMatch(/journalist/);
  });

  it("expose la légende bilingue dans la liste du catalogue", async () => {
    const res = await app.inject({ method: "GET", url: "/api/v1/catalogue?q=enfant b", headers: { cookie: adminCookie } });
    expect(res.statusCode).toBe(200);
    const row = res.json().items.find((r: { reference: string }) => r.reference === "LG-CAT-0045");
    expect(row).toBeTruthy();
    expect(row.summary).toMatch(/circonstances de sa naissance/);
    expect(row.summaryEn).toMatch(/circumstances of their birth/);
    expect(row.collectionLabel).toBe("Canari");
    expect(row.collectionLabelEn).toBe("Canari");
    expect(row.genreLabel).toBe("Ouvrage de sensibilisation sociale");
    expect(row.genreLabelEn).toBe("Social Awareness Book");
    expect(row.isbn).toBe("978-9956-0-7767-0");
    expect(row.authorDisplay).toBe("Tchebal Dafrik");
    expect(row.pricePublic).toBe(2500);
    // Contrôle du catalogue : un ouvrage dont la légende est installée est marqué hasLegend.
    expect(row.hasLegend).toBe(true);
  });

  it("marque hasLegend = false pour un ouvrage sans légende installée", async () => {
    // Un ouvrage du catalogue général (import en masse) sans légende bilingue.
    const res = await app.inject({ method: "GET", url: "/api/v1/catalogue", headers: { cookie: adminCookie } });
    expect(res.statusCode).toBe(200);
    const items = res.json().items as { reference: string; hasLegend: boolean }[];
    const withLegend = items.filter((r) => r.hasLegend);
    const withoutLegend = items.filter((r) => !r.hasLegend);
    // Les 5 légendes installées sont marquées ; le reste du catalogue ne l'est pas.
    expect(withLegend.length).toBeGreaterThanOrEqual(5);
    expect(withoutLegend.length).toBeGreaterThan(0);
  });

  it("enregistre le synopsis anglais sans toucher au résumé français", async () => {
    const m = await byNum("LG-CAT-0048"); // J'étais une femme riche
    const before = m!.summary;
    const res = await app.inject({
      method: "PATCH",
      url: `/api/v1/catalogue/${m!.id}/summary`,
      headers: { cookie: adminCookie },
      payload: { summaryEn: "A brand new English synopsis for testing." },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().summaryEn).toBe("A brand new English synopsis for testing.");
    const after = await prisma.manuscript.findUniqueOrThrow({ where: { id: m!.id }, select: { summary: true, summaryEn: true } });
    expect(after.summaryEn).toBe("A brand new English synopsis for testing.");
    expect(after.summary).toBe(before); // le français n'a pas bougé
  });

  it("refuse un enregistrement de résumé sans aucune langue (400)", async () => {
    const m = await byNum("LG-CAT-0048");
    const res = await app.inject({ method: "PATCH", url: `/api/v1/catalogue/${m!.id}/summary`, headers: { cookie: adminCookie }, payload: {} });
    expect(res.statusCode).toBe(400);
  });

  // Lot du 07/12/2026 : 8 ouvrages transmis (2 déjà au fonds, 4 nouveaux +
  // 2 tomes de « L'Œil du loup »). Chacun reçoit sa légende FR + EN, son genre,
  // son auteur d'affichage et son ISBN officiel hyphéné.
  const lot0712: { num: string; title: string; author: string; genreCode: string; isbn13: string; isbnText: string; fr: RegExp; en: RegExp }[] = [
    { num: "LG-CAT-0081", title: "Un sourire apaise les larmes", author: "Vincent Siankam Njambou", genreCode: "ROMAN", isbn13: "9789956078219", isbnText: "978-9956-0-7821-9", fr: /Samuel Siewé/, en: /Samuel Siewé/ },
    { num: "LG-CAT-0021", title: "Itinéraire d'une débrouillarde devenue milliardaire", author: "Françoise Puene (Mamy Nyanga)", genreCode: "TEMOIGNAGE", isbn13: "9789956077939", isbnText: "978-9956-0-7793-9", fr: /Mamy Nyanga/, en: /Mamy Nyanga/ },
    { num: "LG-CAT-0114", title: "Les amis de l'inhumanité, suivi du clairaudient", author: "Christian Mouandjo Ebongue", genreCode: "ROMAN", isbn13: "9789956079575", isbnText: "978-9956-0-7957-5", fr: /humanité et inhumanité/, en: /humanity and inhumanity/ },
    { num: "LG-CAT-0115", title: "Les Étrangers", author: "Larmahi Zamedjo", genreCode: "THEATRE", isbn13: "9789956079506", isbnText: "978-9956-0-7950-6", fr: /L'étranger est-il toujours/, en: /the stranger always/ },
    { num: "LG-CAT-0116", title: "Les Racines", author: "Djallo Minima", genreCode: "TEMOIGNAGE", isbn13: "9789956363087", isbnText: "978-9956-3-6308-7", fr: /Association Culturelle Guiziga/, en: /Guiziga Cultural Association/ },
    { num: "LG-CAT-0117", title: "Le Glas", author: "Constance Koah", genreCode: "NOUVELLE", isbn13: "9789956079384", isbnText: "978-9956-0-7938-4", fr: /zones d'ombre de l'âme humaine/, en: /shadowy areas of the human soul/ },
    { num: "LG-CAT-0078", title: "L'Œil du loup ? — Tome I : L'âme perdue", author: "Simon Ahieton", genreCode: "ROMAN", isbn13: "9789956362912", isbnText: "978-9956-3-6291-2", fr: /Nkem Grégoire/, en: /Nkem Grégoire/ },
    { num: "LG-CAT-0079", title: "L'Œil du loup ? — Tome II : L'espoir", author: "Simon Ahieton", genreCode: "ROMAN", isbn13: "9789956362929", isbnText: "978-9956-3-6292-9", fr: /l'espoir demeure parfois la dernière force/, en: /hope sometimes remains the last force/ },
  ];
  for (const b of lot0712) {
    it(`installe la légende bilingue de « ${b.title} » (07/12)`, async () => {
      const m = await byNum(b.num);
      expect(m, b.num).toBeTruthy();
      expect(m!.title).toBe(b.title);
      expect(m!.legendAuthor).toBe(b.author);
      expect(m!.genre?.code).toBe(b.genreCode);
      expect(m!.legendIsbn).toBe(b.isbnText);
      expect(m!.isbns.some((i) => i.isbn13 === b.isbn13)).toBe(true);
      expect(m!.summary ?? "").toMatch(b.fr);
      expect(m!.summaryEn ?? "").toMatch(b.en);
      // Aucune mention « IA » dans le livrable (règle permanente).
      expect(`${m!.summary} ${m!.summaryEn}`).not.toMatch(/intelligence artificielle|généré par (une )?IA|\bAI-generated\b/i);
    });
  }

  // Lot du 08/12/2026 (docx « COUVERTURES & RESUMES 02 ») : 5 ouvrages (1 déjà au
  // fonds + 4 nouveaux). « L'Autre Maison » porte un ISBN RÉSERVÉ en banque
  // (9789956079681) : il doit être RATTACHÉ (pas recréé) — sinon doublon isbn13.
  const lot0812: { num: string; title: string; author: string; genreCode: string; isbn13: string; isbnText: string; fr: RegExp; en: RegExp }[] = [
    { num: "LG-CAT-0080", title: "Le Roi Mbella ou la déchéance d'un tyran", author: "Samuel Eddy Mbog", genreCode: "ROMAN", isbn13: "9789956077977", isbnText: "978-9956-0-7797-7", fr: /autel des Assombos/, en: /altar of the Assombos/ },
    { num: "LG-CAT-0118", title: "L'Autre Maison, l'épreuve silencieuse", author: "Hermine Dougwa Ngouoko", genreCode: "ROMAN", isbn13: "9789956079681", isbnText: "978-9956-0-7968-1", fr: /huit années/, en: /eight years/ },
    { num: "LG-CAT-0119", title: "Les Mains dans le Cambouis", author: "Jean-Marie Mollo Olinga", genreCode: "ESSAI", isbn13: "9789956078486", isbnText: "978-9956-0-7848-6", fr: /le peuple raconte sa République/i, en: /tell the story of their Republic/i },
    { num: "LG-CAT-0120", title: "Minkana mi Iton", author: "Commandant Mvondo Charles", genreCode: "SENSIBILISATION", isbn13: "9789956078325", isbnText: "978-9956-0-7832-5", fr: /proverbes Eton/, en: /Eton proverbs/ },
    { num: "LG-CAT-0121", title: "L'Élève fatal", author: "Rosario Nga", genreCode: "ROMAN", isbn13: "9789956078516", isbnText: "978-9956-0-7851-6", fr: /Awùa/, en: /Awùa/ },
  ];
  for (const b of lot0812) {
    it(`installe la légende bilingue de « ${b.title} » (08/12)`, async () => {
      const m = await byNum(b.num);
      expect(m, b.num).toBeTruthy();
      expect(m!.title).toBe(b.title);
      expect(m!.legendAuthor).toBe(b.author);
      expect(m!.genre?.code).toBe(b.genreCode);
      expect(m!.legendIsbn).toBe(b.isbnText);
      // ISBN officiel rattaché à CET ouvrage (et une seule fois — jamais dupliqué).
      expect(m!.isbns.filter((i) => i.isbn13 === b.isbn13).length).toBe(1);
      const owners = await prisma.isbn.count({ where: { isbn13: b.isbn13 } });
      expect(owners, `ISBN ${b.isbn13} unique`).toBe(1);
      expect(m!.summary ?? "").toMatch(b.fr);
      expect(m!.summaryEn ?? "").toMatch(b.en);
      expect(`${m!.summary} ${m!.summaryEn}`).not.toMatch(/intelligence artificielle|généré par (une )?IA|\bAI-generated\b/i);
    });
  }

  // Robustesse production (D-103) : si le seed complet n'a PAS créé un nouvel
  // ouvrage (échec/temps dépassé), le script dédié des légendes doit le CRÉER
  // lui-même (createIfMissing), pour qu'il soit présent au catalogue marketing et
  // rapprochable d'une couverture.
  it("createIfMissing : recrée la fiche d'un nouvel ouvrage absent (Le Glas)", async () => {
    const num = "LG-CAT-0117";
    const before = await prisma.manuscript.findUnique({ where: { manuscriptNumber: num }, select: { id: true } });
    expect(before).toBeTruthy();
    // On simule une base où l'ouvrage n'a pas été créé : on écarte la fiche
    // existante de la recherche de la légende (num + ISBN + TITRE rendus
    // introuvables — le titre aussi, car la légende retrouve désormais la fiche
    // par le titre via `matchTitle`).
    const stamp = Date.now();
    await prisma.isbn.updateMany({ where: { manuscriptId: before!.id }, data: { isbn13: `TMP-TEST-${stamp}` } });
    await prisma.manuscript.update({ where: { id: before!.id }, data: { manuscriptNumber: `${num}-OLD-${stamp}`, title: `__ABSENT__${stamp}` } });

    const stats = await applyCatalogueLegends(prisma);
    expect(stats.created).toBeGreaterThanOrEqual(1);

    const recreated = await prisma.manuscript.findUnique({
      where: { manuscriptNumber: num },
      include: { isbns: true, genre: true, workContributors: { include: { partner: true } } },
    });
    expect(recreated, "la fiche doit être recréée").toBeTruthy();
    expect(recreated!.title).toBe("Le Glas");
    expect(recreated!.isBackCatalogue).toBe(true);
    expect(recreated!.genre?.code).toBe("NOUVELLE");
    expect(recreated!.legendAuthor).toBe("Constance Koah");
    expect(recreated!.isbns.some((i) => i.isbn13 === "9789956079384")).toBe(true);
    expect(recreated!.summary ?? "").toMatch(/zones d'ombre de l'âme humaine/);
    expect(recreated!.summaryEn ?? "").toMatch(/shadowy areas of the human soul/);
    // L'auteur réel est rattaché à la fiche créée.
    expect(recreated!.workContributors.some((c) => c.partner.penName === "Constance Koah")).toBe(true);

    // Idempotent : un second passage ne recrée rien (fiche déjà présente).
    const stats2 = await applyCatalogueLegends(prisma);
    expect(stats2.created).toBe(0);
    const count = await prisma.manuscript.count({ where: { manuscriptNumber: num } });
    expect(count).toBe(1);

    // Nettoyage : on supprime la fiche recréée et on restaure l'originale
    // (num + ISBN + titre), pour ne laisser aucun doublon dans la base de test partagée.
    const created = await prisma.manuscript.findUniqueOrThrow({ where: { manuscriptNumber: num }, select: { id: true } });
    await prisma.isbn.deleteMany({ where: { manuscriptId: created.id } });
    await prisma.workContributor.deleteMany({ where: { manuscriptId: created.id } });
    await prisma.manuscript.delete({ where: { id: created.id } });
    await prisma.manuscript.update({ where: { id: before!.id }, data: { manuscriptNumber: num, title: "Le Glas" } });
    await prisma.isbn.updateMany({ where: { manuscriptId: before!.id }, data: { isbn13: "9789956079384" } });
  }, 60000);

  // D-114 (signalé le 10/12/2026) : un manuscrit de PRODUCTION préexistant (réf.
  // MS-…, ISBN provisoire, sans résumé) portant le MÊME TITRE qu'une légende
  // `createIfMissing` doit RECEVOIR la légende (résumé FR/EN, auteur, ISBN officiel
  // affiché) grâce à `matchTitle` — pour que son partage porte enfin le résumé.
  // L'ISBN officiel déjà détenu par la fiche de fonds ne doit NI être réutilisé NI
  // faire planter l'application (garde « ISBN jamais réutilisé »). Reproduit « Les
  // Mains dans le Cambouis » (MS-2026-0145) partagé sans légende.
  it("matchTitle : la légende se pose sur le vrai manuscrit de production (même titre)", async () => {
    const status = await prisma.workflowStatus.findFirstOrThrow({ orderBy: { stepOrder: "asc" } });
    const adminId = (await prisma.user.findFirstOrThrow({ where: { username: "admin" } })).id;
    const ref = "MS-2026-0145";
    await prisma.isbn.deleteMany({ where: { manuscript: { manuscriptNumber: ref } } });
    await prisma.manuscript.deleteMany({ where: { manuscriptNumber: ref } });
    const prod = await prisma.manuscript.create({
      data: {
        manuscriptNumber: ref,
        title: "les mains dans le cambouis", // titre saisi par l'opérateur (casse quelconque)
        language: "fr",
        statusId: status.id,
        ownerId: adminId,
        receivedAt: new Date(),
        createdBy: adminId,
        updatedBy: adminId,
        isbns: { create: { isbn13: `PROV-${ref}`, format: "print", status: "assigned", assignedAt: new Date() } },
      },
    });
    expect(prod.summary).toBeNull();

    await applyCatalogueLegends(prisma);

    const after = await prisma.manuscript.findUniqueOrThrow({
      where: { manuscriptNumber: ref },
      include: { isbns: true },
    });
    // La légende s'est posée sur LE manuscrit de production (pas sur un doublon).
    expect(after.title).toBe("Les Mains dans le Cambouis");
    expect(after.legendAuthor).toBe("Jean-Marie Mollo Olinga");
    expect(after.legendIsbn).toBe("978-9956-0-7848-6");
    expect((after.summary ?? "").length).toBeGreaterThan(0);
    expect((after.summaryEn ?? "").length).toBeGreaterThan(0);
    // « ISBN jamais réutilisé » : l'ISBN officiel reste sur la fiche de fonds ;
    // le manuscrit de production conserve son ISBN provisoire (pas de crash).
    const official = await prisma.isbn.findFirst({ where: { isbn13: "9789956078486" } });
    expect(official).toBeTruthy();
    expect(official!.manuscriptId).not.toBe(after.id);
    expect(after.isbns.some((i) => i.isbn13 === `PROV-${ref}`)).toBe(true);

    // Nettoyage (base de test partagée).
    await prisma.isbn.deleteMany({ where: { manuscriptId: after.id } });
    await prisma.manuscript.delete({ where: { id: after.id } });
  }, 60000);
});
