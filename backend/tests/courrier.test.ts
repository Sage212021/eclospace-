import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";
import { extractSessionCookie, createUserWithRole } from "./helpers.js";

// ════════════════════════════════════════════════════════════════════════════
// MODULE COURRIER — Lot 1 « Socle » (D-123) — Critères de recette (docs/07 §11).
// Les 15 critères de la V2 §20. Le Lot 1 en couvre 14 ; le critère 8 (prolongation
// d'échéance : motif + approbation habilitée) relève du Lot 2 (échéances/relances/
// escalades, docs/07 §10) et y sera validé — il est ici marqué « à venir (Lot 2) ».
// ════════════════════════════════════════════════════════════════════════════

const PWD = "Courrier123!";
const rnd = () => Math.random().toString(36).slice(2, 7);

async function login(app: FastifyInstance, username: string, password: string): Promise<string> {
  const r = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { username, password } });
  if (r.statusCode !== 200) throw new Error(`login ${username} → ${r.statusCode}`);
  return extractSessionCookie(r.cookies.map((c) => `${c.name}=${c.value}`));
}

describe("Module Courrier — Lot 1 (socle) — critères de recette", () => {
  let app: FastifyInstance;
  const s = rnd();
  let bureauCookie: string; // ASSISTANT_EDITORIAL = bureau d'ordre (guichet unique)
  let dgCookie: string; // DIR_GENERAL = Direction générale (voit le Secret)
  let dirCookie: string; // RESP_FINANCE = une direction (consultation + saisie)
  let otherCookie: string; // RESP_COMMERCIAL = direction NON affectée
  let unauthCookie: string; // CORRECTEUR = aucun droit courrier
  let bureauId: string;
  let dgId: string;
  let dirId: string;
  const createdCourriers: string[] = [];

  beforeAll(async () => {
    app = await buildApp();
    bureauId = (await createUserWithRole(`courr_bureau_${s}`, "ASSISTANT_EDITORIAL", PWD)).id;
    dgId = (await createUserWithRole(`courr_dg_${s}`, "DIR_GENERAL", PWD)).id;
    dirId = (await createUserWithRole(`courr_dir_${s}`, "RESP_FINANCE", PWD)).id;
    await createUserWithRole(`courr_other_${s}`, "RESP_COMMERCIAL", PWD);
    await createUserWithRole(`courr_unauth_${s}`, "CORRECTEUR", PWD);
    bureauCookie = await login(app, `courr_bureau_${s}`, PWD);
    dgCookie = await login(app, `courr_dg_${s}`, PWD);
    dirCookie = await login(app, `courr_dir_${s}`, PWD);
    otherCookie = await login(app, `courr_other_${s}`, PWD);
    unauthCookie = await login(app, `courr_unauth_${s}`, PWD);
  });

  afterAll(async () => {
    const ids = createdCourriers;
    await prisma.courrierAffectation.deleteMany({ where: { courrierId: { in: ids } } }).catch(() => {});
    await prisma.courrierMouvement.deleteMany({ where: { courrierId: { in: ids } } }).catch(() => {});
    await prisma.courrierPreuve.deleteMany({ where: { courrierId: { in: ids } } }).catch(() => {});
    await prisma.courrierValidation.deleteMany({ where: { courrierId: { in: ids } } }).catch(() => {});
    await prisma.courrier.deleteMany({ where: { id: { in: ids } } }).catch(() => {});
    await prisma.courrierDelegation.deleteMany({ where: { OR: [{ titulaireUserId: dgId }, { suppleantUserId: dirId }, { titulaireUserId: bureauId }] } }).catch(() => {});
    for (const u of [`courr_bureau_${s}`, `courr_dg_${s}`, `courr_dir_${s}`, `courr_other_${s}`, `courr_unauth_${s}`]) {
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

  // Crée un courrier et mémorise son id pour le nettoyage.
  async function create(cookie: string, body: Record<string, unknown>) {
    const r = await app.inject({ method: "POST", url: "/api/v1/courrier", headers: { cookie }, payload: body });
    if (r.statusCode === 201) createdCourriers.push((r.json() as { id: string }).id);
    return r;
  }

  // ─── Critère 1 : une direction soumet mais ne peut PAS attribuer de numéro ──
  it("1) une direction peut soumettre un courrier mais ne peut pas lui attribuer de numéro officiel", async () => {
    const r = await create(dirCookie, { sens: "depart", objet: `Lettre partenaire ${s}` });
    expect(r.statusCode).toBe(201);
    const { id, numero } = r.json() as { id: string; numero: string | null };
    expect(numero).toBeNull(); // brouillon, pas de numéro
    // La direction (saisie seulement) n'a pas courrier:validation → 403 sur l'enregistrement.
    const reg = await app.inject({ method: "POST", url: `/api/v1/courrier/${id}/enregistrer`, headers: { cookie: dirCookie }, payload: {} });
    expect(reg.statusCode).toBe(403);
  });

  // ─── Critère 2 : le bureau enregistre une arrivée → numéro ARR unique ───────
  it("2) le Secrétariat enregistre une arrivée et obtient un numéro ARR unique", async () => {
    const a = await create(bureauCookie, { sens: "arrivee", objet: `Courrier ministère ${s}` });
    const idA = (a.json() as { id: string }).id;
    const regA = await app.inject({ method: "POST", url: `/api/v1/courrier/${idA}/enregistrer`, headers: { cookie: bureauCookie }, payload: {} });
    expect(regA.statusCode).toBe(200);
    const numA = (regA.json() as { numero: string }).numero;
    expect(numA).toMatch(/^ARR-\d{4}-\d{4}$/);

    const b = await create(bureauCookie, { sens: "arrivee", objet: `Courrier librairie ${s}` });
    const idB = (b.json() as { id: string }).id;
    const regB = await app.inject({ method: "POST", url: `/api/v1/courrier/${idB}/enregistrer`, headers: { cookie: bureauCookie }, payload: {} });
    const numB = (regB.json() as { numero: string }).numero;
    expect(numB).not.toBe(numA);
    // Ré-enregistrer est refusé (numéro déjà attribué).
    const again = await app.inject({ method: "POST", url: `/api/v1/courrier/${idA}/enregistrer`, headers: { cookie: bureauCookie }, payload: {} });
    expect(again.statusCode).toBe(409);
  });

  // ─── Critère 3 : un seul responsable principal ──────────────────────────────
  it("3) une arrivée affectée à plusieurs n'a qu'UN seul responsable principal", async () => {
    const a = await create(bureauCookie, { sens: "arrivee", objet: `À ventiler ${s}` });
    const id = (a.json() as { id: string }).id;
    await app.inject({ method: "POST", url: `/api/v1/courrier/${id}/enregistrer`, headers: { cookie: bureauCookie }, payload: {} });
    // Deux « principal » dans le même appel → refusé.
    const two = await app.inject({
      method: "POST",
      url: `/api/v1/courrier/${id}/affectation`,
      headers: { cookie: bureauCookie },
      payload: { cibles: [{ user_id: dirId, role: "principal" }, { user_id: dgId, role: "principal" }] },
    });
    expect(two.statusCode).toBe(409);
    // Un principal + un consulté → ok.
    const ok = await app.inject({
      method: "POST",
      url: `/api/v1/courrier/${id}/affectation`,
      headers: { cookie: bureauCookie },
      payload: { cibles: [{ user_id: dirId, role: "principal" }, { user_id: dgId, role: "consulte" }] },
    });
    expect(ok.statusCode).toBe(200);
    expect((ok.json() as { statut: string }).statut).toBe("affecte");
    // Un second principal après coup → refusé (un seul principal actif).
    const second = await app.inject({
      method: "POST",
      url: `/api/v1/courrier/${id}/affectation`,
      headers: { cookie: bureauCookie },
      payload: { cibles: [{ user_id: dgId, role: "principal" }] },
    });
    expect(second.statusCode).toBe(409);
  });

  // ─── Critère 4 : confidentiel/secret — contrôle serveur du CONTENU ──────────
  it("4) un utilisateur non autorisé ne peut consulter ni contenu ni pièces d'un courrier confidentiel (serveur)", async () => {
    const c = await create(bureauCookie, { sens: "arrivee", objet: `Dossier sensible ${s}`, confidentialite: "confidentiel" });
    const id = (c.json() as { id: string }).id;
    // Une direction non affectée (hors périmètre) ne voit même pas le détail.
    const other = await app.inject({ method: "GET", url: `/api/v1/courrier/${id}`, headers: { cookie: otherCookie } });
    expect(other.statusCode).toBe(404);
    // Un rôle sans aucun droit courrier est refusé d'emblée (403 permission).
    const unauth = await app.inject({ method: "GET", url: `/api/v1/courrier/${id}`, headers: { cookie: unauthCookie } });
    expect(unauth.statusCode).toBe(403);
    // La direction affectée (nommément) voit bien le contenu.
    await app.inject({ method: "POST", url: `/api/v1/courrier/${id}/affectation`, headers: { cookie: bureauCookie }, payload: { cibles: [{ user_id: dirId, role: "consulte" }] } });
    const dir = await app.inject({ method: "GET", url: `/api/v1/courrier/${id}`, headers: { cookie: dirCookie } });
    expect(dir.statusCode).toBe(200);
    expect((dir.json() as { content_visible: boolean }).content_visible).toBe(true);
  });

  // ─── Critère 5 : Secret — bureau sans habilitation ≠ contenu ; DG oui ────────
  it("5) le bureau ne peut ouvrir un Secret sans habilitation ; la DG a la visibilité prévue", async () => {
    const c = await create(dgCookie, { sens: "arrivee", objet: `TRÈS SECRET ${s}`, confidentialite: "secret" });
    const id = (c.json() as { id: string }).id;
    // Le bureau voit la LIGNE (métadonnées) mais pas le CONTENU.
    const bureau = await app.inject({ method: "GET", url: `/api/v1/courrier/${id}`, headers: { cookie: bureauCookie } });
    expect(bureau.statusCode).toBe(200);
    const bj = bureau.json() as { content_visible: boolean; objet: string };
    expect(bj.content_visible).toBe(false);
    expect(bj.objet).not.toContain("SECRET");
    // La DG voit le contenu.
    const dg = await app.inject({ method: "GET", url: `/api/v1/courrier/${id}`, headers: { cookie: dgCookie } });
    expect((dg.json() as { content_visible: boolean; objet: string }).content_visible).toBe(true);
    expect((dg.json() as { objet: string }).objet).toContain("SECRET");
  });

  // ─── Critère 6 : concurrence — deux enregistrements ≠ même numéro ───────────
  it("6) des enregistrements simultanés ne génèrent jamais le même numéro (atomicité)", async () => {
    const N = 6;
    const ids: string[] = [];
    for (let i = 0; i < N; i++) {
      const r = await create(bureauCookie, { sens: "depart", objet: `Départ concurrent ${s}-${i}` });
      const id = (r.json() as { id: string }).id;
      // amener au statut « soumis » (enregistrable pour un départ)
      await app.inject({ method: "POST", url: `/api/v1/courrier/${id}/statut`, headers: { cookie: bureauCookie }, payload: { statut: "soumis" } });
      ids.push(id);
    }
    const results = await Promise.all(ids.map((id) => app.inject({ method: "POST", url: `/api/v1/courrier/${id}/enregistrer`, headers: { cookie: bureauCookie }, payload: {} })));
    const numeros = results.map((r) => (r.json() as { numero: string }).numero);
    expect(numeros.every((n) => /^DEP-\d{4}-\d{4}$/.test(n))).toBe(true);
    expect(new Set(numeros).size).toBe(N); // tous distincts
  });

  // ─── Critère 7 : modification après validation l'invalide ───────────────────
  it("7) une modification du contenu après validation invalide la validation et relance le circuit", async () => {
    const r = await create(dirCookie, { sens: "depart", objet: `Projet à valider ${s}` });
    const id = (r.json() as { id: string }).id;
    await app.inject({ method: "POST", url: `/api/v1/courrier/${id}/statut`, headers: { cookie: bureauCookie }, payload: { statut: "soumis" } });
    await app.inject({ method: "POST", url: `/api/v1/courrier/${id}/statut`, headers: { cookie: bureauCookie }, payload: { statut: "en_validation" } });
    const val = await app.inject({ method: "POST", url: `/api/v1/courrier/${id}/validation`, headers: { cookie: dgCookie }, payload: { etape: "Validation DG", decision: "approuve" } });
    expect(val.statusCode).toBe(201);
    expect((val.json() as { statut: string }).statut).toBe("a_signer");
    // Modification du contenu après validation.
    const edit = await app.inject({ method: "PATCH", url: `/api/v1/courrier/${id}`, headers: { cookie: dirCookie }, payload: { objet: `Projet MODIFIÉ ${s}` } });
    expect(edit.statusCode).toBe(200);
    const after = edit.json() as { statut: string; validations: { invalidee_le: string | null }[] };
    expect(after.statut).toBe("a_corriger");
    expect(after.validations.some((v) => v.invalidee_le)).toBe(true);
  });

  // ─── Critère 9 : une preuve d'expédition ne marque pas « reçu » ─────────────
  it("9) une preuve d'expédition n'entraîne jamais le passage à « reçu »", async () => {
    const r = await create(bureauCookie, { sens: "depart", objet: `Envoi à décharger ${s}` });
    const id = (r.json() as { id: string }).id;
    for (const st of ["soumis", "en_validation", "a_signer", "pret_a_expedier", "expedie"]) {
      const t = await app.inject({ method: "POST", url: `/api/v1/courrier/${id}/statut`, headers: { cookie: bureauCookie }, payload: { statut: st } });
      expect(t.statusCode).toBe(200);
    }
    const preuve = await app.inject({ method: "POST", url: `/api/v1/courrier/${id}/preuve`, headers: { cookie: bureauCookie }, payload: { type: "decharge_depart", enregistree_sans_scan: true, reference: "BORD-001", deposant_nom: "Coursier Paul" } });
    expect(preuve.statusCode).toBe(201);
    const statut = (preuve.json() as { statut: string }).statut;
    expect(statut).toBe("decharge");
    expect(statut).not.toBe("recu");
  });

  // ─── Critère 10 : clôture sans résultat NI motif bloquée ────────────────────
  it("10) une clôture sans résultat ni motif est bloquée, avec motif elle passe", async () => {
    const r = await create(bureauCookie, { sens: "arrivee", objet: `À clore ${s}` });
    const id = (r.json() as { id: string }).id;
    await app.inject({ method: "POST", url: `/api/v1/courrier/${id}/enregistrer`, headers: { cookie: bureauCookie }, payload: {} });
    await app.inject({ method: "POST", url: `/api/v1/courrier/${id}/statut`, headers: { cookie: bureauCookie }, payload: { statut: "traite" } });
    const noMotif = await app.inject({ method: "POST", url: `/api/v1/courrier/${id}/statut`, headers: { cookie: bureauCookie }, payload: { statut: "clos" } });
    expect(noMotif.statusCode).toBe(400);
    const withResult = await app.inject({ method: "POST", url: `/api/v1/courrier/${id}/statut`, headers: { cookie: bureauCookie }, payload: { statut: "clos", resultat_cloture: "Réponse envoyée, dossier classé." } });
    expect(withResult.statusCode).toBe(200);
    expect((withResult.json() as { statut: string }).statut).toBe("clos");
  });

  // ─── Critère 11 : annulation conserve le numéro et l'historique ─────────────
  it("11) une annulation conserve le numéro et l'historique (jamais de suppression)", async () => {
    const r = await create(bureauCookie, { sens: "arrivee", objet: `À annuler ${s}` });
    const id = (r.json() as { id: string }).id;
    const reg = await app.inject({ method: "POST", url: `/api/v1/courrier/${id}/enregistrer`, headers: { cookie: bureauCookie }, payload: {} });
    const numero = (reg.json() as { numero: string }).numero;
    const noMotif = await app.inject({ method: "POST", url: `/api/v1/courrier/${id}/statut`, headers: { cookie: bureauCookie }, payload: { statut: "annule" } });
    expect(noMotif.statusCode).toBe(400); // motif obligatoire
    const cancel = await app.inject({ method: "POST", url: `/api/v1/courrier/${id}/statut`, headers: { cookie: bureauCookie }, payload: { statut: "annule", motif: "Doublon avec ARR précédent." } });
    expect(cancel.statusCode).toBe(200);
    const row = await prisma.courrier.findUnique({ where: { id } });
    expect(row?.deletedAt).toBeNull(); // toujours présent
    expect(row?.numero).toBe(numero); // numéro conservé
    expect(row?.statut).toBe("annule");
  });

  // ─── Critère 12 : pièces accessibles aux habilités, masquées aux autres ─────
  it("12) les pièces d'un courrier restent accessibles aux habilités et masquées aux autres", async () => {
    const admin = await prisma.user.findFirstOrThrow({ where: { username: "admin" } });
    const doc = await prisma.document.create({ data: { entityType: "courrier", entityId: "x", category: "piece_etape", title: `Décharge ${s}`, createdBy: admin.id, updatedBy: admin.id } });
    await prisma.documentVersion.create({ data: { documentId: doc.id, versionNumber: 1, filePath: `test/decharge-${s}.pdf`, fileSize: 10, mimeType: "application/pdf", sha256Hash: "0".repeat(64), uploadedBy: admin.id } });
    const r = await create(bureauCookie, { sens: "arrivee", objet: `Avec pièce ${s}`, confidentialite: "confidentiel" });
    const id = (r.json() as { id: string }).id;
    await app.inject({ method: "POST", url: `/api/v1/courrier/${id}/preuve`, headers: { cookie: bureauCookie }, payload: { type: "accuse_arrivee", document_id: doc.id } });
    // Habilité (bureau) : la pièce est référencée.
    const seen = await app.inject({ method: "GET", url: `/api/v1/courrier/${id}`, headers: { cookie: bureauCookie } });
    expect((seen.json() as { preuves: { document_id: string }[] }).preuves[0].document_id).toBe(doc.id);
    // Non habilité (hors périmètre) : aucun accès → 404 (ni contenu ni pièces).
    const hidden = await app.inject({ method: "GET", url: `/api/v1/courrier/${id}`, headers: { cookie: otherCookie } });
    expect(hidden.statusCode).toBe(404);
    // (Pas de nettoyage du Document/DocumentVersion : la suppression est interdite
    // en base — versionnage append-only, contrainte d'intégrité. La base de test
    // est réinitialisée entre les exécutions.)
  });

  // ─── Critère 13 : liste/registre/recherche ne divulguent pas le protégé ─────
  it("13) la liste et le registre ne divulguent pas le contenu protégé", async () => {
    const c = await create(dgCookie, { sens: "arrivee", objet: `SECRET-LISTE ${s}`, confidentialite: "secret" });
    const id = (c.json() as { id: string }).id;
    // Le bureau voit la ligne dans la liste, mais l'objet est masqué.
    const list = await app.inject({ method: "GET", url: `/api/v1/courrier`, headers: { cookie: bureauCookie } });
    const row = (list.json() as { id: string; objet: string; content_visible: boolean }[]).find((x) => x.id === id);
    expect(row).toBeTruthy();
    expect(row!.content_visible).toBe(false);
    expect(row!.objet).not.toContain("SECRET-LISTE");
    // Idem dans le registre.
    const reg = await app.inject({ method: "GET", url: `/api/v1/courrier/registre`, headers: { cookie: bureauCookie } });
    const regRow = (reg.json() as { id: string; objet: string }[]).find((x) => x.id === id);
    expect(regRow!.objet).not.toContain("SECRET-LISTE");
  });

  // ─── Critère 14 : registre filtrable, exportable — export journalisé ────────
  it("14) le registre est filtrable et exportable par les autorisés ; l'export est journalisé", async () => {
    const filtered = await app.inject({ method: "GET", url: `/api/v1/courrier/registre?sens=arrivee`, headers: { cookie: bureauCookie } });
    expect(filtered.statusCode).toBe(200);
    expect((filtered.json() as { sens: string }[]).every((x) => x.sens === "arrivee")).toBe(true);
    const before = await prisma.auditLog.count({ where: { action: "export", entityType: "courrier_registre" } });
    const exported = await app.inject({ method: "GET", url: `/api/v1/courrier/registre?sens=depart&export=1`, headers: { cookie: bureauCookie } });
    expect(exported.statusCode).toBe(200);
    const after = await prisma.auditLog.count({ where: { action: "export", entityType: "courrier_registre" } });
    expect(after).toBe(before + 1);
  });

  // ─── Critère 15 : délégation datée expire automatiquement + historisée ──────
  it("15) une délégation temporaire expire automatiquement à sa date de fin et reste historisée", async () => {
    const day = 86400000;
    const now = Date.now();
    // Active (debut hier, fin demain).
    const active = await app.inject({
      method: "POST",
      url: `/api/v1/courrier/delegations`,
      headers: { cookie: dgCookie },
      payload: { titulaire_user_id: dgId, suppleant_user_id: dirId, perimetre: "Secrétariat", debut: new Date(now - day).toISOString(), fin: new Date(now + day).toISOString() },
    });
    expect(active.statusCode).toBe(201);
    expect((active.json() as { active: boolean }).active).toBe(true);
    // Expirée (debut et fin dans le passé) : acceptée mais inactive.
    const expired = await app.inject({
      method: "POST",
      url: `/api/v1/courrier/delegations`,
      headers: { cookie: dgCookie },
      payload: { titulaire_user_id: dgId, suppleant_user_id: dirId, perimetre: "Secrétariat", debut: new Date(now - 3 * day).toISOString(), fin: new Date(now - day).toISOString() },
    });
    expect(expired.statusCode).toBe(201);
    expect((expired.json() as { active: boolean }).active).toBe(false);
    // Les deux restent historisées et lisibles.
    const list = await app.inject({ method: "GET", url: `/api/v1/courrier/delegations`, headers: { cookie: dgCookie } });
    const rows = list.json() as { active: boolean }[];
    expect(rows.filter((r) => r.active === false).length).toBeGreaterThanOrEqual(1);
    // Le périmètre « Direction générale » n'est délégable que par la DG.
    const forbidden = await app.inject({
      method: "POST",
      url: `/api/v1/courrier/delegations`,
      headers: { cookie: bureauCookie },
      payload: { titulaire_user_id: dgId, suppleant_user_id: dirId, perimetre: "Direction générale", debut: new Date(now - day).toISOString(), fin: new Date(now + day).toISOString() },
    });
    expect(forbidden.statusCode).toBe(403);
  });
});
