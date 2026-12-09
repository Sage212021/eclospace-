import { prisma } from "./prisma.js";
import { computeIsbnCompleteness } from "./isbnCompleteness.js";
import { checkMaquetteInfographieConvergence } from "./productionConvergence.js";

// Convergence AMONT du BAT Final (Ch. 14 §14.2) : éléments requis pour pouvoir
// OUVRIR le bon à tirer. Règle partagée (route BAT + état de l'étape dans le
// workflow), donc en couche lib/. Renvoie la liste des codes manquants (vide si
// tout est prêt).
export async function checkBatConvergence(manuscriptId: string): Promise<string[]> {
  const isbnCompleteness = await computeIsbnCompleteness(manuscriptId);
  const missing = await checkMaquetteInfographieConvergence(manuscriptId);
  if (!isbnCompleteness.complete) missing.unshift("isbn_metadonnees_incomplet");
  // VERROU couverture (Lot 3, branche couverture) : le BAT — épreuve finale
  // combinant intérieur et couverture — ne s'ouvre pas tant que des corrections
  // de COUVERTURE retenues (acceptées/modifiées) ne sont pas intégrées par
  // l'infographe (ou écartées « non applicable » avec motif).
  const coverPending = await prisma.correctionAnomaly.count({
    where: { manuscriptId, status: { in: ["acceptee", "modifiee"] }, integrationStatus: { in: ["a_integrer", "a_revoir"] }, job: { workType: "couverture" } },
  });
  if (coverPending > 0) missing.push("corrections_couverture_non_integrees");
  return missing;
}
