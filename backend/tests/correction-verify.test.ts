import { describe, expect, it } from "vitest";
import {
  normalizeForMatch,
  isVerifiableQuote,
  extractQuotedSentence,
  locatePage,
  fixLocationPages,
  buildPagesFromTexts,
  verifyAnomalies,
  verifySweepReleve,
} from "../src/lib/correctionVerify.js";
import { extractDocxPageTexts } from "../src/lib/aiRunner.js";
import type { ParsedAnomaly } from "../src/lib/correctionAnomalies.js";

// GARDE-FOU ANTI-FABRICATION DE LA RELECTURE (demande opérateur 26/12/2026).
// Le relecteur signalait des fautes qui n'existaient PAS dans le manuscrit
// (« commissariat du 10e »…) avec de FAUX numéros de page. On vérifie désormais
// que chaque citation existe RÉELLEMENT dans le texte, mot pour mot, et on donne
// la VRAIE page. Ces tests couvrent la mécanique déterministe.

// Un extrait de manuscrit (pagination réelle, 3 pages).
const PAGES = buildPagesFromTexts([
  "Il faisait beau ce matin-là, et l'enfant marchait vers l'école sans se presser.",
  "Les témoins affirment que la scène s'est déroulée près du marché central de la ville.",
  "Elle referma la porte doucement, puis s'assit pour relire la longue lettre reçue la veille.",
]);
const FULL = PAGES.map((p) => p.text).join("\n\n");

describe("normalizeForMatch", () => {
  it("rend identiques deux textes qui ne diffèrent que par apostrophes, guillemets, œ, casse, espaces", () => {
    const a = normalizeForMatch("L’enfant   marchait «\u00A0vers\u00A0» l'ŒUVRE");
    const b = normalizeForMatch("l'enfant marchait vers l'oeuvre");
    expect(a).toBe(b);
  });
});

describe("isVerifiableQuote", () => {
  it("accepte une phrase (≥ 3 mots, ≥ 15 car.) et refuse un extrait trop court", () => {
    expect(isVerifiableQuote("l'enfant marchait vers l'école")).toBe(true);
    expect(isVerifiableQuote("va")).toBe(false);
    expect(isVerifiableQuote("le chat")).toBe(false);
  });
});

describe("extractQuotedSentence", () => {
  it("extrait la phrase entre guillemets français ou droits", () => {
    expect(extractQuotedSentence("- [accord · C2] « il referma la porte » → correction | p.4")).toBe("il referma la porte");
    expect(extractQuotedSentence('- [typo · C3] "deux espaces" → un espace | page 2')).toBe("deux espaces");
    expect(extractQuotedSentence("Segment 3 : RAS")).toBeNull();
  });
});

describe("locatePage", () => {
  it("renvoie la page RÉELLE où se trouve la citation (apostrophe/casse indifférentes)", () => {
    expect(locatePage(PAGES, "l’enfant marchait vers l’école")).toBe(1);
    expect(locatePage(PAGES, "près du marché central")).toBe(2);
    expect(locatePage(PAGES, "elle referma la porte doucement")).toBe(3);
  });
  it("renvoie null si introuvable ou sans pagination", () => {
    expect(locatePage(PAGES, "commissariat du 10e arrondissement")).toBeNull();
    expect(locatePage(null, "l'enfant marchait")).toBeNull();
  });
});

describe("fixLocationPages", () => {
  it("remplace un numéro de page par la vraie page", () => {
    expect(fixLocationPages("Chapitre 2, p.4", 2)).toBe("Chapitre 2, page 2");
  });
  it("neutralise un numéro de page non vérifiable", () => {
    expect(fixLocationPages("page 4", null)).toBe("(page à confirmer)");
  });
  it("ajoute la vraie page quand la localisation n'en portait pas", () => {
    expect(fixLocationPages("Chapitre 2", 2)).toBe("Chapitre 2 — page 2");
  });
  it("marque une page APPROXIMATIVE (.docx) « ≈ N (à confirmer) » et jamais exacte", () => {
    expect(fixLocationPages("p.4", 2, true)).toBe("page \u2248 2 (\u00E0 confirmer)");
    expect(fixLocationPages("Chapitre 2", 2, true)).toBe("Chapitre 2 — page \u2248 2 (\u00E0 confirmer)");
    // PDF (exact) reste « page N ».
    expect(fixLocationPages("p.4", 2, false)).toBe("page 2");
  });
});

