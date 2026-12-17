// Contenu d'aide par rubrique (mode d'emploi affiché par le bouton « Aide »).
// Le texte est en français simple, en étapes numérotées, SANS jargon ni
// référence interne. On n'y décrit que des fonctions réellement présentes dans
// l'application. Pour ajouter l'aide à une autre rubrique : ajouter une entrée
// ici, puis poser <AideRubrique module="..." /> dans l'en-tête de l'écran.

export interface AideBloc {
  titre: string;
  etapes: string[];
}
export interface AideRubriqueContenu {
  titre: string;
  intro?: string;
  blocs: AideBloc[];
}

export const AIDE_RUBRIQUES: Record<string, AideRubriqueContenu> = {
  courrier: {
    titre: "Aide — Service de courrier",
    intro:
      "Le Service de courrier enregistre, oriente et suit tout le courrier de la maison. Voici comment faire les gestes les plus courants.",
    blocs: [
      {
        titre: "Enregistrer un courrier arrivé",
        etapes: [
          "Cliquez sur « + Nouveau courrier ».",
          "Choisissez le sens « Arrivée », écrivez l'objet et l'expéditeur, puis « Créer le brouillon ».",
          "Ouvrez le courrier, puis cliquez « Enregistrer » : il reçoit son numéro officiel (ARR-…).",
        ],
      },
      {
        titre: "Créer un courrier au départ",
        etapes: [
          "Cliquez sur « + Nouveau courrier », choisissez le sens « Départ ».",
          "Renseignez l'objet et le destinataire, puis « Créer le brouillon ».",
          "Faites avancer le courrier (Soumettre, puis valider) ; le numéro (DEP-…) est attribué au moment « Prêt à expédier ».",
        ],
      },
      {
        titre: "Diffuser une note interne",
        etapes: [
          "Ouvrez l'onglet « Courrier interne », puis « Diffuser une note ».",
          "Choisissez un modèle (note de service, circulaire…), écrivez le texte.",
          "Ajoutez les destinataires (direction ou personne) puis « Diffuser » : la note reçoit un numéro (INT-…).",
        ],
      },
      {
        titre: "Affecter / imputer un courrier",
        etapes: [
          "Ouvrez le courrier, cliquez « Affecter / embrancher ».",
          "Choisissez la direction ou la personne, et son rôle : responsable principal, consulté, ou informé.",
          "Ajoutez une consigne et, si besoin, une échéance. Un courrier n'a qu'un seul responsable principal.",
        ],
      },
      {
        titre: "Déposer un document scanné",
        etapes: [
          "Ouvrez le courrier et descendez à la section « Pièces jointes ».",
          "Choisissez le type de pièce : courrier arrivé, courrier au départ, décharge, ou note interne.",
          "Cliquez « Déposer un scan » et choisissez le fichier (PDF ou image).",
        ],
      },
      {
        titre: "Suivre l'état d'un courrier",
        etapes: [
          "Chaque courrier affiche un statut (reçu, enregistré, affecté, en traitement, traité, clos…), visible dans la liste et dans le détail.",
          "Les retards sont relancés automatiquement auprès du responsable ; un retard important remonte à la Direction.",
        ],
      },
      {
        titre: "Relancer, clôturer, archiver",
        etapes: [
          "La décharge d'un départ se note dans « Preuve / décharge » (ou en déposant la décharge scannée).",
          "Pour clôturer : bouton « Clôturer » — un résultat ou un motif est obligatoire.",
          "Une fois clos, un courrier peut être « Archivé » (réservé à l'administration du service).",
        ],
      },
      {
        titre: "Retrouver un courrier",
        etapes: [
          "Onglet « Recherche » : tapez un mot (objet, correspondant, ou même le texte d'une pièce scannée).",
          "Onglet « Registre » : filtrez par sens et par dates, et exportez la liste si besoin.",
          "Seuls les courriers que vous êtes autorisé à voir apparaissent.",
        ],
      },
    ],
  },
};
