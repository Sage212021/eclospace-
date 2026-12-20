// Ebooks Amazon KDP (D-141) — règles de complétude d'une fiche ebook.
//
// Amazon n'offre aucune API de publication : Eclospace ne publie pas, il
// garantit que la fiche est complète et conforme AVANT le dépôt manuel sur
// kdp.amazon.com. Fonctions pures (testables sans base) + détection des droits
// numériques dans les contrats.

export const KDP_DESCRIPTION_MAX = 4000;
export const KDP_KEYWORDS_REQUIRED = 7;
export const KDP_CATEGORIES_MAX = 3;
// Fourchettes de prix KDP (en dollars US) selon l'option de redevance.
export const KDP_PRICE_RANGES = {
  r70: { min: 2.99, max: 9.99 },
  r35: { min: 0.99, max: 200 },
} as const;

export type KdpRoyalty = keyof typeof KDP_PRICE_RANGES;

export interface EbookCheckInput {
  digitalRights: boolean;
  description: string | null;
  keywords: string[];
  categories: string[];
  priceUsd: number | null;
  royaltyOption: KdpRoyalty;
  hasEpub: boolean;
  hasCover: boolean;
}

export interface EbookCheck {
  key: string;
  label: string;
  ok: boolean;
  // Message explicite quand le contrôle échoue (jamais « une erreur est survenue »).
  message: string | null;
}

const fmtUsd = (n: number) => `${n.toFixed(2).replace(".", ",")} $`;

export function cleanList(values: string[]): string[] {
  return values.map((v) => v.trim()).filter(Boolean);
}

export function computeEbookChecks(i: EbookCheckInput): EbookCheck[] {
  const checks: EbookCheck[] = [];
  const add = (key: string, label: string, ok: boolean, message: string) =>
    checks.push({ key, label, ok, message: ok ? null : message });

  add(
    "droits_numeriques",
    "Contrat : droits numériques",
    i.digitalRights,
    "Aucun contrat d'édition actif n'autorise le format numérique pour cet ouvrage : ajoutez « numérique » aux formats du contrat (avenant).",
  );

  const desc = (i.description ?? "").trim();
  add(
    "resume",
    "Résumé de vente",
    desc.length > 0 && desc.length <= KDP_DESCRIPTION_MAX,
    desc.length === 0
      ? "Résumé de vente vide."
      : `Résumé trop long : ${desc.length} caractères pour un maximum de ${KDP_DESCRIPTION_MAX}.`,
  );

  const kw = cleanList(i.keywords);
  add(
    "mots_cles",
    `${KDP_KEYWORDS_REQUIRED} mots-clés`,
    kw.length === KDP_KEYWORDS_REQUIRED,
    `${kw.length} mot(s)-clé(s) sur ${KDP_KEYWORDS_REQUIRED} attendus.`,
  );

  const cats = cleanList(i.categories);
  add(
    "categories",
    "Catégories (1 à 3)",
    cats.length >= 1 && cats.length <= KDP_CATEGORIES_MAX,
    cats.length === 0 ? "Aucune catégorie choisie." : `${cats.length} catégories pour un maximum de ${KDP_CATEGORIES_MAX}.`,
  );

  const range = KDP_PRICE_RANGES[i.royaltyOption];
  const rate = i.royaltyOption === "r70" ? "70 %" : "35 %";
  add(
    "prix",
    "Prix dans la fourchette KDP",
    i.priceUsd != null && i.priceUsd >= range.min && i.priceUsd <= range.max,
    i.priceUsd == null
      ? "Prix en dollars non renseigné."
      : `Prix de ${fmtUsd(i.priceUsd)} hors fourchette pour le taux de ${rate} : entre ${fmtUsd(range.min)} et ${fmtUsd(range.max)}.`,
  );

  add("epub", "Fichier EPUB déposé", i.hasEpub, "Fichier EPUB manquant.");
  add("couverture", "Couverture déposée (1600 × 2560 px)", i.hasCover, "Couverture manquante.");
  return checks;
}

export function blockingFailures(checks: EbookCheck[]): EbookCheck[] {
  return checks.filter((c) => !c.ok);
}

// Un ASIN Amazon : 10 caractères, lettres majuscules et chiffres (ex. B0CXYZ1234).
export function isValidAsin(asin: string): boolean {
  return /^[A-Z0-9]{10}$/.test(asin);
}

// Un format de contrat désigne-t-il le numérique ? Les contrats saisis portent
// des libellés libres (« numérique », « ebook », « EPUB »…).
const DIGITAL_FORMAT = /num[ée]rique|e-?book|epub|digital|[ée]lectronique/i;

// Droits numériques : un contrat d'édition (ou coédition) ACTIF dont les
// formats incluent le numérique — ou sans restriction de format (formats: []
// couvre tout, même convention que le moteur de droits d'auteur).
export function contractCoversDigital(c: { type: string; status: string; formats: string[] }): boolean {
  if (c.status !== "active") return false;
  if (c.type !== "edition" && c.type !== "coedition") return false;
  return c.formats.length === 0 || c.formats.some((f) => DIGITAL_FORMAT.test(f));
}
