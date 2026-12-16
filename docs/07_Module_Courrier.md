# 07 — Module Courrier (Bureau d'ordre) — Spécification & plan d'implémentation

> **Référence fonctionnelle** : « Eclospace — Cahier des charges fonctionnel, Module Courrier, Version 2.0 » (validé par la DG, 15/12/2026).
> Ce document **traduit** la V2 en **plan d'implémentation Eclospace** : réutilisation de l'existant, nouvelles tables, routes, écrans, tests de recette et découpage en lots. Il ne remplace pas la V2 (qui fait foi côté métier), il la rend **constructible**.
> **Statut : plan à exécuter après feu vert de l'opérateur. Aucune ligne de code tant que ce plan n'est pas validé (consigne V2 §21).**

Nom au menu : **« Courrier »**. Pôle propriétaire : **Secrétariat éditorial** (bureau d'ordre).

---

## 0. Verdict de faisabilité

**Faisable sans refonte.** ~75 % des besoins reposent sur des briques déjà en place dans Eclospace. Les 25 % restants sont de nouvelles tables cadrées, calquées sur des patrons éprouvés. Pas de modification des autres pôles sans nécessité démontrée (V2 §21).

## 1. Réutilisation de l'existant (cartographie)

| Besoin V2 | Brique Eclospace réutilisée | Statut |
|---|---|---|
| Répertoire des correspondants | Table **Partenaires** (`PartnerCategory` : institution, imprimeur, librairie, distributeur, plateforme, particulier, auteur) | Réutilisé (+ sous-type « ministère/administration ») |
| Numérotation séquentielle, immuable, anti-doublon simultané | Patron **compteur atomique par année** (`*_number_counters` + `INSERT … ON CONFLICT … last_value+1`), comme factures/contrats/bons de commande | Réutilisé (nouveaux compteurs ARR/DEP/INT/DOS) |
| Journal d'audit append-only, horodaté | `writeAuditLog` + table `AuditLog` | Réutilisé |
| Pièces jointes versionnées | `Document` + `DocumentVersion` (entityType `courrier`) | Réutilisé |
| Statuts = transitions explicites et contrôlées | Patron `WorkflowStatus` / étapes / `StepTransition` | Patron réutilisé |
| Notifications + relances + escalades (push/e-mail) | `notify` + moteur de **relances automatiques** (`editorialRelances`) | Réutilisé / étendu |
| Permissions contrôlées **serveur** | `requirePermission(module, action)` + rôles | Réutilisé (nouveau module `courrier`) |
| En-têtes/pieds charte, génération de lettres | Patron documents (`documentEmail`, `print.ts`, lettres de décision éditoriale) | Patron réutilisé |
| Horodatage date **+ heure** | `DateTime` natif (à la minute) | Natif |
| Paramètres (délais, seuils, circuits) | Table `Setting` (comme TVA, agenda) | Réutilisé |
| Confidentialité Normal/Confidentiel/**Secret** | Enum `Confidentiality` + patron « données confidentielles » | Étendu |
| Dossiers, Affectation, Mouvement/Remise, Preuve, Validation | — | **Nouvelles tables** |

## 2. Modèle de données (nouvelles tables)

Conventions Eclospace : UUID, `@map` snake_case, champs d'audit systématiques (`createdAt/updatedAt/createdBy/updatedBy/deletedAt/deletedBy`), **suppression logique** uniquement.

### 2.1 Enums
- `CourrierSens` : `arrivee` · `depart` · `interne`.
- `CourrierConfidentialite` : `normal` · `confidentiel` · `secret`.
- `CourrierPriorite` : `normale` · `haute` · `urgente`.
- `CourrierStatut` : `recu` · `enregistre` · `affecte` · `en_traitement` · `en_attente_contribution` · `reponse_a_preparer` · `traite` · `brouillon` · `soumis` · `a_corriger` · `en_validation` · `a_signer` · `pret_a_expedier` · `expedie` · `decharge` · `clos` · `suspendu` · `annule` *(valeurs admises contrôlées selon le sens).*
- `AffectationRole` : `principal` · `consulte` · `informe`.
- `MouvementType` : `reception` · `depot` · `envoi` · `embranchement` · `decharge_remise` · `transfert_interne`.
- `PreuveType` : `accuse_arrivee` · `decharge_depart` · `recepisse` · `suivi_transporteur` · `confirmation_documentee` · `transfert_interne`.
- `ContributionStatut` : `en_attente` · `fournie` · `sans_objet`.

### 2.2 `Courrier` (le courrier)
- `id` ; `numero` (officiel `ARR/DEP/INT-AAAA-XXXX`, nullable tant que brouillon) ; `refProvisoire` (brouillon) ;
- `sens` ; `objet` ; `confidentialite` ; `priorite` ; `statut` ;
- `correspondantId` → Partenaire (expéditeur **ou** destinataire externe) ;
- `serviceEmetteurId` → Département (origine interne) ; `createdByUserId` (initiateur) ;
- `dossierId?` → Dossier de correspondance ;
- `canal` (porteur/poste/e-mail/huissier/transporteur) ;
- `recuLe?` / `deposeLe?` / `envoyeLe?` / `clotureLe?` (DateTime, date+heure) ;
- `resultatCloture?` / `motif?` (clôture, suspension, annulation) ;
- champs d'audit.

### 2.3 `CorrespondanceDossier` (affaire)
- `id` ; `numero` (`DOS-AAAA-XXXX`) ; `intitule` ; `affaire` ; `statutGlobal` ; `datesCles` (ouverture/clôture) ; `historique` (dérivé du journal) ; audit.
- Relation : un dossier regroupe plusieurs `Courrier` (réponses, accusés, transmissions d'une même affaire).

### 2.4 `CourrierAffectation` (embranchement / imputation)
- `id` ; `courrierId` ; `directionId?` (Département) **ou** `userId?` ; `role` (principal/consulté/informé) ; `consigne` (pour action/avis/information + texte) ; `echeance?` ; `contributionStatut` ; `affecteLe` ; `affectePar` ; audit.
- **Règle** : un seul `role = principal` par courrier (destinataire responsable).

### 2.5 `CourrierMouvement` (mouvement / remise)
- `id` ; `courrierId` ; `type` (`MouvementType`) ; `survenuLe` (DateTime, date+heure) ; `auteurUserId` (l'agent) ;
- `deposantNom` ; `deposantQualite` ; `deposantStructure?` ; `deposantContact?` (la personne qui remet/retire — intérieur ou extérieur) ;
- `destinataire?` ; `modeRemise?` ; `preuveId?` ; `reference?` ; audit.

### 2.6 `CourrierPreuve` (décharge / preuve de remise)
- `id` ; `courrierId` ; `type` (`PreuveType`) ; `documentId?` (scan versionné) ; `enregistreeSansScan` (bool) ; `recueLe?` ; `agentUserId` ; `deposantNom?` ; `reference?` (récépissé, n° de suivi transporteur) ; audit.

### 2.7 `CourrierValidation` (validation / signature)
- `id` ; `courrierId` ; `etape` ; `validateurUserId` ; `decision` (`approuve/retourne/refuse`) ; `commentaire?` ; `decideLe` ; `versionValideeId?` (DocumentVersion figée) ; `signataireUserId?` ; audit.
- **Règle** : toute modification du contenu **après** validation invalide la validation et relance le circuit.

### 2.8 `CourrierDelegation` (suppléance datée)
- `id` ; `titulaireUserId` ; `suppleantUserId` ; `perimetre` (catégorie/rôle) ; `debut` ; `fin` ; `motif?` ; audit.
- **Règle** : expire automatiquement à la date prévue ; historisée.

### 2.9 Compteurs de numérotation (patron existant)
- `CourrierNumberCounter(serie, annee, lastValue)` — `serie ∈ {ARR, DEP, INT, DOS}` ; attribution **atomique** (`ON CONFLICT … +1`) ; **jamais réattribué** ; nouvelle séquence par année.

### 2.10 Pièces jointes
Pas de nouvelle table : **réutilise** `Document`/`DocumentVersion` avec `entityType = "courrier"` (versionnées, intégrité, confidentialité héritée du courrier).

## 3. Permissions (nouveau module `courrier`)

Actions : `consultation` · `saisie` (initier/déposer) · `validation` (valider/signer/attribuer numéro officiel/affecter) · `administration`.

> **Mise à jour D-127 (16/12/2026)** : le **guichet unique** passe du Secrétariat éditorial à la **RH (`RESP_RH`)**. Le Secrétariat (et le Directeur éditorial) redeviennent des services ordinaires (consultation + saisie de leur propre courrier) ; la validation/administration leur est retirée (verrouillage). La DG conserve l'accès total.

| Rôle | consultation | saisie | validation | administration |
|---|:--:|:--:|:--:|:--:|
| **RH — Responsable RH (`RESP_RH`) = GUICHET UNIQUE** | ✅ (tout) | ✅ | ✅ (enregistre, numérote, affecte) | ✅ (registre) |
| Direction générale (`DIR_GENERAL`, `ADMIN_GENERAL`) | ✅ (tout, + Secret) | ✅ | ✅ | ✅ |
| Toutes directions, Secrétariat & Dir. éditorial | ✅ (leur périmètre) | ✅ | — | — |

**Confidentialité appliquée au serveur** sur chaque donnée/pièce/notification (jamais un simple masquage d'écran). Secret : visible aux seuls destinataires désignés + DG ; le bureau d'ordre enregistre des métadonnées minimales sans consulter le contenu, sauf habilitation.

## 4. Processus & statuts (transitions contrôlées)

### 4.1 Arrivée
`recu` → `enregistre` (n° ARR + **accusé/décharge remis au déposant**, scan ou enregistrement horodaté avec identité déposant+agent) → `affecte` (principal + consultés/informés + consigne + échéance) → `en_traitement` → (`en_attente_contribution` / `reponse_a_preparer`) → `traite` → `clos` (résultat **ou** motif). `suspendu`/`annule` exigent un motif.

### 4.2 Départ propre (toutes directions)
`brouillon` → `soumis` (au bureau d'ordre, réf. provisoire) → `a_corriger` ↺ → `en_validation` → `a_signer` → `pret_a_expedier` → (n° DEP attribué à l'autorisation) → `expedie` (mode + date/heure + destinataire + déposant/coursier) → `decharge` (preuve de remise) → `clos`.

### 4.3 Départ délégué (DG seul)
Demande DG → « Mes demandes DG » (secrétariat) → projet → validation/signature DG → n° DEP → expédition → preuve. La demande conserve son **propre statut** en parallèle.

### 4.4 Interne
`INT-AAAA-XXXX` ; diffusion à directions/personnes (action/avis/information) ; accusé de consultation/réception ; date d'effet ; date limite. La consultation **ne vaut ni approbation ni validation**.

## 5. Routes API (`/api/v1/courrier/…`)

- `POST /courrier` — créer un projet/brouillon (toutes directions).
- `POST /courrier/:id/enregistrer` — enregistrement officiel + attribution du numéro (bureau d'ordre).
- `POST /courrier/:id/affectation` — embrancher/affecter (principal/consultés/informés, consigne, échéance).
- `POST /courrier/:id/mouvement` — enregistrer un mouvement/remise (horodaté + déposant).
- `POST /courrier/:id/preuve` — accusé/décharge (scan ou enregistrement).
- `POST /courrier/:id/validation` — circuit validation/signature.
- `POST /courrier/:id/statut` — transitions contrôlées (traiter, clore avec résultat/motif, suspendre, annuler).
- `POST /courrier/demande` — demande de rédaction (DG) → secrétariat.
- `GET /courrier` — liste filtrée par rubrique + droits + confidentialité.
- `GET /courrier/registre` — registre chronologique (impression/export habilités).
- `GET /courrier/tableau-de-bord` — indicateurs.
- `POST/GET /courrier/dossiers` — dossiers de correspondance.
- `GET /courrier/correspondants` ; `POST /courrier/correspondants` — répertoire (réutilise Partenaires).

Toutes les écritures passent par des **transactions** (numéros + opérations multi-étapes), avec migrations **réversibles**.

## 6. Écrans / composants (rubriques V2 §13)

Module « Courrier » : **Tableau de bord** · **Arrivées à ventiler** · **Mes courriers reçus** · **Départs par service** · **Mes demandes DG** · **Courrier interne** · **Dossiers de correspondance** · **Suivi des décharges** · **Registre chronologique** · **Correspondants** · **Archives**.
Formulaires : enregistrer une arrivée · initier un départ · demande DG · affecter/embrancher · décharge/preuve · validation/signature. Charte or/noir ; chiffres à chasse fixe ; messages d'erreur explicites ; colonnes protégées masquées selon les droits.

## 7. Notifications, relances, escalades

Réutilise `notify` + le moteur de relances. Événements : nouvelle arrivée affectée ; consigne modifiée ; échéance proche / retard / escalade / prolongation ; contribution attendue ; demande DG reçue ou projet disponible ; **décharge attendue / en retard** (relances automatiques) ; nouvelle note interne. Une notification pointe vers le courrier **sans exposer** son contenu à un non-habilité.

## 8. Modèles de lettres, registres, indicateurs, audit

- **Modèles** : lettre administrative, transmission, rendez-vous, relance, invitation, réponse, note de service, circulaire — en-tête/pied charte, champs auto (date, références, destinataire, signataire). Signature électronique **non présumée** : préparation + validation + scan signé + traçabilité.
- **Registres** : chronologiques Arrivée/Départ/Interne, imprimables/exportables selon droits.
- **Indicateurs** (calculés à partir d'événements horodatés) : volumes par période/direction/correspondant/catégorie ; en cours/clos/suspendus/annulés/retard ; délais moyens ; taux de traitement dans les délais par direction ; décharges attendues/retards/relances ; courriers sans responsable/sans échéance/sans preuve. Exports **journalisés** et filtrés par droits.
- **Audit/archivage** : journal append-only ; suppression logique ; durées de conservation **paramétrables** par catégorie (ne pas inventer) ; suppléances/délégations datées et auditables.

## 9. Paramètres de gouvernance (table `Setting`) — à valider par la DG (V2 §22)

Clés de réglage (le code prépare, n'invente pas de valeur définitive) : signataires & délégations par catégorie ; délais standards & seuils d'alerte ; règles d'escalade ; personnes autorisées au Secret + procédure sécurisée ; durées de conservation/archivage par catégorie ; preuves de remise acceptées par canal ; format de la numérotation interne ; modèles de lettres & identité ; politique de suppléance.

## 10. Découpage en lots

- **Lot 1 — Socle opérationnel** : arrivées + embranchement (principal/consultés/informés) ; départs propres ; demandes DG ; bureau d'ordre + numérotation ; **dossiers** ; preuves de remise (arrivée + départ) ; registres ; recherche simple ; permissions + confidentialité ; audit de base ; séparation brouillon/numéro officiel ; échéances.
- **Lot 2 — Pilotage & validation** : priorités, alertes préventives, relances, escalades, prolongations ; circuits de validation/signature configurables ; tableau de bord DG ; statistiques & exports.
- **Lot 3 — Communication interne** : notes de service, circulaires, transmissions, accusés de consultation/réception, modèles institutionnels.
- **Lot 4 — GED avancée** : OCR, indexation plein texte, archivage avancé, intégrations complémentaires.

## 11. Critères de recette (tests automatisés) — les 15 de la V2 §20

1. Un utilisateur d'une direction soumet un courrier mais ne peut pas attribuer de numéro officiel.
2. Le Secrétariat enregistre une arrivée, remet l'accusé, obtient un numéro ARR unique.
3. Une arrivée affectée à plusieurs directions a **un seul** responsable principal ; les autres rôles sont explicites.
4. Un utilisateur non autorisé ne peut consulter ni le contenu ni les pièces d'un courrier Confidentiel/Secret (contrôle serveur).
5. Le Secrétariat ne peut ouvrir un courrier Secret sans habilitation ; la DG a la visibilité prévue.
6. Deux dépôts simultanés ne peuvent générer le même numéro DEP (concurrence).
7. Une modification après validation invalide la validation précédente.
8. Une prolongation d'échéance exige un motif et une approbation habilitée.
9. Une preuve d'expédition ne marque pas automatiquement le courrier comme reçu.
10. Une clôture sans résultat ni motif est bloquée.
11. Une annulation conserve le numéro et l'historique.
12. Les versions antérieures des pièces restent accessibles aux habilités.
13. Recherches/exports/notifications ne divulguent pas les métadonnées protégées.
14. Le registre est filtrable, imprimable et exportable par les autorisés.
15. Une délégation temporaire expire automatiquement à la date prévue et reste historisée.

## 12. Plan de fichiers (ce qu'on ajoute, Lot 1)

- **Backend** : migration Prisma (tables du §2 + enums + compteurs) ; `lib/courrierNumber.ts` ; `routes/courrier.ts` ; `lib/courrierAccess.ts` (confidentialité serveur) ; tests `tests/courrier-*.test.ts` (les 15 critères).
- **Frontend** : page `pages/CourrierPage.tsx` + composants des rubriques (`components/Courrier*`).
- **Seed** : module `courrier` + droits par rôle ; note « Nouveauté » ; départements/correspondants de démonstration.
- **Autres pôles** : aucune modification (sauf nécessité démontrée).

---

*Document de plan — Éditions Éclosion · Eclospace · établi le 15/12/2026. À valider avant construction du Lot 1.*
