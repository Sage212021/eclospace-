// Contrôle de cohérence des fichiers du bon à tirer (D-140, demande opérateur
// 20/12/2026). Cas réel : l'intérieur s'appelait « OUVRAGE COLLECTIF AUTHENTIQUE »
// et la couverture « RÉVISION CONSTITUTIONNELLE DU 14 AVRIL » — deux ouvrages
// différents, et rien ne le signalait à la Direction générale avant la
// contre-validation. On compare donc les MOTS SIGNIFICATIFS des noms de
// fichiers entre eux (et avec le titre de l'ouvrage) ; s'ils n'ont rien en
// commun, on alerte. C'est un indice, pas une preuve : l'alerte invite à
// vérifier, elle ne bloque pas.

// Mots qui ne disent rien de l'ouvrage (techniques ou très courants).
const NOISE = new Set([
  "bat", "final", "finale", "controle", "qualite", "book", "livre", "fichier", "fichiers",
  "version", "copie", "pdf", "interieur", "interior", "texte", "couverture", "cover", "couv",
  "maquette", "impression", "imprimeur", "definitif", "definitive", "corrige", "corrigee",
  "dans", "pour", "avec", "sans", "sous", "entre", "chez", "leur", "leurs", "cette", "elles",
]);

function normalize(s: string): string {
  return s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

// Nom utile d'un fichier déposé : on retire le préfixe d'étape ajouté par
// l'application (« BAT Final et contrôle qualité — ») et l'extension.
export function usefulFileName(title: string): string {
  const parts = title.split(" — ");
  const tail = parts.length > 1 ? parts.slice(1).join(" — ") : title;
  return tail.replace(/\.[a-z0-9]{2,5}$/i, "").trim();
}

export function significantWords(text: string): Set<string> {
  return new Set(
    normalize(text)
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 4 && !NOISE.has(w) && !/^\d+$/.test(w)),
  );
}

function shareAWord(a: Set<string>, b: Set<string>): boolean {
  for (const w of a) if (b.has(w)) return true;
  return false;
}

// Renvoie les alertes à afficher (phrases prêtes à lire), vide si tout concorde
// ou si l'on n'a pas assez d'éléments pour juger.
export function batFileCoherenceAlerts(input: { interior: string | null; cover: string | null; manuscriptTitle?: string | null }): string[] {
  const alerts: string[] = [];
  const interior = input.interior ? usefulFileName(input.interior) : null;
  const cover = input.cover ? usefulFileName(input.cover) : null;
  const wi = interior ? significantWords(interior) : new Set<string>();
  const wc = cover ? significantWords(cover) : new Set<string>();
  const wt = input.manuscriptTitle ? significantWords(input.manuscriptTitle) : new Set<string>();

  if (wi.size > 0 && wc.size > 0 && !shareAWord(wi, wc)) {
    alerts.push(`Les fichiers intérieur et couverture semblent porter sur deux ouvrages différents : « ${interior} » / « ${cover} ».`);
    return alerts;
  }
  // Fichiers cohérents entre eux, mais étrangers au titre de l'ouvrage ?
  if (wt.size > 0) {
    if (wi.size > 0 && !shareAWord(wi, wt)) alerts.push(`Le fichier intérieur « ${interior} » ne reprend aucun mot du titre de l'ouvrage.`);
    if (wc.size > 0 && !shareAWord(wc, wt)) alerts.push(`Le fichier de couverture « ${cover} » ne reprend aucun mot du titre de l'ouvrage.`);
  }
  return alerts;
}
