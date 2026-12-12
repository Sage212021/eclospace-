// Version écran des messages d'erreur de l'IA (le serveur les traduit déjà ;
// ce filet couvre d'anciennes données). Jamais de JSON brut ni de rouge criard.
const RULES: [RegExp, string][] = [
  [/credit balance|billing|purchase credits|crédit api insuffisant/i, "Crédit API insuffisant — renouvelez le crédit, puis relancez."],
  [/invalid x-api-key|authentication_error|\b401\b/i, "Clé API invalide ou absente — à vérifier dans les paramètres IA."],
  [/overloaded|\b529\b|\b503\b/i, "Service momentanément surchargé — réessayez dans quelques minutes."],
  [/rate[_ ]limit|too many requests|\b429\b/i, "Trop de demandes simultanées — réessayez dans une minute."],
];

export function aiErrorText(raw: string | null | undefined, fallback = "Le service n'a pas pu répondre — réessayez un peu plus tard."): string {
  const s = (raw ?? "").trim();
  for (const [re, msg] of RULES) if (re.test(s)) return msg;
  if (!s || /[{}]|request_id|"type"\s*:|^\d{3}\b/.test(s)) return fallback;
  return s;
}

export function isCreditError(raw: string | null | undefined): boolean {
  return /crédit api insuffisant|credit balance|billing/i.test(raw ?? "");
}
