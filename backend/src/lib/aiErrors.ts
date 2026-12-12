// Messages d'erreur de l'IA, TRADUITS en phrases courtes et sobres (demande
// opérateur 12/12/2026). Avant : la réponse brute du fournisseur s'affichait en
// rouge, JSON compris (« 400 {"type":"error",…"Your credit balance is too low…"} »),
// et saturait l'historique. Désormais : une phrase claire, sans jargon technique,
// qui dit quoi faire. Utilisé à l'ENREGISTREMENT des erreurs ET à l'AFFICHAGE
// (pour nettoyer aussi les anciennes erreurs déjà stockées).

export type AiErrorKind = "credit" | "surcharge" | "limite" | "cle" | "trop_long" | "reseau" | "pdf" | "autre";

const RULES: { kind: AiErrorKind; test: RegExp; message: string }[] = [
  { kind: "credit", test: /credit balance|billing|purchase credits|insufficient.*(credit|fund|quota)|crédit.*insuffisant/i, message: "Crédit API insuffisant — renouvelez le crédit, puis relancez." },
  { kind: "cle", test: /invalid x-api-key|authentication_error|api key|\b401\b|clé api manquante|sans clé/i, message: "Clé API invalide ou absente — à vérifier dans les paramètres IA." },
  { kind: "surcharge", test: /overloaded|\b529\b|service unavailable|\b503\b/i, message: "Service momentanément surchargé — réessayez dans quelques minutes." },
  { kind: "limite", test: /rate[_ ]limit|too many requests|\b429\b/i, message: "Trop de demandes simultanées — réessayez dans une minute." },
  { kind: "pdf", test: /100 PDF pages/i, message: "PDF de plus de 100 pages — déposez le manuscrit au format Word (.docx) pour une analyse intégrale." },
  { kind: "trop_long", test: /prompt is too long|context(_| )length|too many tokens|maximum context/i, message: "Document trop long pour une seule analyse — déposez une version allégée ou découpée." },
  { kind: "reseau", test: /timeout|timed out|ECONN|ETIMEDOUT|fetch failed|socket hang up|network|connection error/i, message: "Connexion au service interrompue — réessayez." },
];

// Une erreur « technique » brute (JSON, code HTTP, identifiant de requête,
// anglais du fournisseur) ne doit jamais s'afficher telle quelle.
function looksTechnical(s: string): boolean {
  return /^\s*\d{3}\b|[{}]|request_id|req_[A-Za-z0-9]|invalid_request_error|"type"\s*:|Error:|at [\w.]+ \(/.test(s);
}

export function friendlyAiError(raw: unknown): { kind: AiErrorKind; message: string } {
  const text = raw instanceof Error ? raw.message : typeof raw === "string" ? raw : raw == null ? "" : String(raw);
  for (const r of RULES) if (r.test.test(text)) return { kind: r.kind, message: r.message };
  const clean = text.trim();
  if (!clean || looksTechnical(clean)) return { kind: "autre", message: "Le service n'a pas pu répondre — réessayez un peu plus tard." };
  return { kind: "autre", message: clean.length > 220 ? `${clean.slice(0, 217)}…` : clean };
}

// Raccourci pour l'affichage : null reste null.
export function friendlyAiErrorText(raw: string | null | undefined): string | null {
  return raw ? friendlyAiError(raw).message : null;
}