describe("verifyAnomalies — fiches structurées", () => {
  const mk = (element: string, location: string): ParsedAnomaly => ({
    severity: "C2", face: null, location, element, observation: "constat", proposal: "corr", justification: null,
  });

  it("REJETTE une anomalie dont la citation n'existe pas dans le manuscrit", () => {
    const anomalies = [
      mk("elle referma la porte doucement", "Chapitre 3, p.99"),
      mk("au commissariat du 10e arrondissement", "page 4"), // inventée
    ];
    const { kept, stats } = verifyAnomalies(anomalies, { fullText: FULL, pages: PAGES });
    expect(kept).toHaveLength(1);
    expect(stats.dropped).toBe(1);
    // La citation réelle est conservée et sa page corrigée (page 3 réelle).
    expect(kept[0].location).toBe("Chapitre 3, page 3");
    expect(stats.relocated).toBe(1);
  });

  it("pour une source .docx (pagination approximative), affiche « page ≈ N (à confirmer) »", () => {
    const anomalies = [mk("elle referma la porte doucement", "Chapitre 3, p.99")];
    const { kept } = verifyAnomalies(anomalies, { fullText: FULL, pages: PAGES, pagesApprox: true });
    expect(kept[0].location).toBe("Chapitre 3, page \u2248 3 (\u00E0 confirmer)");
  });

  it("neutralise la page inventée quand AUCUNE pagination n'est disponible, mais garde la vraie anomalie", () => {
    const anomalies = [mk("près du marché central de la ville", "page 7")];
    const { kept } = verifyAnomalies(anomalies, { fullText: FULL, pages: null });
    expect(kept).toHaveLength(1);
    expect(kept[0].location).toBe("(page à confirmer)");
  });

  it("garde-fou de sécurité : si > 60 % des citations vérifiables seraient rejetées, on ne rejette RIEN (décalage d'extraction présumé)", () => {
    const anomalies = [
      mk("phrase totalement absente numéro un ici", "p.1"),
      mk("phrase totalement absente numéro deux ici", "p.2"),
      mk("phrase totalement absente numéro trois ici", "p.3"),
      mk("elle referma la porte doucement", "p.4"),
    ];
    const { kept, stats } = verifyAnomalies(anomalies, { fullText: FULL, pages: PAGES });
    expect(kept).toHaveLength(4); // rien n'est rejeté
    expect(stats.dropped).toBe(0);
  });

  it("ne touche à rien sans texte de référence (PDF image/scanné)", () => {
    const anomalies = [mk("peu importe", "page 4")];
    const { kept } = verifyAnomalies(anomalies, { fullText: "", pages: null });
    expect(kept).toHaveLength(1);
    expect(kept[0].location).toBe("page 4");
  });
});

describe("verifySweepReleve — relevé texte", () => {
  it("retire les lignes dont la citation est introuvable, corrige les pages, garde en-têtes et RAS", () => {
    const releve = [
      "----- SEGMENT 1/1 · Ouverture -----",
      "- [lieu · C1] « au commissariat du 10e arrondissement » → à vérifier | Localisation : Ch. 1, p.4",
      "- [accord · C2] « elle referma la porte doucement » → RAS | Localisation : Ch. 3, p.99",
      "Segment 1 : RAS",
    ].join("\n");
    const { releve: out, stats } = verifySweepReleve(releve, { fullText: FULL, pages: PAGES });
    expect(out).not.toContain("commissariat");
    expect(out).toContain("elle referma la porte doucement");
    expect(out).toContain("page 3"); // page réelle corrigée
    expect(out).toContain("----- SEGMENT 1/1");
    expect(out).toContain("Segment 1 : RAS");
    expect(stats.dropped).toBe(1);
    expect(stats.relocated).toBe(1);
  });
});

describe("extractDocxPageTexts", () => {
  it("renvoie null quand le document ne porte aucun repère de page rendu", () => {
    // Un buffer qui n'est pas un .docx valide → pas de XML → null (pas de devinette).
    expect(extractDocxPageTexts(Buffer.from("pas un docx"))).toBeNull();
  });
});
