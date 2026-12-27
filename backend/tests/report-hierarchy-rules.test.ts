import { describe, expect, it } from "vitest";
import { REPORT_HIERARCHY_RULES } from "../src/lib/aiRunner.js";

// Amélioration de la RÉDACTION du rapport automatique (D-148) sans toucher à
// l'exhaustivité : la prose hiérarchise (bloquants d'abord), mais le tableau
// d'annotations reste COMPLET. On vérifie que la consigne injectée au modèle
// porte bien ces deux garanties.

describe("Consigne de hiérarchie du rapport (D-148)", () => {
  it("demande de mettre les points bloquants en tête", () => {
    expect(REPORT_HIERARCHY_RULES.toLowerCase()).toContain("bloquant");
    expect(REPORT_HIERARCHY_RULES).toContain("À traiter en premier");
  });
  it("garantit explicitement que le tableau d'annotations reste COMPLET (exhaustivité préservée)", () => {
    expect(REPORT_HIERARCHY_RULES).toContain("EXHAUSTIVITÉ PRÉSERVÉE");
    expect(REPORT_HIERARCHY_RULES.toLowerCase()).toContain("tableau d'annotations reste complet");
    expect(REPORT_HIERARCHY_RULES.toLowerCase()).toContain("n'en retires aucune");
  });
  it("limite la hiérarchie à la prose, jamais au tableau", () => {
    expect(REPORT_HIERARCHY_RULES.toLowerCase()).toContain("jamais le tableau");
  });
});
