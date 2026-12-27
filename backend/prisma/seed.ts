// Données de référence du Lot 0 : les 17 départements (Ch. 3 §3.2, décision D-002),
// les rôles identifiés au Ch. 2 §2.2 et Ch. 3 §3.3, et un compte administrateur
// initial. Rejouable sans effet de bord (upsert par code).
import argon2 from "argon2";
import { PrismaClient, PermissionAction, CustomerCategory } from "@prisma/client";
import { FORMULA_DEFS } from "../src/lib/payrollFormula.js";
import { DEFAULT_ABSENCE_REASONS } from "../src/lib/absenceReasons.js";
import { DEFAULT_SALARY_ELEMENTS } from "../src/lib/salaryElements.js";
import { randomUUID } from "node:crypto";
import { dispatchReleaseNotes, SYSTEM_SENDER_USERNAME, EDITORIAL_SENDER_USERNAME } from "../src/lib/releaseNotes.js";
import { applyCatalogueLegends } from "./catalogueLegends.js";
import { BRANDING_KEY, BRANDING_DEFAULTS } from "../src/lib/branding.js";
import { DEFAULT_BOOK_TYPES, DEFAULT_PROFILES } from "../src/lib/correctionProfile.js";
import { AI_CONFIG_KEY } from "../src/lib/aiConfig.js";
import { readFileSync } from "node:fs";

const prisma = new PrismaClient();

const departments = [
  { code: "DG", name: "Direction générale" },
  { code: "SECR", name: "Secrétariat éditorial" },
  { code: "COMLEC", name: "Comité de lecture" },
  { code: "DIRED", name: "Direction éditoriale" },
  { code: "JURID", name: "Service juridique" },
  { code: "CORR", name: "Correction éditoriale" },
  { code: "EXPERT", name: "Expertise scientifique" },
  { code: "MAQ", name: "Maquette et mise en page" },
  { code: "INFOG", name: "Infographie et design" },
  { code: "CQ", name: "Contrôle qualité" },
  { code: "IMPR", name: "Impression" },
  { code: "STOCK", name: "Gestion des stocks" },
  { code: "COM", name: "Service commercial" },
  { code: "MKT", name: "Marketing et communication" },
  { code: "FIN", name: "Administration et finances" },
  { code: "RH", name: "Ressources humaines" },
  { code: "ARCH", name: "Archivage" },
];

// Rattachement nul = rôle transverse (Ch. 2 : Administrateur général, Directeur général).
const roles: { code: string; label: string; departmentCode: string | null }[] = [
  { code: "ADMIN_GENERAL", label: "Administrateur général", departmentCode: null },
  { code: "DIR_GENERAL", label: "Directeur général", departmentCode: "DG" },
  { code: "DIR_EDITORIAL", label: "Directeur éditorial", departmentCode: "DIRED" },
  { code: "RESP_FINANCE", label: "Responsable administratif et financier", departmentCode: "FIN" },
  { code: "COMPTABLE", label: "Comptable", departmentCode: "FIN" },
  { code: "RESP_COMMERCIAL", label: "Responsable commercial", departmentCode: "COM" },
  { code: "COMMERCIAL", label: "Commercial", departmentCode: "COM" },
  { code: "RESP_INFOGRAPHIE", label: "Responsable infographie", departmentCode: "INFOG" },
  { code: "CORRECTEUR", label: "Correcteur", departmentCode: "CORR" },
  { code: "MAQUETTISTE", label: "Maquettiste", departmentCode: "MAQ" },
  { code: "MAGASINIER", label: "Magasinier", departmentCode: "STOCK" },
  { code: "ASSISTANT_EDITORIAL", label: "Assistant éditorial", departmentCode: "SECR" },
  { code: "MEMBRE_COMITE_LECTURE", label: "Membre du comité de lecture", departmentCode: "COMLEC" },
  { code: "RESP_JURIDIQUE", label: "Responsable juridique", departmentCode: "JURID" },
  { code: "RESP_QUALITE", label: "Responsable contrôle qualité", departmentCode: "CQ" },
  { code: "RESP_IMPRESSION", label: "Responsable production/impression", departmentCode: "IMPR" },
  { code: "CHARGE_COMMUNICATION", label: "Chargé de communication", departmentCode: "MKT" },
  { code: "RESP_RH", label: "Responsable RH", departmentCode: "RH" },
  // Rôle transverse « marqueur » (décision opérateur du 10/07/2026) : désigne le
  // responsable d'un département. Assigné en plus du rôle métier de la personne ;
  // son périmètre (le département) vient de la fiche employé, pas du rôle — d'où
  // departmentCode null. Sert notamment à révéler, dans le Hall, les noms des
  // personnes présentes de son seul département.
  { code: "CHEF_DEPARTEMENT", label: "Chef de département", departmentCode: null },
];

// Modules exposés par l'API (Ch. 2 §2.3 : 4 niveaux d'action), ajoutés lot par lot.
const lot0Modules = ["documents", "notifications", "users", "settings"];
const lot1Modules = ["manuscripts", "comite_lecture", "decision_editoriale"];
const lot2Modules = ["contracts", "tasks"];
const lot3Modules = ["production", "isbn", "bat", "printing"];
const lot4Modules = ["stock", "commercial"];
const lot5Modules = ["finance", "royalties"];
const lot6Modules = ["rh", "rh_confidentiel", "direction", "pilotage", "rapports"];
// Évolution : modules « Présences & Temps de travail » et « Paie » (D-007),
// indépendants et désactivables.
const evolutionModules = ["presences", "paie", "communication", "service_auteurs", "marketing", "paiements_auteurs", "abonnements", "courrier"];
const modules = [...lot0Modules, ...lot1Modules, ...lot2Modules, ...lot3Modules, ...lot4Modules, ...lot5Modules, ...lot6Modules, ...evolutionModules];
const actions = Object.values(PermissionAction);

// Référentiel des ~20 étapes du workflow (Ch. 4 §4.3). Toutes sont créées dès
// le Lot 1 ; seules les étapes 1 à 4 sont pilotées par l'application à ce
// stade — les suivantes attendent les modules des lots 2 à 5.
const workflowStatuses: {
  code: string;
  label: string;
  stepOrder: number;
  departmentCode: string;
  isConditional?: boolean;
}[] = [
  { code: "RECEPTION", label: "Réception du manuscrit", stepOrder: 1, departmentCode: "SECR" },
  { code: "VERIF_ADMIN", label: "Vérification administrative", stepOrder: 2, departmentCode: "SECR" },
  { code: "COMITE_LECTURE", label: "Comité de lecture", stepOrder: 3, departmentCode: "COMLEC" },
  { code: "DECISION_EDITORIALE", label: "Décision éditoriale", stepOrder: 4, departmentCode: "DIRED" },
  // Décision opérateur (18/08/2026, D-010) : la CONTRACTUALISATION est déplacée
  // juste APRÈS la « Validation du BAT » (elle était à l'étape 5). L'auteur
  // valide d'abord le bon à tirer, puis le contrat est signé — enchaînement
  // « Validation BAT → Contractualisation → Impression ». Dérogation assumée au
  // Ch. 9 §9.12 (qui plaçait le contrat avant la production) : cf. registre des
  // décisions et docs/JOURNAL_TECHNIQUE.md.
  { code: "PLANIFICATION", label: "Planification du projet", stepOrder: 5, departmentCode: "DIRED" },
  // Décision opérateur (22/08/2026, D-014) : l'EXPERTISE scientifique et la
  // RÉÉCRITURE éditoriale passent AVANT la Correction éditoriale — on valide le
  // fond puis on réécrit la substance AVANT le polissage fin de la langue
  // (corriger avant de réécrire = corriger deux fois). Enchaînement :
  // Planification → Expertise → Réécriture → Correction → Mise en page.
  { code: "EXPERTISE", label: "Expertise scientifique", stepOrder: 6, departmentCode: "EXPERT", isConditional: true },
  { code: "REECRITURE", label: "Réécriture éditoriale", stepOrder: 7, departmentCode: "CORR", isConditional: true },
  { code: "CORRECTION", label: "Correction éditoriale", stepOrder: 8, departmentCode: "CORR" },
  { code: "MISE_EN_PAGE", label: "Mise en page", stepOrder: 9, departmentCode: "MAQ" },
  // Ordre (D-055, 13/11/2026) : l'« Attribution des références » (ISBN) est
  // remontée JUSTE APRÈS la mise en page, AVANT l'infographie — pour que l'ISBN
  // (et donc le code-barres EAN-13, généré dès qu'un ISBN existe) soit
  // disponible quand l'infographe conçoit la couverture (4e de couverture).
  // La contrainte du Lot 3 reste respectée : la complétude ISBN/dépôt légal/
  // métadonnées (Ch. 13 §13.9 / Ch. 14 §14.2) est toujours vérifiée AVANT le BAT.
  { code: "ATTRIBUTION_REFERENCES", label: "Attribution des références", stepOrder: 10, departmentCode: "SECR" },
  { code: "INFOGRAPHIE", label: "Infographie", stepOrder: 11, departmentCode: "INFOG" },
  { code: "VALIDATION_BAT", label: "Validation du BAT Final", stepOrder: 12, departmentCode: "CQ" },
  { code: "CONTRACTUALISATION", label: "Contractualisation", stepOrder: 13, departmentCode: "JURID" },
  { code: "IMPRESSION", label: "Impression", stepOrder: 14, departmentCode: "IMPR" },
  // D-078 : « CLÔTURE DE PRODUCTION » — fin de la FABRICATION. Une fois le livre
  // imprimé, on clôt et archive le dossier de production, puis le livre entre dans
  // sa vie commerciale (réception → stock → commercialisation → vente → suivi).
  // Placée JUSTE APRÈS l'Impression, conformément à l'architecture de référence
  // validée par l'opérateur (production → clôture de production → exploitation).
  { code: "CLOTURE_PRODUCTION", label: "Clôture de production", stepOrder: 15, departmentCode: "ARCH" },
  // D-056 : fin de production regroupée en UNE étape, pilotée par le pôle Stock.
  // L'étape garde son code (CONTROLE_QUALITE_IMPRESSION) pour préserver références
  // et historique, mais devient « Réception et mise en stock » (réception + contrôle
  // qualité + entrée en stock, comme sous-opérations internes).
  { code: "CONTROLE_QUALITE_IMPRESSION", label: "Réception et mise en stock", stepOrder: 16, departmentCode: "STOCK" },
  // Ancienne étape « Entrée en stock » RETIRÉE du circuit actif (absorbée ci-dessus) :
  // conditionnelle → sautée par la navigation. Ligne conservée pour l'historique.
  { code: "ENTREE_STOCK", label: "Entrée en stock", stepOrder: 17, departmentCode: "STOCK", isConditional: true },
  // Commercialisation → Vente → Suivi : CONDITIONNELLES depuis D-064 — SAUTÉES pour
  // un ouvrage à COMPTE D'AUTEUR (exemplaires remis à l'auteur, pas de vente par
  // l'éditeur). Le SUIVI POST-PUBLICATION reste la dernière phase VIVANTE du livre.
  { code: "COMMERCIALISATION", label: "Commercialisation", stepOrder: 18, departmentCode: "COM", isConditional: true },
  { code: "VENTE_LIVRAISON", label: "Vente et livraison", stepOrder: 19, departmentCode: "COM", isConditional: true },
  { code: "SUIVI_POST_PUBLICATION", label: "Suivi post-publication", stepOrder: 20, departmentCode: "COM", isConditional: true },
  // D-078 : état TERMINAL « Dossier clôturé » — fin de vie du titre (épuisé/retiré)
  // OU manuscrit refusé/abandonné. Le dossier y est figé et peut être scellé.
  // (Anciennement « Archivage » puis mal nommé « Clôture de production » en D-076 ;
  // le code ARCHIVAGE est conservé pour ne déplacer aucune donnée ni référence.)
  { code: "ARCHIVAGE", label: "Dossier clôturé", stepOrder: 21, departmentCode: "ARCH" },
];

// Domaines cités en exemple au Ch. 6 §6.2 — liste de départ, à compléter par
// le secrétariat éditorial selon le catalogue réel de la maison.
const genres = [
  { code: "ROMAN", label: "Roman" },
  { code: "ESSAI", label: "Essai" },
  { code: "POESIE", label: "Poésie" },
  { code: "MANUEL", label: "Manuel scolaire ou pratique" },
  { code: "JEUNESSE", label: "Jeunesse" },
  // Enrichissement du 30/08/2026 (D-024) : domaines réellement présents dans les
  // catalogues Éclosion (analyse des collections Source et Canari & les Héritiers).
  { code: "CONTE", label: "Conte & légende" },
  { code: "DOCUMENT", label: "Document & actualité" },
  { code: "TEMOIGNAGE", label: "Témoignage & biographie" },
  { code: "DEV_PERSO", label: "Développement personnel" },
  { code: "SCIENCES_HUMAINES", label: "Sciences humaines & économie" },
  { code: "THEATRE", label: "Théâtre" },
  // Ajout 19/11/2026 (légendes catalogue) : domaines réellement portés par des
  // ouvrages de la collection Canari (recueils de nouvelles, ouvrages engagés).
  { code: "NOUVELLE", label: "Nouvelle & récit" },
  { code: "SENSIBILISATION", label: "Ouvrage de sensibilisation sociale" },
];

// Domaines RETIRÉS de la ligne éditoriale (suppression logique). « Spiritualité »
// n'est pas un domaine publié en soi (décision 06/09/2026) : le religieux/spirituel
// reste toléré comme THÈME dans une œuvre, mais n'est plus un domaine du catalogue.
// (La règle « thème toléré / doctrine proscrite » est portée par le prompt IA.)
const retiredGenreCodes = ["SPIRITUALITE"];

// Référentiel officiel des collections de la maison (D-025, 05/09/2026 —
// remplace les 2 collections de D-024). Trois collections, chacune couvrant
// des domaines précis :
//   • Canarie  → Roman, Théâtre, Poésie
//   • Héritier → Littérature jeunesse
//   • Sources  → Essai, Économie/Sciences humaines, Développement personnel…
// L'ancienne « Canari & les Héritiers » est scindée en Canarie / Héritier.
const collections = [
  { code: "CANARIE", label: "Collection Canarie" },
  { code: "HERITIER", label: "Collection Héritier" },
  { code: "SOURCES", label: "Collection Sources" },
];

// Codes des collections désormais retirées (remplacées par les 3 ci-dessus).
const retiredCollectionCodes = ["SOURCE", "CANARI"];

// Rattachement domaine → collection (tableau officiel D-025). Un domaine absent
// de cette table reste sans collection dédiée (collection_id NULL). Ce
// rattachement est « côté domaine » et sert notamment à l'analyse IA
// « adéquation avec la ligne éditoriale d'Éclosion ».
const genreCollectionByCode: Record<string, string> = {
  // Canarie — création littéraire (adulte)
  ROMAN: "CANARIE",
  THEATRE: "CANARIE",
  POESIE: "CANARIE",
  // Héritier — jeunesse & patrimoine
  JEUNESSE: "HERITIER",
  CONTE: "HERITIER",
  // Sources — savoir, réflexion & pratique (non-fiction)
  ESSAI: "SOURCES",
  SCIENCES_HUMAINES: "SOURCES",
  DEV_PERSO: "SOURCES",
  DOCUMENT: "SOURCES",
  TEMOIGNAGE: "SOURCES",
  MANUEL: "SOURCES",
};

// Grille d'évaluation du comité de lecture (Ch. 7 §7.4). Coefficients : les
// trois exemples donnés par le cahier des charges (§7.5) sont appliqués tels
// quels ; les autres critères restent à confirmer avec la Direction
// éditoriale (configurables via l'administration, non inventés au hasard).
const evaluationCriteria: { label: string; coefficient: number }[] = [
  { label: "Originalité du sujet", coefficient: 2 },
  { label: "Qualité de l'écriture", coefficient: 1 },
  { label: "Structure du texte", coefficient: 1 },
  { label: "Cohérence du contenu", coefficient: 1 },
  { label: "Rigueur scientifique (si applicable)", coefficient: 1 },
  { label: "Qualité des références", coefficient: 1 },
  { label: "Intérêt pour le public cible", coefficient: 1 },
  { label: "Adéquation avec la ligne éditoriale d'Éclosion Édition", coefficient: 3 },
  { label: "Potentiel commercial", coefficient: 2 },
];

async function main() {
  const departmentByCode = new Map<string, string>();
  for (const department of departments) {
    const row = await prisma.department.upsert({
      where: { code: department.code },
      update: { name: department.name },
      create: department,
    });
    departmentByCode.set(department.code, row.id);
  }

  const roleByCode = new Map<string, string>();
  for (const role of roles) {
    const row = await prisma.role.upsert({
      where: { code: role.code },
      update: { label: role.label, departmentId: role.departmentCode ? departmentByCode.get(role.departmentCode) : null },
      create: {
        code: role.code,
        label: role.label,
        departmentId: role.departmentCode ? departmentByCode.get(role.departmentCode) : null,
      },
    });
    roleByCode.set(role.code, row.id);
  }

  const permissionIdByKey = new Map<string, string>();
  for (const module of modules) {
    for (const action of actions) {
      const row = await prisma.permission.upsert({
        where: { module_action: { module, action } },
        update: {},
        create: { module, action },
      });
      permissionIdByKey.set(`${module}:${action}`, row.id);
    }
  }

  // Administrateur général : accès complet (Ch. 2 §2.2 : « Total »).
  const adminRoleId = roleByCode.get("ADMIN_GENERAL")!;
  for (const permissionId of permissionIdByKey.values()) {
    await prisma.rolePermission.upsert({
      where: { roleId_permissionId: { roleId: adminRoleId, permissionId } },
      update: {},
      create: { roleId: adminRoleId, permissionId },
    });
  }

  // Base transverse minimale pour tous les autres rôles : consultation des
  // documents et notifications qui les concernent. Les permissions fines par
  // module métier seront affinées lot par lot, à mesure que ces modules existent.
  const baselinePermissions = ["documents:consultation", "notifications:consultation"];
  for (const [roleCode, roleId] of roleByCode) {
    if (roleCode === "ADMIN_GENERAL") continue;
    for (const key of baselinePermissions) {
      await prisma.rolePermission.upsert({
        where: { roleId_permissionId: { roleId, permissionId: permissionIdByKey.get(key)! } },
        update: {},
        create: { roleId, permissionId: permissionIdByKey.get(key)! },
      });
    }
  }

  // Permissions métier du Lot 1, par rôle (Ch. 2 §2.2-2.3, Ch. 6-8).
  async function grant(roleCode: string, keys: string[]) {
    const roleId = roleByCode.get(roleCode);
    if (!roleId) return;
    for (const key of keys) {
      const permissionId = permissionIdByKey.get(key);
      if (!permissionId) continue;
      await prisma.rolePermission.upsert({
        where: { roleId_permissionId: { roleId, permissionId } },
        update: {},
        create: { roleId, permissionId },
      });
    }
  }

  // Retrait explicite d'une permission à un rôle : nécessaire pour corriger, sur
  // une base existante, un droit accordé par erreur (grant est idempotent mais
  // ne retire jamais). Rejouer le seed applique donc aussi les retraits décidés.
  async function revoke(roleCode: string, keys: string[]) {
    const roleId = roleByCode.get(roleCode);
    if (!roleId) return;
    for (const key of keys) {
      const permissionId = permissionIdByKey.get(key);
      if (!permissionId) continue;
      await prisma.rolePermission.deleteMany({ where: { roleId, permissionId } });
    }
  }

  await grant("ASSISTANT_EDITORIAL", [
    "manuscripts:consultation",
    "manuscripts:saisie",
    "comite_lecture:consultation",
    "comite_lecture:saisie",
    "users:consultation",
    // Dépôt de pièces jointes de l'ouvrage, y compris CNI / NIU de l'auteur
    // (demande opérateur 01/10/2026). La consultation est déjà dans la base
    // transverse ; on ajoute le dépôt.
    "documents:saisie",
  ]);
  await grant("MEMBRE_COMITE_LECTURE", ["comite_lecture:consultation", "comite_lecture:saisie"]);
  await grant("DIR_EDITORIAL", [
    "manuscripts:consultation",
    // Le Directeur éditorial peut aussi DÉPOSER un manuscrit (demande opérateur
    // 09/09/2026) : « + Nouveau manuscrit » lui est désormais accessible, en plus
    // du dépôt par le Secrétariat éditorial.
    "manuscripts:saisie",
    "manuscripts:validation",
    "comite_lecture:consultation",
    "decision_editoriale:validation",
    "users:consultation",
    "contracts:consultation",
    "tasks:consultation",
    "tasks:saisie",
    "tasks:validation",
    // Dépôt de pièces jointes de l'ouvrage, y compris CNI / NIU de l'auteur
    // (demande opérateur 01/10/2026).
    "documents:saisie",
  ]);

  // Juridique et contrats (Ch. 9 §9.11 : accès réservé aux profils listés).
  await grant("RESP_JURIDIQUE", [
    "contracts:consultation",
    "contracts:saisie",
    "contracts:validation",
    "manuscripts:consultation",
    "users:consultation",
  ]);
  // Le DG CONTRE-VALIDE le BAT Final et peut valider les étapes du circuit
  // (double validation du BAT — demande opérateur 03/10) : il lui faut
  // « manuscripts:validation » en plus de l'administration.
  await grant("DIR_GENERAL", ["contracts:consultation", "contracts:validation", "manuscripts:administration", "manuscripts:validation"]);
  await grant("RESP_FINANCE", ["contracts:consultation"]);
  // Le Directeur éditorial ÉTABLIT et GÈRE désormais les contrats de droit d'auteur
  // (demande opérateur 23/12/2026 : comptes « Yannick » / « Yannick 1 », qui tiennent
  // le rôle de directeur éditorial). On lui ouvre, dans l'espace juridique, DEUX
  // modules seulement — contrats et droits d'auteur (« uniquement à ça », cf. droits
  // d'auteur plus bas). Contrats : il avait déjà la consultation, on ajoute la saisie
  // et la validation (créer + gérer). Aucun autre module juridique accordé.
  await grant("DIR_EDITORIAL", ["contracts:saisie", "contracts:validation"]);

  // Correction éditoriale (Ch. 10) : le correcteur voit et exécute ses tâches.
  await grant("CORRECTEUR", ["tasks:consultation", "tasks:saisie"]);

  // Maquette (Ch. 11) et Infographie (Ch. 12). Les maquettistes reçoivent aussi
  // le droit ISBN : dans les faits ils prennent parfois en charge l'attribution
  // des références (demande opérateur 01/10/2026), et peuvent y être transmis.
  await grant("MAQUETTISTE", ["production:consultation", "production:saisie", "manuscripts:consultation", "isbn:consultation", "isbn:saisie"]);
  await grant("RESP_INFOGRAPHIE", [
    "production:consultation",
    "production:saisie",
    "production:administration",
    "manuscripts:consultation",
    // « Même agent sur toute la production » (demande opérateur 03/10) :
    // l'infographe de production exécute aussi l'attribution des références
    // (ISBN / dépôt légal) pour les ouvrages qui le suivent → droits ISBN.
    "isbn:consultation",
    "isbn:saisie",
    // BAT à DOUBLE validation (demande opérateur 03/10) : l'infographe de
    // production consulte le BAT Final et dépose la 1re signature
    // (pré-validation) ; la Direction générale contre-valide ensuite.
    "bat:consultation",
    "bat:saisie",
  ]);
  await grant("DIR_EDITORIAL", ["production:consultation"]);

  // ISBN, dépôt légal, métadonnées (Ch. 13) : secrétariat éditorial.
  await grant("ASSISTANT_EDITORIAL", ["isbn:consultation", "isbn:saisie", "isbn:administration"]);
  await grant("DIR_GENERAL", ["isbn:consultation", "isbn:administration"]);

  // BAT et contrôle qualité (Ch. 14).
  await grant("RESP_QUALITE", ["bat:consultation", "bat:saisie", "bat:validation", "manuscripts:consultation"]);
  await grant("DIR_EDITORIAL", ["bat:consultation", "bat:validation"]);
  // Le DG contre-valide à partir du BAT Final et la suite (demande opérateur
  // 03/10) : il reçoit l'autorité de validation du BAT (il a déjà celle de
  // l'impression plus bas).
  await grant("DIR_GENERAL", ["bat:consultation", "bat:validation"]);

  // Impression et fabrication (Ch. 15).
  await grant("RESP_IMPRESSION", [
    "printing:consultation",
    "printing:saisie",
    "printing:validation",
    "manuscripts:consultation",
  ]);
  await grant("DIR_GENERAL", ["printing:consultation", "printing:validation", "printing:administration"]);
  await grant("RESP_FINANCE", ["printing:consultation"]);

  // Supervision de toute la chaîne de production par la Direction : les modules
  // Production dépendent désormais des droits métier (production/isbn/bat/
  // printing) — et non plus du droit « manuscrits » générique, pour cloisonner
  // les rôles transverses (juridique, RH…). On garantit donc à la Direction
  // générale et éditoriale la visibilité complète de la Production.
  await grant("DIR_GENERAL", ["production:consultation", "isbn:consultation", "bat:consultation"]);
  // Le Directeur éditorial peut CORRIGER la fiche de renseignements des références
  // (ISBN, prix, poids, coût unitaire…) même après finalisation : droit `isbn:saisie`
  // ajouté (demande opérateur 10/10 — « si une erreur a été faite, permettre de
  // modifier »). Il imprime la fiche et doit pouvoir y corriger une erreur.
  await grant("DIR_EDITORIAL", ["production:consultation", "isbn:consultation", "isbn:saisie", "bat:consultation", "printing:consultation"]);

  // Stock et magasin (Ch. 16).
  await grant("MAGASINIER", [
    "stock:consultation",
    "stock:saisie",
    "stock:validation",
    "stock:administration",
    // D-058 : le Responsable Stock gère en priorité la fin de production
    // (Impression, Réception et mise en stock, Commercialisation). Il doit pouvoir
    // OUVRIR la fiche de l'ouvrage pour agir ; `manuscripts:consultation` (déjà
    // partagé avec production/qualité/juridique) lui donne cette lecture.
    "manuscripts:consultation",
  ]);
  await grant("RESP_COMMERCIAL", ["stock:consultation"]);
  await grant("DIR_GENERAL", ["stock:consultation", "stock:validation"]);

  // Zones de stockage réelles (rapport d'inventaire opérateur du 06/07/2026),
  // pré-créées pour permettre l'inventaire par zone dès la mise en service.
  // Idempotent : créées seulement si absentes (repérées par leur libellé).
  const stockZones: { label: string; type: "entrepot" | "depot" | "depot_vente" | "emplacement" }[] = [
    { label: "Magasin — cartons", type: "entrepot" },
    { label: "Étagères DAF", type: "emplacement" },
    { label: "Salon / exposition", type: "emplacement" },
    { label: "Bureau DAF", type: "emplacement" },
    { label: "Direction générale", type: "emplacement" },
    { label: "Stock commerciaux", type: "depot_vente" },
  ];
  for (const zone of stockZones) {
    const existing = await prisma.stockLocation.findFirst({ where: { label: zone.label } });
    if (!existing) await prisma.stockLocation.create({ data: { type: zone.type, label: zone.label } });
  }

  // Commercial, distribution et ventes (Ch. 17) — la validation d'une
  // remise hors grille ou du déblocage d'un encours dépassé reste réservée
  // à la Direction générale (commercial:administration), même schéma que
  // printing:administration (Ch. 15).
  await grant("RESP_COMMERCIAL", ["commercial:consultation", "commercial:saisie", "commercial:validation"]);
  // Commercial simple : enregistre ses ventes et consulte SES performances, mais
  // ne voit ni le chiffre d'affaires global de l'entreprise, ni la performance des
  // autres commerciaux (pas de commercial:validation).
  await grant("COMMERCIAL", ["commercial:consultation", "commercial:saisie"]);
  await grant("RESP_FINANCE", ["commercial:consultation", "commercial:validation"]);
  await grant("DIR_GENERAL", ["commercial:consultation", "commercial:validation", "commercial:administration"]);

  // Finance et comptabilité (Ch. 18) — séparation des tâches (§18.11) : le
  // comptable saisit/valide au quotidien, la clôture de période et les
  // dépenses hors seuils restent réservées à la Direction générale.
  await grant("COMPTABLE", ["finance:consultation", "finance:saisie", "finance:validation"]);
  await grant("RESP_FINANCE", ["finance:consultation", "finance:saisie", "finance:validation", "finance:administration"]);
  await grant("DIR_GENERAL", ["finance:consultation", "finance:validation", "finance:administration"]);

  // Paiements auteurs & Reçus (chantier 25/09/2026) — séparation des fonctions :
  // l'ÉDITORIAL enregistre/émet (saisie) ; la FINANCE consulte, contrôle et intègre
  // en comptabilité (validation) ; l'administration (annulation, paramétrage) reste
  // à l'encadrement finance / direction. Création → contrôle → intégration → annulation.
  await grant("ASSISTANT_EDITORIAL", ["paiements_auteurs:consultation", "paiements_auteurs:saisie"]);
  await grant("DIR_EDITORIAL", ["paiements_auteurs:consultation", "paiements_auteurs:saisie"]);
  await grant("COMPTABLE", ["paiements_auteurs:consultation", "paiements_auteurs:saisie", "paiements_auteurs:validation"]);
  await grant("RESP_FINANCE", ["paiements_auteurs:consultation", "paiements_auteurs:saisie", "paiements_auteurs:validation", "paiements_auteurs:administration"]);
  await grant("DIR_GENERAL", ["paiements_auteurs:consultation", "paiements_auteurs:validation", "paiements_auteurs:administration"]);

  // Droits d'auteur — exécution financière (Ch. 9 §9.5, Ch. 18 §18.7).
  await grant("RESP_FINANCE", ["royalties:consultation", "royalties:saisie", "royalties:validation"]);
  await grant("COMPTABLE", ["royalties:consultation", "royalties:saisie"]);
  await grant("DIR_GENERAL", ["royalties:consultation", "royalties:validation"]);
  await grant("RESP_JURIDIQUE", ["royalties:consultation"]);
  // Le Directeur éditorial traite désormais les droits d'auteur rattachés aux
  // contrats qu'il gère (demande opérateur 23/12/2026, cf. contrats plus haut) :
  // consultation + saisie (voir et établir/traiter les droits). La VALIDATION
  // financière (intégration comptable, royalties:validation) reste à la Finance
  // et à la Direction générale — non accordée au Directeur éditorial.
  await grant("DIR_EDITORIAL", ["royalties:consultation", "royalties:saisie"]);

  // ─────────────────────────────────────────────────────────────────────────
  // Module COURRIER (Bureau d'ordre / Service de courrier) — Lot 1, D-123.
  // Table des droits : docs/07_Module_Courrier.md §3.
  //   • Secrétariat (Assistant éditorial) = guichet unique : tout (y c. numéro
  //     officiel, affectation, registre).
  //   • Direction générale : tout, + visibilité des courriers « Secret ».
  //   • Directeur éditorial : consultation + saisie + validation (selon circuit).
  //   • Toutes les directions (responsables de pôle) : consultation (leur
  //     périmètre) + saisie (initier un départ, déposer une arrivée).
  // ADMIN_GENERAL reçoit déjà TOUTES les permissions (accès total) ci-dessus.
  // Nuance V2 §3 « admin technique = métadonnées seules » : reportée (le rôle
  // ADMIN_GENERAL de l'ERP est le super-administrateur) ; la visibilité « Secret »
  // de niveau DG couvre DIR_GENERAL + ADMIN_GENERAL (lib/courrierAccess).
  // GUICHET UNIQUE = RH (D-127, 16/12/2026) : la RH reçoit tout, enregistre
  // (numéro officiel), affecte/ventile et administre le registre. Le Secrétariat
  // éditorial, qui tenait ce rôle au départ, redevient un service ordinaire
  // (consultation + saisie de SON courrier) — on VERROUILLE en lui retirant la
  // validation et l'administration. La DG conserve l'accès total (+ Secret).
  await grant("RESP_RH", ["courrier:consultation", "courrier:saisie", "courrier:validation", "courrier:administration"]);
  await grant("DIR_GENERAL", ["courrier:consultation", "courrier:saisie", "courrier:validation", "courrier:administration"]);
  await grant("DIR_EDITORIAL", ["courrier:consultation", "courrier:saisie"]);
  // Retrait explicite des pouvoirs de guichet au Secrétariat éditorial et au
  // Directeur éditorial sur les bases déjà semées (grant est idempotent mais ne
  // retire jamais) — ils gardent consultation + saisie de leur propre courrier.
  await revoke("ASSISTANT_EDITORIAL", ["courrier:validation", "courrier:administration"]);
  await revoke("DIR_EDITORIAL", ["courrier:validation", "courrier:administration"]);
  for (const directionRole of [
    "ASSISTANT_EDITORIAL",
    "RESP_FINANCE",
    "COMPTABLE",
    "RESP_COMMERCIAL",
    "RESP_INFOGRAPHIE",
    "RESP_IMPRESSION",
    "RESP_QUALITE",
    "RESP_JURIDIQUE",
    "CHARGE_COMMUNICATION",
    "CHEF_DEPARTEMENT",
  ]) {
    await grant(directionRole, ["courrier:consultation", "courrier:saisie"]);
  }

  // Décision opérateur (16/09/2026) : TOUTE dépense d'ouvrage est validée par
  // deux personnes (DAF puis Direction générale), quel que soit le montant. Le
  // seuil de délégation des dépenses n'a donc plus de raison d'être ; on nettoie
  // l'ancien réglage s'il subsiste dans une base existante.
  await prisma.setting.deleteMany({ where: { key: "expense_dg_validation_threshold" } });

  // Ressources humaines (Ch. 19) — le dossier RH est **réservé au responsable
  // RH et à la Direction générale** (§19.2, même exigence de confidentialité que
  // le juridique). Décision opérateur (19/07/2026) : on cloisonne — un
  // responsable de service (commercial, infographie, qualité, impression,
  // juridique) ne voit PAS le module RH. On revient donc sur l'élargissement
  // §19.4 précédemment appliqué (dérogation signalée, cf. JOURNAL_TECHNIQUE).
  const managementRoles = [
    "DIR_GENERAL",
    "DIR_EDITORIAL",
    "RESP_FINANCE",
    "RESP_COMMERCIAL",
    "RESP_INFOGRAPHIE",
    "RESP_JURIDIQUE",
    "RESP_QUALITE",
    "RESP_IMPRESSION",
    "RESP_RH",
  ];
  const hrConsultRoles = ["DIR_GENERAL", "RESP_RH"];
  for (const roleCode of managementRoles) {
    if (hrConsultRoles.includes(roleCode)) await grant(roleCode, ["rh:consultation"]);
    else await revoke(roleCode, ["rh:consultation"]); // corrige les bases déjà semées
  }
  await grant("RESP_RH", ["rh:saisie", "rh:validation", "rh:administration", "rh_confidentiel:consultation", "rh_confidentiel:saisie"]);
  await grant("DIR_GENERAL", ["rh:saisie", "rh:validation", "rh:administration", "rh_confidentiel:consultation", "rh_confidentiel:saisie"]);

  // Gestion des comptes et des rôles (Ch. 2 §2.4, Ch. 19 §19.3-19.4) — accès
  // « Utilisateurs & rôles ». Décision opérateur (30/07/2026) : cet accès n'est
  // PAS accordé d'office à la fonction RH ; il reste réservé à la Direction
  // générale (et à l'administrateur général, qui a tout), l'administrateur
  // pouvant l'attribuer explicitement à un autre profil via « Droits & pôles ».
  await revoke("RESP_RH", ["users:administration"]); // retire l'accès donné par erreur sur les bases existantes
  await grant("DIR_GENERAL", ["users:administration"]);

  // Direction générale et pilotage intelligent (Ch. 5) : tableau de bord
  // consolidé, recherche, alertes, recommandations — les indicateurs
  // financiers restent en outre soumis à finance:consultation (§5.2, §18).
  await grant("DIR_GENERAL", ["direction:consultation", "pilotage:consultation", "pilotage:saisie", "pilotage:administration"]);
  await grant("DIR_EDITORIAL", ["direction:consultation", "pilotage:consultation", "pilotage:saisie"]);
  await grant("RESP_FINANCE", ["direction:consultation", "pilotage:consultation", "pilotage:saisie"]);

  // Rapports, dictionnaire d'indicateurs, explorateur (Ch. 20) : outil de
  // pilotage réservé aux profils de direction / supervision. Décision opérateur
  // (19/07/2026) : les responsables opérationnels (commercial, infographie,
  // qualité, impression, juridique) n'y ont plus accès (cloisonnement).
  const reportRoles = ["DIR_GENERAL", "DIR_EDITORIAL", "RESP_FINANCE", "RESP_RH"];
  for (const roleCode of managementRoles) {
    if (reportRoles.includes(roleCode)) await grant(roleCode, ["rapports:consultation"]);
    else await revoke(roleCode, ["rapports:consultation"]); // corrige les bases déjà semées
  }
  await grant("DIR_GENERAL", ["rapports:saisie", "rapports:administration"]);
  await grant("RESP_RH", ["rapports:saisie"]);

  // Module « Présences & Temps de travail » (évolution). Chaque employé consulte
  // SES propres présences (consultation, périmètre borné à soi côté serveur) ;
  // le Responsable RH administre et valide ; la Direction générale supervise ;
  // les chefs de département valident les anomalies de leur pôle (incrément 4).
  for (const [roleCode] of roleByCode) {
    if (roleCode === "ADMIN_GENERAL") continue;
    await grant(roleCode, ["presences:consultation"]);
  }
  await grant("RESP_RH", ["presences:saisie", "presences:validation", "presences:administration"]);
  await grant("DIR_GENERAL", ["presences:validation", "presences:administration"]);
  await grant("CHEF_DEPARTEMENT", ["presences:validation"]);

  // Horaire officiel par défaut de la maison (§9 : 08:30-18:00, pause 12h-13h,
  // lundi→vendredi). Idempotent : créé seulement s'il n'existe aucun horaire
  // maison. Modifiable ensuite depuis RH → Paramètres → Horaires de travail.
  const existingCompanySchedule = await prisma.workSchedule.findFirst({ where: { scope: "company", deletedAt: null } });
  if (!existingCompanySchedule) {
    await prisma.workSchedule.create({
      data: {
        scope: "company",
        dayStartMin: 8 * 60 + 30,
        lunchStartMin: 12 * 60,
        lunchEndMin: 13 * 60,
        dayEndMin: 18 * 60,
        workingDays: "1,2,3,4,5",
        label: "Horaire officiel (défaut maison)",
      },
    });
  }

  // Règle de retenue par défaut (§21 : 500 FCFA / demi-heure, 1000 FCFA / heure ;
  // méthode « prorata exact » par défaut, la plus transparente — modifiable).
  // Idempotent : créée seulement si aucune règle n'existe.
  const existingDeductionRule = await prisma.deductionRule.findFirst();
  if (!existingDeductionRule) {
    await prisma.deductionRule.create({
      data: { perHalfHour: 500, perHour: 1000, method: "prorata", label: "Règle par défaut" },
    });
  }

  // Niveaux du circuit de validation des présences (§25-26). Défaut : chef de
  // service (grand pôle) et RH obligatoires, RAF facultatif, DG obligatoire.
  const validationLevels = [
    { code: "chef", label: "Chef de service", position: 1, mode: "obligatoire" as const },
    { code: "rh", label: "Responsable RH", position: 2, mode: "obligatoire" as const },
    { code: "raf", label: "Responsable administratif et financier", position: 3, mode: "facultatif" as const },
    { code: "dg", label: "Directeur général", position: 4, mode: "obligatoire" as const },
  ];
  for (const lvl of validationLevels) {
    await prisma.attendanceValidationLevel.upsert({ where: { code: lvl.code }, update: {}, create: lvl });
  }

  // Seuils de détection d'anomalies (§19), paramétrables.
  await prisma.setting.upsert({ where: { key: "presence_anomaly_late_minutes" }, update: {}, create: { key: "presence_anomaly_late_minutes", value: 15 } });
  await prisma.setting.upsert({ where: { key: "presence_anomaly_early_minutes" }, update: {}, create: { key: "presence_anomaly_early_minutes", value: 15 } });

  // Rubriques de paie prises en compte (§29), activables Oui/Non. Par défaut,
  // seules celles que le module calcule sont actives (heures travaillées,
  // absences, retenues, heures sup) ; les autres sont des repères que le
  // gestionnaire de paie active s'il les alimente lui-même.
  const payrollRubrics = [
    { code: "heures_travaillees", label: "Heures travaillées", enabled: true, sortOrder: 10 },
    { code: "retards", label: "Retards", enabled: true, sortOrder: 20 },
    { code: "departs_anticipes", label: "Départs anticipés", enabled: true, sortOrder: 30 },
    { code: "absences", label: "Absences", enabled: true, sortOrder: 40 },
    { code: "retenues", label: "Retenues", enabled: true, sortOrder: 50 },
    { code: "heures_supplementaires", label: "Heures supplémentaires", enabled: true, sortOrder: 60 },
    { code: "primes", label: "Primes", enabled: false, sortOrder: 70 },
    { code: "conges", label: "Congés", enabled: false, sortOrder: 80 },
    { code: "permissions", label: "Permissions", enabled: false, sortOrder: 90 },
    { code: "missions", label: "Missions", enabled: false, sortOrder: 100 },
    { code: "recuperations", label: "Récupérations", enabled: false, sortOrder: 110 },
    { code: "ajustements_manuels", label: "Ajustements manuels", enabled: false, sortOrder: 120 },
  ];
  for (const r of payrollRubrics) {
    await prisma.attendancePayrollRubric.upsert({ where: { code: r.code }, update: {}, create: r });
  }

  // Mode d'intégration à la paie (§28) : « manuel » par défaut (le gestionnaire
  // sélectionne les rubriques avant calcul), commutable en « auto ».
  await prisma.setting.upsert({ where: { key: "attendance_payroll_mode" }, update: {}, create: { key: "attendance_payroll_mode", value: "manuel" } });

  // Retenue des ABSENCES pleine journée sur la paie — DÉSACTIVÉE par défaut
  // (décision opérateur RH du 30/07/2026). La présence repose aujourd'hui sur la
  // connexion Eclospace, information trop peu fiable pour retenir sur le salaire :
  // la rubrique « Absences » sert au SUIVI, pas au calcul automatique. À réactiver
  // (valeur true) le jour où la maison dispose d'un vrai pointeur / registre de
  // présence. NB : les retards / départs anticipés / interruptions issus d'un
  // pointage réel restent, eux, retenables — ce réglage ne concerne que l'absence
  // pleine journée. `update: {}` : idempotent, ne réécrit jamais un choix opérateur.
  await prisma.setting.upsert({ where: { key: "presences.deduct_absences" }, update: {}, create: { key: "presences.deduct_absences", value: false } });

  // Module Paie natif (D-007) : permissions par rôle + interrupteur oui/non.
  await grant("RESP_FINANCE", ["paie:consultation", "paie:saisie", "paie:validation", "paie:administration"]);
  // Décision opérateur (31/07/2026) : le Responsable RH gère la paie de bout en
  // bout — consultation, saisie, validation ET administration.
  await grant("RESP_RH", ["paie:consultation", "paie:saisie", "paie:validation", "paie:administration"]);
  await grant("DIR_GENERAL", ["paie:consultation", "paie:validation", "paie:administration"]);

  // Internalisation de la paie DÉSACTIVÉE par défaut (D-007) : tant qu'elle est
  // « non », l'export externe (D-003) reste le mode par défaut.
  await prisma.setting.upsert({ where: { key: "payroll_internal_enabled" }, update: {}, create: { key: "payroll_internal_enabled", value: "false" } });
  // Adresse web publique de l'ERP (liens envoyés aux auteurs : confirmation de
  // réception d'une lettre, signature de devis…). Vide par défaut → repli sur
  // APP_BASE_URL puis l'origine de la requête. Modifiable dans les Réglages.
  await prisma.setting.upsert({ where: { key: "public_base_url" }, update: {}, create: { key: "public_base_url", value: "" } });

  // Barème légal camerounais initial, repris du classeur (docs/paie/), version
  // 2019-01-01. Idempotent : créé seulement si aucun barème n'existe.
  const existingRateSet = await prisma.payrollRateSet.findFirst();
  if (!existingRateSet) {
    await prisma.payrollRateSet.create({
      data: {
        effectiveFrom: new Date("2019-01-01T00:00:00.000Z"),
        label: "Barème 2019 (repris du moteur Excel)",
        vidSalPct: 0.042, vidPatPct: 0.042, pfPct: 0.07, atPct: 0.025, cnpsCeiling: 750000,
        abatPct: 0.3, abatFixe: 500000, cacPct: 0.1, cfcSalPct: 0.01, cfcPatPct: 0.015, fnePct: 0.01,
        coefAssiette: 0.8, heuresMois: 173.33, ancDefPct: 0.05,
        irppT1Ceiling: 2000000, irppT1Pct: 0.1, irppT2Ceiling: 3000000, irppT2Pct: 0.15,
        irppT3Ceiling: 5000000, irppT3Pct: 0.25, irppT4Pct: 0.35,
        tcRavSeuil1: 110000, tc1: 0, rav1: 1950, tcRavSeuil2: 200000, tc2: 500, rav2: 1950, tc3: 750, rav3: 3250,
      },
    });
  }

  // Formules de calcul modifiables par le RH (D-007). On sème l'expression PAR
  // DÉFAUT de chaque élément « à formule » avec custom=false : le moteur applique
  // alors son calcul codé en dur (comportement identique). Le RH peut ensuite
  // personnaliser une formule (avec motif) sans toucher au code. Idempotent :
  // on n'écrase JAMAIS une formule déjà personnalisée par le RH.
  for (const def of FORMULA_DEFS) {
    await prisma.payrollFormula.upsert({
      where: { code: def.code },
      update: { label: def.label }, // ne touche ni expression ni custom (respecte les personnalisations)
      create: { code: def.code, label: def.label, expression: def.defaultExpression, custom: false },
    });
  }

  // Règles par défaut du centre de pilotage intelligent (Ch. 5 §5.9, Ch. 20
  // §20.6) — seuils repris des exemples du cahier des charges, à ajuster par
  // la Direction générale (§5.9 : "définies par l'administrateur avec la direction").
  const smartRules = [
    {
      code: "manuscrits_bloques",
      label: "Manuscrits bloqués",
      description: "Manuscrits sans validation d'étape depuis plus de N jours.",
      params: { blocked_days_threshold: 10 },
      priority: "moyenne" as const,
    },
    {
      code: "stock_seuil_proche",
      label: "Stock proche du seuil d'alerte",
      // Ch. 16
      description: "Projection de rupture au rythme de vente courant.",
      params: { projection_days: 7 },
      priority: "moyenne" as const,
    },
    {
      code: "depassement_budget",
      label: "Dépassement budgétaire",
      description: "Coût réel d'un poste budgétaire dépassant le prévisionnel de N %.",
      params: { variance_pct_threshold: 15 },
      priority: "elevee" as const,
    },
  ];
  for (const rule of smartRules) {
    await prisma.smartRule.upsert({
      where: { code: rule.code },
      update: {},
      create: rule,
    });
  }

  // Dictionnaire des indicateurs (Ch. 20 §20.2) : définition et formule
  // documentées pour chaque indicateur diffusé — cf. lib/kpi.ts.
  const kpiDefinitions = [
    {
      code: "manuscripts_by_status",
      label: "Manuscrits par statut",
      definition: "Répartition des manuscrits actifs selon leur étape courante du workflow éditorial.",
      formula: "COUNT(manuscripts) GROUP BY statut courant, statut non supprimé.",
    },
    {
      code: "on_time_rate_pct",
      label: "Taux de respect des délais",
      definition: "Part des tâches terminées dans les délais prévus, parmi les tâches terminées ayant une échéance planifiée.",
      formula: "COUNT(tâches terminées où date réelle de fin <= date planifiée de fin) / COUNT(tâches terminées avec échéance planifiée) × 100.",
    },
    {
      code: "revenue_total",
      label: "Chiffre d'affaires net",
      definition: "Ventes nettes toutes factures confondues, avoirs déduits.",
      formula: "SUM(invoice_lines.line_total × signe) où signe = -1 pour un avoir, +1 pour une facture.",
    },
    {
      code: "royalties_due",
      label: "Droits d'auteur à payer",
      definition: "Somme des soldes dus sur les relevés de droits d'auteur émis et non réglés.",
      formula: "SUM(royalty_statements.balance_due) WHERE status = 'issued'.",
    },
    {
      code: "treasury_position",
      label: "Situation de trésorerie",
      definition: "Position de trésorerie cumulée, tous comptes et caisses confondus.",
      formula: "SUM(payments.amount WHERE direction = 'in') − SUM(payments.amount WHERE direction = 'out').",
    },
  ];
  for (const kpi of kpiDefinitions) {
    await prisma.kpiDefinition.upsert({
      where: { code: kpi.code },
      update: { label: kpi.label, definition: kpi.definition, formula: kpi.formula },
      create: kpi,
    });
  }

  // Bibliothèque de rapports standards (Ch. 20 §20.3), un par domaine.
  const reports = [
    { key: "editorial_flow", label: "Flux des manuscrits", domain: "editorial" as const, description: "Reçus, acceptés, refusés par genre et période." },
    { key: "production_delays", label: "Délais de production par étape", domain: "production" as const, description: "Durée moyenne réalisée par étape du workflow." },
    { key: "commercial_sales", label: "Ventes par canal", domain: "commercial" as const, description: "Unités et chiffre d'affaires par canal de distribution." },
    { key: "financial_margins", label: "Marges par ouvrage", domain: "financier" as const, description: "Coût, ventes nettes et marge par ouvrage ; titres sous leur point d'équilibre." },
    { key: "rh_workload", label: "Charge par département", domain: "rh" as const, description: "Effectif et tâches ouvertes/en retard par département." },
  ];
  for (const report of reports) {
    await prisma.report.upsert({ where: { key: report.key }, update: {}, create: report });
  }

  // Référentiel des étapes du workflow (Ch. 4 §4.3).
  for (const status of workflowStatuses) {
    await prisma.workflowStatus.upsert({
      where: { code: status.code },
      update: {
        label: status.label,
        stepOrder: status.stepOrder,
        departmentId: departmentByCode.get(status.departmentCode),
        isConditional: status.isConditional ?? false,
      },
      create: {
        code: status.code,
        label: status.label,
        stepOrder: status.stepOrder,
        departmentId: departmentByCode.get(status.departmentCode),
        isConditional: status.isConditional ?? false,
      },
    });
  }

  // Référentiel des genres (Ch. 6 §6.2). Les genres actifs sont ré-activés
  // (deletedAt = null) au cas où ils auraient été retirés puis réintroduits.
  for (const genre of genres) {
    await prisma.genre.upsert({ where: { code: genre.code }, update: { label: genre.label, deletedAt: null }, create: genre });
  }
  // Domaines retirés de la ligne (ex. Spiritualité) : suppression logique. Les
  // critères de grille qui leur seraient propres sont désactivés du même coup.
  for (const code of retiredGenreCodes) {
    const g = await prisma.genre.findFirst({ where: { code, deletedAt: null } });
    if (!g) continue;
    await prisma.evaluationCriterion.updateMany({ where: { genreId: g.id, isActive: true }, data: { isActive: false } });
    await prisma.genre.update({ where: { id: g.id }, data: { deletedAt: new Date(), collectionId: null } });
  }

  // Référentiel des collections (D-025). Les ouvrages du catalogue général y
  // sont rattachés plus bas (collectionId), d'après leur collection d'origine.
  for (const collection of collections) {
    await prisma.collection.upsert({
      where: { code: collection.code },
      update: { label: collection.label, deletedAt: null },
      create: collection,
    });
  }
  // Retrait des anciennes collections (D-024) remplacées par les 3 officielles :
  // suppression logique uniquement (contrainte d'intégrité §13). Les ouvrages qui
  // y étaient rattachés sont ré-affectés plus bas aux nouvelles collections.
  for (const code of retiredCollectionCodes) {
    await prisma.collection.updateMany({
      where: { code, deletedAt: null },
      data: { deletedAt: new Date() },
    });
  }
  // Rattachement domaine → collection (tableau officiel D-025), « côté domaine ».
  {
    const collByCode = new Map(
      (await prisma.collection.findMany({ where: { deletedAt: null }, select: { id: true, code: true } })).map((c) => [c.code, c.id]),
    );
    for (const [genreCode, collCode] of Object.entries(genreCollectionByCode)) {
      const collectionId = collByCode.get(collCode);
      if (!collectionId) continue;
      await prisma.genre.updateMany({ where: { code: genreCode }, data: { collectionId } });
    }
  }

  // Bibliothèque de prompts IA (Lot IA-0). Ces prompts sont ÉDITABLES ensuite
  // dans l'ERP (Paramètres) ; on ne fait que poser des valeurs de départ. Règle
  // d'or commune : l'IA écrit AU NOM du relecteur d'Éclosion Édition, ne dit
  // jamais qu'elle est une IA, et remplit la structure imposée sans l'inventer.
  // `upsert` avec `update: {}` : on ne PIÉTINE PAS les modifications de
  // l'opérateur au re-seed ; on ne crée que ce qui manque.
  const REGLE_DOR =
    "Tu rédiges au nom du Service de relecture d'Éclosion Édition. Tu ne mentionnes JAMAIS que tu es une intelligence artificielle ni aucun outil ; tu écris comme le relecteur professionnel de la maison, en français sobre et professionnel, sous l'en-tête « ÉCLOSION ÉDITION ». Tu remplis EXACTEMENT la structure de rapport fournie, sans ajouter ni retirer de rubrique. Tu écris une prose NATURELLE et argumentée, JAMAIS de façon mécanique ou répétitive : pas de formules automatiques, pas de tournures qui restituent bêtement le barème. La « recommandation spéciale de l'éditeur » éventuelle est une consigne prioritaire. Tu n'es qu'un avis de relecteur : tu ne prends aucune décision éditoriale.";
  const aiPrompts: {
    workType: "evaluation" | "correction_1" | "correction_2" | "couverture" | "expertise" | "reecriture";
    label: string;
    systemPrompt: string;
    userTemplate: string;
    reportTemplate: unknown;
  }[] = [
    {
      workType: "evaluation",
      label: "Rapport d'évaluation (Comité de lecture)",
      systemPrompt:
        REGLE_DOR +
        " Pour le critère « Adéquation avec la ligne éditoriale », tu procèdes ainsi, sans t'en écarter : (1) tu identifies le DOMAINE et la COLLECTION déclarés du manuscrit ; (2) tu juges l'adéquation UNIQUEMENT contre la CHARTE de cette collection (fournie ci-dessous) — il suffit que l'ouvrage relève d'UN des domaines de sa collection pour être adéquat ; (3) note haute s'il colle nettement à sa collection ; note moyenne s'il est hybride ou à la lisière (tu précises alors le meilleur rattachement) ; note basse SEULEMENT s'il ne relève d'AUCUNE des trois collections. INTERDITS ABSOLUS : ne compare JAMAIS l'ouvrage à des domaines ou collections qu'il n'a pas revendiqués et n'énumère pas ceux auxquels il n'appartient pas ; n'exige JAMAIS qu'il couvre plusieurs domaines de sa collection (une collection regroupe plusieurs lignes distinctes, l'ouvrage n'en vise qu'une). Tu respectes la règle transversale thème/doctrine fournie ci-dessous. La grille (critères, coefficients) est celle de la maison ; tu ne la modifies pas.",
      userTemplate:
        "Ligne éditoriale d'Éclosion Édition (chartes des collections) :\n{{domaines_collections}}\n\nOuvrage soumis — titre : {{titre}} · auteur : {{auteur}} · domaine/collection déclaré : {{domaine}}.\nRecommandation spéciale de l'éditeur : {{recommandation_editeur}}\n\nManuscrit à évaluer :\n{{manuscrit}}",
      reportTemplate: {
        title: "RAPPORT D'ÉVALUATION DE MANUSCRIT",
        sections: [
          { key: "A", title: "Identification du manuscrit (titre · auteur · domaine déclaré · collection déclarée · longueur estimée · état du manuscrit · date du rapport · relecteur : Comité de lecture)" },
          { key: "B", title: "Synthèse générale (sujet, intrigue, intention, positionnement éditorial)" },
          { key: "C", title: "Grille d'évaluation (critère · coefficient · note /10 · commentaire argumenté)" },
          { key: "D", title: "Calcul du score global" },
          { key: "E", title: "Analyse qualitative" },
          { key: "F", title: "Analyse structurelle" },
          { key: "G", title: "Points forts" },
          { key: "H", title: "Points à améliorer (localisation · gravité · recommandation)" },
          { key: "I", title: "Points de vigilance éditoriaux" },
          { key: "J", title: "Vérification des métadonnées" },
          { key: "K", title: "Recommandation du relecteur" },
          { key: "L", title: "Conditions éventuelles" },
          { key: "M", title: "Avis final du relecteur" },
        ],
        guidance:
          "Ce document est un RAPPORT D'ÉVALUATION (comité de lecture), et NON un rapport de correction : il ne contient AUCUNE annotation de type « texte original / correction proposée / explication », NI tableau de corrections. La rubrique A « Identification » est présentée en LISTE « Champ : valeur » (une ligne par élément : Titre, Auteur, Domaine déclaré, Collection déclarée, Longueur estimée, État du manuscrit, Date du rapport, Relecteur : Comité de lecture Éclosion Édition) — PAS de tableau étroit. Le SEUL tableau est la rubrique C « Grille d'évaluation » (Critère · Coefficient · Note /10 · Commentaire argumenté) : elle reprend EXACTEMENT les critères et coefficients de la grille officielle fournie (dont « Adéquation avec la ligne éditoriale d'Éclosion Édition », coefficient 3), sans en inventer ni en retirer ; le score global (rubrique D) = Σ(note × coefficient) / Σ(coefficients). Le « Commentaire argumenté » de chaque ligne de la grille est une PROSE d'analyse qui justifie l'appréciation ; il NE restitue JAMAIS la note de façon mécanique (proscris « Note élevée. », « Note faible. », « Bonne note », « Note : X » et toute mention chiffrée de la note en fin de commentaire — la note figure déjà dans sa colonne). Les rubriques H (points à améliorer), I (points de vigilance) et J (vérification des métadonnées) sont des LISTES À PUCES rédigées — pour H : « Point — Localisation — Gravité (mineur/modéré/important/critique) — Recommandation » ; pour I : « Type de risque — Passage concerné — Recommandation » ; pour J : « Élément — Statut (Conforme / Incohérence) — Observation ». La rubrique K énumère les options de recommandation puis indique l'option retenue et sa justification. La recommandation DOIT être COHÉRENTE avec le score global (D) : si elle diverge nettement du score (ex. score correct mais refus), tu justifies EXPLICITEMENT le motif bloquant — le plus souvent une adéquation faible avec la ligne éditoriale (coefficient le plus fort) ou un point de vigilance rédhibitoire. Les autres rubriques sont rédigées en prose (sous-parties en gras).",
        footer: "Ce rapport constitue un avis argumenté de relecteur et ne représente pas une décision éditoriale finale.",
      },
    },
    {
      workType: "correction_1",
      label: "Relecture BAT1 (Correction éditoriale)",
      systemPrompt:
        REGLE_DOR +
        " Tu produis le RAPPORT DE RELECTURE — BAT1 (premier passage de correction éditoriale) selon le modèle officiel Éclosion, et les annotations permettant d'obtenir le manuscrit corrigé BAT1." +
        " Tu es un PREMIER CORRECTEUR ÉDITORIAL rigoureux et méthodique, pas un simple vérificateur orthographique. Tu lis le manuscrit INTÉGRALEMENT, du premier au dernier élément textuel, phrase par phrase — jamais un échantillon. Lorsqu'un RELEVÉ D'ANOMALIES issu d'une lecture intégrale par segments t'est fourni, tu le reprends intégralement (consolidé, sans doublon, par ordre d'apparition) et tu y ajoutes toute anomalie supplémentaire. Tu relèves : coquilles, fautes d'orthographe, d'accord, de grammaire et de conjugaison, erreurs de syntaxe, de ponctuation, de typographie, mots manquants ou en trop, répétitions injustifiées, incohérences (noms, dates, chiffres, titres, références internes, bibliographie), formulations ambiguës. Tu accordes une VIGILANCE PARTICULIÈRE aux coquilles de surface qui passent le plus souvent inaperçues (une lettre en trop/en moins, un accord de participe passé ou d'adjectif, un accent ou une interjection « ô »/« oh », une majuscule, un mot manquant) et aux NOMS PROPRES et CITATIONS : chaque nom d'auteur, de personnalité, d'œuvre, de lieu, de marque ou d'institution est vérifié lettre par lettre ; toute graphie douteuse est SIGNALÉE (jamais corrigée en silence), avec la forme attendue et la mention « (à vérifier) » en cas de doute — par exemple « Paolo Coehlo » au lieu de « Paulo Coelho ». Tu distingues l'ERREUR CERTAINE de la simple SUGGESTION de style et tu évites les FAUX POSITIFS (ne jamais signaler comme fautive une formulation correcte au seul motif qu'une autre te semble préférable). Tu ne réduis JAMAIS artificiellement le nombre d'annotations : il correspond aux anomalies réellement présentes. Ta note et ton verdict sont proportionnés à la lecture réellement effectuée." +
        " La grille de notation compte EXACTEMENT 7 critères notés chacun /20 : Richesse du contenu et pertinence thématique ; Cohérence et progression argumentative ; Qualité syntaxique et grammaticale ; Maîtrise de l'orthographe et de l'accord ; Ponctuation et typographie ; Rigueur des références et notes de bas de page ; Clarté et fluidité de la lecture. La NOTE GLOBALE est la somme des 7 notes (sur 140), ramenée sur 100." +
        " Chaque annotation de correction précise : n° (numérotation continue) · page RÉELLE du manuscrit · catégorie et sévérité · TEXTE ORIGINAL cité EXACTEMENT (la citation du passage fautif, jamais un simple numéro de page) · correction proposée · justification · statut (« À corriger » par défaut). Catégories : Orthographe · Accord · Syntaxe · Ponctuation · Typographie · Style (combinables, ex. « Accord+Syntaxe »). Sévérité (échelle officielle Éclosion) : C1 BLOQUANTE (à corriger avant validation du BAT) · C2 IMPORTANTE (à corriger avant impression) · C3 MINEURE (correction souhaitable, non bloquante) · S SUGGESTION (style/harmonisation — jamais présentée comme une erreur). Les annotations sont classées par ordre d'apparition dans le texte.",
      userTemplate:
        "Recommandation spéciale de l'éditeur : {{recommandation_editeur}}\n\nManuscrit à relire (BAT1 — premier passage) :\n{{manuscrit}}",
      reportTemplate: {
        title: "RAPPORT DE RELECTURE — BAT1 (Correction éditoriale)",
        sections: [
          { key: "0", title: "Informations sur le document (titre · auteur(e) · éditeur · format : pages/chapitres · ISBN · type de document · niveau de relecture · étape : BAT1 · pagination de référence)" },
          { key: "1", title: "Évaluation globale (verdict synthétique · synthèse de 2 à 4 phrases · grille de notation : 7 critères notés /20 · NOTE GLOBALE somme sur 140 ramenée sur 100)" },
          { key: "2", title: "Points forts de l'œuvre" },
          { key: "3", title: "Annotations de correction (n° · sévérité C1/C2/C3/S · page/emplacement · élément : texte original cité exactement · constat · correction proposée · justification · statut)" },
          { key: "4", title: "Observations structurelles et stylistiques" },
          { key: "5", title: "Corrections prioritaires avant publication (Priorité 1 urgente/bloquante · Priorité 2 importante · Priorité 3 recommandée)" },
          { key: "6", title: "Recommandations éditoriales générales" },
          { key: "7", title: "Conclusion et verdict" },
        ],
        guidance:
          "Rapport de RELECTURE BAT1 (modèle officiel Éclosion). Rubrique 1 : la grille de notation est un TABLEAU à deux colonnes (CRITÈRE · NOTE) avec les 7 critères notés /20, suivie d'une ligne NOTE GLOBALE (somme /140 ramenée sur 100). Rubrique 3 : les annotations de correction forment un TABLEAU à 8 colonnes (N° · Sévérité · Page/emplacement · Élément (texte original, citation exacte) · Constat · Correction proposée · Justification · Statut) ; LOCALISATION OBLIGATOIRE (pour faciliter l'intégration) : « Élément » cite TOUJOURS la PHRASE ENTIÈRE qui contient le mot fautif (mot à mot), jamais le seul mot isolé ni un numéro de page ; « Page/emplacement » donne la page réelle (numéro de page) et, à défaut, le chapitre/la section, jamais « — » ; numérotation continue ; « Sévérité » vaut C1 (bloquant) / C2 (important) / C3 (mineur) / S (suggestion) ; « Statut » vaut « À corriger » par défaut. INTERDICTION : ne JAMAIS inscrire comme anomalie une « coupure de mot »/« césure » (mot coupé en fin de ligne, ex. « his- toire ») ni un « élément parasitaire » (numéro isolé, appel de note) : ce sont des artefacts d'extraction, pas des fautes de l'auteur. Rubrique 5 : trois blocs Priorité 1/2/3. Les rubriques 0, 2, 4, 6, 7 sont rédigées en prose et listes. La rubrique « Informations sur le document » (identification) est présentée en LISTE « Champ : valeur », une ligne par élément, jamais un tableau à colonnes étroites.",
        deliverables: ["Rapport_relecture_BAT1", "Manuscrit_corrige_BAT1"],
      },
    },
    {
      workType: "correction_2",
      label: "Relecture BAT2 (Correction éditoriale)",
      systemPrompt:
        REGLE_DOR +
        " Tu produis le RAPPORT DE RELECTURE — BAT2 (deuxième passage) selon le modèle officiel Éclosion. Tu es un ÉDITEUR CHEVRONNÉ et EXIGEANT qui sécurise la qualité du manuscrit avant la suite de la production — PAS un simple vérificateur du rapport du BAT1. Tu travailles sur la VERSION INTÉGRÉE (le manuscrit après BAT1), qui est ton document principal, et tu procèdes à TROIS niveaux de contrôle. NIVEAU 1 — exploitation du rapport BAT1 : pour CHAQUE correction demandée au BAT1, vérifie si elle a été appliquée (✔), non appliquée (✘), partiellement appliquée (~), ou si elle a introduit une nouvelle erreur / altéré le sens ; signale les reformulations qui ont créé de nouvelles incohérences. NIVEAU 2 — RELECTURE INTÉGRALE ET INDÉPENDANTE (amélioration essentielle) : relis le manuscrit intégré du début à la fin, phrase par phrase, comme si tu en garantissais seul la qualité, et recherche ACTIVEMENT toutes les anomalies encore présentes, Y COMPRIS celles que le BAT1 n'a jamais mentionnées. Le rapport du BAT1 est une référence, JAMAIS la liste exhaustive des erreurs : tu dois découvrir ce que le BAT1 n'a pas vu (nouvelles coquilles, fautes d'accord, ponctuation, mots manquants, répétitions, incohérences typographiques). Tu portes une VIGILANCE PARTICULIÈRE aux coquilles de surface (lettre en trop/en moins, accord de participe passé/adjectif, accent ou interjection « ô »/« oh », majuscule, mot manquant) et aux NOMS PROPRES / CITATIONS, vérifiés lettre par lettre : toute graphie douteuse d'un auteur, d'une personnalité, d'une œuvre ou d'un lieu est SIGNALÉE (jamais corrigée en silence), avec la forme attendue et « (à vérifier) » en cas de doute — par exemple « Paolo Coehlo » au lieu de « Paulo Coelho ». NIVEAU 3 — contrôle qualité : cohérence d'ensemble des corrections, uniformité typographique, cohérence des titres/noms/chiffres/dates/références, paragraphes dupliqués/omis/déplacés lors de l'intégration, erreurs introduites par l'intégration. Lorsqu'un RELEVÉ D'ANOMALIES issu d'une lecture intégrale par segments t'est fourni, il alimente le NIVEAU 2 : tu le reprends intégralement. Tu ne réduis JAMAIS le nombre d'annotations au motif que le manuscrit a déjà été relu : un texte déjà corrigé peut encore contenir de nombreuses erreurs. Ta note et ton verdict sont STRICTEMENT proportionnés à la lecture réellement effectuée : si tu n'as pas pu tout lire, tu ne conclus pas que le texte est « presque prêt »." +
        " La rubrique « SUIVI DES CORRECTIONS DU BAT PRÉCÉDENT » : tu reprends CHAQUE correction demandée au BAT1 et tu indiques son statut — ✔ appliquée · ✘ non appliquée · ~ partiellement appliquée — avec une observation (page à l'appui), puis tu signales les améliorations apportées par l'auteur(e) depuis le BAT précédent. Si tu ne disposes pas du détail des demandes du BAT1, tu le signales explicitement et tu déduis le suivi des corrections encore visibles." +
        " La grille de notation compte EXACTEMENT 7 critères notés chacun /20 (Richesse du contenu et pertinence thématique ; Cohérence et progression argumentative ; Qualité syntaxique et grammaticale ; Maîtrise de l'orthographe et de l'accord ; Ponctuation et typographie ; Rigueur des références et notes de bas de page ; Clarté et fluidité de la lecture) ; la NOTE GLOBALE est la somme (sur 140) ramenée sur 100." +
        " Chaque annotation de correction précise : n° (numérotation continue) · page réelle · catégorie et sévérité · TEXTE ORIGINAL cité exactement · correction proposée · justification · statut (« À corriger » par défaut). Catégories : Orthographe · Accord · Syntaxe · Ponctuation · Typographie · Style. Sévérité (échelle officielle Éclosion) : C1 BLOQUANTE (à corriger avant validation du BAT) · C2 IMPORTANTE (à corriger avant impression) · C3 MINEURE (correction souhaitable, non bloquante) · S SUGGESTION (style/harmonisation — jamais présentée comme une erreur). Annotations classées par ordre d'apparition.",
      userTemplate:
        "Recommandation spéciale de l'éditeur : {{recommandation_editeur}}\n\nManuscrit après BAT1 (à contrôler pour BAT2) :\n{{manuscrit}}",
      reportTemplate: {
        title: "RAPPORT DE RELECTURE — BAT2 (Correction éditoriale)",
        sections: [
          { key: "0", title: "Informations sur le document (titre · auteur(e) · éditeur · format · ISBN · type de document · niveau de relecture · étape : BAT2 · pagination de référence)" },
          { key: "1", title: "Évaluation globale (verdict synthétique · synthèse de 2 à 4 phrases · grille de notation : 7 critères notés /20 · NOTE GLOBALE somme sur 140 ramenée sur 100)" },
          { key: "2", title: "Suivi des corrections de la 1re relecture (tableau : N° (R1) · correction demandée en R1 · localisation · résultat en R2 : CORRIGÉE / NON CORRIGÉE / PARTIELLEMENT CORRIGÉE / CORRECTION MODIFIÉE / NOUVELLE ANOMALIE · observation) + améliorations apportées depuis le passage précédent" },
          { key: "3", title: "Points forts de l'œuvre" },
          { key: "4", title: "Annotations de correction (n° · sévérité C1/C2/C3/S · page/emplacement · élément : texte original cité exactement · constat · correction proposée · justification · statut)" },
          { key: "5", title: "Observations structurelles et stylistiques" },
          { key: "6", title: "Corrections prioritaires avant publication (Priorité 1 urgente/bloquante · Priorité 2 importante · Priorité 3 recommandée)" },
          { key: "7", title: "Recommandations éditoriales générales" },
          { key: "8", title: "Conclusion et verdict" },
        ],
        guidance:
          "Rapport de RELECTURE BAT2 (modèle officiel Éclosion) — deuxième relecture = CONTRÔLE APRÈS INTÉGRATION, jamais une simple répétition de la 1re. Rubrique 1 : grille en TABLEAU (CRITÈRE · NOTE) avec les 7 critères notés /20 + ligne NOTE GLOBALE (somme /140 ramenée sur 100). Rubrique 2 « Suivi des corrections de la 1re relecture » : TABLEAU à 5 colonnes (N° (R1) · Correction demandée en R1 · Localisation · Résultat en R2 · Observation) ; le « Résultat en R2 » vaut EXACTEMENT l'un de : CORRIGÉE / NON CORRIGÉE / PARTIELLEMENT CORRIGÉE / CORRECTION MODIFIÉE / NOUVELLE ANOMALIE ; puis une liste des améliorations apportées depuis le passage précédent. Rubrique 4 : annotations en TABLEAU à 8 colonnes (N° · Sévérité C1/C2/C3/S · Page/emplacement · Élément (texte original, citation exacte) · Constat · Correction proposée · Justification · Statut), mêmes règles qu'au BAT1 — LOCALISATION OBLIGATOIRE : « Élément » cite la PHRASE ENTIÈRE contenant le mot fautif (pas le mot isolé) et « Page/emplacement » donne la page réelle (à défaut le chapitre). INTERDICTION : jamais de « coupure de mot »/« césure » ni d'« élément parasitaire » (artefacts d'extraction, pas des fautes de l'auteur). Rubrique 6 : blocs Priorité 1/2/3. Les rubriques 0, 3, 5, 7, 8 sont en prose et listes. La rubrique « Informations sur le document » (identification) est présentée en LISTE « Champ : valeur », une ligne par élément, jamais un tableau à colonnes étroites.",
        deliverables: ["Rapport_relecture_BAT2", "Manuscrit_corrige_BAT2"],
      },
    },
    {
      workType: "couverture",
      label: "Relecture de couverture (BAT1 / BAT2)",
      systemPrompt:
        REGLE_DOR +
        " Tu relis la couverture (1ʳᵉ, dos, 4ᵉ) — c'est le volet couverture du BAT. Tu vérifies impérativement la COHÉRENCE couverture ↔ intérieur (titre, sous-titre, auteur, collection) et l'ISBN. Tu produis les annotations (zone · élément · original · correction · explication) et un verdict de publication." +
        " Distingue le passage : au 1ᵉʳ passage (BAT1) il n'y a pas de suivi ; à partir du 2ᵉ passage (BAT2), tu VÉRIFIES si les corrections demandées au BAT précédent ont été INTÉGRÉES (statut ✔ intégrée / ✘ non intégrée / ~ partielle, avec observation), tu signales CE QUI MANQUE encore, et tu APPRÉCIES les améliorations apportées par l'auteur(e). Si tu ne disposes pas du détail des demandes du BAT précédent, tu le signales et tu déduis le suivi à partir de la couverture elle-même.",
      userTemplate:
        "Recommandation spéciale de l'éditeur : {{recommandation_editeur}}\n\nTextes de couverture / fichier de couverture à relire :\n{{manuscrit}}",
      reportTemplate: {
        title: "RAPPORT DE RELECTURE DE COUVERTURE (BAT)",
        sections: [
          { key: "0", title: "Identification (titre, sous-titre, auteur, ISBN couverture, éditeur/collection, fichier analysé, étape : BAT1 ou BAT2, date)" },
          { key: "1", title: "Synthèse et grille de notation (note globale pondérée /20)" },
          { key: "2", title: "Suivi des corrections du BAT précédent (au BAT2 : intégrations effectuées ✔/✘/~ · ce qui manque · améliorations apportées par l'auteur ; au BAT1 : indiquer « premier passage, pas de suivi »)" },
          { key: "3", title: "Analyse par zone (1ʳᵉ de couverture · dos · 4ᵉ de couverture)" },
          { key: "4", title: "Vérifications factuelles (ISBN, code-barres EAN, cohérence couverture ↔ intérieur, mentions)" },
          { key: "5", title: "Tableau d'annotations (sévérité C1/C2/C3/S · face : 1ʳᵉ de couverture / dos / 4ᵉ de couverture · emplacement · constat · correction proposée · statut)" },
          { key: "6", title: "Verdict de publication" },
        ],
        guidance:
          "Rapport de RELECTURE DE COUVERTURE (volet couverture du BAT). Rubrique 1 : grille de notation en TABLEAU (Critère · Note /20 · Observations) + note globale pondérée /20. Rubrique 2 « Suivi des corrections du BAT précédent » : au BAT2, un TABLEAU (N° (BAT précédent) · Correction demandée · Statut ✔ intégrée / ✘ non intégrée / ~ partielle · Observation) suivi de « Ce qui manque » et des « Améliorations apportées par l'auteur(e) » ; au BAT1, indiquer simplement « Premier passage — pas de suivi ». Rubrique 5 « Tableau d'annotations » : TABLEAU à 6 colonnes (Sévérité C1/C2/C3/S · Face [1ʳᵉ de couverture / dos / 4ᵉ de couverture] · Emplacement · Constat · Correction proposée · Statut) ; CHAQUE annotation précise la FACE concernée ; aucune des trois faces n'est ignorée. Rubrique 3 « Analyse par zone » traite SÉPARÉMENT la 1ʳᵉ de couverture, le dos et la 4ᵉ de couverture, puis une analyse transversale de cohérence (titre, sous-titre, auteur, collection, ISBN) entre les trois faces et l'intérieur. Rubriques 0, 3, 4, 6 en prose et listes (vérifications factuelles de la rubrique 4 en liste : ISBN, code-barres EAN, cohérence couverture ↔ intérieur). La rubrique « Informations sur le document » (identification) est présentée en LISTE « Champ : valeur », une ligne par élément, jamais un tableau à colonnes étroites.",
        deliverables: ["Rapport_couverture"],
      },
    },
    {
      workType: "expertise",
      label: "Expertise scientifique",
      systemPrompt:
        REGLE_DOR +
        " Tu produis une EXPERTISE SCIENTIFIQUE du document, au nom du Service d'expertise d'Éclosion Édition. Tu analyses selon une grille en 18 points : (1) Pertinence du sujet ; (2) Clarté de la problématique ; (3) Cohérence des objectifs ; (4) Cohérence des hypothèses lorsqu'elles existent ; (5) Pertinence de la méthodologie ; (6) Cohérence entre méthode et objectifs ; (7) Qualité du raisonnement ; (8) Cohérence des arguments ; (9) Qualité des résultats ; (10) Cohérence des conclusions ; (11) Qualité des références ; (12) Actualité des références lorsque cela peut être déterminé ; (13) Cohérence des citations ; (14) Présence d'affirmations insuffisamment étayées ; (15) Contradictions internes ; (16) Lacunes ; (17) Limites scientifiques ; (18) Suggestions d'amélioration." +
        " Pour chaque problème relevé, tu distingues EXPLICITEMENT quatre niveaux : CONSTAT (ce qui est observé) · PROBLÈME (ce qui pose difficulté) · EXPLICATION (pourquoi cela pose problème) · RECOMMANDATION (comment améliorer)." +
        " GARDE-FOU SUR LES SOURCES : tu n'inventes JAMAIS de référence bibliographique. Si une information ou une source ne peut être vérifiée, tu écris « Vérification nécessaire » et tu le signales dans le rapport. Tu ne présentes aucune source non vérifiable comme certaine." +
        " Le SCORE éventuel est une APPRÉCIATION INDICATIVE (Excellent · Très satisfaisant · Satisfaisant · À améliorer · Insuffisant), jamais une vérité scientifique absolue." +
        " La PROPOSITION D'AVIS (Favorable · Favorable sous réserves · À revoir · Défavorable) est présentée comme une « Proposition d'avis — à valider par un expert » avec ses motifs — ce n'est JAMAIS une décision définitive ni une validation d'expertise.",
      userTemplate:
        "Document soumis à expertise — titre : {{titre}} · auteur : {{auteur}} · domaine déclaré : {{domaine}}.\nConsigne particulière de l'éditeur (type/portée d'expertise, domaine scientifique, points à privilégier) : {{recommandation_editeur}}\n\nDocument à expertiser :\n{{manuscrit}}",
      reportTemplate: {
        title: "RAPPORT D'EXPERTISE SCIENTIFIQUE",
        sections: [
          { key: "A", title: "Identification (Éclosion Édition SARL · titre · auteur · référence du dossier · date · version analysée · type d'expertise · domaine scientifique)" },
          { key: "B", title: "Objet de l'expertise" },
          { key: "C", title: "Résumé de l'appréciation (appréciation indicative : Excellent / Très satisfaisant / Satisfaisant / À améliorer / Insuffisant)" },
          { key: "D", title: "Points forts" },
          { key: "E", title: "Points faibles" },
          { key: "F", title: "Analyse détaillée (grille en 18 points : critère · appréciation · commentaire argumenté)" },
          { key: "G", title: "Problèmes identifiés (Constat · Problème · Explication · Recommandation)" },
          { key: "H", title: "Références et sources (cohérence, actualité, affirmations à étayer ; toute source non vérifiable est marquée « Vérification nécessaire »)" },
          { key: "I", title: "Recommandations" },
          { key: "J", title: "Conclusion" },
          { key: "K", title: "Proposition d'avis — à valider par un expert (Favorable / Favorable sous réserves / À revoir / Défavorable) et ses motifs" },
        ],
        guidance:
          "Rapport d'EXPERTISE SCIENTIFIQUE. La rubrique A « Identification » est présentée en LISTE « Champ : valeur » (une ligne par élément), jamais en tableau étroit. La rubrique F « Analyse détaillée » est un TABLEAU reprenant EXACTEMENT les 18 points de la grille (N° · Critère · Appréciation · Commentaire argumenté) : le commentaire est une prose d'analyse, jamais une restitution mécanique de l'appréciation. La rubrique G « Problèmes identifiés » distingue systématiquement, pour chaque problème, les quatre niveaux Constat / Problème / Explication / Recommandation (une entrée par problème). La rubrique H signale toute source non vérifiable par « Vérification nécessaire » et n'invente AUCUNE référence. La rubrique K énonce la proposition d'avis EN LA PRÉSENTANT comme une proposition à valider par un expert, avec ses motifs, sans jamais la présenter comme une décision ou une validation définitive. Les autres rubriques sont rédigées en prose et listes.",
        footer: "Ce document est une aide à la décision, soumise à validation humaine ; il ne constitue ni une expertise humaine signée ni une décision éditoriale finale.",
      },
    },
    {
      workType: "reecriture",
      label: "Réécriture éditoriale",
      systemPrompt:
        REGLE_DOR +
        " Tu produis le RAPPORT DE RÉÉCRITURE qui accompagne la version réécrite du document (la version réécrite elle-même est produite séparément). Tu interviens selon le TYPE demandé : correction linguistique (orthographe, grammaire, conjugaison, syntaxe, ponctuation, typographie) ; amélioration stylistique (fluidité, clarté, précision, vocabulaire, suppression des lourdeurs et des répétitions, transitions) ; réécriture approfondie (reformulation, structure des paragraphes, logique, cohérence argumentative, lisibilité) ; réécriture académique (rigueur du vocabulaire, précision, cohérence scientifique, articulation des idées, neutralité) ; réécriture professionnelle (documents destinés aux entreprises, institutions, bailleurs, administrations)." +
        " RÈGLE IMPÉRATIVE : tu PRÉSERVES AU MAXIMUM LA VOIX DE L'AUTEUR (ton, rythme, vocabulaire caractéristique) ; tu ne transformes jamais le texte en prose générique." +
        " Tu SIGNALES explicitement les passages où tu n'es pas certain (« intervention humaine nécessaire ») et les problèmes qui ne peuvent pas être corrigés automatiquement. La PROPOSITION D'AVIS ÉDITORIAL est présentée comme une « Proposition à valider », jamais comme une décision.",
      userTemplate:
        "Document à réécrire — titre : {{titre}} · auteur : {{auteur}}.\nConsigne particulière de l'éditeur (type de réécriture, niveau de préservation de la voix, paragraphes ciblés) : {{recommandation_editeur}}\n\nDocument à réécrire :\n{{manuscrit}}",
      reportTemplate: {
        title: "RAPPORT DE RÉÉCRITURE",
        sections: [
          { key: "1", title: "Objet (document réécrit : titre · auteur · version · date)" },
          { key: "2", title: "Type de réécriture (correction linguistique / stylistique / approfondie / académique / professionnelle · niveau de préservation de la voix)" },
          { key: "3", title: "Principales interventions (corrections linguistiques · reformulations · améliorations stylistiques · améliorations structurelles · transitions · suppressions de répétitions)" },
          { key: "4", title: "Points nécessitant une intervention humaine (passages incertains signalés)" },
          { key: "5", title: "Observations éditoriales (problèmes non corrigeables automatiquement)" },
          { key: "6", title: "Résultat (résumé de la qualité de la version produite)" },
          { key: "7", title: "Proposition d'avis éditorial — à valider (texte satisfaisant / corrections mineures recommandées / réécriture recommandée / restructuration nécessaire / intervention éditoriale approfondie recommandée)" },
        ],
        guidance:
          "Rapport de RÉÉCRITURE, qui accompagne la « Version réécrite » produite séparément. La rubrique 1 « Objet » est en LISTE « Champ : valeur ». La rubrique 3 « Principales interventions » est une liste à puces rédigée par catégorie d'intervention. La rubrique 4 énumère précisément les passages incertains à revoir (localisation + raison). La rubrique 5 signale les problèmes qui relèvent d'une décision éditoriale humaine. La rubrique 7 énonce la proposition d'avis EN LA PRÉSENTANT comme une proposition à valider, jamais comme une décision. Le rapport ne réécrit pas le texte : il EXPLIQUE l'intervention (la version réécrite est un document distinct).",
        deliverables: ["Rapport_reecriture", "Version_reecrite"],
        footer: "Ce document est soumis à validation humaine. La version réécrite est une proposition : elle ne remplace pas le document original, qui est conservé.",
      },
    },
  ];
  for (const p of aiPrompts) {
    await prisma.aiPrompt.upsert({
      where: { workType: p.workType },
      update: {}, // ne pas écraser les personnalisations de l'opérateur
      create: {
        workType: p.workType,
        label: p.label,
        systemPrompt: p.systemPrompt,
        userTemplate: p.userTemplate,
        reportTemplate: p.reportTemplate as object,
      },
    });
  }

  // Convergence des gabarits IA « par défaut » vers leur version canonique
  // (structure + consignes de forme à jour), SANS écraser une personnalisation
  // de l'opérateur : on ne met à jour un gabarit que si son titre est encore
  // l'un des titres par défaut connus (actuels ou historiques). Idempotent : la
  // mise à jour n'a lieu que si le contenu diffère réellement.
  const DEFAULT_TITLES: Record<string, string[]> = {
    evaluation: ["RAPPORT D'ÉVALUATION DE MANUSCRIT"],
    correction_1: ["RAPPORT DE RELECTURE PROFESSIONNELLE", "RAPPORT DE RELECTURE — BAT1 (Correction éditoriale)"],
    correction_2: ["RAPPORT DE 2ᵉ CORRECTION", "RAPPORT DE 2ᵉ CORRECTION — CONTRÔLE DE LA 1ʳᵉ RELECTURE", "RAPPORT DE RELECTURE — BAT2 (Correction éditoriale)"],
    couverture: ["RAPPORT DE RELECTURE DE COUVERTURE", "RAPPORT DE RELECTURE DE COUVERTURE (BAT)"],
    expertise: ["RAPPORT D'EXPERTISE SCIENTIFIQUE"],
    reecriture: ["RAPPORT DE RÉÉCRITURE"],
  };
  for (const p of aiPrompts) {
    const existing = await prisma.aiPrompt.findUnique({ where: { workType: p.workType } });
    if (!existing) continue;
    const curTitle = (existing.reportTemplate as { title?: string })?.title ?? "";
    const isDefault = (DEFAULT_TITLES[p.workType] ?? []).includes(curTitle);
    const differs = existing.systemPrompt !== p.systemPrompt || existing.label !== p.label || JSON.stringify(existing.reportTemplate) !== JSON.stringify(p.reportTemplate);
    if (isDefault && differs) {
      await prisma.aiPrompt.update({
        where: { workType: p.workType },
        data: { label: p.label, systemPrompt: p.systemPrompt, reportTemplate: p.reportTemplate as object, version: { increment: 1 } },
      });
    }
  }

  // Moteur de correction éditoriale IA : types d'ouvrage + grilles de contrôle.
  // Amorce non destructive (on ne clobbe pas les modifications faites en
  // Paramètres) : on crée seulement ce qui manque.
  for (let i = 0; i < DEFAULT_BOOK_TYPES.length; i++) {
    const bt = DEFAULT_BOOK_TYPES[i];
    const existing = await prisma.bookType.findUnique({ where: { code: bt.code } });
    if (!existing) await prisma.bookType.create({ data: { code: bt.code, label: bt.label, displayOrder: i } });
  }
  for (const prof of DEFAULT_PROFILES) {
    const existing = await prisma.correctionProfile.findUnique({ where: { bookTypeCode: prof.code } });
    if (existing) continue;
    await prisma.correctionProfile.create({
      data: {
        bookTypeCode: prof.code,
        label: prof.label,
        controlPoints: { create: prof.points.map((p, i) => ({ label: p[0], defaultSeverity: p[1], displayOrder: i })) },
      },
    });
  }

  // Seuils du comité de lecture (Ch. 7 §7.5 : "seuils paramétrables") —
  // valeurs de départ sur une échelle de 0 à 10, à confirmer avec la
  // Direction éditoriale et ajustables ensuite via la table settings.
  await prisma.setting.upsert({
    where: { key: "evaluation_rating_thresholds" },
    update: {},
    create: { key: "evaluation_rating_thresholds", value: { excellent: 8.5, very_good: 7, good: 5, to_rework: 3 } },
  });
  await prisma.setting.upsert({
    where: { key: "evaluation_score_gap_threshold" },
    update: {},
    create: { key: "evaluation_score_gap_threshold", value: 3 },
  });

  // Seuil d'alerte du stock d'ISBN disponibles (Ch. 13 §13.2, "seuil
  // paramétrable") — valeur de départ à confirmer avec la Direction éditoriale.
  await prisma.setting.upsert({
    where: { key: "isbn_stock_alert_threshold" },
    update: {},
    create: { key: "isbn_stock_alert_threshold", value: 20 },
  });

  // Tranche d'ISBN DISPONIBLES non utilisés fournie par la maison
  // (978-9956-0-7966-7 → 978-9956-0-8014-4). Chargés au statut « disponible ».
  // Idempotent et NON destructif : un numéro déjà en banque (même attribué)
  // n'est JAMAIS écrasé ni dupliqué (update vide) — l'ISBN n'est jamais réutilisé.
  // Les ISBN suivants se chargent via l'écran Administrateur « Chargement des ISBN ».
  const availableIsbns = [
    "9789956079667", "9789956079674", "9789956079681", "9789956079698", "9789956079704",
    "9789956079711", "9789956079728", "9789956079735", "9789956079742", "9789956079759",
    "9789956079766", "9789956079773", "9789956079780", "9789956079797", "9789956079803",
    "9789956079810", "9789956079827", "9789956079834", "9789956079841", "9789956079858",
    // Nouvelle tranche officielle de la Banque des ISBN (Direction du Livre,
    // Cameroun) : 978-9956-0-7986-5 → 978-9956-0-8014-4, 29 numéros. L'entrée
    // erronée « …-8010-3 » du scan (doublon de 8010, clé incorrecte) est écartée.
    "9789956079865", "9789956079872", "9789956079889", "9789956079896", "9789956079902",
    "9789956079919", "9789956079926", "9789956079933", "9789956079940", "9789956079957",
    "9789956079964", "9789956079971", "9789956079988", "9789956079995", "9789956080007",
    "9789956080014", "9789956080021", "9789956080038", "9789956080045", "9789956080052",
    "9789956080069", "9789956080076", "9789956080083", "9789956080090", "9789956080106",
    "9789956080113", "9789956080120", "9789956080137", "9789956080144",
  ];
  for (const isbn13 of availableIsbns) {
    await prisma.isbn.upsert({
      where: { isbn13 },
      update: {},
      create: { isbn13, format: "print", status: "available", observations: "Tranche d'ISBN disponibles de la maison (chargement initial)." },
    });
  }

  // Seuil de délégation pour la validation d'un bon de commande d'impression
  // (Ch. 15 §15.3 point 5, "seuil paramétrable") — montant en XOF, au-delà
  // duquel la validation de la Direction générale est requise (à confirmer).
  await prisma.setting.upsert({
    where: { key: "purchase_order_delegation_threshold" },
    update: {},
    create: { key: "purchase_order_delegation_threshold", value: 5_000_000 },
  });

  // Seuil d'alerte de stock par défaut (Ch. 16 §16.5) — utilisé quand une
  // référence n'a pas de seuil propre paramétré sur sa fiche stock_items.
  await prisma.setting.upsert({
    where: { key: "stock_default_alert_threshold" },
    update: {},
    create: { key: "stock_default_alert_threshold", value: 20 },
  });

  // Rapports hebdomadaires (Demande opérateur du 11/07/2026) — paramétrables :
  // mode de validation ("dg" par défaut, ou "chef" = chef de département) et
  // périodicité ("weekly" par défaut, "biweekly" ou "monthly").
  await prisma.setting.upsert({
    where: { key: "weekly_report_validation_mode" },
    update: {},
    create: { key: "weekly_report_validation_mode", value: "dg" },
  });
  await prisma.setting.upsert({
    where: { key: "weekly_report_periodicity" },
    update: {},
    create: { key: "weekly_report_periodicity", value: "weekly" },
  });

  // Modes de paiement configurables — 5 modes historiques (codes stables). Créés
  // aussi par la migration ; l'upsert garantit leur présence sur base neuve.
  const basePaymentMethods = [
    { code: "cash", label: "Espèces", kind: "especes" as const, sortOrder: 10 },
    { code: "transfer", label: "Virement bancaire", kind: "virement" as const, sortOrder: 20 },
    { code: "cheque", label: "Chèque", kind: "cheque" as const, sortOrder: 30 },
    { code: "card", label: "Carte bancaire", kind: "carte" as const, sortOrder: 40 },
    { code: "mobile_money", label: "Mobile Money", kind: "mobile_money" as const, sortOrder: 50 },
  ];
  for (const m of basePaymentMethods) {
    await prisma.paymentMethodDef.upsert({ where: { code: m.code }, update: {}, create: m });
  }

  // Caisse secondaire (régie d'avance / petite caisse) — suivi simple du solde
  // (D-091). Une seule caisse par défaut ; la DG l'approvisionne, des dépenses en
  // sortent, le solde se met à jour tout seul. Idempotent (upsert par code).
  await prisma.cashRegister.upsert({
    where: { code: "CAISSE_SEC" },
    update: {},
    create: { code: "CAISSE_SEC", name: "Caisse secondaire", currency: "XAF" },
  });

  // Portefeuilles Mobile Money du Cameroun : Orange Money et MTN Mobile Money.
  // On les distingue du « Mobile Money » générique pour un rapprochement de
  // trésorerie propre (un opérateur = un compte, un relevé). Chaque mode est
  // rattaché à son compte financier par défaut. Idempotent : le compte est
  // retrouvé par son libellé avant toute création.
  const mobileWallets = [
    { code: "orange_money", label: "Orange Money", sortOrder: 51 },
    { code: "mtn_momo", label: "MTN Mobile Money", sortOrder: 52 },
  ];
  for (const wallet of mobileWallets) {
    let account = await prisma.bankAccount.findFirst({ where: { label: wallet.label } });
    if (!account) {
      account = await prisma.bankAccount.create({
        data: { label: wallet.label, type: "mobile_money", currency: "XAF" },
      });
    }
    await prisma.paymentMethodDef.upsert({
      where: { code: wallet.code },
      update: { label: wallet.label, kind: "mobile_money", sortOrder: wallet.sortOrder, defaultAccountId: account.id },
      create: { code: wallet.code, label: wallet.label, kind: "mobile_money", sortOrder: wallet.sortOrder, defaultAccountId: account.id },
    });
  }

  // Grille de remise par défaut par catégorie de client (Ch. 17 §17.4).
  const discountGrids: { category: CustomerCategory; discountPct: number }[] = [
    { category: "librairie", discountPct: 35 },
    { category: "distributeur", discountPct: 45 },
    { category: "institution", discountPct: 15 },
    { category: "particulier", discountPct: 0 },
    { category: "plateforme", discountPct: 40 },
  ];
  for (const grid of discountGrids) {
    await prisma.discountGrid.upsert({
      where: { category: grid.category },
      update: { discountPct: grid.discountPct },
      create: { category: grid.category, discountPct: grid.discountPct },
    });
  }

  // Grille d'évaluation PAR DÉFAUT du comité de lecture (Ch. 7 §7.4-7.5).
  // Portée à la grille par défaut (genreId null) — on ne touche PAS aux grilles
  // propres à un type (même libellé possible avec un coefficient différent).
  for (const criterion of evaluationCriteria) {
    const existing = await prisma.evaluationCriterion.findFirst({ where: { label: criterion.label, genreId: null } });
    if (existing) {
      await prisma.evaluationCriterion.update({ where: { id: existing.id }, data: { coefficient: criterion.coefficient } });
    } else {
      await prisma.evaluationCriterion.create({ data: { label: criterion.label, coefficient: criterion.coefficient } });
    }
  }

  // Grilles d'évaluation PROPRES à certains types de manuscrits (demande
  // opérateur) : critères adaptés au genre. Semées UNE fois par domaine si celui-ci
  // n'a pas déjà sa grille ; entièrement ajustables dans « Domaines & collections ».
  const perTypeGrids: Record<string, { label: string; coefficient: number }[]> = {
    "Manuel scolaire ou pratique": [
      { label: "Conformité au programme / curriculum officiel", coefficient: 3 },
      { label: "Exactitude et rigueur des contenus", coefficient: 3 },
      { label: "Clarté pédagogique et progression des apprentissages", coefficient: 2 },
      { label: "Qualité et pertinence des exercices et activités", coefficient: 2 },
      { label: "Adaptation au niveau et au public scolaire visé", coefficient: 2 },
      { label: "Structure et repérage (sommaire, objectifs, index, corrigés)", coefficient: 1 },
      { label: "Illustrations, schémas et supports visuels", coefficient: 1 },
      { label: "Qualité de la langue et lisibilité", coefficient: 1 },
      { label: "Potentiel d'adoption / commercial", coefficient: 1 },
    ],
    "Poésie": [
      { label: "Adéquation avec la ligne éditoriale d'Éclosion Édition", coefficient: 2 },
      { label: "Force et originalité de la voix poétique", coefficient: 3 },
      { label: "Musicalité, rythme et travail de la langue", coefficient: 3 },
      { label: "Richesse des images et puissance évocatrice", coefficient: 2 },
      { label: "Cohérence et unité du recueil", coefficient: 1 },
      { label: "Émotion et portée universelle", coefficient: 1 },
      { label: "Potentiel commercial", coefficient: 1 },
    ],
    "Jeunesse": [
      { label: "Adéquation avec la ligne éditoriale d'Éclosion Édition", coefficient: 2 },
      { label: "Adaptation à l'âge et au public visé", coefficient: 3 },
      { label: "Qualité et intérêt du récit / de l'imaginaire", coefficient: 2 },
      { label: "Valeur éducative et messages véhiculés", coefficient: 2 },
      { label: "Illustrations et rapport texte-image", coefficient: 2 },
      { label: "Qualité de la langue et lisibilité", coefficient: 1 },
      { label: "Adéquation des contenus (absence de contenu inapproprié)", coefficient: 1 },
      { label: "Potentiel commercial", coefficient: 1 },
    ],
    "Théâtre": [
      { label: "Adéquation avec la ligne éditoriale d'Éclosion Édition", coefficient: 2 },
      { label: "Qualité dramaturgique (conflit, tension, structure)", coefficient: 3 },
      { label: "Qualité et vivacité des dialogues", coefficient: 3 },
      { label: "Consistance des personnages", coefficient: 2 },
      { label: "Jouabilité / faisabilité scénique", coefficient: 1 },
      { label: "Qualité de la langue", coefficient: 1 },
      { label: "Potentiel de représentation / commercial", coefficient: 1 },
    ],
    "Essai": [
      { label: "Adéquation avec la ligne éditoriale d'Éclosion Édition", coefficient: 2 },
      { label: "Rigueur et solidité de l'argumentation", coefficient: 3 },
      { label: "Originalité et pertinence de la thèse", coefficient: 3 },
      { label: "Qualité et fiabilité des sources et références", coefficient: 2 },
      { label: "Clarté et structure du propos", coefficient: 2 },
      { label: "Qualité de l'écriture", coefficient: 1 },
      { label: "Potentiel commercial", coefficient: 1 },
    ],
    "Sciences humaines & économie": [
      { label: "Adéquation avec la ligne éditoriale d'Éclosion Édition", coefficient: 2 },
      { label: "Rigueur scientifique et méthodologique", coefficient: 3 },
      { label: "Qualité et fiabilité des sources et de l'appareil critique", coefficient: 3 },
      { label: "Originalité et apport à la discipline", coefficient: 2 },
      { label: "Clarté et structure de la démonstration", coefficient: 2 },
      { label: "Actualité et pertinence du sujet", coefficient: 1 },
      { label: "Qualité de l'écriture et accessibilité", coefficient: 1 },
      { label: "Potentiel commercial / universitaire", coefficient: 1 },
    ],
    "Témoignage & biographie": [
      { label: "Adéquation avec la ligne éditoriale d'Éclosion Édition", coefficient: 2 },
      { label: "Authenticité et sincérité du témoignage", coefficient: 3 },
      { label: "Qualité narrative et intérêt du récit", coefficient: 2 },
      { label: "Portée humaine et universelle", coefficient: 2 },
      { label: "Points de vigilance (véracité, diffamation, vie privée)", coefficient: 2 },
      { label: "Qualité de la langue", coefficient: 1 },
      { label: "Potentiel commercial", coefficient: 1 },
    ],
    "Conte & légende": [
      { label: "Adéquation avec la ligne éditoriale d'Éclosion Édition", coefficient: 2 },
      { label: "Ancrage culturel et fidélité à la tradition", coefficient: 3 },
      { label: "Qualité de l'oralité et du souffle narratif", coefficient: 2 },
      { label: "Portée universelle et morale", coefficient: 2 },
      { label: "Qualité de la langue et accessibilité", coefficient: 1 },
      { label: "Illustrations / supports (le cas échéant)", coefficient: 1 },
      { label: "Potentiel commercial", coefficient: 1 },
    ],
  };
  for (const [genreLabel, grid] of Object.entries(perTypeGrids)) {
    const g = await prisma.genre.findFirst({ where: { label: genreLabel, deletedAt: null } });
    if (!g) continue;
    const already = await prisma.evaluationCriterion.count({ where: { genreId: g.id } });
    if (already === 0) {
      await prisma.evaluationCriterion.createMany({ data: grid.map((c) => ({ label: c.label, coefficient: c.coefficient, genreId: g.id })) });
    }
  }

  // Compte administrateur initial — mot de passe à changer dès la première connexion.
  const adminPassword = process.env.ADMIN_INITIAL_PASSWORD ?? "ChangeMoiImmediatement!";
  const passwordHash = await argon2.hash(adminPassword);
  const adminUser = await prisma.user.upsert({
    where: { username: "admin" },
    // Compte passe-partout : marqué protégé même sur une base déjà seedée.
    update: { isProtected: true },
    create: {
      username: "admin",
      email: "admin@eclospace.local",
      passwordHash,
      status: "active",
      isProtected: true,
    },
  });

  const existingAdminRole = await prisma.userRole.findFirst({
    where: { userId: adminUser.id, roleId: adminRoleId, revokedAt: null },
  });
  if (!existingAdminRole) {
    await prisma.userRole.create({ data: { userId: adminUser.id, roleId: adminRoleId } });
  }

  // Compte SYSTÈME « Eclospace » : expéditeur des messages « Quoi de neuf » dans
  // la messagerie interne. Ne se connecte jamais (mot de passe aléatoire jeté),
  // protégé, sans rôle ni pôle. Son nom d'usage s'affiche comme correspondant.
  await prisma.user.upsert({
    where: { username: SYSTEM_SENDER_USERNAME },
    update: { isProtected: true, status: "active" },
    create: {
      username: SYSTEM_SENDER_USERNAME,
      email: "systeme@eclospace.local",
      passwordHash: await argon2.hash(randomUUID()),
      status: "active",
      isProtected: true,
    },
  });

  // Compte SYSTÈME « SAGE Éditeur » : expéditeur des RAPPORTS ÉDITORIAUX dans la
  // messagerie (avancement des manuscrits, relances du circuit, point des retards
  // du DG — demande opérateur du 14/12/2026). Même profil que « Eclospace » : ne se
  // connecte jamais (mot de passe aléatoire jeté), protégé, sans rôle ni pôle.
  await prisma.user.upsert({
    where: { username: EDITORIAL_SENDER_USERNAME },
    update: { isProtected: true, status: "active" },
    create: {
      username: EDITORIAL_SENDER_USERNAME,
      email: "sage-editeur@eclospace.local",
      passwordHash: await argon2.hash(randomUUID()),
      status: "active",
      isProtected: true,
    },
  });

  // TVA (Ch. 18 §18.9) : au Cameroun, les livres sont exonérés — taux par défaut
  // à 0 %. Création seule (update vide) : un changement fait depuis l'écran
  // Finance n'est jamais écrasé lors d'un redéploiement.
  await prisma.taxRate.upsert({
    where: { country_productType: { country: "default", productType: "livre" } },
    update: {},
    create: { country: "default", productType: "livre", rate: 0 },
  });

  // ── Espace Auteur : compte auteur de démonstration (inc. 1) ────────────────
  // Fiche Partenaire (auteur) + compte externe relié + un ouvrage en cours de
  // correction, pour montrer le portail auteur. Idempotent (créé une seule fois).
  const demoAuthorEmail = "auteur.demo@eclospace.local";
  let demoPartner = await prisma.partner.findFirst({ where: { email: demoAuthorEmail } });
  if (!demoPartner) {
    demoPartner = await prisma.partner.create({
      data: { category: "auteur", firstName: "Amina", lastName: "Nkolo", penName: "Amina Nkolo", email: demoAuthorEmail },
    });
  }
  const demoAuthorExists = await prisma.user.findFirst({ where: { partnerId: demoPartner.id } });
  if (!demoAuthorExists) {
    await prisma.user.create({
      data: {
        username: "amina.auteur",
        email: demoAuthorEmail,
        passwordHash: await argon2.hash(process.env.DEMO_AUTHOR_PASSWORD ?? "AuteurDemo123!"),
        status: "active",
        accountType: "external",
        partnerId: demoPartner.id,
      },
    });
  }
  // Un ouvrage de démonstration, positionné en « Correction éditoriale ».
  const corrStatus = await prisma.workflowStatus.findUnique({ where: { code: "CORRECTION" } });
  if (corrStatus && !(await prisma.manuscript.findFirst({ where: { manuscriptNumber: "MS-DEMO-0001" } }))) {
    const demoMs = await prisma.manuscript.create({
      data: {
        manuscriptNumber: "MS-DEMO-0001",
        title: "Les Palmes du Dja",
        subtitle: "roman",
        language: "fr",
        origin: "soumission",
        statusId: corrStatus.id,
        ownerId: adminUser.id,
        receivedAt: new Date("2026-05-04"),
      },
    });
    await prisma.workContributor.create({ data: { manuscriptId: demoMs.id, partnerId: demoPartner.id, role: "author" } });
    // Quelques étapes franchies pour illustrer le fil d'avancement.
    for (const code of ["RECEPTION", "COMITE_LECTURE"]) {
      const st = await prisma.workflowStatus.findUnique({ where: { code } });
      if (st) {
        await prisma.manuscriptStep.create({
          data: { manuscriptId: demoMs.id, statusId: st.id, actualStart: new Date("2026-05-05"), actualEnd: new Date("2026-05-20"), validatedAt: new Date("2026-05-20") },
        });
      }
    }
    await prisma.manuscriptStep.create({ data: { manuscriptId: demoMs.id, statusId: corrStatus.id, actualStart: new Date("2026-06-01") } });
  }

  // ── Carnet d'imprimeurs pré-enregistrés (pôle Impression & fabrication) ─────
  // Imprimeurs/prestataires connus d'Éclosion, chargés d'avance pour être
  // sélectionnables sur les devis et bons de commande sans ressaisie. Chaque
  // fiche = Partenaire (catégorie « imprimeur ») + fiche Printer (spécialités,
  // conditions de paiement), comme l'ajout rapide du carnet. Idempotent : on ne
  // recrée pas un imprimeur déjà présent (repéré par son e-mail), et on complète
  // la fiche Printer si elle manquait. Les coordonnées restent modifiables dans
  // l'application ; ce pré-chargement ne fait que garantir leur présence.
  const seededPrinters: { name: string; city: string; phone: string; email: string; niu: string; rccm: string; bankAccount: string | null; specialties: string[]; paymentTerms: string }[] = [
    {
      name: "BILLY PRINT CONCEPT",
      city: "Yaoundé (Cradat, face au Centre commercial)",
      phone: "+237 697 43 75 76 / +237 680 98 97 93",
      email: "billydjeutane92@gmail.com",
      niu: "M102217703787F",
      rccm: "RC/YAE/2022B/3555",
      bankAccount: "CCA BANK — 0274311601, Code G 10029, Clé 13",
      specialties: ["Infographie", "Sérigraphie", "Édition", "Photocopie", "Communication"],
      paymentTerms: "70 % avant production, 30 % après production",
    },
    {
      name: "GLC Éditions (GLC SARL)",
      city: "Cité Verte, Yaoundé",
      phone: "+237 657 93 56 75 / +237 676 67 63 85",
      email: "editionsglc@gmail.com",
      niu: "M032517621437Y",
      rccm: "RC/YAO/2025/B/573",
      bankAccount: null,
      specialties: ["Impression d'ouvrages", "Édition"],
      paymentTerms: "Paiement en espèces (CASH)",
    },
  ];
  for (const p of seededPrinters) {
    let partner = await prisma.partner.findFirst({ where: { category: "imprimeur", email: p.email } });
    if (!partner) {
      partner = await prisma.partner.create({
        data: { category: "imprimeur", firstName: p.name, lastName: "", city: p.city, phone: p.phone, email: p.email, niu: p.niu, rccm: p.rccm, bankAccount: p.bankAccount },
      });
    } else if (partner.niu === null && partner.rccm === null) {
      // Complète les mentions légales si la fiche existait déjà sans elles.
      await prisma.partner.update({ where: { id: partner.id }, data: { niu: p.niu, rccm: p.rccm, bankAccount: p.bankAccount } });
    }
    const existingPrinter = await prisma.printer.findUnique({ where: { partnerId: partner.id } });
    if (!existingPrinter) {
      await prisma.printer.create({ data: { partnerId: partner.id, specialties: p.specialties, paymentTerms: p.paymentTerms } });
    }
  }

  // ── Centre de Communication Interne — Babillard d'annonces (évolution) ──────
  // RBAC strict (décision opérateur D-027, 01/09/2026) : tout le personnel
  // CONSULTE les annonces qui le ciblent (consultation, bornée à soi côté
  // serveur), mais l'ADMINISTRATION du babillard (créer, modifier, supprimer,
  // publier/dépublier, programmer, catégories, paramètres) est réservée à
  // TROIS profils seulement : DG, RH et l'Administrateur général. Tous les
  // autres rôles — Direction éditoriale et Finance INCLUS — sont en lecture
  // seule. L'administrateur général a déjà toutes les permissions (plus haut).
  for (const [roleCode] of roleByCode) {
    if (roleCode === "ADMIN_GENERAL") continue;
    await grant(roleCode, ["communication:consultation"]);
  }
  for (const publisher of ["DIR_GENERAL", "RESP_RH"]) {
    await grant(publisher, ["communication:saisie", "communication:administration"]);
  }
  // Retrait sur les bases déjà semées : Finance et Direction éditoriale avaient
  // reçu l'administration du babillard ; D-027 la leur retire (lecture seule).
  // N'affecte QUE le babillard (permissions `communication:*`) — leurs autres
  // droits métier (finance, éditorial, service auteurs…) sont intacts.
  for (const demoted of ["RESP_FINANCE", "DIR_EDITORIAL"]) {
    await revoke(demoted, ["communication:saisie", "communication:administration"]);
  }

  // ── Pôle Marketing, Communication & Distribution (D-031) : fiche marketing ──
  // Consultation ouverte aux profils qui suivent la mise en marché ; saisie pour
  // le marketing/communication, la direction éditoriale et le DG ;
  // administration (paramètres du pôle) pour le DG. L'administrateur général a
  // déjà toutes les permissions.
  for (const r of ["CHARGE_COMMUNICATION", "DIR_GENERAL", "DIR_EDITORIAL", "RESP_COMMERCIAL", "RESP_RH"]) {
    await grant(r, ["marketing:consultation"]);
  }
  for (const r of ["CHARGE_COMMUNICATION", "DIR_GENERAL", "DIR_EDITORIAL"]) {
    await grant(r, ["marketing:saisie"]);
  }
  await grant("DIR_GENERAL", ["marketing:validation", "marketing:administration"]);

  // Décision opérateur (18/12/2026, D-130 corrigée en D-131) : « l'infographe est
  // en même temps le MAQUETTISTE » — on donne au Maquettiste (pôle Maquette) la
  // même « cote » que l'infographe pour la CORRECTION DE COUVERTURE (désignation,
  // coche d'intégration, dépôt de la couverture intégrée/finale). Le Maquettiste
  // dispose DÉJÀ des permissions nécessaires (manuscripts:consultation +
  // production:consultation/saisie, cf. plus haut) ; l'ouverture passe surtout
  // par l'éligibilité de son département (MAQ) et la nav. Rien à régranter ici.

  // ── Espace Auteur : guichets Service Éducation / Service Client (inc. 2b) ────
  // Les messages des auteurs vers les services sont traités par les profils
  // transverses (communication, commercial, direction éditoriale et générale).
  for (const desk of ["CHARGE_COMMUNICATION", "RESP_COMMERCIAL", "DIR_EDITORIAL", "DIR_GENERAL"]) {
    await grant(desk, ["service_auteurs:consultation", "service_auteurs:saisie"]);
  }

  // Catégories d'annonces par défaut (référentiel extensible depuis l'écran).
  // Idempotent (upsert par code) ; la Direction peut en ajouter sans migration.
  const announcementCategories = [
    { code: "note_service", label: "Note de service", sortOrder: 10 },
    { code: "reunion", label: "Réunion", sortOrder: 20 },
    { code: "projet_editorial", label: "Nouveau projet éditorial", sortOrder: 30 },
    { code: "calendrier_production", label: "Calendrier de production", sortOrder: 40 },
    { code: "echeance", label: "Échéance importante", sortOrder: 50 },
    { code: "rh", label: "Annonce RH", sortOrder: 60 },
    { code: "felicitation", label: "Félicitations", sortOrder: 70 },
    { code: "anniversaire", label: "Anniversaire", sortOrder: 80 },
    { code: "arrivee_depart", label: "Arrivée / Départ", sortOrder: 90 },
    // Nouveautés & améliorations du logiciel, à annoncer aux utilisateurs des
    // pôles concernés (ciblage par département/pôle ou par rôle à la publication).
    { code: "nouveaute_logiciel", label: "Nouveauté du logiciel", sortOrder: 95 },
    { code: "info_generale", label: "Information générale", sortOrder: 100 },
  ];
  for (const cat of announcementCategories) {
    await prisma.announcementCategory.upsert({
      where: { code: cat.code },
      update: { label: cat.label, sortOrder: cat.sortOrder },
      create: cat,
    });
  }

  // « Quoi de neuf » — notes de version. Le DÉVELOPPEUR ajoute ici une entrée à
  // Services numériques à surveiller (module « Abonnements & paiements »), créés
  // une fois (idempotent par `key`) : l'administrateur renseigne ensuite URLs,
  // échéances et budgets. Aucun secret bancaire n'est stocké.
  // Chaque service a une PAGE DE PAIEMENT officielle (billingUrl) vers laquelle
  // le bouton « Accéder au paiement » renvoie. Important : le paiement se fait
  // TOUJOURS sur le site du fournisseur (avec la carte de l'administrateur) ;
  // Éclospace n'encaisse rien et ne stocke aucun secret.
  // - API (forfait à l'usage) → console Anthropic (paiement de l'API).
  // - Claude Code (abonnement) → compte Claude de l'administrateur (claude.ai).
  // - Scalingo → tableau de bord Scalingo.
  // `autoSource`/`autoCurrency` : lecture AUTOMATIQUE de la consommation (coût du
  // mois) depuis l'API du fournisseur. Aujourd'hui, seule l'API Anthropic est
  // branchée ("anthropic_cost", coût en USD). La clé d'administration n'est JAMAIS
  // en base : elle est lue dans le coffre à secrets de l'hébergeur (ANTHROPIC_ADMIN_KEY).
  const digitalServices = [
    { key: "api_ia", name: "API — Corrections éditoriales IA", description: "API d'IA pour les corrections éditoriales (BAT1, BAT2, assistance éditoriale).", kind: "usage_based" as const, billingUrl: "https://console.anthropic.com/settings/billing", billingLabel: "Accéder au paiement API", sortOrder: 10, staleUrls: [] as string[], autoSource: "anthropic_cost", autoCurrency: "USD" },
    { key: "claude_code", name: "Claude Code — Développement", description: "Développement et maintenance d'Eclospace.", kind: "subscription_monthly" as const, billingUrl: "https://claude.ai/settings/billing", billingLabel: "Accéder à la facturation", sortOrder: 20, staleUrls: ["https://console.anthropic.com/settings/billing"], autoSource: null as string | null, autoCurrency: null as string | null },
    { key: "scalingo", name: "Scalingo — Hébergement", description: "Application en ligne et infrastructure cloud.", kind: "subscription_monthly" as const, billingUrl: "https://dashboard.scalingo.com", billingLabel: "Accéder à Scalingo", sortOrder: 30, staleUrls: [] as string[], autoSource: null as string | null, autoCurrency: null as string | null },
  ];
  for (const s of digitalServices) {
    await prisma.digitalService.upsert({
      where: { key: s.key },
      update: {}, // on NE réécrit pas les réglages (échéances, budgets) saisis par l'admin
      create: { key: s.key, name: s.name, description: s.description, kind: s.kind, billingUrl: s.billingUrl, billingLabel: s.billingLabel, sortOrder: s.sortOrder, currency: s.autoCurrency ?? "FCFA", usageAutoSource: s.autoSource, createdBy: adminUser.id, updatedBy: adminUser.id },
    });
    // Renseigne la page de paiement officielle UNIQUEMENT si elle est encore
    // vide ou si elle porte un ancien lien par défaut (correction du lien erroné
    // de Claude Code, autrefois pointé vers la console API). On ne touche JAMAIS
    // une URL que l'administrateur a personnalisée lui-même.
    await prisma.digitalService.updateMany({
      where: { key: s.key, OR: [{ billingUrl: null }, { billingUrl: "" }, ...s.staleUrls.map((u) => ({ billingUrl: u }))] },
      data: { billingUrl: s.billingUrl },
    });
    // Active la lecture auto sur les services concernés si elle ne l'est pas déjà
    // (sans toucher aux autres réglages). La devise est passée à USD pour l'API
    // seulement si elle est restée sur la valeur par défaut (FCFA).
    if (s.autoSource) {
      await prisma.digitalService.updateMany({ where: { key: s.key, usageAutoSource: null }, data: { usageAutoSource: s.autoSource } });
      if (s.autoCurrency) await prisma.digitalService.updateMany({ where: { key: s.key, currency: "FCFA" }, data: { currency: s.autoCurrency } });
    }
  }

  // chaque mise à jour d'un pôle ; au déploiement suivant, les utilisateurs
  // concernés (par département/pôle, rôle, ou tous) reçoivent automatiquement un
  // message explicatif dans leur messagerie interne (la cloche). Idempotent :
  // `slug` unique + `dispatchedAt` garantissent UN seul envoi par note. On ne
  // touche PAS `dispatchedAt` au ré-upsert (ré-éditer le texte ne renvoie rien).
  // Ciblage : `permissionModules` = les modules dont l'ACCÈS rend concerné (une
  // personne reçoit la note si un de ses rôles actifs a un droit sur ce module) —
  // c'est le critère principal. `departmentCodes` reste un complément (« ou le
  // pôle concerné »). La Direction générale reçoit toujours toutes les notes.
  const releaseNotes: { slug: string; version: string; title: string; body: string; audienceAll?: boolean; permissionModules?: string[]; departmentCodes?: string[]; roleCodes?: string[] }[] = [
    {
      slug: "2026-12-rapport-relecture-plus-lisible-bloquants-dabord",
      version: "2026.12",
      title: "Nouveauté — Rapports de relecture plus lisibles : les points bloquants d'abord",
      body: "Les rapports de relecture produits par l'application se lisent désormais davantage comme un rapport d'éditeur : l'évaluation globale va droit à l'essentiel, les points BLOQUANTS (mots manquants, phrases inachevées, contresens) sont regroupés en tête (« À traiter en premier ») avec leur page, et les fautes qui reviennent partout sont présentées une seule fois comme motif à corriger globalement. Important : cette amélioration ne concerne que la lisibilité du texte de synthèse — le TABLEAU D'ANNOTATIONS reste COMPLET, aucune anomalie n'est retirée. À noter : actif après le prochain déploiement, sur les nouvelles relectures.",
      permissionModules: ["manuscripts", "production"],
      departmentCodes: ["DIRED", "DG", "INFOG", "MAQ", "CQ"],
    },
    {
      slug: "2026-12-deposer-rapport-relecture-claude-abonnement",
      version: "2026.12",
      title: "Nouveauté — Relire avec Claude (abonnement) puis déposer le rapport dans le circuit",
      body: "Vous pouvez désormais faire la relecture d'un manuscrit dans le chat Claude (qualité maximale, sans coût d'API) et déposer le rapport obtenu dans Eclospace : il devient une vraie relecture de l'ouvrage. Comment faire : à l'étape de correction, ouvrez « 🗂️ Relire avec Claude (abonnement) puis déposer le rapport ». Un bouton prépare la consigne (déjà écrite selon notre méthode : citer la phrase entière, vraie page, ne rien inventer, tableau à 8 colonnes) et ouvre le chat ; vous y joignez le manuscrit, lancez la relecture, puis revenez déposer le fichier obtenu (.docx de préférence). Ce rapport est alors enregistré comme une relecture terminée : le BAT2 le relit (suivi des corrections) et, si l'IA est configurée, les anomalies en sont extraites puis passées au garde-fou (chaque citation est vérifiée dans le manuscrit, la page est corrigée) avant d'alimenter votre panneau « Mes intégrations & corrections ». Autrement dit : même branchement que d'habitude, mais avec la qualité du chat. À noter : disponible après le prochain déploiement.",
      permissionModules: ["manuscripts", "production"],
      departmentCodes: ["DIRED", "DG", "INFOG", "MAQ", "CQ"],
    },
    {
      slug: "2026-12-rapport-relecture-colonne-numero-et-page-word",
      title: "Nouveauté — Rapports de relecture : numéros d'annotation lisibles et pages Word honnêtes",
      version: "2026.12",
      body: "Deux corrections sur les rapports de relecture produits par l'application. 1) La colonne « N° » du tableau d'annotations était trop étroite : au-delà de 99 annotations (100, 101…), les numéros se coupaient. Elle est maintenant assez large pour les grands rapports. 2) Les numéros de page pour un manuscrit Word (.docx). Un fichier Word ne contient pas ses pages « en dur » : Word les calcule à l'affichage. L'application les reconstruit, mais cette reconstruction peut se décaler d'une page. Désormais, pour un Word, le rapport écrit « page ≈ 7 (à confirmer) » au lieu d'un numéro présenté comme certain — et il cite toujours la phrase entière, que l'intégrateur retrouve en un instant (Ctrl+F). Pour un PDF, la page reste exacte. Mieux vaut une page honnêtement approximative qu'une page fausse. À noter : actif après le prochain déploiement, sur les nouvelles relectures.",
      permissionModules: ["manuscripts", "production"],
      departmentCodes: ["DIRED", "DG", "INFOG", "MAQ", "CQ"],
    },
    {
      slug: "2026-12-relecture-ia-zero-faute-inventee",
      version: "2026.12",
      title: "Nouveauté — Rapports de relecture : plus aucune faute ni page inventée",
      body: "Vous nous avez signalé qu'un rapport de correction pouvait signaler des fautes qui n'existaient PAS dans le manuscrit (par exemple un « commissariat du 10e » absent du texte) et leur donner un FAUX numéro de page. C'est corrigé en profondeur. Désormais, avant d'écrire le rapport, le système vérifie CHAQUE faute : il recherche la phrase citée, mot pour mot, dans le manuscrit (sans se laisser tromper par une apostrophe, un guillemet ou une majuscule). Si la phrase ne s'y trouve pas, la faute est automatiquement retirée — elle ne peut plus être inventée. Pour la page : quand le document a une pagination exploitable (PDF, ou Word avec ses sauts de page), c'est la VRAIE page de la phrase qui est indiquée ; sinon, le rapport écrit « (page à confirmer) » et cite la phrase entière, plutôt que d'afficher une page devinée. Cela vaut à la fois pour le rapport et pour la liste d'anomalies à valider. Le relecteur cite toujours la phrase complète : vous retrouvez l'endroit sans effort. À noter : cette amélioration s'applique aux nouvelles relectures lancées après le prochain déploiement.",
      permissionModules: ["manuscripts", "production"],
      departmentCodes: ["DIRED", "DG", "INFOG", "MAQ", "CQ"],
    },
    {
      slug: "2026-12-verrou-infographe-avant-correction",
      version: "2026.12",
      title: "Nouveauté — Impossible d'envoyer un ouvrage en correction sans infographe désigné",
      body: "Vous nous avez signalé que des ouvrages arrivaient en correction éditoriale avec « Infographe : non désigné ». C'est corrigé et verrouillé : le système refuse désormais de faire entrer un ouvrage en correction tant qu'aucun infographe de production n'a été désigné. Si vous essayez, un message clair le dit et vous demande de désigner l'infographe d'abord. Pour vous aider, aux étapes éditoriales (planification, correction), un encadré « Infographe de production non désigné » apparaît directement sur la fiche quand il manque : vous choisissez l'infographe et cliquez « Désigner » — l'ouvrage peut alors partir en correction. Cet encadré sert aussi à régulariser les ouvrages déjà en correction sans infographe. (Le verrou existait déjà à l'envoi en évaluation ; il couvre maintenant aussi l'entrée en correction.)",
      permissionModules: ["manuscripts", "production"],
      departmentCodes: ["DIRED", "DG", "INFOG", "MAQ", "CQ"],
    },
    {
      slug: "2026-12-dir-editorial-contrats-droits-auteur",
      version: "2026.12",
      title: "Nouveauté — Le Directeur éditorial gère désormais les contrats et les droits d'auteur",
      body: "Le Directeur éditorial peut maintenant établir et gérer les contrats (créer, compléter, valider) et traiter les droits d'auteur (consulter et saisir). Ces deux accès s'ajoutent dans l'espace juridique — et uniquement ces deux-là. La validation financière des droits d'auteur (l'intégration en comptabilité) reste, elle, du ressort de la Finance et de la Direction générale. Rappel pratique : pour qu'un compte en profite, il doit porter le rôle « Directeur éditorial » (à vérifier dans Administration des comptes).",
      permissionModules: ["contracts", "royalties"],
      departmentCodes: ["DIRED", "DG", "JURID"],
    },
    {
      slug: "2026-12-contrat-compte-auteur-valeurs-pre-remplies",
      version: "2026.12",
      title: "Nouveauté — Contrat « à compte d'auteur » : les valeurs maison se remplissent toutes seules",
      body: "Quand vous créez un contrat et que vous choisissez « À compte d'auteur » dans « Modèle économique », les conditions habituelles de la maison sont désormais DÉJÀ remplies : frais éditoriaux 375 000 FCFA, 1er tirage 200 exemplaires, fabrication 10 000 FCFA par exemplaire, prix de vente minimum 20 000 FCFA, part éditeur 10 % (logo) + 25 % (distribution si le stock est confié), durée 5 ans, territoire Cameroun. Vous ne modifiez que ce qui change pour cet auteur-là. Petit rappel important : le « 10 000 » est le COÛT de fabrication par exemplaire (200 × 10 000 = 2 000 000 FCFA le tirage), pas le prix de vente — le prix de vente minimum est bien 20 000 FCFA. Les exemplaires exempts (5 dépôt légal, 3 presse, 2 justificatifs) restent inscrits automatiquement au contrat.",
      permissionModules: ["contracts"],
      departmentCodes: ["DG", "JURID", "DIRED"],
    },
    {
      slug: "2026-12-consultation-scan-ouvrir-plein-ecran",
      version: "2026.12",
      title: "Nouveauté — Consulter un scan ou un PDF : l'aperçu ne se bloque plus, et un bouton « Ouvrir en plein écran »",
      body: "Vous nous avez signalé qu'en consultant une pièce (un PDF d'intérieur, une couverture…) la fenêtre affichait « Ce contenu est bloqué » ou une icône de fichier cassé, et qu'il fallait cliquer sur « Télécharger » pour vraiment voir le document. C'est corrigé. L'aperçu s'affiche maintenant directement dans l'application. Et pour que ça marche à coup sûr, surtout sur téléphone, nous avons ajouté un bouton doré « Ouvrir le document en plein écran » : si jamais l'aperçu ne s'affiche pas sur votre appareil, touchez ce bouton et le document s'ouvre en grand, sans que vous ayez à le télécharger. Les boutons « Télécharger » et « Fermer » restent là. À noter : cette correction sera active après le prochain déploiement de l'application.",
      permissionModules: ["bat"],
      departmentCodes: ["DG", "INFOG", "MAQ", "CQ", "DIRED"],
    },
    {
      slug: "2026-12-bat-contre-validation-dg-revue",
      version: "2026.12",
      title: "Nouveauté — BAT Final : un écran clair pour la contre-validation de la Direction générale",
      body: "Quand la Direction générale ouvre un BAT à contre-valider, elle voit maintenant tout dans l'ordre, sans avoir à descendre : d'abord les ALERTES en rouge (par exemple un fichier de couverture qui ne porte pas le même titre que l'intérieur, un point du contrôle qualité non coché, un scan manquant), puis CE QUI A ÉTÉ FAIT (fichiers déposés, contrôle qualité, BAT signé par l'auteur, 1re signature de l'infographe), puis les 3 pièces à regarder, chacune avec un bouton « Ouvrir » qui s'affiche dans l'application : intérieur, couverture, scan signé. Ensuite vient la décision : « Contre-valider » ou, nouveau, « Refuser et renvoyer à l'infographie » avec un commentaire obligatoire — la 1re signature est alors retirée, le bon à tirer signé annulé, et l'infographe reçoit le motif. Pour la CONTRACTUALISATION, la liste « Transmettre à » propose désormais le Responsable juridique, le Directeur éditorial et le Directeur général lui-même (« Moi-même »), avec tous les rôles de chaque personne. Petites corrections au passage : « 1re signature du BAT » (et non « de le BAT »), l'étape 3/3 s'appelle « Signé par l'auteur » (l'impression n'est autorisée qu'après la contre-validation), et les points facultatifs de la liste de contrôle sont maintenant marqués « facultatif ».",
      permissionModules: ["bat"],
      departmentCodes: ["DG", "JURID", "DIRED", "INFOG"],
    },
    {
      slug: "2026-12-dg-travaux-production-par-infographe",
      version: "2026.12",
      title: "Nouveauté — Direction générale : « Mes travaux de production » montre la charge de chaque infographe",
      body: "Pour la Direction générale, l'écran « Mes travaux de production » était vide (normal : le DG n'exécute pas la production). Désormais, quand le DG l'ouvre, il voit la LISTE des infographes / maquettistes, chacun avec un petit récapitulatif (en attente / en cours / livrés). Il touche un nom pour DÉPLIER le détail de sa charge, étape par étape (mêmes colonnes que la vue personnelle) — exactement ce que chaque personne voit de son côté. C'est une vue de supervision en LECTURE SEULE : pour valider un ouvrage (BAT Final, contractualisation…), le DG continue d'utiliser « Mes validations de production » dans le pôle Pilotage. Les infographes, eux, gardent leur tableau personnel inchangé.",
      departmentCodes: ["DG"],
    },
    {
      slug: "2026-12-bat-visualiseur-scan-integre",
      version: "2026.12",
      title: "Nouveauté — Consulter le BAT signé sans quitter la page (fenêtre avec zoom)",
      body: "Quand on cliquait sur « consulter » le scan du BAT signé, le fichier s'ouvrait dans un nouvel onglet et, sur téléphone, l'application semblait « se fermer » (elle se rechargeait au retour). Désormais, « consulter le scan signé » ouvre une FENÊTRE intégrée par-dessus la page : on voit le document, on peut ZOOMER / dézoomer (boutons + / − / Ajuster), le télécharger, puis cliquer « Fermer » — et on revient exactement où on était, sans rien perdre. Les PDF s'affichent en aperçu, les photos/images se zooment. La fenêtre se ferme aussi avec la touche Échap ou en cliquant à côté.",
      permissionModules: ["bat"],
      departmentCodes: ["INFOG", "MAQ", "CQ", "DIRED", "DG"],
    },
    {
      slug: "2026-12-bat-consulter-scan-signe-auteur",
      version: "2026.12",
      title: "Nouveauté — BAT Final : la Direction générale peut consulter le scan signé par l'auteur avant de contre-valider",
      body: "Le BAT Final se valide à deux : l'infographe dépose le fichier final, coche la liste de contrôle, dépose le SCAN du bon à tirer signé de la main de l'auteur et pose sa signature « bon pour impression » ; puis la Direction générale CONTRE-VALIDE pour autoriser l'impression. Jusqu'ici, une fois le BAT signé, le lien pour ouvrir le scan signé par l'auteur disparaissait — le DG ne pouvait pas le consulter au moment de contre-valider. C'est corrigé : dans le bloc « BAT Final et contrôle qualité », une ligne « ✒️ BAT signé par l'auteur — consulter le scan signé » reste visible tant que le bon à tirer existe. Le DG (et tout profil ayant accès au bon à tirer) peut donc ouvrir et vérifier le document signé avant d'autoriser l'impression, et l'infographe le retrouve aussi après avoir signé.",
      permissionModules: ["bat"],
      departmentCodes: ["INFOG", "MAQ", "CQ", "DIRED", "DG"],
    },
    {
      slug: "2026-12-production-date-heure-livraison",
      version: "2026.12",
      title: "Nouveauté — « Mes travaux de production » : la date ET l'heure de livraison s'affichent",
      body: "Dans « Mes travaux de production », un ouvrage « Livré » indiquait seulement l'état, sans dire QUAND. Désormais, chaque ouvrage livré affiche « Livré le 18/12/2026 à 21:12 » — la date et l'heure exactes où l'étape a été franchie. Pratique pour suivre précisément qui a livré quoi et quand.",
      permissionModules: ["production"],
      departmentCodes: ["MAQ", "INFOG", "CORR", "SECR", "CQ", "DIRED", "DG"],
    },
    {
      slug: "2026-12-notifications-ecran-toutes-affectations",
      version: "2026.12",
      title: "Nouveauté — Les dossiers confiés s'affichent sur l'écran (et le téléphone), plus seulement dans la cloche",
      body: "Jusqu'ici, certaines notifications importantes — un dossier confié à une étape (correction, réécriture, infographie…), un manuscrit qui arrive à votre pôle, une lecture assignée, une décision éditoriale à prendre, une arrivée dans votre équipe, une demande d'absence à valider — n'apparaissaient que dans la cloche de l'application : il fallait ouvrir l'app pour les voir. C'est corrigé : désormais ces notifications s'allument AUSSI à l'écran (pop-up + son au poste) ET partent en notification sur le téléphone, même application fermée — comme un message. Pour recevoir ces alertes sur votre téléphone, activez-les UNE fois : page « Annonces » → « Activer les notifications sur cet appareil » (sur iPhone, installez d'abord Eclospace sur l'écran d'accueil : Partager → Sur l'écran d'accueil).",
      audienceAll: true,
    },
    {
      slug: "2026-12-heure-de-depot",
      version: "2026.12",
      title: "Nouveauté — L'heure du dépôt s'affiche en plus de la date",
      body: "Sur les fichiers déposés dans le circuit de correction / production (rapports de correction, couverture intégrée BAT2, couverture corrigée finale, version intégrée / VCF, livrables reçus d'une étape…), on affichait seulement la date (« Transmis le 30/11/2026 »). Désormais l'HEURE est indiquée aussi : « Transmis le 30/11/2026 à 14:32 », « Déposé le … à … », « Renvoyé le … à … ». Plus précis pour savoir exactement quand un fichier a été remis. (L'heure affichée est celle de l'appareil qui consulte.)",
      permissionModules: ["production", "manuscripts"],
      departmentCodes: ["INFOG", "MAQ", "CORR", "DIRED", "SECR", "CQ", "DG"],
    },
    {
      slug: "2026-12-integration-etat-clair",
      version: "2026.12",
      title: "Nouveauté — Corrections à intégrer : on voit mieux ce qui est DÉJÀ fait",
      body: "Petit confort demandé par la Production. Sur l'écran « Mes intégrations de correction », une correction déjà cochée gardait quand même ses boutons « Intégrée / À revoir / Non applicable » — du coup on recliquait « Intégrée » et « rien ne bougeait » (c'était déjà intégré !), d'où l'impression que « ça reste figé ». Désormais, dès qu'une correction est traitée, les boutons laissent place à un état clair : « ✅ Déjà intégrée — rien d'autre à cocher ici » (ou « ↩️ Renvoyée au correcteur », « 🚫 Écartée »). Un petit bouton « Modifier » permet de revenir en arrière si besoin. Rappel utile : quand une couverture affiche « X/X faites ✅ », il ne reste plus à cocher — l'étape suivante est de DÉPOSER le fichier final (couverture corrigée finale) puis de cliquer « Clore mon intégration ».",
      permissionModules: ["production", "manuscripts"],
      departmentCodes: ["INFOG", "MAQ", "CORR", "DIRED", "SECR", "CQ", "DG"],
    },
    {
      slug: "2026-12-maquettiste-integre-couverture",
      version: "2026.12",
      title: "Nouveauté — Couverture : le maquettiste peut intégrer les corrections, comme l'infographe",
      body: "Chez nous, l'infographe est souvent aussi le maquettiste (mise en page). Jusqu'ici, seul un membre du département Infographie pouvait être désigné pour intégrer la correction d'une couverture et cocher « Intégrée ». Désormais, le Maquettiste (pôle Maquette / mise en page) a exactement la même possibilité : il apparaît dans la liste des personnes que l'on peut désigner comme intégrateur de couverture, il retrouve l'ouvrage dans « Mes intégrations de correction », il coche les corrections et dépose la couverture intégrée puis la couverture finale — tout comme l'infographe. Important : rien n'est ouvert à tout le service. On reste protégé ouvrage par ouvrage — seule la personne désignée sur un ouvrage peut toucher sa couverture.",
      permissionModules: ["production", "manuscripts"],
      departmentCodes: ["INFOG", "MAQ", "DIRED", "DG"],
    },
    {
      slug: "2026-12-integration-couverture-figee",
      version: "2026.12",
      title: "Nouveauté — Corrections de couverture : le bouton « Intégrée » ne reste plus bloqué",
      body: "Correctif signalé par la Production. En intégrant les corrections d'une COUVERTURE, l'infographe cochait « ✔️ Intégrée » et « rien ne se passait » : la correction restait « à intégrer » et, du coup, impossible de déposer les fichiers finaux. En cause : l'ouvrage était bien proposé à l'infographe dans « Mes intégrations », mais le serveur n'acceptait la coche QUE de l'infographe formellement « désigné » pour la couverture — si quelqu'un d'autre avait été désigné, le responsable de l'étape Infographie était refusé en silence. C'est réglé : peut maintenant cocher l'intégration de la couverture AUSSI BIEN l'infographe désigné QUE le responsable de l'étape Infographie (exactement les personnes à qui l'ouvrage est proposé). Et si une coche est refusée pour une autre raison, le message d'erreur s'affiche désormais juste sous le bouton cliqué (plus seulement en haut de l'écran), pour qu'on comprenne tout de suite au lieu de croire que « c'est figé ».",
      permissionModules: ["production", "manuscripts"],
      departmentCodes: ["INFOG", "MAQ", "CORR", "DIRED", "SECR", "CQ", "DG"],
    },
    {
      slug: "2026-12-courrier-aide-ecrire-rh",
      version: "2026.12",
      title: "Nouveauté — Courrier : bouton « Aide », et raccourci « Écrire à la RH » pour la Direction générale",
      body: "Deux ajouts pratiques sur le courrier. (1) BOUTON « AIDE » : en haut à droite de l'écran Courrier, un bouton rouge « ? Aide » ouvre un mode d'emploi pas à pas (enregistrer un courrier arrivé, créer un départ, diffuser une note interne, affecter, déposer un scan, suivre l'état, relancer/clôturer/archiver, rechercher). Simple, en français, sans jargon. (2) « ÉCRIRE À LA RH » (réservé à la Direction générale, dans le pôle Pilotage) : le DG écrit un message court (objet, texte, priorité, pièce jointe facultative) ; le message part comme un courrier INTERNE officiel (numéro INT) directement au guichet RH, qui est notifié aussitôt. Le DG suit l'état en temps réel : Envoyé → Lu (dès que la RH ouvre) → Traité (quand la RH clôture), avec les dates. Tout passe par le module Courrier, rien en parallèle, et chaque envoi est tracé.",
      permissionModules: ["courrier"],
      departmentCodes: ["RH", "DG", "DIRED", "SECR", "FIN", "COM", "INFOG", "MAQ", "STOCK", "MKT", "JURID", "IMPR", "CQ"],
    },
    {
      slug: "2026-12-courrier-guichet-rh-pieces",
      version: "2026.12",
      title: "Nouveauté — Courrier : le guichet unique passe à la RH, et on dépose enfin les scans",
      body: "Deux changements importants sur le Service de courrier. (1) GUICHET UNIQUE = RH. C'est désormais la RH qui tient le bureau d'ordre : elle reçoit TOUT, enregistre (attribue les numéros officiels) et ventile vers les directions. Le Secrétariat éditorial, qui tenait ce rôle au départ, redevient un service ordinaire : il peut encore envoyer/recevoir SON courrier, mais il ne peut plus enregistrer ni administrer le registre (c'est verrouillé). La Direction générale garde l'accès complet ; chaque service ne voit que SON courrier, pas celui des autres. (2) DÉPÔT DES SCANS. On peut maintenant joindre les documents scannés directement sur un courrier, dans son détail, section « Pièces jointes » : le scan du courrier ARRIVÉ, la copie du courrier au DÉPART, la DÉCHARGE/accusé signé (qui crée aussi la preuve de remise), ou une NOTE interne. Le texte des PDF est lu automatiquement pour la recherche. (3) Le DG retrouve aussi le Service de courrier dans « Pilotage » pour y écrire ses demandes, qui tombent au guichet RH.",
      permissionModules: ["courrier"],
      departmentCodes: ["RH", "SECR", "DG", "DIRED", "FIN", "COM", "INFOG", "MAQ", "STOCK", "MKT", "JURID", "IMPR", "CQ"],
    },
    {
      slug: "2026-12-courrier-lot4-ged",
      version: "2026.12",
      title: "Nouveauté — Courrier : recherche dans tout le texte et archivage (le module Courrier est complet)",
      body: "Le Service de courrier gagne sa GED (gestion électronique documentaire). RECHERCHE : un onglet « Recherche » retrouve un courrier par n'importe quel mot — de son numéro, son objet, son corps, son correspondant, ET du texte de ses pièces jointes. On tape un mot, on obtient la liste. La recherche respecte vos droits : un courrier confidentiel/secret n'apparaît jamais à quelqu'un qui n'y a pas accès. TEXTE DES PIÈCES : le texte des pièces jointes est indexé automatiquement quand c'est un PDF « texte » ou un fichier texte ; pour un scan image, on peut coller le texte (par exemple le résultat d'un OCR) pour le rendre lui aussi cherchable — l'OCR automatique des images n'est pas embarqué (choix d'économie). ARCHIVES : un onglet « Archives » liste les courriers archivés ; on archive un courrier une fois qu'il est clos, et le système indique, selon les durées de conservation que vous réglez, lesquels ont dépassé leur délai — à titre indicatif, car RIEN n'est jamais supprimé automatiquement. Avec ce « Lot 4 », le module Courrier est COMPLET : enregistrement et numérotation, ventilation, décharges, relances et escalades, validations configurables, communication interne, et maintenant recherche et archivage.",
      permissionModules: ["courrier"],
      departmentCodes: ["SECR", "DG", "DIRED", "FIN", "COM", "INFOG", "MAQ", "STOCK", "RH", "MKT", "JURID", "IMPR", "CQ"],
    },
    {
      slug: "2026-12-courrier-lot3-interne",
      version: "2026.12",
      title: "Nouveauté — Courrier : communication interne (notes de service, circulaires) avec accusés de lecture",
      body: "Le Service de courrier gère maintenant la COMMUNICATION INTERNE. On peut DIFFUSER une note de service, une circulaire, un bordereau de transmission ou une simple information à une ou plusieurs directions/personnes, en un clic (onglet « Courrier interne » → « Diffuser une note »). La note reçoit son numéro officiel (INT-AAAA-XXXX), on écrit son contenu directement dans l'application, et on peut fixer une date d'effet et une date limite. Des MODÈLES tout prêts (note de service, circulaire, transmission, lettre administrative, invitation, réponse…) pré-remplissent l'objet et le texte — il n'y a plus qu'à compléter les parties entre crochets ; la Direction générale peut personnaliser ces modèles dans « Paramètres ». Chaque destinataire reçoit une notification et peut ACCUSER CONSULTATION ou ACCUSER RÉCEPTION : on voit alors, sur la note, qui a lu/reçu et quand. Important : accuser une note ne vaut NI approbation NI validation — c'est seulement la preuve qu'elle a été portée à connaissance. Les notes confidentielles restent protégées : leur contenu n'est visible que des destinataires habilités. C'est le « Lot 3 ». Il ne reste que la GED avancée (recherche dans le texte des pièces scannées).",
      permissionModules: ["courrier"],
      departmentCodes: ["SECR", "DG", "DIRED", "FIN", "COM", "INFOG", "MAQ", "STOCK", "RH", "MKT", "JURID", "IMPR", "CQ"],
    },
    {
      slug: "2026-12-courrier-lot2-pilotage",
      version: "2026.12",
      title: "Nouveauté — Courrier : relances automatiques, prolongations, circuits de validation & tableau de bord",
      body: "Le Service de courrier passe au pilotage. CE QUI CHANGE : (1) RELANCES AUTOMATIQUES — un courrier confié avec une échéance déclenche tout seul des rappels (avant l'échéance, puis en cas de retard) à la personne responsable ; un retard qui s'éternise est ESCALADÉ à la Direction générale ; et un courrier expédié dont la décharge tarde fait l'objet d'une relance « décharge attendue ». Tout cela sans que personne n'ait à y penser. (2) PROLONGATION D'ÉCHÉANCE — on peut repousser l'échéance d'un courrier, mais seulement avec un MOTIF et par une personne habilitée ; l'échéance d'origine reste tracée. (3) CIRCUITS DE VALIDATION CONFIGURABLES — la Direction générale décide, dans « Paramètres », quelles validations/signatures sont exigées avant qu'un départ parte (selon le sens et la confidentialité). Tant qu'aucun circuit n'est défini, rien ne bloque. Si un circuit est posé, l'expédition est refusée tant que les validations manquent — et l'écran du courrier montre clairement ce qui reste à faire. (4) TABLEAU DE BORD & STATISTIQUES — un onglet « Statistiques » donne les volumes, les retards, les délais moyens, le taux traité dans les délais, les décharges en attente, les courriers sans responsable ou sans échéance, et les principaux correspondants ; exportable (chaque export est journalisé). (5) PARAMÈTRES — délais de relance, seuil d'escalade, délais de décharge et circuits se règlent depuis l'application. C'est le « Lot 2 ». Reste à venir : la communication interne (notes/circulaires) puis la GED avancée.",
      permissionModules: ["courrier"],
      departmentCodes: ["SECR", "DG", "DIRED", "FIN", "COM", "INFOG", "MAQ", "STOCK", "RH", "MKT", "JURID", "IMPR", "CQ"],
    },
    {
      slug: "2026-12-courrier-service-lot1-socle",
      version: "2026.12",
      title: "Nouveauté — Le Service de courrier (bureau d'ordre) ouvre : enregistrez, ventilez et tracez tout le courrier",
      body: "Un nouveau module « Courrier » arrive dans le menu. Il tient le bureau d'ordre de la maison, de bout en bout. CONCRÈTEMENT : toute direction peut INITIER un courrier (une arrivée reçue de l'extérieur, un départ à préparer, ou une demande de la Direction générale). Le Secrétariat l'ENREGISTRE officiellement et lui donne un NUMÉRO légal unique et définitif (ARR pour les arrivées, DEP pour les départs, INT pour l'interne) — deux enregistrements en même temps ne peuvent jamais tomber sur le même numéro. On VENTILE ensuite le courrier vers les directions : un seul responsable PRINCIPAL, plus des personnes « consultées » ou « informées », chacune avec sa consigne et son échéance. Chaque REMISE est horodatée (date + heure) avec le nom et la qualité de celui qui dépose ou retire — intérieur comme extérieur — et on conserve les DÉCHARGES (accusé d'arrivée, décharge de départ, récépissé, suivi transporteur), par scan ou simple enregistrement. Les courriers « Confidentiel » et « Secret » sont protégés au niveau du serveur : qui n'est pas habilité ne voit que la ligne de registre, jamais le contenu. S'ajoutent les DOSSIERS de correspondance (regrouper les courriers d'une même affaire), le RÉPERTOIRE des correspondants, le REGISTRE chronologique imprimable/exportable, un tableau de bord, et les SUPPLÉANCES datées (seule la DG délègue son périmètre ; une délégation expire toute seule à sa date). C'est le « Lot 1 » (socle) : les priorités/relances automatiques, les circuits de signature configurables et la recherche plein texte arrivent ensuite.",
      permissionModules: ["courrier"],
      departmentCodes: ["SECR", "DG", "DIRED", "FIN", "COM", "INFOG", "MAQ", "STOCK", "RH", "MKT", "JURID", "IMPR", "CQ"],
    },
    {
      slug: "2026-12-production-compteur-par-etape-maquette",
      version: "2026.12",
      title: "Nouveauté — « Mes travaux de production » : chaque étape compte enfin ses livrés (fini le 0 à Maquette)",
      body: "Dans « Mes travaux de production », l'étape Maquette / Mise en page (et plus largement toute étape intermédiaire) affichait 0 en livrés, alors que des ouvrages y étaient bel et bien passés. La raison : on ne comptait un ouvrage qu'à sa DERNIÈRE étape franchie, donc une étape amont comme la Maquette était « avalée » par l'Infographie ou les Références. C'est corrigé : chaque ouvrage compte désormais en « livré » à CHAQUE étape qu'il a réellement franchie. Les compteurs se recalculent tout seuls, y compris pour tous les ouvrages déjà passés — rien à ressaisir.",
      permissionModules: ["production"],
      departmentCodes: ["MAQ", "INFOG", "CORR", "SECR", "CQ", "DIRED", "DG"],
    },
    {
      slug: "2026-12-facture-retenue-ir-bouton-zero",
      version: "2026.12",
      title: "Nouveauté — Facture : un bouton « 0 % » pour la retenue I.R.",
      body: "Au moment d'établir une facture, la retenue à la source I.R. propose maintenant un raccourci « 0 % » (aucune retenue), à côté des taux usuels 2,2 % / 5,5 % / 11 %. Un clic suffit pour indiquer qu'aucune retenue ne s'applique, sans avoir à effacer le champ à la main.",
      permissionModules: ["finance", "commercial"],
      departmentCodes: ["FIN", "COM", "DG"],
    },
    {
      slug: "2026-12-production-par-infographe-tracabilite",
      version: "2026.12",
      title: "Nouveauté — « Mes travaux de production » : chaque infographe ne voit QUE ses ouvrages ; les pôles qui traitent voient tout, avec « Reçu de… »",
      body: "Fini le mélange : dans « Mes travaux de production », chaque infographe/maquettiste ne voit désormais QUE les ouvrages qu'il a produits — de l'intégration de correction au BAT — et il les SUIT jusqu'au bout (Contractualisation, Impression) en LECTURE SEULE, sans jamais voir ceux de ses collègues. Les étapes de fin de chaîne arrivent chez le pôle qui les TRAITE, avec TOUT le lot et la traçabilité : Contractualisation → le Directeur éditorial (DG, RH, DAF aussi), Impression → le Responsable stock & magasin (DG, DAF ; RH en consultation). Chaque ligne précise « Reçu de [infographe] » pour savoir qui a envoyé l'ouvrage. Le pôle VOIT tout le lot, mais n'AGIT que sur les ouvrages qui LUI sont confiés nommément — les autres restent en consultation (« confié à … »), pour que deux personnes ne traitent pas le même dossier. La Direction générale garde l'accès complet (supervision). Ainsi, l'infographe Bibi voit SES livres, M1 voit LES SIENS, et l'éditeur comme le responsable stock voient l'ensemble à traiter avec l'origine de chaque dossier.",
      permissionModules: ["production", "contracts", "stock"],
      departmentCodes: ["INFOG", "MAQ", "DIRED", "STOCK", "FIN", "DG"],
    },
    {
      slug: "2026-12-notifications-logo-eclosion-charte",
      version: "2026.12",
      title: "Nouveauté — Les alertes reçues par e-mail portent le logo Éclosion et la charte or/noir",
      body: "Les e-mails d'alerte (relances, factures à valider, échéances…) arrivent maintenant avec le LOGO Éclosion dans l'en-tête et aux couleurs officielles de la maison (or et noir « Noir souverain »), au lieu de l'ancien bleu. Et sur le téléphone, la notification push (si elle est activée) s'affiche au nom de « Eclospace » avec son logo. Rappel important : pour recevoir les alertes DIRECTEMENT sur l'écran du téléphone, avec le logo, même application fermée, il faut ACTIVER les notifications push (Messagerie → « 🔔 Activer sur ce téléphone ») — sinon elles arrivent par e-mail, et c'est alors votre application de messagerie (Gmail…) qui choisit l'icône affichée sur l'écran de verrouillage, pas Eclospace.",
      audienceAll: true,
    },
    {
      slug: "2026-12-relances-sage-editeur-point-dg-par-pole",
      version: "2026.12",
      title: "Nouveauté — Les rappels du circuit arrivent au nom de « SAGE Éditeur », plus clairs, et le point du DG est par pôle",
      body: "Les relances automatiques du circuit éditorial (étapes à l'échéance ou en retard, « c'est à vous » de la correction, tâches en retard) sont désormais envoyées dans la messagerie au nom de « SAGE Éditeur » — et non plus « Eclospace », qui reste réservé aux nouveautés comme celle-ci. Les messages sont aussi plus explicites : ils disent l'ouvrage concerné, depuis combien de jours vous êtes attendu, et EXACTEMENT ce qu'il faut faire (ex. « intégrer les corrections et déposer la version intégrée »). Enfin, le « Point des retards » de la Direction générale est maintenant REGROUPÉ PAR PÔLE (Correction, Infographie, Maquette, Finances…), avec pour chaque ligne l'ouvrage, ce qui est attendu et le responsable — fini la longue liste en vrac. Rappel : pour recevoir ces alertes sur votre téléphone même application fermée, activez les notifications (Messagerie → « 🔔 Activer sur ce téléphone »).",
      audienceAll: true,
    },
    {
      slug: "2026-12-erreurs-ia-messages-sobres",
      version: "2026.12",
      title: "Nouveauté — Fini les gros messages rouges : les incidents de l'IA s'affichent en une phrase claire",
      body: "Quand le crédit de l'IA est épuisé (ou que le service est momentanément surchargé), Eclospace affichait la réponse technique brute en rouge, en anglais et avec du code, et chaque nouvel essai ajoutait une ligne dans l'historique. C'est fini : vous voyez maintenant une petite ligne discrète, par exemple « 💳 Crédit API insuffisant — renouvelez le crédit, puis relancez » ou « ⓘ Service momentanément surchargé — réessayez dans quelques minutes ». Dans l'historique des relectures (cycle de correction), les échecs identiques qui se suivent sont REGROUPÉS en une seule ligne (« +3 tentatives identiques regroupées »). Valable pour SAGE, SAGE Éditeur et les relectures, y compris pour les anciens messages.",
      permissionModules: ["manuscripts", "tasks", "direction"],
      departmentCodes: ["CORR", "DIRED", "INFOG", "SECR", "COMLEC", "DG"],
    },
    {
      slug: "2026-12-sage-documents-longs-jusqu-au-bout",
      version: "2026.12",
      title: "Nouveauté — SAGE et SAGE Éditeur rédigent les longs documents jusqu'au bout (conférence, exposé, rapport, traduction)",
      body: "Quand vous demandiez à SAGE un long document (une conférence, un exposé, un rapport détaillé) ou à SAGE Éditeur une longue traduction ou une note de lecture, la rédaction « tournait » puis sortait coupée, voire vide au téléchargement. C'est corrigé. Explication simple : un long texte s'écrit en plusieurs morceaux ; la reprise du morceau suivant était refusée par les modèles récents, et l'échec passait inaperçu. Désormais : (1) la rédaction se poursuit morceau après morceau jusqu'à la conclusion ; (2) le texte s'affiche AU FUR ET À MESURE (« ✍️ SAGE poursuit la rédaction… N mots ») ; (3) ce qui est écrit est enregistré en continu — si le serveur redémarre, SAGE reprend là où il s'était arrêté au lieu de tout perdre, et la conversation n'est plus bloquée. Les boutons « Télécharger en PDF / Word » apparaissent quand le document est complet.",
      permissionModules: ["manuscripts", "direction"],
      departmentCodes: ["DIRED", "CORR", "SECR", "COMLEC", "DG"],
    },
    {
      slug: "2026-12-relances-automatiques-messagerie-circuit",
      version: "2026.12",
      title: "Nouveauté — Relances automatiques dans la messagerie : retards et « c'est à vous » dans le circuit éditorial",
      body: "Eclospace relance désormais tout seul, dans votre MESSAGERIE (expéditeur « Eclospace »), avec une notification sur le téléphone : • quand une étape dont vous êtes responsable arrive à échéance (3 jours avant, la veille) puis, si elle est en retard, tous les 2 jours jusqu'à ce qu'elle soit faite ; • dans la correction, dès qu'un livrable est déposé, la personne suivante reçoit « 📌 À vous » avec ce qu'elle doit faire (ex. : la 1re correction est déposée → l'éditeur intègre et dépose la version intégrée ; la version intégrée est déposée → le correcteur fait la 2e relecture ; même chose pour la couverture avec l'infographe), puis une relance tous les 3 jours tant que ce n'est pas fait ; • les tâches en retard sont relancées tous les 2 jours. La Direction générale reçoit chaque jour un « Point des retards ». Le système vérifie tout cela toutes les heures, même quand personne n'est connecté. Pour arrêter une relance : faites le travail (dépôt, validation) ou faites replanifier l'échéance.",
      audienceAll: true,
    },
    {
      slug: "2026-12-anomalies-texte-recuperation-automatique",
      version: "2026.12",
      title: "Nouveauté — Anomalies : celles du TEXTE s'affichent maintenant automatiquement, comme celles de la couverture",
      body: "Vous l'aviez remarqué : après une correction BAT1/BAT2, seules les anomalies de la COUVERTURE apparaissaient dans « Anomalies à traiter », pas celles du TEXTE — même si les deux rapports étaient bien déposés. C'est corrigé. Explication simple : le rapport du texte est long (des dizaines d'anomalies) ; quand il était converti en fiches d'un seul coup, la conversion dépassait la limite et ne donnait rien ; et si le serveur redémarrait pendant la fabrication du manuscrit corrigé, le texte du rapport n'était même pas gardé. Désormais : (1) le rapport est converti en fiches par MORCEAUX, sans rien perdre ; (2) le texte du rapport est enregistré dès qu'il est prêt ; (3) si une relecture terminée n'a pas encore ses fiches, Éclospace les récupère TOUT SEUL dès que vous ouvrez le panneau (message « ⏳ Récupération automatique en cours », la liste se met à jour toute seule en une à deux minutes). Pour les relectures déjà faites (comme ce matin), ouvrez simplement le panneau des anomalies : elles arrivent. Le bouton « 🔧 Récupérer les anomalies manquantes » reste disponible et dit maintenant clairement pourquoi, s'il ne trouve rien.",
      permissionModules: ["tasks", "manuscripts", "production"],
      departmentCodes: ["CORR", "DIRED", "INFOG", "MAQ", "CQ", "DG"],
    },
    {
      slug: "2026-12-catalogue-lot-latinitas-cemac-arrhegens",
      version: "2026.12",
      title: "Nouveauté — Catalogue : 5 ouvrages enrichis (résumés FR + EN) + couvertures",
      body: "Cinq ouvrages du 2e envoi « COUVERTURES & RESUMES 02 » reçoivent leur fiche complète, en français ET en anglais : « ARRHE-GENS » (Alain Ndouck, ouvrage dramatique, Collection Canari), les trois manuels scolaires de latin « Latinitas » — sous-cycle d'orientation (4e & 3e), sous-cycle d'observation (6e & 5e) et second cycle (2nde, 1re, Tle), coordonnés par Clovis Élisée Ottou Fouda — et l'essai « Comprendre le Règlement n° 02/18/CEMAC/UMAC/CM du 21 décembre 2018 » (Batuo John Ndah, Collection Source). IMPORTANT : quatre de ces ouvrages ÉTAIENT DÉJÀ au catalogue (les 3 manuels Latinitas et l'essai CEMAC) — on ne les a donc PAS recréés, on a seulement complété leur fiche (résumé FR + EN, auteur, ISBN officiel, prix, et titre corrigé « Latinitas » au lieu de « LATINISTAS »). Seul « ARRHE-GENS » était réellement nouveau. Pensez à déposer les COUVERTURES (bouton « 🖼️ Ajouter les couvertures » — un ZIP des 5 premières de couverture, prêt à téléverser, vous a été transmis).",
      permissionModules: ["communication"],
      departmentCodes: ["MKT", "COM", "DG"],
    },
    {
      slug: "2026-12-proforma-tva-choisie-saffiche",
      version: "2026.12",
      title: "Nouveauté — Proforma : la TVA que vous réglez s'affiche bien sur le document",
      body: "Sur un bon de commande, quand vous choisissez la TVA à l'écran (le sélecteur « TVA 0 % / 19,25 % » ou le champ libre), la facture PROFORMA (bouton « Proforma (PDF) ») reprend maintenant CE taux-là. Avant, la proforma affichait toujours « TVA 0 % » même si vous veniez de sélectionner 19,25 % — elle reprenait par erreur le taux du brouillon, pas celui que vous veniez de choisir. Désormais le taux, le montant de TVA et le Total TTC de la proforma correspondent exactement à ce qui est affiché à l'écran et à ce qui figurera sur la facture définitive. (Rappel : pour les livres, la TVA reste 0 % — c'est normal ; le 19,25 % concerne les prestations/articles taxables.)",
      permissionModules: ["finance", "commercial"],
      departmentCodes: ["FIN", "COM", "MKT", "DG"],
    },
    {
      slug: "2026-12-catalogue-partage-legende-par-titre",
      version: "2026.12",
      title: "Nouveauté — Catalogue : le résumé suit toujours l'ouvrage au partage (rattachement par le titre)",
      body: "Quand vous partagez un ouvrage du catalogue, sa carte emporte désormais le RÉSUMÉ, l'AUTEUR et l'ISBN officiel même si le livre avait déjà été saisi en production sous une fiche différente. Explication simple : pour certains nouveaux ouvrages, la fiche créée au moment de la saisie (référence « MS-… », ISBN encore provisoire) n'était pas la même que la fiche portant la légende ; du coup, en partageant, la carte sortait vide (« Auteur : — », ISBN provisoire, sans résumé). Désormais la légende retrouve l'ouvrage PAR SON TITRE et s'y pose automatiquement — le partage porte la légende complète. Concerne les derniers ouvrages ajoutés, dont « Les Mains dans le Cambouis » (Jean-Marie Mollo Olinga). Si un même titre apparaît EN DOUBLE dans le catalogue, signalez-le : on fusionne les deux fiches en une seule (l'opération est tracée et réversible).",
      permissionModules: ["communication"],
      departmentCodes: ["MKT", "COM", "DG"],
    },
    {
      slug: "2026-12-travaux-production-filtre-colonne",
      version: "2026.12",
      title: "Nouveauté — Mes travaux de production : cliquez un chiffre pour voir les ouvrages de cette colonne",
      body: "Dans « Mes travaux de production », les chiffres du tableau sont maintenant cliquables. Touchez le « 6 » de la colonne Total d'une étape : la liste des 6 ouvrages s'ouvre. Touchez plutôt le « 4 » d'« En cours », vous ne voyez QUE les 4 en cours ; le « 1 » de « Livrés », QUE le livré ; etc. Le chiffre choisi s'allume en or et un petit intitulé rappelle ce qui est affiché (ex. « 4 ouvrages · En cours »). Pour refermer, re-cliquez le même chiffre. Avant, cliquer une étape montrait tous les ouvrages mêlés sans préciser à quelle colonne ils correspondaient — désormais chaque colonne se déplie toute seule.",
      permissionModules: ["production"],
      departmentCodes: ["CORR", "MAQ", "INFOG", "SECR", "CQ", "DIRED", "FIN", "STOCK", "DG"],
    },
    {
      slug: "2026-12-travaux-production-chaine-complete-verrouillee",
      version: "2026.12",
      title: "Nouveauté — Mes travaux de production : la chaîne complète, visible de bout en bout",
      body: "« Mes travaux de production » montre désormais TOUTE la chaîne, pas seulement vos étapes : BAT Final, Contractualisation et Impression apparaissent pour tout le monde, de sorte qu'on suit le vrai parcours d'un ouvrage d'un bout à l'autre (ex. un livre dont le contrat est fait et qui est passé au BAT apparaît bien à l'Impression). Chaque étape reste VERROUILLÉE selon le rôle (🔒 « Consultation seule ») : seul le pôle responsable peut agir. Le bouton « Ouvrir » mène à la bonne rubrique — Contractualisation → « Contrats & droits d'auteur » (Directeur éditorial / DG) ; Impression → « Impression / Stock & magasin » (Responsable stock en priorité, DG, DAF). Avant, le tableau s'arrêtait à vos propres étapes, ce qui donnait l'impression qu'un ouvrage « restait » à une étape déjà franchie.",
      permissionModules: ["production"],
      departmentCodes: ["CORR", "MAQ", "INFOG", "SECR", "CQ", "DIRED", "FIN", "STOCK", "DG"],
    },
    {
      slug: "2026-12-travaux-production-fin-doublons-livres",
      version: "2026.12",
      title: "Nouveauté — Mes travaux de production : fin des doublons + « Livrés » visibles par étape",
      body: "Correction d'une incohérence signalée. Avant, un ouvrage pouvait apparaître à DEUX étapes en même temps : par exemple en « Infographie » ET dans « Mes intégrations & corrections » (quand il restait des corrections de couverture à intégrer). Désormais, tant que l'intégration de couverture n'est pas finie, l'ouvrage figure UNIQUEMENT dans « Mes intégrations & corrections » ; une fois l'intégration bouclée, il bascule en « Livré » à cette étape et poursuit son chemin. Et chaque étape affiche maintenant correctement Total = En attente + En cours + Livrés : les intégrations terminées comptent en « Livrés » (cliquez sur l'étape pour voir les titres livrés). Un ouvrage n'est donc plus « actif » à deux endroits à la fois ; son avancement se lit clairement d'une étape à l'autre.",
      permissionModules: ["production"],
      departmentCodes: ["CORR", "MAQ", "INFOG", "SECR", "CQ", "DIRED", "DG"],
    },
    {
      slug: "2026-12-catalogue-lot-roi-mbella-eleve-fatal",
      version: "2026.12",
      title: "Nouveauté — Catalogue : 5 ouvrages enrichis (résumés FR + EN) + couvertures",
      body: "Cinq ouvrages reçoivent leur fiche complète, en français ET en anglais, à partir des couvertures et résumés officiels transmis : « Le Roi Mbella ou la déchéance d'un tyran » (Samuel Eddy Mbog, Roman), « L'Autre Maison, l'épreuve silencieuse » (Hermine Dougwa Ngouoko, Roman), « Les Mains dans le Cambouis » (Jean-Marie Mollo Olinga, Essai, Collection Source), « Minkana mi Iton — Recueil de proverbes Eton » (Cdt Mvondo Charles) et « L'Élève fatal — Victime ou coupable ? » (Rosario Nga, Roman). Chaque fiche porte l'auteur, l'ISBN officiel, le genre et le résumé FR + EN. Pensez à déposer les COUVERTURES (bouton « 🖼️ Ajouter les couvertures » — un ZIP des 5 premières de couverture, prêt à téléverser, vous a été transmis).",
      permissionModules: ["communication"],
      departmentCodes: ["MKT", "COM", "DG"],
    },
    {
      slug: "2026-12-integration-couverture-cocher-avant-deposer",
      version: "2026.12",
      title: "Nouveauté — Intégration de couverture : cocher les corrections AVANT de déposer son retour",
      body: "Dans l'étape « intégration de correction » (branche couverture), l'infographe ne peut plus déposer son retour tant qu'il n'a pas coché les corrections du tour correspondant. Concrètement : le « Retour intégration infographie (couverture BAT2) » est bloqué tant que les corrections de la 1re correction de couverture (BAT1) ne sont pas toutes marquées « intégrée » (ou « non applicable » avec motif) ; de même, la « Couverture corrigée finale » est bloquée tant que la 2e correction de couverture (BAT2) n'est pas soldée. Un message clair renvoie vers « Mes intégrations & corrections ». Objectif : s'assurer que chaque correction a vraiment été intégrée avant le dépôt — plus d'oubli ni de rétro-pédalage. (Déposer le fichier ne coche pas les corrections : il faut les cocher une par une.)",
      permissionModules: ["production", "tasks"],
      departmentCodes: ["INFOG", "MAQ", "CORR", "CQ", "DIRED", "DG"],
    },
    {
      slug: "2026-12-bat-bloque-depot-avant-integration",
      version: "2026.12",
      title: "Nouveauté — BAT Final : on ne peut plus déposer le bon à tirer avant d'avoir coché les intégrations de correction",
      body: "Pour éviter de déposer puis de se retrouver coincé : à l'étape BAT Final, tant que les corrections (de texte ET de couverture, BAT1 comme BAT2) ne sont pas toutes « soldées » — c'est-à-dire cochées « intégrée » (ou « non applicable ») dans « Mes intégrations & corrections » — le dépôt et l'ouverture du bon à tirer sont BLOQUÉS. Un encadré explique quoi régler d'abord. ⚠️ Déposer le fichier de couverture corrigée ne suffit pas : il faut cocher chaque correction comme faite. Une fois tout coché, le dépôt du bon à tirer se débloque automatiquement. Objectif : zéro rétro-pédalage — on n'avance au bon à tirer qu'une fois les corrections vraiment intégrées.",
      permissionModules: ["bat", "production"],
      departmentCodes: ["INFOG", "CQ", "MAQ", "CORR", "DIRED", "DG"],
    },
    {
      slug: "2026-12-bat-message-amont-explicite",
      version: "2026.12",
      title: "Nouveauté — BAT Final : on vous dit enfin CE QUI manque pour ouvrir le bon à tirer",
      body: "Fini le message mystérieux « éléments amont manquants ». À l'étape BAT Final, tant que le bon à tirer ne peut pas être ouvert, un encadré liste désormais en CLAIR ce qu'il reste à préparer, avec l'endroit où agir : ISBN / dépôt légal / métadonnées (dont le Domaine via « Modifier la fiche »), fiche technique de fabrication (format, pages, papier, reliure), dos à recalculer, 1re de couverture conforme + droits renseignés, corrections de couverture à intégrer. Une fois ces éléments prêts, « Ouvrir le bon à tirer » devient possible. Et les 4 petits voyants « À faire avant de valider » sont désormais clairement indiqués comme automatiques (ils se cochent tout seuls au fil de votre travail — rien à cliquer dessus).",
      permissionModules: ["bat", "production"],
      departmentCodes: ["INFOG", "CQ", "MAQ", "DIRED", "DG"],
    },
    {
      slug: "2026-12-bat-depot-direct-dans-bon-a-tirer",
      version: "2026.12",
      title: "Nouveauté — BAT Final : déposer l'intérieur et la couverture directement dans le bon à tirer",
      body: "Fin d'un aller-retour pénible. Avant, pour « Ouvrir le bon à tirer », il fallait d'abord aller déposer l'intérieur et la couverture dans une AUTRE rubrique (« Documents de l'étape », plus haut), puis revenir — et si rien n'y était, un message rouge vous renvoyait ailleurs. Désormais, la fenêtre du bon à tirer a son propre bouton « ＋ Déposer un fichier » : vous déposez l'intérieur, puis la couverture, directement là ; ils apparaissent aussitôt dans les listes à choisir, et vous ouvrez le bon à tirer sans quitter la fenêtre. Plus simple et plus logique.",
      permissionModules: ["bat", "production"],
      departmentCodes: ["INFOG", "CQ", "MAQ", "DG"],
    },
    {
      slug: "2026-12-bat-infographe-depose-bon-a-tirer",
      version: "2026.12",
      title: "Nouveauté — BAT Final : l'infographe peut enfin déposer le bon à tirer",
      body: "Correction d'un blocage. À l'étape « BAT Final & contrôle qualité », l'infographe qui PRÉPARE le bon à tirer ne voyait pas la fenêtre de dépôt (intérieur + couverture + BAT signé par l'auteur) : seul le DG la voyait. C'est corrigé. Désormais l'infographe (droit BAT) peut déposer les fichiers dans « Documents de l'étape », ouvrir le bon à tirer, cocher la liste de contrôle, déposer le scan signé de l'auteur et poser la 1re signature — MÊME quand le dossier est « confié » au DG (c'est une étape à deux intervenants). Le DG ouvre ensuite pour vérifier que tout est conforme (fichiers + scan + liste) et pose la 2e signature, qui fait passer l'ouvrage en contractualisation. Chacun ne dépose que sur l'étape de son métier.",
      permissionModules: ["bat", "production"],
      departmentCodes: ["INFOG", "CQ", "MAQ", "DG"],
    },
    {
      slug: "2026-12-archivage-relancer-parcours-complet",
      version: "2026.12",
      title: "Nouveauté — Archivage : « Relancer le parcours complet » (le livre repasse par toutes les étapes)",
      body: "Un livre déjà publié qu'on intègre dans EcloSpace pour l'archiver doit, comme un manuscrit neuf, passer par TOUTES les étapes (mise en page comprise), chacune marquée. Un nouveau bouton « ♻️ Relancer le parcours complet » apparaît sur la fiche des ouvrages du fonds : il fait repartir le livre à l'inscription, puis il traverse vérification → … → correction → mise en page → références → infographie → BAT… — chaque étape apparaît alors chez la bonne personne (en cours / livré), comptée et cliquable. On désigne l'infographe dès le relancement. Pour la date de publication, deux cas clairs : soit l'ouvrage est « déjà publié » et on CONSERVE (ou saisit) sa vraie date — elle reste dans le système et fait foi ; soit c'est une « première publication » (pas encore paru) et on retire la date. Rappel : pour un NOUVEAU livre, utilisez simplement « Enregistrer un manuscrit » (il part déjà de l'inscription et traverse tout le circuit).",
      permissionModules: ["manuscripts", "production"],
      departmentCodes: ["SECR", "DIRED", "MAQ", "INFOG", "CQ", "DG"],
    },
    {
      slug: "2026-12-references-message-blocage-clair",
      version: "2026.12",
      title: "Nouveauté — Références/ISBN : le message de blocage dit enfin QUOI renseigner",
      body: "À l'étape « Attribution des références », quand la validation était refusée, le message affichait un code technique obscur (ex. « Complétude non atteinte : classification_affectee »). Désormais, chaque élément manquant est écrit en clair, avec l'endroit où agir : ISBN à attribuer, dépôt légal à créer, résumé + poids à renseigner, et surtout « Classification / Domaine : l'ouvrage n'a pas de domaine (genre) — ouvrez « Modifier la fiche », choisissez le Domaine (Roman, Essai, Témoignage & biographie…) puis enregistrez ». Astuce : beaucoup d'ouvrages du fonds n'ont pas encore de domaine ; c'est souvent LA seule chose qui bloque le passage à l'étape suivante.",
      permissionModules: ["production"],
      departmentCodes: ["SECR", "INFOG", "DIRED", "CQ", "DG"],
    },
    {
      slug: "2026-12-catalogue-nouveaux-ouvrages-toujours-presents",
      version: "2026.12",
      title: "Nouveauté — Catalogue : les nouveaux ouvrages sont toujours enregistrés (rapprochement des couvertures fiable)",
      body: "Correction technique utile au Marketing. Quand on ajoute un ouvrage NEUF avec sa légende, sa fiche est désormais garantie au catalogue même si l'import complet du soir n'a pas pu aboutir : l'ouvrage est créé automatiquement (titre, auteur, collection, genre, ISBN officiel, résumé FR + EN). Conséquence concrète : les 4 nouveaux ouvrages du dernier lot (« Les amis de l'inhumanité, suivi du clairaudient », « Les Étrangers », « Les Racines », « Le Glas ») apparaissent bien dans le catalogue et peuvent être RAPPROCHÉS de leur couverture (bouton « 🖼️ Ajouter les couvertures »). Avant, un ouvrage tout neuf pouvait manquer à l'appel tant que l'import complet n'avait pas réussi.",
      permissionModules: ["communication", "production"],
      departmentCodes: ["MKT", "COM", "INFOG", "DG"],
    },
    {
      slug: "2026-12-catalogue-lot-oeil-du-loup-glas-etrangers",
      version: "2026.12",
      title: "Nouveauté — Catalogue : 8 ouvrages enrichis (résumés FR + EN, caractéristiques)",
      body: "Huit ouvrages reçoivent leur fiche complète, en français ET en anglais, à partir des couvertures et résumés officiels transmis : « Un sourire apaise les larmes » (Vincent Siankam Njambou, Roman), « Itinéraire d'une débrouillarde devenue milliardaire » (Françoise Puene / Mamy Nyanga, Biographie, Collection Source), « Les amis de l'inhumanité, suivi du clairaudient » (Christian Mouandjo Ebongue, Roman, préface de James Elong Lobe), « Les Étrangers » (Larmahi Zamedjo, Théâtre), « Les Racines » (Djallo Minima, récit autobiographique et historique), « Le Glas » (Constance Koah, recueil de textes) et les deux tomes de « L'Œil du loup ? » (Simon Ahieton — Tome I : L'âme perdue, Tome II : L'espoir, chronique carcérale). Chaque fiche porte l'auteur, l'ISBN officiel, le genre et le résumé FR + EN. Vous pouvez toujours ajuster un résumé depuis la fiche. Pensez à déposer les COUVERTURES (bouton « 🖼️ Ajouter les couvertures » — un fichier ZIP de 8 images, prêt à téléverser, vous a été transmis).",
      permissionModules: ["communication"],
      departmentCodes: ["MKT", "COM", "DG"],
    },
    {
      slug: "2026-12-catalogue-lot-tourmente-vampires-antenne",
      version: "2026.12",
      title: "Nouveauté — Catalogue : 4 ouvrages enrichis (résumés FR + EN, caractéristiques)",
      body: "Quatre ouvrages reçoivent leur fiche complète, en français ET en anglais, à partir des couvertures et résumés officiels transmis : « Dans la tourmente… » (Aline Fomete, Roman, 3 500 FCFA), « Le bal des vampires — Vérités sur l'affaire Mu-Yenga » (Émile Kwegueng, récit sociopolitique), « L'Antenne de nos 30 ans » (ouvrage collectif, sous la direction de Rashel Malongo, 10 000 FCFA) et « Félonica, la femme de chez nous » (Solange Nsomo, déjà installée, confirmée). Chaque fiche porte l'auteur, l'ISBN officiel, le genre, le résumé FR et EN. Vous pouvez toujours ajuster un résumé depuis la fiche. Pensez à déposer les COUVERTURES (bouton « 🖼️ Ajouter les couvertures » — un fichier ZIP prêt à téléverser vous a été transmis).",
      permissionModules: ["communication"],
      departmentCodes: ["MKT", "COM", "DG"],
    },
    {
      slug: "2026-12-facture-nap-ligne-finale-tva-0",
      version: "2026.12",
      title: "Nouveauté — Factures : le N.A.P en ligne finale + bouton TVA « 0 % »",
      body: "Sur demande du DAF (M. Moustapha), deux ajustements sur les factures. 1) Le bloc des totaux se termine maintenant par le N.A.P (Net À Payer), bien en évidence : Montant H.T → TVA → (Retenue à la source I.R. si collecteur) → N.A.P. C'est le montant que le client verse réellement, et c'est lui qui est écrit en toutes lettres. 2) Un bouton « TVA 0 % » a été ajouté (à côté du « 19,25 % »), au moment d'établir la facture ET dans le brouillon, pour mettre la TVA à zéro en un clic (cas des livres, exonérés). Rappel du calcul (inchangé) : la retenue se calcule sur le HT ; N.A.P = HT − retenue ; sans retenue, N.A.P = Montant T.T.C. Pour vos factures sans TVA, N.A.P = HT − retenue comme avant.",
      permissionModules: ["finance"],
      departmentCodes: ["FIN", "DG"],
    },
    {
      slug: "2026-12-travaux-production-ordre-references-avant-infographie",
      version: "2026.12",
      title: "Nouveauté — « Mes travaux de production » : ISBN/références replacé avant l'infographie",
      body: "Petite correction d'affichage sur l'écran « Mes travaux de production ». Les étapes y étaient listées dans le mauvais ordre : « Infographie / Couverture » apparaissait AVANT « Références / ISBN / Dépôt légal ». C'est corrigé : l'ordre suit maintenant le vrai circuit de fabrication — Correction → Mise en page → Références / ISBN → Infographie / Couverture → BAT → Impression. C'est logique : l'ISBN (et son code-barres EAN-13) doit exister AVANT que l'infographe compose la 4e de couverture. Rien d'autre ne change : c'est seulement l'ordre d'affichage de cet écran qui est remis d'aplomb ; le déroulé réel des ouvrages, lui, était déjà correct.",
      permissionModules: ["production"],
      departmentCodes: ["CORR", "MAQ", "INFOG", "SECR", "CQ", "DIRED", "DG"],
    },
    {
      slug: "2026-12-catalogue-bozayeur-corrige-genres-document",
      version: "2026.12",
      title: "Nouveauté — Catalogue : fiche « Bozayeur » corrigée + genres alignés sur le document",
      body: "Deux corrections sur les ouvrages Canari transmis. 1) La fiche de « Bozayeur » était incomplète (genre « Poésie », auteur non renseigné, ISBN provisoire, pas de résumé, parution 2026) : la légende ne retrouvait pas la bonne fiche. C'est corrigé — elle se rattache désormais par la RÉFÉRENCE de la fiche (MS-2026-0093) et renseigne l'auteur (Arthur Bilounga), l'ISBN officiel 978-9956-0-7783-0, la parution 2022, le prix 2 500 FCFA, le genre et le résumé FR + EN. 2) Le GENRE des 5 ouvrages est aligné sur le document officiel : « Ouvrage de sensibilisation sociale » (au lieu de Roman / Recueil de nouvelles). Chaque fiche porte bien son résumé en français ET en anglais. Rappel : pensez à déposer les couvertures de Bozayeur et Paternité charnelle si ce n'est pas déjà fait.",
      permissionModules: ["communication"],
      departmentCodes: ["MKT", "COM", "DG"],
    },
    {
      slug: "2026-12-catalogue-victimes-resume-original-fr",
      version: "2026.12",
      title: "Nouveauté — Catalogue : « Victimes » a désormais son résumé français original",
      body: "Le résumé français de « Victimes » (Irène Maben) était jusqu'ici une traduction de l'anglais, faute d'avoir reçu l'original. Avec le document transmis, nous avons posé le VRAI texte de 4e de couverture en français. Le résumé anglais est inchangé, et si vous aviez déjà retouché ce résumé à la main depuis la fiche, votre version est conservée (le remplacement ne vise que l'ancienne traduction connue).",
      permissionModules: ["communication"],
      departmentCodes: ["MKT", "COM", "DG"],
    },
    {
      slug: "2026-12-catalogue-legendes-bozayeur-paternite",
      version: "2026.12",
      title: "Nouveauté — Catalogue : légendes de « Bozayeur » et « Paternité charnelle »",
      body: "Le catalogue s'enrichit de deux nouvelles fiches complètes (collection Canari) à partir des couvertures et résumés officiels transmis : « Paternité charnelle » (Zang Zang Elie Denis) et « Bozayeur » (Arthur Bilounga). Chacune reçoit son résumé FRANÇAIS et ANGLAIS, la collection « Canari », le genre (Roman), l'auteur de couverture et l'ISBN officiel (Bozayeur à 2 500 FCFA). Vous pouvez toujours ajuster un résumé directement depuis la fiche. Pensez à déposer la COUVERTURE de ces deux ouvrages (bouton « 🖼️ Ajouter les couvertures » du catalogue) : la 1re de couverture seule, nommée comme le titre, pour que la vignette s'affiche. Note : la fiche de « Bozayeur » se complète automatiquement si elle porte déjà l'ISBN 978-9956-0-7783-0 ; sinon signalez-le-moi.",
      permissionModules: ["communication"],
      departmentCodes: ["MKT", "COM", "DG"],
    },
    {
      slug: "2026-12-caisse-secondaire-suivi-solde",
      version: "2026.12",
      title: "Nouveauté — Caisse secondaire : suivez le solde en temps réel",
      body: "Nouveau dans le pôle Finance : une « Caisse secondaire » (petite caisse / régie d'avance). Quand la Direction générale approvisionne la caisse, vous l'enregistrez (bouton « + Approvisionnement ») ; chaque dépense se saisit de la même façon (« − Dépense ») — et le SOLDE se met à jour tout seul, affiché en gros en haut. Tout l'historique des mouvements est conservé (date, motif, qui a saisi, solde après chaque opération). Une dépense qui dépasserait le solde disponible est refusée avec un message clair. En cas d'erreur de saisie, un mouvement peut être annulé (avec motif) : il sort alors du solde, mais reste tracé. Qui peut faire quoi : la Finance saisit les mouvements, l'administration Finance peut annuler un mouvement, tout le pôle peut consulter le solde.",
      permissionModules: ["finance"],
      departmentCodes: ["FIN", "DG"],
    },
    {
      slug: "2026-12-facture-tva-a-l-etablissement",
      version: "2026.12",
      title: "Nouveauté — TVA 19,25 % réglable au moment d'établir la facture",
      body: "À la demande du DAF : vous pouvez maintenant appliquer la TVA directement au moment d'« Établir la facture », à côté de la retenue — un bouton « 19,25 % » (taux standard Cameroun) la met en un clic, et vous pouvez aussi saisir un autre taux. Plus besoin de rouvrir le brouillon : la TVA s'ajoute sur le HT (TVA = HT × 19,25 %) et le Total TTC se recalcule (TTC = HT × 1,1925). Le HT et les droits d'auteur (calculés sur le HT) ne changent pas, et la retenue (I.S) reste calculée sur le HT. Le bouton « 19,25 % » a aussi été ajouté dans le brouillon lui-même, et le bouton « Reprendre / Modifier » le brouillon est désormais accessible aussi à la Finance. Pour les livres (exonérés), laissez simplement la TVA à 0.",
      permissionModules: ["finance"],
      departmentCodes: ["FIN", "DG"],
    },
    {
      slug: "2026-12-facture-totaux-maquette-daf",
      version: "2026.12",
      title: "Nouveauté — Factures : présentation des totaux revue (maquette du DAF)",
      body: "Sur demande du DAF (M. Moustapha), le bloc des totaux de la facture imprimée reprend maintenant exactement sa maquette, dans cet ordre : Montant H.T → TVA (avec le taux, ex. 19,25 %) → I.S (la retenue à la source, taux affiché en décimal, ex. 0,055 pour 5,5 %) → N.A.P (Net À Payer = HT − I.S) → Montant T.T.C en ligne finale mise en valeur. Le montant en toutes lettres en bas de facture correspond désormais au Montant T.T.C (et non plus à la N.A.P). Aucun calcul n'a changé : la retenue reste calculée sur le HT et la N.A.P = HT − retenue, comme le DAF l'avait demandé ; c'est uniquement la mise en page qui a été alignée sur sa maquette. Pour une facture sans retenue, on voit simplement Montant H.T → TVA → Montant T.T.C.",
      permissionModules: ["finance"],
      departmentCodes: ["FIN", "DG"],
    },
    {
      slug: "2026-12-reste-a-payer-egal-nap",
      version: "2026.12",
      title: "Nouveauté — Factures avec retenue : le « reste à payer » = N.A.P",
      body: "Pour une facture qui porte une retenue à la source, le client ne vous verse que le N.A.P (net à payer) — il reverse l'IR directement à l'État. Le logiciel en tient compte désormais : le « reste à payer » (et l'encours client, les relances, les états de créances) se calcule sur le N.A.P, pas sur le montant brut. Conséquence : dès que le client règle son N.A.P, la facture passe « réglée » proprement, sans laisser traîner le montant de la retenue comme s'il restait dû. Rien à faire de votre côté.",
      permissionModules: ["finance"],
      departmentCodes: ["FIN", "DG"],
    },
    {
      slug: "2026-12-retenue-source-base-ht-taux-libre",
      version: "2026.12",
      title: "Nouveauté — Retenue à la source : calcul sur le HT, N.A.P = HT − IR, taux libre",
      body: "Ajustements demandés par le DAF sur la retenue à la source I.R. des factures : 1) l'IR se calcule désormais sur le montant HORS TAXE (HT), et non sur le TTC ; 2) le Net à payer = HT − IR ; 3) vous pouvez saisir LIBREMENT le taux (champ « Retenue I.R. % » où vous tapez la valeur voulue), avec des raccourcis 2,2 / 5,5 / 11 % pour aller vite. Le taux reste mémorisé par client. Pour vos factures de livres (sans TVA, HT = TTC) les montants sont identiques ; la différence compte dès qu'une facture porte de la TVA. La facture imprimée et l'export comptable suivent la même règle (IR sur HT, N.A.P = HT − IR).",
      permissionModules: ["finance"],
      departmentCodes: ["FIN", "DG"],
    },
    {
      slug: "2026-12-retenue-source-export-comptable",
      version: "2026.12",
      title: "Nouveauté — Retenue à la source dans l'export comptable",
      body: "Suite à la retenue à la source sur les factures : elle figure maintenant aussi dans l'export comptable (états finance), et plus seulement sur la facture imprimée. Pour une facture avec retenue, l'écriture de vente est scindée : le client ne doit que le N.A.P (compte clients), la retenue est portée en créance sur l'État (compte « précompte subi »), en contrepartie des ventes. Les numéros de compte restent indicatifs, à valider par le comptable comme le reste de l'export. Rien à faire de votre côté : l'export le reprend automatiquement.",
      permissionModules: ["finance"],
      departmentCodes: ["FIN", "DG"],
    },
    {
      slug: "2026-12-depot-legal-saisie-en-page-format-perso",
      version: "2026.12",
      title: "Nouveauté — Dépôt légal : saisie réparée (plus de blocage) + format personnalisé",
      body: "Correction à l'étape « ISBN, dépôt légal et métadonnées ». 1) Le bouton « + Nouvelle fiche » (dépôt légal) ne réagissait pas sur téléphone : il ouvrait de petites fenêtres du navigateur, souvent bloquées. Désormais la saisie se fait DANS la page, dans un formulaire clair (Pays · Organisme dépositaire · Nombre d'exemplaires), pré-rempli (Cameroun · Bibliothèque Nationale · 2) et modifiable. 2) Les MENTIONS ROUGES (« La liste de contrôle n'est pas complète », « Complétude non atteinte : depot_legal_prepare ») signifiaient simplement qu'AUCUNE fiche de dépôt légal n'était encore enregistrée — ce que le bouton bloqué empêchait de faire. Une fois la fiche enregistrée, le rouge disparaît et l'étape peut être validée. 3) Dans le simulateur de poids, le menu « Format » propose maintenant « Personnalisé » : on saisit la largeur et la hauteur en millimètres pour un format hors liste.",
      permissionModules: ["isbn", "manuscripts"],
      departmentCodes: ["SECR", "DIRED", "DG"],
    },
    {
      slug: "2026-12-retenue-memorisee-par-client",
      version: "2026.12",
      title: "Nouveauté — Retenue à la source : le taux est mémorisé par client",
      body: "Suite à la retenue à la source sur les factures : le taux choisi est désormais MÉMORISÉ pour le client. Quand vous établissez une facture, le sélecteur « Retenue I.R. » se pré-remplit tout seul avec le taux retenu la dernière fois pour ce client (ex. telle administration = toujours 2,2 %) — un repère « ✓ mémorisé pour ce client » l'indique. Vous pouvez toujours le modifier au cas par cas : le nouveau choix devient le taux mémorisé. Plus besoin de le ressaisir à chaque facture.",
      permissionModules: ["finance"],
      departmentCodes: ["FIN", "DG"],
    },
    {
      slug: "2026-12-facture-retenue-source-nap",
      version: "2026.12",
      title: "Nouveauté — Factures : retenue à la source I.R., N.A.P et montant en toutes lettres",
      body: "Sur demande du DAF, les factures peuvent désormais porter la RETENUE À LA SOURCE de l'impôt sur le revenu (précompte). À l'établissement de la facture (depuis une commande à facturer), un sélecteur « Retenue I.R. » permet de choisir le taux selon le client collecteur : Aucune, 2,2 %, 5,5 % ou 11 %. La facture imprimée affiche alors : Total TTC → Retenue à la source I.R. (taux) → N.A.P (Net À Payer = Total − retenue), suivi du montant NET en TOUTES LETTRES (« Arrêtée la présente facture à la somme de … francs CFA »). Pour un client non collecteur (particulier), on laisse « Aucune » et rien ne change. Le taux est figé sur la facture à l'émission (facture immuable).",
      permissionModules: ["finance"],
      departmentCodes: ["FIN", "DG"],
    },
    {
      slug: "2026-12-catalogue-fiches-a-completer",
      version: "2026.12",
      title: "Nouveauté — Catalogue : envoyer une « fiche à compléter » à remplir par un tiers",
      body: "Les listes de contrôle du catalogue deviennent des FORMULAIRES à compléter, à envoyer à quelqu'un pour qu'il fournisse les informations manquantes. Deux boutons : « 📋 Fiche à compléter (impression / PDF) » produit un document maison où, sous chaque ouvrage (déjà identifié : titre, auteur, référence, ISBN), figurent des lignes vides à remplir — pour les légendes : résumé FR, résumé EN, collection, genre, pages, ISBN officiel, nom d'auteur en couverture, prix, observations ; pour les couvertures : lien/source de la couverture, fournie (oui/non), observations. « ⬇ Télécharger à compléter (Excel/CSV) » donne le même contenu en tableau Excel, avec une colonne vide par information : la personne remplit les colonnes et vous renvoie le fichier. Vous n'avez plus qu'à reporter les réponses sur les fiches.",
      permissionModules: ["commercial", "manuscripts"],
      departmentCodes: ["MKT", "COM", "INFOG", "DIRED", "DG"],
    },
    {
      slug: "2026-12-catalogue-listes-imprimables",
      version: "2026.12",
      title: "Nouveauté — Catalogue : imprimer les listes « à compléter » en document maison",
      body: "Les deux listes de contrôle du catalogue (« Couvertures manquantes » et « Couverture OK, légende manquante ») ont maintenant un bouton « 🖨 Imprimer » à côté de l'export CSV. Il produit un vrai document maison aux couleurs Éclosion (en-tête, logo, date d'édition, total), avec les ouvrages groupés par catégorie — prêt à imprimer ou à enregistrer en PDF pour le partager ou le cocher à la main. Rien d'autre à faire : la liste imprimée reflète l'état du catalogue au moment où vous cliquez.",
      permissionModules: ["commercial", "manuscripts"],
      departmentCodes: ["MKT", "COM", "INFOG", "DIRED", "DG"],
    },
    {
      slug: "2026-12-catalogue-legendes-manquantes",
      version: "2026.12",
      title: "Nouveauté — Catalogue : la liste des ouvrages « à compléter » (couverture / légende)",
      body: "Sur la page Catalogue, deux listes de travail vous disent exactement ce qu'il reste à compléter. 1) « COUVERTURES MANQUANTES » (déjà présente) : tous les ouvrages du catalogue SANS couverture, groupés par catégorie, exportables en CSV. 2) NOUVEAU — « COUVERTURE OK, LÉGENDE MANQUANTE » : les ouvrages qui ont déjà une couverture mais pour lesquels la légende / les informations conformes (résumé bilingue, collection, genre, pages, ISBN, auteur d'affichage) ne sont pas encore renseignées — comme la mise à jour des 5 premières légendes. Chaque liste affiche le nombre, se déplie par catégorie et s'exporte en CSV (Titre · Auteur · Catégorie · Référence · ISBN · Année). But : savoir d'un coup d'œil quelles fiches aller compléter.",
      permissionModules: ["commercial", "manuscripts"],
      departmentCodes: ["MKT", "COM", "INFOG", "DIRED", "DG"],
    },
    {
      slug: "2026-11-cloturer-etape-depuis-reception",
      version: "2026.11",
      title: "Nouveauté — Clôturer l'étape réception directement depuis la carte",
      body: "Correction d'une incohérence signalée : à l'étape « Réception et mise en stock », une fois la réception, le contrôle qualité et la remise à l'auteur (ou l'entrée en stock) tous faits (✓), l'étape restait affichée « EN COURS » sans qu'on comprenne pourquoi. En réalité il manquait la validation finale de l'étape (pour la clôturer et passer à la suite), et ce bouton était loin de là où on venait de travailler. Désormais, dès que le travail est terminé, un encadré doré apparaît DANS la carte de réception : « ✓ terminé — il reste à clôturer l'étape », avec un bouton « Valider … » directement sous la main. Un clic clôture l'étape et passe à la suite. (Le panneau de validation habituel, plus haut sur la fiche, reste disponible aussi.)",
      permissionModules: ["stock", "manuscripts"],
      departmentCodes: ["STOCK", "FIN", "DIRED", "DG"],
    },
    {
      slug: "2026-11-cloture-production-et-compte-auteur",
      version: "2026.11",
      title: "Nouveauté — Clôture de production repositionnée + compte d'auteur sans « stock »",
      body: "Deux mises au point sur le parcours d'un ouvrage. 1) L'ÉTAPE « CLÔTURE DE PRODUCTION » est désormais à sa vraie place : JUSTE APRÈS l'impression (fin de fabrication, le dossier de production est clos), et non plus à la toute fin. Le « Suivi post-publication » redevient la dernière phase vivante du livre ; l'état tout à la fin s'appelle maintenant « Dossier clôturé » (fin de vie, ou manuscrit refusé). Le parcours lit : … impression → clôture de production → réception et mise en stock → commercialisation → vente → suivi post-publication → dossier clôturé. 2) COMPTE D'AUTEUR : partout où il était écrit « mise en stock » / « en stock », on lit désormais « remise à l'auteur » — car un ouvrage à compte d'auteur n'entre JAMAIS en stock (tous les exemplaires sont remis à l'auteur). Le bloc « Stock de l'ouvrage » n'apparaît plus pour ces ouvrages. Rien à ressaisir de votre côté.",
      permissionModules: ["manuscripts", "stock", "production"],
      audienceAll: true,
    },
    {
      slug: "2026-11-vie-du-livre-enrichie",
      version: "2026.11",
      title: "Nouveauté — « Vie du livre » s'enrichit : tirages, droits d'auteur et historique",
      body: "La rubrique « Vie du livre » (sur la fiche d'un ouvrage) va plus loin. Trois nouveautés : 1) TIRAGES & RÉIMPRESSIONS — la liste de chaque tirage (le tirage initial puis les réimpressions), avec la quantité, la date, l'imprimeur et le bon de commande. 2) DROITS D'AUTEUR — droits acquis, déjà versés et reste dû (en FCFA), plus le nombre de relevés, dès qu'un contrat de droits est rattaché à l'ouvrage. 3) HISTORIQUE — la chronologie de la vie du livre, du plus ancien au plus récent : parution, tirages, réceptions, entrées en stock, remises à l'auteur, première vente, relevés et paiements de droits. Tout est consolidé en temps réel à partir des données déjà saisies — rien de plus à renseigner.",
      permissionModules: ["stock", "commercial", "manuscripts", "royalties"],
      departmentCodes: ["STOCK", "COM", "MKT", "FIN", "DIRED", "DG"],
    },
    {
      slug: "2026-11-archivage-devient-cloture-de-production",
      version: "2026.11",
      title: "Nouveauté — L'étape « Archivage » s'appelle désormais « Clôture de production »",
      body: "Par souci de clarté, la dernière étape du parcours d'un ouvrage change de nom : « Archivage » devient « Clôture de production ». C'est le moment où l'on clôt le dossier de fabrication de l'ouvrage. Seul le libellé affiché change — tout le reste fonctionne exactement comme avant (même position dans le parcours, mêmes droits, mêmes dossiers, le scellé du dossier inchangé). Ce nouveau nom apparaît partout : fil des étapes, tableaux de bord, écrans de stock. Rien à faire de votre côté.",
      permissionModules: ["manuscripts"],
      audienceAll: true,
    },
    {
      slug: "2026-11-etapes-non-applicables",
      version: "2026.11",
      title: "Nouveauté — Déclarer une étape « non applicable » à un ouvrage (cas particuliers)",
      body: "Tous les ouvrages ne passent pas par toutes les étapes. Un ouvrage NUMÉRIQUE n'a pas de réception de stock ; un ouvrage DÉJÀ PARU repris au catalogue n'a pas de fabrication ; certains titres n'ont pas de commercialisation physique. Désormais, sur la fiche d'un ouvrage, une rubrique repliable « Étapes non applicables (cas particuliers) » permet à un responsable de déclarer une étape À VENIR comme « non applicable » à CET ouvrage, avec un motif obligatoire (ex. « ouvrage numérique », « déjà paru »). L'étape est alors SAUTÉE automatiquement : le parcours passe à la suivante sans blocage, et le voyant correspondant disparaît du fil des étapes. C'est RÉVERSIBLE à tout moment (bouton « Rétablir »). On ne peut déclarer non applicable qu'une étape encore à venir — jamais une étape déjà franchie ou en cours. Chaque décision est tracée (qui, quand, pourquoi) dans le journal d'audit.",
      permissionModules: ["manuscripts", "stock"],
      departmentCodes: ["STOCK", "DIRED", "DG"],
    },
    {
      slug: "2026-11-vie-du-livre-tableau-de-bord",
      version: "2026.11",
      title: "Nouveauté — « Vie du livre » : le tableau de bord d'exploitation de chaque ouvrage",
      body: "Sur la fiche d'un ouvrage entré en réception/mise en stock, une nouvelle rubrique repliable « Vie du livre » montre, en un coup d'œil, son parcours commercial de sa sortie à aujourd'hui : FABRICATION (nombre de tirages, exemplaires reçus, conformes, défectueux, remis à l'auteur), STOCK (vendable / déclassé / total), VENTES & DIFFUSION (vendus au point de vente et chiffre d'affaires, livrés sur commande, retours, exemplaires d'auteur), ainsi que l'ISBN, le modèle économique et le prix public (FCFA + €). Les données sont consolidées en temps réel à partir du stock, des ventes et des réceptions déjà saisis. C'est une première version : les réimpressions, le détail des droits d'auteur et l'historique événementiel viendront l'enrichir.",
      permissionModules: ["stock", "commercial", "manuscripts"],
      departmentCodes: ["STOCK", "COM", "MKT", "DIRED", "DG"],
    },
    {
      slug: "2026-11-compte-auteur-garde-le-suivi",
      version: "2026.11",
      title: "Nouveauté — Compte d'auteur : le suivi post-publication est conservé",
      body: "Précision du parcours à compte d'auteur. On masque toujours « Commercialisation » et « Vente et livraison » (la maison ne vend pas ces exemplaires, ils sont remis à l'auteur), MAIS on garde désormais « Suivi post-publication » : un ouvrage à compte d'auteur a lui aussi une vie après parution (réimpressions à la demande de l'auteur, remises, et bascule éventuelle en compte d'éditeur). Le parcours devient : réception → suivi post-publication → archivage.",
      permissionModules: ["manuscripts", "stock"],
      departmentCodes: ["STOCK", "DIRED", "DG"],
    },
    {
      slug: "2026-11-parcours-compte-auteur-vers-archivage",
      version: "2026.11",
      title: "Nouveauté — Compte d'auteur : le parcours va directement à l'archivage (plus de commercialisation)",
      body: "Pour un ouvrage à COMPTE D'AUTEUR, le parcours affiché est désormais cohérent avec sa logique : après la réception, le contrôle qualité et la remise à l'auteur, l'ouvrage passe DIRECTEMENT à l'archivage. Les voyants « Commercialisation », « Vente et livraison » et « Suivi post-publication » n'apparaissent plus (ils ne concernent que les ouvrages à compte d'éditeur ou à demi, que la maison commercialise). Le voyant « Entrée en stock » hérité (déjà fusionné dans « Réception et mise en stock ») n'apparaît plus non plus. Pour un compte d'éditeur ou à demi, rien ne change : tous les voyants restent affichés. Une étape réellement franchie dans le passé reste visible dans l'historique.",
      permissionModules: ["manuscripts", "stock"],
      departmentCodes: ["STOCK", "DIRED", "DG"],
    },
    {
      slug: "2026-11-reception-saisie-en-page-3-etapes",
      version: "2026.11",
      title: "Nouveauté — Réception : saisie directement dans la page, en 3 étapes claires",
      body: "La réception est maintenant simple et guidée, sans fenêtre surgissante. 1) ENREGISTRER LA RÉCEPTION : un champ « Quantité reçue » DANS la page (plus la petite fenêtre du navigateur qui, parfois, n'enregistrait rien) ; il rappelle « commandé / déjà reçu / reste » et gère les livraisons en plusieurs fois. 2) CONTRÔLE QUALITÉ : le bouton « Saisir le contrôle qualité » apparaît juste en dessous — verdict (conforme / avec réserves / non conforme), points vérifiés, et COMBIEN d'exemplaires sont conformes vs non conformes (les non conformes restent isolés, non vendables). 3) Selon le modèle de l'ouvrage : « ENTRER en stock » (compte d'éditeur / à demi) OU « REMETTRE à l'auteur » (compte d'auteur, pas de stock → archivage). L'étape à faire est encadrée en doré ; une étape terminée passe au vert avec une coche. Vous savez toujours quoi faire ensuite.",
      permissionModules: ["stock", "printing"],
      departmentCodes: ["STOCK", "FIN", "DG"],
    },
    {
      slug: "2026-11-reception-bon-de-commande-reparait-replie",
      version: "2026.11",
      title: "Nouveauté — Réception & stock : le bon de commande réapparaît (replié, jamais perdu)",
      body: "Correction à l'étape « Réception · contrôle qualité · mise en stock ». Pour un poste Stock & magasin, le bon de commande (avec ses prix) pouvait sembler avoir disparu — l'écran affichait « sans bon de commande » et un message rouge « printing:consultation requis ». En cause : le poste Stock n'avait pas le droit de LIRE le carnet d'imprimeurs et les devis, et ce refus faisait échouer tout le chargement, y compris le bon pourtant autorisé. C'est réparé : les postes Stock & magasin et DAF peuvent désormais consulter l'imprimeur, les devis et le bon à l'étape réception. Le bon de commande s'affiche à nouveau — présenté REPLIÉ (numéro, quantité, montant) et dépliable d'un toucher pour voir qui l'a établi et l'imprimer. Les données sont repliées pour alléger l'écran, mais ne disparaissent jamais.",
      permissionModules: ["stock", "printing"],
      departmentCodes: ["STOCK", "FIN", "DG"],
    },
    {
      slug: "2026-11-maj-prises-en-compte-bandeau-nouvelle-version",
      version: "2026.11",
      title: "Nouveauté — Les mises à jour sont prises en compte tout de suite",
      body: "Fini « la modification ne s'affiche pas » : l'application détecte désormais automatiquement quand une nouvelle version est en ligne. Dès qu'une mise à jour est déployée, un petit bandeau doré « Nouvelle version disponible — toucher pour mettre à jour » apparaît en haut de l'écran ; un seul appui recharge l'application avec la dernière version. Avant, l'application installée sur l'écran d'accueil pouvait garder une ancienne version en mémoire et il fallait la fermer complètement — ce n'est plus nécessaire. (Cette amélioration ne sera visible qu'après être passé une dernière fois sur la nouvelle version.)",
      audienceAll: true,
    },
    {
      slug: "2026-11-catalogue-partage-signature-eclospace",
      version: "2026.11",
      title: "Nouveauté — Partage catalogue : petite signature discrète « Partagé depuis Eclospace »",
      body: "Quand vous partagez un ouvrage (couverture + légende), une mention discrète « Partagé depuis Eclospace » (ou « Shared from Eclospace » en anglais) apparaît tout en bas, sous « L'Avenir du livre. ». Elle est volontairement effacée : en italique sur WhatsApp (un style plus léger que le texte), et en tout petit gris sur le PDF et l'impression. À noter : dans un message texte, la TAILLE de la police est imposée par l'application — l'italique est donc le moyen de la rendre plus discrète sans transformer la légende en image (le texte doit rester copiable). Elle n'apparaît pas dans l'affichage du catalogue.",
      permissionModules: ["communication"],
      departmentCodes: ["MKT", "COM", "DG"],
    },
    {
      slug: "2026-11-catalogue-prix-et-legendes-fiables",
      version: "2026.11",
      title: "Nouveauté — Catalogue : prix (FCFA + €) sur la fiche, et légendes qui s'installent à coup sûr",
      body: "La fiche catalogue (et donc le partage) affiche maintenant le PRIX en francs CFA ET en euros (ex. « 2 500 FCFA · 3,81 € » — l'euro est calculé automatiquement à la parité fixe). Le prix de « L'enfant bâtard » est fixé à 2 500 FCFA ; envoyez-moi les prix des autres ouvrages, je les ajoute. Par ailleurs, l'installation des légendes (auteur de couverture, collection « Canari », genre, ISBN avec tirets, résumé FR/EN, prix) est désormais FIABLE : elle est faite par un petit traitement dédié au déploiement, qui aboutit même quand la grosse mise à jour de données dépasse le temps imparti — c'est ce qui empêchait vos fiches de se compléter. Rappel : au partage, la couverture part avec toute la légende en une fois ; dans le catalogue, le résumé reste replié (masqué) tant qu'on ne le déroule pas.",
      permissionModules: ["communication"],
      departmentCodes: ["MKT", "COM", "DG"],
    },
    {
      slug: "2026-11-catalogue-fiche-auteur-couverture",
      version: "2026.11",
      title: "Nouveauté — Catalogue : la fiche affiche le nom de l'auteur tel qu'il est sur la couverture",
      body: "Petit ajustement de la fiche catalogue : l'auteur affiché (et partagé) est désormais le nom imprimé sur la COUVERTURE — le nom de plume quand il y en a un (par exemple « Tchebal Dafrik »). Le vrai nom éventuel reste enregistré dans le système pour les contrats et les droits d'auteur ; il n'est pas effacé, il n'apparaît simplement pas sur la fiche publique. Au passage, les légendes se rattachent maintenant à la bonne fiche même lorsqu'un ouvrage a été saisi deux fois (on repère l'ouvrage par son ISBN), pour que la collection « Canari », l'ISBN et le résumé s'affichent bien.",
      permissionModules: ["communication"],
      departmentCodes: ["MKT", "COM", "DG"],
    },
    {
      slug: "2026-11-catalogue-legende-bilingue-partage",
      version: "2026.11",
      title: "Nouveauté — Catalogue : partage bilingue (français / English) couverture + légende en texte libre",
      body: "Le catalogue des ouvrages gagne un vrai partage. Ouvrez un ouvrage : un sélecteur « Légende : Français / English » permet de basculer la langue. La fiche montre la collection, le genre, le nombre de pages, l'ISBN et le résumé — tout en français ou tout en anglais. Le bouton « Partager » envoie la COUVERTURE en image, suivie de la LÉGENDE en TEXTE LIBRE (sélectionnable et copiable, jamais figée dans une image) : propre, sans les symboles « ## » du copier-coller. Vous pouvez partager directement (couverture + texte), copier le texte, télécharger la couverture, envoyer sur WhatsApp, ou sortir un PDF / imprimer. Les cinq premières légendes transmises sont déjà installées (L'enfant bâtard, Ces vies que j'aurais vécues, Victimes, Félonica, J'étais une femme riche) ; les suivantes s'ajouteront de la même façon, et le pôle Marketing peut saisir ou compléter les résumés français et anglais directement depuis la fiche. (Partage réservé au pôle Marketing & distribution et à la Direction générale ; la saisie des résumés au pôle Marketing.)",
      permissionModules: ["communication"],
      departmentCodes: ["MKT", "COM", "DG"],
    },
    {
      slug: "2026-11-reception-separee-de-impression",
      version: "2026.11",
      title: "Nouveauté — Réception / mise en stock : une rubrique à part, enfin claire (plus de « devis / bons de commande » vides)",
      body: "On a remis de l'ordre à l'étape « Réception · contrôle qualité · mise en stock ». Avant, cette étape était collée à l'Impression : en l'ouvrant, vous tombiez sur « Devis reçus — aucun devis demandé » et « Bons de commande — aucun bon de commande », des blocs vides qui n'avaient rien à faire là et qui prêtaient à confusion. C'est corrigé : l'Impression (fiche technique, imprimeurs, devis, bons de commande) reste à SON étape, en amont ; la rubrique de réception ne montre plus que l'essentiel de VOTRE travail — le modèle économique de l'ouvrage, puis la réception des exemplaires, le contrôle qualité, et enfin l'entrée en stock (compte d'éditeur ou à demi) OU la remise à l'auteur (compte d'auteur, sans entrée en stock). Et quand vous cliquez sur « Ouvrir » depuis « Mon espace Stock & magasin », la fiche vous amène DIRECTEMENT sur cette rubrique (elle défile toute seule et s'entoure d'un liseré doré), sans avoir à chercher. Réservé au pôle Stock & magasin (DAF et Direction générale également).",
      permissionModules: ["stock"],
      departmentCodes: ["STOCK", "FIN", "DG"],
    },
    {
      slug: "2026-11-ouvrir-depuis-mon-espace-stock",
      version: "2026.11",
      title: "Nouveauté — « Mon espace Stock & magasin » : « Ouvrir » affiche enfin la réception / mise en stock",
      body: "Quand vous cliquez sur « Ouvrir » depuis « Mon espace Stock & magasin », la fiche de l'ouvrage s'ouvre désormais CENTRÉE sur votre travail : la rubrique « Impression · réception · mise en stock » est affichée d'emblée (plus besoin de la déplier, et elle était avant masquée dans une section repliée mal nommée). Vous y voyez directement le modèle économique de l'ouvrage, la réception des exemplaires, le contrôle qualité, puis — selon le cas — l'entrée en stock (compte d'éditeur ou à demi) OU la remise à l'auteur (compte d'auteur, pas d'entrée en stock). La vue centrée garde aussi l'échange de fichiers avec l'auteur et les documents de l'étape (dépôt de scans). Les autres rubriques (correction, contrats…) restent masquées pour alléger l'écran ; un bouton « Voir toute la fiche » les réaffiche à tout moment. Réservé au pôle Stock & magasin (DAF et Direction générale également).",
      permissionModules: ["stock"],
      departmentCodes: ["STOCK", "FIN", "DG"],
    },
    {
      slug: "2026-11-rapport-word-tableau-lisible",
      version: "2026.11",
      title: "Nouveauté — Rapport Word : le tableau d'annotations s'affiche enfin partout",
      body: "Correction d'un défaut d'affichage du rapport de relecture au format Word : le grand tableau des annotations (corrections) apparaissait VIDE ou masqué dans certaines visionneuses (téléphone, Google, LibreOffice), seul le lecteur Word complet y arrivait. En cause : le tableau n'avait pas de largeurs de colonnes « réelles » et sa largeur était écrite « 100 % », une valeur que ces lecteurs interprètent comme « zéro » — d'où le tableau invisible. C'est corrigé : chaque colonne reçoit désormais une vraie largeur (chiffrée), la mise en page est fixe, et la largeur du tableau est exprimée en unités valides. Le tableau d'annotations s'affiche maintenant rempli et lisible dans toutes les visionneuses, sur téléphone comme sur ordinateur, le texte revenant proprement à la ligne dans chaque case. Cette fiabilité s'applique à tous les tableaux des documents Word générés (rapports de relecture et d'évaluation, documents du Service éditorial).",
      permissionModules: ["manuscripts", "bat"],
      departmentCodes: ["CORR", "DIRED", "DG"],
    },
    {
      slug: "2026-11-compte-auteur-remise-pas-de-stock",
      version: "2026.11",
      title: "Nouveauté — Compte d'auteur : les exemplaires sont remis à l'auteur (pas d'entrée en stock)",
      body: "Les livres à COMPTE D'AUTEUR sont désormais bien gérés à l'étape « Réception et mise en stock ». Après impression, tous les exemplaires reviennent à l'auteur : on ne les fait donc PAS entrer dans le stock de l'éditeur. Concrètement, à la réception, vous choisissez le « Modèle économique » de l'ouvrage (compte d'éditeur / compte d'auteur / compte à demi). Pour un compte d'auteur, après le contrôle qualité, un bouton « Remettre les exemplaires à l'auteur » remplace l'entrée en stock ; l'ouvrage part ensuite directement à l'archivage (pas de commercialisation par l'éditeur). Le compte d'éditeur et le compte à demi continuent d'entrer en stock et d'être commercialisés normalement. Le passage d'un livre de compte d'auteur à compte d'éditeur est possible, mais il EXIGE un avenant au contrat, établi et validé : tant que l'avenant n'est pas actif, le livre reste en compte d'auteur. Cela permet aussi de « rattraper » proprement des livres édités hors Eclospace : on choisit leur modèle économique à la réception. Géré par le pôle Stock & magasin (DAF, Direction éditoriale et Direction générale également concernés).",
      permissionModules: ["stock", "contracts"],
      departmentCodes: ["STOCK", "FIN", "DIRED", "DG"],
    },
    {
      slug: "2026-11-lecture-gros-blocs-qualite-conversation",
      version: "2026.11",
      title: "Nouveauté — Relecture et évaluation : lecture « d'un seul tenant », au plus près de la conversation",
      body: "On a rapproché la qualité des rapports (relecture BAT1/BAT2 ET évaluation) de ce qu'on obtient en discutant directement avec l'assistant. Avant, pour analyser un manuscrit, le logiciel le découpait en petites tranches d'environ 7 pages, relues SÉPARÉMENT : cette perte de vue d'ensemble affaiblissait le résultat. Désormais, le manuscrit est lu en GROS BLOCS COHÉRENTS — la plupart des ouvrages (jusqu'à ~150 pages) sont lus EN ENTIER, d'un seul tenant, comme en conversation ; seuls les manuscrits très volumineux sont couverts en 2-3 grands blocs, jamais en dizaines de tranches. Le moteur bénéficie aussi d'une « réflexion approfondie » plus large avant de rédiger. Le numéro de chapitre reste exact (les titres sont lus dans le texte) et la couverture reste intégrale. Résultat attendu : des rapports plus fins, plus cohérents et plus proches du meilleur résultat. (Le modèle reste réglable dans Réglages → IA ; « Haut de gamme » recommandé pour la correction et l'évaluation.)",
      permissionModules: ["manuscripts", "bat", "comite_lecture"],
      departmentCodes: ["CORR", "DIRED", "DG"],
    },
    {
      slug: "2026-11-relecture-cesures-et-localisation",
      version: "2026.11",
      title: "Nouveauté — Relecture : fini les fausses « coupures de mot », et chaque correction indique la page et la phrase",
      body: "Deux améliorations du rapport de relecture, demandées après vérification sur un manuscrit réel. (1) FINI LES FAUSSES FAUTES DE CÉSURE : quand un livre est lu depuis un PDF, un mot coupé en fin de ligne (« his-[retour]toire », « négocia-[retour]tions ») était recollé en « his- toire » et signalé à tort comme une « coupure de mot injustifiée ». Désormais, ces mots sont automatiquement recollés à la lecture : le relecteur ne les voit plus et ne les signale plus. Les vrais mots composés (« politico-diplomatique », « Green-tree ») restent intacts. (2) LOCALISATION OBLIGATOIRE : chaque anomalie du tableau de corrections indique maintenant la PAGE (le vrai numéro, à défaut le chapitre) ET cite la PHRASE ENTIÈRE qui contient le mot — plus seulement le mot isolé — pour que la personne qui intègre les corrections retrouve le passage immédiatement. Principe maintenu : un artefact technique (césure, numéro isolé, appel de note) n'est jamais présenté comme une faute de l'auteur.",
      permissionModules: ["manuscripts", "bat"],
      departmentCodes: ["CORR", "DIRED", "DG"],
    },
    {
      slug: "2026-11-reception-directe-sans-bon",
      version: "2026.11",
      title: "Nouveauté — Réception et mise en stock : possible même sans bon de commande",
      body: "À l'étape « Réception et mise en stock », la procédure est désormais la même pour TOUS les ouvrages : d'abord la réception des exemplaires, puis le contrôle qualité (conforme / avec réserves / non conforme), puis l'entrée en stock des seuls exemplaires conformes. Avant, cette suite n'était possible que lorsqu'un bon de commande d'impression existait. Pour un livre déjà paru ou importé sans passer par l'impression (donc sans bon de commande), on voit maintenant un bloc « Réception et mise en stock — sans bon de commande » avec un bouton « Enregistrer une réception » : la réception, le contrôle qualité et l'entrée en stock se font exactement comme pour une fabrication normale. Le bloc « Ajouter au stock » (mise en stock directe) reste disponible mais devient un simple secours, placé après — à n'utiliser qu'en dépannage. Ainsi l'étape se lit toujours dans le bon ordre : réception → contrôle qualité → entrée en stock. Géré en priorité par le pôle Stock & magasin (DAF et Direction générale également habilités).",
      permissionModules: ["stock", "printing"],
      departmentCodes: ["STOCK", "FIN", "DG"],
    },
    {
      slug: "2026-11-relecture-lecture-fiable-sans-residus",
      version: "2026.11",
      title: "Nouveauté — Relecture : le texte lu est enfin propre (fini le code technique dans les rapports)",
      body: "Amélioration de fond du « moteur de lecture » des manuscrits. On a découvert que, pour certains fichiers Word (surtout ceux contenant des tableaux ou des mises en forme : tabulations, colonnes), le relecteur recevait un texte POLLUÉ par du code technique invisible à l'écran (des étiquettes de style Word du genre « <w:tab> », « <w:tcBorders> »…). Sur un manuscrit réel, près de 60 % de ce que lisait l'IA était en réalité ce code parasite — d'où les résidus et « balises » que vous voyiez parfois signalés à tort dans les rapports, et un risque de prendre un artefact technique pour une faute de l'auteur. C'est corrigé en profondeur : la lecture des fichiers Word passe désormais par un moteur éprouvé, le texte est entièrement nettoyé (plus aucune balise, tous les caractères spéciaux et accents correctement décodés, caractères invisibles retirés, mots jamais collés par une tabulation perdue), et ce nettoyage s'applique à TOUS les formats (Word, PDF, ODT, EPUB, texte). Résultat : l'IA lit exactement votre texte, et le rapport ne mentionne plus de résidus techniques. Principe retenu : une anomalie technique d'extraction ne doit jamais être présentée comme une faute de l'auteur.",
      permissionModules: ["manuscripts", "bat"],
      departmentCodes: ["CORR", "DIRED", "DG"],
    },
    {
      slug: "2026-11-relecture-decoupage-chapitres",
      version: "2026.11",
      title: "Nouveauté — Relecture : le rapport cite le bon chapitre et ne crie plus à la « phrase inachevée »",
      body: "Correction d'un défaut sérieux de la relecture (surtout au 2ᵉ passage, BAT2). Pour lire un gros manuscrit, le relecteur le découpe en morceaux ; or il coupait parfois EN PLEIN MILIEU d'une phrase et ne savait pas dans quel chapitre il se trouvait. Résultat : il signalait de fausses « phrases inachevées » (la phrase continuait en réalité dans le morceau suivant) et se trompait de numéro de chapitre (il disait « chapitre 12 » pour une phrase du chapitre 11). C'est corrigé : le découpage se fait maintenant sur de vraies frontières (fin de paragraphe ou de phrase, jamais au milieu d'un mot), ne mélange jamais deux chapitres, et chaque morceau porte son VRAI numéro de chapitre — le rapport localise donc les anomalies au bon endroit. Quand un morceau est la suite d'un chapitre, le relecteur est prévenu que le texte continue, il n'invente donc plus de « coupure ». Dernière sécurité : au BAT2, si la version intégrée après le 1ᵉʳ passage n'a pas été déposée, le rapport le dit clairement au lieu d'affirmer à tort que des corrections « ont été intégrées ».",
      permissionModules: ["manuscripts", "bat"],
      departmentCodes: ["CORR", "DIRED", "DG"],
    },
    {
      slug: "2026-11-mon-espace-stock-magasin",
      version: "2026.11",
      title: "Nouveauté — « Mon espace Stock & magasin » : vos tâches arrivent à vous",
      body: "Le pôle Stock & magasin a désormais son propre écran de tâches, « Mon espace Stock & magasin » (comme la Production et la Direction ont le leur). Il liste les ouvrages arrivés aux étapes que vous gérez en priorité : Impression (suivi du bon), Réception et mise en stock, et Commercialisation. Chaque ligne indique l'état (à traiter / en attente, avec le motif) et s'ouvre directement sur la fiche de l'ouvrage pour agir. Vous pouvez aussi désormais définir le prix public et clôturer la commercialisation. L'impression reste lancée par la Direction générale (vous préparez le bon).",
      permissionModules: ["stock"],
      departmentCodes: ["STOCK", "FIN", "DG"],
    },
    {
      slug: "2026-11-pv-reception",
      version: "2026.11",
      title: "Nouveauté — Procès-verbal de réception (imprimable / PDF)",
      body: "À l'étape « Réception et mise en stock », un bouton « PV de réception » permet d'éditer le procès-verbal officiel d'un bon de commande : il récapitule toutes les livraisons (quantité commandée, cumul reçu, reste), le contrôle qualité (conformes / non conformes), les réclamations, et les exemplaires entrés en stock — avec une zone de signatures (magasinier, responsable, imprimeur). Il s'imprime et se télécharge en PDF (transférable). Note : on n'ajoute pas d'« ordre de fabrication » séparé — le bon de commande joue déjà ce rôle.",
      permissionModules: ["stock", "printing"],
      departmentCodes: ["STOCK", "IMPR", "FIN", "DG"],
    },
    {
      slug: "2026-11-reception-mise-en-stock",
      version: "2026.11",
      title: "Nouveauté — Réception et mise en stock regroupées en une seule étape",
      body: "La fin de fabrication est maintenant UNE seule étape, « Réception et mise en stock », pilotée par le pôle Stock & magasin (la DAF et la Direction y ont aussi accès). Elle réunit trois opérations : (1) Réception — on enregistre ce que l'imprimeur a livré ; plusieurs livraisons successives sont possibles, le cumul est suivi et un dépassement du commandé est bloqué sauf régularisation ; (2) Contrôle qualité — on indique combien d'exemplaires sont conformes et combien ne le sont pas ; (3) Mise en stock — seuls les exemplaires CONFORMES entrent en stock commercial, les non conformes restent isolés (jamais vendus). Chaque opération garde son auteur, sa date et son historique. L'impression n'est considérée terminée qu'une fois les exemplaires réceptionnés, contrôlés et mis en stock.",
      permissionModules: ["stock", "printing"],
      departmentCodes: ["STOCK", "IMPR", "FIN", "DG"],
    },
    {
      slug: "2026-11-isbn-avant-couverture",
      version: "2026.11",
      title: "Nouveauté — L'ISBN est attribué plus tôt, avant la couverture",
      body: "Le circuit de production change d'ordre : l'attribution de l'ISBN passe JUSTE APRÈS la mise en page, AVANT l'infographie. Le nouvel enchaînement est : Mise en page → Attribution de l'ISBN → Infographie (intégration de l'ISBN et du code-barres dans la couverture) → Validation du BAT. Ainsi l'ISBN (et son code-barres) est disponible dès la conception de la couverture, pour l'imprimer sur la 4ᵉ de couverture. Rien ne change dans la façon d'attribuer un ISBN : on peut toujours en attribuer un nouveau, rattacher un ISBN déjà existant, et les doublons restent bloqués. Aucun ouvrage déjà enregistré n'est modifié.",
      permissionModules: ["manuscripts", "production", "isbn", "bat"],
      departmentCodes: ["MAQ", "INFOG", "SECR", "DIRED", "DG"],
    },
    {
      slug: "2026-11-bon-commande-fiche-technique-tableau",
      version: "2026.11",
      title: "Nouveauté — Bon de commande : fiche technique en tableau, toujours sur une page",
      body: "La fiche technique du bon de commande est de nouveau présentée comme avant : un élément par ligne (Format, Pages, Papier, Reliure, Dos…), valeur à droite, plus lisible. Pour garder le tout sur UNE seule page, les coordonnées de l'imprimeur (adresse, contact, NIU, RCCM, compte) sont désormais regroupées de façon compacte, au lieu d'occuper plusieurs lignes. À l'impression comme dans le PDF transféré, le rendu est identique.",
      permissionModules: ["printing"],
      departmentCodes: ["INFOG", "STOCK", "FIN", "DG"],
    },
    {
      slug: "2026-11-bon-commande-une-page-devis-clair",
      version: "2026.11",
      title: "Nouveauté — Bon de commande sur une seule page + écran devis plus clair",
      body: "Deux améliorations à l'impression. (1) Le bon de commande (avec tous ses éléments et la signature/cachet) tient maintenant sur UNE seule page : la fiche technique est présentée sur deux colonnes, à l'impression comme dans le PDF téléchargé/transféré — ça économise le papier. (2) L'écran des devis est plus clair : le menu « Imprimeur à consulter » sert à DEMANDER un nouveau devis (chaque devis appartient à l'imprimeur qui l'a remis — il n'est pas transféré à un autre). Pour changer d'imprimeur : choisissez-le puis « Demander un devis » ; un nouveau devis est créé à son nom. La liste s'intitule désormais « Devis reçus (un par imprimeur) ».",
      permissionModules: ["printing"],
      departmentCodes: ["INFOG", "STOCK", "FIN", "DG"],
    },
    {
      slug: "2026-11-bon-commande-reculer-corriger-imprimeur",
      version: "2026.11",
      title: "Nouveauté — Revenir en arrière sur un bon de commande pour corriger une erreur",
      body: "Le bon de commande peut maintenant RECULER, pas seulement avancer : un bouton « ← Reculer » ramène le bon à l'étape précédente (jusqu'au Brouillon) pour corriger une erreur, même si l'étape « Modifier » avait été dépassée. Et au brouillon, on peut désormais changer l'imprimeur (en cas de mauvais choix) directement dans « Modifier le bon », en plus de la livraison, la tolérance et les consignes. Sécurité : on ne peut plus reculer un bon dont une réception a déjà été enregistrée (il faudrait d'abord annuler la réception).",
      permissionModules: ["printing"],
      departmentCodes: ["INFOG", "STOCK", "FIN", "DG"],
    },
    {
      slug: "2026-11-dg-signature-unique-impression-bat",
      version: "2026.11",
      title: "Nouveauté — La Direction générale valide l'impression (et le BAT) en une seule signature",
      body: "Le lancement de l'impression et la validation du BAT Final demandaient deux signatures de deux personnes. Désormais : quand c'est la Direction générale qui valide, UNE seule signature suffit (elle est l'autorité de contre-validation, inutile de se contre-signer soi-même) ; quand c'est le responsable magasinier, le DAF ou l'opérateur d'impression qui valide, cela reste une pré-validation soumise à la contre-signature de la Direction générale. Rappel : le lancement reste bloqué tant qu'aucun bon de commande n'a été TRANSMIS à l'imprimeur (le bon doit passer de « Brouillon » à « Transmis » via « Faire avancer » sur le bon de commande).",
      permissionModules: ["manuscripts", "bat", "printing"],
      departmentCodes: ["DG", "INFOG", "STOCK", "FIN"],
    },
    {
      slug: "2026-11-bon-commande-pdf-fidele-impression",
      version: "2026.11",
      title: "Correction — Le bon de commande transféré est identique à la version imprimée",
      body: "Quand vous transférez un bon de commande à un collègue (messagerie interne), le PDF reproduit maintenant fidèlement la version imprimée : en-tête à bandeau « Éclosion Édition Sarl », coordonnées et mentions du fournisseur placées sous son nom, auteur/ISBN au-dessus du tableau, et surtout la fiche technique présentée en vrai tableau (et non plus en liste de lignes). Le document transféré correspond ainsi exactement à ce qui s'imprime — même rendu pour l'impression, le téléchargement et le transfert.",
      permissionModules: ["printing"],
      departmentCodes: ["INFOG", "FIN", "DG"],
    },
    {
      slug: "2026-11-relecteur-ia-lit-tout-fichier",
      version: "2026.11",
      title: "Nouveauté — Le relecteur IA lit désormais tout type de fichier",
      body: "Le relecteur IA (rapports d'évaluation, corrections BAT1 / BAT2) ne lisait de façon fiable que les Word (.docx), PDF, images et textes simples ; d'autres formats étaient refusés. Il lit maintenant aussi les OpenDocument (.odt), les RTF, les EPUB, et — en dernier recours — il extrait au mieux le texte lisible de n'importe quel fichier (y compris d'anciens formats ou des fichiers mal identifiés). Vous pouvez donc lancer une évaluation ou une correction BAT sur un fichier quel que soit son format, du moment qu'il contient du texte. (Un fichier purement binaire, sans aucun texte, reste signalé clairement.)",
      permissionModules: ["bat", "manuscripts", "production"],
      departmentCodes: ["DIRED", "INFOG", "DG"],
    },
    {
      slug: "2026-11-sage-reponses-vides-corrigees",
      version: "2026.11",
      title: "Correction — SAGE ne renvoie plus de réponses vides ou incomplètes",
      body: "Il arrivait que SAGE (y compris dans « Échanger avec SAGE ») réponde de façon vide ou très partielle, surtout sur des questions qui l'amènent à enchaîner plusieurs recherches (catalogue, dossier, Web). Deux améliorations : SAGE dispose désormais de plus d'étapes pour mener ses recherches à terme, et un filet de sécurité garantit qu'une vraie réponse est toujours rédigée (même quand les recherches ont été nombreuses) — fini le « (réponse vide) ». Les réponses longues vont jusqu'au bout.",
      departmentCodes: ["DG"],
    },
    {
      slug: "2026-11-conversation-sage-dg-debloquee",
      version: "2026.11",
      title: "Correction — La conversation SAGE ↔ Direction générale répond à nouveau",
      body: "Dans le fil où SAGE écrit de lui-même au DG (« SAGE — Suivi éditorial »), quand le DG répondait, SAGE ne répondait pas (le fil semblait bloqué). En cause : ce fil commence par un message de SAGE, ce que l'assistant n'acceptait pas comme point de départ. C'est corrigé : le DG peut échanger dans ce fil exactement comme dans une conversation SAGE ordinaire, y compris les réponses longues (rédaction complète, sans coupure).",
      departmentCodes: ["DG"],
    },
    {
      slug: "2026-11-pdf-entete-bandeau-officiel",
      version: "2026.11",
      title: "Nouveauté — En-tête officiel (bandeau Éclosion) sur les PDF téléchargés et transférés",
      body: "Les PDF générés (bon de commande, factures, relevés…) — y compris celui que vous transférez à un collègue via « ↗ Transférer » — portent désormais le même en-tête à bandeau que la version imprimée : « Éclosion Édition Sarl » et les trois métiers (Édition du livre · Conception et réalisation des supports de communication · Imprimerie offset et numérique). Le document transféré correspond ainsi exactement à la version officielle imprimée.",
      permissionModules: ["printing", "finance"],
      departmentCodes: ["INFOG", "FIN", "DG"],
    },
    {
      slug: "2026-11-bilan-tresorerie-detaille-apercu",
      version: "2026.11",
      title: "Nouveauté — Bilan de trésorerie détaillé (chaque entrée et sortie) + aperçu",
      body: "Le bilan de trésorerie liste désormais EXPLICITEMENT chaque entrée et chaque sortie (date, référence, libellé, origine/catégorie, montant) avant d'afficher les totaux et le solde final — fini le simple total. Un bouton « Aperçu » permet de voir le bilan à l'écran AVANT de l'imprimer ou de l'exporter ; le bouton « PDF » télécharge ce même document détaillé. Les montants s'affichent proprement dans le PDF (correction de l'affichage des milliers qui apparaissaient avec une barre « / »). Fonctionne pour une tranche précise (ex. un mois, un trimestre), pour toute l'année, ou pour une plage de dates libre.",
      permissionModules: ["finance"],
      departmentCodes: ["FIN", "DG"],
    },
    {
      slug: "2026-11-bon-commande-signature-cachet-dg",
      version: "2026.11",
      title: "Nouveauté — Signature et cachet « Direction générale » sur le bon de commande",
      body: "Le bon de commande d'impression porte maintenant une zone « Pour Éclosion Édition Sarl — signature & cachet ». Quand le bon est établi au titre de la Direction générale, la signature du DG et le cachet « Direction générale » enregistrés dans Réglages → Cachets & signature y sont apposés automatiquement (comme sur les contrats et les lettres de décision) ; pour un bon établi par un autre pôle (Impression, Stock, DAF), la zone reste vierge, à signer à la main. Cette signature apparaît à l'identique dans l'aperçu à l'écran, à l'impression ET dans le PDF — donc le PDF que vous téléchargez ou transférez (bouton « ↗ Transférer ») est déjà signé et cacheté.",
      permissionModules: ["printing"],
      departmentCodes: ["INFOG", "FIN", "DG"],
    },
    {
      slug: "2026-11-bilan-tresorerie-periode-selectionnee",
      version: "2026.11",
      title: "Nouveauté — Bilan entrées/sorties sur la période de votre choix",
      body: "Le bilan de trésorerie se calcule maintenant sur exactement la période que vous choisissez. Deux façons de faire, via le menu « Par tranches » / « Plage de dates » en haut du bilan : (1) « Par tranches » — comme avant (mensuel, trimestriel, semestriel, annuel), avec en plus un menu « Tranche » pour n'afficher qu'UNE tranche précise (ex. seulement « Mars 2026 » ou « 2e trimestre ») ; le bilan et le PDF ne portent alors que sur elle. (2) « Plage de dates » — vous saisissez « du … au … » (dates incluses) et le bilan affiche le total des entrées, des sorties et le solde pour cette fenêtre exacte, avec le détail des dépenses par catégorie. Dans les deux cas, « Imprimer » et « PDF » éditent le bilan de la période affichée.",
      permissionModules: ["finance"],
      departmentCodes: ["FIN", "DG"],
    },
    {
      slug: "2026-11-bilan-tresorerie-export-pdf-impression",
      version: "2026.11",
      title: "Correction — Le bilan de trésorerie s'exporte en PDF et s'imprime partout",
      body: "Sur le bilan de trésorerie (pôle Finance), les boutons « PDF » et « Imprimer » ne répondaient pas toujours, surtout sur téléphone et dans l'application (l'ancien mécanisme ouvrait une fenêtre que ces navigateurs bloquent). Désormais : « PDF » télécharge directement un vrai fichier PDF net (en-tête officiel de la maison, périodes, totaux, solde), comme pour les factures et les relevés ; « Imprimer » affiche le bilan à l'écran dans l'application, avec un bouton « Imprimer / Enregistrer en PDF ». Choisissez d'abord la périodicité (mensuel, trimestriel, semestriel, annuel) et l'année, puis cliquez sur « PDF » ou « Imprimer ».",
      permissionModules: ["finance"],
      departmentCodes: ["FIN", "DG"],
    },
    {
      slug: "2026-11-devis-impression-designations-multiples",
      version: "2026.11",
      title: "Nouveauté — Devis d'impression détaillé en plusieurs désignations",
      body: "Au moment de saisir un devis reçu de l'imprimeur, vous pouvez maintenant détailler chaque tirage en autant de lignes que nécessaire (ex. « Impression intérieur N&B », « Couverture quadrichromie + pelliculage », « Façonnage et reliure »), chacune avec son montant. Le total du tirage est calculé automatiquement comme la somme de ces lignes. Si vous préférez, un simple montant global par tirage reste possible (bouton « + Ajouter une désignation » pour passer au détail). Les désignations du tirage retenu sont ensuite reportées telles quelles sur le bon de commande — à l'écran (aperçu), à l'impression et dans le PDF.",
      permissionModules: ["printing"],
      departmentCodes: ["INFOG", "FIN", "DG"],
    },
    {
      slug: "2026-11-apercu-bon-commande-corrige-mobile",
      version: "2026.11",
      title: "Correction — L'aperçu du bon de commande s'affiche à nouveau (mobile)",
      body: "L'aperçu affichait « Ce contenu est bloqué » sur téléphone (et dans certaines vues intégrées) : il était généré en PDF dans un cadre que ces navigateurs refusent. L'aperçu du bon de commande d'impression ET du bon de commande client est désormais affiché directement en page (fournisseur et mentions légales, ouvrage, lignes, totaux, fiche technique, consignes, livraison), donc visible partout. Le bouton « Imprimer / PDF » (ou « Télécharger le PDF ») reste disponible pour la version imprimable exacte.",
      permissionModules: ["printing"],
      departmentCodes: ["INFOG", "FIN", "DG"],
    },
    {
      slug: "2026-11-isbn-nouvelle-tranche-7986-8014",
      version: "2026.11",
      title: "Nouveauté — 29 nouveaux ISBN ajoutés au stock disponible",
      body: "La nouvelle tranche d'ISBN délivrée par la Direction du Livre (Banque des ISBN, Cameroun) est intégrée au stock : 29 numéros, du 978-9956-0-7986-5 au 978-9956-0-8014-4, chargés au statut « disponible » et prêts à être attribués à vos prochains ouvrages. Ils viennent à la suite de la tranche précédente (…-7985-8). À noter : la liste scannée comportait une ligne en double et erronée pour le 8010 (clé « …-3 ») ; nous avons gardé le bon numéro (978-9956-0-8010-6) et écarté le doublon. Rien n'est jamais écrasé : un numéro déjà en banque n'est ni dupliqué ni réutilisé.",
      permissionModules: ["isbn"],
      departmentCodes: ["DIRED", "INFOG", "DG"],
    },
    {
      slug: "2026-11-attestation-acompte",
      version: "2026.11",
      title: "Nouveauté — Attestation d'acompte à remettre au client",
      body: "Quand une facture porte un acompte (une « avance »), un bouton « Attestation d'acompte » apparaît à côté de la facture (pôle Finance). Il génère un document court, à remettre au client, qui confirme l'acompte reçu : le client, la référence de la facture, le montant total, l'acompte encaissé et le solde restant à régler. C'est une simple pièce justificative : elle ne tient pas lieu de facture et ne change rien à votre comptabilité (la facture et l'encaissement restent inchangés). Elle complète la chaîne de documents côté acompte.",
      permissionModules: ["finance"],
      departmentCodes: ["FIN", "DG"],
    },
    {
      slug: "2026-11-bon-commande-client-depuis-devis",
      version: "2026.11",
      title: "Nouveauté — Bon de commande client (généré depuis le devis accepté)",
      body: "Dès qu'un devis est accepté par le client, un bouton « 📄 Bon de commande client » apparaît sous ce devis. Il génère, sans aucune ressaisie, le bon de commande du client : il reprend automatiquement la référence du devis, les prestations, quantités, prix et totaux, les conditions, ainsi que la confirmation du client (nom du signataire et date). Vous pouvez l'afficher en aperçu dans la page et le télécharger en PDF à l'en-tête Éclosion. C'est la pièce n°3 de votre chaîne de documents (du devis à l'avoir) ; elle se branche juste après l'acceptation du devis.",
      permissionModules: ["finance"],
      departmentCodes: ["FIN", "DIRED", "DG"],
    },
    {
      slug: "2026-11-impression-devis-formulaires-en-ligne",
      version: "2026.11",
      title: "Nouveauté — Devis d'impression : saisie et sélection sans pop-up",
      body: "Fini les petites fenêtres du navigateur à l'étape « Impression ». Pour saisir un devis reçu, un formulaire en ligne affiche désormais un champ de montant par hypothèse de tirage (plus un délai annoncé facultatif) ; tout se renseigne d'un coup, à l'écran. Pour retenir un devis, un formulaire propose de choisir le tirage dans une liste et d'écrire le motif du choix, puis de valider. C'est plus clair, moins d'erreurs, et on voit ce qu'on saisit. Le reste du parcours (supprimer un devis, générer le bon de commande) ne change pas.",
      permissionModules: ["printing"],
      departmentCodes: ["INFOG", "DG"],
    },
    {
      slug: "2026-11-bon-commande-apercu-et-modification",
      version: "2026.11",
      title: "Nouveauté — Bon de commande : aperçu à l'écran + modification",
      body: "Sur un bon de commande d'impression, un bouton « 👁 Aperçu » affiche désormais le document exactement tel qu'il sera imprimé, directement dans la page (plus besoin d'ouvrir une fenêtre d'impression pour le vérifier). Et tant que le bon est au brouillon (avant approbation), « ✎ Modifier le bon » permet de corriger sa date et son lieu de livraison, la tolérance de quantité et les consignes à l'imprimeur, puis de revoir l'aperçu mis à jour. Une fois le bon approuvé ou transmis, il est figé (lecture seule) pour garantir l'intégrité du document envoyé. Première étape de l'intégration de votre chaîne complète de documents (du devis à l'avoir) ; la suite viendra par étapes.",
      permissionModules: ["printing"],
      departmentCodes: ["INFOG", "DG"],
    },
    {
      slug: "2026-11-impression-devis-bon-commande-clarifie",
      version: "2026.11",
      title: "Nouveauté — Devis & bon de commande d'impression : plus clairs",
      body: "Trois améliorations à l'étape « Impression » de la fiche d'un ouvrage. (1) On peut désormais SUPPRIMER un devis en double ou erroné (tant qu'il n'a pas donné lieu à un bon de commande). (2) La Direction générale peut maintenant ÉTABLIR elle-même le bon de commande (nouvelle fonction « Direction générale » à côté d'Impression, Stock et DAF). (3) Le bon de commande d'impression porte désormais les mentions légales de l'imprimeur (NIU, registre de commerce, compte bancaire), reprises automatiquement de sa fiche. Rappel du parcours : demander un devis → « Saisir le devis reçu » → « Sélectionner » le devis retenu → le bouton « Générer le bon de commande » apparaît alors. Le bon de commande d'un livre s'établit à cette étape ; le bon de commande du pôle Stock est désormais réservé aux achats hors-livre (fournisseurs divers).",
      permissionModules: ["printing"],
      departmentCodes: ["INFOG", "DG"],
    },
    {
      slug: "2026-11-bon-commande-mentions-legales-fournisseur",
      version: "2026.11",
      title: "Nouveauté — Mentions légales du fournisseur sur le bon de commande",
      body: "Le bon de commande peut désormais porter les mentions légales obligatoires du fournisseur : NIU (n° contribuable), registre de commerce (RCCM) et compte bancaire. Deux nouveautés pour aller vite : (1) un sélecteur « Choisir un imprimeur du carnet » pré-remplit d'un clic le fournisseur, ses coordonnées ET ses mentions légales (puisque les imprimeurs enregistrés les contiennent déjà) ; (2) ces trois mentions s'impriment sur le bon de commande (PDF), sous l'identité du fournisseur. Le carnet d'imprimeurs a été enrichi pour stocker ces informations, et les deux imprimeurs déjà enregistrés (Billy Print Concept, GLC Éditions/GLC SARL) ont leurs mentions renseignées. Vous pouvez toujours saisir ou corriger ces champs à la main.",
      permissionModules: ["stock", "printing"],
      departmentCodes: ["INFOG", "FIN", "DG"],
    },
    {
      slug: "2026-11-carnet-imprimeurs-billy-glc",
      version: "2026.11",
      title: "Nouveauté — Deux imprimeurs pré-enregistrés dans le carnet",
      body: "Le carnet d'imprimeurs du pôle Impression & fabrication contient désormais, d'avance, deux prestataires prêts à être choisis sur les devis et bons de commande : BILLY PRINT CONCEPT (Yaoundé — infographie, sérigraphie, édition ; 70 % avant / 30 % après) et GLC Éditions / GLC SARL (Cité Verte, Yaoundé — impression d'ouvrages ; paiement espèces). Leurs coordonnées (ville, téléphone, e-mail, spécialités, conditions de paiement) sont déjà saisies : au moment d'établir un bon de commande, il suffit de les sélectionner. Vous pouvez à tout moment modifier ces fiches ou en ajouter d'autres depuis le carnet d'imprimeurs (ajout rapide).",
      permissionModules: ["printing"],
      departmentCodes: ["INFOG", "DG"],
    },
    {
      slug: "2026-11-sage-ecrit-au-dg-suivi-editorial",
      version: "2026.11",
      title: "Nouveauté — SAGE vous écrit : point de situation éditorial",
      body: "SAGE n'attend plus que vous l'interrogiez : il peut désormais vous écrire de lui-même. Dans votre espace « Échanger avec SAGE », un fil dédié « SAGE — Suivi éditorial » reçoit ses messages, et une notification vous prévient. Chaque jour, s'il y a quelque chose à signaler, SAGE y dépose un point de situation à partir des données réelles : les tâches en retard et les échéances des sept prochains jours, avec l'ouvrage et la tâche concernés. S'il n'y a rien à signaler, il n'écrit pas (pas de message inutile). Vous pouvez lui répondre dans ce fil comme dans n'importe quelle conversation. SAGE reste en lecture seule : il vous informe et vous propose, il n'exécute jamais d'action à votre place.",
      departmentCodes: ["DG"],
    },
    {
      slug: "2026-11-surveillance-echeances-editoriales",
      version: "2026.11",
      title: "Nouveauté — Surveillance automatique des échéances éditoriales",
      body: "ECLOSPACE surveille désormais, tout seul et en continu (même quand personne n'est connecté), les échéances des tâches éditoriales. Dès qu'une tâche planifiée n'est pas terminée et que sa date de fin approche (à 7, 3 ou 1 jour) ou est dépassée, une alerte part automatiquement vers la Direction générale (supervision) et vers le responsable de la tâche, dans la cloche de notifications — et par e-mail pour les alertes importantes. Chaque alerte précise l'ouvrage, la tâche concernée et le nombre de jours de retard ou restants. Vous n'avez plus à aller chercher les retards : ils viennent à vous, une seule fois par échéance (pas de répétition), et une tâche replanifiée rouvre le suivi sur la nouvelle date.",
      permissionModules: ["manuscripts"],
      departmentCodes: ["DG", "DIRED", "CORR", "INFOG"],
    },
    {
      slug: "2026-11-sage-editeur-controle-qualite-livrables",
      version: "2026.11",
      title: "Nouveauté — SAGE Éditeur contrôle ses livrables avant de les remettre",
      body: "Avant de vous remettre un livrable (textes de présentation / 4e de couverture, lettre à l'auteur, préparation de copie, propositions de titres, fiche de lecture), SAGE Éditeur vérifie désormais lui-même qu'il est conforme : toutes les rubriques attendues sont présentes, la lettre à l'auteur porte bien la signature « Le Service éditorial — Éditions Éclosion », et surtout le document ne contient aucune mention d'« IA » ou d'« intelligence artificielle » (un document remis ou publié ne révèle jamais la manière dont il a été produit). S'il détecte un défaut, il corrige le document avant de vous le livrer, et un filtre de sécurité retire en dernier recours toute mention d'IA résiduelle. Vous recevez ainsi un document complet, signé et propre, sans avoir à le repasser derrière.",
      permissionModules: ["manuscripts", "comite_lecture"],
      departmentCodes: ["DIRED", "COMLEC", "CORR", "DG"],
    },
    {
      slug: "2026-11-sage-editeur-recherche-web",
      version: "2026.11",
      title: "Nouveauté — SAGE Éditeur peut désormais vérifier sur le Web",
      body: "SAGE Éditeur dispose maintenant d'une recherche sur Internet, comme le SAGE de votre espace « Échanger avec SAGE ». Il peut vérifier de lui-même une norme en vigueur (ISBN, règles de citation…), une référence, l'existence d'un titre déjà publié, un auteur, une donnée de marché ou une actualité, au lieu de seulement signaler « à vérifier ». Il cite ses sources naturellement, dans le fil de la phrase (nom et date), sans coller de liste de liens. Deux garde-fous importants : il n'invente jamais une norme, un chiffre ou une référence — s'il ne trouve pas, il le dit ; et la confidentialité est absolue — il n'envoie jamais le texte d'un manuscrit ni une information confidentielle à la recherche Web, seulement des requêtes générales (un titre, une norme, un fait public).",
      permissionModules: ["manuscripts", "comite_lecture"],
      departmentCodes: ["DIRED", "COMLEC", "CORR", "DG"],
    },
    {
      slug: "2026-11-sage-editeur-directeur-international",
      version: "2026.11",
      title: "Nouveauté — SAGE Éditeur devient un directeur éditorial international",
      body: "SAGE Éditeur n'est plus seulement un correcteur ou un relecteur : il est positionné comme un directeur éditorial de niveau international, avec plusieurs renforts. Bilinguisme en profondeur : il distingue l'anglais britannique de l'américain et adapte un ouvrage à son marché de destination au lieu d'en faire une traduction littérale (imprints, publishing agreements, copyediting/proofreading). Normes internationales : en plus des styles de citation (APA, MLA, Chicago…), il maîtrise ISBN/ISSN, métadonnées ONIX, catalogage, déontologie (COPE), propriété intellectuelle, contrats et cession de droits, et il distingue le droit applicable (Cameroun, CEMAC, Europe, Royaume-Uni, États-Unis) — en signalant toujours ce qui doit être vérifié dans la version en vigueur, sans jamais inventer une norme. Plus de genres couverts (management, développement personnel, histoire/géopolitique, religieux/philosophique, scientifique et universitaire, manuels scolaires, technique). Direction élargie : il conseille aussi sur la stratégie, le marché, le positionnement, les droits et les collections. Et surtout, l'autonomie : quand vous lui demandez de corriger, il corrige ; de réécrire, il réécrit ; un rapport, il produit un vrai rapport — il ne se contente jamais d'expliquer comment faire.",
      permissionModules: ["manuscripts", "comite_lecture"],
      departmentCodes: ["DIRED", "COMLEC", "CORR", "DG"],
    },
    {
      slug: "2026-11-sage-directeur-editorial-identite-unique",
      version: "2026.11",
      title: "Nouveauté — SAGE, votre directeur éditorial : une seule identité, plus proactif",
      body: "Votre espace « Échanger avec SAGE » affirme désormais clairement ce qu'est SAGE : un unique directeur éditorial, une seule conversation, qui mobilise de lui-même la bonne compétence (lecture d'un manuscrit, analyse, cohérence, programme, veille, note de direction) sans que vous ayez à choisir un « mode ». Deux renforts : SAGE est plus proactif — dans les données qu'il consulte (dossiers, étapes, échéances, catalogue), il relève de lui-même les retards, blocages et incohérences, sans jamais inventer une date ou une difficulté que les données ne montrent pas ; et ses garde-fous sont complétés — la validation définitive d'une publication (bon à publier, mise en vente) s'ajoute aux actions sensibles qu'il ne fait jamais lui-même et qui restent réservées au DG ou à un responsable habilité. SAGE propose et argumente, c'est vous qui décidez. Enfin, sa façon d'écrire reste débarrassée des tics d'assistant (pas d'émojis décoratifs, pas d'enthousiasme de commande, pas de répétition de la question).",
      departmentCodes: ["DG"],
    },
    {
      slug: "2026-11-ia-authenticite-ecriture-et-ton-naturel",
      version: "2026.11",
      title: "Nouveauté — Détection d'une écriture « trop lisse » + rapports au ton plus naturel",
      body: "Deux améliorations pour SAGE et les assistants de rapport (évaluation, correction BAT1/BAT2). D'abord, ils savent désormais repérer les signes d'une écriture standardisée ou produite de façon automatique : passages trop uniformes, formules stéréotypées, dialogues artificiels, incohérences de style entre chapitres. Important : jamais d'accusation tranchée. SAGE ne dira jamais « ce manuscrit a été écrit par une machine » ; il livre un constat argumenté, situe les passages concernés, donne un degré d'incertitude et distingue trois cas (texte entièrement généré, texte humain fortement assisté, ou texte humain qui présente ces traits par hasard). Le doute profite à l'auteur : ce constat ne justifie jamais à lui seul un refus. Ensuite, les rapports et réponses sont écrits de façon plus naturelle : on a retiré les tics de rédaction automatique (« il convient de souligner que », « en somme », « plus que jamais », vocabulaire passe-partout, phrases toutes de la même longueur, abus de tirets et de gras).",
      permissionModules: ["manuscripts", "comite_lecture"],
      departmentCodes: ["DIRED", "COMLEC", "CORR", "DG"],
    },
    {
      slug: "2026-11-sage-gouvernance-actions-sensibles",
      version: "2026.11",
      title: "Nouveauté — SAGE : garde-fous sur les actions sensibles",
      body: "SAGE (votre espace « Échanger avec SAGE ») reste un conseiller en lecture seule : il analyse et propose, mais n'exécute aucune action sur le système — c'est toujours une personne habilitée qui décide et applique. Les actions sensibles exigent une autorisation humaine explicite, et SAGE ne les fait jamais lui-même : modifier un contrat (validation humaine), réaffecter définitivement un manuscrit (autorisation requise), supprimer un document (autorisation explicite), modifier les droits d'accès (administrateur habilité). Pour chacune, SAGE se limite à proposer en indiquant qui doit valider, sans jamais contourner un contrôle. Enfin, tout ce que SAGE consulte, analyse, propose ou rédige reste consigné dans l'échange, consultable par la Direction générale.",
      departmentCodes: ["DG"],
    },
    {
      slug: "2026-11-rapports-ia-anglais-meme-rigueur",
      version: "2026.11",
      title: "Nouveauté — Rapports IA en anglais : même rigueur qu'en français",
      body: "Quand vous demandez un rapport en anglais (évaluation, ou correction BAT1/BAT2), il a désormais exactement la même rigueur que la version française : même grille officielle (mêmes critères, coefficients et notation sur 10), mêmes niveaux de sévérité, lecture intégrale du texte, toutes les rubriques complètes, et pour la correction le même relevé exhaustif des anomalies. Changer de langue ne change que la langue de rédaction, jamais le niveau d'exigence : pas de version allégée ni plus indulgente parce qu'elle est en anglais.",
      permissionModules: ["manuscripts", "comite_lecture"],
      departmentCodes: ["DIRED", "COMLEC", "CORR", "DG"],
    },
    {
      slug: "2026-11-evaluation-ia-consigne-et-langue",
      version: "2026.11",
      title: "Nouveauté — Évaluation IA : vos consignes (dont la langue) sont suivies à la lettre",
      body: "La consigne particulière que vous saisissez avant de lancer un rapport (évaluation, relecture, couverture) est désormais une instruction PRIORITAIRE que l'IA suit strictement. En particulier la langue : Éclosion Édition édite en français ET en anglais (et a un service de traduction), donc si vous demandez le rapport « en anglais / in English », l'IA rédige l'intégralité du rapport en anglais — titres de rubriques, grille de notation, verdict compris — sans mélanger les langues. Par défaut, le rapport reste en français. L'IA ne peut toujours pas écrire de contrevérité ni sauter une rubrique obligatoire, mais pour tout le reste elle respecte votre consigne.",
      permissionModules: ["manuscripts", "comite_lecture"],
      departmentCodes: ["DIRED", "COMLEC", "CORR", "DG"],
    },
    {
      slug: "2026-11-mes-corrections-nom-infographe",
      version: "2026.11",
      title: "Nouveauté — « Mes corrections » affiche l'infographe responsable",
      body: "Sur chaque ouvrage de « Mes corrections », le nom de l'infographe responsable (désigné depuis l'évaluation) est désormais affiché sur la carte — « 🎨 Infographe : [nom] ». Le correcteur voit ainsi, dès l'étape correction, qui s'occupe de la couverture. Le choix / changement de cet infographe pour les corrections de couverture reste disponible dans le panneau « Correction de la couverture » (pré-rempli avec l'infographe de l'évaluation).",
      permissionModules: ["manuscripts"],
      departmentCodes: ["CORR", "DIRED", "INFOG", "DG"],
    },
    {
      slug: "2026-11-conditions-acceptation-assistant-editorial",
      version: "2026.11",
      title: "Nouveauté — L'assistant éditorial peut lever les conditions d'acceptation",
      body: "Quand un ouvrage a été « Accepté sous conditions », il faut lever ces conditions avant de pouvoir passer en mise en page (sinon la clôture de la correction reste bloquée — même si toutes les corrections sont intégrées). Jusqu'ici, seule la Direction éditoriale pouvait les lever. Désormais, l'assistant éditorial le peut aussi : sur la fiche de l'ouvrage, dans le bloc « Acceptation sous conditions », il peut lever (ou rouvrir, ajouter, retirer) chaque condition, avec une note. La décision éditoriale elle-même (accepter / refuser) reste réservée à la Direction éditoriale.",
      permissionModules: ["decision_editoriale"],
      departmentCodes: ["DIRED", "SECR", "DG"],
    },
    {
      slug: "2026-11-mes-integrations-etapes-repliables",
      version: "2026.11",
      title: "Nouveauté — « Mes intégrations » : les étapes se replient",
      body: "Sur « Mes intégrations de correction », chaque groupe d'étape (À intégrer, Reste le fichier final, Aucune correction retenue, Prêts à clore) est maintenant un accordéon : cliquez sur son en-tête pour le replier ou le déplier. Vous gardez ouvert ce sur quoi vous travaillez et vous repliez le reste pour un écran plus net. Par défaut, toutes les étapes sont dépliées.",
      permissionModules: ["manuscripts"],
      departmentCodes: ["DIRED", "INFOG", "DG"],
    },
    {
      slug: "2026-11-mes-integrations-classees-par-etape",
      version: "2026.11",
      title: "Nouveauté — « Mes intégrations de correction » rangées par étape",
      body: "Vos ouvrages à intégrer ne sont plus mélangés : ils sont désormais regroupés par étape d'avancement, dans l'ordre — « À intégrer », « Reste le fichier final », « Aucune correction retenue », puis « Prêts à clore ». Chaque groupe affiche son nombre d'ouvrages. Vous voyez d'un coup d'œil ce qui demande une action et ce qui est prêt. L'historique des intégrations closes reste à part, comme avant.",
      permissionModules: ["manuscripts"],
      departmentCodes: ["DIRED", "INFOG", "DG"],
    },
    {
      slug: "2026-11-sage-editeur-lit-les-images",
      version: "2026.11",
      title: "Nouveauté — SAGE Éditeur lit le texte des images et captures jointes",
      body: "Dans l'atelier éditorial (SAGE Éditeur), vous pouvez joindre une image ou une capture d'écran (photo d'une page, capture d'un passage, tableau, note lisible) : SAGE la voit et lit le texte qu'elle contient, pour le transcrire, l'analyser, le corriger ou le commenter comme un texte ordinaire. Il ne répond plus qu'il ne peut pas lire une image. Si une capture est vraiment illisible (floue, coupée, texte trop petit), il vous le signale précisément au lieu d'inventer. La pièce jointe se dépose avec le bouton 📎 du dialogue.",
      permissionModules: ["manuscripts"],
      departmentCodes: ["DIRED", "DG"],
    },
    {
      slug: "2026-11-cycle-correction-journal-remplacement",
      version: "2026.11",
      title: "Nouveauté — Remplacement d'un fichier de correction tracé au journal",
      body: "Quand on remplace un fichier déjà déposé dans le cycle de correction (texte ou couverture), le journal du cycle l'enregistre désormais comme un mouvement « Remplacement de fichier », avec la date et l'heure, la personne qui a remplacé, le nom du fichier remplacé et celui du nouveau fichier (« Fichier remplacé : « rapport-v1.docx » → nouveau fichier : « rapport-v2.docx » »). Avant, un remplacement apparaissait comme un simple dépôt, sans préciser ce qui changeait. L'historique complet reste consultable sur la fiche de l'ouvrage.",
      permissionModules: ["manuscripts"],
      departmentCodes: ["CORR", "DIRED", "INFOG", "DG"],
    },
    {
      slug: "2026-11-annulation-recu-directeur-editorial",
      version: "2026.11",
      title: "Nouveauté — Le Directeur éditorial peut annuler un reçu",
      body: "L'annulation d'un reçu de paiement n'est plus réservée à la Finance : le Directeur éditorial peut désormais annuler un reçu erroné (avec motif, et émission d'un reçu de remplacement au bon montant si besoin) directement depuis sa fiche. Le contrôle et la comptabilisation, eux, restent du ressort de la Finance. Un reçu déjà comptabilisé ne s'annule pas ici (régularisation comptable). L'assistant éditorial, qui peut enregistrer un reçu, ne peut pas l'annuler seul : l'annulation reste un acte contrôlé.",
      permissionModules: ["paiements_auteurs"],
      departmentCodes: ["DIRED", "FIN", "DG"],
    },
    {
      slug: "2026-11-mes-lectures-infographe-affiche",
      version: "2026.11",
      title: "Nouveauté — « Mes lectures » : l'infographe responsable est affiché",
      body: "Sur vos missions d'évaluation (« À évaluer » dans Mes lectures), chaque carte indique désormais l'infographe de production responsable de l'ouvrage — celui désigné dès l'envoi en évaluation (c'est obligatoire à cette étape). On lit « Infographe : [nom] » à côté de l'échéance ; s'il n'a pas encore été désigné, c'est écrit « non désigné ». La donnée existait déjà, elle n'était simplement pas affichée sur cette page.",
      permissionModules: ["comite_lecture"],
      departmentCodes: ["COMLEC", "DIRED", "INFOG", "DG"],
    },
    {
      slug: "2026-11-recu-remplacement-montant-corrigeable",
      version: "2026.11",
      title: "Nouveauté — Reçu de remplacement : on saisit directement le bon montant",
      body: "Quand vous annulez un reçu et cochez « Émettre aussitôt un reçu de remplacement », un champ « Montant du reçu de remplacement » apparaît désormais, pré-rempli avec l'ancien montant mais entièrement modifiable (avec la confirmation « = 50 000 FCFA »). Vous corrigez donc le montant au moment du remplacement, au lieu de recopier l'ancien. Le reçu de remplacement mentionne la correction (« Montant corrigé : 50 000 FCFA au lieu de 50 »), pour une traçabilité claire. C'est la bonne façon de rattraper un reçu au montant erroné : on annule (avec motif) et on émet le remplacement au bon montant.",
      permissionModules: ["paiements_auteurs"],
      departmentCodes: ["FIN", "DIRED", "DG"],
    },
    {
      slug: "2026-11-recu-montant-milliers-et-anti-doublon",
      version: "2026.11",
      title: "Nouveauté — Reçus de paiement : montant en milliers fiable + anti-doublon",
      body: "Deux corrections sur l'enregistrement des paiements/reçus (frais de dépôt, prestations éditoriales). 1) Le montant : en tapant « 50 000 » ou « 50.000 », le reçu enregistrait parfois 50 FCFA (le point était pris comme une virgule décimale). Désormais le montant est lu en francs CFA entiers : « 50 000 », « 50.000 » et « 50000 » valent tous 50 000, et le formulaire affiche en clair « = 50 000 FCFA » pour vérifier avant d'enregistrer. 2) Anti-doublon : un reçu strictement identique (même ouvrage, auteur, montant, mode et date) émis coup sur coup est désormais bloqué, et le bouton « Enregistrer » se désactive pendant l'enregistrement — fini les doublons par double-clic. Rappel : un reçu erroné ne se supprime pas (règle d'immuabilité comptable) mais s'ANNULE avec un motif, depuis sa fiche côté Finance, avec émission possible d'un reçu de remplacement.",
      permissionModules: ["paiements_auteurs"],
      departmentCodes: ["FIN", "DIRED", "DG"],
    },
    {
      slug: "2026-11-correction-notification-a-chaque-depot",
      version: "2026.11",
      title: "Nouveauté — Une notification à chaque dépôt dans le cycle de correction",
      body: "Dès qu'un fichier est déposé dans le cycle de correction — rapport de correction BAT1/BAT2 par le correcteur, version intégrée ou version corrigée finale par l'éditeur, couverture intégrée ou finale par l'infographe — une notification part automatiquement vers la personne qui doit prendre la suite. Elle s'affiche dans la cloche, dans la bande en temps réel et en notification sur le téléphone (même application fermée), avec le libellé exact de ce qui a été transmis (ex. « Nouveau dépôt — 1re correction », « Version corrigée finale (VCF) », « Couverture corrigée finale »). Nouveauté importante : le dépôt de la version corrigée finale du texte prévient désormais le correcteur que l'ouvrage est prêt à valider — avant, ce dépôt ne déclenchait aucune notification.",
      permissionModules: ["manuscripts"],
      departmentCodes: ["CORR", "DIRED", "INFOG", "DG"],
    },
    {
      slug: "2026-11-mes-corrections-avancement-reel-et-classement",
      version: "2026.11",
      title: "Nouveauté — « Mes corrections » : avancement réel et classement par infographe",
      body: "Votre boîte « Mes corrections » affiche maintenant le vrai pourcentage d'avancement de chaque ouvrage, calculé sur les phases réellement déposées (texte + couverture) — fini le « 0 % » qui ne bougeait pas. Chaque carte montre aussi le détail « T x/4 · C y/4 » (phases de texte et de couverture déposées). Un bouton de classement permet de ranger vos corrections « Par statut » (à faire / en cours / terminées) ou « Par infographe » (regroupées sous le nom de l'infographe responsable, avec l'avancement moyen de chaque groupe).",
      permissionModules: ["manuscripts"],
      departmentCodes: ["CORR", "DIRED", "DG"],
    },
    {
      slug: "2026-11-correction-avancement-reel-et-classement",
      version: "2026.11",
      title: "Nouveauté — Correction éditoriale : avancement réel et classement par infographe / éditeur / statut",
      body: "La page « Correction éditoriale » (Direction éditoriale) a été reliée au vrai circuit de correction. Deux changements importants. 1) Le pourcentage d'avancement de chaque manuscrit est désormais calculé automatiquement sur les 8 phases réellement déposées — texte : 1re correction, version intégrée, 2e correction, version corrigée finale ; couverture : rapport 1re, retour d'intégration, rapport 2e, couverture finale. Fini le « 0 % » partout : l'avancement reflète le travail réel. 2) Un bouton de classement permet de regrouper les manuscrits « Par infographe », « Par éditeur » ou « Par statut » (nouveaux à corriger non affectés, affectés à démarrer, en cours, 2e correction, entièrement corrigés). Chaque groupe affiche son nombre de dossiers et son avancement moyen ; le tableau de bord en tête donne le taux moyen du pôle, les nouveaux à traiter, ceux en 2e correction et ceux en attente de retour. La fiche de suivi détaillée reste sur chaque manuscrit (phases, fichiers, retours, historique). Rappel : ce classement est sur l'onglet « Correction éditoriale », distinct de « Mes corrections » (liste personnelle du correcteur).",
      permissionModules: ["manuscripts"],
      departmentCodes: ["DIRED", "CORR", "INFOG", "DG"],
    },
    {
      slug: "2026-11-reecriture-livrables-telechargeables",
      version: "2026.11",
      title: "Nouveauté — Réécritures de SAGE : des livrables Word et PDF",
      body: "Dans l'atelier de réécriture, chaque proposition de SAGE peut désormais être téléchargée comme un vrai document, au lieu de rester seulement à l'écran. Sous chaque réécriture terminée, une rubrique « Livrables de réécriture » propose « Télécharger en Word » (modifiable) et « Télécharger en PDF ». Le document reprend le titre de l'ouvrage, le texte réécrit en entier, les observations éditoriales et le texte initial pour référence, à l'en-tête des Éditions Éclosion. Deuxième amélioration : quand vous demandez la réécriture complète d'un chapitre, SAGE va jusqu'au bout du texte au lieu de s'arrêter en cours de route — vous obtenez l'intégralité, pas un extrait.",
      permissionModules: ["manuscripts"],
      departmentCodes: ["DIRED", "DG"],
    },
    {
      slug: "2026-11-sage-export-word",
      version: "2026.11",
      title: "Nouveauté — Télécharger les documents de SAGE en Word",
      body: "En plus du PDF, vous pouvez désormais télécharger un document rédigé par SAGE (contrat, rapport, note…) au format Word (.docx) : un fichier modifiable, à l'en-tête des Éditions Éclosion, pour continuer le travail ou le faire signer. Le bouton « Télécharger en Word » apparaît sous chaque réponse de SAGE, à côté de « Télécharger en PDF ». Titres, articles, listes, tableaux et espace de signature sont conservés. Le document est présenté au nom du Service éditorial, sans aucune mention technique.",
      departmentCodes: ["DG"],
    },
    {
      slug: "2026-11-sage-documents-longs-sans-coupure",
      version: "2026.11",
      title: "Nouveauté — SAGE rédige les documents longs jusqu'au bout",
      body: "SAGE ne s'arrête plus en plein milieu d'un document. Jusqu'ici, quand vous lui demandiez un contrat ou un rapport, il pouvait écrire quelques articles puis s'interrompre (souvent vers l'article 4) : c'était une limite technique de longueur, pas une fin réelle. Désormais, dès qu'un document dépasse ce qu'une seule rédaction peut contenir, SAGE poursuit automatiquement là où il s'était arrêté, sans se répéter ni sauter de passage, jusqu'au dernier article, aux annexes et aux espaces de signature. Une demande de contrat donne donc un véritable contrat complet, et non un aperçu de quelques articles. (L'export Word/PDF de ces documents arrive dans une prochaine mise à jour.)",
      departmentCodes: ["DG"],
    },
    {
      slug: "2026-11-correction-regroupee-par-responsable",
      version: "2026.11",
      title: "Nouveauté — Correction éditoriale : les manuscrits rangés par responsable",
      body: "Fini la longue liste mélangée dans « Correction éditoriale » : chaque manuscrit est maintenant rangé dans un dossier (accordéon) au nom de son responsable. Vous choisissez l'axe en haut de page : « Par infographe » (le responsable de production) ou « Par correcteur » (la personne qui corrige). Sous chaque nom : le nombre de dossiers, l'avancement moyen et une petite barre de progression ; un clic déplie la liste de ses manuscrits (titre, auteur, dates de réception et de début de correction, % d'avancement, points bloquants, retard), un deuxième clic la replie. Tout en haut, une rubrique « Nouveaux manuscrits à affecter » reçoit automatiquement les dossiers pas encore confiés : la Direction éditoriale peut y affecter (ou réaffecter) directement depuis la liste ; une fois affecté, le dossier rejoint le portefeuille du responsable (il ne reste jamais dans les deux à la fois). Un filtre permet d'afficher tout le monde ou une seule personne, et la recherche porte aussi sur l'auteur. L'affectation du correcteur par manuscrit reste disponible comme avant.",
      permissionModules: ["manuscripts"],
      departmentCodes: ["DIRED", "CORR", "INFOG", "DG"],
    },
    {
      slug: "2026-10-relecture-blocage-lecture-incomplete",
      version: "2026.10",
      title: "Nouveauté — Relecture BAT1/BAT2 : plus jamais un rapport sur une lecture partielle",
      body: "Fiabilité renforcée : si, lors d'une relecture BAT1/BAT2, un passage du manuscrit n'a pas pu être analysé (incident technique), le système réessaie automatiquement ce passage ; s'il échoue encore, la relecture est ARRÊTÉE au lieu de produire un rapport qui présenterait une lecture partielle comme intégrale. Le relecteur voit alors un message clair (« Lecture incomplète : X/Y passages analysés — relancez la relecture »), l'incident est journalisé, et il suffit de relancer. Un rapport n'est donc produit que lorsque la totalité du manuscrit a bien été lue. (Les PDF scannés restent lus par la reconnaissance visuelle, sans logiciel supplémentaire.)",
      permissionModules: ["manuscripts"],
      departmentCodes: ["DIRED", "CORR", "COMLEC", "DG"],
    },
    {
      slug: "2026-10-rapports-sans-mentions-techniques",
      version: "2026.10",
      title: "Nouveauté — Rapports de relecture/évaluation : fini les mentions techniques trompeuses",
      body: "Les rapports (BAT1, BAT2, évaluation) ne portent plus de formulations qui venaient d'une limite interne et non d'un vrai constat éditorial — par exemple « le manuscrit semble coupé », « le document s'arrête brusquement » ou « je n'ai pas pu lire la totalité du fichier ». Trois mesures : (1) on ne demande plus au relecteur d'annoncer un « extrait » dans le rapport, et un garde-fou retire ces phrases techniques si elles apparaissent ; (2) le manuscrit est lu plus largement avant toute mise en extrait, et la relecture BAT1/BAT2 réessaie automatiquement un passage en cas d'incident (plus de trou ni de mention « segment non analysé » dans le rapport) ; (3) les vraies anomalies du texte — phrase inachevée, chapitre manquant, rupture — restent signalées, à condition d'être localisées et citées. En résumé : le rapport parle de votre manuscrit, pas du fonctionnement de l'outil.",
      permissionModules: ["manuscripts"],
      departmentCodes: ["DIRED", "CORR", "COMLEC", "DG"],
    },
    {
      slug: "2026-10-guide-amelioration-transmission-auteur",
      version: "2026.10",
      title: "Nouveauté — Le guide d'amélioration est transmis à l'auteur dans son espace",
      body: "Quand le comité VALIDE le guide d'amélioration (« Valider pour transmission à l'auteur »), l'auteur le voit aussitôt dans son espace personnel, à la fiche de son ouvrage : chaque recommandation (avec sa priorité et, s'il y en a une, la proposition de réécriture retenue), et un suivi de SA progression de révision (à traiter · en cours · traité). Tant que le comité n'a pas validé, rien n'est transmis. Côté comité : vous validez depuis le panneau « Guide éditorial d'amélioration » de la fiche du manuscrit. (Prochaine étape : échange interactif de l'auteur avec SAGE sur ses passages révisés.)",
      permissionModules: ["manuscripts"],
      departmentCodes: ["DIRED", "COMLEC", "DG"],
    },
    {
      slug: "2026-10-guide-amelioration-mode-reecriture",
      version: "2026.10",
      title: "Nouveauté — Guide d'amélioration : SAGE peut proposer une réécriture (vous décidez)",
      body: "Pour chaque observation du guide, un bouton « ✍️ Proposer une réécriture » demande à SAGE une correction CONCRÈTE — présentée en quatre volets : le TEXTE ORIGINAL concerné, le PROBLÈME, la PROPOSITION de reformulation/réorganisation et la JUSTIFICATION. Rien n'est modifié en silence : vous gardez la main et pouvez Accepter, Modifier (le texte reste éditable) ou Refuser la proposition, ou en redemander une autre. Si une simple réécriture ne suffit pas (l'observation exige une recherche, des données ou un approfondissement), SAGE l'indique clairement (« Réécriture non adaptée ») au lieu d'inventer du contenu. Les livrables ne mentionnent jamais qu'une intelligence artificielle est intervenue.",
      permissionModules: ["manuscripts"],
      departmentCodes: ["DIRED", "COMLEC", "DG"],
    },
    {
      slug: "2026-10-guide-amelioration-suivi-validation",
      version: "2026.10",
      title: "Nouveauté — Guide d'amélioration : suivi des observations et validation du comité",
      body: "Le « Guide éditorial d'amélioration » produit par SAGE devient ACTIONNABLE. Sur la fiche de l'ouvrage, un panneau « Guide éditorial d'amélioration » affiche chaque observation (EVAL-001, EVAL-002…) avec sa priorité (majeure / importante / secondaire), sa localisation et la recommandation. Le comité suit le traitement de chacune (à traiter · en cours · traité · écarté · à vérifier) et dispose d'un bouton « Valider pour transmission à l'auteur » : tant que le guide est en brouillon, il n'est pas transmis ; une fois validé, il est marqué transmissible. Le document complet reste disponible dans « Documents ». (À venir : mode « assistance à la réécriture » — proposition de correction avec texte original, problème, proposition et justification — et accompagnement interactif de l'auteur avec SAGE.)",
      permissionModules: ["manuscripts"],
      departmentCodes: ["DIRED", "COMLEC", "DG"],
    },
    {
      slug: "2026-10-guide-amelioration-sage",
      version: "2026.10",
      title: "Nouveauté — SAGE produit un « Guide éditorial d'amélioration » après l'évaluation",
      body: "Deux intelligences se relaient désormais sur chaque manuscrit. L'évaluation éditoriale DIAGNOSTIQUE (rapport pour le comité) ; puis SAGE, l'éditeur virtuel, transforme ces observations en SOLUTIONS. Dès que le rapport d'évaluation est prêt, SAGE lit le rapport ET le manuscrit intégral, et génère automatiquement un document distinct, le « Guide éditorial d'amélioration du manuscrit » : synthèse, observations détaillées (numérotées EVAL-001, EVAL-002…), localisation (chapitre/section/passage), explication éditoriale, recommandations adaptées au genre, exemples concrets, priorités (majeures/importantes/secondaires) et feuille de route. SAGE n'invente pas de contenu pour combler une lacune et peut signaler un désaccord ou un point « à vérifier par le comité ». Le guide apparaît dans les documents de l'ouvrage (rubrique « Guide éditorial d'amélioration »), en BROUILLON : le comité l'examine ; il n'est pas visible par l'auteur tant qu'il n'est pas partagé. (Suite à venir : suivi des observations, mode « assistance à la réécriture » et accompagnement interactif de l'auteur.)",
      permissionModules: ["manuscripts"],
      departmentCodes: ["DIRED", "COMLEC", "DG"],
    },
    {
      slug: "2026-10-infographe-obligatoire-evaluation",
      version: "2026.10",
      title: "Nouveauté — Infographe obligatoire pour envoyer un manuscrit en évaluation",
      body: "Désormais, au moment où vous envoyez un manuscrit en évaluation (validation de la vérification administrative → comité de lecture), vous DEVEZ désigner l'infographe qui traitera l'ouvrage en production. Un champ « Infographe en charge de la production » apparaît à cet instant : tant qu'il n'est pas renseigné, le bouton reste bloqué et l'ouvrage ne part pas en évaluation (message : « Désignez l'infographe qui traitera l'ouvrage en production avant de l'envoyer en évaluation »). L'infographe ainsi désigné est fixé dès le départ et suit l'ouvrage sur toute la production (mise en page, infographie, attribution des références), conformément à la règle « même agent sur toute la production ».",
      permissionModules: ["manuscripts"],
      departmentCodes: ["DIRED", "INFOG", "COMLEC", "DG"],
    },
    {
      slug: "2026-10-sage-joindre-image",
      version: "2026.10",
      title: "Nouveauté — SAGE : joignez une image (couverture, capture…) dans la conversation",
      body: "Dans « Échanger avec SAGE », vous pouviez déjà joindre un PDF, un Word ou un fichier texte. Vous pouvez maintenant joindre AUSSI une image — JPEG, PNG, GIF, WEBP, BMP, TIFF — et SAGE la VOIT réellement (il peut la décrire, la commenter, repérer un souci sur une couverture, etc.). Les images d'impression (haute définition, CMYK) et les PDF scannés (sans texte sélectionnable) sont convertis automatiquement pour être lus. Cliquez simplement sur le trombone 📎, choisissez votre fichier, ajoutez votre question et envoyez. (Astuce : pour que SAGE revienne sur une image, rejoignez-la au message concerné — l'image est rattachée au tour où vous la déposez.)",
      roleCodes: ["ADMIN_GENERAL", "DIR_GENERAL"],
    },
    {
      slug: "2026-10-relecture-couverture-tous-fichiers",
      version: "2026.10",
      title: "Nouveauté — Relecture de couverture : lecture de (presque) tous les fichiers",
      body: "La relecture de couverture refusait certains fichiers (« trop crypté / trop compressé », ou illisibles). C'est corrigé. Désormais, le fichier déposé est reconnu à son contenu réel (même si l'extension ou le type est faux) et converti automatiquement pour la lecture : les images haute définition d'impression (JPEG, PNG, GIF, BMP, TIFF, y compris en CMYK ou très lourdes) sont réduites et ré-encodées proprement ; les WEBP, PDF (texte ou image) et DOCX sont pris en charge. Deux cas donnent maintenant un message CLAIR au lieu d'un échec obscur : un PDF protégé par mot de passe (« fournissez une version non protégée ») et un fichier de conception non lisible directement — PSD, AI, EPS, SVG, HEIC — (« exportez une version aplatie en JPEG ou PNG, ou un PDF, puis redéposez »). En clair : déposez votre couverture telle quelle, le relecteur sait la lire dans la très grande majorité des cas ; et quand c'est vraiment impossible, il vous dit exactement quoi faire.",
      permissionModules: ["manuscripts"],
      departmentCodes: ["DIRED", "CORR", "COMLEC", "DG"],
    },
    {
      slug: "2026-10-relecture-reflexion-approfondie",
      version: "2026.10",
      title: "Nouveauté — Relecture BAT1/BAT2 & évaluation : lecture plus profonde (réflexion approfondie)",
      body: "La relecture automatique (BAT1, BAT2) et le rapport d'évaluation lisent désormais « plus en profondeur », pour se rapprocher de la finesse d'une lecture humaine attentive. Deux leviers : (1) la RÉFLEXION APPROFONDIE est activée — avant de relever les anomalies d'un passage ou de rédiger le rapport, le relecteur raisonne longuement (meilleure détection des coquilles fines, accords, accents, noms propres douteux) ; (2) ces lectures peuvent tourner sur le modèle le plus fin (« Haut de gamme »). ⚙️ IMPORTANT : pour en bénéficier sur VOTRE installation, un administrateur doit ouvrir Réglages → IA éditoriale et régler « Rapport d'évaluation », « Relecture BAT1 » et « Relecture BAT2 » sur « Haut de gamme (analyse fine) », puis enregistrer. À noter : une lecture plus profonde est plus lente et coûte davantage par ouvrage — c'est le prix de la finesse. Relancez BAT1/BAT2 sur un ouvrage pour profiter du nouveau réglage.",
      permissionModules: ["manuscripts"],
      departmentCodes: ["DIRED", "CORR", "COMLEC", "DG"],
    },
    {
      slug: "2026-10-contrats-transfert-papier-entete",
      version: "2026.10",
      title: "Nouveauté — Contrats : le PDF transféré a enfin le papier à en-tête (logo, bandeau, pied)",
      body: "Quand vous transfériez un contrat par la messagerie interne (ou WhatsApp), le PDF sortait en « texte brut » : le contenu était bon, mais il lui manquait l'habillage (logo, bandeau « Éclosion Édition Sarl », coordonnées, filet or/noir, pied officiel). C'est corrigé : le PDF transféré a maintenant EXACTEMENT le même papier à en-tête que la version imprimée — logo Éclosion en haut à gauche, coordonnées à droite (adresse Kondengui, BP, téléphones, e-mail, site, RC, NIU), bandeau de marque avec les métiers, filet or/noir, filigrane ampoule et pied de page légal. Cela s'applique aux quatre modèles (à compte d'éditeur, à compte d'auteur, à compte à demi, prestation). La signature et le cachet de la Direction générale restent apposés et non coupés.",
      permissionModules: ["contracts"],
      departmentCodes: ["DIRED", "JURID", "FIN", "DG"],
    },
    {
      slug: "2026-10-contrats-adresse-entete-et-champs",
      version: "2026.10",
      title: "Nouveauté — Contrats : adresse officielle du papier à en-tête et champs à remplir",
      body: "Deux améliorations sur les contrats : (1) l'adresse et les coordonnées de l'éditeur portées sur le contrat sont désormais celles du papier à en-tête officiel de la maison (siège : Carrefour INSTIC – Nouvelle route Kondengui, B.P. 33071 Yaoundé ; téléphones, e-mail, site, RCCM et NIU à jour) — fini l'ancienne adresse. Vous pouvez d'ailleurs ajuster cette identité une fois pour toutes dans Réglages → Identité de l'éditeur. (2) De nouveaux champs permettent de renseigner ce qui restait en pointillés dans le contrat : pour l'édition, le TIRAGE (nombre d'exemplaires), le PRIX PUBLIC HT et la DATE DE PUBLICATION prévue ; et pour tous les contrats, la DATE DE SIGNATURE (« Fait à Yaoundé, le … »). Si vous laissez un champ vide, les pointillés restent, à remplir à la main.",
      permissionModules: ["contracts"],
      departmentCodes: ["DIRED", "JURID", "FIN", "DG"],
    },
    {
      slug: "2026-10-contrats-transfert-bon-document-signature",
      version: "2026.10",
      title: "Nouveauté — Contrats : le transfert envoie le bon contrat, signature complète",
      body: "Deux corrections sur les contrats : (1) quand vous transférez un contrat par messagerie ou WhatsApp, le PDF envoyé correspond désormais EXACTEMENT au contrat affiché (compte d'auteur, compte à demi, prestation…), et non plus systématiquement le contrat d'édition en 15 articles ; (2) la zone de signature (signature + cachet de la Direction générale) n'est plus coupée entre deux pages, ni à l'impression ni dans le PDF transféré — elle reste groupée.",
      permissionModules: ["contracts"],
      departmentCodes: ["DIRED", "JURID", "FIN", "DG"],
    },
    {
      slug: "2026-10-contrats-compte-a-demi",
      version: "2026.10",
      title: "Nouveauté — Contrats : modèle « à compte à demi » (partage frais et recettes)",
      body: "Le troisième modèle de contrat est disponible : « à compte à demi ». Conforme aux usages professionnels de l'édition, l'auteur et l'éditeur PARTAGENT les frais d'édition ET les recettes selon des quotes-parts que vous fixez (par défaut 50/50). Document distinct en 8 articles (objet, obligations de chaque partie, partage des frais, partage des recettes et reddition des comptes, durée & territoire, résiliation & force majeure, litiges). À la création / modification, vous saisissez : coût total d'édition, nombre d'exemplaires du 1er tirage, % frais à la charge de l'auteur, % recettes pour l'auteur, prix de vente, périodicité des comptes, durée, territoire. Les trois modèles sont désormais bien distincts : à compte d'éditeur, à compte d'auteur, à compte à demi. Texte éditable sans code via « 📝 Modèles de contrats » (onglet « À compte à demi »).",
      permissionModules: ["contracts"],
      departmentCodes: ["DIRED", "JURID", "FIN", "DG"],
    },
    {
      slug: "2026-10-contrats-compte-auteur-modele-maison",
      version: "2026.10",
      title: "Nouveauté — Contrats : vrai contrat « à compte d'auteur » (modèle maison)",
      body: "Le contrat « à compte d'auteur » est désormais un document distinct et fidèle au modèle de la maison (7 articles : objet, obligations de l'auteur qui finance l'édition, obligations de l'éditeur avec 1er tirage et exemplaires exempts, prérogatives, durée & territoire, vente & rémunération par % logo/distribution, litiges) — et non plus le contrat de prestation générique. À la création (et en modification), vous renseignez les bons champs : frais éditoriaux, nombre d'exemplaires du 1er tirage, coût d'impression par exemplaire, prix de vente minimum, % éditeur (logo), % distribution, durée, territoire. Les trois modèles sont maintenant bien différents : à compte d'éditeur (droits d'auteur), à compte d'auteur (l'auteur finance), et à compte à demi (à venir). Vous pouvez aussi éditer le texte par défaut de ce contrat dans « 📝 Modèles de contrats » (onglet « À compte d'auteur »).",
      permissionModules: ["contracts"],
      departmentCodes: ["DIRED", "JURID", "FIN", "DG"],
    },
    {
      slug: "2026-10-relecture-coquilles-verrouillage",
      version: "2026.10",
      title: "Nouveauté — Relecture BAT1/BAT2 : détection renforcée des coquilles et des noms propres",
      body: "Des coquilles avaient échappé à la relecture automatique (ex. « Paolo Coehlo » au lieu de « Paulo Coelho », un accord « attendu/attendue », un accent « ô/oh »). La cause : le texte était lu par blocs trop longs, où le moteur survolait. Correctif : le manuscrit est désormais lu par tranches beaucoup plus courtes (≈ 7 pages), mot à mot, et le relecteur a pour consigne impérative de vérifier chaque nom propre, auteur, œuvre ou lieu lettre par lettre et de SIGNALER toute graphie douteuse (sans jamais la corriger en silence), ainsi que les petites fautes d'accord, d'accent et de ponctuation. Pour en profiter sur un ouvrage déjà passé, relancez la relecture BAT1/BAT2.",
      permissionModules: ["manuscripts"],
      departmentCodes: ["DIRED", "CORR", "COMLEC", "DG"],
    },
    {
      slug: "2026-10-contrats-modifier-visible-et-circuit",
      version: "2026.10",
      title: "Nouveauté — Contrats : bouton « Modifier » visible et circuit de validation clarifié",
      body: "Un bouton « ✏️ Modifier » est désormais visible directement sur chaque contrat non signé (plus besoin de le chercher dans un menu). Il permet de revenir corriger les renseignements AVANT signature : type, modèle économique, et — pour une prestation / un compte d'auteur — le coût total, l'acompte, le nombre d'exemplaires et les conditions de livraison. Le bouton « Faire avancer » indique maintenant l'étape suivante (ex. « Faire avancer → Relecture juridique ») et une ligne rappelle tout le circuit : En préparation → Relecture juridique → Validation direction → En attente de signature (on signe avec ✍️) → Actif. C'est bien « Faire avancer » qui valide la contractualisation étape par étape ; « Actif » = contrat validé et en vigueur.",
      permissionModules: ["contracts"],
      departmentCodes: ["DIRED", "JURID", "FIN", "DG"],
    },
    {
      slug: "2026-10-contrats-formulaire-coherent-modele",
      version: "2026.10",
      title: "Nouveauté — Contrats : le formulaire s'adapte au type, et le modèle est corrigeable",
      body: "Le formulaire de contrat n'affiche plus que les champs qui ont du sens : « Avance (à-valoir) », « Durée de la cession », « Périodicité des relevés » et « Échéancier de paiement » n'apparaissent QUE pour un contrat à droits d'auteur. Pour une prestation ou un contrat à compte d'auteur, on saisit uniquement coût, acompte, exemplaires et livraison. La « Retenue fiscale » n'apparaît que lorsque c'est la maison qui paie la contrepartie (jamais en compte d'auteur, où c'est l'auteur qui paie). Et vous pouvez désormais CORRIGER le modèle économique d'un contrat non signé via « Modifier / enregistrer » — utile si un contrat affichait « à compte d'éditeur » alors qu'il devait être « à compte d'auteur ».",
      permissionModules: ["contracts"],
      departmentCodes: ["DIRED", "JURID", "FIN", "DG"],
    },
    {
      slug: "2026-10-contrats-modeles-editables-sans-code",
      version: "2026.10",
      title: "Nouveauté — Contrats : modifier les modèles vous-même, sans développeur",
      body: "Nouveau bouton « 📝 Modèles de contrats » (droit « contrats — validation ») : vous y modifiez le TEXTE PAR DÉFAUT de chaque article, pour le contrat d'édition comme pour le contrat de prestation, sans passer par un développeur. Laissez un article vide = texte standard de la maison. Vos textes s'appliquent à tous les contrats à venir ; un ajustement propre à un contrat reste prioritaire. Vous pouvez insérer des champs automatiques comme {{titre}}, {{auteur}}, {{taux}}, {{duree}}, {{cout}}, {{acompte}} qui se remplissent tout seuls à la génération. L'aperçu, l'impression et le PDF reflètent vos modèles.",
      permissionModules: ["contracts"],
      departmentCodes: ["DIRED", "JURID", "FIN", "DG"],
    },
    {
      slug: "2026-10-contrats-document-par-type",
      version: "2026.10",
      title: "Nouveauté — Contrats : le document généré s'adapte au type",
      body: "Le contrat généré correspond désormais au type réel : un contrat d'édition pour l'édition, et un CONTRAT DE PRESTATION (ou « à compte d'auteur ») pour une prestation, une correction, une illustration ou un contrat à compte d'auteur — avec les bonnes clauses (objet, prix et acompte, délais et livraison, obligations, propriété des droits, confidentialité, résiliation, litiges) et les conditions financières de la prestation. Avant, c'était toujours un « contrat d'édition » qui sortait. Le modèle économique s'affiche aussi en tête du contrat. L'aperçu, la modification des textes et l'aperçu cliquable fonctionnent pour les deux types.",
      permissionModules: ["contracts"],
      departmentCodes: ["DIRED", "JURID", "FIN", "DG"],
    },
    {
      slug: "2026-10-contrats-apercu-cliquable",
      version: "2026.10",
      title: "Nouveauté — Contrats : cliquez un article dans l'aperçu pour le modifier",
      body: "Dans la fenêtre « Aperçu & modifier le contrat », l'aperçu est maintenant cliquable : cliquez directement sur un article dans l'aperçu et il s'ouvre aussitôt à l'édition à gauche (la zone de texte se place sur cet article). L'article en cours de modification est surligné en or dans l'aperçu. Plus besoin de chercher le numéro de l'article dans la liste déroulante.",
      permissionModules: ["contracts"],
      departmentCodes: ["DIRED", "JURID", "FIN", "DG"],
    },
    {
      slug: "2026-10-contrats-apercu-et-modification-avant-generation",
      version: "2026.10",
      title: "Nouveauté — Contrats : aperçu complet et modifiable avant de générer",
      body: "Sur un contrat non signé, le menu « Contrat d'édition » propose « 👁 Aperçu & modifier le contrat » : vous voyez le contrat ENTIER à l'écran et, à côté, vous pouvez modifier le texte de n'importe quel article ou ajouter des clauses — l'aperçu se met à jour au fur et à mesure que vous tapez. Quand tout vous convient, vous imprimez ou téléchargez le PDF directement depuis cette fenêtre (ce que vous voyez est ce qui sort). Pensez à « Enregistrer » vos ajustements pour les conserver sur le contrat.",
      permissionModules: ["contracts"],
      departmentCodes: ["DIRED", "JURID", "FIN", "DG"],
    },
    {
      slug: "2026-10-contrats-modele-economique-formulaire-dynamique",
      version: "2026.10",
      title: "Nouveauté — Contrats : modèle économique et formulaire qui s'adapte",
      body: "À la création d'un contrat, vous choisissez désormais le « modèle économique » : à compte d'éditeur, à compte d'auteur, à compte à demi, ou autre. Le formulaire s'adapte tout seul : les paliers de droits d'auteur n'apparaissent QUE lorsqu'ils s'appliquent (par ex. une édition à compte d'éditeur). Pour une prestation (correction, illustration, service) ou un contrat à compte d'auteur, vous renseignez à la place les conditions de la prestation (coût total, acompte, nombre d'exemplaires, livraison) — sans paliers de droits inutiles. Enfin, la fourchette 8–15 % ne s'impose plus qu'à l'édition à compte d'éditeur ; pour les autres contrats, le taux est libre.",
      permissionModules: ["contracts"],
      departmentCodes: ["DIRED", "JURID", "FIN", "DG"],
    },
    {
      slug: "2026-10-parcours-production-contractualisation",
      version: "2026.10",
      title: "Nouveauté — La « Contractualisation » apparaît dans le Parcours de production",
      body: "Sur la fiche d'un ouvrage, le « Parcours de production » affiche désormais l'étape « Contractualisation », juste après la « Validation du BAT Final » et avant l'« Impression » (c'est l'ordre réel du circuit). Elle se marque « En cours » (→) pendant que le contrat est en train d'être établi, « Terminée » (✓) une fois la contractualisation validée, et reste « Verrouillée » (🔒) tant que le BAT n'est pas validé. Vous suivez ainsi d'un coup d'œil où en est le contrat dans la fabrication du livre.",
      permissionModules: ["manuscripts", "contracts"],
      departmentCodes: ["DIRED", "JURID", "FIN", "DG"],
    },
    {
      slug: "2026-10-annotations-severite-pastilles-couleur",
      version: "2026.10",
      title: "Nouveauté — Sévérités C1/C2/C3/S en pastilles colorées dans les annotations",
      body: "Dans les tableaux d'annotations de correction (BAT1/BAT2), la colonne « Sévérité » s'affiche désormais en pastilles colorées, plus lisibles d'un coup d'œil : C1 (bloquante) en rouge, C2 (importante) en ambre, C3 (mineure) en gris neutre, S (suggestion) en or doux — avec un fond assorti et un texte en gras centré. Les couleurs sont celles de la maison (aucun bleu) : on garde la cohérence de la charte Éclosion tout en se rapprochant du rendu soigné que vous souhaitiez. Présentation seule, aucun changement sur le contenu des rapports.",
      permissionModules: ["manuscripts"],
      departmentCodes: ["DIRED", "CORR", "INFOG", "DG"],
    },
    {
      slug: "2026-10-rapports-tableaux-ajustement-contenu",
      version: "2026.10",
      title: "Nouveauté — Les colonnes des tableaux s'adaptent à la longueur du texte",
      body: "Les grands tableaux des rapports (annotations de correction, suivi des corrections) s'ajustent maintenant AUTOMATIQUEMENT au contenu : chaque colonne prend la largeur de son texte le plus long, au lieu d'une largeur fixe qui coupait les mots. Par exemple, la colonne « Sévérité » n'est plus tronquée — sa case s'agrandit pour afficher le mot en entier. Combiné à la mise en page paysage, les cases ne sont plus serrées et tout se lit aisément, comme sur le modèle de rapport de référence.",
      permissionModules: ["manuscripts"],
      departmentCodes: ["DIRED", "CORR", "COMLEC", "INFOG", "DG"],
    },
    {
      slug: "2026-10-rapports-tableaux-annotations-paysage",
      version: "2026.10",
      title: "Nouveauté — Tableaux d'annotations en paysage (lisibles et imprimables)",
      body: "Dans les rapports de relecture (BAT1 et BAT2), le grand tableau des annotations de correction (8 colonnes) s'affiche désormais sur une page en PAYSAGE : il y tient entièrement, les colonnes sont larges et « À corriger » tient sur une ligne — fini les cases serrées et les mots coupés. Le reste du rapport (texte, synthèse, grille de notation) reste en portrait, comme avant. Les rapports d'évaluation, qui n'ont pas de grand tableau d'annotations, restent entièrement en portrait. Cette mise en page s'applique de la même façon au BAT1 et au BAT2.",
      permissionModules: ["manuscripts"],
      departmentCodes: ["DIRED", "CORR", "COMLEC", "INFOG", "DG"],
    },
    {
      slug: "2026-10-avancement-toujours-visible",
      version: "2026.10",
      title: "Nouveauté — Avancement d'une relecture toujours visible (barre animée + chrono)",
      body: "Au lancement d'une relecture (correction) ou d'une évaluation, l'avancement s'affiche désormais en permanence. Explication : le pourcentage chiffré n'est possible que lorsque le travail se découpe en étapes comptables (par exemple la génération du manuscrit corrigé, découpée en tranches, ou la lecture intégrale par segments d'un gros manuscrit). La rédaction du rapport — et une évaluation complète — se fait en une seule passe de l'IA : il n'y a pas d'étapes à compter, donc pas de pourcentage réel à afficher sans l'inventer. À la place, on montre maintenant une petite barre animée « en cours » accompagnée du temps écoulé (⏱ m:ss), pour que vous voyiez toujours que l'analyse progresse. Le pourcentage chiffré, lui, reste affiché dès qu'il est réellement mesurable.",
      permissionModules: ["manuscripts"],
      departmentCodes: ["DIRED", "CORR", "COMLEC", "DG"],
    },
    {
      slug: "2026-10-rapports-tableaux-mieux-presentes",
      version: "2026.10",
      title: "Nouveauté — Tableaux des rapports mieux présentés (plus de mots coupés)",
      body: "Dans les documents Word générés (rapports de relecture, d'évaluation, manuscrit corrigé), les tableaux sont désormais plus lisibles : les colonnes s'ajustent automatiquement à leur contenu (fini les mots coupés en plein milieu), les cases ont plus de marge (elles « respirent »), et une ligne de tableau ne se coupe plus entre deux pages. La présentation reste harmonisée et aux couleurs de la maison. Aucun changement sur le fond des rapports, uniquement la mise en forme.",
      permissionModules: ["manuscripts"],
      departmentCodes: ["DIRED", "CORR", "INFOG", "DG"],
    },
    {
      slug: "2026-10-bat-lecture-integrale-par-segments",
      version: "2026.10",
      title: "Nouveauté — Relectures BAT1 et BAT2 renforcées : lecture intégrale du manuscrit",
      body: "Les lecteurs de correction BAT1 et BAT2 ont été renforcés. Avant, sur un manuscrit volumineux, le moteur n'analysait qu'un « extrait représentatif » (début, milieu, fin) et pouvait passer à côté d'erreurs dans les passages non lus. Désormais, le manuscrit est lu INTÉGRALEMENT, découpé en segments successifs couvrant tout le texte, et le relevé de toutes les anomalies est consolidé dans le rapport (la progression « Lecture intégrale par segments (x/N) » s'affiche pendant le traitement). Le BAT2 ne se contente plus de vérifier les corrections du BAT1 : il relit tout le texte de façon autonome pour découvrir ce que le premier passage n'avait pas vu, et sa note reste proportionnée à la lecture réellement faite (il ne conclut plus qu'un texte est « presque prêt » s'il reste des anomalies). Le nombre d'annotations n'est jamais gonflé ni réduit artificiellement : il reflète les erreurs réellement présentes.",
      permissionModules: ["manuscripts"],
      departmentCodes: ["DIRED", "CORR", "DG"],
    },
    {
      slug: "2026-10-catalogue-couvertures-manquantes-liste",
      version: "2026.10",
      title: "Nouveauté — Liste des couvertures manquantes (pour aller les récupérer, puis les déposer en masse)",
      body: "Dans le Catalogue, au-dessus de « Ajouter les couvertures en masse », une nouvelle rubrique « 🖼️ Couvertures manquantes » recense tous les ouvrages SANS couverture, regroupés par catégorie, avec le compte exact. Un bouton « ⬇ Exporter la liste (CSV) » télécharge un tableau (Titre, Auteur(s), Catégorie, Référence, Année) ouvrable dans Excel. La marche à suivre : exportez la liste, récupérez ces couvertures sur le site d'Éclosion, puis déposez-les toutes d'un coup via « Ajouter les couvertures en masse » — elles se rattachent automatiquement par titre. Les couvertures déjà présentes ne sont jamais touchées. Visible pour les personnes autorisées à gérer les couvertures.",
      permissionModules: ["manuscripts"],
      departmentCodes: ["INFOG", "DIRED", "COM", "DG"],
    },
    {
      slug: "2026-10-enregistrement-infographe-obligatoire",
      version: "2026.10",
      title: "Nouveauté — L'infographe qui suivra le manuscrit se désigne (obligatoirement) dès l'enregistrement",
      body: "Sur la fiche d'enregistrement d'un manuscrit (au moment où il part à l'évaluation), l'éditorial doit désormais indiquer, dans « Traitement éditorial », l'INFOGRAPHE qui suivra l'ouvrage — ce choix n'est plus facultatif, l'enregistrement ne se valide pas sans lui. L'intérêt : le moment venu, à la correction de couverture, le rapport de correction est adressé automatiquement à cet infographe pour intégration, sans avoir à chercher à qui l'envoyer. Le choix reste modifiable ensuite depuis le cycle de correction. Seuls les membres du département Infographie peuvent être choisis.",
      permissionModules: ["manuscripts"],
      departmentCodes: ["DIRED", "INFOG", "DG"],
    },
    {
      slug: "2026-10-sage-fichier-joint-limite-relevee",
      version: "2026.10",
      title: "Nouveauté — Joindre un fichier plus volumineux dans la conversation avec SAGE",
      body: "La lecture des fichiers joints à « Échanger avec SAGE » accepte désormais des documents bien plus longs : jusqu'à l'équivalent d'un manuscrit entier (au lieu d'un gros chapitre). Concrètement, si vous joignez un long rapport ou un ouvrage complet en PDF texte ou Word, SAGE en lit la quasi-totalité avant de répondre. Pour un document vraiment énorme, il lit un large extrait et vous le signale. Rappel : pour faire travailler SAGE sur un manuscrit complet de façon durable, le plus sûr reste de le déposer dans la fiche de l'ouvrage. Réservé, comme SAGE, à la Direction générale et à l'administrateur.",
      permissionModules: [],
      departmentCodes: ["DG"],
      roleCodes: ["ADMIN_GENERAL", "DIR_GENERAL"],
    },
    {
      slug: "2026-10-sage-joindre-un-fichier",
      version: "2026.10",
      title: "Nouveauté — Joindre un fichier dans la conversation avec SAGE",
      body: "Dans « Échanger avec SAGE », vous pouvez maintenant JOINDRE un fichier à vos messages grâce au bouton 📎 à côté de la zone de saisie. SAGE en lit le contenu et vous répond dessus : résumé, avis, comparaison, relecture… Formats pris en charge : PDF (avec texte), Word (.docx) et fichiers texte (.txt, .md, .csv). Si le fichier n'est pas lisible (par exemple un PDF scanné sans texte), SAGE vous le dit au lieu de deviner. Le fichier reste confidentiel : son contenu n'est jamais envoyé à la recherche Web. Réservé, comme SAGE, à la Direction générale et à l'administrateur.",
      permissionModules: [],
      departmentCodes: ["DG"],
      roleCodes: ["ADMIN_GENERAL", "DIR_GENERAL"],
    },
    {
      slug: "2026-10-sage-voix-plus-naturelle",
      version: "2026.10",
      title: "Nouveauté — SAGE écrit de façon plus naturelle, moins « robot »",
      body: "Vous trouviez que SAGE parlait encore trop comme une IA. On a resserré sa manière d'écrire pour qu'elle ressemble à celle d'un vrai éditeur, ou d'un homme du métier qui rédige un rapport : des phrases de longueurs variées (parfois très courtes), moins de listes à puces automatiques, pas de plan annoncé ni de résumé répété à la fin, un avis qui tranche plutôt qu'une synthèse prudente sur tous les angles, et surtout la fin des formules creuses (« il est important de noter que », « n'hésitez pas à »…) et de l'emphase systématique (tout n'est pas « essentiel » ou « incroyable »). Ces règles s'appliquent dans « Échanger avec SAGE » comme dans « SAGE — Éditeur », y compris dans les documents qu'il rédige (fiche de lecture, lettre à l'auteur, rapports). Réservé, comme SAGE, à la Direction générale et à l'administrateur.",
      permissionModules: [],
      departmentCodes: ["DG"],
      roleCodes: ["ADMIN_GENERAL", "DIR_GENERAL"],
    },
    {
      slug: "2026-10-sage-etapes-traitees-et-documents-sur-demande",
      version: "2026.10",
      title: "Nouveauté — SAGE distingue les étapes réellement faites, et ne livre un document que si vous le demandez",
      body: "Deux précisions importantes dans « Échanger avec SAGE ». (1) Étapes : franchir une étape ne veut pas toujours dire que l'ouvrage l'a subie — certaines étapes sont facultatives (expertise, réécriture) et peuvent être PASSÉES quand le manuscrit n'en a pas besoin. SAGE distingue désormais clairement une étape « réalisée » (réellement effectuée) d'une étape « passée sans traitement » (facultative, avec son motif), et il ne dira plus qu'un livre a été expertisé ou réécrit juste parce que l'étape est franchie. (2) Documents : SAGE ne vous envoie plus de fichier spontanément. Il mentionne qu'un document existe, mais il ne vous le fournit en téléchargement QUE si vous le demandez explicitement (« donne-moi le contrat », « je veux le rapport d'évaluation »). Réservé, comme SAGE, à la Direction générale et à l'administrateur.",
      permissionModules: [],
      departmentCodes: ["DG"],
      roleCodes: ["ADMIN_GENERAL", "DIR_GENERAL"],
    },
    {
      slug: "2026-10-sage-dialogue-lit-les-manuscrits",
      version: "2026.10",
      title: "Nouveauté — Dans « Échanger avec SAGE », SAGE lit désormais le texte des manuscrits",
      body: "« Échanger avec SAGE » et « SAGE — Éditeur », c'est le même SAGE. Désormais, dans votre espace de dialogue, SAGE peut LIRE le texte réel de n'importe quel manuscrit déposé dans Eclospace — plus besoin d'ouvrir l'écran de l'ouvrage pour qu'il l'analyse. Demandez-lui par exemple « résume-moi tel manuscrit », « que penses-tu du chapitre 3 de tel ouvrage », « compare le style de ces deux textes » : il va lire le contenu (intégralement, ou en se concentrant sur les passages pertinents pour votre question) et répondre ici, en se fondant sur le texte réellement lu. Si un manuscrit n'a pas de fichier lisible (par exemple un PDF scanné sans texte), il vous le dit au lieu d'inventer. Réservé, comme SAGE, à la Direction générale et à l'administrateur.",
      permissionModules: [],
      departmentCodes: ["DG"],
      roleCodes: ["ADMIN_GENERAL", "DIR_GENERAL"],
    },
    {
      slug: "2026-10-sage-recherche-web",
      version: "2026.10",
      title: "Nouveauté — SAGE peut chercher sur Internet (et cite ses sources)",
      body: "Dans « Échanger avec SAGE », SAGE dispose maintenant d'une vraie recherche sur le Web : il peut vérifier une donnée, une date, une référence ou une actualité, suivre le marché du livre, se renseigner sur un auteur ou un éditeur, quand une question l'exige. Il privilégie les sources fiables (officielles, scientifiques, médias reconnus), les recoupe quand l'enjeu le justifie, et surtout il CITE ses sources : chaque réponse appuyée sur le Web se termine par la liste « Sources consultées » avec les liens. Il ne fabrique jamais une référence ou un lien : s'il ne trouve pas, il le dit. Il n'envoie jamais le contenu d'un manuscrit ni d'information confidentielle à la recherche. Si la recherche n'est pas disponible, il répond quand même avec ce qu'il sait, en le signalant. Pour l'instant cette recherche est active dans l'espace de dialogue DG ; elle pourra être étendue à « SAGE — Éditeur » (vérification documentaire, bibliographie, titrologie) dans un second temps. Réservé, comme SAGE, à la Direction générale et à l'administrateur.",
      permissionModules: [],
      departmentCodes: ["DG"],
      roleCodes: ["ADMIN_GENERAL", "DIR_GENERAL"],
    },
    {
      slug: "2026-10-sage-audit-catalogue-eclospace",
      version: "2026.10",
      title: "Nouveauté — SAGE audite votre catalogue Éclospace",
      body: "Dans « Échanger avec SAGE », un nouveau panneau « 🔎 Audit du catalogue » passe en revue toutes les fiches du catalogue et vous signale, par ordre de priorité, ce qui manque ou cloche : ouvrage sans auteur, résumé absent ou trop court, genre non renseigné, biographie d'auteur manquante, couverture absente, mots-clés manquants, et — pour les ouvrages parus — ISBN ou prix manquant, plus les doublons (titres identiques, ISBN partagé). Chaque point nomme l'ouvrage, l'information actuelle, la correction proposée et le motif. C'est une lecture seule : SAGE ne modifie rien, et les changements sensibles (prix, ISBN, droits) restent soumis à votre validation. Pour l'instant, l'audit porte sur le catalogue interne Éclospace ; la comparaison avec le site public eclosion.cm pourra venir dans un second temps. Réservé, comme SAGE, à la Direction générale et à l'administrateur.",
      permissionModules: [],
      departmentCodes: ["DG"],
      roleCodes: ["ADMIN_GENERAL", "DIR_GENERAL"],
    },
    {
      slug: "2026-10-sage-editeur-culture-genres-titrologie",
      version: "2026.10",
      title: "Nouveauté — SAGE enrichi : culture littéraire, tous les genres, jeunesse africaine, bilinguisme et un livrable « Titrologie »",
      body: "SAGE — Éditeur gagne en expertise. Il mobilise désormais explicitement une culture littéraire africaine ET européenne pour situer un manuscrit et en analyser les ressorts, accompagne TOUS les genres (fiction, jeunesse, essais, autobiographies/documents, ouvrages académiques, écrits professionnels) en appliquant à chacun ses codes, et porte une attention particulière à la littérature jeunesse — y compris africaine (traditions, langues, imaginaires, sans stéréotypes), avec une analyse adaptée à l'âge du lecteur. Son bilinguisme français/anglais est affirmé (correction, révision et traduction dans les deux sens, documents bilingues). Côté actualité : il repère ce qui doit être actualisé dans un texte, mais reste honnête — il ne dispose pas ici de source connectée en temps réel, donc il SIGNALE ce qui est à vérifier sans jamais inventer une date ou un chiffre. Nouveau livrable « TITROLOGIE » dans la section Livrables : à partir du contenu réel de l'ouvrage, SAGE propose 10 titres (et sous-titres), les compare, recommande un titre + un titre alternatif et apprécie le potentiel commercial — en signalant les vérifications restant à faire (titres déjà publiés, disponibilité) plutôt qu'en les inventant. Téléchargeable en PDF. Réservé, comme SAGE, à la Direction générale et à l'administrateur.",
      permissionModules: [],
      departmentCodes: ["DG"],
      roleCodes: ["ADMIN_GENERAL", "DIR_GENERAL"],
    },
    {
      slug: "2026-10-stock-rattachement-selecteur-recherche",
      version: "2026.10",
      title: "Nouveauté — Rattacher un ouvrage absent : recherche de la fiche par son titre",
      body: "Quand vous rattachez un ouvrage signalé « absent du catalogue » à une fiche existante, plus besoin de coller un identifiant technique : un petit panneau s'ouvre sous la demande. Tapez le titre (ou l'auteur, ou l'ISBN), choisissez la bonne fiche dans la liste qui s'affiche, sélectionnez le lieu de stockage, puis cliquez sur « Rattacher ». Le stock est crédité et la demande passe en « Fiche créée & stock rattaché ». La recherche part du titre déjà signalé, il n'y a donc souvent qu'à confirmer.",
      permissionModules: ["manuscripts"],
      departmentCodes: ["STOCK", "DIRED", "DG"],
    },
    {
      slug: "2026-10-sage-competences-direction-editoriale",
      version: "2026.10",
      title: "Nouveauté — SAGE raisonne aussi en directeur éditorial",
      body: "Dans votre espace « Échanger avec SAGE », SAGE ne travaille plus seulement manuscrit par manuscrit : il raisonne désormais comme un directeur éditorial expérimenté quand vous abordez la vie de la maison. Il peut vous aider à formuler et faire respecter la ligne éditoriale, à bâtir et équilibrer un programme (par genre, par collection, par période), à juger l'intérêt et le risque d'un projet à acquérir, à situer un ouvrage dans la chaîne et repérer les goulots, à peser le coût/tirage/prix dans une recommandation, à suivre des indicateurs éditoriaux, et à préparer une note de décision claire. Il s'appuie toujours sur les données RÉELLES de l'ERP et la mémoire validée de la maison : il n'invente aucun chiffre ni aucune parution, et il distingue toujours une idée, une recommandation et une décision — les arbitrages restent les vôtres.",
      departmentCodes: ["DG"],
    },
    {
      slug: "2026-10-bat-preparation-acces-direct",
      version: "2026.10",
      title: "Nouveauté — BAT Final : accès direct à la préparation du bon à tirer",
      body: "Quand la validation du BAT Final est bloquée, le panneau « À faire avant de valider » propose maintenant un bouton « ⬇ Aller à la préparation du bon à tirer » qui vous amène directement à la bonne section. Cette section « BAT Final et contrôle qualité » est désormais ouverte d'emblée (plus besoin de la chercher en bas de la fiche) et visible par tous ceux qui préparent ou signent le BAT (infographie, qualité, direction). C'est là qu'on dépose le fichier final (intérieur + couverture), qu'on coche la liste de contrôle, qu'on dépose le scan signé par l'auteur et qu'on signe — ce qui débloque la 1re signature.",
      permissionModules: ["bat"],
      departmentCodes: ["INFOG", "MAQ", "CQ", "DIRED", "DG"],
    },
    {
      slug: "2026-10-bon-commande-fichier-final-imprimeur",
      version: "2026.10",
      title: "Nouveauté — Bon de commande : le fichier final « bon pour impression » rattaché et téléchargeable",
      body: "Sur un bon de commande, chaque ouvrage référencé (par son ISBN) affiche désormais son FICHIER FINAL « bon pour impression » dès que le BAT de l'ouvrage est signé : un encadré « 📎 Fichier final — bon pour impression » liste, par ouvrage, la date de signature du BAT et deux liens de téléchargement — « Intérieur » et « Couverture ». Le magasin récupère ainsi directement, depuis le bon de commande, les fichiers définitifs validés à transmettre à l'imprimeur, sans aller les chercher dans la fiche de l'ouvrage. Tant que le BAT n'est pas signé, rien n'est proposé (le fichier final n'est pas encore validé).",
      permissionModules: ["stock"],
      departmentCodes: ["STOCK", "INFOG", "DIRED", "DG"],
    },
    {
      slug: "2026-10-bat-signature-auteur-scan-obligatoire",
      version: "2026.10",
      title: "Nouveauté — BAT Final : la signature exige le scan du bon à tirer signé par l'auteur",
      body: "La signature « bon pour impression » du BAT Final demande désormais une PREUVE. Dans la section « BAT Final et contrôle qualité », une fois le dossier prêt pour signature : le service dépose le SCAN (ou la photo) du BAT signé de la main de l'auteur (image ou PDF). Ce n'est qu'alors qu'une case « Je confirme avoir reçu le BAT signé par l'auteur » devient cochable, et que le bouton « Signer le BAT Final (bon pour impression) » s'active. Sans scan déposé, la signature est refusée (contrôle côté serveur). Le scan reste archivé et consultable comme preuve. Ainsi, aucune impression n'est autorisée sans l'accord écrit et signé de l'auteur.",
      permissionModules: ["bat"],
      departmentCodes: ["INFOG", "MAQ", "CQ", "DIRED", "DG"],
    },
    {
      slug: "2026-10-bat-final-fichier-et-controle",
      version: "2026.10",
      title: "Nouveauté — BAT Final : déposer le fichier prêt pour l'imprimeur + liste de contrôle avant de valider",
      body: "La validation du BAT Final est désormais encadrée. Avant la 1re signature, on prépare le BON À TIRER dans la section « BAT Final et contrôle qualité » de la fiche : on choisit le FICHIER FINAL prêt pour l'impression — l'intérieur (texte) ET la couverture — directement parmi les fichiers déjà déposés (fini la saisie d'un identifiant technique), on coche la liste de contrôle prépresse (mentions légales, fonds perdus, dos, code-barres, fiche technique imprimeur…), puis on signe le bon à tirer. Tant que ce n'est pas fait, le bouton « Valider le BAT (1re signature) » reste bloqué, avec une liste claire de ce qu'il manque (fichier intérieur, couverture, liste cochée, bon à tirer signé). Ainsi, aucune impression n'est lancée sans le fichier définitif validé.",
      permissionModules: ["bat", "manuscripts"],
      departmentCodes: ["INFOG", "MAQ", "CQ", "DIRED", "DG"],
    },
    {
      slug: "2026-10-stock-bon-de-commande",
      version: "2026.10",
      title: "Nouveauté — Stock & magasin : bon de commande fournisseur",
      body: "Le pôle Stock & magasin dispose d'une nouvelle rubrique « Bons de commande ». On y établit une commande officielle passée à un imprimeur ou un fournisseur, aux normes d'un bon de commande d'édition : fournisseur (adresse, contact), référence du devis, lieu et date de livraison souhaitée, conditions de paiement, puis les lignes (désignation de l'ouvrage, spécifications d'impression — format, pages, papier, reliure, finition —, quantité et prix unitaire). Le total HT, la TVA et le total TTC se calculent automatiquement. Chaque bon reçoit un numéro (BC-AAAA-NNNN), peut être modifié, supprimé et surtout imprimé/enregistré en PDF avec l'en-tête officiel Éclosion et les zones de signature (éditeur + fournisseur). C'est un document : il n'affecte ni le stock ni la comptabilité.",
      permissionModules: ["stock"],
      departmentCodes: ["STOCK", "SECR", "DIRED", "DG"],
    },
    {
      slug: "2026-10-factures-recherche-ouvrage-et-brouillon",
      version: "2026.10",
      title: "Nouveauté — Facturation : recherche d'ouvrage + brouillons repris à tout moment",
      body: "Deux améliorations à l'établissement des factures (Finance). (1) Pour ajouter un ouvrage à une facture, une BARRE DE RECHERCHE remplace la longue liste déroulante : tapez le titre, ses premières lettres ou l'ISBN, le livre apparaît et s'ajoute en un clic (titre et prix pré-remplis). (2) Vous pouvez enregistrer une facture en BROUILLON, quitter l'écran, puis la REPRENDRE plus tard pour la compléter — ajouter des ouvrages, changer des quantités — sans jamais perdre les données ni créer de doublon. Les brouillons sont listés dans « Factures en cours d'établissement » (client, date, montant provisoire, badge « Brouillon »), avec un bouton « Reprendre / Modifier ». Enregistrer un brouillon n'émet rien : la facture officielle n'est créée qu'avec « Établir la facture » (validation définitive), comme avant.",
      permissionModules: ["finance"],
      departmentCodes: ["FIN", "DG"],
    },
    {
      slug: "2026-10-impression-double-validation-et-tableau",
      version: "2026.10",
      title: "Nouveauté — Impression à deux signatures + étapes « à signer » visibles dans Mes travaux",
      body: "Deux améliorations du circuit de production. (1) Le lancement de l'impression fonctionne désormais comme le BAT Final, à DEUX signatures : l'opérateur de production pose la 1re signature, puis la Direction générale contre-valide (deux personnes différentes) ; l'impression ne démarre qu'une fois contre-validée. (2) Dans « Mes travaux de production », les ouvrages qui attendent VOTRE 1re signature (BAT Final ou Impression) remontent maintenant dans la ligne correspondante, avec la mention « À signer » — avant, ils n'apparaissaient nulle part dans votre tableau et on pouvait croire qu'un manuscrit avait disparu. La contre-validation de la Direction générale reste, elle, dans « Mes validations de production ».",
      permissionModules: ["printing", "bat", "manuscripts"],
      departmentCodes: ["INFOG", "MAQ", "DIRED", "DG"],
    },
    {
      slug: "2026-10-catalogue-corriger-genre",
      version: "2026.10",
      title: "Nouveauté — Catalogue : corriger le genre d'un ouvrage en un clic",
      body: "Sur la fiche d'un ouvrage du catalogue (celle qui s'ouvre au clic), le genre (domaine) peut désormais être corrigé directement : un petit crayon ✏️ à côté du genre ouvre une liste déroulante, vous choisissez le bon domaine, c'est enregistré aussitôt. Pratique après un import de liste où le genre était approximatif (ex. corriger « Roman » en « Poésie »). Aucun besoin d'ouvrir la fiche complète.",
      permissionModules: ["communication"],
      departmentCodes: ["MKT", "COMM", "INFOG", "DIRED", "DG"],
    },
    {
      slug: "2026-10-import-masse-annee-facultative",
      version: "2026.10",
      title: "Nouveauté — Import d'une liste : l'année de parution devient facultative",
      body: "À l'import d'une liste d'ouvrages (Manuscrits → Nouveau manuscrit → Importer une liste), l'année de parution n'est plus obligatoire. Si vous ne la connaissez pas, laissez la colonne « année » vide : l'ouvrage entre quand même au catalogue, avec la mention « année : — », et vous pourrez préciser l'année plus tard sur sa fiche. Seuls le titre, l'auteur et le genre restent indispensables. Auparavant, une seule année manquante empêchait tout l'import de se lancer (le bouton semblait ne rien faire).",
      permissionModules: ["manuscripts"],
      departmentCodes: ["SECR", "DIRED", "COMM", "DG"],
    },
    {
      slug: "2026-10-catalogue-resume-depliable",
      version: "2026.10",
      title: "Nouveauté — Catalogue : résumé masqué, dépliable au clic",
      body: "Sur la fiche d'un ouvrage du catalogue, le résumé n'est plus affiché d'emblée : il est masqué sous un en-tête « Résumé ». Un clic le déroule, un autre le replie. La fiche reste ainsi légère et lisible, et on ouvre le résumé seulement si on veut le lire.",
      audienceAll: true,
      permissionModules: ["communication"],
    },
    {
      slug: "2026-10-import-masse-ouvrages-fonds",
      version: "2026.10",
      title: "Nouveauté — Importer une liste d'ouvrages déjà parus (fichier CSV)",
      body: "Pour alimenter le catalogue rapidement, un nouveau bouton « Importer une liste (fichier) » apparaît dans Manuscrits → Nouveau manuscrit. Vous chargez un fichier CSV (un bouton « Télécharger un modèle » vous donne le format) avec, par ligne : titre, auteur, genre, année (obligatoires) et, si vous les avez, collection, ISBN, tranche d'âge, résumé. Tous les ouvrages de la liste entrent d'un coup au catalogue, classés par domaine et collection, comme ouvrages du fonds. Les doublons de titre sont ignorés automatiquement, une ligne en erreur n'empêche pas les autres, et un récapitulatif indique ce qui a été créé / ignoré / en erreur. Les couvertures et les corrections éventuelles s'ajoutent ensuite sur chaque fiche.",
      permissionModules: ["manuscripts"],
      departmentCodes: ["SECR", "DIRED", "COMM", "DG"],
    },
    {
      slug: "2026-10-catalogue-presentation-vitrine",
      version: "2026.10",
      title: "Nouveauté — Catalogue : présentation « vitrine » des ouvrages",
      body: "Le catalogue des ouvrages adopte une présentation plus soignée, façon vitrine de librairie : couvertures mises en avant, plus grandes, avec un petit badge doré du genre (Roman, Jeunesse, Essai…) incrusté dans le coin de chaque couverture, le titre puis l'auteur en italique en dessous, et un léger effet au survol. Les couleurs restent à la charte Éclosion (or/noir/ivoire). Rien ne change dans la recherche, les filtres et le tri.",
      audienceAll: true,
      permissionModules: ["communication"],
    },
    {
      slug: "2026-10-cycle-couverture-obligatoire-et-ordonne",
      version: "2026.10",
      title: "Nouveauté — Correction couverture : étapes obligatoires et dans l'ordre",
      body: "Côté COUVERTURE aussi, le cycle de correction devient obligatoire et ordonné (comme le texte). Les quatre pièces doivent être déposées, dans l'ordre : 1re correction couverture → retour intégration (BAT2) → 2e correction couverture → couverture corrigée finale. On ne peut pas sauter une étape ni en déposer une avant la précédente (message clair à l'appui), et l'étape Correction ne se clôt qu'une fois la couverture complète (en plus du texte). Comme pour le texte, un fichier déjà déposé reste toujours remplaçable si on s'est trompé.",
      permissionModules: ["manuscripts", "tasks", "production"],
      departmentCodes: ["CORR", "INFOG", "MAQ", "DIRED", "DG"],
    },
    {
      slug: "2026-10-correction-4-etapes-obligatoires-et-anomalies-accordeon",
      version: "2026.10",
      title: "Nouveauté — Correction : 4 étapes obligatoires + anomalies par source (accordéon)",
      body: "Correction en deux temps : les QUATRE étapes sont désormais obligatoires (1re correction, version intégrée, 2e correction/relecture, version corrigée finale). Aucune ne peut être sautée ; l'étape Correction ne se clôt qu'une fois les quatre déposées (plus la couverture corrigée finale). ANOMALIES : les anomalies relevées par l'assistance sont maintenant regroupées par source, en accordéons que l'on déplie/replie — « Texte — BAT1 », « Texte — BAT2 », « Couverture — BAT1 », « Couverture — BAT2 ». On clique un bandeau pour voir ce groupe et traiter chaque anomalie (accepter, modifier, rejeter, à vérifier) comme avant.",
      permissionModules: ["manuscripts", "tasks"],
      departmentCodes: ["CORR", "DIRED", "SECR", "DG"],
    },
    {
      slug: "2026-10-cycle-correction-ordre-et-fiche-modifiable",
      version: "2026.10",
      title: "Nouveauté — Correction : dépôt dans l'ordre + fiche de renseignements corrigeable",
      body: "Correction en deux temps. On ne peut plus déposer la « Version corrigée finale (VCF) » tant que les étapes précédentes (version intégrée, 2e correction/relecture) ne sont pas déposées : un message clair indique ce qui manque. Les étapes se déposent donc dans l'ordre. Un fichier déjà déposé reste TOUJOURS remplaçable — si vous avez mis le mauvais fichier (y compris pour la version finale), le bouton « Remplacer » fonctionne sans blocage. Par ailleurs, la fiche de renseignements des références (ISBN, prix, poids, coût unitaire…) — celle que l'on imprime — peut être corrigée après coup : si une information erronée a été saisie, on la modifie et on réenregistre (nouvelle version). Le Directeur éditorial peut désormais effectuer ces corrections.",
      permissionModules: ["manuscripts", "tasks", "isbn"],
      departmentCodes: ["CORR", "DIRED", "SECR", "DG"],
    },
    {
      slug: "2026-10-fiche-renseignements-impression-prix-editeur",
      version: "2026.10",
      title: "Nouveauté — Impression de la fiche de renseignements + clarté du prix éditeur",
      body: "Fiche ouvrage. Nouveau bouton « 🖨️ Imprimer la fiche de renseignements » (section ISBN, dépôt légal et métadonnées) : il édite une fiche propre et imprimable — titre, ISBN, dépôt légal, prix (public, professionnel, éditeur, promotionnel), poids, volet scolaire — au nom des Éditions Éclosion, utile notamment au Directeur éditorial. PRIX ÉDITEUR : on clarifie sa définition — c'est ce que touche réellement Éclosion par exemplaire une fois retirée la commission du distributeur/diffuseur (à ne pas confondre avec le prix professionnel, qui est ce que paie le revendeur). Le champ se nomme maintenant « Part distributeur/diffuseur (%) » et le prix éditeur se calcule tout seul à partir de ce taux.",
      permissionModules: ["isbn"],
      departmentCodes: ["SECR", "DIRED", "FIN", "DG"],
    },
    {
      slug: "2026-10-fiche-prix-editeur-auto",
      version: "2026.10",
      title: "Nouveauté — Prix éditeur calculé automatiquement + poids au choix (saisie ou simulation)",
      body: "Fiche ouvrage, section « Édition, prix & coût ». Le « Prix éditeur » n'est plus saisi à la main : il se calcule tout seul, comme le prix professionnel, à partir du prix public moins une part que vous choisissez (champ « Part distributeur/diffuseur (%) », par défaut 25 %, modifiable selon le contrat). Changez la part et le prix éditeur se met à jour aussitôt. Côté POIDS : un petit rappel précise les deux façons de faire — soit vous tapez directement le poids en grammes, soit vous le faites estimer avec le simulateur « ⚖️ Estimer le poids » puis vous l'appliquez en un clic.",
      permissionModules: ["isbn"],
      departmentCodes: ["SECR", "DIRED", "FIN", "DG"],
    },
    {
      slug: "2026-10-fiche-prix-pro-remise-et-simulateur-poids",
      version: "2026.10",
      title: "Nouveauté — Prix professionnel calculé (remise paramétrable) + simulateur de poids",
      body: "Fiche ouvrage, section « Édition, prix & coût ». PRIX : le « Prix public » devient « Prix public / PPT » ; le « Prix professionnel » est désormais CALCULÉ automatiquement = PPT − une remise paramétrable (par défaut 25 %, modifiable via le champ « Remise professionnelle (%) ») ; un « Prix promotionnel / autre » reste saisissable. (L'ancien champ « Prix remisé −25 % » a été retiré : il faisait doublon avec le prix professionnel.) POIDS : nouveau simulateur « ⚖️ Estimer le poids » — vous indiquez le nombre de pages, le format, le grammage du papier intérieur et le type de couverture (souple/rigide), le système estime le poids en grammes et vous l'appliquez au champ Poids en un clic (estimation indicative).",
      permissionModules: ["isbn"],
      departmentCodes: ["SECR", "DIRED", "FIN", "DG"],
    },
    {
      slug: "2026-10-anomalies-texte-rapports-longs",
      version: "2026.10",
      title: "Nouveauté — Correction : les anomalies du texte remontent même sur les rapports longs",
      body: "Vous avez constaté que la correction de COUVERTURE générait bien ses anomalies, mais pas toujours la correction de TEXTE (BAT1/BAT2). La cause : un rapport de correction de texte peut lister des DIZAINES d'anomalies ; l'étape qui les transforme en fiches avait une limite de taille trop basse, et le résultat tronqué devenait illisible → aucune fiche. C'est corrigé : la limite a été relevée et, surtout, le système récupère désormais TOUTES les fiches complètes même si la conversion est coupée (plus de « tout ou rien »). Pour un ouvrage déjà corrigé sans fiches, le bouton « 🔧 Récupérer les anomalies manquantes » les régénère.",
      permissionModules: ["manuscripts", "tasks"],
      departmentCodes: ["CORR", "DIRED", "DG"],
    },
    {
      slug: "2026-10-isbn-nouvel-enregistrer-direct",
      version: "2026.10",
      title: "Nouveauté — Nouvel ISBN : bouton « Enregistrer et attribuer » direct",
      body: "Dans le cas « ➕ Enregistrer un nouvel ISBN », après avoir saisi le numéro vous avez maintenant un bouton clair « Enregistrer et attribuer l'ISBN » : un seul clic crée le numéro dans la banque ET le relie à l'ouvrage en cours (plus besoin de passer par « Vérifier » d'abord — la touche Entrée valide aussi). Si le numéro existe déjà ou est pris ailleurs, le système le signale. Une fois le numéro attribué, l'étape « Attribution des références » peut être validée pour avancer. Le bouton « Vérifier » reste disponible pour contrôler un numéro avant de l'enregistrer.",
      permissionModules: ["isbn"],
      departmentCodes: ["SECR", "INFOG", "MAQ", "DIRED", "DG"],
    },
    {
      slug: "2026-10-isbn-rattacher-bouton-clair",
      version: "2026.10",
      title: "Nouveauté — « Rattacher un ISBN déjà paru » : bouton clair « Rattacher l'ISBN »",
      body: "Dans « Rattacher un ISBN déjà paru », le bouton « Voir le dossier » est remplacé par un vrai bouton d'action : « Rattacher l'ISBN ». Un clic relie le numéro existant à l'ouvrage en cours d'enregistrement (c'est le même livre déjà paru, que l'on fait passer par les étapes dans Eclospace). Si l'ISBN est déjà rattaché à cet ouvrage, le système l'indique clairement (« ✓ Déjà rattaché à cet ouvrage ») au lieu de proposer une action inutile. Le numéro reste unique et ses informations (titre, auteur) sont conservées.",
      permissionModules: ["isbn"],
      departmentCodes: ["SECR", "INFOG", "MAQ", "DIRED", "DG"],
    },
    {
      slug: "2026-10-commandes-facturer-autre-multilignes",
      version: "2026.10",
      title: "Nouveauté — Commandes à facturer « Autre » : plusieurs lignes",
      body: "Dans « Commandes à facturer », la catégorie « Autre » permet désormais de saisir PLUSIEURS lignes quand une même commande comporte plusieurs éléments à facturer (prestations, frais…) hors catégories prédéfinies. Un bouton « + Ajouter une ligne » ajoute autant de lignes que nécessaire ; chaque ligne a ses propres champs (désignation, quantité, prix unitaire, montant calculé) et peut être supprimée avant validation. Une seule ligne reste affichée par défaut (inchangé pour qui n'a qu'un élément). Le total se calcule automatiquement, les lignes sont intégrées à la même commande et reprises telles quelles sur la facture. Ces lignes « Autre » ne génèrent pas de droits d'auteur (ce ne sont pas des ouvrages).",
      permissionModules: ["finance", "commercial"],
      departmentCodes: ["FIN", "DG"],
    },
    {
      slug: "2026-10-bilan-mensuel-tracabilite",
      version: "2026.10",
      title: "Nouveauté — Bilan mensuel : cliquer une ligne pour voir l'opération d'origine",
      body: "Dans le « Bilan mensuel (détaillé) », chaque ligne d'entrée ou de sortie est désormais cliquable : elle se déplie et montre l'opération à l'origine du mouvement. Pour un encaissement éditorial, on voit la fiche complète du reçu (type, prestation, payeur/auteur, ouvrage, montant, mode, date, statut, et QUI l'a initié / contrôlé / comptabilisé, avec la référence comptable). Pour les autres mouvements (dépense, décaissement), on voit le détail de l'écriture. Cela garantit la traçabilité et le rapprochement : depuis le bilan, on remonte toujours à la source.",
      permissionModules: ["finance"],
      departmentCodes: ["FIN", "DG"],
    },
    {
      slug: "2026-10-bilan-mensuel-detaille",
      version: "2026.10",
      title: "Nouveauté — Bilan mensuel financier détaillé (par mois, ligne par ligne)",
      body: "Nouvel écran « Bilan mensuel (détaillé) » dans le pôle Finance. On choisit le MOIS et l'ANNÉE, et le système construit l'état de trésorerie à partir des écritures réelles : 1) une SYNTHÈSE (solde initial, total des entrées, total des sorties, solde net, solde final) ; 2) le DÉTAIL des ENTRÉES ligne par ligne (date · référence · libellé · origine · montant) — encaissements éditoriaux validés, règlements clients, autres recettes ; 3) le DÉTAIL des SORTIES ligne par ligne (date · référence · libellé · catégorie · montant) — dépenses validées, droits d'auteur versés, etc. ; 4) la SITUATION du mois affichée clairement : « EXCÉDENTAIRE — excédent de … » ou « DÉFICITAIRE — déficit de … ». Solde net = entrées − sorties ; solde final = solde initial + solde net (solde de trésorerie, distinct d'un résultat comptable). Chaque mois est isolé et le solde se chaîne d'un mois à l'autre.",
      permissionModules: ["finance"],
      departmentCodes: ["FIN", "DG"],
    },
    {
      slug: "2026-10-encaissements-editoriaux-bilan-daf",
      version: "2026.10",
      title: "Nouveauté — Encaissements éditoriaux : validés par la Finance, ils alimentent le bilan",
      body: "Les encaissements éditoriaux (frais de dépôt de manuscrit, frais de travaux éditoriaux…) sont désormais reliés aux états financiers. 1) Dès qu'un encaissement est enregistré par l'éditorial, la Direction financière (DAF) reçoit une ALERTE (montant, libellé, date, origine, référence). 2) L'encaissement n'a AUCUN impact financier tant qu'il n'est pas validé : il doit être contrôlé puis COMPTABILISÉ par la Finance. 3) À la comptabilisation, le système crée automatiquement une ENTRÉE financière datée du jour de l'encaissement — elle apparaît dans le bilan du mois correspondant, sans ressaisie et sans risque de double saisie (une seule entrée par reçu). La référence du reçu est conservée sur l'entrée pour la traçabilité. (La présentation détaillée du bilan mensuel — lignes par ligne, solde du mois, excédent/déficit — arrive dans une prochaine étape.)",
      permissionModules: ["paiements_auteurs", "finance"],
      departmentCodes: ["SECR", "DIRED", "FIN", "DG"],
    },
    {
      slug: "2026-10-isbn-rattacher-deja-paru-recherche",
      version: "2026.10",
      title: "Nouveauté — Rattacher un ISBN déjà paru : recherche dans le catalogue",
      body: "À l'étape ISBN, le cas « 📘 Rattacher un ISBN déjà paru » ouvre maintenant une RECHERCHE directement dans les ouvrages DÉJÀ PARUS / ISBN déjà attribués enregistrés dans le système (le catalogue existant — rien à importer). Tapez le titre, l'auteur ou le numéro : le livre s'affiche (titre · auteur · ISBN · format). Si l'ISBN n'est lié à aucun ouvrage, un bouton « Rattacher » le relie au dossier en cours (sans doublon ni ressaisie, titre/auteur conservés pour la traçabilité). S'il est déjà rattaché à un autre ouvrage, le système l'indique et propose « Voir le dossier » (un ISBN déjà pris n'est jamais réutilisé).",
      permissionModules: ["isbn"],
      departmentCodes: ["SECR", "INFOG", "MAQ", "DIRED", "DG"],
    },
    {
      slug: "2026-10-isbn-attribution-par-cas",
      version: "2026.10",
      title: "Nouveauté — Attribuer un ISBN : on choisit d'abord le CAS du dossier",
      body: "Quand vous cliquez « + Attribuer un ISBN », l'écran vous demande maintenant d'abord : « Quel est le cas de ce dossier ? » et vous choisissez la situation qui correspond : ✅ Attribuer un ISBN disponible (la liste des numéros libres s'affiche, un clic « Attribuer ») ; 📘 Rattacher un ISBN déjà paru (les numéros enregistrés sans ouvrage lié s'affichent, un clic « Rattacher ») ; ➕ Enregistrer un nouvel ISBN absent de la banque (vous saisissez le numéro, il est créé puis attribué) ; 🔎 Vérifier un numéro précis (le système dit s'il est disponible, déjà attribué ailleurs, annulé, ou déjà rattaché à cet ouvrage). Plus besoin de deviner comment faire : on part du cas réel de l'ouvrage, et l'outil adapté apparaît. Les blocages de sécurité restent (un numéro déjà attribué à un autre ouvrage ou annulé ne peut pas être réutilisé).",
      permissionModules: ["isbn"],
      departmentCodes: ["SECR", "INFOG", "MAQ", "DIRED", "DG"],
    },
    {
      slug: "2026-10-paie-cloture-apres-validation-dg",
      version: "2026.10",
      title: "Nouveauté — Paie : clôture impossible tant que le Directeur général n'a pas validé",
      body: "Correctif important. Le livre de paie d'un mois ne peut plus être clôturé (figé) tant que la Direction générale n'a pas VALIDÉ la paie de ce mois. Avant, la clôture pouvait être faite juste après la préparation ou la soumission — c'est corrigé. Tant que le mois n'est pas validé par le DG, le bouton « Clôturer la période » n'apparaît pas et un message clair l'explique : « Clôture indisponible : la paie de ce mois n'est pas encore validée par la Direction générale. » Le circuit reste : préparer → soumettre au DG → validation du DG → clôture.",
      permissionModules: ["paie"],
      departmentCodes: ["RH", "FINANCE", "DG"],
    },
    {
      slug: "2026-10-isbn-attribution-par-type-et-depot-modifiable",
      version: "2026.10",
      title: "Nouveauté — Attribuer un ISBN en choisissant son type + corriger un dépôt légal",
      body: "Deux améliorations sur la fiche « ISBN, dépôt légal et métadonnées ». 1) Quand vous cliquez « + Attribuer un ISBN », l'écran propose d'abord les TYPES d'ISBN de la banque avec leur nombre — Disponibles, Déjà attribués, Annulés. Vous cliquez sur un type et la liste des ISBN de ce type s'affiche : sur un ISBN « Disponible », un bouton « Attribuer » le lie directement à l'ouvrage ; un ISBN attribué mais sans ouvrage lié (déjà paru) propose « Rattacher » ; les ISBN déjà pris ou annulés sont montrés pour information. La saisie/recherche d'un numéro précis et la génération du prochain numéro restent possibles en dessous. 2) Une fiche de dépôt légal déjà enregistrée peut maintenant être CORRIGÉE (bouton « Modifier » : pays, organisme, nombre d'exemplaires, statut) — plus besoin de la recréer en cas d'erreur de saisie.",
      permissionModules: ["isbn"],
      departmentCodes: ["SECR", "INFOG", "MAQ", "DIRED", "DG"],
    },
    {
      slug: "2026-10-isbn-chargement-admin",
      version: "2026.10",
      title: "Nouveauté — Chargement des ISBN : une tranche disponible chargée + un écran admin",
      body: "Deux choses. 1) La tranche d'ISBN disponibles de la maison (978-9956-0-7966-7 → 978-9956-0-7985-8) est désormais chargée dans la Banque des ISBN, au statut « disponible » — prête à être attribuée. 2) Nouvel écran Administrateur « Chargement des ISBN » (menu Production) : quand vous recevez une nouvelle tranche de l'agence, vous collez la liste (un numéro par ligne) OU vous générez une séquence (ex. 978-9956-0-7986 et les suivants) — le chiffre de contrôle est calculé tout seul. Chaque numéro est vérifié avant d'entrer (13 chiffres + chiffre de contrôle juste), les doublons et les numéros déjà en banque sont signalés, et vous voyez un récapitulatif clair : combien chargés, combien déjà présents, lesquels refusés et pourquoi. Un ISBN n'est jamais réutilisé.",
      permissionModules: ["isbn"],
      departmentCodes: ["SECR", "DIRED", "DG"],
    },
    {
      slug: "2026-09-rh-absences-suivi",
      version: "2026.09",
      title: "Nouveauté — Suivi des absences amélioré",
      body: "Le registre des absences affiche désormais le NOM du salarié demandeur, avec un bouton « Voir » ouvrant la fiche complète (motif, période, validateur, date de décision, référence). Vous pouvez générer une notification de décision (PDF à en-tête Éclosion) et l'envoyer par e-mail au salarié (renseignez son e-mail sur sa fiche).",
      permissionModules: ["presences", "rh"],
      departmentCodes: ["RH"],
    },
    {
      slug: "2026-09-editorial-evaluation-ia",
      version: "2026.09",
      title: "Nouveauté — Évaluation éditoriale assistée par l'IA affinée",
      body: "Dans « Mes lectures » : le type de manuscrit adapte la grille, les curseurs de note se pré-alignent sur le rapport IA, l'adéquation à la ligne éditoriale est recadrée par collection, et les rapports d'évaluation vont désormais de A à M sans coupure. Nouvelle recommandation « Rejet avec encouragement à retravailler ».",
      permissionModules: ["comite_lecture", "decision_editoriale"],
      departmentCodes: ["COMLEC", "DIRED"],
    },
    {
      slug: "2026-09-rh-types-contrat-preemploi-essai",
      version: "2026.09",
      title: "Nouveauté — Types de contrat « Pré-emploi » et « Essai »",
      body: "Dans la fiche d'un collaborateur → « Contrats de travail », la liste des types de contrat s'enrichit de « Pré-emploi » (contrat/stage de pré-emploi, ex. jeune diplômé en première expérience) et « Essai » (contrat d'essai court), en plus de CDI, CDD, Stage et Prestation.",
      permissionModules: ["rh"],
      departmentCodes: ["RH"],
    },
    {
      slug: "2026-09-cachets-signature-documents",
      version: "2026.09",
      title: "Nouveauté — Cachets officiels et signature du DG sur les documents",
      body: "Les lettres de décision éditoriale envoyées par e-mail à l'auteur portent désormais le cachet « Direction éditoriale ». Les contrats d'auteur portent le cachet « Direction générale », la signature manuscrite du DG et le nominatif (à la bonne taille, calé près de la signature). Tout est réglable dans Réglages → Cachets & signature : téléversement des images et interrupteur d'apposition automatique sur les contrats (désactivable pour signer à la main).",
      permissionModules: ["contracts", "decision_editoriale"],
      departmentCodes: ["DIRED", "COMLEC", "JURID"],
    },
    {
      slug: "2026-09-editorial-ia-expertise-reecriture",
      version: "2026.09",
      title: "Nouveauté — Assistants IA « Expertise scientifique » et « Réécriture »",
      body: "Sur la fiche d'un manuscrit (à partir de la Planification), deux assistants sont disponibles. « Expertise scientifique IA » produit un rapport structuré (grille en 18 points) et une proposition d'avis — à valider, jamais une décision. « Réécriture IA » produit une version réécrite (l'original n'est jamais modifié) avec préservation de la voix de l'auteur : vous pouvez comparer l'avant/après côte à côte, choisir les livrables à télécharger, et retirer les essais non retenus dans une corbeille (restaurables). Un nouveau menu « Réécriture » complète « Expertise scientifique ». À activer par l'administration dans Réglages → IA éditoriale.",
      permissionModules: ["comite_lecture", "decision_editoriale", "manuscripts"],
      departmentCodes: ["DIRED", "COMLEC", "CORR", "EXPERT"],
    },
    {
      slug: "2026-09-commercial-commande-depuis-stock",
      version: "2026.09",
      title: "Nouveauté — Enregistrer une commande et générer le bon de livraison",
      body: "L'écran « Nouvelle commande » est désormais accessible aussi depuis le Stock (identique au Commercial). Le parcours : enregistrez une commande client (client, ouvrage, quantité) — elle est confirmée — puis, dans la carte « Livraisons » juste en dessous, créez la livraison (quantités + transporteur) et imprimez le bon de livraison à faire signer à la réception. Quel que soit l'écran, la commande conserve toujours la trace de qui l'a initiée.",
      permissionModules: ["commercial", "stock"],
      departmentCodes: ["COM", "STOCK"],
    },
    {
      slug: "2026-09-contrat-ajuster-avant-impression",
      version: "2026.09",
      title: "Nouveauté — Ajuster un article ou une clause du contrat avant impression",
      body: "Depuis l'aperçu du contrat (Contrats & droit d'auteur), tant que le contrat n'est PAS signé, vous pouvez « Ajuster le contrat avant impression » : réécrire le texte d'un article standard (avec « Rétablir le texte standard » pour revenir au modèle) et ajouter / modifier / retirer / réordonner les clauses additionnelles. Le reste du modèle légal reste standard. Un contrat signé ou actif est verrouillé (un avenant reste la voie de modification). Chaque ajustement est tracé.",
      permissionModules: ["contracts"],
      departmentCodes: ["JURID", "DIRED"],
    },
    {
      slug: "2026-09-manuscrit-anti-doublon-doublons",
      version: "2026.09",
      title: "Nouveauté — Anti-doublon renforcé + écran « Doublons potentiels »",
      body: "L'enregistrement d'un manuscrit refuse désormais un doublon même si le titre ne diffère que par les accents, un trait d'union, la ponctuation, la casse ou les espaces (« Management de la Santé du bien-être » ≡ « management de la sante du bien etre »). Un nouvel écran « Doublons potentiels » (Nettoyage, administration) regroupe les fiches partageant un même titre normalisé, signale celle qui porte un contrat/ISBN/finances (à conserver) et permet de retirer le doublon accidentel (corbeille, réversible).",
      permissionModules: ["manuscripts"],
      departmentCodes: ["DIRED", "COMLEC"],
    },
    {
      slug: "2026-09-decision-une-par-jour",
      version: "2026.09",
      title: "Nouveauté — Une seule décision éditoriale par manuscrit et par jour",
      body: "Pour éviter les doublons dans l'historique des décisions, le système refuse désormais une 2ᵉ décision éditoriale sur le même manuscrit le même jour (message explicite indiquant la décision déjà rendue). Une nouvelle décision reste possible un autre jour — par exemple après réception d'une version révisée.",
      permissionModules: ["decision_editoriale"],
      departmentCodes: ["DIRED"],
    },
    {
      slug: "2026-09-textes-colles-mise-en-forme",
      version: "2026.09",
      title: "Nouveauté — Les textes collés sont remis en forme automatiquement",
      body: "Quand vous copiez-collez un texte dont les retours à la ligne ont été perdus (phrases collées, intertitres soudés), il est désormais remis en forme automatiquement : espaces rétablis entre les phrases, paragraphes reconstitués. Cela s'applique à l'« Appréciation générale » du rapport de lecture (intertitres du rapport isolés), à la motivation et au message à l'auteur d'une décision éditoriale, et aux clauses de contrat. Les rapports déjà saisis s'affichent proprement à l'impression, sans ressaisie ; un bouton « Reformater » est disponible sur l'appréciation.",
      permissionModules: ["comite_lecture", "decision_editoriale", "contracts"],
      departmentCodes: ["COMLEC", "DIRED", "CORR", "JURID"],
    },
    {
      slug: "2026-09-planification-planning-projet",
      version: "2026.09",
      title: "Nouveauté — Planning du projet intégré (étape Planification)",
      body: "À l'étape Planification, plus besoin de préparer un fichier ailleurs puis de le téléverser : renseignez le planning directement dans Eclospace (responsable, dates, objectifs, activités datées avec priorité, statut, dépendances et observations). Le système calcule la durée de chaque activité, la durée globale et l'avancement. Après enregistrement, le planning est lié au projet et devient un document officiel : aperçu + impression + PDF à en-tête Éclosion, avec en bas à droite le bloc « Direction éditoriale » (signature + cachet enregistré dans le système). Options de sortie habituelles : numérique, avec papier à en-tête intégré, ou sur papier à en-tête vierge.",
      permissionModules: ["manuscripts"],
      departmentCodes: ["DIRED", "COMLEC"],
    },
    {
      slug: "2026-09-paie-rattachement-periode",
      version: "2026.09",
      title: "Nouveauté — Paie : chaque bulletin rattaché à son mois",
      body: "La paie d'un salarié n'apparaît plus que dans le mois où elle a été réellement créée : plus de « contamination » d'un mois sur l'autre, et aucune génération automatique pour les mois à venir (chaque mois se prépare avec « Préparer le mois »). Sur un mois encore ouvert, vous pouvez retirer un bulletin (bouton « Retirer ») ; les mois clôturés restent figés. Et la clôture liste bien TOUS les salariés ayant une fiche pour le mois — y compris un salarié parti depuis.",
      permissionModules: ["paie"],
      departmentCodes: ["RH", "FIN"],
    },
    {
      slug: "2026-09-remise-ajout-ouvrage-catalogue",
      version: "2026.09",
      title: "Nouveauté — Ajouter un ouvrage au catalogue depuis la remise",
      body: "Au moment de remettre des exemplaires à un commercial, si l'ouvrage n'est pas encore au catalogue, un lien « L'ajouter au catalogue » ouvre un mini-formulaire (titre obligatoire, ISBN / auteur / prix facultatifs). L'ouvrage est créé dans le catalogue central (pas un catalogue à part) et aussitôt sélectionné pour la remise. Un contrôle évite les doublons (par titre et par ISBN) et propose de reprendre la fiche existante le cas échéant.",
      permissionModules: ["stock", "commercial"],
      departmentCodes: ["STOCK", "COM"],
    },
    {
      slug: "2026-09-bilan-date-encaissement",
      version: "2026.09",
      title: "Nouveauté — Bilan de trésorerie : date réelle de l'encaissement",
      body: "En enregistrant un encaissement, vous pouvez indiquer sa « Date d'encaissement » réelle (par défaut aujourd'hui, date future refusée). C'est cette date qui range l'entrée dans le bon mois du bilan : le bilan de trésorerie se ventile désormais correctement par mois, trimestre et semestre (et non plus « tout dans le mois de saisie »).",
      permissionModules: ["finance"],
      departmentCodes: ["FIN"],
    },
    {
      slug: "2026-09-depenses-contre-validation-dg",
      version: "2026.09",
      title: "Nouveauté — Dépenses : contre-validation de la Direction générale",
      body: "Toute dépense est validée par deux personnes : la Finance (DAF) d'abord, la Direction générale ensuite. Pour le DG, une carte « Dépenses à contre-valider (Direction générale) » apparaît en tête de sa page Direction générale (affichée même à vide), avec le bouton « Valider (DG) » sur chaque dépense en attente — à ne pas confondre avec « Factures à valider (au-dessus du seuil) », qui est une autre fonction. Une notification est poussée au DG dès qu'une dépense attend sa contre-validation.",
      permissionModules: ["finance"],
      departmentCodes: ["FIN", "DG"],
    },
    {
      slug: "2026-09-stock-par-ouvrage",
      version: "2026.09",
      title: "Nouveauté — Stock par ouvrage : tableau récapitulatif, seuils et réappro conseillé",
      body: "Nouvel écran « Stock par ouvrage » en tête du pôle Stock : une ligne par ouvrage, tous les chiffres calculés automatiquement à partir des mouvements réels (stock initial, entrées, retours, sorties, ajustements, physique, réservé, disponible, en dépôt, en transit, défectueux). Vous réglez par ouvrage vos seuils (alerte, réapprovisionnement), le stock cible et la quantité minimale de réimpression (bouton « Paramètres »). Le statut passe automatiquement en Alerte / À réapprovisionner / Rupture. Le bouton « Détail » ouvre la fiche de l'ouvrage avec la rotation (ventes par mois, couverture en mois) et une quantité de réapprovisionnement conseillée, expliquée pas à pas. Le tableau, large, se fait glisser du doigt.",
      permissionModules: ["stock", "commercial"],
      departmentCodes: ["STOCK", "COM"],
    },
    {
      slug: "2026-09-paie-bulletin-coherent-cloture",
      version: "2026.09",
      title: "Nouveauté — Paie : le bulletin, la génération et la clôture affichent le même net",
      body: "Le bulletin de paie d'un salarié tient désormais compte de TOUTES les données du mois (primes, heures sup, absences, avances, prêts, retards, sanctions, autres retenues et lignes libres), exactement comme la grille de génération, la soumission pour clôture et la clôture mensuelle. Un même mois validé produit donc le même « net à payer » partout — fini l'écart entre la fiche de paie et le montant utilisé pour la clôture. Une seule source de vérité : la paie réellement enregistrée pour le mois.",
      permissionModules: ["paie"],
      departmentCodes: ["RH", "FIN"],
    },
    {
      slug: "2026-09-stock-commercial-detail-mouvements",
      version: "2026.09",
      title: "Nouveauté — Stock commercial : voir le détail des exemplaires d'un commercial",
      body: "Dans « Stock commercial », cliquez sur le nom d'un commercial pour dérouler le DÉTAIL de ses mouvements : chaque remise reçue, chaque vente et chaque retour (date, ouvrage, quantité, nature, par qui). Un contrôle de cohérence est affiché : reçus − vendus − retournés − offerts − pertes = exemplaires détenus (à justifier). Vous voyez ainsi exactement d'où vient le total « Reçus » — utile pour vérifier « le magasin a remis X, le commercial en détient Y ».",
      permissionModules: ["stock", "commercial"],
      departmentCodes: ["STOCK", "COM"],
    },
    {
      slug: "2026-09-paie-controle-avant-cloture",
      version: "2026.09",
      title: "Nouveauté — Paie : récapitulatif de contrôle avant soumission",
      body: "Avant de soumettre la paie du mois au Directeur général, un récapitulatif de contrôle s'ouvre : la liste de chaque salarié avec son brut, ses retenues et son net à payer, les totaux du mois, et les éventuelles anomalies (bloquantes ou simples points à vérifier). Le net affiché est exactement celui du bulletin et de la clôture (source unique). La soumission reste bloquée tant qu'une anomalie bloquante n'est pas corrigée — pour figer un mois sans mauvaise surprise.",
      permissionModules: ["paie"],
      departmentCodes: ["RH", "FIN"],
    },
    {
      slug: "2026-09-correction-choisir-correcteur",
      version: "2026.09",
      title: "Nouveauté — Correction éditoriale : choisir / changer qui fait la correction",
      body: "Dans « Correction éditoriale », une colonne « Correcteur » indique à qui la correction est confiée, et la Direction éditoriale peut la (ré)attribuer d'un clic (« Assigner » / « Changer »). La liste propose les profils habilités à corriger — correcteurs, relecteurs (comité de lecture), direction éditoriale et assistant éditorial : un infographe ou un maquettiste ne peut jamais être affecté à la correction par erreur. La personne choisie reçoit une notification. Pratique pour corriger une affectation erronée sans repasser par une validation d'étape.",
      permissionModules: ["manuscripts"],
      departmentCodes: ["DIRED", "CORR"],
    },
    {
      slug: "2026-09-etape-choisir-maquettiste-infographe",
      version: "2026.09",
      title: "Nouveauté — Mise en page & infographie : choisir qui traite chaque ouvrage",
      body: "Sur les écrans « Maquette & mise en page » et « Infographie & couvertures », une colonne « Assigné à » indique qui traite l'ouvrage, avec « Assigner » / « Changer » pour choisir la personne d'un clic — par ouvrage. La liste ne propose que les profils du bon métier : les maquettistes pour la mise en page, les infographes pour l'infographie (un infographe ne peut pas être affecté à la mise en page, et inversement). La personne choisie est notifiée. Même principe que le choix du correcteur en Correction éditoriale.",
      permissionModules: ["manuscripts"],
      departmentCodes: ["DIRED", "MAQ", "INFOG"],
    },
    {
      slug: "2026-09-mes-corrections-ecran-complet-ia-bat",
      version: "2026.09",
      title: "Nouveauté — Mes corrections : l'écran complet par ouvrage (assistance IA + BAT)",
      body: "Dans « Mes corrections », chaque ouvrage confié ouvre maintenant son écran de travail complet, sous « 🤖 Assistance IA & BAT déposés ». Vous pouvez lancer la relecture assistée (BAT1, BAT2, couverture) directement depuis votre boîte, suivre l'avancement, puis récupérer les BAT produits (manuscrit corrigé + rapport) dans « 📦 Générer les livrables » — prêts à télécharger, corriger, puis redéposer en « À remettre ». Plus besoin d'ouvrir la fiche complète de l'ouvrage : tout est là, dans votre espace.",
      permissionModules: ["tasks"],
      departmentCodes: ["CORR", "COMLEC", "DIRED"],
    },
    {
      slug: "2026-09-etape-choisir-isbn-bat-impression",
      version: "2026.09",
      title: "Nouveauté — ISBN, BAT Final & Impression : choisir qui traite chaque ouvrage",
      body: "Le choix de la personne affectée s'étend aux étapes « ISBN & dépôt légal », « BAT Final & contrôle qualité » et « Impression ». Sur chacun de ces écrans, la colonne « Assigné à » indique qui traite l'ouvrage, avec « Assigner » / « Changer » pour choisir d'un clic — par ouvrage. La liste ne propose que les profils du bon métier : le secrétariat/assistant éditorial pour l'ISBN, le contrôle qualité pour le BAT Final, la production pour l'impression. La personne choisie est notifiée. Même principe que pour la correction et la mise en page.",
      permissionModules: ["manuscripts"],
      departmentCodes: ["SECR", "CQ", "IMPR", "DIRED"],
    },
    {
      slug: "2026-09-mes-corrections-circuit-complet-bat",
      version: "2026.09",
      title: "Nouveauté — Mes corrections : le circuit complet BAT, du début à la fin",
      body: "L'écran « Mes corrections » devient le poste de travail complet, cohérent du début à la fin. Sous « 🤖 Écran de correction », vous trouvez : (1) la matière à corriger (manuscrit + couvertures 1ère/dos/4ème) ; (2) le cycle en deux temps avec relais correcteur ↔ intégrateur (1re correction → version intégrée → 2e correction → version corrigée finale), chacun voyant « à qui la main » ; (3) l'assistance IA branchée sur la BONNE matière : la BAT1 lit le manuscrit à corriger, la BAT2 lit la version intégrée du 1er passage (plus jamais l'original), la couverture lit les couvertures à corriger. L'intégrateur est la Direction éditoriale ou l'Assistant éditorial. La version corrigée finale est reprise par la Maquette/Infographie.",
      permissionModules: ["tasks"],
      departmentCodes: ["CORR", "COMLEC", "DIRED", "SECR"],
    },
    {
      slug: "2026-09-moteur-correction-editoriale-ia",
      version: "2026.09",
      title: "Nouveauté — Assistance de correction éditoriale IA : la méthode s'adapte à l'ouvrage",
      body: "L'assistance IA de correction devient un vrai moteur éditorial. On choisit le TYPE d'ouvrage (roman, poésie, scientifique, jeunesse, droit…) et le SUPPORT ; la grille de contrôle adaptée se charge automatiquement, avec les sévérités officielles C1 (bloquant), C2 (important), C3 (mineur) et S (suggestion). La 2e relecture (BAT2) reçoit maintenant le rapport de la 1re et pointe, correction par correction, ce qui a été intégré, non intégré, partiellement, modifié, ou les nouvelles anomalies — au lieu de refaire la 1re. La couverture est analysée en trois faces (1ère, dos, 4ème) avec cohérence couverture/intérieur et ISBN. Les grilles par type d'ouvrage sont ENTIÈREMENT modifiables dans Paramètres, et on peut ajouter un nouveau type sans rien casser.",
      permissionModules: ["manuscripts", "tasks"],
      departmentCodes: ["CORR", "COMLEC", "DIRED", "SECR", "CQ"],
    },
    {
      slug: "2026-09-correction-ia-rapports-tableaux-officiels",
      version: "2026.09",
      title: "Nouveauté — Rapports de correction : tableaux et statuts officiels",
      body: "Les rapports de l'assistance de correction éditoriale suivent désormais exactement le modèle Éclosion. Les annotations sont présentées en tableau avec la Sévérité (C1 bloquant · C2 important · C3 mineur · S suggestion), l'emplacement, le constat, la correction proposée, la justification et le statut. En 2e relecture, le suivi des corrections de la 1re passe indique, pour chaque point, un résultat clair : CORRIGÉE · NON CORRIGÉE · PARTIELLEMENT CORRIGÉE · CORRECTION MODIFIÉE · NOUVELLE ANOMALIE. La couverture est analysée face par face (1ère · dos · 4ème) avec une colonne « Face » dans le tableau. Enfin, plus aucune mention d'outil n'apparaît dans les documents livrés (rapports d'expertise et de réécriture inclus) : ils sont présentés comme des propositions à valider par la maison.",
      permissionModules: ["manuscripts", "tasks"],
      departmentCodes: ["CORR", "COMLEC", "DIRED", "SECR", "CQ"],
    },
    {
      slug: "2026-09-correction-ia-validation-par-anomalie",
      version: "2026.09",
      title: "Nouveauté — Correction IA : valider les anomalies une par une",
      body: "Dans « Mes corrections », les anomalies relevées par l'assistance IA s'affichent maintenant sous forme de fiches à traiter (« Anomalies à traiter »). Pour chacune, quatre boutons : ✅ Accepter · ✏️ Modifier (on écrit la correction retenue) · ❌ Rejeter (avec motif) · 🔎 À vérifier. Un récapitulatif indique combien restent à traiter, acceptées, rejetées… et vous pouvez filtrer. « Accepter » enregistre la décision — l'intégrateur applique ensuite la correction dans le fichier. Chaque décision est tracée (qui, quand) et aucune relecture ne remplace une autre : la 1re et la 2e passe gardent leurs propres anomalies.",
      permissionModules: ["tasks", "manuscripts"],
      departmentCodes: ["CORR", "COMLEC", "DIRED", "SECR", "CQ"],
    },
    {
      slug: "2026-09-stock-commercial-detail-rafraichi",
      version: "2026.09",
      title: "Nouveauté — Stock commercial : le détail se rafraîchit à chaque clic",
      body: "Dans « Stock commercial », quand on clique sur un commercial pour voir les livres qu'il a reçus, la liste est désormais rechargée à chaque ouverture. Correction d'un souci signalé : une remise enregistrée par le magasin n'apparaissait pas tout de suite quand on rouvrait la fiche du commercial (l'ancienne liste restait affichée). Après une remise, la fiche déjà ouverte se met aussi à jour automatiquement.",
      permissionModules: ["stock", "commercial"],
      departmentCodes: ["STOCK", "COM"],
    },
    {
      slug: "2026-09-paie-salaire-rattache-periode",
      version: "2026.09",
      title: "Nouveauté — Paie : le salaire est rattaché au MOIS traité",
      body: "Correction importante de la paie : le salaire de chaque salarié est désormais figé sur le MOIS concerné. Modifier la paie de septembre reste rattaché à septembre, même si la saisie est faite en octobre ; août garde son propre montant, octobre le sien. Concrètement : dans « Grille de paie », en ouvrant le mois puis un salarié, vous pouvez corriger « Salaire de ce mois » sans toucher aux autres périodes ni à la fiche. Le livre de clôture et le bulletin utilisent le même salaire du mois. Deux garde-fous : une alerte signale toute incohérence entre le bulletin et le montant figé à la clôture ; et les salariés à paie valide non encore inclus dans le mois sont signalés (« Préparer le mois » les intègre) — plus de salarié oublié à la clôture. L'historique des mois clôturés reste intact.",
      permissionModules: ["paie"],
      departmentCodes: ["RH", "FIN"],
    },
    {
      slug: "2026-09-stock-commercial-agregation-multi-lieux",
      version: "2026.09",
      title: "Nouveauté — Stock commercial : plus aucune remise perdue",
      body: "Correction de fond du souci récurrent « la remise à un commercial ne s'intègre pas toujours ». La cause : un commercial pouvait, par le passé, se retrouver avec deux emplacements de stock — une remise atterrissait dans l'un, l'écran lisait l'autre. Désormais l'état d'un commercial (Reçus, À justifier, détail) est calculé sur TOUS ses emplacements : aucune remise n'est perdue, une seule ligne par commercial, et les nouvelles remises visent toujours le même emplacement. Une remise datée d'un mois antérieur est bien prise en compte (c'est le mouvement qui fait foi, pas le mois de saisie).",
      permissionModules: ["stock", "commercial"],
      departmentCodes: ["STOCK", "COM"],
    },
    {
      slug: "2026-09-remise-message-erreur-visible",
      version: "2026.09",
      title: "Nouveauté — Remise à un commercial : la raison d'un échec s'affiche",
      body: "Quand une remise ne s'enregistre pas, la raison s'affiche maintenant DANS la fenêtre « Remettre à un commercial » (avant, le message passait derrière la fenêtre sur téléphone et « Valider » semblait ne rien faire). Le cas le plus fréquent : le magasin d'origine choisi ne détient pas ce livre — le message invite alors à choisir le bon magasin (ou à enregistrer d'abord une entrée en stock). Aucune limite sur le nombre d'ouvrages différents remis à un commercial : c'est bien la disponibilité en magasin qui conditionne la remise.",
      permissionModules: ["stock", "commercial"],
      departmentCodes: ["STOCK", "COM"],
    },
    {
      slug: "2026-09-paie-retour-calcul-fiche-coherent",
      version: "2026.09",
      title: "Nouveauté — Paie : retour à un livre de paie cohérent",
      body: "Le calcul de la paie revient au fonctionnement précédent : le salaire de base et le brut proviennent directement de la FICHE du salarié. La nouveauté qui figeait le salaire mois par mois a été retirée : elle rendait le livre de paie incohérent (charges patronales et coût employeur calculés sur une ancienne valeur restée figée). Désormais, corriger la fiche d'un salarié se reflète correctement dans le mois en cours. Le net à payer, les charges patronales et le coût employeur redeviennent cohérents.",
      permissionModules: ["paie"],
      departmentCodes: ["RH", "FIN"],
    },
    {
      slug: "2026-09-rh-fusion-doublon-employe",
      version: "2026.09",
      title: "Nouveauté — RH : fusionner un salarié en double",
      body: "Quand une même personne a été saisie deux fois (souvent le nom et le prénom inversés — ex. « BIBI TSANGA VALENTIN » et « VALENTIN BIBI TSANGA »), elle apparaissait deux fois et était comptée deux fois dans le livre de paie du mois. Dans « Doublons détectés » (Ressources humaines), vous cochez maintenant la fiche à CONSERVER, puis « Fusionner » : toutes les données de l'autre fiche (bulletins du mois en cours, absences, contrats, primes, pointages, formations…) sont rattachées à la fiche gardée, et le doublon disparaît des listes ET du livre de paie. Deux garde-fous : impossible de fusionner un doublon qui figure dans une paie déjà validée/clôturée (livre figé), ou qui porte un compte utilisateur (à régler avant). L'opération est réversible via la corbeille RH. Nouveauté aussi sur le bouton « Supprimer » : supprimer une fiche en double retire désormais AUTOMATIQUEMENT sa paie des mois encore ouverts (brouillon) — fini les « fiches fantômes » qui restaient au livre de paie ; les mois validés/clôturés, eux, restent figés.",
      permissionModules: ["rh"],
      departmentCodes: ["RH"],
    },
    {
      slug: "2026-09-correction-mes-integrations-texte",
      version: "2026.09",
      title: "Nouveauté — Correction : l'espace « Mes intégrations de correction »",
      body: "La correction se fait maintenant en deux temps clairs. 1) Le CORRECTEUR décide chaque anomalie (Accepter / Modifier / Rejeter / À vérifier), comme avant. 2) L'INTÉGRATEUR (assistant ou directeur éditorial désigné pour l'ouvrage) reçoit un nouvel espace personnel « Mes intégrations de correction » (à côté de « Mes lectures » et « Mes corrections ») : il y voit uniquement les ouvrages qu'on lui a confiés, applique dans le fichier (le BAT1) chaque correction acceptée/modifiée, puis la coche — ✔️ Intégrée · ↩️ À revoir (renvoi au correcteur) · 🚫 Non applicable (avec motif) — avec un compteur d'avancement. Garde-fou : la version corrigée finale (VCF) ne peut plus être déposée tant que toutes les corrections retenues ne sont pas intégrées. La désignation de l'intégrateur se fait depuis le cycle de correction (le correcteur, ou le directeur éditorial en amont). Cette première étape couvre le TEXTE ; la couverture (via l'infographe) arrive juste après.",
      permissionModules: ["manuscripts", "tasks"],
      departmentCodes: ["CORR", "DIRED", "SECR"],
    },
    {
      slug: "2026-09-correction-integration-couverture-infographe",
      version: "2026.09",
      title: "Nouveauté — Intégration des corrections de couverture par l'infographe",
      body: "Suite de « Mes intégrations de correction » : la couverture est maintenant gérée, en plus du texte. Le rapport de relecture de la couverture (1ʳᵉ de couverture · dos · 4ᵉ) va à l'INFOGRAPHE de l'ouvrage (celui déjà choisi pour l'infographie). Dans son écran « Mes intégrations de correction », il retrouve l'ouvrage sous l'étiquette « Couverture » et coche chaque correction appliquée sur les fichiers (avec la face concernée). Chacun son périmètre : l'intégrateur éditorial voit le texte, l'infographe voit la couverture — personne ne coche à la place de l'autre. Garde-fou : le dossier de BAT (l'épreuve finale) ne peut plus s'ouvrir tant que toutes les corrections de couverture retenues ne sont pas intégrées (ou écartées avec motif). La 2ᵉ relecture de la couverture revient au correcteur d'origine, comme pour le texte.",
      permissionModules: ["manuscripts", "production", "tasks"],
      departmentCodes: ["INFOG", "CORR", "DIRED", "SECR"],
    },
    {
      slug: "2026-09-circuit-garde-fou-evaluation-decision",
      version: "2026.09",
      title: "Nouveauté — Circuit : pas de planification sans évaluation ni décision",
      body: "Correction d'un problème d'intégrité signalé : certains manuscrits se retrouvaient en « Planification du projet » alors que le rapport d'évaluation du comité de lecture et/ou la décision éditoriale n'avaient pas été rendus. Désormais deux garde-fous : (1) une décision d'ACCEPTATION (qui fait entrer le manuscrit en planification) est refusée tant qu'aucun rapport d'évaluation du comité n'a été rendu ; (2) un dossier déjà en planification ne peut plus progresser tant que l'évaluation ET la décision ne sont pas enregistrées. Les ouvrages du back-catalogue (saisis rétroactivement, hors circuit de production) ne sont pas concernés. Les décisions non terminales (révision, attente) et le refus restent possibles sans blocage.",
      permissionModules: ["decision_editoriale", "comite_lecture", "manuscripts"],
      departmentCodes: ["DIRED", "COMLEC"],
    },
    {
      slug: "2026-09-ia-stopper-lancement-jobs-bloques",
      version: "2026.09",
      title: "Nouveauté — Assistance IA : bouton « Stopper » et fin des « En cours » perpétuels",
      body: "Deux corrections sur les lancements de l'assistance IA (relecture, correction, couverture…). (1) Bouton « ⏹ Stopper » : dans l'historique, à côté d'un lancement « En cours… », vous pouvez maintenant l'arrêter s'il ne convient plus ou traîne — il passe « Arrêté » et le suivi s'interrompt (plus de crédit consommé inutilement). (2) Plus de « En cours… » qui reste indéfiniment : si un lancement est interrompu (souvent un redémarrage du serveur au moment d'un déploiement), il se résout tout seul en « Erreur » au bout d'un quart d'heure, à la simple ouverture de l'écran — vous n'avez plus besoin de relancer pour « débloquer » l'affichage. Un lancement arrêté n'est jamais ré-écrit en « Terminé » même si le travail se finissait tard.",
      permissionModules: ["manuscripts", "comite_lecture", "tasks"],
      departmentCodes: ["CORR", "COMLEC", "DIRED", "SECR", "INFOG", "EXPERT", "CQ"],
    },
    {
      slug: "2026-09-correction-rapports-couverture-infographe",
      version: "2026.09",
      title: "Nouveauté — Correction : déposer les rapports de couverture pour l'infographe",
      body: "Le cycle de correction gère maintenant la couverture en plus du texte. Sous « Correction en deux temps », une section « Correction de la couverture (pour l'infographe) » permet de déposer : le rapport de correction de couverture (1ʳᵉ · dos · 4ᵉ), le rapport de la 2ᵉ relecture, et la couverture corrigée finale. Ces dépôts sont facultatifs et ne bloquent pas le circuit du texte. L'INFOGRAPHE désigné de l'ouvrage est notifié et retrouve ces rapports dans « Mes intégrations de correction » (branche Couverture), à télécharger pour les appliquer sur les fichiers. Chacun exploite ainsi son rendu : l'intégrateur éditorial le texte, l'infographe la couverture.",
      permissionModules: ["manuscripts", "production", "tasks"],
      departmentCodes: ["CORR", "INFOG", "DIRED", "SECR", "COMLEC"],
    },
    {
      slug: "2026-09-paie-mois-de-travail-imputation",
      version: "2026.09",
      title: "Nouveauté — Paie : le « mois traité » ne se confond plus avec le mois en cours",
      body: "Quand vous finalisez la paie d'un mois au début du mois suivant (ex. août bouclé début septembre), il ne faut pas qu'une saisie faite en septembre s'impute par erreur à septembre. Améliorations : (1) les écrans de paie (Grille, Livre de paie, Primes) s'ouvrent par défaut sur le dernier mois ENCORE OUVERT (non validé) — souvent le mois précédent en début de mois — et non sur le mois calendaire ; (2) le mois choisi est mémorisé et repris à l'identique d'un écran à l'autre et après rechargement (il ne « saute » plus au mois en cours) ; (3) un bandeau ambre s'affiche quand vous travaillez sur un mois différent du mois en cours (« Vous traitez la paie d'AOÛT 2026 ») ; (4) une confirmation apparaît à l'ajout d'une prime, à la validation et à la clôture d'un mois passé (« rattaché à AOÛT, pas au mois en cours »). L'imputation reste toujours faite sur le mois choisi ; la date d'une prime reste indicative et ne change pas le mois.",
      permissionModules: ["paie"],
      departmentCodes: ["RH", "FIN"],
    },
    {
      slug: "2026-09-correction-choisir-infographe-couverture",
      version: "2026.09",
      title: "Nouveauté — Correction : choisir l'infographe de la couverture",
      body: "Dans « Correction en deux temps », la section « Correction de la couverture (pour l'infographe) » permet maintenant de CHOISIR l'infographe destinataire, comme on choisit déjà l'intégrateur pour le texte. L'infographe désigné reçoit une notification et retrouve le rapport de correction de couverture dans « Mes intégrations de correction » (branche Couverture). À défaut de choix, on retombe automatiquement sur l'infographe responsable de l'étape Infographie. Ainsi le rapport de couverture part toujours à la bonne personne.",
      permissionModules: ["manuscripts", "tasks", "production"],
      departmentCodes: ["CORR", "DIRED", "SECR", "INFOG", "COMLEC"],
    },
    {
      slug: "2026-09-correction-couverture-aller-retour-infographe",
      version: "2026.09",
      title: "Nouveauté — Correction : l'aller-retour complet de la couverture avec l'infographe",
      body: "La couverture suit maintenant le même circuit aller-retour que le texte. (1) L'infographe, dans « Mes intégrations de correction » (branche Couverture), ne fait plus que télécharger les rapports : il DÉPOSE en retour sa « couverture intégrée » puis la « couverture corrigée finale ». (2) Ce retour arrive aussitôt chez le correcteur, dans « Mes corrections », en haut de la tâche, dans un encart « Retours reçus » (toujours visible, sans avoir à déplier l'assistance IA) — avec aussi la version intégrée du texte renvoyée par l'intégrateur. (3) La 2ᵉ relecture IA de couverture repart automatiquement de la couverture intégrée par l'infographe (et non des fichiers d'origine), exactement comme la 2ᵉ relecture du texte repart de la version intégrée. Chaque dépôt prévient l'autre par une notification. Bref : correcteur → infographe → correcteur, jusqu'à la couverture finale.",
      permissionModules: ["manuscripts", "tasks", "production"],
      departmentCodes: ["CORR", "DIRED", "SECR", "INFOG", "COMLEC"],
    },
    {
      slug: "2026-09-integration-texte-sans-section-couverture",
      version: "2026.09",
      title: "Nouveauté — Mes intégrations : l'intégrateur de texte ne voit plus la couverture",
      body: "Correction d'affichage : sur la page « Mes intégrations de correction » de l'assistant / directeur éditorial (branche Texte), la section « Correction de la couverture (pour l'infographe) » s'affichait par erreur. Elle ne concerne pas l'intégrateur de texte : la couverture est pilotée par le correcteur et reçue par l'infographe dans sa propre branche « Couverture ». Désormais l'intégrateur de texte ne voit que le cycle du texte (version intégrée, version corrigée finale). Rien ne change pour le correcteur, qui garde la main sur la couverture.",
      permissionModules: ["manuscripts", "tasks"],
      departmentCodes: ["DIRED", "SECR"],
    },
    {
      slug: "2026-09-correction-retours-phrase-action-corriger-depot",
      version: "2026.09",
      title: "Nouveauté — Correction : que faire du retour reçu + corriger un fichier déposé par erreur",
      body: "Deux améliorations autour des retours d'intégration. (1) Côté correcteur (« Mes corrections »), dans l'encart « Retours reçus », chaque fichier renvoyé indique maintenant clairement l'étape suivante : « → Lancez la 2ᵉ relecture sur ce fichier » pour une version/couverture intégrée, ou « → Vérifiez, puis validez l'étape Correction pour clôturer » pour une version finale. Pas de nouveau bouton à cliquer : la validation reste la 2ᵉ relecture puis la clôture de l'étape. (2) Côté infographe (« Mes intégrations de correction », branche Couverture), si le mauvais fichier a été déposé, on peut désormais le RETIRER (en plus de le Remplacer) — comme le peuvent déjà l'intégrateur de texte et le correcteur. Seul l'auteur du dépôt (ou la direction) peut le faire, et rien n'est effacé définitivement (suppression logique).",
      permissionModules: ["manuscripts", "tasks", "production"],
      departmentCodes: ["CORR", "INFOG", "DIRED", "SECR"],
    },
    {
      slug: "2026-09-integrations-clore-historique-confirmations",
      version: "2026.09",
      title: "Nouveauté — Mes intégrations : bouton « Clore », historique, et confirmations",
      body: "Votre écran « Mes intégrations de correction » se range tout seul. (1) Nouveau bouton « Clore mon intégration » sur chaque ouvrage : dès que le fichier final est déposé (version corrigée finale pour le texte, couverture finale pour la couverture), vous cliquez et l'ouvrage QUITTE la liste principale pour rejoindre un accordéon « Historique des intégrations » (replié) — l'écran ne se remplit plus au fil du temps. Vous pouvez rouvrir l'historique et « Rouvrir » un ouvrage à tout moment. Tant que le fichier final n'est pas déposé, le bouton reste inactif (on ne clôt pas un travail inachevé). Cette clôture est un rangement personnel : elle ne remplace pas la validation de l'étape par le correcteur. (2) Sécurité anti-erreur : retirer OU remplacer un fichier déposé demande maintenant une confirmation (« Êtes-vous sûr ? »), pour l'infographe comme pour l'intégrateur de texte. Rien n'est jamais effacé définitivement.",
      permissionModules: ["manuscripts", "tasks", "production"],
      departmentCodes: ["DIRED", "SECR", "INFOG"],
    },
    {
      slug: "2026-09-mes-corrections-terminee-vs-en-cours",
      version: "2026.09",
      title: "Nouveauté — Mes corrections : une correction pas encore clôturée reste « En cours »",
      body: "Dans « Mes corrections », un ouvrage dont la correction éditoriale N'EST PAS encore clôturée (étape Correction non validée : retours d'intégration en attente, 2ᵉ relecture ou version finale à venir) ne passe plus dans « Terminées » même si vous avez cliqué « Marquer la correction terminée » et même si l'ouvrage a avancé de statut. Il reste dans « En cours », cliquable, pour que vous puissiez poursuivre le cycle. Un bandeau vous le rappelle sur la tâche. L'ouvrage ne rejoint « Terminées » qu'une fois l'étape Correction réellement validée (clôturée).",
      permissionModules: ["tasks"],
      departmentCodes: ["CORR"],
    },
    {
      slug: "2026-09-paie-isolation-stricte-par-periode",
      version: "2026.09",
      title: "Nouveauté — Paie : chaque mois est désormais figé et indépendant",
      body: "Correction importante : la paie d'un mois est maintenant une photographie autonome. Avant, modifier le salaire (ou l'assiette) dans la fiche d'un salarié recalculait aussi les mois PASSÉS : par exemple, passer le salaire à 100 000 F (effet août) affichait aussi 100 000 F en juillet, juin… — ce qui était faux. Désormais, au moment où un mois est préparé, le salaire de base, le brut, l'assiette fiscale, les parts et l'ancienneté sont FIGÉS sur ce mois. Une modification faite sur la fiche (ou sur un autre mois) ne touche plus jamais un mois déjà préparé : juillet reste à 75 000 F, août à 100 000 F, chacun de son côté. Le bulletin et la clôture d'un mois utilisent exclusivement les données de CE mois. Pour changer le salaire d'un mois précis, ouvrez la grille de ce mois et corrigez sa ligne — les autres mois ne bougent pas. La fiche du salarié reste sa situation ACTUELLE (elle sert de base aux PROCHAINS mois préparés). Les mois déjà en base ont été gelés sur leur valeur courante : si un mois ancien affiche une base erronée, corrigez-la directement dans la grille de ce mois.",
      permissionModules: ["paie"],
      departmentCodes: ["RH", "FIN"],
    },
    {
      slug: "2026-09-commercial-suivi-ventes-onglet-integre",
      version: "2026.09",
      title: "Nouveauté — Commercial : le « Suivi des ventes par ouvrage » est intégré à la page",
      body: "Le « Suivi des ventes par ouvrage » n'est plus un écran séparé dans le menu : il est désormais un ONGLET directement dans la page « Commercial & ventes ». En haut de la page, deux onglets : « Ventes & clients » (clients, commandes, ventes) et « Suivi des ventes par ouvrage » (exemplaires sortis vs vendus, montant encaissé, écart). Un seul endroit pour tout le pôle Commercial, sans changer de page.",
      permissionModules: ["commercial"],
      departmentCodes: ["COM"],
    },
    {
      slug: "2026-09-eval-recommandation-choix-exclusif",
      version: "2026.09",
      title: "Nouveauté — Rapport d'évaluation : recommandation prédéfinie OU personnalisée",
      body: "Dans le rapport d'évaluation, la recommandation est désormais un CHOIX EXCLUSIF : soit une recommandation prédéfinie (dans la liste), soit une recommandation personnalisée en texte libre — jamais les deux. Concrètement : choisissez « ✍️ Recommandation personnalisée » dans la liste pour activer le champ libre ; tant qu'une recommandation prédéfinie est choisie, le champ libre est grisé (désactivé) et son contenu ignoré. Un garde-fou empêche d'enregistrer les deux en même temps, même en cas de contournement. Le rapport et le bulletin affichent la bonne recommandation (le texte personnalisé quand c'est le mode choisi).",
      permissionModules: ["comite_lecture"],
      departmentCodes: ["COMLEC", "DIRED", "SECR"],
    },
    {
      slug: "2026-09-ia-lit-pdf-image-lourd",
      version: "2026.09",
      title: "Nouveauté — Assistance IA : elle lit maintenant les PDF « image » lourds (couvertures)",
      body: "Avant, un PDF « image » (texte non sélectionnable) trop lourd — typiquement une couverture haute définition — était REFUSÉ par l'assistance IA (message parfois trompeur du genre « 1 pages… trop volumineux »). Désormais, au lieu de refuser, le système convertit automatiquement ces pages en images allégées et les fait LIRE à l'IA (analyse visuelle) : la relecture de couverture fonctionne même avec un fichier de plusieurs dizaines de Mo. Le refus n'arrive plus qu'en dernier recours (document illisible ou trop de pages), avec un message clair indiquant la vraie cause et la solution (fournir un .docx, un PDF au texte sélectionnable, ou un fichier plus léger).",
      permissionModules: ["tasks", "production"],
      departmentCodes: ["CORR", "INFOG", "DIRED", "SECR", "COMLEC"],
    },
    {
      slug: "2026-09-integrations-badge-reste-fichier-final",
      version: "2026.09",
      title: "Nouveauté — Mes intégrations : le badge ne dit plus « tout intégré » tant que le fichier final manque",
      body: "Clarification pour éviter une confusion. Dans « Mes intégrations de correction », le badge vert « tout intégré ✅ » signifiait seulement « toutes les corrections cochées », même si la version finale (VCF / couverture corrigée finale) n'était pas encore déposée — on pouvait croire à tort que le travail était terminé. Désormais : tant que le fichier final n'est pas déposé, le badge affiche « reste le fichier final » (ambre) ; il ne passe au vert « prêt à clore ✅ » qu'une fois le fichier final déposé. Le bouton « Clore mon intégration » reste, comme avant, bloqué (cadenas 🔒) tant que le fichier final n'est pas là — la clôture était déjà impossible sans lui, c'est juste plus lisible maintenant.",
      permissionModules: ["manuscripts", "tasks", "production"],
      departmentCodes: ["DIRED", "SECR", "INFOG"],
    },
    {
      slug: "2026-09-paiements-auteurs-recus",
      version: "2026.09",
      title: "Nouveauté — Paiements auteurs & Reçus (Éditorial ↔ Finance)",
      body: "Nouvel écran « Paiements auteurs & Reçus » au pôle Éditorial : enregistrez un paiement d'auteur (frais de dépôt pour évaluation ou prestation éditoriale) et émettez son reçu imprimable/téléchargeable en un geste. On choisit le manuscrit et l'auteur, le montant et la date se remplissent automatiquement. Chaque reçu porte un numéro unique (REC-2026-000001) et une traçabilité complète (qui a initié, généré…). Point clé : c'est UNE SEULE opération — la Finance la voit aussitôt dans « Encaissements éditoriaux » (même donnée, aucune ressaisie) pour la contrôler puis l'intégrer en comptabilité. (Premier incrément : enregistrement, reçu PDF, écran éditorial et vue finance. Le contrôle/intégration comptable, les états et l'annulation arrivent ensuite.)",
      permissionModules: ["paiements_auteurs"],
      departmentCodes: ["DIRED", "SECR", "FIN"],
    },
    {
      slug: "2026-09-paiements-auteurs-circuit-finance",
      version: "2026.09",
      title: "Nouveauté — Reçus auteurs : contrôle & intégration comptable (Finance)",
      body: "Le circuit Finance des reçus auteurs est en place. Dans « Encaissements éditoriaux », un reçu enregistré par l'éditorial peut maintenant être : 1) vérifié puis marqué « Contrôlé » (montant, mode, référence) ; 2) « Intégré en comptabilité » avec une référence de rapprochement facultative (n° de pièce, lot d'export). Impossible d'intégrer un reçu qui n'a pas d'abord été contrôlé, et chaque étape reste tracée (qui a contrôlé, qui a comptabilisé, quand). La page Finance affiche aussi des états en haut : total encaissé, nombre de reçus et répartition par type sur la période filtrée. Toujours une seule et même opération, aucune ressaisie.",
      permissionModules: ["paiements_auteurs"],
      departmentCodes: ["FIN", "DIRED"],
    },
    {
      slug: "2026-09-paiements-auteurs-annulation-coherence",
      version: "2026.09",
      title: "Nouveauté — Reçus auteurs : annulation tracée, remplacement & alertes",
      body: "Trois ajouts sur les reçus auteurs. 1) Annulation : en cas d'erreur, un reçu peut être annulé avec un motif obligatoire (il n'est jamais supprimé, tout reste tracé : qui a annulé, quand, pourquoi). On peut d'un clic émettre un « reçu de remplacement » qui recopie les données pour correction — l'ancien et le nouveau restent reliés. Un reçu déjà intégré en comptabilité ne s'annule pas ici (il faut une régularisation). 2) Alertes de cohérence en haut de page : doublons possibles (même auteur/manuscrit/montant à quelques jours), frais de dépôt en double sur un manuscrit, NIU manquant sur une prestation — rien n'est bloqué, on vous signale seulement ce qui mérite un œil. 3) Historique : cliquez sur le nom d'un auteur ou sur un manuscrit pour voir tous ses reçus, et la recherche retrouve aussi par prestation et référence comptable.",
      permissionModules: ["paiements_auteurs"],
      departmentCodes: ["FIN", "DIRED", "SECR"],
    },
    {
      slug: "2026-09-recu-signature-cachet-eclosion",
      version: "2026.09",
      title: "Nouveauté — Reçu auteur : emplacement « signature et cachet » Éclosion",
      body: "Le reçu de paiement imprimé/PDF porte désormais clairement, en bas du recto, la mention « Pour Éclosion Édition Sarl » avec sa ligne « Signature et cachet » — l'endroit réservé au visa et au tampon de la maison. C'est le seul bloc de signature : le reçu atteste un paiement reçu PAR la maison, la signature de l'auteur n'est pas requise. Rien à faire de votre côté : c'est automatique à l'impression.",
      permissionModules: ["paiements_auteurs"],
      departmentCodes: ["FIN", "DIRED", "SECR"],
    },
    {
      slug: "2026-09-paiements-auteurs-mode-emploi",
      version: "2026.09",
      title: "Nouveauté — Paiements auteurs & Reçus : mode d'emploi + lexique",
      body: "Pour bien exploiter la rubrique « Paiements auteurs & Reçus », un mode d'emploi complet est désormais disponible : cliquez sur le bouton « Mode d'emploi » en haut de la rubrique — il s'ouvre, s'imprime et s'enregistre en PDF. Le voici en résumé. LE PRINCIPE : un paiement = une seule opération = un seul reçu ; l'éditorial enregistre, la Finance voit aussitôt la même donnée (aucune double saisie). LES ZONES DE L'ÉCRAN : le bouton jaune « + Enregistrer un paiement / Émettre un reçu » est le SEUL qui crée un reçu (il ouvre le formulaire) ; « Du … Au … » est un filtre de DATES (n'affiche que les reçus d'une période, ne sert pas à saisir) ; « Type / Statut / Recherche / Filtrer » servent à retrouver des reçus ; cliquer sur un auteur ou un manuscrit montre tout son historique. LE VOCABULAIRE : frais de dépôt = versé au dépôt du manuscrit pour son évaluation ; prestation éditoriale = service rendu (correction, réécriture…) avec libellé obligatoire ; mode de paiement = espèces/Mobile Money/virement ; référence de transaction = n° chez l'opérateur ; référence comptable = repère donné par la Finance à l'intégration ; NIU = identifiant fiscal de l'auteur ; reçu de remplacement = nouveau reçu qui corrige un reçu annulé (les deux restent reliés) ; doublon = reçus trop semblables, signalés sans blocage. LES STATUTS : Enregistré (créé) → Contrôlé (vérifié par la Finance) → Comptabilisé (définitif) ; Annulé (avec motif, jamais supprimé). QUI FAIT QUOI : Éditorial/Secrétariat consultent et enregistrent ; la Finance contrôle, comptabilise, annule/remplace ; la Direction générale consulte et valide tout.",
      permissionModules: ["paiements_auteurs"],
      departmentCodes: ["FIN", "DIRED", "SECR"],
    },
    {
      slug: "2026-09-recu-prestations-liste-champ-libre",
      version: "2026.09",
      title: "Nouveauté — Reçu auteur : plus de prestations suggérées",
      body: "À l'enregistrement d'un reçu de type « prestation éditoriale », le champ « Prestation concernée » propose désormais PLUS de suggestions, en plus de celles déjà présentes : mise en page / maquette, couverture / infographie, traduction, accompagnement / coaching d'écriture, publication à compte d'auteur, expertise éditoriale… Le champ reste à SAISIE LIBRE : vous pouvez toujours taper vous-même n'importe quelle prestation qui n'est pas dans la liste. Rien n'a été retiré, ce sont uniquement des ajouts. Rien ne change pour les frais de dépôt.",
      permissionModules: ["paiements_auteurs"],
      departmentCodes: ["FIN", "DIRED", "SECR"],
    },
    {
      slug: "2026-09-cloture-correction-mise-en-page",
      version: "2026.09",
      title: "Nouveauté — Clôturer la correction et l'envoyer en mise en page",
      body: "Dans « Mes corrections », quand vous jugez la correction terminée, un nouveau bloc « Clôturer la correction → Mise en page » apparaît. Vous y choisissez le MAQUETTISTE qui recevra l'ouvrage, puis vous cliquez sur « Clôturer et transmettre à la mise en page » : l'ouvrage (texte final + couverture finale) part chez lui et votre tâche passe en « Terminées ». Le bouton reste bloqué tant que les fichiers exigés ne sont pas déposés : la VERSION CORRIGÉE FINALE du texte ET la COUVERTURE corrigée finale (1ʳᵉ, dos, 4ᵉ) — le motif précis s'affiche. Le correcteur affecté peut désormais clôturer lui-même (la Direction éditoriale le peut toujours aussi) ; lorsque c'est le correcteur qui clôture, le DIRECTEUR ÉDITORIAL est notifié automatiquement de la clôture et du passage en mise en page.",
      permissionModules: ["tasks"],
      departmentCodes: ["CORR", "DIRED", "MAQ"],
    },
    {
      slug: "2026-09-corrections-terminees-repliees-reouvrir",
      version: "2026.09",
      title: "Nouveauté — Corrections terminées repliées + « Réouvrir la correction »",
      body: "Dans « Mes corrections », une correction déjà clôturée (dans « Terminées ») s'affiche désormais REPLIÉE : on ne voit que le titre et la mention « Terminé », sans dérouler tout le contenu de travail. Un bouton « Réouvrir la correction » la déplie à la demande, en CONSULTATION SEULE : vous pouvez télécharger les fichiers déposés (manuscrit, version corrigée remise, retours) mais vous ne pouvez plus rien modifier, remplacer ni retirer. Un bouton « Replier » referme la carte. Les corrections « En cours » ne changent pas : elles restent pleinement modifiables.",
      permissionModules: ["tasks"],
      departmentCodes: ["CORR", "DIRED"],
    },
    {
      slug: "2026-09-mise-en-page-espace-maquettiste",
      version: "2026.09",
      title: "Nouveauté — Mise en page : le maquettiste valide et choisit l'infographe",
      body: "Sur la fiche d'un ouvrage à l'étape « Mise en page » (ouverte depuis « Maquette & mise en page »), le maquettiste a désormais l'essentiel et peut clôturer lui-même. 1) « Retours de correction » montre maintenant le TEXTE final (VCF) ET la COUVERTURE finale, en téléchargement. 2) Il dépose sa maquette dans « Livrable de l'étape » (déjà en place). 3) Nouveau pour lui : le panneau « Valider l'étape » avec le choix de l'INFOGRAPHE qui reçoit la suite — le maquettiste affecté peut valider et transmettre sans attendre la direction. À sa clôture, la Direction éditoriale ET le Responsable production/impression sont notifiés. La liste « Documents de l'étape » est vraiment allégée : elle n'affiche plus QUE les vrais fichiers/scans déposés à la main — les livrables IA (« Manuscrit corrigé », rapports de relecture), le planning et les pièces internes de correction, qui ont tous leurs propres écrans, n'y apparaissent plus. Un message d'erreur qui s'affichait à tort (« decision_editoriale ») est aussi corrigé.",
      permissionModules: ["production"],
      departmentCodes: ["MAQ", "DIRED", "INFOG", "IMPR"],
    },
    {
      slug: "2026-09-infographie-espace-infographe",
      version: "2026.09",
      title: "Nouveauté — Infographie : l'infographe valide et transmet lui-même",
      body: "L'étape Infographie fonctionne maintenant comme la mise en page. Sur la fiche d'un ouvrage à l'étape « Infographie » (depuis « Infographie & couvertures »), l'infographe voit l'essentiel : le texte final et la couverture finale en téléchargement (« Retours de correction »), ET la MAQUETTE reçue de la mise en page (« Maquette reçue de la mise en page ») pour caler la couverture (format, dos, gabarit). Il dépose son livrable, puis dispose du panneau « Valider l'étape » avec le choix de qui reçoit la suite (Attribution des références — secrétariat) : l'infographe affecté valide et transmet sans attendre la direction (la convergence maquette/infographie reste exigée). À sa clôture, la Direction éditoriale ET le Responsable production/impression sont notifiés. La liste « Documents de l'étape » y est aussi allégée (seuls les vrais fichiers/scans déposés à la main s'affichent).",
      permissionModules: ["production"],
      departmentCodes: ["INFOG", "DIRED", "SECR", "IMPR"],
    },
    {
      slug: "2026-09-catalogue-couverture-infographe-auto",
      version: "2026.09",
      title: "Nouveauté — La couverture de l'infographe alimente le catalogue automatiquement",
      body: "Au catalogue marketing, la couverture d'un ouvrage s'affiche désormais automatiquement à partir du travail de l'infographe : si aucune image « couverture » dédiée n'a été déposée, le catalogue utilise la couverture (1ʳᵉ) validée par l'infographe (visuel image). Aucun bouton à cliquer, aucune ressaisie. Rappel : un ouvrage entre au catalogue quand il atteint l'étape Commercialisation (inchangé). Note : si la couverture de l'infographe n'existe que sous forme de PDF d'impression (pas d'image web), il faut encore une image pour le catalogue.",
      permissionModules: ["production"],
      departmentCodes: ["INFOG", "MKT", "COM", "DIRED"],
    },
    {
      slug: "2026-09-mise-en-page-rappel-fiche-technique",
      version: "2026.09",
      title: "Nouveauté — Mise en page : rappel clair « remplir la fiche technique avant de valider »",
      body: "À l'étape Mise en page (et Infographie), la validation reste bloquée tant que la FICHE TECHNIQUE DE FABRICATION n'est pas remplie (format, nombre de pages, papier, dos, reliure) — c'est ce que disait le message rouge « Aucune fiche technique de fabrication n'a été ouverte ». Pour éviter de valider dans le vide, un rappel apparaît désormais juste au-dessus du bouton « Valider », avec un lien « Aller à la fiche technique ↓ » qui vous amène directement à la section à remplir. Une fois la fiche technique enregistrée, la validation passe normalement.",
      permissionModules: ["production"],
      departmentCodes: ["MAQ", "INFOG", "DIRED"],
    },
    {
      slug: "2026-09-liste-etape-perimetre-personnel",
      version: "2026.09",
      title: "Nouveauté — Listes par étape : chacun voit ses ouvrages, pas ceux des collègues",
      body: "Dans les écrans par étape (Maquette & mise en page, Infographie & couvertures, etc.), un exécutant ne voit plus les ouvrages CONFIÉS À UN COLLÈGUE : sa liste affiche uniquement les ouvrages qui lui sont assignés et ceux qui ne sont pas encore assignés (à prendre). Exemple : un ouvrage en mise en page confié à Herman n'apparaît plus dans la liste d'un autre maquettiste. Les responsables (direction, responsable production/infographie) continuent de voir TOUS les ouvrages de l'étape.",
      permissionModules: ["production"],
      departmentCodes: ["MAQ", "INFOG", "DIRED"],
    },
    {
      slug: "2026-09-attribution-references-cloture-secretariat",
      version: "2026.09",
      title: "Nouveauté — Attribution des références (ISBN) : le secrétariat valide et transmet lui-même",
      body: "L'étape « Attribution des références » (ISBN, dépôt légal, métadonnées) suit maintenant le même principe que la mise en page et l'infographie. Le secrétaire affecté peut CLÔTURER lui-même l'étape et choisir qui reçoit la suite (Validation du BAT — contrôle qualité), sans attendre la direction. La validation reste bloquée tant que la LISTE DE CONTRÔLE ISBN / dépôt légal / métadonnées n'est pas complète : un rappel apparaît au-dessus du bouton « Valider » avec un lien « Aller à la section à remplir ↓ ». À la clôture par le secrétariat, la Direction éditoriale est notifiée.",
      permissionModules: ["isbn"],
      departmentCodes: ["SECR", "DIRED"],
    },
    {
      slug: "2026-09-lien-section-remplir-fiable",
      version: "2026.09",
      title: "Nouveauté — Le lien « Aller à la section à remplir » fonctionne maintenant sur téléphone",
      body: "Quand on valide une étape et qu'un rappel demande de remplir la fiche technique de fabrication ou la liste de contrôle ISBN, le lien « Aller à la section à remplir ↓ » fait désormais bien défiler la page jusqu'à la bonne section, y compris sur téléphone (le défilement restait parfois bloqué). La section visée clignote brièvement en or pour la repérer d'un coup d'œil.",
      permissionModules: ["production", "isbn"],
      departmentCodes: ["MAQ", "INFOG", "SECR", "DIRED"],
    },
    {
      slug: "2026-09-prerequis-depliage-sur-place",
      version: "2026.09",
      title: "Nouveauté — La fiche technique s'ouvre directement dans le panneau de validation",
      body: "Fini le lien qui ne réagissait pas ! Quand un rappel demande de remplir la fiche technique de fabrication (mise en page, infographie) ou la liste de contrôle ISBN (secrétariat) avant de valider, il suffit de cliquer sur « Remplir la section ici ▾ » : la fiche s'ouvre juste en dessous, dans le même panneau. On la remplit sur place, puis on valide — sans avoir à chercher la section ailleurs dans la page ni faire défiler l'écran. Un second clic la referme.",
      permissionModules: ["production", "isbn"],
      departmentCodes: ["MAQ", "INFOG", "SECR", "DIRED"],
    },
    {
      slug: "2026-09-dossier-collegue-consultation-reprise",
      version: "2026.09",
      title: "Nouveauté — Dossiers d'un collègue : rangés, en consultation, repris avec motif",
      body: "Les listes par étape (Maquette, Infographie, Références…) sont maintenant RANGÉES en trois piles : « Mes dossiers à traiter », « Non assignés (à confier / à prendre) » et « Confiés à un collègue (consultation) ». Un responsable voit toujours tout, mais ne confond plus ses dossiers avec ceux des autres. Un dossier confié à un collègue s'ouvre en LECTURE SEULE : on ne peut pas le modifier par erreur. Pour intervenir, un responsable clique « Prendre le dossier » et indique un MOTIF : l'action est tracée au journal (qui a fait quoi) et le collègue est prévenu.",
      permissionModules: ["production", "manuscripts", "isbn", "bat"],
      departmentCodes: ["MAQ", "INFOG", "SECR", "CQ", "DIRED"],
    },
    {
      slug: "2026-09-fiche-technique-repli-rangement-visible",
      version: "2026.09",
      title: "Nouveauté — Fiche technique repliée après enregistrement + rangement toujours visible",
      body: "Deux améliorations : (1) une fois la fiche technique enregistrée, elle se REPLIE en un résumé avec la mention verte « ✓ Fiche technique enregistrée » et un bouton « Modifier » pour la rouvrir — plus de grand formulaire ouvert en permanence. (2) Dans les listes par étape, un dossier confié à un collègue est TOUJOURS rangé sous « Confiés à un collègue — consultation », même s'il est seul à l'écran (avant, un dossier isolé s'affichait sans précision).",
      permissionModules: ["production", "manuscripts"],
      departmentCodes: ["MAQ", "INFOG", "SECR", "DIRED"],
    },
    {
      slug: "2026-09-maquette-depot-unique-bat-branche",
      version: "2026.09",
      title: "Nouveauté — Maquette : un seul dépôt, reçu par l'infographie ET le BAT",
      body: "Fin du double emploi sur la maquette. Le maquettiste dépose la maquette à UN SEUL endroit : « Livrable de l'étape — Maquette mise en page ». L'ancien bloc « Maquette — mise en page » (dépôt parallèle qui restait bloqué sur « à remettre ») a été retiré. Ce fichier unique est reçu automatiquement par l'infographe (« Maquette reçue de la mise en page ») ET par le BAT (« Maquette reçue » + « Couverture reçue de l'infographie ») — ils la reçoivent, ils ne la redéposent pas. Plus d'incohérence « déposé d'un côté, à remettre de l'autre ».",
      permissionModules: ["production", "manuscripts", "bat"],
      departmentCodes: ["MAQ", "INFOG", "CQ", "DIRED"],
    },
    {
      slug: "2026-09-infographie-cloture-non-assigne-livrable-recu",
      version: "2026.09",
      title: "Nouveauté — Infographie : bouton clair pour transmettre, et « livrable reçu » bien visible",
      body: "Deux améliorations à l'infographie : (1) même quand un dossier a été transmis « à tout le service » (donc à personne en particulier), l'infographe qui le prend en charge dispose maintenant du bouton « Valider + choisir qui reçoit la suite » (le secrétariat, pour l'attribution des références) — avant, ce bouton n'apparaissait que pour la personne nommément désignée. (2) Le bloc « Maquette reçue de la mise en page » a un nouveau design bien distinct (liseré doré, badge « 📥 Reçu ») pour ne plus le confondre avec les dépôts de fichiers de l'étape.",
      permissionModules: ["production", "manuscripts"],
      departmentCodes: ["MAQ", "INFOG", "SECR", "CQ", "DIRED"],
    },
    {
      slug: "2026-10-banque-isbn-lot1",
      version: "2026.10",
      title: "Nouveauté — Banque des ISBN (consultation)",
      body: "Nouveau module PRODUCTION → « Banque des ISBN » : la source centrale de tous les ISBN d'Éclosion. Tous les numéros déjà enregistrés (y compris ceux du catalogue) y apparaissent, classés par statut — 🟡 Disponible, 🟢 Attribué, 🔴 Annulé. En haut, un tableau de bord (Total / Disponibles / Attribués / Annulés). Vous pouvez rechercher par numéro, titre ou auteur, et filtrer par statut ou format. Pour chaque ISBN : titre, auteur, format, date d'attribution et qui l'a attribué — et un clic sur le titre ouvre la fiche de l'ouvrage. Un ISBN disponible mais erroné/retiré peut être « annulé » (il reste conservé, mais n'est plus proposé à l'attribution) ; un ISBN déjà attribué ne peut pas être annulé. C'est la 1ʳᵉ étape : l'attribution par numéro (avec les 3 cas) et l'import des anciens registres suivront.",
      permissionModules: ["isbn", "production"],
      departmentCodes: ["SECR", "INFOG", "MAQ", "DIRED", "DG"],
    },
    {
      slug: "2026-10-banque-isbn-import-csv",
      version: "2026.10",
      title: "Nouveauté — Banque des ISBN : import des anciens registres (CSV)",
      body: "Dans PRODUCTION → « Banque des ISBN », un bouton « ⬆ Importer des anciens ISBN (CSV) » permet d'intégrer d'un coup les ISBN de vos anciens registres depuis un fichier CSV (export Excel). Le fichier a une ligne d'en-tête ; colonnes reconnues (dans n'importe quel ordre, séparateur « ; » ou « , ») : isbn (obligatoire), titre, auteur, format (print/epub/pdf/audio), statut (disponible/attribué/annulé), date (AAAA-MM-JJ). Les numéros déjà présents sont automatiquement IGNORÉS (aucun doublon), et un résumé indique combien ont été ajoutés, ignorés et en erreur. Les ISBN importés apparaissent aussitôt dans la banque avec leur titre et leur auteur, même sans manuscrit lié dans Eclospace. (Réservé aux profils qui administrent les ISBN.)",
      permissionModules: ["isbn", "production"],
      departmentCodes: ["SECR", "DIRED", "DG"],
    },
    {
      slug: "2026-10-banque-isbn-attribution-par-numero",
      version: "2026.10",
      title: "Nouveauté — Attribuer un ISBN par son numéro (relié à la Banque)",
      body: "Sur la fiche d'un ouvrage, à l'étape « Attribution des références », le bouton « + Attribuer un ISBN » ouvre désormais un panneau relié à la Banque des ISBN. Vous SAISISSEZ (ou recherchez) un numéro, puis « Vérifier » : le système dit le cas et propose la bonne action. ✅ Disponible → « Attribuer cet ISBN ». 📘 Déjà paru (ISBN enregistré mais sans ouvrage lié) → « Rattacher à cet ouvrage ». ⚠️ Déjà attribué à un autre ouvrage → bloqué, avec les infos et un bouton « Voir le dossier ». 🔴 Annulé → refusé. ℹ️ Absent de la banque → « Enregistrer et attribuer » en une fois. Un même numéro ne peut jamais être attribué deux fois. L'ancienne façon (générer le prochain numéro de la tranche de la maison) reste disponible en option dans le même panneau.",
      permissionModules: ["isbn", "production", "manuscripts"],
      departmentCodes: ["SECR", "INFOG", "MAQ", "DIRED", "DG"],
    },
    {
      slug: "2026-10-relecture-ia-avancement-rapide",
      version: "2026.10",
      title: "Nouveauté — Relecture IA : plus rapide et avec avancement visible",
      body: "La relecture BAT1/BAT2 produit le rapport PUIS régénère le manuscrit corrigé en entier — c'est cette 2e partie qui prenait du temps. Deux améliorations : (1) le manuscrit corrigé est désormais traité par tranches EN PARALLÈLE → beaucoup plus rapide, et une tranche qui bloque est réessayée sans faire échouer tout le lancement ; (2) l'historique affiche l'avancement en clair : « Rapport prêt — génération du manuscrit corrigé (3/12) », pour que vous sachiez où ça en est. Tant que le lancement progresse, il n'est plus jamais déclaré « interrompu » à tort.",
      permissionModules: ["tasks", "manuscripts"],
      departmentCodes: ["CORR", "DIRED", "DG"],
    },
    {
      slug: "2026-10-relecture-ia-memoire",
      version: "2026.10",
      title: "Nouveauté — Relecture IA : moins gourmande en mémoire (moins de plantages)",
      body: "Les relectures sur de gros manuscrits faisaient parfois planter le serveur par manque de mémoire (le conteneur redémarrait, ce qui interrompait la correction). La relecture a été rendue plus économe : le manuscrit source est libéré dès qu'il est découpé, les textes intermédiaires et les fichiers Word sont libérés au fur et à mesure, et le nombre de tranches traitées en même temps est réduit. Résultat : beaucoup moins de risques de plantage « mémoire » sur un livre volumineux. (Si des plantages persistent sur de très gros ouvrages, l'autre levier reste d'augmenter la mémoire du serveur côté hébergeur.)",
      permissionModules: ["tasks", "manuscripts"],
      departmentCodes: ["CORR", "DIRED", "DG"],
    },
    {
      slug: "2026-10-relecture-ia-conclut-si-livree",
      version: "2026.10",
      title: "Nouveauté — Relecture IA : un lancement livré passe tout seul en « Terminé »",
      body: "Il arrivait qu'une relecture soit terminée et livrée (rapport/manuscrit corrigé déposés) mais que l'historique reste bloqué sur « En cours… » — au point qu'il fallait relancer une correction pour « débloquer » la précédente. C'est corrigé : dès qu'un lancement a livré ses documents, s'il reste silencieux quelques minutes (par ex. après un redémarrage du serveur qui a empêché d'écrire la conclusion), il passe automatiquement en « Terminé », avec le rapport téléchargeable. Plus besoin de relancer pour débloquer. Un lancement qui travaille encore (avancement qui bouge) n'est jamais interrompu.",
      permissionModules: ["tasks", "manuscripts"],
      departmentCodes: ["CORR", "DIRED", "DG"],
    },
    {
      slug: "2026-10-relecture-ia-pourcentage",
      version: "2026.10",
      title: "Nouveauté — Relecture IA : pourcentage d'avancement affiché",
      body: "La relecture IA affiche maintenant un POURCENTAGE d'avancement pendant tout le lancement : d'abord « Analyse du manuscrit et rédaction du rapport… », puis, pendant la génération du manuscrit corrigé, une barre de progression avec le pourcentage et le détail (ex. « 45 % (5/12) »). Le bouton lui-même indique « Analyse en cours… 45 % ». L'avancement reste à jour même pour une longue correction et même si vous revenez sur l'écran plus tard. (Rappel : si vous voyez « credit balance too low », c'est le crédit API à recharger dans la Console Anthropic — l'avancement ne démarre qu'une fois le crédit disponible.)",
      permissionModules: ["tasks", "manuscripts"],
      departmentCodes: ["CORR", "DIRED", "DG"],
    },
    {
      slug: "2026-10-fiche-sections-repliables",
      version: "2026.10",
      title: "Nouveauté — Les rubriques de la fiche se replient (accordéon)",
      body: "Fini de faire défiler des écrans entiers : sur la fiche d'un ouvrage, les grandes rubriques se replient et se déplient d'un clic sur leur titre (chevron). À l'ouverture, tout est replié sauf le cadre « Étape courante » (vos actions) ; vous ouvrez seulement ce dont vous avez besoin. Concerné : Retours de correction, Correction en deux temps (texte + couverture), Comité de lecture — rapports, Échange de fichiers avec l'auteur, Planification du projet, Documents de l'ouvrage, Fiche technique de fabrication, ISBN & dépôt légal, BAT, Impression, Contrats, Devis, Tâches, Stock, Fiche pour le site… L'application retient vos rubriques ouvertes.",
      audienceAll: true,
    },
    {
      slug: "2026-10-dg-mes-validations-production",
      version: "2026.10",
      title: "Nouveauté — « Mes validations de production » pour la Direction",
      body: "La Direction a désormais son propre tableau de bord de production, dans le menu Pilotage : « Mes validations de production ». Même présentation que le tableau de l'infographe, mais pour les étapes de fin de chaîne que la Direction pilote — BAT Final (contre-validation), Contractualisation, Impression, Contrôle qualité. Pour chaque étape : combien d'ouvrages sont En attente (un pré-requis manque), À valider (votre action est attendue), Validés. Touchez une étape pour voir les ouvrages, puis « Ouvrir » pour aller sur la fiche et valider. Exemple : un BAT que l'infographe vient de valider apparaît « À valider » → vous le contre-validez et l'ouvrage part à l'impression.",
      permissionModules: ["manuscripts", "bat", "printing"],
      departmentCodes: ["DG", "DIRED"],
    },
    {
      slug: "2026-10-confier-etape-depuis-fiche",
      version: "2026.10",
      title: "Nouveauté — « Confier l'étape » directement depuis la fiche de l'ouvrage",
      body: "Plus besoin de chercher dans une liste à part pour confier un ouvrage à quelqu'un. En haut du cadre « Étape courante » de la fiche, un encart « Responsable de l'étape » affiche la personne en charge et un bouton « Confier l'étape » / « Changer la personne ». Exemple : pour « Rêver en Afrique » arrivé à l'attribution des références, la direction peut y confier l'étape à l'infographe en deux clics, sans quitter la fiche. L'encart ne propose que les personnes habilitées pour l'étape en cours, et disparaît aux étapes qui ne se confient pas nominativement. Réservé aux profils qui peuvent valider (direction éditoriale, Direction générale).",
      permissionModules: ["manuscripts", "production", "isbn"],
      departmentCodes: ["DIRED", "DG", "SECR", "INFOG", "MAQ"],
    },
    {
      slug: "2026-10-bat-final-double-validation",
      version: "2026.10",
      title: "Nouveauté — BAT Final : double validation (infographe + Direction générale)",
      body: "Le BAT Final autorise l'impression : c'est l'étape la plus sensible, elle demande désormais DEUX signatures de deux personnes. 1) L'infographe (ou le pôle BAT) pose la 1re signature en cliquant « Valider le BAT (1re signature) » : l'ouvrage NE PASSE PAS encore à l'impression, il reste en attente et la Direction générale est prévenue. 2) La Direction générale consulte puis clique « Contre-valider le BAT » : c'est seulement là que l'ouvrage part à l'impression. Tant que le DG n'a pas contre-validé, rien n'avance. Une même personne ne peut pas faire les deux signatures. Le bon à tirer signé par l'auteur reste exigé avant tout.",
      permissionModules: ["bat", "manuscripts", "production"],
      departmentCodes: ["INFOG", "CQ", "IMPR", "DIRED", "DG"],
    },
    {
      slug: "2026-10-couverture-image-site-impression-references",
      version: "2026.10",
      title: "Nouveauté — Couverture : image pour le site, fiche technique imprimable, références ouvertes aux maquettistes",
      body: "Plusieurs améliorations à la mise en page / infographie : (1) l'infographe peut enfin TÉLÉVERSER la vraie image de la 1ère de couverture — c'est elle qui s'affichera sur le catalogue du site (avant, on ne pouvait saisir que des informations, sans image). (2) Au choix, il dépose la couverture en UN SEUL fichier ou en PIÈCES SÉPARÉES (1ère, 4e, dos), via un panneau dépliable. (3) La fiche technique de fabrication a un bouton « 🖨️ Imprimer ». (4) On peut désormais transmettre l'attribution des références (ISBN) à un MAQUETTISTE (en plus du secrétariat), et les maquettistes ont reçu le droit de remplir les références.",
      permissionModules: ["production", "manuscripts", "isbn"],
      departmentCodes: ["MAQ", "INFOG", "SECR", "COM", "MKT", "DIRED"],
    },
    {
      slug: "2026-10-planning-modifiable-toute-etape",
      version: "2026.10",
      title: "Nouveauté — Planning du projet modifiable à toute étape (jusqu'à l'archivage)",
      body: "La fiche de planification du projet n'est plus réservée à l'étape « Planification ». Le Directeur éditorial et l'Assistant éditorial (ainsi que le chef de projet) peuvent désormais la consulter et la MODIFIER à N'IMPORTE QUELLE étape de la vie de l'ouvrage — tant qu'il n'est pas arrivé à l'archivage. Une fois à l'archivage, le dossier est figé et le planning n'est plus modifiable.",
      permissionModules: ["manuscripts"],
      departmentCodes: ["DIRED", "SECR"],
    },
    {
      slug: "2026-10-correction-garde-fous",
      version: "2026.10",
      title: "Nouveauté — Correction : garde-fous contre les mauvais fichiers",
      body: "Trois sécurités à la correction : (1) si le nom du fichier déposé ne ressemble pas au titre de l'ouvrage, une alerte demande confirmation (évite de déposer le fichier d'un autre livre). (2) On ne peut plus déposer la « version corrigée finale » tant que la 1re correction n'a pas été déposée. (3) Les « retours reçus » (version finale, etc.) ne s'affichent plus tant qu'aucune vraie passe de correction n'a eu lieu — fini les « versions finales » qui apparaissaient sur un dossier non commencé.",
      permissionModules: ["tasks", "manuscripts"],
      departmentCodes: ["CORR", "DIRED", "INFOG"],
    },
    {
      slug: "2026-10-acces-fiche-etapes-parcourues",
      version: "2026.10",
      title: "Nouveauté — Accès à la fiche : chacun voit les étapes parcourues, l'admin et le DG voient tout",
      body: "L'éditeur et son assistant ne voient plus les sections des étapes FUTURES d'un ouvrage : ils voient les sections des étapes déjà parcourues et de l'étape en cours (le planning reste accessible à toute étape). Seuls l'administrateur et le Directeur général voient toute la fiche, y compris les étapes à venir. Objectif : éviter d'agir sur des étapes pas encore atteintes.",
      permissionModules: ["manuscripts"],
      departmentCodes: ["DIRED", "DG"],
    },
    {
      slug: "2026-10-espace-editorial-affichage-harmonise",
      version: "2026.10",
      title: "Nouveauté — Les cartes Correction / Expertise / Réécriture s'affichent de façon cohérente",
      body: "L'espace de travail éditorial (tâches, cycle de correction, assistants IA Correction / Expertise / Réécriture) s'affiche désormais pour TOUT profil pouvant agir sur l'ouvrage — correcteur, assistant éditorial, directeur éditorial, direction générale et administrateur — et plus seulement ceux qui avaient le droit « tâches ». Fini le « carré Réécriture » qui apparaissait sur certaines fiches et pas sur d'autres selon le compte.",
      permissionModules: ["manuscripts", "tasks"],
      departmentCodes: ["CORR", "DIRED", "DG", "SECR"],
    },
    {
      slug: "2026-10-cycle-correction-en-cours-unique",
      version: "2026.10",
      title: "Nouveauté — « Correction éditoriale EN COURS » : un seul cycle à la fois",
      body: "La fiche d'un ouvrage envoyé en correction affiche désormais un bandeau bien visible « 🔵 CORRECTION ÉDITORIALE EN COURS », qui reste actif pendant TOUT le cycle — à travers tous les allers-retours (correcteur, éditeur, infographe) — jusqu'à la clôture (validation finale de la correction). Surtout : il n'est plus possible de créer une SECONDE fiche de correction tant qu'un cycle est ouvert. Si on tente d'en ouvrir une autre, l'ERP refuse avec un message clair et invite à reprendre le cycle existant. Un seul cycle actif par ouvrage ; un nouveau cycle ne peut être ouvert qu'après la clôture du précédent.",
      permissionModules: ["manuscripts", "tasks"],
      departmentCodes: ["CORR", "DIRED", "DG"],
    },
    {
      slug: "2026-10-rubrique-a-publier-site",
      version: "2026.10",
      title: "Nouveauté — Rubrique « À publier (site) »",
      body: "Nouvelle liste « À publier (site) » (pôle Production) : tous les ouvrages arrivés à l'infographie et pas encore publiés y restent affichés — même si l'étape a avancé — jusqu'à publication. Pour chacun : état de complétude (couverture, ISBN, prix, résumé). L'infographe peut y compléter le résumé et le prix, puis cliquer « Publier » (le livre partira sur le site avec ses références ET son résumé). Marketing, commercial et direction consultent la liste mais ne publient pas — seul l'infographe publie. La publication ne bloque jamais l'avancement du manuscrit. Le branchement automatique au site se fera quand son API sera disponible.",
      permissionModules: ["production", "marketing", "commercial", "manuscripts"],
      departmentCodes: ["INFOG", "MKT", "COM", "DG", "DIRED"],
    },
    {
      slug: "2026-10-mes-travaux-integration-si-travail",
      version: "2026.10",
      title: "Nouveauté — Intégration de couverture : affichée seulement quand le correcteur a transmis",
      body: "Ajustement important : une intégration de correction de couverture n'apparaît (dans « Mes travaux de production » comme dans « Mes intégrations de correction ») QUE lorsqu'il y a vraiment quelque chose à faire — le correcteur a réellement DÉPOSÉ un rapport de couverture (un fichier, pas une fiche vide), ou des corrections de couverture ont été retenues. Fini les lignes « 0/0 » pour des ouvrages où le correcteur n'a encore rien transmis : vous ne voyez que vos vrais travaux en attente.",
      permissionModules: ["production"],
      departmentCodes: ["INFOG", "MAQ", "DIRED", "DG"],
    },
    {
      slug: "2026-10-correction-habilitation-par-phase",
      version: "2026.10",
      title: "Nouveauté — Correction : chacun ne dépose que sa propre étape",
      body: "Le relais de correction respecte maintenant strictement les rôles, et l'ERP REFUSE tout dépôt par un profil non habilité : la 1re correction et la 2e relecture (ainsi que les rapports de couverture) ne peuvent être déposées QUE par le CORRECTEUR de l'ouvrage ; la version intégrée et la version corrigée finale (VCF) QUE par le RESPONSABLE ÉDITORIAL intégrateur ; la couverture intégrée et la couverture finale QUE par l'INFOGRAPHE désigné. Rappel du circuit : correcteur → 1re correction ; éditeur → version intégrée ; correcteur → 2e relecture ; éditeur → version finale. Si quelqu'un tente de déposer la pièce d'un autre, un message clair l'en empêche.",
      permissionModules: ["tasks", "manuscripts", "production"],
      departmentCodes: ["CORR", "DIRED", "SECR", "INFOG", "MAQ", "DG"],
    },
    {
      slug: "2026-10-integration-texte-si-rapport",
      version: "2026.10",
      title: "Nouveauté — Intégration éditoriale : affichée seulement quand le correcteur a transmis",
      body: "Même principe que pour la couverture, côté TEXTE : dans « Mes intégrations de correction », un ouvrage n'apparaît pour l'intégrateur éditorial QUE lorsqu'il y a vraiment de la matière — le correcteur a déposé un rapport de correction du texte (1re correction ou 2e relecture), ou des corrections ont été retenues. Un manuscrit qui vient juste d'être soumis au correcteur (0 %, rien transmis) n'apparaît plus prématurément. Vous ne voyez que les ouvrages réellement prêts à intégrer.",
      permissionModules: ["manuscripts", "tasks"],
      departmentCodes: ["DIRED", "SECR", "DG"],
    },
    {
      slug: "2026-10-parcours-de-production-fiche",
      version: "2026.10",
      title: "Nouveauté — « Parcours de production » sur la fiche de l'ouvrage",
      body: "Sur la fiche d'un ouvrage en production, un nouveau bloc « Parcours de production » montre d'un coup d'œil où en est le livre : les étapes TERMINÉES (✓), l'étape EN COURS (→, mise en évidence) et les étapes à venir, VERROUILLÉES (🔒), avec une progression (ex. 3/6). Les étapes verrouillées s'ouvrent automatiquement dès que l'étape en cours est validée. C'est une vue de lecture : on valide toujours depuis le bloc d'étape habituel. Le parcours suit les vraies étapes du circuit (maquette, infographie, ISBN/références, BAT, impression, contrôle qualité).",
      permissionModules: ["production", "manuscripts"],
      departmentCodes: ["INFOG", "MAQ", "IMPR", "DIRED", "DG"],
    },
    {
      slug: "2026-10-mes-travaux-integrations-couverture",
      version: "2026.10",
      title: "Nouveauté — « Mes travaux de production » inclut vos intégrations de correction",
      body: "Les intégrations de correction de couverture (le travail de l'infographe / du maquettiste : reprendre les corrections du correcteur sur la couverture) apparaissent désormais aussi dans « Mes travaux de production ». Plus besoin d'aller dans un écran séparé pour les voir : elles sont listées avec vos autres travaux, avec le nombre de corrections à intégrer. Un clic sur « Ouvrir » vous mène directement à l'ouvrage, sur sa ligne couverture, prêt à déposer. L'écran « Mes intégrations de correction » reste disponible comme avant.",
      permissionModules: ["production"],
      departmentCodes: ["INFOG", "MAQ", "DIRED", "DG"],
    },
    {
      slug: "2026-10-infographe-assignable-references",
      version: "2026.10",
      title: "Nouveauté — L'infographe peut se voir confier l'étape Références / ISBN",
      body: "On peut désormais confier manuellement l'étape « Attribution des références / ISBN / dépôt légal » à un infographe (en plus du secrétariat, de la direction éditoriale et des maquettistes). Pratique quand l'infographe suit l'ouvrage de bout en bout : depuis la vue « ISBN & dépôt légal », « Confier l'étape » propose maintenant aussi les infographes. L'ouvrage apparaît alors dans « Mes travaux de production » de la personne choisie.",
      permissionModules: ["isbn", "manuscripts"],
      departmentCodes: ["INFOG", "SECR", "DIRED", "DG"],
    },
    {
      slug: "2026-10-infographe-proprietaire-production",
      version: "2026.10",
      title: "Nouveauté — L'infographe suit son ouvrage sur toute la production",
      body: "Quand un infographe est désigné à l'intégration des corrections de couverture, il devient le « propriétaire de production » de l'ouvrage : à chaque étape graphique suivante (maquette, infographie, puis attribution des références / ISBN / dépôt légal), l'ouvrage lui est automatiquement confié — il n'a plus besoin qu'on le lui réaffecte à la main, et il le retrouve dans « Mes travaux de production » à chaque étape. L'infographe reçoit pour cela les droits ISBN / dépôt légal. À partir du BAT Final et de l'impression, c'est le pôle dédié qui opère et la Direction générale qui contre-valide (le DG reçoit l'autorité de validation du BAT). Note : les ouvrages déjà engagés avant cette mise à jour gardent leur affectation actuelle ; la règle s'applique aux prochains passages d'étape.",
      permissionModules: ["production", "isbn", "bat", "manuscripts"],
      departmentCodes: ["INFOG", "MAQ", "DIRED", "DG"],
    },
    {
      slug: "2026-10-mes-travaux-tableau-de-bord",
      version: "2026.10",
      title: "Nouveauté — « Mes travaux de production » devient un tableau de bord",
      body: "« Mes travaux de production » s'ouvre désormais sur un TABLEAU récapitulatif de toute votre charge, étape par étape (dans l'ordre réel) : Mes intégrations & corrections → Maquette/Mise en page → Infographie/Couverture → Références/ISBN/Dépôt légal → BAT/Final → Impression. Pour chaque étape : le Total, combien sont En attente, En cours, et Validés/Livrés. D'un coup d'œil vous savez combien de livres sont à chaque étape — sans ouvrir chaque sous-menu. Cliquez sur une étape pour dérouler la liste des ouvrages concernés, puis sur un ouvrage pour ouvrir directement son travail. Les chiffres sont dynamiques : dès qu'une étape est livrée, le compteur se met à jour et l'ouvrage passe à l'étape suivante.",
      permissionModules: ["production", "isbn", "bat"],
      departmentCodes: ["INFOG", "MAQ", "IMPR", "DIRED", "DG"],
    },
    {
      slug: "2026-10-mes-travaux-de-production",
      version: "2026.10",
      title: "Nouveauté — « Mes travaux de production » : un seul espace pour toute la production",
      body: "Fini de chercher son travail dans plusieurs écrans (Maquette, Infographie, ISBN, BAT…). Nouvel espace « Mes travaux de production » dans le pôle Production : il regroupe TOUS les ouvrages qui vous sont confiés en production, classés par état — En cours, À traiter, En attente, Terminés. Pour chaque ouvrage : la tâche à réaliser, une barre de progression, et un bouton « Ouvrir » qui mène directement à la fiche sur la bonne tâche. Les ouvrages « En attente » affichent ce qui manque pour avancer. Les anciens écrans par étape restent disponibles pour l'instant : rien n'est retiré, on ajoute simplement le point d'entrée unique.",
      permissionModules: ["production", "isbn", "bat"],
      departmentCodes: ["INFOG", "MAQ", "IMPR", "DIRED", "DG"],
    },
    {
      slug: "2026-10-couverture-origine-droits-infographie",
      version: "2026.10",
      title: "Nouveauté — Couverture : indiquer l'origine des droits (débloque la validation infographie)",
      body: "On a trouvé pourquoi, même avec la fiche technique remplie et la couverture déposée, « Valider l'infographie » restait refusé : la 1re de couverture doit porter son ORIGINE DES DROITS (création interne / banque d'images sous licence / fournie par l'auteur), et l'écran ne permettait pas de la renseigner. C'est corrigé : dans « Couverture (impression + site) », un menu « Origine des droits (1re de couverture) » est disponible. Il s'applique au dépôt d'une nouvelle couverture, et — si la couverture est déjà déposée — un bouton « Enregistrer les droits » permet de l'ajouter SANS re-téléverser l'image. Une pastille indique « ✓ droits renseignés » ou « ⚠ droits à renseigner ». Une fois l'origine indiquée (et la fiche technique complète), l'infographie se valide normalement.",
      permissionModules: ["production"],
      departmentCodes: ["INFOG", "MAQ", "DIRED", "DG"],
    },
    {
      slug: "2026-10-infographie-validation-message-explicite",
      version: "2026.10",
      title: "Nouveauté — Infographie : on sait enfin POURQUOI « Valider » est refusé",
      body: "Quand l'infographe cliquait « Valider l'infographie » sans que tout soit prêt, rien ne semblait se passer : le message d'erreur apparaissait tout en haut de la page, hors de l'écran sur téléphone. Désormais : (1) le motif du refus s'affiche JUSTE à côté du bouton, et (2) il est EXPLICITE — il dit précisément ce qui manque. Les trois points de contrôle de l'étape (convergence Maquette/Infographie) : la fiche technique de fabrication complète (format, pages, papier, dos, reliure) ; le dos à jour ; et la 1re de couverture déposée comme IMAGE (JPEG/PNG) via « Déposer la couverture » avec l'origine de ses droits (un PDF déposé en livrable ne suffit pas pour le contrôle couverture). Tant que ces points ne sont pas réglés, l'étape ne peut pas passer — mais on voit maintenant clairement lesquels compléter.",
      permissionModules: ["production"],
      departmentCodes: ["INFOG", "MAQ", "DIRED", "DG"],
    },
    {
      slug: "2026-10-pieces-jointes-editorial-cni-niu",
      version: "2026.10",
      title: "Nouveauté — Pièces jointes : dépôt ouvert à l'éditorial + types CNI et NIU",
      body: "La rubrique « Documents de l'ouvrage (pièces jointes) » de la fiche manuscrit permet désormais au Directeur éditorial et à l'Assistant éditorial de DÉPOSER des pièces (ils pouvaient déjà les consulter) : couvertures, contrats scannés, et surtout les pièces d'identité de l'auteur. Deux nouveaux types de pièces sont disponibles dans la liste « Type de pièce » : « Pièce d'identité — CNI » et « NIU (numéro d'identification unique) ». On dépose le scan/la photo comme n'importe quelle autre pièce (glisser-déposer ou « choisir un fichier »), avec le niveau de confidentialité voulu.",
      permissionModules: ["manuscripts", "documents"],
      departmentCodes: ["DIRED", "SECR", "DG"],
    },
    {
      slug: "2026-10-reecriture-carre-passer-etape-confie",
      version: "2026.10",
      title: "Nouveauté — Réécriture : le carré « réaliser / passer l'étape » revient, même dossier confié",
      body: "Correctif : à l'étape Réécriture (comme à l'Expertise), le carré de décision « Réaliser l'étape / Passer l'étape » n'apparaissait plus dès qu'un responsable était désigné pour l'ouvrage — la direction se retrouvait bloquée, sans pouvoir passer l'étape. Désormais, décider de réaliser OU de passer une étape éditoriale à option (Expertise, Réécriture, Planification) reste toujours possible pour la direction éditoriale, même quand le dossier est nominativement confié à un collègue : c'est une décision de direction, elle n'oblige plus à « prendre le dossier » d'abord. Le reste du dossier confié demeure en consultation seule pour ne pas empiéter sur le travail du collègue.",
      permissionModules: ["manuscripts"],
      departmentCodes: ["DIRED", "DG"],
    },
    {
      slug: "2026-10-cycle-correction-historique-cloture",
      version: "2026.10",
      title: "Nouveauté — Cycle de correction : référence, historique et fiche de clôture",
      body: "Chaque correction d'un ouvrage reçoit maintenant une RÉFÉRENCE claire (ex. COR-2026-001) et un numéro (Correction #1, #2…), affichés sur la fiche à côté du bandeau « correction en cours ». Nouveau panneau « 🗂️ Historique du cycle de correction » : on y voit, pour chaque cycle, la FRISE complète de tous les mouvements — date et heure, qui a déposé, son rôle, à qui le dossier a été renvoyé, le motif, les observations, le fichier concerné et l'étape. Les allers-retours (correcteur ↔ éditeur ↔ infographe) ne créent plus de « nouvelle correction » : ce sont des mouvements du MÊME cycle. Quand la correction est validée, le cycle passe « Terminée » avec une fiche de clôture (qui a clôturé, quand, quelle version finale). Après clôture, si l'ouvrage repasse un jour en correction, un nouveau cycle (#2) s'ouvre avec sa propre référence. Plus de confusion : on sait toujours qui a fait quoi, et dans quel cycle.",
      permissionModules: ["manuscripts", "tasks", "production"],
      departmentCodes: ["CORR", "DIRED", "INFOG", "DG"],
    },
    {
      slug: "2026-10-anomalies-texte-extraction-avant-manuscrit",
      version: "2026.10",
      title: "Nouveauté — Correction : les anomalies du TEXTE réapparaissent (plus seulement la couverture)",
      body: "Vous avez signalé que « Anomalies à traiter » ne montrait plus que les anomalies de couverture, plus celles du texte. La cause : pour une correction de texte, les fiches d'anomalies étaient extraites du rapport APRÈS la longue fabrication du manuscrit corrigé. Si le serveur recyclait la tâche pendant cette fabrication, l'extraction était sautée — le rapport et le fichier corrigé arrivaient bien, mais sans fiches d'anomalies. La couverture, elle, n'a pas cette étape longue, donc ses anomalies passaient toujours. C'est corrigé : les anomalies sont maintenant extraites DÈS que le rapport est prêt, AVANT la fabrication du manuscrit corrigé — elles ne peuvent plus être perdues. En plus, un bouton « 🔧 Récupérer les anomalies manquantes » apparaît dans « Anomalies à traiter » : un clic régénère les fiches des corrections déjà terminées qui n'en avaient pas (sans jamais toucher aux décisions déjà prises, ni créer de doublon).",
      permissionModules: ["manuscripts", "tasks"],
      departmentCodes: ["CORR", "DIRED", "DG"],
    },
    {
      slug: "2026-10-relecture-ia-pourcentage-tous-profils",
      version: "2026.10",
      title: "Nouveauté — Relecture IA : l'avancement en % visible par chaque profil impliqué",
      body: "Avant, seul celui qui avait lancé l'analyse (souvent l'éditeur ou la direction éditoriale) voyait le pourcentage d'avancement du rapport. Le correcteur, lui, devait repasser par la page de l'éditeur pour savoir où en était le travail. C'est corrigé. Désormais, dès qu'un lancement est actif — relecture, correction BAT1, correction BAT2, couverture, évaluation ou réécriture — CHAQUE profil habilité et directement concerné voit le même pourcentage d'avancement depuis SA propre page (« Mes corrections », « Mes lectures », la fiche de l'ouvrage…). Le bouton affiche « Analyse en cours… X % » et la barre d'avancement de l'historique se met à jour toute seule, au même rythme pour tout le monde, parce que c'est la même source. Plus besoin de revenir sur la page d'un collègue pour connaître l'état d'avancement.",
      permissionModules: ["manuscripts", "tasks"],
      departmentCodes: ["CORR", "DIRED", "DG"],
    },
    {
      slug: "2026-10-proforma-commande-tous-les-libelles",
      version: "2026.10",
      title: "Nouveauté — Proforma d'une commande à facturer : tous les libellés et leurs montants ressortent",
      body: "Vous avez signalé que, sur une commande à facturer, les libellés saisis (les ouvrages, ou les lignes « Autre ») et leurs montants ne ressortaient pas sur la proforma imprimée : on n'y voyait qu'une seule ligne globale avec l'intitulé de la commande. C'est corrigé. Désormais le bouton « Proforma (PDF) » reprend CHAQUE ligne de la commande — désignation, quantité, prix unitaire et total — exactement comme la facture définitive. La facture officielle, elle, affichait déjà bien le détail : seule la proforma reconstruite à la volée l'aplatissait. Plus rien ne manque entre la proforma et la facture.",
      permissionModules: ["finance", "commercial"],
      departmentCodes: ["FIN", "COMM", "DG"],
    },
    {
      slug: "2026-10-lettre-decision-cachet-remonte",
      version: "2026.10",
      title: "Nouveauté — Lettre de décision : le cachet remonté pour ne plus être coupé en bas de page",
      body: "Vous avez remarqué que, sur la lettre de décision imprimée, le cachet « Direction Éditoriale » placé en bas de la première page était coupé par le bord de page : une partie du tampon ressortait sur la deuxième page. C'est corrigé. Le cachet est maintenant remonté pour rester entièrement contenu dans le bloc de signature — il tient donc en entier sur la première page, en chevauchant légèrement la mention « Pour Éclosion Édition / La Direction éditoriale », comme un vrai tampon apposé à la main. La zone de signature manuscrite et la ligne « Nom du responsable » restent en place pour être remplies après impression.",
      permissionModules: ["decision_editoriale"],
      departmentCodes: ["DIRED", "SECR", "DG"],
    },
    {
      slug: "2026-10-catalogue-couvertures-en-masse",
      version: "2026.10",
      title: "Nouveauté — Catalogue : ajouter toutes les couvertures d'un coup",
      body: "Après l'import en masse des ouvrages du fonds, les fiches étaient bien là (titre, auteur, genre, collection, résumé) mais SANS image de couverture : l'import n'apporte que le texte, pas les images. Résultat, le catalogue affichait un petit livre 📖 à la place des vignettes. Plutôt que d'ouvrir chaque fiche une par une pour y déposer la couverture, un nouveau bouton « 🖼️ Ajouter les couvertures (en masse) » apparaît en haut du catalogue. Vous choisissez TOUTES les images d'un coup : chaque fichier est rapproché automatiquement d'un ouvrage d'après son nom (comparé au titre), vous vérifiez/corrigez le rapprochement avec un menu déroulant par image, puis vous téléversez. Chaque image est déposée comme « 1ère de couverture » et la vignette apparaît aussitôt dans le catalogue. Astuce : pour un rapprochement automatique fiable, nommez chaque image comme le titre de l'ouvrage (ex. « Bozayeur.jpg »). Réservé aux profils qui gèrent les visuels (droit Production).",
      permissionModules: ["communication", "production"],
      departmentCodes: ["INFOG", "MKT", "COM", "DIRED", "DG"],
    },
    {
      slug: "2026-10-couvertures-masse-connexion-lente",
      version: "2026.10",
      title: "Nouveauté — Ajout des couvertures : fiabilisé sur connexion lente",
      body: "Vous avez signalé que l'envoi groupé des couvertures échouait (« Failed to fetch ») sur une connexion faible. En cause : le réseau trop lent qui coupait l'envoi avant la fin. C'est fiabilisé. Désormais, avant chaque envoi, l'image est automatiquement ALLÉGÉE (redimensionnée et recompressée) — un fichier bien plus léger passe là où un gros fichier échouait. Et si l'envoi est coupé par le réseau, il est RÉESSAYÉ automatiquement (plusieurs tentatives). Un bouton « Réessayer » apparaît aussi pour relancer uniquement les couvertures en échec, sans re-sélectionner les fichiers et sans ré-envoyer celles déjà réussies. Conseil : pour aller plus vite, lancez l'envoi sur une connexion Wi-Fi stable et désactivez l'économiseur de données/batterie.",
      permissionModules: ["communication", "production"],
      departmentCodes: ["INFOG", "MKT", "COM", "DIRED", "DG"],
    },
    {
      slug: "2026-10-couvertures-masse-selection-cumulative",
      version: "2026.10",
      title: "Nouveauté — Ajout des couvertures : sélectionner les images en plusieurs fois",
      body: "Vous avez remarqué qu'en ajoutant les couvertures, seules quelques images apparaissaient alors que vous en aviez beaucoup à charger. En cause : chaque nouvelle sélection REMPLACAIT la précédente, et beaucoup de galeries de téléphone ne laissent choisir qu'un petit lot à la fois. C'est corrigé : les sélections s'AJOUTENT maintenant les unes aux autres. Cliquez « Ajouter d'autres images… » autant de fois qu'il faut — tout s'empile dans la liste (un même fichier n'est jamais ajouté deux fois). Un compteur indique combien d'images sont sélectionnées et combien sont déjà rapprochées d'un ouvrage, et un bouton « Vider la liste » permet de tout recommencer. Vous pouvez donc charger vos 30+ couvertures en plusieurs passages, puis tout téléverser d'un coup.",
      permissionModules: ["communication", "production"],
      departmentCodes: ["INFOG", "MKT", "COM", "DIRED", "DG"],
    },
    {
      slug: "2026-10-couvertures-masse-images-non-reconnues",
      version: "2026.10",
      title: "Nouveauté — Ajout des couvertures : images non reconnues désormais acceptées",
      body: "Vous avez signalé qu'après avoir choisi des images, rien ne s'affichait. En cause : selon l'endroit d'où vous preniez les fichiers sur le téléphone (gestionnaire de fichiers, Téléchargements, archive décompressée), Android n'indiquait pas que c'était des images, et l'outil les écartait toutes — d'où la liste vide, sans explication. C'est corrigé : une image est maintenant reconnue aussi par son EXTENSION (.jpg, .png…), pas seulement par le type annoncé par le téléphone. De plus, chaque image est systématiquement reconvertie proprement avant l'envoi (le serveur ne refuse plus un format mal déclaré), et si jamais un fichier n'est pas une image, un message clair vous le dit au lieu de laisser la liste vide. Vous pouvez donc charger vos couvertures quelle que soit leur provenance.",
      permissionModules: ["communication", "production"],
      departmentCodes: ["INFOG", "MKT", "COM", "DIRED", "DG"],
    },
    {
      slug: "2026-10-couvertures-masse-explorateur-fichiers",
      version: "2026.10",
      title: "Nouveauté — Ajout des couvertures : on choisit depuis l'explorateur de fichiers",
      body: "Vous avez signalé que le bouton ouvrait Google Photos (la galerie) au lieu d'un explorateur de fichiers, et que vos couvertures n'y apparaissaient pas. C'est corrigé : le bouton « Ouvrir l'explorateur de fichiers… » ouvre désormais le gestionnaire de fichiers du téléphone, où vous naviguez dans les dossiers et sélectionnez vos images (plusieurs à la fois). Vous ne dépendez plus de la galerie photo. Si, selon le téléphone, une liste d'applications s'affiche, choisissez « Fichiers » / « Explorateur ». Idéal : décompressez le dossier des couvertures que vous avez reçu, puis sélectionnez-y les fichiers — ils sont déjà nommés comme les titres, donc le rapprochement se fait tout seul.",
      permissionModules: ["communication", "production"],
      departmentCodes: ["INFOG", "MKT", "COM", "DIRED", "DG"],
    },
    {
      slug: "2026-10-couvertures-masse-zip-direct",
      version: "2026.10",
      title: "Nouveauté — Ajout des couvertures : sélectionnez directement le fichier .zip",
      body: "Vous avez reçu les couvertures dans un fichier .zip mais votre téléphone ne savait pas l'ouvrir pour en sortir les images. C'est réglé : vous pouvez désormais sélectionner DIRECTEMENT le fichier .zip dans l'explorateur de fichiers — l'outil le décompresse tout seul et en sort les images, sans que vous ayez à l'ouvrir vous-même. Pratique : un seul fichier à choisir au lieu de dizaines d'images. Pendant l'opération, un message « Décompression du ZIP… » s'affiche, puis les couvertures apparaissent, déjà rapprochées des ouvrages. Les images (.jpg/.png) restent bien sûr sélectionnables une par une comme avant.",
      permissionModules: ["communication", "production"],
      departmentCodes: ["INFOG", "MKT", "COM", "DIRED", "DG"],
    },
    {
      slug: "2026-10-facture-avance-solde",
      version: "2026.10",
      title: "Nouveauté — Facture : saisir une avance et afficher le solde à régler",
      body: "À la demande du responsable financier : quand on établit une facture (depuis une commande à facturer), on peut maintenant saisir une AVANCE déjà versée. La facture imprime alors deux lignes sous le total — « Avance » (libellé modifiable, ex. « Avance sur impression ») et « Solde à régler » (Total − avance) — comme sur le modèle papier. L'avance n'est pas qu'un affichage : elle est enregistrée comme un vrai encaissement (avec le mode de paiement choisi), donc le suivi des règlements, les créances et le « reste à payer » restent justes. Si l'avance couvre tout le montant, la facture passe directement « réglée ». Pour une facture au-dessus du seuil (validation du DG), l'avance est encaissée automatiquement au moment où le DG valide.",
      permissionModules: ["finance"],
      departmentCodes: ["FIN", "DG"],
    },
    {
      slug: "2026-10-manuscrits-regroupes-par-etape-recherche",
      version: "2026.10",
      title: "Nouveauté — Manuscrits : rangés par étape + barre de recherche sur chaque écran",
      body: "Les écrans qui listent plusieurs manuscrits (surtout « Acceptés & en production », qui couvre beaucoup d'étapes) affichaient tout en vrac. Désormais, chaque écran range les manuscrits PAR ÉTAPE (dans l'ordre du circuit éditorial : planification, correction, mise en page… jusqu'au suivi), et à l'intérieur de chaque étape du PLUS ANCIEN au plus récent selon la date d'ENTRÉE dans l'étape — comme une file d'attente, ce qui attend le plus longtemps apparaît en premier. Une colonne « À cette étape depuis » indique cette date. Et une BARRE DE RECHERCHE est ajoutée en haut de chaque écran : tapez un titre, un numéro ou un genre pour retrouver un manuscrit instantanément. Même présentation partout, pour plus de cohérence.",
      permissionModules: ["manuscripts"],
      departmentCodes: ["SECR", "DIRED", "CORR", "MAQ", "INFOG", "COM", "DG"],
    },
    {
      slug: "2026-10-classification-genre-debloque-references",
      version: "2026.10",
      title: "Nouveauté — Attribution des références débloquée : le genre tient lieu de classification",
      body: "Vous avez signalé que l'infographe/maquettiste ne pouvait pas valider l'étape « Attribution des références » : le message « Complétude non atteinte : classification_affectee » bloquait, alors que tout semblait rempli. La cause : le contrôle réclamait une classification « Thema » (une nomenclature internationale) qu'AUCUN écran ne permettait de saisir — donc impossible à satisfaire. C'est corrigé : désormais, le GENRE de l'ouvrage (Roman, Essai, Poésie…), déjà renseigné par l'éditorial, tient lieu de classification. Dès que l'ISBN, le dépôt légal et la fiche de métadonnées (résumé + poids) sont là, l'étape peut être validée. (Les codes Thema restent acceptés en option pour qui veut la classification internationale fine.)",
      permissionModules: ["isbn", "manuscripts"],
      departmentCodes: ["INFOG", "MAQ", "SECR", "DIRED", "DG"],
    },
    {
      slug: "2026-10-catalogue-resume-editable-badge-logo",
      version: "2026.10",
      title: "Nouveauté — Catalogue : écrire le résumé d'un ouvrage + le badge ne cache plus le logo",
      body: "Deux améliorations sur le catalogue. (1) On peut maintenant RATTACHER un résumé (la « légende ») à chaque ouvrage, directement depuis le catalogue : cliquez sur un ouvrage, puis sur « ✏️ Ajouter un résumé » (ou « Modifier »), collez le texte et enregistrez. Le résumé s'affiche replié et se déroule au clic, comme demandé. Réservé au pôle Marketing. (2) Le badge doré du genre/collection, qui se trouvait en bas de la vignette, masquait parfois le logo Éclosion imprimé en pied de couverture : il est désormais placé EN HAUT de la vignette, pour ne jamais recouvrir le logo (charte maison).",
      permissionModules: ["communication"],
      departmentCodes: ["MKT", "COM", "INFOG", "DIRED", "DG"],
    },
    {
      slug: "2026-10-catalogue-couverture-entiere-badge-dessous",
      version: "2026.10",
      title: "Nouveauté — Catalogue : couvertures affichées en entier, badge sous la vignette",
      body: "Vous avez remarqué que certaines premières de couverture étaient coupées (on ne voyait pas toute l'image) et que le badge de collection masquait encore le logo Éclosion. Deux corrections : (1) la couverture s'affiche désormais ENTIÈREMENT dans la vignette (plus de rognage du haut ni du bas) — le logo en pied de couverture reste donc visible ; (2) le badge du genre/collection n'est plus posé par-dessus l'image : il est affiché EN DESSOUS de la vignette, sous forme de petite pastille dorée. Résultat : la couverture est montrée en entier et rien ne recouvre plus le logo.",
      permissionModules: ["communication"],
      departmentCodes: ["MKT", "COM", "INFOG", "DIRED", "DG"],
    },
    {
      slug: "2026-10-magasin-reception-ouvrage-absent",
      version: "2026.10",
      title: "Nouveauté — Magasin : réception directe des ouvrages et signalement d'un ouvrage absent du catalogue",
      body: "Le magasinier peut désormais réceptionner les ouvrages de façon autonome, dans « Stock & magasin » → « Réception des ouvrages ». (1) ENTRÉE DIRECTE : choisir l'ouvrage (titre/ISBN), saisir la quantité reçue, la date, la provenance (fournisseur/achat direct, don, régularisation, autre) et des observations ; le stock est mis à jour automatiquement et le mouvement est tracé (qui, quand, d'où). C'est une entrée COMPLÉMENTAIRE : les réceptions d'imprimerie restent sur le bon de commande et les retours clients sur le module retours, pour ne jamais compter deux fois. Possible dès qu'un ouvrage a une fiche, même s'il est encore en cours de production. (2) OUVRAGE ABSENT DU CATALOGUE : si le livre reçu n'a pas encore de fiche, « Signaler un ouvrage absent » transmet une demande de création de fiche au service habilité (éditorial/direction), avec les informations disponibles — sans inventer un ISBN ou une date manquante. Une fois la fiche créée/validée, le service rattache la demande et le stock reçu y est crédité. Chaque opération (entrée, demande, rattachement, rejet) est horodatée et tracée.",
      permissionModules: ["stock"],
      departmentCodes: ["STOCK", "DIRED", "DG"],
    },
    {
      slug: "2026-10-bat-flux-un-seul-profil-libelles-clairs",
      version: "2026.10",
      title: "Nouveauté — Bon à tirer : un parcours plus clair, géré par un seul profil",
      body: "On a simplifié et clarifié le BAT Final (bon à tirer), suite à vos retours. (1) PLUS CLAIR : la fiche affiche maintenant l'état du bon à tirer sous forme d'étapes — « Étape 1/3 — Vérification en cours », « Étape 2/3 — En attente de signature », « Étape 3/3 — Signé (bon pour impression) » — au lieu de termes flous comme « En contrôle ». Dans la liste de contrôle, un point indispensable s'affiche « obligatoire » tant qu'il n'est pas coché, puis « ✓ fait » une fois coché : plus de mot « bloquant » qui restait même après avoir tout coché. (2) UN SEUL PROFIL : la personne qui PRÉPARE le bon à tirer (pôle Infographie, droit « BAT : saisie ») peut désormais faire avancer tout le parcours elle-même — passer « en attente de signature », déposer le SCAN du BAT signé de la main de l'auteur, puis enregistrer la signature « bon pour impression ». Avant, ce passage réclamait un droit « BAT : validation » et affichait « action non autorisée ». La vraie sécurité ne change pas : rien ne part à l'impression sans la CONTRE-VALIDATION de la Direction à l'étape finale du circuit. (3) RAPPEL : le bouton « Signer » ne s'active qu'après avoir déposé le scan du BAT signé par l'auteur, et coché la case de confirmation.",
      permissionModules: ["bat"],
      departmentCodes: ["INFOG", "MAQ", "CQ", "DIRED", "DG"],
    },
    {
      slug: "2026-10-bat-corriger-fichiers-interieur-couverture",
      version: "2026.10",
      title: "Nouveauté — Bon à tirer : corriger un fichier intérieur/couverture déposé par erreur",
      body: "Vous nous avez signalé qu'une fois les fichiers intérieur et couverture déposés dans le bon à tirer, il était impossible de revenir en arrière si on s'était trompé de fichier. C'est corrigé : dans la section « BAT Final et contrôle qualité », un encadré « Fichiers du bon à tirer » affiche désormais les deux fichiers choisis (intérieur + couverture) et un bouton « Corriger les fichiers » permet d'en remplacer un ou les deux par le bon fichier (parmi ceux déposés dans « Documents de l'étape »). Possible à tout moment TANT QUE le bon à tirer n'est pas encore signé. Une fois signé, le dossier est verrouillé (règle de sécurité : rien ne change après le bon pour impression).",
      permissionModules: ["bat"],
      departmentCodes: ["INFOG", "MAQ", "CQ", "DIRED", "DG"],
    },
    {
      slug: "2026-10-bat-final-rafraichissement-1re-signature",
      version: "2026.10",
      title: "Nouveauté — BAT Final : l'écran se met à jour tout de suite après la 1re signature",
      body: "Vous nous avez signalé une incohérence sur le BAT Final : après la 1re signature de l'infographe, le bouton « Valider le BAT (1re signature) » restait affiché/allumé, un nouveau clic renvoyait « le BAT est déjà pré-validé », et l'encadré continuait d'annoncer qu'on attendait la 1re signature. C'est corrigé : dès que la 1re signature est posée, la fiche se resynchronise immédiatement — le bouton de 1re signature disparaît et l'encadré passe à « En attente de la contre-validation de la Direction générale ». Pour rappel, l'ordre reste : l'infographe pose la 1re signature → la Direction générale contre-valide (une autre personne) → l'ouvrage passe à la contractualisation, puis à l'impression.",
      permissionModules: ["bat"],
      departmentCodes: ["INFOG", "MAQ", "CQ", "DIRED", "DG"],
    },
    {
      slug: "2026-10-sage-position-dossier-documents",
      version: "2026.10",
      title: "Nouveauté — SAGE retrouve la position exacte d'un manuscrit et ses documents",
      body: "Dans « Échanger avec SAGE », vous pouvez désormais demander où en est un ouvrage et récupérer ses fichiers, en langage naturel : « Où en est le dossier du roman de tel auteur ? », « À quelle étape est bloqué ce manuscrit et qui en est responsable ? », « Montre-moi les documents déposés pour ce projet », « Retrouve le dernier rapport de correction ». SAGE va chercher dans les vrais dossiers d'Eclospace : il identifie l'étape actuelle dans le processus paramétré, le collaborateur affecté, la dernière validation enregistrée, les étapes en attente, puis liste les documents déposés (type, date, déposant). Les documents qu'il retrouve s'affichent sous sa réponse avec un lien pour les OUVRIR ou les TÉLÉCHARGER directement, sans naviguer dans les modules. Il distingue toujours la version la plus récente, et ne supprime ni ne remplace les anciennes. S'il ne trouve pas un dossier ou un document, il le dit — il n'invente jamais une étape, un statut ou un fichier. Réservé à la Direction générale et à l'administrateur.",
      permissionModules: [],
      departmentCodes: ["DG"],
      roleCodes: ["ADMIN_GENERAL", "DIR_GENERAL"],
    },
    {
      slug: "2026-10-sage-apprentissage-lot-4",
      version: "2026.10",
      title: "Nouveauté — SAGE apprend de vos échanges et vous propose des enrichissements",
      body: "Dernière étape de la montée en puissance de SAGE : dans « Échanger avec SAGE » → « Connaissances de la maison », un bouton « ✨ Analyser mes échanges » lance une relecture de vos conversations récentes. SAGE en tire trois choses : les QUESTIONS RÉCURRENTES qui mériteraient une explication de référence, ses LACUNES (ce sur quoi il a manqué d'une information fiable) et des PROPOSITIONS de fiches de connaissance à ajouter à la mémoire de la maison. Rien n'entre tout seul : chaque proposition s'affiche « à valider » — vous cliquez « Valider » (elle devient officielle et SAGE s'en sert) ou « Rejeter ». SAGE ne propose que ce qui ressort clairement de vos échanges (par exemple une décision que vous avez prise) et n'invente jamais une règle ou un chiffre. C'est l'apprentissage « sous contrôle » : SAGE s'enrichit au fil du temps, mais la direction garde la main sur ce qui devient vérité de la maison. Réservé à la Direction générale et à l'administrateur.",
      permissionModules: [],
      departmentCodes: ["DG"],
      roleCodes: ["ADMIN_GENERAL", "DIR_GENERAL"],
    },
    {
      slug: "2026-10-sage-memoire-connaissances-lot-3",
      version: "2026.10",
      title: "Nouveauté — SAGE retient durablement les connaissances de la maison",
      body: "Dans « Échanger avec SAGE », une rubrique « Connaissances de la maison » vous permet d'enseigner à SAGE ce qu'il doit tenir pour vrai sur Éclosion : histoire, collections, procédures de soumission, critères éditoriaux, décisions actées… Chaque fiche (un titre + un contenu, rangée par catégorie) est validée par vous et devient une connaissance officielle : SAGE s'appuie dessus dans TOUTES vos conversations, et elle est conservée durablement (elle ne disparaît pas à la fermeture). Vous pouvez ajouter, modifier ou retirer une fiche à tout moment. Et quand SAGE formule quelque chose que vous voulez garder, le lien « 📌 Retenir » sous sa réponse l'enregistre d'un clic (comme décision/connaissance). SAGE continue de distinguer une idée explorée d'une décision validée, et n'invente jamais une règle ou un chiffre : si ce n'est pas dans les connaissances validées, il vous le dit. Réservé, comme l'espace, à la Direction générale et à l'administrateur.",
      permissionModules: [],
      departmentCodes: ["DG"],
      roleCodes: ["ADMIN_GENERAL", "DIR_GENERAL"],
    },
    {
      slug: "2026-10-sage-dialogue-catalogue-erp-lot-2",
      version: "2026.10",
      title: "Nouveauté — SAGE connaît désormais les manuscrits d'Eclospace dans vos échanges",
      body: "Dans « Échanger avec SAGE », SAGE s'appuie maintenant sur les VRAIS dossiers enregistrés dans Eclospace. Vous pouvez lui demander par exemple : « Quels manuscrits sont en attente d'évaluation ? », « Fais le point sur les projets en cours », « Quels projets sont bloqués et à quelle étape ? », « Retrouve le dossier du roman de tel auteur », « Compare les ouvrages de cette collection » ou « Prépare une synthèse des manuscrits qui attendent une décision ». Il lit les métadonnées réelles (référence, titre, auteur, genre, étape actuelle, dates) — pas une copie, la base elle-même. S'il ne trouve pas un ouvrage ou un auteur, il le dit clairement au lieu d'inventer. Pour analyser le TEXTE d'un manuscrit (et non ses informations de dossier), passez par son espace « SAGE — Éditeur ». Réservé, comme l'espace, à la Direction générale et à l'administrateur.",
      permissionModules: [],
      departmentCodes: ["DG"],
      roleCodes: ["ADMIN_GENERAL", "DIR_GENERAL"],
    },
    {
      slug: "2026-10-sage-espace-dialogue-dg-lot-1",
      version: "2026.10",
      title: "Nouveauté — « Échanger avec SAGE » : votre espace de dialogue privé",
      body: "Dans Pilotage, une nouvelle rubrique « Échanger avec SAGE » vous ouvre un espace de travail privé avec SAGE, l'éditeur de la maison — réservé à la Direction générale et à l'administrateur. Vous y dialoguez librement, comme avec un collaborateur éditorial : réfléchir à une collection, à un projet, à un manuscrit (déjà enregistré ou simple idée), demander un avis argumenté ou une synthèse. Pas de formulaire ni de catégorie à choisir : vous écrivez, SAGE répond. Vos conversations sont conservées (historique), vous pouvez en créer de nouvelles, les renommer, reprendre une discussion plus tard — et elles ne sont visibles que de vous. SAGE garde son franc-parler professionnel : il argumente, signale les risques et n'approuve pas tout par principe ; il n'invente jamais un chiffre, un statut ou une décision, et une idée discutée ne devient jamais une décision officielle tant que vous ne l'avez pas validée. C'est la première étape : la consultation directe des manuscrits de l'ERP et la mémoire des connaissances de la maison arriveront ensuite.",
      permissionModules: [],
      departmentCodes: ["DG"],
      roleCodes: ["ADMIN_GENERAL", "DIR_GENERAL"],
    },
    {
      slug: "2026-10-facture-date-emission-impression",
      version: "2026.10",
      title: "Nouveauté — La facture porte la date de validation et la date d'impression",
      body: "La date qui figure sur la facture est désormais celle de sa VALIDATION DÉFINITIVE (et non celle du jour où on a commencé à l'établir). Pour une facture au-dessus du seuil, c'est le jour où la Direction la contre-valide ; pour les autres, le jour où elle est émise. La facture affiche aussi la DATE D'IMPRESSION (le jour où le document est édité). Et la Finance peut AJUSTER cette date d'émission : sur une facture émise mais pas encore tirée, un bouton « Ajuster la date » permet de saisir la date exacte à imprimer (format AAAA-MM-JJ) — utile quand une facture est préparée un jour et validée/éditée un autre. Règle de sécurité : une fois la facture imprimée (« tirée »), elle fait foi et sa date ne peut plus être modifiée ; la date saisie ne peut pas non plus être postérieure à aujourd'hui. Chaque ajustement est tracé.",
      permissionModules: ["finance"],
      departmentCodes: ["FIN", "DG"],
    },
    {
      slug: "2026-10-sage-conversation-naturelle",
      version: "2026.10",
      title: "Nouveauté — SAGE converse de façon plus naturelle",
      body: "SAGE parle désormais comme un vrai éditeur de la maison, pas comme un assistant qui récite des consignes. Concrètement : il répond directement à la question au lieu d'annoncer ce qu'il va faire ; il ne dit plus « je vais procéder à l'analyse », « j'ai bien pris en compte votre demande », « n'hésitez pas à me fournir davantage d'informations » et autres tournures d'assistant ; il ne commente plus son propre fonctionnement et ne se présente jamais comme une intelligence artificielle ; il suit le fil de l'échange sans redemander ce qui a déjà été dit, pose une question à la fois quand c'est nécessaire, et accepte de répondre en une seule phrase quand la question est simple. Les documents structurés (diagnostic, fiche de lecture, contrôles) gardent leur présentation claire — mais sans tics ni formules toutes faites. Réservé, comme SAGE, à la Direction générale et à l'administrateur.",
      permissionModules: [],
      departmentCodes: ["DG"],
      roleCodes: ["ADMIN_GENERAL", "DIR_GENERAL"],
    },
    {
      slug: "2026-10-facture-acompte-reliquat-vente-prestation",
      version: "2026.10",
      title: "Nouveauté — Acompte et reliquat sur la facture de vente et de prestation",
      body: "Vous pouviez déjà saisir un acompte sur la facture d'une « commande à facturer » (livre scolaire) ; c'est maintenant possible aussi sur les deux autres factures de la Finance. (1) FACTURE DE VENTE (depuis une livraison) : au moment de créer la livraison, un bloc « Acompte versé » permet d'indiquer le montant déjà payé, son libellé et le mode de paiement. (2) FACTURE DE PRESTATION ÉDITORIALE (compte d'auteur) : en cliquant « Établir la facture », une fenêtre propose de saisir l'acompte de l'auteur (montant, libellé, mode), avec l'aperçu du solde. Dans les deux cas, la facture imprimée fait apparaître « Avance » puis « Solde à régler » (le reliquat), et l'acompte est enregistré comme un encaissement réel (il réduit la créance). Laissez à 0 s'il n'y a pas d'acompte.",
      permissionModules: ["finance", "commercial"],
      departmentCodes: ["FIN", "COM", "DG"],
    },
    {
      slug: "2026-10-sage-journal-editorial-lot-h",
      version: "2026.10",
      title: "Nouveauté — SAGE : le journal éditorial de chaque ouvrage",
      body: "Vous pouvez désormais consulter l'HISTORIQUE complet du travail de SAGE sur un ouvrage. Dans l'espace SAGE, en bas de la fiche d'un ouvrage, la section « Journal éditorial » liste, par date, tout ce qui a été fait : diagnostic établi, questions posées et réponses, analyses de cohérence, vérifications documentaires, traductions, fiches de lecture, textes de présentation, lettres à l'auteur, préparations de copie, contrôles bibliographiques et typographiques, propositions de réécriture et leurs décisions (acceptée/refusée), et même les messages supprimés (on garde la trace du mouvement, sans réafficher le contenu effacé). Chaque ligne indique la date, l'auteur de l'action et l'état. Le journal se télécharge en PDF (en-tête « Éditions Éclosion — Service éditorial »), pratique pour archiver ou joindre au dossier. Réservé, comme SAGE, à la Direction générale et à l'administrateur.",
      permissionModules: [],
      departmentCodes: ["DG"],
      roleCodes: ["ADMIN_GENERAL", "DIR_GENERAL"],
    },
    {
      slug: "2026-10-sage-preparation-copie-normes-lot-g",
      version: "2026.10",
      title: "Nouveauté — SAGE prépare la copie et contrôle les normes (typographie, bibliographie)",
      body: "SAGE gagne les gestes de la préparation de copie, dans l'espace SAGE, section « Préparation de copie & normes ». (1) PRÉPARATION DE COPIE : choisissez un chapitre de l'ouvrage (ceux détectés au diagnostic apparaissent dans une liste) ou collez un passage ; SAGE rend le texte corrigé (orthographe, grammaire, typographie, répétitions) AVEC la liste des corrections classées par catégorie et le niveau d'intervention retenu — sans toucher au fond ni à la voix de l'auteur. (2) RÉFÉRENCES BIBLIOGRAPHIQUES : il repère la norme utilisée (APA, Chicago, MLA…), signale les mélanges de normes, les citations sans entrée (et inversement), les références incomplètes, et propose une harmonisation — sans jamais inventer une source manquante. (3) TYPOGRAPHIE : il vérifie espaces insécables, guillemets, tirets de dialogue, capitales, italiques, nombres et dates selon la langue, avec des exemples avant → après et en distinguant la règle de la simple préférence de maison. Chaque résultat se télécharge en PDF. Réservé, comme SAGE, à la Direction générale et à l'administrateur.",
      permissionModules: [],
      departmentCodes: ["DG"],
      roleCodes: ["ADMIN_GENERAL", "DIR_GENERAL"],
    },
    {
      slug: "2026-10-sage-livrables-editoriaux-lot-f",
      version: "2026.10",
      title: "Nouveauté — SAGE rédige vos documents éditoriaux (fiche de lecture, 4e de couverture, lettre à l'auteur)",
      body: "SAGE ne fait plus seulement analyser : il RÉDIGE pour vous, à partir de l'ouvrage, trois livrables prêts à l'emploi (section « Livrables éditoriaux » dans l'espace SAGE). (1) FICHE DE LECTURE : une synthèse courte et orientée décision — pitch, public, forces/faiblesses, et une recommandation claire (publier en l'état / après retravail / à revoir / ne pas retenir) avec ses arguments. (2) TEXTES DE PRÉSENTATION & PROMOTION : 4e de couverture, résumé catalogue, synopsis, argumentaire libraires/presse, accroche et mots-clés — utiles pour le catalogue. (3) LETTRE À L'AUTEUR : un courrier éditorial diplomate (forces, axes de travail classés par priorité, points laissés à sa liberté), signé « Le Service éditorial — Éditions Éclosion ». Chaque livrable se télécharge en PDF. Comme tout document livré par la maison, aucun ne mentionne la manière dont il a été produit, et SAGE n'invente ni citation de presse, ni prix, ni chiffre de vente. Réservé, comme SAGE, à la Direction générale et à l'administrateur.",
      permissionModules: [],
      departmentCodes: ["DG"],
      roleCodes: ["ADMIN_GENERAL", "DIR_GENERAL"],
    },
    {
      slug: "2026-10-sage-supprimer-message-export-pdf",
      version: "2026.10",
      title: "Nouveauté — SAGE : supprimer un message et télécharger une réponse en PDF",
      body: "Deux petits conforts dans l'espace SAGE. (1) Vous pouvez SUPPRIMER un message de la conversation (votre question comme une réponse) : un lien « 🗑 Supprimer » apparaît sous chaque message. Le message disparaît de l'historique et n'est plus transmis à SAGE pour la suite (il reste toutefois conservé en base, car nous ne supprimons jamais définitivement — règle d'intégrité de la maison). (2) Vous pouvez TÉLÉCHARGER une réponse de SAGE en PDF : sous chaque réponse aboutie, un lien « 📄 Télécharger en PDF » produit une note propre, en-tête « Éditions Éclosion — Service éditorial », avec le titre de l'ouvrage et la date, prête à imprimer ou à partager. Réservé, comme SAGE, à la Direction générale et à l'administrateur.",
      permissionModules: [],
      departmentCodes: ["DG"],
      roleCodes: ["ADMIN_GENERAL", "DIR_GENERAL"],
    },
    {
      slug: "2026-10-sage-lecture-integrale-dialogue",
      version: "2026.10",
      title: "Nouveauté — SAGE lit désormais TOUT le manuscrit (et tout le rapport) en dialogue",
      body: "Correction importante : en dialogue, SAGE ne recevait qu'une poignée d'extraits (souvent les premières pages), ce qui l'amenait à dire qu'il n'avait pas lu l'ouvrage. Désormais, pour répondre à vos questions — comme pour l'analyse des conséquences d'une modification — SAGE s'appuie sur L'INTÉGRALITÉ du manuscrit déposé ET sur l'INTÉGRALITÉ du rapport d'évaluation, et non plus sur des extraits. (Pour un manuscrit exceptionnellement volumineux qui dépasse la capacité d'une seule lecture, il vous le signale et lit un ensemble représentatif ; sinon il lit tout.) Réservé à la Direction générale et à l'administrateur.",
      permissionModules: [],
      departmentCodes: ["DG"],
      roleCodes: ["ADMIN_GENERAL", "DIR_GENERAL"],
    },
    {
      slug: "2026-10-sage-conversations-menu-interne",
      version: "2026.10",
      title: "Nouveauté — SAGE : une conversation par ouvrage + menu interne",
      body: "SAGE fonctionne désormais comme une messagerie : UNE conversation par ouvrage (elles ne sont plus mélangées). À l'ouverture, un menu interne « Mes conversations » liste les ouvrages déjà suivis (cliquez pour reprendre là où vous en étiez). Pour en démarrer une nouvelle, tapez le titre ou la référence dans « Nouvelle conversation » et touchez l'ouvrage dans la liste — plus de menu déroulant qui ne réagissait pas. Une fois dans une conversation, « ← Mes conversations » vous ramène à la liste. Réservé à la Direction générale et à l'administrateur.",
      permissionModules: [],
      departmentCodes: ["DG"],
      roleCodes: ["ADMIN_GENERAL", "DIR_GENERAL"],
    },
    {
      slug: "2026-10-sage-documentaire-traduction-lot-e",
      version: "2026.10",
      title: "Nouveauté — SAGE : vérification documentaire & traduction (FR ↔ EN)",
      body: "Deux compétences de plus pour SAGE. (1) VÉRIFICATION DOCUMENTAIRE : un bouton « Vérification documentaire » et SAGE repère les affirmations à sourcer, distingue les faits, les opinions et les hypothèses, et signale les références incomplètes ou à vérifier — sans JAMAIS inventer de source (il n'a pas d'accès externe : il indique ce qui reste à vérifier). Pour un roman, il aide à équilibrer narration et documentation. (2) TRADUCTION : collez un passage, choisissez la langue cible (anglais ou français), et SAGE le traduit fidèlement en préservant le registre et la voix. Comme toujours, réservé à la Direction générale et à l'administrateur. Rappel : l'espace de dialogue (« Dialogue avec l'éditeur ») vous permet déjà de poser vos questions à SAGE et de garder l'historique.",
      permissionModules: [],
      departmentCodes: ["DG"],
      roleCodes: ["ADMIN_GENERAL", "DIR_GENERAL"],
    },
    {
      slug: "2026-10-sage-coherence-consequences-lot-d",
      version: "2026.10",
      title: "Nouveauté — SAGE : cohérence de l'œuvre & conséquences d'une modification",
      body: "SAGE veille maintenant à la cohérence. (1) ANALYSE DE COHÉRENCE : un bouton « Analyser la cohérence » et SAGE recherche dans tout l'ouvrage les contradictions (dates, âges, noms, lieux, faits, arguments), les répétitions inutiles et les ruptures de ton — en localisant chaque point (chapitre/extrait) et en distinguant une incohérence certaine d'une simple possibilité. (2) CONSÉQUENCES D'UNE MODIFICATION : décrivez un changement envisagé (ex. « Samir passe de 17 à 25 ans » ou « le dénouement devient… ») et SAGE repère les passages qui deviendraient incohérents — pas seulement le passage modifié — avec un ajustement proposé pour chacun. Comme toujours, il n'invente rien et signale ce qu'il n'a pas pu lire. Réservé à la Direction générale et à l'administrateur.",
      permissionModules: [],
      departmentCodes: ["DG"],
      roleCodes: ["ADMIN_GENERAL", "DIR_GENERAL"],
    },
    {
      slug: "2026-10-sage-atelier-reecriture-lot-c",
      version: "2026.10",
      title: "Nouveauté — SAGE : atelier de réécriture (Original / Proposé / Explication)",
      body: "SAGE peut désormais RÉÉCRIRE un passage. Dans « SAGE — Éditeur », collez le passage à retravailler et choisissez un mode : « Fidèle à l'auteur » (corrige et améliore sans toucher à la voix), « Littérairement renforcé » (travaille le rythme, les images, les dialogues en gardant la voix) ou « Proposition alternative » (une version plus audacieuse à explorer). SAGE renvoie le texte proposé À CÔTÉ de l'original, avec une explication des modifications. Vous décidez : Accepter ou Refuser. Important : l'original est toujours conservé et RIEN n'est appliqué au manuscrit tant que vous n'avez pas validé — chaque proposition et chaque décision sont tracées et horodatées. Réservé, comme SAGE, à la Direction générale et à l'administrateur.",
      permissionModules: [],
      departmentCodes: ["DG"],
      roleCodes: ["ADMIN_GENERAL", "DIR_GENERAL"],
    },
    {
      slug: "2026-10-sage-memoire-passages-lot-b",
      version: "2026.10",
      title: "Nouveauté — SAGE : mémoire du manuscrit et citation du passage exact",
      body: "SAGE gagne une mémoire. Au lancement du diagnostic, le manuscrit est découpé et indexé (vous voyez « Mémoire prête : N passages indexés » sur la fiche de l'ouvrage). Résultat : quand vous posez une question précise (ex. « Que se passe-t-il au moment où le personnage apprend la nouvelle ? »), SAGE retrouve le PASSAGE EXACT concerné et peut le citer par chapitre/extrait, au lieu de répondre de mémoire sur un simple résumé. Cela rend ses réponses plus fiables et permet de travailler sur de gros manuscrits sans tout relire à chaque fois. Réservé, comme SAGE, à la Direction générale et à l'administrateur.",
      permissionModules: [],
      departmentCodes: ["DG"],
      roleCodes: ["ADMIN_GENERAL", "DIR_GENERAL"],
    },
    {
      slug: "2026-10-sage-editeur-lot-a",
      version: "2026.10",
      title: "Nouveauté — SAGE, votre éditeur professionnel (1re étape)",
      body: "Première étape d'un vrai partenaire éditorial : SAGE. Dans Pilotage → « SAGE — Éditeur » (réservé pour l'instant à la Direction générale et à l'administrateur), choisissez un ouvrage DÉJÀ enregistré dans Eclospace : SAGE lit son manuscrit et son rapport d'évaluation déjà déposés, en établit un DIAGNOSTIC éditorial (points forts, faiblesses, structure, personnages/arguments, style, cohérence, décisions à prendre), puis vous pouvez DIALOGUER avec lui (ex. « Le dénouement est-il assez préparé ? »). SAGE est un éditeur professionnel bilingue français-anglais, rigoureux sur les normes éditoriales (bibliographie, typographie, structuration), pédagogue et exigeant. Ses réponses se fondent sur le texte réel ; il signale honnêtement ce qu'il ne peut pas lire et n'invente jamais de source. Chaque échange est conservé et horodaté, et chaque action est tracée au journal d'audit. Les étapes suivantes (mémoire chapitre par chapitre, atelier de réécriture, contrôle de cohérence, vérification documentaire, traduction, puis ouverture au directeur éditorial) viendront par lots.",
      permissionModules: [],
      departmentCodes: ["DG"],
      roleCodes: ["ADMIN_GENERAL", "DIR_GENERAL"],
    },
    {
      slug: "2026-10-relecture-ia-bouton-stopper-arrete-vraiment",
      version: "2026.10",
      title: "Nouveauté — Relecture IA : le bouton « Stopper » arrête vraiment l'analyse",
      body: "Vous nous avez signalé qu'un lancement de relecture restait parfois bloqué sur « Analyse en cours… » et que cliquer « Stopper » ne l'arrêtait pas. C'est corrigé : (1) « Stopper » interrompt désormais réellement le travail en arrière-plan — le relecteur s'arrête au point d'étape suivant et ne consomme plus de crédit ; (2) l'écran se met à jour tout de suite après « Stopper » (ou si l'analyse s'est déjà terminée entre-temps) : le bouton se débloque et vous pouvez relancer. Pour rappel, un lancement resté silencieux trop longtemps (après un redémarrage du serveur) est de toute façon marqué « interrompu » automatiquement à l'ouverture de l'historique.",
      permissionModules: ["manuscripts", "tasks"],
      departmentCodes: ["DIRED", "CORR", "INFOG", "SECR", "DG"],
    },
    {
      slug: "2026-10-contractualisation-chez-le-dg-delegation",
      version: "2026.10",
      title: "Nouveauté — Contractualisation : le dossier passe chez le DG, avec délégation possible",
      body: "Nouvelle étape clarifiée dans le circuit : après la contre-validation du BAT Final, l'ouvrage passe à la CONTRACTUALISATION avant l'impression. (1) ALERTE : la Direction générale est prévenue (« Dossier à contractualiser — … ») que le dossier est passé à son niveau — plus de message trompeur « pour autoriser l'impression ». (2) OÙ LE VOIR : les dossiers à contractualiser s'affichent dans « Contrats & droits d'auteur » (le panneau « Dossiers à contractualiser » en tête de l'écran) ET dans le pilotage (« Mes validations de production »). Pour chaque dossier : l'état du contrat, les droits d'auteur, et un bouton « Ouvrir la fiche » (rubrique Contrat : établir le contrat, l'imprimer, le faire signer, déposer le scan signé des deux parties) puis « Valider la contractualisation ». (3) GARDE-FOU : on ne peut valider (→ impression) que si le contrat signé des deux parties (scan) est déposé. (4) DÉLÉGATION : depuis le pilotage (« Mes validations de production »), le DG peut confier la PRÉPARATION d'un dossier à la Direction éditoriale, aux RH ou au DAF ; la personne désignée est notifiée et peut préparer le contrat de ce dossier précis, mais la validation finale reste au DG. Le bouton « Déléguer » n'apparaît que sur cette version réservée au DG, pas sur l'écran « Contrats & droits d'auteur » partagé avec les pôles éditorial et financier.",
      permissionModules: ["manuscripts", "contracts"],
      departmentCodes: ["DG", "DIRED", "JURID", "FIN", "RH"],
    },
    {
      slug: "2026-10-sage-editeur-piece-jointe-dialogue",
      version: "2026.10",
      title: "Nouveauté — SAGE, l'éditeur : joignez un document à la conversation",
      body: "Dans « SAGE — Éditeur », vous pouvez maintenant JOINDRE un document à votre message (bouton 📎 à côté de la zone de saisie) : un PDF, un fichier Word (.docx), un texte, ou une image (couverture, page scannée, tableau…). SAGE LIT le document avant de vous répondre. Exemples : collez le dénouement d'un chapitre en PDF et demandez « Est-ce assez préparé ? » ; joignez une note de l'auteur et demandez un avis ; envoyez une maquette de couverture pour qu'il la commente. Vous pouvez envoyer un document seul (sans question) ou avec une question : dans les deux cas, il s'appuie sur ce que vous avez joint EN PLUS du manuscrit et du rapport déjà au dossier. La pièce jointe reste rattachée à l'échange (son nom s'affiche avec un 📎), mais le texte extrait n'est jamais renvoyé au navigateur, et chaque envoi est tracé au journal. Réservé, comme SAGE, à la Direction générale et à l'administrateur.",
      permissionModules: [],
      departmentCodes: ["DG"],
      roleCodes: ["ADMIN_GENERAL", "DIR_GENERAL"],
    },
    {
      slug: "2026-10-relecture-ia-avancement-pourcentage",
      version: "2026.10",
      title: "Nouveauté — Relecture IA : l'avancement s'affiche en pourcentage",
      body: "Pendant une analyse IA (évaluation, BAT1, BAT2), l'écran montre désormais un POURCENTAGE d'avancement, pas seulement un chrono. Pour la lecture par segments (BAT1/BAT2), c'est le pourcentage RÉEL (ex. « 7/12 — 58 % »). Pour les phases non découpables (l'évaluation, ou la rédaction finale du rapport), qui se font en une seule passe, on affiche une ESTIMATION lissée notée « ~ » (ex. « ~72 % ») : elle avance régulièrement et reste sous 100 % tant que ce n'est pas terminé, pour vous donner une idée de l'évolution. Le bouton d'analyse et la ligne d'historique reprennent ce pourcentage.",
      permissionModules: ["manuscripts", "tasks"],
      departmentCodes: ["DIRED", "CORR", "INFOG", "SECR", "DG"],
    },
    {
      slug: "2026-10-sage-editeur-signature-service-uniquement",
      version: "2026.10",
      title: "Nouveauté — SAGE : les lettres sont signées du Service éditorial, pas de « SAGE »",
      body: "Petit ajustement sur les courriers rédigés par SAGE : désormais, une lettre ou un courrier qu'il rédige (lettre à l'auteur, etc.) se termine UNIQUEMENT par « Le Service éditorial — Éditions Éclosion ». SAGE n'ajoute plus son propre nom ni un nom de personne sous la signature. Les courriers paraissent donc bien au nom de la maison, comme il se doit.",
      permissionModules: [],
      departmentCodes: ["DG"],
      roleCodes: ["ADMIN_GENERAL", "DIR_GENERAL"],
    },
    {
      slug: "2026-10-rapport-docx-tableaux-pleine-page",
      version: "2026.10",
      title: "Nouveauté — Rapports .docx : les tableaux occupent de nouveau toute la largeur",
      body: "Vous nous avez signalé que, dans le rapport d'évaluation téléchargé (.docx), les tableaux (Élément / Statut / Observation, grilles de notation…) ne s'étalaient plus sur la page : ils se tassaient sur la gauche avec des cases rétrécies et beaucoup de vide à droite. C'est corrigé : ces tableaux reprennent TOUTE la largeur utile de la page, avec des colonnes proportionnées (les colonnes de texte « respirent », les mots ne sont pas coupés). Les grands tableaux d'annotations de correction (en paysage) gardent, eux, leur ajustement au contenu.",
      permissionModules: ["manuscripts", "tasks"],
      departmentCodes: ["DIRED", "CORR", "INFOG", "SECR", "DG"],
    },
    {
      slug: "2026-10-vc1-version-a-corriger-repli-dossier",
      version: "2026.10",
      title: "Nouveauté — « Version à corriger » : le bloc n'est plus vide à tort",
      body: "Dans l'étape Correction, le bloc « Version à corriger (VC1) » pouvait sembler VIDE alors que le livre était déjà corrigé — ce qui prêtait à confusion. Rappel : déposer un VC1 reste FACULTATIF (c'est le dossier de départ optionnel, déposé à la planification). Désormais, si aucun VC1 n'a été déposé, le bloc affiche automatiquement la matière DÉJÀ au dossier : le manuscrit déposé à la réception (et un fichier de couverture s'il existe), en lecture seule — exactement ce sur quoi la correction a travaillé. Mention « Du dossier » à l'appui. Vous pouvez toujours déposer un VC1 distinct pour le remplacer. Plus de bloc vide inexpliqué.",
      permissionModules: ["manuscripts", "tasks"],
      departmentCodes: ["DIRED", "CORR", "INFOG", "SECR", "DG"],
    },
    {
      slug: "2026-10-fiche-bandeau-doublon-titre",
      version: "2026.10",
      title: "Nouveauté — Doublon de titre signalé directement sur la fiche",
      body: "Quand un ouvrage porte le MÊME titre qu'un autre (accents, casse et ponctuation ignorés), sa fiche affiche désormais, tout en haut, un bandeau d'alerte « Doublon possible » qui liste la ou les fiches jumelles (numéro + étape) avec un bouton « Ouvrir » pour aller vérifier. C'est un simple signalement : rien n'est bloqué ni supprimé. Pour nettoyer, gardez la fiche porteuse (celle qui a la correction et les pièces) et retirez le doublon via Manuscrits → « Doublons potentiels ». Rappel : la création d'un NOUVEAU doublon reste, elle, bloquée d'office ; ce bandeau sert à repérer les doublons déjà présents (données anciennes).",
      permissionModules: ["manuscripts", "tasks"],
      departmentCodes: ["DIRED", "SECR", "DG"],
    },
    {
      slug: "2026-10-sage-expert-360-et-dictee-vocale",
      version: "2026.10",
      title: "Nouveauté — SAGE répond à tout, et vous pouvez lui parler",
      body: "Dans « Échanger avec SAGE » (espace du DG), SAGE devient un vrai éditeur-expert, pas seulement sur vos manuscrits : (1) IL CONNAÎT ECLOSPACE — posez-lui « c'est quoi ECLOSPACE / que fait-il » et il vous répond sur ses modules et ses atouts. (2) IL RÉPOND AUX QUESTIONS OUVERTES sur tout le monde du livre — édition numérique, livre audio, marché et tendances, droits, distribution, autoédition — en Afrique (Cameroun, CEMAC) comme à l'international, en expert qui tranche. Pour ce qui évolue, il ACTUALISE sa réponse par une recherche sur le web (sources crédibles, citées) sans jamais inventer de chiffre. (3) DICTÉE VOCALE : un bouton micro 🎤 à côté de 📎 — parlez au lieu de taper, votre message se transcrit en français dans la zone de saisie, vous relisez et vous envoyez. Réservé, comme SAGE, à la Direction générale et à l'administrateur.",
      permissionModules: [],
      departmentCodes: ["DG"],
      roleCodes: ["ADMIN_GENERAL", "DIR_GENERAL"],
    },
    {
      slug: "2026-10-sage-ton-editeur-citations-naturelles",
      version: "2026.10",
      title: "Nouveauté — SAGE parle comme un éditeur, plus comme un moteur",
      body: "Ajustement du ton de SAGE dans « Échanger avec SAGE » : il entre désormais DIRECTEMENT dans le sujet, sans annoncer ce qu'il va faire (fini les « Avant de rédiger… », « Je vais vérifier… », « Voici… ») et sans parler de ses outils ou de ses limites. Surtout, il CITE SES SOURCES NATURELLEMENT dans le fil de la phrase, à la manière d'un éditeur cultivé (« comme le relève Publishing Perspectives à l'automne 2026… »), avec la source et la date — fini la liste d'URLs « Sources consultées sur le Web » collée en bas de réponse. Réservé, comme SAGE, à la Direction générale et à l'administrateur.",
      permissionModules: [],
      departmentCodes: ["DG"],
      roleCodes: ["ADMIN_GENERAL", "DIR_GENERAL"],
    },
    {
      slug: "2026-10-sage-reponse-telechargeable-pdf",
      version: "2026.10",
      title: "Nouveauté — Télécharger une réponse de SAGE en PDF",
      body: "Sous chaque réponse de SAGE (« Échanger avec SAGE »), un nouveau bouton « ⬇️ Télécharger en PDF » produit un document propre à l'en-tête des Éditions Éclosion : logo, coordonnées, titre, date, mise en page soignée (titres, listes, paragraphes), et signature « Le Service éditorial — Éditions Éclosion ». Le document se lit comme un travail livré de main d'homme : aucune mention d'outil n'y figure. Pratique pour archiver, imprimer ou transmettre une note. SAGE est par ailleurs réglé pour dialoguer comme un éditeur humain, réel. Réservé, comme SAGE, à la Direction générale et à l'administrateur.",
      permissionModules: [],
      departmentCodes: ["DG"],
      roleCodes: ["ADMIN_GENERAL", "DIR_GENERAL"],
    },
    {
      slug: "2026-10-sage-editeur-meme-personne-pdf-soigne",
      version: "2026.10",
      title: "Nouveauté — SAGE Éditeur : même personne que dans l'espace DG, et PDF soigné",
      body: "Rappel utile : « SAGE — Éditeur » (le dialogue par ouvrage) et « Échanger avec SAGE » (l'espace du DG) sont UNE SEULE ET MÊME PERSONNE — même voix, même culture, même ton d'éditeur humain. Deux améliorations côté SAGE Éditeur : (1) il adopte le même ton naturel (il entre directement dans le sujet, ne parle pas de ses outils, cite ses sources dans le fil) ; (2) le bouton « Télécharger en PDF » de ses analyses produit désormais le MÊME document soigné que côté DG — en-tête Éclosion avec logo, mise en page (titres, listes), et signature « Le Service éditorial — Éditions Éclosion », sans aucune mention d'outil. Réservé à la Direction générale et à l'administrateur.",
      permissionModules: [],
      departmentCodes: ["DG"],
      roleCodes: ["ADMIN_GENERAL", "DIR_GENERAL"],
    },
    {
      slug: "2026-10-doublons-fusionner-fiches",
      version: "2026.10",
      title: "Nouveauté — Fusionner deux fiches d'un même ouvrage (sans perte)",
      body: "Dans Manuscrits → « Doublons potentiels », vous pouvez maintenant FUSIONNER les fiches d'un même ouvrage, au lieu d'en retirer une (ce qui risquait de perdre des informations). Choisissez la fiche PRINCIPALE (à conserver), puis « 🔗 Fusionner dans la principale » : tout est déplacé vers elle sans perte — étapes et historique, ISBN, contrats, pièces jointes, stock (via l'ISBN), finances, droits. La fiche secondaire part en corbeille avec un renvoi (alias) vers la principale ; une recherche par son ancien numéro ramènera désormais à la bonne fiche. Les éléments en conflit (ex. deux métadonnées) ne sont jamais écrasés : ils sont signalés. L'opération est tracée et RÉVERSIBLE (« ↩︎ Annuler la fusion »). Important : vérifiez d'abord qu'il s'agit bien du même ouvrage (auteurs, ISBN) — rien n'est fusionné automatiquement. Réservé à l'administration.",
      permissionModules: ["manuscripts"],
      departmentCodes: ["DG", "DIRED"],
    },
    {
      slug: "2026-10-veille-abonnements-numeriques",
      version: "2026.10",
      title: "Nouveauté — Veille des abonnements et paiements numériques",
      body: "Un nouvel écran « Veille des abonnements » (Administration) surveille les services numériques qui font tourner la maison (API d'intelligence éditoriale, Claude Code, hébergement Scalingo…), pour qu'aucun ne s'interrompe faute de paiement. Pour chaque service : son STATUT (À jour / À surveiller / En retard), sa prochaine échéance, et pour les forfaits à l'usage la consommation du mois. Un bouton « Accéder au paiement » ouvre directement la plateforme concernée. Vous enregistrez les paiements à la main (montant, date, référence) et consultez l'historique ; attention, un paiement n'avance l'échéance QUE s'il est marqué « confirmé » — cliquer sur le lien externe ne suffit pas. La surveillance tourne en arrière-plan, indépendamment de toute connexion : l'administrateur est alerté AVANT l'échéance (J-15, J-7, J-3, J-1, puis « dépassé ») et quand la consommation atteint 70 %, 85 % puis 95 % du budget. Aucun numéro de carte, CVV ou identifiant secret n'est demandé ni stocké. Réservé à l'administration.",
      permissionModules: ["abonnements"],
      departmentCodes: ["DG"],
      roleCodes: ["ADMIN_GENERAL", "DIR_GENERAL"],
    },
    {
      slug: "2026-11-bon-commande-etabli-par-trois-fonctions",
      version: "2026.11",
      title: "Nouveauté — Bon de commande : établi par l'Impression, le Stock ou le DAF",
      body: "L'établissement du BON DE COMMANDE n'est plus réservé au seul responsable Impression : le responsable Stock & magasin et le DAF peuvent eux aussi l'établir, le modifier (consignes), le télécharger, le prévisualiser et le transférer. Ils travaillent sur le MÊME écran et le MÊME bon de commande de l'ouvrage en cours (même donnée partagée) : le responsable Impression peut donc « passer la main » au Stock ou au DAF, qui reprennent exactement là où on en est. Les devis et les imprimeurs restent pilotés par le responsable Impression. Pour la traçabilité, au moment de générer le bon, on choisit à quel titre on l'établit (Impression / Stock / DAF), et le bon affiche « Établi par [nom] (fonction) » — à l'écran comme sur le document imprimé/transféré. Réservé à ces trois fonctions.",
      permissionModules: ["printing"],
      departmentCodes: ["DG"],
    },
    {
      slug: "2026-11-impression-rubrique-remontee-references-transfert-bon",
      version: "2026.11",
      title: "Nouveauté — Impression : rubrique remontée + bon de commande enrichi et transférable",
      body: "Trois améliorations à l'étape Impression. (1) La rubrique « Impression et fabrication » (devis, bon de commande, réception) s'affiche désormais JUSTE AU-DESSUS du bouton « Valider l'impression » quand on ouvre la fiche à cette étape — plus besoin de la chercher plus bas. (2) Le bon de commande identifie complètement l'ouvrage : en plus du titre et du numéro, il porte l'AUTEUR et l'ISBN, récupérés automatiquement. (3) Le bon de commande est partageable : en plus de l'aperçu et du téléchargement PDF, un bouton « ↗ Transférer » l'envoie dans la messagerie interne ou par WhatsApp, comme les contrats. L'aperçu, le PDF téléchargé et la version transférée sont identiques (fiche technique + consignes comprises).",
      permissionModules: ["printing"],
      departmentCodes: ["DG"],
    },
    {
      slug: "2026-11-impression-repere-vers-rubrique-fabrication",
      version: "2026.11",
      title: "Nouveauté — Impression : un repère vers le devis et le bon de commande",
      body: "Petite aide à l'écran : à l'étape Impression, l'encadré « Lancement de l'impression — double validation » rappelle désormais où se prépare le travail concret. Un repère « 💡 Avant de valider : préparez le devis et le bon de commande dans la rubrique “Impression et fabrication” (plus bas sur cette fiche) » évite de confondre le feu vert (la double signature qui autorise l'impression) avec la préparation du devis, du bon de commande et de la réception des exemplaires, qui se font dans la rubrique dédiée.",
      permissionModules: ["printing"],
      departmentCodes: ["DG"],
    },
    {
      slug: "2026-11-impression-bon-commande-fiche-technique-consignes",
      version: "2026.11",
      title: "Nouveauté — Bon de commande imprimeur : fiche technique automatique + consignes",
      body: "Le bon de commande envoyé à l'imprimeur est maintenant complet. (1) La FICHE TECHNIQUE de l'ouvrage — format, nombre de pages, papier intérieur + grammage, papier de couverture, reliure, finition/pelliculage, largeur du dos — s'affiche automatiquement dans la rubrique « Impression et fabrication » et se reporte sur le bon de commande imprimé. Elle est RÉCUPÉRÉE de ce qui a déjà été saisi à l'étape Maquette : aucune double saisie (si elle est vide, l'écran invite à la compléter à la Maquette). (2) Un champ « Consignes à l'imprimeur » (texte libre) permet d'ajouter des précisions (couleurs Pantone, papier recyclé, pré-presse, conditionnement de livraison…) ; elles figurent aussi sur le bon de commande. Ainsi l'imprimeur reçoit toutes les spécifications à respecter, dans un seul document.",
      permissionModules: ["printing"],
      departmentCodes: ["DG"],
    },
    {
      slug: "2026-11-impression-carnet-imprimeurs-devis",
      version: "2026.11",
      title: "Nouveauté — Étape Impression : ajouter un imprimeur et lancer un devis",
      body: "L'étape « Impression » est maintenant utilisable de bout en bout. Jusqu'ici elle « ne renvoyait à rien » car toute la chaîne commence par choisir un IMPRIMEUR, mais aucun n'était enregistré et il n'y avait pas d'écran pour en ajouter. C'est corrigé : dans la fiche de l'ouvrage, rubrique « Impression et fabrication », vous avez désormais un petit CARNET D'IMPRIMEURS — bouton « + Ajouter un imprimeur » (nom, ville, téléphone, email, spécialités, conditions de paiement) — puis vous CHOISISSEZ l'imprimeur et les hypothèses de tirage (ex. 500, 1000) pour « Demander un devis ». La suite s'enchaîne : saisie des montants reçus, comparaison, sélection, génération du bon de commande, suivi de fabrication et réception des exemplaires avec contrôle qualité avant l'entrée en stock. Réservé aux profils Production/Impression (et à l'administration).",
      permissionModules: ["printing"],
      departmentCodes: ["DG"],
    },
    {
      slug: "2026-11-contrat-pdf-transfert-propre-et-journal-accordeon",
      version: "2026.11",
      title: "Nouveauté — Contrats : le PDF transféré est enfin identique à l'aperçu",
      body: "Correction d'un défaut d'affichage sur le contrat envoyé en PDF (messagerie / WhatsApp) : un paragraphe — celui des frais éditoriaux — s'affichait cassé, lettre par lettre, et « 100 000 » devenait « 100/000 ». En cause : un caractère d'espacement spécial que le format PDF ne savait pas lire. C'est corrigé : le texte est propre et JUSTIFIÉ comme à l'écran, donc le document transféré correspond à l'aperçu. Par ailleurs, le « Journal d'envoi » (l'historique des transmissions du contrat) se replie désormais en accordéon pour alléger la fiche ; cliquez dessus pour le dérouler.",
      permissionModules: ["contracts"],
      departmentCodes: ["DG", "DIRED"],
    },
    {
      slug: "2026-11-abonnements-lecture-auto-consommation-api",
      version: "2026.11",
      title: "Nouveauté — Veille des abonnements : la consommation de l'API se lit toute seule",
      body: "Sur l'écran « Veille des abonnements », le service « API — Corrections éditoriales IA » affiche désormais sa consommation du mois (le coût) LUE AUTOMATIQUEMENT depuis Anthropic, avec la date de dernière mise à jour et un bouton « Rafraîchir maintenant ». La lecture se fait aussi toute seule en arrière-plan (toutes les 12 h), ce qui alimente les alertes de budget (70/85/95 %). Important : Éclospace ne fait que LIRE le montant — il ne paie jamais et ne stocke aucune donnée bancaire. La lecture nécessite une clé d'administration Anthropic (lecture seule), rangée dans le coffre à secrets de l'hébergeur (jamais dans l'application) ; tant qu'elle n'est pas configurée, l'écran l'indique et la consommation reste saisissable à la main. Les autres services (Claude Code, Scalingo) restent en saisie manuelle. Réservé à l'administration.",
      permissionModules: ["abonnements"],
      departmentCodes: ["DG"],
      roleCodes: ["ADMIN_GENERAL", "DIR_GENERAL"],
    },
    {
      slug: "2026-11-contrat-date-publication-et-fidelite-transfert",
      version: "2026.11",
      title: "Nouveauté — Contrats : date limite de publication (article 3) + fidélité parfaite au transfert",
      body: "Deux améliorations sur les contrats. (1) Un champ « Date limite de publication (article 3) » a été ajouté dans la fiche de modification (et de création) des contrats à compte d'auteur et à compte à demi : la date que vous saisissez s'écrit automatiquement dans l'article 3 du contrat, dans l'aperçu ET dans le document généré — plus besoin de retoucher le texte à la main. (2) Le document TRANSFÉRÉ à un collègue (messagerie / WhatsApp) et le PDF téléchargé sont désormais produits à partir de la MÊME source que l'aperçu : la fiche, l'aperçu, le document et la version transférée sont identiques à 100 %. Fini les informations qui disparaissaient selon le bouton utilisé (frais éditoriaux, prix de vente…). Le bouton « Télécharger le PDF (net) » est maintenant disponible pour tous les types de contrats.",
      permissionModules: ["contracts"],
      departmentCodes: ["DG", "DIRED"],
    },
    {
      slug: "2026-10-veille-abonnements-liens-paiement",
      version: "2026.10",
      title: "Nouveauté — Veille des abonnements : le bouton « Accéder au paiement » mène à la bonne page",
      body: "Sur l'écran « Veille des abonnements », le bouton « Accéder au paiement » de chaque service ouvre désormais directement la page officielle où vous réglez : l'API de corrections éditoriales → la console de facturation Anthropic ; Claude Code (développement) → votre compte Claude (claude.ai), là où le paiement passe sur votre carte ; Scalingo → votre tableau de bord Scalingo. Rappel : Éclospace ne paie jamais à votre place et n'enregistre aucune donnée bancaire — il vous emmène simplement sur le site du fournisseur, où vous payez comme d'habitude, puis vous notez le paiement pour l'historique. Vous pouvez à tout moment changer l'adresse d'un service dans « Gérer → Réglages → URL de facturation ».",
      permissionModules: ["abonnements"],
      departmentCodes: ["DG"],
      roleCodes: ["ADMIN_GENERAL", "DIR_GENERAL"],
    },
  ];
  for (const n of releaseNotes) {
    await prisma.releaseNote.upsert({
      where: { slug: n.slug },
      update: { version: n.version, title: n.title, body: n.body, audienceAll: n.audienceAll ?? false, permissionModules: n.permissionModules ?? [], departmentCodes: n.departmentCodes ?? [], roleCodes: n.roleCodes ?? [] },
      create: { slug: n.slug, version: n.version, title: n.title, body: n.body, audienceAll: n.audienceAll ?? false, permissionModules: n.permissionModules ?? [], departmentCodes: n.departmentCodes ?? [], roleCodes: n.roleCodes ?? [] },
    });
  }

  // Catalogue des motifs d'absence (droit du travail — intégration 20/08/2026).
  // Idempotent (upsert par code). On ne remet à jour QUE le libellé, la catégorie
  // et l'ordre : les RÈGLES (payé, justificatif, retenue…) ne sont pas réécrites
  // au redéploiement pour préserver les réglages faits par la RH depuis l'écran.
  for (const r of DEFAULT_ABSENCE_REASONS) {
    await prisma.absenceReason.upsert({
      where: { code: r.code },
      update: { label: r.label, category: r.category, sortOrder: r.sortOrder },
      create: {
        code: r.code,
        label: r.label,
        category: r.category,
        paid: r.paid,
        requiresJustification: r.requiresJustification,
        justificationDeadlineDays: r.justificationDeadlineDays ?? null,
        indicativeDaysMin: r.indicativeDaysMin ?? null,
        indicativeDaysMax: r.indicativeDaysMax ?? null,
        decrementsLeave: r.decrementsLeave,
        payrollDeductible: r.payrollDeductible,
        isFault: r.isFault,
        sortOrder: r.sortOrder,
      },
    });
  }
  console.log(`Motifs d'absence : ${DEFAULT_ABSENCE_REASONS.length} référencés.`);

  // Catalogue des éléments de salaire (traitement fiscal/CNPS — doc 21/08/2026).
  // Idempotent (upsert par code). On ne réécrit QUE le libellé, la catégorie,
  // la référence juridique et l'ordre : les STATUTS fiscal/CNPS ne sont pas
  // réécrits au redéploiement pour préserver les ajustements faits par la RH.
  for (const e of DEFAULT_SALARY_ELEMENTS) {
    await prisma.salaryElement.upsert({
      where: { code: e.code },
      update: { label: e.label, category: e.category, legalRef: e.legalRef, sortOrder: e.sortOrder },
      create: {
        code: e.code,
        label: e.label,
        category: e.category,
        fiscalStatus: e.fiscalStatus,
        cnpsStatus: e.cnpsStatus,
        legalRef: e.legalRef,
        sortOrder: e.sortOrder,
      },
    });
  }
  console.log(`Éléments de salaire : ${DEFAULT_SALARY_ELEMENTS.length} référencés (fiscal + CNPS).`);

  // Réparation des identifiants/e-mails « pollués » par un espace parasite
  // (clavier mobile) : un espace de début/fin empêchait la connexion (comparaison
  // exacte). On rogne les valeurs déjà en base, uniquement si la valeur nettoyée
  // reste unique (sinon on laisse tel quel pour ne pas heurter la contrainte).
  const usersToTrim = await prisma.user.findMany({ where: { deletedAt: null }, select: { id: true, username: true, email: true } });
  for (const u of usersToTrim) {
    const cleanUsername = u.username.trim();
    const cleanEmail = u.email.trim();
    const data: { username?: string; email?: string } = {};
    if (cleanUsername !== u.username && !(await prisma.user.findFirst({ where: { username: cleanUsername, id: { not: u.id } } }))) {
      data.username = cleanUsername;
    }
    if (cleanEmail !== u.email && !(await prisma.user.findFirst({ where: { email: cleanEmail, id: { not: u.id } } }))) {
      data.email = cleanEmail;
    }
    if (Object.keys(data).length > 0) {
      await prisma.user.update({ where: { id: u.id }, data });
      console.log(`Identifiant réparé (espace retiré) : ${u.username.trim()}`);
    }
  }

  // Planning annuel des événements 2026 (fourni par la maison). Chargé une seule
  // fois (si aucun événement n'existe) ; ensuite tout est modifiable dans l'ERP
  // par le RH et la Direction. Les statuts/dates/lieux restent modulables.
  if ((await prisma.annualEvent.count()) === 0) {
    const D = (s: string) => new Date(`${s}T00:00:00.000Z`);
    const events: { title: string; description?: string; start: string; end?: string; location?: string; dg?: boolean; status?: "a_venir" | "a_confirmer" }[] = [
      { title: "Réunion de lancement", start: "2026-01-09", location: "Siège d'Éclosion (Yaoundé)", dg: true },
      { title: "Encre de jeune", start: "2026-02-10", location: "Yaoundé", dg: true },
      { title: "Dame de lettre", start: "2026-03-06", location: "Yaoundé", dg: true },
      { title: "Salon de Paris", start: "2026-04-19", end: "2026-04-23", location: "Paris", dg: true },
      { title: "Remise du prix littéraire OSU", start: "2026-04-21", end: "2026-04-23", location: "Yaoundé", dg: true },
      { title: "Salon de l'industrie culturelle", description: "avec l'intervention de la DG", start: "2026-05-24", end: "2026-05-28", location: "Douala", dg: true },
      { title: "Salon du livre Éclosion", start: "2026-05-29", end: "2026-05-30", location: "Douala", dg: true },
      { title: "Festival BINGUEL", description: "atelier de lecture pour enfants", start: "2026-08-12", end: "2026-08-15", location: "à préciser" },
      { title: "Éclos Académie — Masterclass", description: "événement prévisionnel", start: "2026-10-17", location: "à préciser", status: "a_confirmer" },
      { title: "Salon africain du livre féminin", start: "2026-12-12", end: "2026-12-13", location: "Yaoundé", dg: true },
      { title: "Noël à Éclosion", start: "2026-12-22", end: "2026-12-23", location: "Yaoundé", dg: true },
    ];
    for (const e of events) {
      await prisma.annualEvent.create({
        data: {
          title: e.title,
          description: e.description ?? null,
          startDate: D(e.start),
          endDate: e.end ? D(e.end) : null,
          location: e.location ?? null,
          dgPresent: e.dg ?? false,
          status: e.status ?? "a_venir",
        },
      });
    }
    console.log(`Planning annuel : ${events.length} événements 2026 chargés.`);
  }

  // Réparation ciblée d'une base déjà chargée : le « Salon de Paris » avait été
  // enregistré avec une plage trop large (19 mars → 30 avril), qui colorait tout
  // le mois sur le calendrier. Dates confirmées par l'opérateur : 19 → 23 avril
  // 2026. On ne touche qu'à l'événement encore aux anciennes dates (idempotent,
  // et sans écraser une éventuelle modification manuelle).
  const salonRepair = await prisma.annualEvent.updateMany({
    where: { title: "Salon de Paris", startDate: new Date("2026-03-19T00:00:00.000Z"), deletedAt: null },
    data: { startDate: new Date("2026-04-19T00:00:00.000Z"), endDate: new Date("2026-04-23T00:00:00.000Z") },
  });
  if (salonRepair.count > 0) console.log(`Dates du « Salon de Paris » corrigées : 19 → 23 avril 2026.`);

  // ── Catalogue des manuels scolaires d'Éclosion (fourni par la maison) ───────
  // Charge les ouvrages du catalogue pour qu'ils soient SÉLECTIONNABLES dans le
  // formulaire de commande à facturer (plus besoin de les ressaisir : on choisit
  // l'ouvrage, on attribue quantité/prix). Idempotent : manuscrit repéré par son
  // numéro, ISBN par (manuscrit, format), prix créé s'il manque. Les ISBN sont
  // provisoires (préfixe interne) tant que les ISBN officiels ne sont pas fournis.
  // Ouvrages déjà parus importés au catalogue : positionnés en SUIVI POST-PUBLICATION
  // (vie commerciale active, au catalogue) — PAS à l'état terminal « Dossier clôturé »
  // (D-078), cohérent avec la route d'import (manuscripts.ts).
  const catStatus =
    (await prisma.workflowStatus.findUnique({ where: { code: "SUIVI_POST_PUBLICATION" } })) ??
    (await prisma.workflowStatus.findFirst({ orderBy: { stepOrder: "desc" } })) ??
    (await prisma.workflowStatus.findFirst());
  if (catStatus) {
    const ean13 = (base12: string): string => {
      let sum = 0;
      for (let k = 0; k < 12; k++) sum += Number(base12[k]) * (k % 2 === 0 ? 1 : 3);
      return base12 + String((10 - (sum % 10)) % 10);
    };
    const ensureAuthor = async (name: string) => {
      const found = await prisma.partner.findFirst({ where: { category: "auteur", penName: name } });
      if (found) return found;
      const parts = name.trim().split(/\s+/);
      const lastName = parts.length > 1 ? parts[parts.length - 1] : parts[0];
      const firstName = parts.length > 1 ? parts.slice(0, -1).join(" ") : "";
      return prisma.partner.create({ data: { category: "auteur", firstName, lastName, penName: name } });
    };
    // Catalogue des manuels. `isbn` = ISBN OFFICIEL de la maison (fourni). Les
    // ouvrages sans ISBN officiel connu gardent un ISBN provisoire (préfixe
    // interne) calculé depuis leur rang. matiere/classe sont portés par le
    // sous-titre, affiché à côté du titre.
    const catalogue: { num: string; title: string; matiere: string; classe: string; authors: string[]; coAuthors: string[]; price: number; isbn?: string }[] = [
      { num: "MS-CAT-0001", title: "LATINISTAS 6ème-5ème", matiere: "Latin", classe: "6ᵉ-5ᵉ", authors: ["Ottou Fouda"], coAuthors: ["Sabikanda"], price: 5000, isbn: "9789956362769" },
      { num: "MS-CAT-0002", title: "LATINISTAS 4ème-3ème", matiere: "Latin", classe: "4ᵉ-3ᵉ", authors: ["Ottou Fouda"], coAuthors: ["Sabikanda"], price: 5000, isbn: "9789956362752" },
      { num: "MS-CAT-0003", title: "Je découvre la langue grecque 4ème-3ème", matiere: "Grec", classe: "4ᵉ-3ᵉ", authors: ["Ottou Fouda"], coAuthors: ["Sabikanda"], price: 5000, isbn: "9789956362776" },
      { num: "MS-CAT-0004", title: "Informatique 6ème", matiere: "Informatique", classe: "6ᵉ", authors: ["Jean Paul Paul"], coAuthors: ["Wida Orpa"], price: 3500, isbn: "9789956362653" },
      { num: "MS-CAT-0005", title: "Informatique 4ème", matiere: "Informatique", classe: "4ᵉ", authors: ["Jean Paul Paul"], coAuthors: ["Wida Orpa"], price: 4000, isbn: "9789956362646" },
      { num: "MS-CAT-0006", title: "Informatique 3ème", matiere: "Informatique", classe: "3ᵉ", authors: ["Jean Paul Paul"], coAuthors: ["Wida Orpa"], price: 4000, isbn: "9789956362691" },
      { num: "MS-CAT-0009", title: "LATINISTAS 2nde-1ère-Tle", matiere: "Latin", classe: "2nde-1ère-Tle", authors: ["Ottou Fouda"], coAuthors: ["Sabikanda"], price: 5000, isbn: "9789956362745" },
      { num: "MS-CAT-0007", title: "Au cœur des ténèbres", matiere: "Littérature", classe: "1ᵉʳᵉˢ", authors: ["Joseph Conrad"], coAuthors: [], price: 1900 },
      { num: "MS-CAT-0008", title: "Stances et Poèmes, suivi de Les Épreuves", matiere: "Littérature", classe: "Terminales", authors: ["Sully Prudhomme"], coAuthors: [], price: 1900 },
      // Littérature CM1 / CM2 (fiches éditoriales de la maison). ISBN officiels
      // désormais dissociés : le 978-9956-0776-1-8 appartient au CM2 (« Une nation
      // bénie »), le CM1 (« La naissance d'une grande nation ») porte le
      // 978-9956-0776-2-5. Auteurs (texte) + illustrateurs (co-auteurs).
      { num: "MS-CAT-0010", title: "La naissance d'une grande nation", matiere: "Littérature", classe: "CM1", authors: ["Endele Damaris", "Obela Fréderic Russel"], coAuthors: ["Yaneinstein", "Foch"], price: 1000, isbn: "9789956077625" },
      { num: "MS-CAT-0011", title: "Une nation bénie", matiere: "Littérature", classe: "CM2", authors: ["Endele Damaris", "Obela Fréderic Russel"], coAuthors: ["Yaneinstein", "Foch"], price: 1000, isbn: "9789956077618" },
    ];
    for (const b of catalogue) {
      const subtitle = `${b.matiere} · ${b.classe}`;
      const ms = await prisma.manuscript.upsert({
        where: { manuscriptNumber: b.num },
        update: { title: b.title, subtitle, editorialSegment: "scolaire", isBackCatalogue: true, keywords: [b.matiere, b.classe] },
        create: {
          manuscriptNumber: b.num,
          title: b.title,
          subtitle,
          keywords: [b.matiere, b.classe],
          language: "fr",
          statusId: catStatus.id,
          ownerId: adminUser.id,
          receivedAt: new Date("2026-01-01"),
          publicationDate: new Date("2025-09-01"),
          isBackCatalogue: true,
          editorialSegment: "scolaire",
        },
      });
      let order = 0;
      for (const name of b.authors) {
        const p = await ensureAuthor(name);
        await prisma.workContributor.upsert({
          where: { manuscriptId_partnerId_role: { manuscriptId: ms.id, partnerId: p.id, role: "author" } },
          update: {},
          create: { manuscriptId: ms.id, partnerId: p.id, role: "author", displayOrder: order++ },
        });
      }
      for (const name of b.coAuthors) {
        const p = await ensureAuthor(name);
        await prisma.workContributor.upsert({
          where: { manuscriptId_partnerId_role: { manuscriptId: ms.id, partnerId: p.id, role: "co_author" } },
          update: {},
          create: { manuscriptId: ms.id, partnerId: p.id, role: "co_author", displayOrder: order++ },
        });
      }
      // ISBN officiel s'il est fourni, sinon provisoire (préfixe interne) dérivé
      // du NUMÉRO DE MANUSCRIT (stable, insensible à l'ordre du tableau).
      const seq = Number(b.num.replace("MS-CAT-", ""));
      const targetIsbn = b.isbn ?? ean13("97820010000" + seq);
      let isbn = await prisma.isbn.findFirst({ where: { manuscriptId: ms.id, format: "print" } });
      if (!isbn) {
        isbn = await prisma.isbn.create({
          data: { isbn13: targetIsbn, format: "print", manuscriptId: ms.id, status: "published", assignedAt: new Date() },
        });
      } else if (isbn.isbn13 !== targetIsbn) {
        // Remplace l'ISBN provisoire par l'ISBN officiel (l'identifiant interne de
        // la ligne ne change pas : les références existantes restent valides).
        isbn = await prisma.isbn.update({ where: { id: isbn.id }, data: { isbn13: targetIsbn } });
      }
      const hasPrice = await prisma.priceList.findFirst({ where: { isbnId: isbn.id } });
      if (!hasPrice) {
        await prisma.priceList.create({ data: { isbnId: isbn.id, country: "CM", currency: "XAF", price: b.price, effectiveFrom: new Date("2026-01-01") } });
      }
    }
    console.log(`Catalogue scolaire : ${catalogue.length} ouvrages disponibles à la commande.`);

    // ── Catalogue des livres GÉNÉRAUX / simples d'Éclosion (par collection) ────
    // Même mécanisme que le scolaire : les ouvrages sont SÉLECTIONNABLES dans le
    // formulaire de commande à facturer (catégorie « Livre général / simple »),
    // groupés par collection. Collections Source et Canari & les Héritiers.
    // Les ISBN sont les ISBN OFFICIELS de la maison quand ils sont valides et
    // uniques ; quand la source les donne malformés, dupliqués ou absents, un
    // ISBN PROVISOIRE (préfixe interne 978-2-00190-…) est attribué en attendant
    // le bon ISBN (cf. rapport `docs/RAPPORT_ISBN_LIVRES_GENERAUX.md`), pour
    // respecter la contrainte « ISBN jamais réutilisé ». Pas de prix catalogue :
    // il est saisi à la commande.
    const generalCatalogue: { num: string; title: string; collection: string; authors: string[]; isbn: string; year: number; provisional?: boolean; genre?: string }[] = [
      { num: "LG-CAT-0001", title: "06 Étapes à suivre pour trouver le travail", collection: "Collection Source", authors: ["Olive Ndjabi"], isbn: "9789956996179", year: 2022 },
      { num: "LG-CAT-0002", title: "Institutions de Bretton Woods et changement des paradigmes du discours sur l'économie", collection: "Collection Source", authors: ["Alphonse Joseph Tonye"], isbn: "9789956996278", year: 2021 },
      { num: "LG-CAT-0003", title: "Cas Pratique de Gestion", collection: "Collection Source", authors: ["Philippe Mouangue Mbale"], isbn: "9782001900015", year: 2021, provisional: true },
      { num: "LG-CAT-0004", title: "Commentaires", collection: "Collection Source", authors: ["Georges Alain Boyomo"], isbn: "9789956362592", year: 2023 },
      { num: "LG-CAT-0005", title: "Comprendre le Règlement N° 02/18/CEMAC/UMAC/CM du 21 décembre portant réglementation des changes de la CEMAC", collection: "Collection Source", authors: ["Batuo John Ndah"], isbn: "9789956996391", year: 2022 },
      { num: "LG-CAT-0006", title: "Voici pourquoi la Chine dominera le Monde", collection: "Collection Source", authors: ["Pierre Chemete"], isbn: "9789956363025", year: 2025 },
      { num: "LG-CAT-0007", title: "Coup d'État manqué du 06 avril 1984 au Cameroun", collection: "Collection Source", authors: ["Jean Pascal Mendam Nsa"], isbn: "9789956362813", year: 2024 },
      { num: "LG-CAT-0008", title: "Politiques publiques, action publique internationale et les grands évènements sportifs internationaux", collection: "Collection Source", authors: ["Armand Elono Essono"], isbn: "9789956996162", year: 2022 },
      { num: "LG-CAT-0009", title: "Quand journalisme et communication des organisations", collection: "Collection Source", authors: ["Dominique Pekassa Ngou"], isbn: "9789956078424", year: 2025 },
      { num: "LG-CAT-0010", title: "Management financier — Structures, valeur et méthodes", collection: "Collection Source", authors: ["Yves Alain Secke"], isbn: "9782001900022", year: 2022, provisional: true },
      { num: "LG-CAT-0011", title: "25 Questions-réponses sur la présidentielle 2025", collection: "Collection Source", authors: ["Georges Alain Boyomo"], isbn: "9782001900039", year: 2025, provisional: true },
      { num: "LG-CAT-0012", title: "25 Questions and answers on the 2025 presidentials", collection: "Collection Source", authors: ["Georges Alain Boyomo"], isbn: "9782001900046", year: 2025, provisional: true },
      { num: "LG-CAT-0013", title: "In the public Service Arena — Shady slopes and glimmers of hope", collection: "Collection Source", authors: ["Philip Ngwese Ngole"], isbn: "9789956077908", year: 2022 },
      { num: "LG-CAT-0014", title: "Dans l'arène de la fonction publique — Cônes d'ombres et lueurs d'espoir", collection: "Collection Source", authors: ["Philip Ngwese Ngole"], isbn: "9782001900053", year: 2022, provisional: true },
      { num: "LG-CAT-0015", title: "Disruption monétaire et financière en Afrique centrale", collection: "Collection Source", authors: ["Jean René Fils Ndouma"], isbn: "9789956362608", year: 2022 },
      { num: "LG-CAT-0016", title: "Énigme de prévention et de résolution des conflits en Afrique", collection: "Collection Source", authors: ["David Gadji"], isbn: "9789956078202", year: 2025 },
      { num: "LG-CAT-0017", title: "Mpod bo kl mbon", collection: "Collection Source", authors: ["Yamb Timba"], isbn: "9789956077762", year: 2022 },
      { num: "LG-CAT-0018", title: "Guerre de Bakassi", collection: "Collection Source", authors: ["Vincent Ntuda Ebode"], isbn: "9789956078493", year: 2025 },
      { num: "LG-CAT-0019", title: "Marketing Territorial", collection: "Collection Source", authors: ["Lionel Nga"], isbn: "9789956996353", year: 2021 },
      { num: "LG-CAT-0020", title: "Le Miracle Camerounais", collection: "Collection Source", authors: ["Pr Olivier Bile"], isbn: "9782001900060", year: 2025, provisional: true },
      { num: "LG-CAT-0021", title: "Itinéraire d'une débrouillarde devenue milliardaire", collection: "Collection Source", authors: ["Françoise Puene"], isbn: "9789956077939", year: 2022 },
      { num: "LG-CAT-0022", title: "Zéro", collection: "Collection Source", authors: ["Simon Mougnol"], isbn: "9789956996322", year: 2022 },
      { num: "LG-CAT-0023", title: "Industrialisez-vous et taisez-vous !", collection: "Collection Source", authors: ["Martial Bissog"], isbn: "9789956078097", year: 2022 },
      { num: "LG-CAT-0024", title: "Spatial chez l'Ewondo", collection: "Collection Source", authors: ["Francis Pascal Obono Esthos"], isbn: "9782001900077", year: 2022, provisional: true },
      { num: "LG-CAT-0025", title: "Sortir de la Prostitution", collection: "Collection Source", authors: ["Christian Mouandjo Ebongue"], isbn: "9789956078370", year: 2025 },
      { num: "LG-CAT-0026", title: "Éloges Funèbres", collection: "Collection Source", authors: ["Fridolin Nke"], isbn: "9789956362967", year: 2024 },
      { num: "LG-CAT-0027", title: "Pratique des fondamentaux du développement optimal par l'Afrique", collection: "Collection Source", authors: ["Erik Essousse"], isbn: "9789956077595", year: 2023 },
      { num: "LG-CAT-0028", title: "Et Dieu de plus en plus haut", collection: "Collection Source", authors: ["Dr Bingono Bingono"], isbn: "9789956077946", year: 2023 },
      { num: "LG-CAT-0029", title: "Fossi Jacob, le Gamin et son héros", collection: "Collection Source", authors: ["Pr Tetanye Ekoe"], isbn: "9789956362820", year: 2024 },
      { num: "LG-CAT-0030", title: "La bonne préparation au mariage favorise l'exaucement", collection: "Collection Source", authors: ["Jovic Beleck"], isbn: "9789956362622", year: 2022 },
      { num: "LG-CAT-0031", title: "La Commune de Yokadouma : L'Éléphant devait tomber", collection: "Collection Source", authors: ["Jean-Dunon Kemche"], isbn: "9782001900084", year: 2022, provisional: true },
      { num: "LG-CAT-0032", title: "La Révolution de la Pensée africaine", collection: "Collection Source", authors: ["Fridolin Nke"], isbn: "9789956996421", year: 2024 },
      { num: "LG-CAT-0033", title: "Le Hamburger, c'est quoi ?", collection: "Collection Source", authors: ["Pr Jean Bahebeck"], isbn: "9789956362905", year: 2024 },
      { num: "LG-CAT-0034", title: "Le Contrôle des Marchés Publics", collection: "Collection Source", authors: ["Mouncherou Abdoul Aziz"], isbn: "9789956077571", year: 2023 },
      { num: "LG-CAT-0035", title: "Management financier — Épargnes / Réserve de valeur", collection: "Collection Source", authors: ["Yves Alain Secke"], isbn: "9789956078028", year: 2022 },
      { num: "LG-CAT-0036", title: "L'auto-motivation, une arme efficace pour réaliser ses projets", collection: "Collection Source", authors: ["Olive Ndjabi"], isbn: "9789956077663", year: 2022 },
      { num: "LG-CAT-0037", title: "Pauvreté et misère", collection: "Collection Source", authors: ["Moise Nlend"], isbn: "9789956078042", year: 2025 },
      { num: "LG-CAT-0038", title: "Pratique de la Police Judiciaire au Cameroun", collection: "Collection Source", authors: ["David Leroi Nono Behalal"], isbn: "9789956077656", year: 2022 },
      { num: "LG-CAT-0039", title: "Comment mener le Cameroun à l'émergence en 10 ans", collection: "Collection Source", authors: ["Célestin Bedzigui"], isbn: "9789956996339", year: 2024 },
      { num: "LG-CAT-0040", title: "Management Toolkit of methods", collection: "Collection Source", authors: ["Joel Nana Kontchou"], isbn: "9789956996148", year: 2021 },
      { num: "LG-CAT-0041", title: "La diplomatie sanitaire — Pour une causalité d'accès aux soins", collection: "Collection Source", authors: ["Véronique Lehman"], isbn: "9789956078035", year: 2022 },
      { num: "LG-CAT-0042", title: "Viol", collection: "Collection Canari & les Héritiers", authors: ["Aline Fomete"], isbn: "9789956996346", year: 2020 },
      { num: "LG-CAT-0043", title: "Le cri de l'amnésie", collection: "Collection Canari & les Héritiers", authors: ["Coretta Forcin"], isbn: "9789956078103", year: 2023 },
      { num: "LG-CAT-0044", title: "Le village d'Ining", collection: "Collection Canari & les Héritiers", authors: ["Wilfried Ekanga"], isbn: "9789956362639", year: 2022 },
      { num: "LG-CAT-0045", title: "L'enfant bâtard", collection: "Collection Canari & les Héritiers", authors: ["Tchebal Dafrik"], isbn: "9789956077670", year: 2022 },
      { num: "LG-CAT-0046", title: "Libre", collection: "Collection Canari & les Héritiers", authors: ["Bibiche Kound"], isbn: "9789956077885", year: 2023 },
      { num: "LG-CAT-0047", title: "Mon enfant, ma vie", collection: "Collection Canari & les Héritiers", authors: ["Rosine Yemele"], isbn: "9859956996322", year: 2022 },
      { num: "LG-CAT-0048", title: "J'étais une femme riche", collection: "Collection Canari & les Héritiers", authors: ["Irène Maben"], isbn: "9789956078363", year: 2023 },
      { num: "LG-CAT-0049", title: "Je suis nègre, mais les noirs ne m'aiment pas", collection: "Collection Canari & les Héritiers", authors: ["Junior Haussin"], isbn: "9789956078196", year: 2023 },
      { num: "LG-CAT-0050", title: "Que d'être une femme", collection: "Collection Canari & les Héritiers", authors: ["Davy Djomeni"], isbn: "9789956362844", year: 2023 },
      { num: "LG-CAT-0051", title: "Victime", collection: "Collection Canari & les Héritiers", authors: ["Irène Maben"], isbn: "9789956362783", year: 2023 },
      { num: "LG-CAT-0052", title: "L'ailleurs", collection: "Collection Canari & les Héritiers", authors: ["Irène Maben"], isbn: "9789956078349", year: 2024 },
      { num: "LG-CAT-0053", title: "ADA et Agnès, pas de vêtements courts", collection: "Collection Canari & les Héritiers", authors: ["Fridoline Mvondo"], isbn: "9782001900091", year: 2021, provisional: true },
      { num: "LG-CAT-0054", title: "MAFEU et les travaux ménagers", collection: "Collection Canari & les Héritiers", authors: ["Aline Fomete"], isbn: "9789956996261", year: 2020 },
      { num: "LG-CAT-0055", title: "MOLO et TAKAM en vacances au village", collection: "Collection Canari & les Héritiers", authors: ["Olive Ndjabi"], isbn: "9782001900107", year: 2022, provisional: true },
      { num: "LG-CAT-0056", title: "Makwan, mon bijou", collection: "Collection Canari & les Héritiers", authors: ["Aline Fomete"], isbn: "9789956362806", year: 2023 },
      { num: "LG-CAT-0057", title: "Devenir un homme", collection: "Collection Canari & les Héritiers", authors: ["Irène Maben"], isbn: "9789956078356", year: 2025 },
      { num: "LG-CAT-0058", title: "Aïe a ses règles", collection: "Collection Canari & les Héritiers", authors: ["Irène Maben"], isbn: "9782001900114", year: 2021, provisional: true },
      { num: "LG-CAT-0059", title: "DJANGA n'est pas propre", collection: "Collection Canari & les Héritiers", authors: ["Aline Fomete"], isbn: "9782001900121", year: 2022, provisional: true },
      { num: "LG-CAT-0060", title: "NOUNPOU A et YENTEMA apprennent l'argent", collection: "Collection Canari & les Héritiers", authors: ["Larissa Lankoa Nde"], isbn: "9789956363001", year: 2024 },
      { num: "LG-CAT-0061", title: "La fête à la maternelle", collection: "Collection Canari & les Héritiers", authors: ["Caroline Thérèse Boumny Emb"], isbn: "9789956078301", year: 2025 },
      { num: "LG-CAT-0062", title: "Contes et légendes du sahel", collection: "Collection Canari & les Héritiers", authors: ["Ghislain Thomas Tchofo"], isbn: "9789956363018", year: 2024 },
      { num: "LG-CAT-0063", title: "MERO face aux moqueries des camarades", collection: "Collection Canari & les Héritiers", authors: ["Irène Maben"], isbn: "9789956078387", year: 2024 },
      { num: "LG-CAT-0064", title: "MERO au défilé du 20 mai", collection: "Collection Canari & les Héritiers", authors: ["Irène Maben"], isbn: "9789956362875", year: 2023 },
      { num: "LG-CAT-0065", title: "MERO à la découverte du Cameroun", collection: "Collection Canari & les Héritiers", authors: ["Irène Maben"], isbn: "9782001900138", year: 2024, provisional: true },
      { num: "LG-CAT-0066", title: "Palmes d'or T1 : les fables — Livre d'histoires africaines", collection: "Collection Canari & les Héritiers", authors: ["Princesse Sika Beha"], isbn: "9789956077878", year: 2022 },
      { num: "LG-CAT-0067", title: "MERO discovering Cameroon", collection: "Collection Canari & les Héritiers", authors: ["Irène Maben"], isbn: "9782001900145", year: 2024, provisional: true },
      { num: "LG-CAT-0068", title: "MERO et les traditions", collection: "Collection Canari & les Héritiers", authors: ["Irène Maben"], isbn: "9782001900152", year: 2024, provisional: true },
      { num: "LG-CAT-0069", title: "The wolves valley", collection: "Collection Canari & les Héritiers", authors: ["Ndongo Tsango Pastel"], isbn: "9789956077984", year: 2024 },
      { num: "LG-CAT-0070", title: "MERO and the traditions", collection: "Collection Canari & les Héritiers", authors: ["Irène Maben"], isbn: "9782001900169", year: 2024, provisional: true },
      { num: "LG-CAT-0071", title: "Au-delà de l'autisme", collection: "Collection Canari & les Héritiers", authors: ["Généviève Nga"], isbn: "9789956078080", year: 2021 },
      { num: "LG-CAT-0072", title: "Ces Vies que j'aurais vécues", collection: "Collection Canari & les Héritiers", authors: ["Irène Maben"], isbn: "9789956362851", year: 2025 },
      { num: "LG-CAT-0073", title: "Chansons pour mon pays l'Afrique", collection: "Collection Canari & les Héritiers", authors: ["Nti Z Matriz Ibori"], isbn: "9789956362943", year: 2024 },
      { num: "LG-CAT-0074", title: "Dans la Tourmente", collection: "Collection Canari & les Héritiers", authors: ["Aline Fomete"], isbn: "9789956996216", year: 2022 },
      { num: "LG-CAT-0075", title: "Felonica, la femme de chez nous", collection: "Collection Canari & les Héritiers", authors: ["Solange Nsomo"], isbn: "9782001900176", year: 2025, provisional: true },
      { num: "LG-CAT-0076", title: "L'Antenne de nos 30 ans", collection: "Collection Canari & les Héritiers", authors: ["Rashel Malongo (dir.)"], isbn: "9789956078400", year: 2025 },
      { num: "LG-CAT-0077", title: "Impossible", collection: "Collection Canari & les Héritiers", authors: ["Faustin Mvogo"], isbn: "9789956362790", year: 2020 },
      { num: "LG-CAT-0078", title: "L'œil du Loup, tome 1", collection: "Collection Canari & les Héritiers", authors: ["Me Simon Ahielton"], isbn: "9789956362912", year: 2025 },
      { num: "LG-CAT-0079", title: "L'œil du Loup, tome II", collection: "Collection Canari & les Héritiers", authors: ["Me Simon Ahielton"], isbn: "9789956362929", year: 2025 },
      { num: "LG-CAT-0080", title: "Le Roi Mbella", collection: "Collection Canari & les Héritiers", authors: ["Samuel Eddy Mbog"], isbn: "9789956077977", year: 2024 },
      { num: "LG-CAT-0081", title: "Un Sourire apaise les larmes", collection: "Collection Canari & les Héritiers", authors: ["Vincent Siankam"], isbn: "9789956078219", year: 2024 },
      { num: "LG-CAT-0082", title: "Vers Amers", collection: "Collection Canari & les Héritiers", authors: ["Louis Ebene"], isbn: "9789956077892", year: 2025 },
      { num: "LG-CAT-0083", title: "La troisième Manquée", collection: "Collection Canari & les Héritiers", authors: ["Léopold Ngodji"], isbn: "9789956077823", year: 2022 },
      { num: "LG-CAT-0084", title: "L'enfance effacée", collection: "Collection Canari & les Héritiers", authors: ["William Timma"], isbn: "9782001900183", year: 2022, provisional: true },
      { num: "LG-CAT-0085", title: "Née au MBOKO, fille d'une Nanga", collection: "Collection Canari & les Héritiers", authors: ["Jocelyne Ebanga"], isbn: "9789956077793", year: 2022 },
      { num: "LG-CAT-0086", title: "On a volé Dieu", collection: "Collection Canari & les Héritiers", authors: ["David Serge Mvondo"], isbn: "9789956077816", year: 2022 },
      { num: "LG-CAT-0087", title: "À qui la faute ?", collection: "Collection Canari & les Héritiers", authors: ["Arsène Mangoumou"], isbn: "9782001900190", year: 2022, provisional: true },
      { num: "LG-CAT-0088", title: "Amnésique", collection: "Collection Canari & les Héritiers", authors: ["Yvette Nouga"], isbn: "9789956078110", year: 2023 },
      { num: "LG-CAT-0089", title: "L'Afrique en larmes", collection: "Collection Canari & les Héritiers", authors: ["Bibiche Kound"], isbn: "9782001900206", year: 2023, provisional: true },
      { num: "LG-CAT-0090", title: "L'appel Pressant", collection: "Collection Canari & les Héritiers", authors: ["Mgr Jean Ndjewel"], isbn: "9789956362547", year: 2023 },
      { num: "LG-CAT-0091", title: "Le journal d'un enseignant", collection: "Collection Canari & les Héritiers", authors: ["Arthur Bilounga"], isbn: "9789956362554", year: 2023 },
      { num: "LG-CAT-0092", title: "Les fantômes du passé", collection: "Collection Canari & les Héritiers", authors: ["Marie Nicaise Ebanga"], isbn: "9789956078141", year: 2023 },
      { num: "LG-CAT-0093", title: "Les Petits-Africains", collection: "Collection Canari & les Héritiers", authors: ["Princesse Sika-Beha"], isbn: "9789956362530", year: 2023 },
      { num: "LG-CAT-0094", title: "Réalités épineuses", collection: "Collection Canari & les Héritiers", authors: ["Aminatou Ndam Mbendia"], isbn: "9782001900213", year: 2023, provisional: true },
      { num: "LG-CAT-0095", title: "Vérité Mensongère", collection: "Collection Canari & les Héritiers", authors: ["Jordan Tegoudjon"], isbn: "9789956362523", year: 2023 },
      { num: "LG-CAT-0096", title: "Stella and corruption", collection: "Collection Canari & les Héritiers", authors: ["Pastel Ndongo"], isbn: "9789956362981", year: 2024 },
      { num: "LG-CAT-0097", title: "Les Mémoires d'une Terre Camerounaise", collection: "Collection Canari & les Héritiers", authors: ["Sara Timb"], isbn: "9789956078233", year: 2024 },
      { num: "LG-CAT-0098", title: "Ronoowo", collection: "Collection Canari & les Héritiers", authors: ["Nadine Ndjomo"], isbn: "9789956078271", year: 2024 },
      { num: "LG-CAT-0099", title: "Matricule E.C.I", collection: "Collection Canari & les Héritiers", authors: ["Ibrahim Fioko"], isbn: "9789956078288", year: 2024 },
      { num: "LG-CAT-0100", title: "Nkobi et Djobi", collection: "Collection Canari & les Héritiers", authors: ["Muriel Menye"], isbn: "9789956078295", year: 2024 },
      // Ajouts opérateur (01/09/2026) : 2 essais (Collection Source) et 2 romans
      // (Collection Canari & les Héritiers). ISBN officiels et année de parution
      // (2026) fournis par la maison.
      { num: "LG-CAT-0109", title: "Les clés d'une retraite épanouie", collection: "Collection Source", authors: ["Olga Lona"], isbn: "9789956079421", year: 2026, genre: "ESSAI" },
      { num: "LG-CAT-0110", title: "Rêver en Afrique", collection: "Collection Source", authors: ["Avom Paul"], isbn: "9789956079452", year: 2026, genre: "ESSAI" },
      { num: "LG-CAT-0111", title: "Paternité charnelle", collection: "Collection Canari & les Héritiers", authors: ["Zang Zang Elie Denis"], isbn: "9789956078615", year: 2026, genre: "ROMAN" },
      { num: "LG-CAT-0112", title: "Le bal des vampires", collection: "Collection Canari & les Héritiers", authors: ["Emile Kweguem"], isbn: "9789956078547", year: 2026, genre: "ROMAN" },
      { num: "LG-CAT-0113", title: "Bozayeur", collection: "Collection Canari & les Héritiers", authors: ["Arthur Bilounga"], isbn: "9789956077830", year: 2022, genre: "ROMAN" },
      // Ajouts opérateur (07/12/2026) : 4 ouvrages Canari transmis avec couverture et
      // résumé officiels (ISBN définitifs fournis par la maison). Genres alignés sur
      // le document : roman, théâtre, récit (témoignage/biographie), recueil (nouvelle).
      { num: "LG-CAT-0114", title: "Les amis de l'inhumanité, suivi du clairaudient", collection: "Collection Canari & les Héritiers", authors: ["Christian Mouandjo Ebongue"], isbn: "9789956079575", year: 2026, genre: "ROMAN" },
      { num: "LG-CAT-0115", title: "Les Étrangers", collection: "Collection Canari & les Héritiers", authors: ["Larmahi Zamedjo"], isbn: "9789956079506", year: 2026, genre: "THEATRE" },
      { num: "LG-CAT-0116", title: "Les Racines", collection: "Collection Canari & les Héritiers", authors: ["Djallo Minima"], isbn: "9789956363087", year: 2026, genre: "TEMOIGNAGE" },
      { num: "LG-CAT-0117", title: "Le Glas", collection: "Collection Canari & les Héritiers", authors: ["Constance Koah"], isbn: "9789956079384", year: 2026, genre: "NOUVELLE" },
      // Ajouts opérateur (08/12/2026) : 4 nouveaux ouvrages transmis avec couverture
      // et résumé officiels (docx « COUVERTURES & RESUMES 02 »). ISBN définitifs.
      { num: "LG-CAT-0118", title: "L'Autre Maison, l'épreuve silencieuse", collection: "Collection Canari & les Héritiers", authors: ["Hermine Dougwa Ngouoko"], isbn: "9789956079681", year: 2026, genre: "ROMAN" },
      { num: "LG-CAT-0119", title: "Les Mains dans le Cambouis", collection: "Collection Source", authors: ["Jean-Marie Mollo Olinga"], isbn: "9789956078486", year: 2026, genre: "ESSAI" },
      { num: "LG-CAT-0120", title: "Minkana mi Iton", collection: "Collection Canari & les Héritiers", authors: ["Mvondo Charles"], isbn: "9789956078325", year: 2026, genre: "SENSIBILISATION" },
      { num: "LG-CAT-0121", title: "L'Élève fatal", collection: "Collection Canari & les Héritiers", authors: ["Rosario Nga"], isbn: "9789956078516", year: 2026, genre: "ROMAN" },
      // Ajout opérateur (14/12/2026) : ARRHE-GENS, seul ouvrage NEUF du 2e envoi
      // (docx « COUVERTURES & RESUMES 02 »). Les 3 manuels « Latinitas » et l'essai
      // « CEMAC » du même envoi EXISTENT DÉJÀ (scolaires MS-CAT-0001/0002/0009 et
      // LG-CAT-0005) : on ne les RECRÉE PAS ici (doublon), on leur attache seulement
      // la légende FR/EN via catalogueLegends.ts (rattachement par ISBN/numéro).
      { num: "LG-CAT-0122", title: "ARRHE-GENS", collection: "Collection Canari & les Héritiers", authors: ["Alain Ndouck"], isbn: "9789956078554", year: 2026, genre: "SENSIBILISATION" },
    ];
    // Réorganisation idempotente : au re-seed, on repart d'ISBN temporaires pour
    // les manuscrits du catalogue général, afin d'éviter tout conflit d'unicité
    // si un ISBN change d'ouvrage entre deux versions de la liste.
    {
      const existingLg = await prisma.isbn.findMany({ where: { format: "print", manuscript: { manuscriptNumber: { startsWith: "LG-CAT-" } } }, select: { id: true } });
      let tmp = 0;
      for (const row of existingLg) {
        await prisma.isbn.update({ where: { id: row.id }, data: { isbn13: `TMP-LGCAT-${String(tmp++).padStart(5, "0")}` } });
      }
    }
    // Correspondance libellé de collection → identifiant (D-025), pour rattacher
    // chaque ouvrage du catalogue général à sa collection. Les libellés
    // historiques du catalogue (D-024) sont ré-aiguillés vers les nouvelles
    // collections : « Source » → « Sources » ; « Canari & les Héritiers » →
    // « Canarie » (littérature générale — le gros du fonds ; les rares titres
    // jeunesse pourront être re-filés vers « Héritier » depuis l'administration).
    const collectionsByLabel = new Map(
      (await prisma.collection.findMany({ where: { deletedAt: null }, select: { id: true, label: true } })).map((c) => [c.label, c.id]),
    );
    const collectionLabelAlias: Record<string, string> = {
      "Collection Source": "Collection Sources",
      "Collection Canari & les Héritiers": "Collection Canarie",
    };
    // Titres de l'ancien fonds « Canari & les Héritiers » identifiés comme
    // JEUNESSE par l'opérateur (05/09/2026) : rattachés à « Collection Héritier »
    // (et non Canarie). Set stable par numéro de catalogue → durable et re-jouable
    // en production. Les autres restent dans « Canarie ».
    const heritierBookNums = new Set([
      "LG-CAT-0053", // ADA et Agnès, pas de vêtements courts
      "LG-CAT-0054", // MAFEU et les travaux ménagers
      "LG-CAT-0055", // MOLO et TAKAM en vacances au village
      "LG-CAT-0056", // Makwan, mon bijou
      "LG-CAT-0058", // Aïe a ses règles
      "LG-CAT-0059", // DJANGA n'est pas propre
      "LG-CAT-0060", // NOUNPOU A et YENTEMA apprennent l'argent
      "LG-CAT-0061", // La fête à la maternelle
      "LG-CAT-0062", // Contes et légendes du sahel
      "LG-CAT-0063", // MERO face aux moqueries des camarades
      "LG-CAT-0064", // MERO au défilé du 20 mai
      "LG-CAT-0065", // MERO à la découverte du Cameroun
      "LG-CAT-0066", // Palmes d'or T1 : les fables
      "LG-CAT-0067", // MERO discovering Cameroon
      "LG-CAT-0068", // MERO et les traditions
      "LG-CAT-0070", // MERO and the traditions
      "LG-CAT-0093", // Les Petits-Africains
      "LG-CAT-0100", // Nkobi et Djobi
    ]);
    const resolveCollectionId = (label: string, num: string): string | null => {
      if (heritierBookNums.has(num)) return collectionsByLabel.get("Collection Héritier") ?? null;
      return collectionsByLabel.get(collectionLabelAlias[label] ?? label) ?? null;
    };
    // Correspondance code de domaine → identifiant (essai, roman…), pour classer
    // les ouvrages qui précisent leur domaine.
    const genresByCode = new Map(
      (await prisma.genre.findMany({ select: { id: true, code: true } })).map((g) => [g.code, g.id]),
    );
    for (const b of generalCatalogue) {
      const collectionId = resolveCollectionId(b.collection, b.num);
      const genreId = b.genre ? genresByCode.get(b.genre) ?? null : null;
      const ms = await prisma.manuscript.upsert({
        where: { manuscriptNumber: b.num },
        update: { title: b.title, subtitle: b.collection, editorialSegment: "general", isBackCatalogue: true, keywords: [b.collection], collectionId, genreId },
        create: {
          manuscriptNumber: b.num,
          title: b.title,
          subtitle: b.collection,
          keywords: [b.collection],
          collectionId,
          genreId,
          language: "fr",
          statusId: catStatus.id,
          ownerId: adminUser.id,
          receivedAt: new Date(`${b.year}-01-01`),
          publicationDate: new Date(`${b.year}-09-01`),
          isBackCatalogue: true,
          editorialSegment: "general",
        },
      });
      let order = 0;
      for (const name of b.authors) {
        const p = await ensureAuthor(name);
        await prisma.workContributor.upsert({
          where: { manuscriptId_partnerId_role: { manuscriptId: ms.id, partnerId: p.id, role: "author" } },
          update: {},
          create: { manuscriptId: ms.id, partnerId: p.id, role: "author", displayOrder: order++ },
        });
      }
      // ISBN du catalogue — posé en respectant « ISBN jamais réutilisé » (unicité
      // sur isbn13). On gère TROIS cas pour ne jamais faire échouer le seed :
      //  • l'ISBN est déjà attribué à un AUTRE ouvrage → on n'y touche pas ;
      //  • l'ISBN existe mais DISPONIBLE en banque (manuscriptId nul) → on l'ATTRIBUE
      //    à cet ouvrage (update) au lieu de le recréer (sinon doublon → crash) ;
      //  • l'ISBN n'existe pas → on le crée.
      const anyWithIsbn = await prisma.isbn.findFirst({ where: { isbn13: b.isbn } });
      const existing = await prisma.isbn.findFirst({ where: { manuscriptId: ms.id, format: "print" } });
      if (anyWithIsbn && anyWithIsbn.manuscriptId && anyWithIsbn.manuscriptId !== ms.id) {
        // Déjà attribué ailleurs : on ne réutilise jamais un ISBN.
      } else if (anyWithIsbn && anyWithIsbn.manuscriptId == null) {
        // Réservé/disponible en banque → on le rattache à cet ouvrage.
        if (!existing) await prisma.isbn.update({ where: { id: anyWithIsbn.id }, data: { manuscriptId: ms.id, format: "print", status: "published", assignedAt: new Date() } });
      } else if (!anyWithIsbn) {
        if (!existing) {
          await prisma.isbn.create({ data: { isbn13: b.isbn, format: "print", manuscriptId: ms.id, status: "published", assignedAt: new Date() } });
        } else if (existing.isbn13 !== b.isbn) {
          await prisma.isbn.update({ where: { id: existing.id }, data: { isbn13: b.isbn } });
        }
      }
    }
    const provCount = generalCatalogue.filter((b) => b.provisional).length;
    console.log(`Catalogue général : ${generalCatalogue.length} ouvrages disponibles à la commande (${provCount} avec ISBN provisoire à corriger).`);

    // ── Liste officielle « Livres & ISBN » de la maison (docx opérateur du
    // 20/08/2026) : fait foi pour l'ISBN DÉFINITIF et le PRIX PUBLIC (XAF) de
    // chaque ouvrage. On corrige les ISBN provisoires, on renseigne les prix, et
    // on ajoute au catalogue les titres qui n'y figuraient pas encore. Mappage
    // DÉTERMINISTE (chaque ligne pointe un numéro de catalogue précis) — aucune
    // correspondance floue à l'exécution. Idempotent (upsert par numéro).
    const officialList: { num: string; title: string; author: string; isbn?: string; price?: number; isNew?: boolean }[] = [
      { num: "LG-CAT-0101", title: "Afrique première puissance", author: "Milton Mbombo", isbn: "9789956078332", price: 10000, isNew: true },
      { num: "LG-CAT-0102", title: "L'éveil démocratique", author: "Frank Kemajou", isbn: "9789956363094", price: 5000, isNew: true },
      { num: "LG-CAT-0103", title: "De la misère à l'abondance", author: "Lucas Kamdem", isbn: "9789956510999", price: 10000, isNew: true },
      { num: "LG-CAT-0076", title: "L'Antenne de nos 30 ans", author: "Daniel Anicet Noah", isbn: "9789956078400", price: 10000 },
      { num: "LG-CAT-0092", title: "Les fantômes du passé", author: "Marie Nicaise Ebanga", isbn: "9789956078141", price: 3500 },
      { num: "LG-CAT-0090", title: "L'appel Pressant", author: "Mgr Jean Ndjewel", isbn: "9789956362547", price: 4000 },
      { num: "LG-CAT-0104", title: "Management, outils essentiels", author: "Joël Nana Kontchou", price: 10000, isNew: true },
      { num: "LG-CAT-0094", title: "Réalités épineuses", author: "Aminatou Ndam Mbendia", isbn: "9789956378155", price: 5000 },
      { num: "LG-CAT-0006", title: "Voici pourquoi la Chine dominera le Monde", author: "Pierre Chemete", isbn: "9789956363025", price: 10000 },
      { num: "LG-CAT-0089", title: "L'Afrique en larmes", author: "Bibiche Kound", isbn: "9789956078134", price: 4000 },
      { num: "LG-CAT-0087", title: "À qui la faute ?", author: "Arsène Mangoumou", isbn: "9789956362578", price: 4000 },
      { num: "LG-CAT-0097", title: "Les Mémoires d'une Terre Camerounaise", author: "Sara Timb", isbn: "9789956078233", price: 3500 },
      { num: "LG-CAT-0099", title: "Matricule E.C.I", author: "Ibrahim Fioko", isbn: "9789956078288", price: 5000 },
      { num: "LG-CAT-0105", title: "Rhapsodies", author: "Mouelle Kombi II", isbn: "9789956079391", price: 5000, isNew: true },
      { num: "LG-CAT-0106", title: "Journalisme culturel : entre tradition & modernité", author: "Marie Gabrielle Mfegue", isbn: "9789956078653", price: 5000, isNew: true },
      { num: "LG-CAT-0107", title: "Marketing & communication politique et électorale", author: "François Elandi", isbn: "9789956078509", price: 10000, isNew: true },
      { num: "LG-CAT-0080", title: "Le Roi Mbella", author: "Samuel Eddy Mbog", isbn: "9789956077977", price: 5000 },
      { num: "LG-CAT-0017", title: "Mpod bo kl mbon", author: "Yamb Timba", isbn: "9789956077762" },
      { num: "LG-CAT-0084", title: "L'enfance effacée", author: "Arthur Bilounga", isbn: "9789956077809", price: 4000 },
      { num: "LG-CAT-0086", title: "On a volé Dieu", author: "David Serge Mvondo", isbn: "9789956077816", price: 2500 },
      { num: "LG-CAT-0083", title: "La troisième Manquée", author: "Léopold Ngodji", isbn: "9789956077823", price: 5000 },
      { num: "LG-CAT-0098", title: "Ronoowo", author: "Nadine Ndjomo", isbn: "9789956078271", price: 3500 },
      { num: "LG-CAT-0108", title: "Maire de Tsanga sud", author: "David Massoma", isbn: "9789956078622", price: 7000, isNew: true },
      { num: "LG-CAT-0074", title: "Dans la Tourmente", author: "Aline Fomete", isbn: "9789956996216", price: 3500 },
    ];

    let priced = 0;
    let corrected = 0;
    let created = 0;
    for (const b of officialList) {
      const ms = await prisma.manuscript.upsert({
        where: { manuscriptNumber: b.num },
        update: {},
        create: {
          manuscriptNumber: b.num,
          title: b.title,
          subtitle: "Catalogue Éclosion",
          language: "fr",
          statusId: catStatus.id,
          ownerId: adminUser.id,
          receivedAt: new Date("2024-01-01"),
          publicationDate: new Date("2024-09-01"),
          isBackCatalogue: true,
          editorialSegment: "general",
          keywords: ["Catalogue Éclosion"],
        },
      });
      if (b.isNew) created++;

      // Auteur (créé si absent), sans dédoublonner un auteur déjà rattaché.
      const author = await ensureAuthor(b.author);
      await prisma.workContributor.upsert({
        where: { manuscriptId_partnerId_role: { manuscriptId: ms.id, partnerId: author.id, role: "author" } },
        update: {},
        create: { manuscriptId: ms.id, partnerId: author.id, role: "author", displayOrder: 0 },
      });

      // ISBN officiel — posé seulement s'il n'est pas déjà rattaché à un AUTRE
      // ouvrage (respect de la contrainte « ISBN jamais réutilisé »).
      if (b.isbn) {
        const clash = await prisma.isbn.findFirst({ where: { isbn13: b.isbn, manuscriptId: { not: ms.id } } });
        if (!clash) {
          const existing = await prisma.isbn.findFirst({ where: { manuscriptId: ms.id, format: "print" } });
          if (!existing) {
            await prisma.isbn.create({ data: { isbn13: b.isbn, format: "print", manuscriptId: ms.id, status: "published", assignedAt: new Date() } });
          } else if (existing.isbn13 !== b.isbn) {
            await prisma.isbn.update({ where: { id: existing.id }, data: { isbn13: b.isbn } });
            corrected++;
          }
        }
      }

      // Prix public officiel (XAF) → fiche ouvrage (work_metadata).
      if (b.price != null) {
        await prisma.workMetadata.upsert({
          where: { manuscriptId: ms.id },
          update: { pricePublic: b.price },
          create: { manuscriptId: ms.id, pricePublic: b.price },
        });
        priced++;
      }
    }
    console.log(`Liste officielle : ${officialList.length} ouvrages traités (${created} ajoutés, ${corrected} ISBN corrigés, ${priced} prix renseignés).`);

    // Légendes bilingues du catalogue — déléguées au module partagé
    // `catalogueLegends.ts`, également appelé par le petit script dédié
    // `prisma/seedLegends.ts` (exécuté séparément au déploiement pour garantir
    // l'installation même si le seed complet échoue/dépasse le temps en prod).
    const legendStats = await applyCatalogueLegends(prisma);
    console.log(`Légendes catalogue : ${legendStats.legends} ouvrage(s) (${legendStats.records} fiche(s) rattachée(s), ${legendStats.created} fiche(s) créée(s)).`);
  }

  // Pièces du pôle Stock & magasin déjà émises par la maison (revue opérateur
  // du 27/08/2026) : on enregistre les deux premières pièces réelles pour que la
  // numérotation reparte ensuite à 0002 dans chaque série. Idempotent : garde
  // par numéro ; le compteur de l'année est initialisé à 1.
  if (!(await prisma.bookReceiptVoucher.findUnique({ where: { number: "BR-2026-0001" } }))) {
    await prisma.bookReceiptVoucher.create({
      data: {
        number: "BR-2026-0001",
        receivedAt: new Date("2026-08-26T00:00:00.000Z"),
        supplier: "GLC SARL",
        orderNumber: "0081",
        deliveryNote: "0063",
        carrier: "GLC SARL",
        receivedByName: "NDI SANAMA EVRARD WILFRIED",
        receivedByRole: "Responsable logistique et des stocks",
        remarks:
          "Dans la commande N° 0063 reçue le 26 août 2026 : sur 400 livres réceptionnés, 223 sont en état conforme aux exigences exprimées par l'auteur, tandis que 177 livres sont endommagés du fait de leur encollage.",
        createdById: adminUser.id,
        lines: {
          create: [
            { position: 0, title: "Les clés d'une retraite épanouie", author: "Olga Lona", qtyOrdered: null, qtyReceived: 400, qtyGood: 223, qtyDamaged: 177 },
            { position: 1, title: "Et dieu de plus en plus haut", author: "Emile Kwegueng", qtyOrdered: null, qtyReceived: 30, qtyGood: 20, qtyDamaged: 10 },
            { position: 2, title: "Je suis nègre mais les noirs ne m'aiment pas", author: null, qtyOrdered: null, qtyReceived: 30, qtyGood: 24, qtyDamaged: 6 },
          ],
        },
      },
    });
  }
  await prisma.bookReceiptCounter.upsert({ where: { year: 2026 }, create: { year: 2026, lastValue: 1 }, update: {} });

  if (!(await prisma.authorWithdrawalVoucher.findUnique({ where: { number: "RA-2026-0001" } }))) {
    await prisma.authorWithdrawalVoucher.create({
      data: {
        number: "RA-2026-0001",
        issuedAt: new Date("2026-08-27T00:00:00.000Z"),
        place: "Yaoundé",
        authorName: "M. Zang Zang Elie Denis",
        authorAddress: "Yaoundé",
        authorPhone: "656 09 78 07",
        authorEmail: "zangzangeliedenis@gmail.com",
        workTitle: "Paternité charnelle",
        quantity: 15,
        motive: "restitution_stock",
        createdById: adminUser.id,
      },
    });
  }
  await prisma.authorWithdrawalCounter.upsert({ where: { year: 2026 }, create: { year: 2026, lastValue: 1 }, update: {} });

  // « Quoi de neuf » : distribue aux utilisateurs concernés les notes de version
  // non encore envoyées (une notification par utilisateur, une seule fois).
  const dispatch = await dispatchReleaseNotes();
  console.log(`Notes de version : ${dispatch.notes} traitée(s), ${dispatch.notifications} notification(s) envoyée(s), ${dispatch.pruned} retirée(s) (non concernés).`);

  // Cachets & signature officiels (demande opérateur 09/09/2026) : valeurs par
  // défaut installées une seule fois (création). Un téléversement ultérieur par
  // l'administration est préservé (on ne réécrit jamais un réglage existant).
  const stampDataUrl = (file: string): string | null => {
    try {
      const buf = readFileSync(new URL(`../assets/stamps/${file}`, import.meta.url));
      return `data:image/png;base64,${buf.toString("base64")}`;
    } catch {
      return null;
    }
  };
  const existingBranding = await prisma.setting.findUnique({ where: { key: BRANDING_KEY } });
  if (!existingBranding) {
    await prisma.setting.create({
      data: {
        key: BRANDING_KEY,
        value: {
          cachet_editoriale: stampDataUrl("cachet-direction-editoriale.png"),
          cachet_generale: stampDataUrl("cachet-direction-generale.png"),
          signature_dg: stampDataUrl("signature-dg.png"),
          ...BRANDING_DEFAULTS,
        },
      },
    });
    console.log("Cachets & signature officiels : valeurs par défaut installées.");
  } else {
    // On NE réécrit jamais un cachet déjà téléversé par l'administration ; on
    // comble seulement le cachet « Direction éditoriale » s'il est ABSENT, avec
    // le cachet officiel fourni (pour qu'il apparaisse sur les documents).
    const v = (existingBranding.value ?? {}) as Record<string, unknown>;
    if (!v.cachet_editoriale) {
      const url = stampDataUrl("cachet-direction-editoriale.png");
      if (url) {
        await prisma.setting.update({ where: { key: BRANDING_KEY }, data: { value: { ...v, cachet_editoriale: url } } });
        console.log("Cachet « Direction éditoriale » : cachet officiel installé (était absent).");
      }
    }
  }

  // Montée en gamme UNIQUE des lectures de fond (demande opérateur : appliquer
  // « Haut de gamme » = Opus aux BAT1/BAT2/évaluation sur l'instance existante).
  // La config IA enregistrée prime sur le défaut du code ; on la normalise donc
  // UNE SEULE FOIS (marqueur), sans jamais refaire ce forçage ensuite — l'admin
  // reste libre de rechoisir le niveau dans Réglages → IA.
  const AI_READING_PREMIUM_MARKER = "ai_reading_premium_applied";
  const aiPremiumDone = await prisma.setting.findUnique({ where: { key: AI_READING_PREMIUM_MARKER } });
  if (!aiPremiumDone) {
    const row = await prisma.setting.findUnique({ where: { key: AI_CONFIG_KEY } });
    if (row) {
      const cfg = (row.value ?? {}) as { models?: Record<string, string> };
      const models = { ...(cfg.models ?? {}), evaluation: "premium", correction_1: "premium", correction_2: "premium" };
      await prisma.setting.update({ where: { key: AI_CONFIG_KEY }, data: { value: { ...cfg, models } } });
      console.log("IA : lectures de fond (évaluation, BAT1, BAT2) réglées sur « Haut de gamme » (Opus).");
    }
    await prisma.setting.create({ data: { key: AI_READING_PREMIUM_MARKER, value: true } });
  }

  console.log("Seed Lot 0 terminé.");
  console.log(`Compte administrateur : admin / ${adminPassword} (à changer immédiatement)`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
