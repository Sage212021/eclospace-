// ─────────────────────────────────────────────────────────────────────────
// GARDE-FOU ANTI-FABRICATION DE LA RELECTURE (demande opérateur 26/12/2026).
//
// Problème constaté par l'opérateur sur un rapport de correction : le relecteur
// signalait des fautes qui n'existaient PAS dans le manuscrit (« commissariat du
// 10e », espacements inventés…) et leur attribuait de FAUX numéros de page.
//
// Correctif déterministe (indépendant du modèle) : on ne garde une anomalie QUE
// si la phrase citée se retrouve RÉELLEMENT, mot pour mot, dans le manuscrit (à
// l'apostrophe, aux guillemets, à la casse et aux espaces près) ; sinon elle est
// REJETÉE. Et quand on dispose de la pagination réelle du document (pages
// reconstruites), la page affichée est la page OÙ la citation se trouve vraiment
// — plus jamais une page devinée. Sans pagination fiable, on NEUTRALISE le
// numéro de page inventé (« page à confirmer ») au lieu d'affirmer une page
// fausse : le relecteur cite la phrase entière, l'intégrateur la retrouve.
//
// Ce module ne contient QUE des fonctions pures (aucun appel réseau) : il est
// couvert par des tests et réutilisé à deux endroits de la chaîne — le relevé
// d'anomalies (avant rédaction du rapport) et les fiches d'anomalies
// structurées (avant enregistrement).
// ─────────────────────────────────────────────────────────────────────────

import type { ParsedAnomaly } from "./correctionAnomalies.js";

