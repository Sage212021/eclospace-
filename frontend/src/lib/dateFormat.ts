// Formatage de dates/heures en français — regroupé ici pour un rendu homogène
// partout (dépôts de fichiers, accusés, clôtures…). Les heures sont affichées
// en plus de la date sur les ÉVÉNEMENTS (dépôt, transmission) — demande
// opérateur 18/12/2026 : « il faut ajouter l'heure de dépôt aussi ».

// « 30/11/2026 » — date seule.
export function dateFr(value: string | Date | null | undefined): string {
  if (!value) return "";
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString("fr-FR");
}

// « 30/11/2026 à 14:32 » — date + heure (heure de l'appareil qui affiche).
export function dateHeureFr(value: string | Date | null | undefined): string {
  if (!value) return "";
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  return `${d.toLocaleDateString("fr-FR")} à ${d.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" })}`;
}
