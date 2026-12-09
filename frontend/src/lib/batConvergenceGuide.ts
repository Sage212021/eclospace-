// Convergence amont du BAT : chaque élément manquant pour OUVRIR le bon à tirer,
// traduit en consigne claire (quoi faire + où). Partagé entre l'encadré proactif
// (ManuscriptDetail) et le garde-fou du dépôt (BatSection) — D-111 / D-112.
export const BAT_CONVERGENCE_GUIDE: Record<string, string> = {
  isbn_metadonnees_incomplet:
    "ISBN, dépôt légal ou métadonnées incomplets — complétez la rubrique « ISBN, dépôt légal et métadonnées » (ISBN d'impression, dépôt légal, résumé + poids, et le Domaine/genre via « Modifier la fiche »).",
  fiche_technique_incomplete:
    "Fiche technique de fabrication incomplète — renseignez le format, les pages, le papier intérieur, le papier couverture et la reliure dans « Fiche technique de fabrication ».",
  dos_a_recalculer:
    "Le dos doit être recalculé — rouvrez la « Fiche technique de fabrication » et enregistrez-la (un changement de pages ou de papier impose ce recalcul).",
  couverture_non_conforme_ou_sans_droits:
    "1re de couverture non finalisée — déposez la couverture, marquez-la techniquement conforme et renseignez l'origine des droits (rubrique Infographie / couverture).",
  corrections_couverture_non_integrees:
    "Corrections de couverture pas encore « soldées » — ouvrez « Mes intégrations & corrections » (intégration de la couverture de cet ouvrage) et marquez CHAQUE correction retenue comme « intégrée » (ou « non applicable » avec motif), puis clôturez l'intégration. ⚠️ Déposer le fichier de couverture corrigée ne suffit pas : il faut cocher chaque correction comme faite.",
};