// Normalise un texte pour la COMPARAISON (jamais pour l'affichage) : apostrophes
// typographiques et accents graves → ' ; guillemets « » " " → espace ; œ → oe ;
// espaces spéciales (insécable, fine) → espace ; espaces compactés ; minuscules.
// Deux textes qui ne diffèrent que par ces détails sont alors jugés identiques —
// exactement le comportement attendu pour retrouver une citation dans le texte.
export function normalizeForMatch(s: string): string {
  return (s ?? "")
    .replace(/[\u2019\u2018\u02BC\u0060\u00B4]/g, "'")
    .replace(/[\u00AB\u00BB\u201C\u201D\u201E\u201F\u2033\u2036"]/g, " ")
    .replace(/\u0153/g, "oe")
    .replace(/\u0152/g, "oe")
    .replace(/[\u00A0\u202F\u2009\u200A\u2007\u2008]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

// Une page du manuscrit (numéro réel + texte). Reconstruite depuis le PDF
// (page par page) ou le .docx (sauts de page rendus).
export interface SourcePage {
  page: number;
  text: string;
}

export function buildPagesFromTexts(pageTexts: string[]): SourcePage[] {
  return pageTexts.map((t, i) => ({ page: i + 1, text: t ?? "" }));
}

// Pages normalisées une seule fois (évite de renormaliser à chaque citation).
interface NormPage {
  page: number;
  n: string;
}
function normPages(pages: SourcePage[] | null | undefined): NormPage[] | null {
  if (!pages || !pages.length) return null;
  return pages.map((p) => ({ page: p.page, n: normalizeForMatch(p.text) }));
}

// Première page qui CONTIENT la citation (comparaison normalisée). null si
// introuvable ou si la pagination n'est pas disponible.
export function locatePage(pages: SourcePage[] | null | undefined, needle: string): number | null {
  const np = normPages(pages);
  if (!np) return null;
  const n = normalizeForMatch(needle);
  if (!n) return null;
  for (const p of np) if (p.n.includes(n)) return p.page;
  return null;
}

// Une citation est-elle assez SPÉCIFIQUE pour être vérifiée de façon fiable ? Une
// citation trop courte (un seul mot, deux mots) se retrouve partout et un rejet
// serait hasardeux : on ne vérifie QUE les citations d'au moins ~3 mots / 15
// caractères (le relecteur est tenu de citer la PHRASE entière, donc les vraies
// anomalies passent ce seuil). En dessous, on garde l'anomalie sans la juger.
export function isVerifiableQuote(needle: string): boolean {
  const n = normalizeForMatch(needle);
  if (!n) return false;
  return n.length >= 15 && n.split(" ").length >= 3;
}

// Extrait la PHRASE CITÉE d'une ligne de relevé (« … » ou " … ") — c'est la
// citation à vérifier. null si la ligne ne contient pas de citation entre
// guillemets (ex. ligne « RAS », en-tête de segment).
export function extractQuotedSentence(line: string): string | null {
  const m = /[\u00AB"\u201C]\s*([^\u00BB"\u201D]{3,})\s*[\u00BB"\u201D]/.exec(line);
  return m ? m[1].trim() : null;
}

// Réécrit la LOCALISATION : remplace tout numéro de page présent par la vraie
// page (si connue) ou par « (page à confirmer) » (si la citation existe mais que
// la page n'a pas pu être établie), en conservant le reste (chapitre, etc.).
export function fixLocationPages(location: string | null, realPage: number | null, approx = false): string | null {
  const PAGE_TOKEN = /\b(?:pages?|p\.?)\s*\d+(?:\s*[-–]\s*\d+)?/gi;
  // Pagination d'un .docx reconstruite par les repères de Word (lastRenderedPageBreak) :
  // elle est APPROXIMATIVE (±1 page), on ne l'affiche donc jamais comme une page
  // exacte. La page d'un PDF, elle, est fiable (page = page).
  const replacement = realPage != null
    ? (approx ? `page \u2248 ${realPage} (\u00E0 confirmer)` : `page ${realPage}`)
    : "(page \u00E0 confirmer)";
  let loc = (location ?? "").trim();
  if (PAGE_TOKEN.test(loc)) {
    loc = loc.replace(PAGE_TOKEN, replacement);
    // Compacte les répétitions éventuelles du même remplacement.
    loc = loc.replace(new RegExp(`(?:${replacement.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})(?:\\s*[,;·/-]?\\s*(?:${replacement.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}))+`, "g"), replacement);
  } else if (realPage != null) {
    loc = loc ? `${loc} — ${replacement}` : replacement;
  } else if (!loc) {
    loc = "(page à confirmer)";
  }
  return loc.replace(/\s{2,}/g, " ").replace(/\s*([,;·])\s*/g, "$1 ").trim() || null;
}

export interface VerifyStats {
  kept: number;
  dropped: number;
  relocated: number;
  unverifiable: number;
}

// Seuil de sécurité : si la vérification REJETTE une part écrasante des
// anomalies vérifiables (> 60 %), c'est le signe d'un décalage d'extraction
// (le texte comparé n'est pas tout à fait celui qui a été lu), PAS d'une
// fabrication massive. Dans ce cas, on NE rejette rien (on garde tout) pour ne
// jamais vider à tort un rapport légitime ; la relocalisation de page, elle,
// reste appliquée (sans risque). Journalisé par l'appelant.
const MAX_DROP_RATIO = 0.6;

interface Verdict {
  action: "keep" | "drop";
  realPage: number | null;
  verifiable: boolean;
}
function judge(quote: string | null, fullNorm: string, pages: SourcePage[] | null | undefined): Verdict {
  if (!quote || !isVerifiableQuote(quote)) return { action: "keep", realPage: null, verifiable: false };
  const found = fullNorm.includes(normalizeForMatch(quote));
  if (!found) return { action: "drop", realPage: null, verifiable: true };
  return { action: "keep", realPage: locatePage(pages, quote), verifiable: true };
}

// Vérifie une liste de fiches d'anomalies structurées. Rejette celles dont la
// citation (`element`) est introuvable dans le manuscrit ; corrige la page des
// autres (vraie page, ou « à confirmer »).
export function verifyAnomalies(
  anomalies: ParsedAnomaly[],
  source: { fullText: string; pages?: SourcePage[] | null; pagesApprox?: boolean },
): { kept: ParsedAnomaly[]; stats: VerifyStats } {
  const fullNorm = normalizeForMatch(source.fullText || "");
  const stats: VerifyStats = { kept: 0, dropped: 0, relocated: 0, unverifiable: 0 };
  if (!fullNorm) {
    // Aucun texte de référence (PDF image/scanné) : on ne peut rien vérifier.
    return { kept: anomalies, stats: { kept: anomalies.length, dropped: 0, relocated: 0, unverifiable: anomalies.length } };
  }
  const verdicts = anomalies.map((a) => ({ a, v: judge(a.element, fullNorm, source.pages) }));
  const verifiable = verdicts.filter((x) => x.v.verifiable).length;
  const toDrop = verdicts.filter((x) => x.v.action === "drop").length;
  const revert = verifiable > 0 && toDrop / verifiable > MAX_DROP_RATIO;

  const kept: ParsedAnomaly[] = [];
  for (const { a, v } of verdicts) {
    if (!v.verifiable) stats.unverifiable++;
    if (v.action === "drop" && !revert) { stats.dropped++; continue; }
    // Correction de page uniquement pour les anomalies vérifiables (citation
    // trouvée) : une anomalie non vérifiable garde sa localisation telle quelle.
    if (v.verifiable) {
      const fixed = fixLocationPages(a.location, v.realPage, !!source.pagesApprox);
      if (fixed !== a.location) stats.relocated++;
      kept.push({ ...a, location: fixed });
    } else {
      kept.push(a);
    }
    stats.kept++;
  }
  return { kept, stats };
}

// Vérifie le RELEVÉ d'anomalies (texte, une anomalie par ligne « - [..] « … » »).
// Supprime les lignes dont la citation est introuvable ; corrige la page des
// autres. Les lignes qui ne sont pas des anomalies (en-têtes de segment, « RAS »,
// lignes vides) sont conservées telles quelles.
export function verifySweepReleve(
  releve: string,
  source: { fullText: string; pages?: SourcePage[] | null; pagesApprox?: boolean },
): { releve: string; stats: VerifyStats } {
  const fullNorm = normalizeForMatch(source.fullText || "");
  const stats: VerifyStats = { kept: 0, dropped: 0, relocated: 0, unverifiable: 0 };
  if (!fullNorm || !releve) return { releve, stats };

  const lines = releve.split("\n");
  // 1er passage : juger chaque ligne d'anomalie (pour calculer le ratio de rejet).
  const judged = lines.map((line) => {
    const isAnomaly = /^\s*[-*•]/.test(line) && extractQuotedSentence(line) !== null;
    if (!isAnomaly) return { line, anomaly: false as const, v: null };
    return { line, anomaly: true as const, v: judge(extractQuotedSentence(line), fullNorm, source.pages) };
  });
  const verifiable = judged.filter((j) => j.anomaly && j.v!.verifiable).length;
  const toDrop = judged.filter((j) => j.anomaly && j.v!.action === "drop").length;
  const revert = verifiable > 0 && toDrop / verifiable > MAX_DROP_RATIO;

  const out: string[] = [];
  for (const j of judged) {
    if (!j.anomaly) { out.push(j.line); continue; }
    const v = j.v!;
    if (!v.verifiable) { stats.unverifiable++; stats.kept++; out.push(j.line); continue; }
    if (v.action === "drop" && !revert) { stats.dropped++; continue; }
    // Corrige le numéro de page DANS la partie « Localisation » de la ligne (après
    // le dernier « | » si présent), pour ne pas toucher à la citation elle-même.
    const barIdx = j.line.lastIndexOf("|");
    if (barIdx >= 0) {
      const head = j.line.slice(0, barIdx + 1);
      const tail = j.line.slice(barIdx + 1);
      const fixedTail = fixLocationPages(tail, v.realPage, !!source.pagesApprox) ?? tail;
      const fixedLine = `${head} ${fixedTail.trim()}`;
      if (fixedLine !== j.line) stats.relocated++;
      out.push(fixedLine);
    } else {
      out.push(j.line);
    }
    stats.kept++;
  }
  return { releve: out.join("\n"), stats };
}
