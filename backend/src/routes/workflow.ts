import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Manuscript, TaskType } from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { requirePermission, requireAnyPermission, requireAuth, requireAnyRole, loadEffectiveUser, type EffectiveUser } from "../lib/permissions.js";
import { missingRequiredCorrectionPhases, missingRequiredCoverPhases, correctionCycleState } from "../lib/correctionCycle.js";
import { closeCorrectionCycle, ensureOpenCorrectionCycle } from "../lib/correctionCycleEntity.js";
import { isDeliverableRequired, hasStepDeliverable, DELIVERABLE_LABELS } from "../lib/stepDeliverables.js";
import { checkBatConvergence } from "../lib/batConvergence.js";
import { vc1State } from "../lib/startingProof.js";
import { isOptionalDecisionStep, stepMode, missingRealizationFields, sanitizeRealizationData, OPTIONAL_STEP_LABELS, type OptionalStepCode } from "../lib/stepRealization.js";
import { writeAuditLog } from "../lib/audit.js";
import { notifyUsers, notifyRole, deliverRealtimeAndPush } from "../lib/notify.js";
import {
  CONTRACTUALISATION_CODE,
  CONTRACTUALISATION_DELEGATE_ROLES,
  isDirectionGenerale,
  contractualisationDelegateId,
  getContractualisationStatusId,
} from "../lib/contractualisation.js";

// Éligibilité à l'affectation nominative d'une étape. Par défaut, ce sont les
// personnes du SERVICE de l'étape (maquettistes → mise en page, etc.). Certaines
// étapes admettent un ENSEMBLE DE RÔLES plus large que leur seul service — ainsi
// la Correction éditoriale peut être confiée aux relecteurs (comité de lecture),
// à la direction éditoriale et à l'assistant éditorial, en plus des correcteurs
// (décision opérateur 17/09/2026). Un profil hors de cette liste (ex. infographe)
// ne peut jamais y être affecté.
const STEP_ASSIGNABLE_ROLES: Record<string, string[]> = {
  CORRECTION: ["CORRECTEUR", "MEMBRE_COMITE_LECTURE", "DIR_EDITORIAL", "ASSISTANT_EDITORIAL"],
  // Attribution des références (ISBN/dépôt légal) : le secrétariat, mais AUSSI
  // les maquettistes — dans les faits ils s'en chargent parfois (demande
  // opérateur 01/10/2026). Ils reçoivent le droit ISBN au seed pour pouvoir le
  // faire réellement une fois le dossier transmis.
  ATTRIBUTION_REFERENCES: ["ASSISTANT_EDITORIAL", "DIR_EDITORIAL", "MAQUETTISTE", "RESP_INFOGRAPHIE"],
  // Contractualisation (demande opérateur 20/12/2026, D-140) : le dossier peut
  // être confié au Responsable juridique, au Directeur éditorial OU au Directeur
  // général lui-même — et plus seulement au service juridique. La liste suit
  // donc une habilitation explicite, pas le seul rattachement au service.
  CONTRACTUALISATION: ["RESP_JURIDIQUE", "DIR_EDITORIAL", "DIR_GENERAL"],
};

// Filtre Prisma sur `userRoles` désignant les personnes affectables à cette
// étape ; null quand l'affectation nominative ne s'applique pas (pas de service
// ni de liste de rôles).
function assigneeRoleFilter(status: { code: string; departmentId: string | null }) {
  const roles = STEP_ASSIGNABLE_ROLES[status.code];
  if (roles) return { some: { revokedAt: null, role: { code: { in: roles } } } };
  if (status.departmentId) return { some: { revokedAt: null, role: { departmentId: status.departmentId } } };
  return null;
}

// Types de tâches de correction (parallèle de la boîte « Mes corrections »).
const CORRECTION_TASK_TYPE_CODES = ["correction", "correction_ortho", "correction_gramm", "correction_typo", "correction_syntaxe", "correction_style", "harmonisation", "verif_biblio", "coherence"] as unknown as TaskType[];

// Étapes qu'un opérateur AFFECTÉ (sans droit de validation large) peut clôturer
// lui-même : la correction par le correcteur, la mise en page par le maquettiste,
// l'infographie par l'infographe, l'attribution des références par le secrétariat.
const SELF_CLOSE_STEPS = new Set(["CORRECTION", "MISE_EN_PAGE", "INFOGRAPHIE", "ATTRIBUTION_REFERENCES", "CLOTURE_PRODUCTION", "CONTROLE_QUALITE_IMPRESSION", "COMMERCIALISATION"]);

// L'opérateur AFFECTÉ à l'étape courante : responsable de l'étape OU (pour la
// correction) porteur d'une tâche de correction assignée. Sert à l'autoriser à
// CLÔTURER lui-même son étape (correction → mise en page, mise en page →
// infographie).
async function isAssignedForStep(manuscriptId: string, statusId: string, userId: string, stepCode: string): Promise<boolean> {
  const step = await prisma.manuscriptStep.findUnique({
    where: { manuscriptId_statusId: { manuscriptId, statusId } },
    select: { responsibleId: true },
  });
  if (step?.responsibleId === userId) return true;
  if (stepCode === "CORRECTION") {
    const task = await prisma.task.findFirst({
      where: { manuscriptId, deletedAt: null, assigneeId: userId, type: { in: CORRECTION_TASK_TYPE_CODES } },
      select: { id: true },
    });
    return !!task;
  }
  return false;
}

// Permission « métier » de l'étape : qui peut la traiter quand le dossier n'est
// confié à PERSONNE (transmis « à tout le service »). Un exécutant du bon pôle
// peut alors prendre en charge et CLÔTURER lui-même le dossier non assigné —
// sinon un dossier « à tout le service » resterait bloqué sans validateur.
const STEP_SAISIE_PERM: Record<string, string> = {
  MISE_EN_PAGE: "production:saisie",
  INFOGRAPHIE: "production:saisie",
  ATTRIBUTION_REFERENCES: "isbn:saisie",
  // « Clôture de production » (D-078) : la fabrication terminée, le pôle production
  // clôt et archive le dossier de production avant la réception/mise en stock.
  CLOTURE_PRODUCTION: "production:saisie",
  // « Réception et mise en stock » (D-056) : pilotée par le pôle Stock & magasin —
  // le magasinier (stock:saisie) peut clôturer l'étape lui-même.
  CONTROLE_QUALITE_IMPRESSION: "stock:saisie",
  // Commercialisation (D-058) : le Responsable Stock la gère en priorité — il peut
  // la clôturer dès que le prix public est défini.
  COMMERCIALISATION: "stock:saisie",
};

// Un utilisateur SANS « manuscripts:validation » peut-il clôturer cette étape ?
// Oui s'il y est affecté (ou porte une tâche de correction), OU si le dossier
// n'est confié à personne et qu'il est du métier de l'étape.
async function canSelfCloseStep(
  manuscriptId: string,
  statusId: string,
  user: { id: string; permissions: Set<string> },
  stepCode: string,
): Promise<boolean> {
  if (!SELF_CLOSE_STEPS.has(stepCode)) return false;
  if (await isAssignedForStep(manuscriptId, statusId, user.id, stepCode)) return true;
  const perm = STEP_SAISIE_PERM[stepCode];
  if (!perm || !user.permissions.has(perm)) return false;
  const step = await prisma.manuscriptStep.findUnique({
    where: { manuscriptId_statusId: { manuscriptId, statusId } },
    select: { responsibleId: true },
  });
  return !step || step.responsibleId == null; // dossier non assigné → l'exécutant du pôle peut le clôturer
}
import { checkMaquetteInfographieConvergence } from "../lib/productionConvergence.js";
import { computeIsbnCompleteness } from "../lib/isbnCompleteness.js";
import { myCorrectionIntegrations } from "../lib/correctionIntegrations.js";

// Étapes « à option » — Expertise, Réécriture, Projet (demande opérateur
// 20/08/2026). Le manuscrit S'ARRÊTE désormais à ces étapes : l'opérateur y
// choisit explicitement « Réaliser » ou « Passer » (selon le mode défini dans
// les Paramètres). Elles ne sont donc plus sautées automatiquement — le choix
// est tracé sur l'étape (realizationMode / skipReason / realizationData). Les
// anciens drapeaux requiresExpertise / requiresRewrite ne servent plus qu'à
// pré-remplir la suggestion « à réaliser » à l'écran.
// VENTE par l'éditeur, SAUTÉE pour un ouvrage à compte d'auteur (exemplaires
// remis à l'auteur : la maison ne commercialise pas). En revanche le SUIVI
// POST-PUBLICATION est CONSERVÉ (D-073, arbitrage opérateur) : un compte d'auteur
// a une vie post-publication (réimpressions à la demande de l'auteur, remises,
// bascule éventuelle en compte d'éditeur). Parcours : réception → suivi → archivage.
const COMPTE_AUTEUR_SKIP = new Set(["COMMERCIALISATION", "VENTE_LIVRAISON"]);
function isStepRequired(statusCode: string, manuscript: Manuscript): boolean {
  // D-056 : l'étape « Entrée en stock » est absorbée par « Réception et mise en
  // stock ». Elle est RETIRÉE du circuit actif (sautée par la navigation), mais
  // sa définition est conservée pour l'historique des ouvrages déjà passés.
  if (statusCode === "ENTREE_STOCK") return false;
  // D-064 : compte d'auteur → on saute la commercialisation / vente / suivi.
  if (manuscript?.economicModel === "compte_auteur" && COMPTE_AUTEUR_SKIP.has(statusCode)) return false;
  return true;
}

// Identifiants des statuts déclarés « Non applicable » pour cet ouvrage (D-075) :
// la navigation les saute, même s'ils ne sont pas conditionnels (ex. impression /
// mise en stock pour un ouvrage numérique ou déjà paru).
async function notApplicableStatusIds(manuscriptId: string): Promise<Set<string>> {
  const rows = await prisma.manuscriptStep.findMany({
    where: { manuscriptId, notApplicableAt: { not: null } },
    select: { statusId: true },
  });
  return new Set(rows.map((r) => r.statusId));
}

async function findNextApplicableStatus(fromStepOrder: number, manuscript: Manuscript) {
  const [candidates, naIds] = await Promise.all([
    prisma.workflowStatus.findMany({ where: { stepOrder: { gt: fromStepOrder } }, orderBy: { stepOrder: "asc" } }),
    notApplicableStatusIds(manuscript.id),
  ]);
  return candidates.find((candidate) => !naIds.has(candidate.id) && (!candidate.isConditional || isStepRequired(candidate.code, manuscript))) ?? null;
}

// Symétrique de findNextApplicableStatus : l'étape applicable immédiatement
// précédente (en sautant les étapes conditionnelles non requises ou déclarées non
// applicables). Sert au retour arrière (correction d'une validation faite par erreur).
async function findPreviousApplicableStatus(fromStepOrder: number, manuscript: Manuscript) {
  const [candidates, naIds] = await Promise.all([
    prisma.workflowStatus.findMany({ where: { stepOrder: { lt: fromStepOrder } }, orderBy: { stepOrder: "desc" } }),
    notApplicableStatusIds(manuscript.id),
  ]);
  return candidates.find((candidate) => !naIds.has(candidate.id) && (!candidate.isConditional || isStepRequired(candidate.code, manuscript))) ?? null;
}

const revertStepSchema = z.object({ reason: z.string().max(500).optional() });

const validateStepSchema = z.object({
  observations: z.string().optional(),
  // Utilisé uniquement par l'étape VERIF_ADMIN (Ch. 4 §4.3, étape 2) : un
  // dossier incomplet bloque le passage à l'étape suivante.
  outcome: z.enum(["conforme", "incomplet"]).default("conforme"),
  // Dérogation de la Direction générale (Ch. 9 §9.12) pour envoyer un
  // ouvrage en production sans contrat d'édition actif — motivée et tracée.
  override_justification: z.string().min(1).optional(),
  // Ch. 4 §4.3 : la réécriture est déclenchée par la correction ou
  // l'expertise — posé à la validation de l'une de ces deux étapes.
  requires_rewrite: z.boolean().optional(),
  // Affectation nominative (demande opérateur 20/08/2026) : l'étape qui
  // transmet peut désigner NOMMÉMENT la personne à qui confier le dossier pour
  // l'étape suivante (ex. tel correcteur, tel maquettiste, tel infographe). La
  // personne désignée est notifiée personnellement et devient responsable de
  // l'étape suivante. Facultatif : sans désignation, tout le service concerné
  // est notifié (comportement historique).
  assignee_id: z.string().uuid().optional(),
  // Infographe en charge de la PRODUCTION de l'ouvrage, désigné au moment de
  // l'envoi en évaluation (→ Comité de lecture). OBLIGATOIRE à ce passage :
  // tant qu'aucun infographe n'est désigné (ici ou déjà sur le manuscrit), le
  // manuscrit ne part pas en évaluation (demande opérateur 29/10).
  infographe_id: z.string().uuid().nullable().optional(),
  // Étapes « à option » (Expertise, Réécriture, Projet) : décision explicite de
  // l'opérateur — « realise » (réaliser, avec les éléments renseignés) ou
  // « passe » (passer, motif obligatoire, autorisé seulement si l'étape est
  // déclarée facultative). Ignoré pour les étapes ordinaires.
  step_decision: z.enum(["realise", "passe"]).optional(),
  skip_reason: z.string().max(500).optional(),
  realization: z.record(z.union([z.string(), z.number()])).optional(),
});

// Étapes pilotées par un flux dédié plutôt que par cet endpoint générique :
// COMITE_LECTURE avance automatiquement quand tous les rapports de lecture
// sont remis (Ch. 7 §7.12) ; DECISION_EDITORIALE se prend via
// /editorial-decision (Ch. 8 §8.2).
const DEDICATED_FLOW_STEPS = new Set(["COMITE_LECTURE", "DECISION_EDITORIALE"]);

// Étapes à DOUBLE signature (deux personnes différentes) : l'opérateur de
// production habilité pose la 1re signature (pré-validation, l'ouvrage reste à
// l'étape) ; la Direction générale (« manuscripts:validation ») contre-valide
// (2e signature) et fait avancer l'ouvrage. Clé = code d'étape, valeur = droit
// de pré-validation de l'opérateur de production concerné.
//   BAT Final  → bat:saisie (service relecture/qualité ou infographe affecté)
//   Impression → printing:saisie (responsable impression / infographe)
const DOUBLE_VALIDATION_STEPS: Record<string, string> = {
  VALIDATION_BAT: "bat:saisie",
  IMPRESSION: "printing:saisie",
};

// Moteur de workflow générique (Ch. 4 §4.2, §4.5) : impossible de sauter une
// étape — on ne peut valider que l'étape où se trouve actuellement le
// manuscrit, ce qui garantit le séquencement par construction.
export default async function workflowRoutes(fastify: FastifyInstance) {
  fastify.post(
    "/api/v1/manuscripts/:id/steps/:step/validate",
    { preHandler: requireAuth },
    async (request, reply) => {
      const { id, step } = request.params as { id: string; step: string };
      const parsed = validateStepSchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return reply.code(400).send({ code: "validation_error", message: "Champs invalides.", details: parsed.error.issues });
      }

      const manuscript = await prisma.manuscript.findFirst({ where: { id, deletedAt: null } });
      if (!manuscript) {
        return reply.code(404).send({ code: "not_found", message: "Manuscrit introuvable." });
      }

      const targetStatus = await prisma.workflowStatus.findUnique({ where: { code: step } });
      if (!targetStatus) {
        return reply.code(404).send({ code: "not_found", message: `Étape inconnue : ${step}.` });
      }

      // PERMISSION — la validation d'étape exige « manuscripts:validation ».
      // EXCEPTION (demande opérateur 26–27/09/2026) : l'opérateur AFFECTÉ peut
      // CLÔTURER lui-même son étape — le CORRECTEUR sa correction, le MAQUETTISTE
      // sa mise en page (uniquement SON ouvrage, à SON étape). Aucune autre étape
      // n'est ouverte aux non-validateurs.
      if (!request.user!.permissions.has("manuscripts:validation")) {
        // BAT à DOUBLE validation : l'opérateur de production (infographe affecté,
        // ou porteur du droit « bat:saisie ») peut PRÉ-valider le BAT Final — la
        // 1re signature. La contre-validation (2e signature) exige, elle,
        // « manuscripts:validation » (Direction générale) : elle est contrôlée plus
        // bas, dans le bloc VALIDATION_BAT. On laisse donc passer ici l'opérateur
        // habilité à soumettre, sans lui ouvrir l'avancement pour autant.
        // Étapes à DOUBLE signature (BAT Final, Impression) : l'opérateur de
        // production habilité pose la 1re signature ; la contre-validation (2e
        // signature) reste à la Direction générale, contrôlée dans le bloc dédié.
        const preValPerm = DOUBLE_VALIDATION_STEPS[targetStatus.code];
        const canSubmitDouble =
          Boolean(preValPerm) &&
          (request.user!.permissions.has(preValPerm) ||
            (await isAssignedForStep(id, manuscript.statusId, request.user!.id, targetStatus.code)));
        const allowed =
          canSubmitDouble || (await canSelfCloseStep(id, manuscript.statusId, request.user!, targetStatus.code));
        if (!allowed) {
          void writeAuditLog({ userId: request.user!.id, action: "access_denied", entityType: "permission", entityId: "manuscripts:validation", newValues: { method: request.method, url: request.url }, ipAddress: request.ip }).catch(() => {});
          return reply.code(403).send({ code: "forbidden", message: "Action non autorisée : réservé à la direction éditoriale — ou au correcteur affecté, pour clôturer sa propre correction." });
        }
      }

      if (DEDICATED_FLOW_STEPS.has(targetStatus.code)) {
        return reply.code(409).send({
          code: "dedicated_flow_required",
          message:
            targetStatus.code === "COMITE_LECTURE"
              ? "Cette étape se termine automatiquement quand tous les rapports de lecture attendus sont remis."
              : "Cette étape se valide via la décision éditoriale (POST /manuscripts/{id}/editorial-decision).",
        });
      }

      if (manuscript.statusId !== targetStatus.id) {
        const currentStatus = await prisma.workflowStatus.findUnique({ where: { id: manuscript.statusId } });
        return reply.code(409).send({
          code: "step_out_of_order",
          message: `Le manuscrit est actuellement à l'étape « ${currentStatus?.label} », pas « ${targetStatus.label} ».`,
        });
      }

      // INTÉGRITÉ DU CIRCUIT ÉDITORIAL — BACKSTOP (demande opérateur) : un
      // manuscrit ne doit jamais PROGRESSER depuis la planification tant que le
      // rapport d'évaluation (comité de lecture) ET la décision éditoriale n'ont
      // pas été réellement rendus. Le verrou PRINCIPAL est posé sur la décision
      // elle-même (pas d'acceptation sans évaluation ; l'entrée en planification
      // passe par la décision) ; ce backstop rattrape les dossiers déjà arrivés
      // en planification sans ces pièces (données anciennes). Le back-catalogue
      // (importé hors circuit) n'est pas concerné.
      if (!manuscript.isBackCatalogue && targetStatus.code === "PLANIFICATION") {
        const [evaluationDone, decisionDone] = await Promise.all([
          prisma.evaluation.findFirst({ where: { assignment: { manuscriptId: id } }, select: { id: true } }),
          prisma.editorialDecision.findFirst({ where: { manuscriptId: id }, select: { id: true } }),
        ]);
        const manque: string[] = [];
        if (!evaluationDone) manque.push("le rapport d'évaluation du comité de lecture");
        if (!decisionDone) manque.push("la décision éditoriale");
        if (manque.length > 0) {
          return reply.code(409).send({
            code: "editorial_prerequisites_missing",
            message: `Étapes éditoriales incomplètes — impossible de poursuivre depuis la planification tant que manque : ${manque.join(" ; ")}.`,
          });
        }
      }

      const { observations, outcome, requires_rewrite, assignee_id, infographe_id, step_decision, skip_reason, realization } = parsed.data;
      const now = new Date();

      // Étapes « à option » (Expertise, Réécriture, Projet) : l'opérateur décide
      // ici de RÉALISER ou de PASSER l'étape. On prépare la trace à écrire sur
      // l'étape et on contrôle la cohérence AVANT toute validation.
      let realizationMode: "realise" | "passe" | null = null;
      let realizationSkipReason: string | null = null;
      let realizationDataToStore: Record<string, unknown> | null = null;
      if (isOptionalDecisionStep(targetStatus.code)) {
        const code = targetStatus.code as OptionalStepCode;
        const mode = await stepMode(code);
        // Par défaut : réaliser (l'opérateur ne peut passer que si autorisé).
        const decision = step_decision ?? "realise";
        if (decision === "passe") {
          if (mode === "obligatoire") {
            return reply.code(409).send({
              code: "step_mandatory",
              message: `L'étape « ${OPTIONAL_STEP_LABELS[code]} » est déclarée obligatoire : elle doit être réalisée (elle ne peut pas être passée). Un administrateur peut la rendre facultative dans les Paramètres.`,
            });
          }
          if (!skip_reason || skip_reason.trim() === "") {
            return reply.code(409).send({
              code: "skip_reason_required",
              message: `Pour passer l'étape « ${OPTIONAL_STEP_LABELS[code]} », indiquez le motif (il sera tracé au journal).`,
            });
          }
          realizationMode = "passe";
          realizationSkipReason = skip_reason.trim();
        } else {
          // Réaliser : les éléments attendus doivent être renseignés.
          const missing = missingRealizationFields(code, realization);
          if (missing.length > 0) {
            return reply.code(409).send({
              code: "realization_incomplete",
              message: `Étape « ${OPTIONAL_STEP_LABELS[code]} » à réaliser — renseignez avant de valider : ${missing.join(" ; ")}.`,
            });
          }
          realizationMode = "realise";
          realizationDataToStore = sanitizeRealizationData(code, realization);
        }
      }

      // Vérification administrative : la fiche de l'auteur doit être suffisamment
      // renseignée avant de transmettre au comité de lecture. Si des éléments
      // manquent, on refuse (409) en disant précisément lesquels — l'étape
      // suivante reste inaccessible tant que le dossier n'est pas complété.
      if (targetStatus.code === "VERIF_ADMIN") {
        const contributor = await prisma.workContributor.findFirst({ where: { manuscriptId: id, role: "author" }, include: { partner: true } });
        const p = contributor?.partner;
        const missing: string[] = [];
        if (!p || !(p.email || p.phone || p.whatsapp)) missing.push("un moyen de contact de l'auteur (e-mail, téléphone ou WhatsApp)");
        if (!p?.idType || !p?.idNumber) missing.push("la pièce d'identité de l'auteur (type et numéro)");
        if (manuscript.evaluationFeeChoice === "non_defini") missing.push("le choix des frais de dépôt pour évaluation (à payer / sans frais)");
        // Le fichier source doit être déposé : le comité de lecture ne peut pas
        // évaluer un manuscrit sans son fichier (demande opérateur 19/08/2026).
        const sourceDoc = await prisma.document.findFirst({
          where: { entityType: "manuscript", entityId: id, category: "manuscrit", title: "Manuscrit (source)", deletedAt: null },
          select: { versions: { select: { id: true }, take: 1 } },
        });
        if (!sourceDoc || sourceDoc.versions.length === 0) missing.push("le fichier source du manuscrit (à déposer à la réception)");
        if (missing.length > 0) {
          return reply.code(409).send({
            code: "dossier_incomplete",
            message: `Vérification administrative incomplète — complétez la fiche de l'auteur avant de passer au comité de lecture. Il manque : ${missing.join(" ; ")}.`,
          });
        }
      }

      // Décision opérateur D-010 (18/08/2026) : la contractualisation a été
      // déplacée APRÈS la validation du BAT. La production (planification,
      // correction, mise en page, ISBN, BAT) démarre donc désormais SANS contrat
      // d'édition actif — l'ancien verrou « pas de production sans contrat »
      // (Ch. 9 §9.12) est retiré en conséquence. Le contrat est signé une fois le
      // BAT validé par l'auteur, à l'étape Contractualisation, avant l'impression.

      // Audit éditorial, point n°2 : un manuscrit accepté SOUS CONDITIONS ne
      // peut pas entrer en production (mise en page). La correction est la
      // dernière étape éditoriale (obligatoire, franchie par tout manuscrit) :
      // on y bloque le passage tant que toutes les conditions posées par le
      // comité n'ont pas été LEVÉES par la direction éditoriale. Un dossier
      // accepté sous conditions mais sans condition listée (données anciennes)
      // n'est pas piégé : rien à lever, rien à bloquer.
      if (targetStatus.code === "CORRECTION") {
        const lastDecision = await prisma.editorialDecision.findFirst({ where: { manuscriptId: id }, orderBy: { decidedAt: "desc" } });
        if (lastDecision?.decision === "acceptation_conditions") {
          const remaining = await prisma.editorialAcceptanceCondition.findMany({
            where: { manuscriptId: id, deletedAt: null, liftedAt: null },
            orderBy: { createdAt: "asc" },
            select: { label: true },
          });
          if (remaining.length > 0) {
            return reply.code(409).send({
              code: "conditions_not_lifted",
              message: `Acceptation sous conditions : ${remaining.length} condition(s) non levée(s) — impossible d'entrer en production (mise en page) tant qu'elles ne sont pas levées : ${remaining.map((c) => c.label).join(" ; ")}.`,
              missing: remaining.map((c) => c.label),
            });
          }
        }
      }

      // Ch. 10 §10.7 : un point bloquant non levé empêche la validation de
      // l'étape de correction.
      if (targetStatus.code === "CORRECTION") {
        const blockingComment = await prisma.taskComment.findFirst({
          where: { isBlocking: true, resolvedAt: null, task: { manuscriptId: id, deletedAt: null } },
        });
        if (blockingComment) {
          return reply.code(409).send({
            code: "blocking_comment_unresolved",
            message: "Au moins un point bloquant du correcteur n'a pas été levé sur ce manuscrit.",
          });
        }
        // Correction en deux temps (demande opérateur 20/08/2026) : on ne passe
        // pas à la mise en page tant que le rapport de correction ET la version
        // finale intégrée (après 2e relecture) ne sont pas déposés.
        const missingPhases = await missingRequiredCorrectionPhases(id);
        // Clôture (demande opérateur 26/09/2026) : la COUVERTURE corrigée finale
        // (1ʳᵉ, dos, 4ᵉ) est exigée en plus du texte — rien ne part en mise en
        // page sans le texte ET la couverture finalisés.
        const missingAll = [...missingPhases, ...(await missingRequiredCoverPhases(id))];
        if (missingAll.length > 0) {
          return reply.code(409).send({
            code: "correction_cycle_incomplete",
            message: `Correction incomplète — déposez, dans le cycle de correction, avant de poursuivre : ${missingAll.join(" ; ")}.`,
          });
        }
      }

      // Ch. 11 : la mise en page ne peut démarrer avant qu'une fiche technique
      // de fabrication (même partielle) n'ait été ouverte pour l'ouvrage.
      if (targetStatus.code === "MISE_EN_PAGE") {
        const specs = await prisma.productionSpecs.findUnique({ where: { manuscriptId: id } });
        if (!specs) {
          return reply.code(409).send({
            code: "production_specs_missing",
            message: "Aucune fiche technique de fabrication n'a été ouverte pour ce manuscrit.",
          });
        }
      }

      // Ch. 11/12 : Maquette et Infographie avancent en parallèle mais
      // convergent à cette étape (fiche technique complète, dos à jour,
      // couverture conforme et pourvue de ses droits).
      if (targetStatus.code === "INFOGRAPHIE") {
        const missing = await checkMaquetteInfographieConvergence(id);
        if (missing.length > 0) {
          // Message EXPLICITE (charte §5 « jamais une erreur est survenue ») : on
          // dit précisément ce qui manque, en clair, pour que l'infographe sache
          // quoi compléter — sinon le bouton « Valider » semble sans effet.
          const LABELS: Record<string, string> = {
            fiche_technique_incomplete: "la fiche technique de fabrication est incomplète (format, nombre de pages, papier intérieur, papier couverture, reliure)",
            dos_a_recalculer: "le dos doit être recalculé (épaisseur à mettre à jour)",
            couverture_non_conforme_ou_sans_droits: "la 1re de couverture doit être déposée comme IMAGE (JPEG/PNG) via « Déposer la couverture », avec l'origine de ses droits — le dépôt d'un PDF en livrable ne suffit pas",
          };
          const details = missing.map((m) => LABELS[m] ?? m).join(" ; ");
          return reply.code(409).send({
            code: "maquette_infographie_incomplete",
            message: `Impossible de valider l'infographie — à compléter avant de poursuivre : ${details}.`,
            missing,
          });
        }
      }

      // Ch. 13 §13.9 : contrôle de complétude bloquant (ISBN, dépôt légal,
      // métadonnées, classification) avant de libérer l'ouvrage vers le BAT.
      // Correction d'ordre du Lot 1 : cf. docs/JOURNAL_TECHNIQUE.md.
      if (targetStatus.code === "ATTRIBUTION_REFERENCES") {
        const completeness = await computeIsbnCompleteness(id);
        if (!completeness.complete) {
          return reply.code(409).send({
            code: "isbn_completeness_incomplete",
            message: "La liste de contrôle ISBN/dépôt légal/métadonnées n'est pas complète.",
            missing: completeness.missing,
          });
        }
      }

      // Ch. 14 §14.6 : la signature électronique du BAT est l'acte qui
      // autorise le passage à l'impression — cette étape ne fait que
      // constater qu'un BAT signé existe pour le cycle courant.
      //
      // BAT à DOUBLE VALIDATION (demande opérateur 03/10/2026) : le BAT Final
      // autorise l'impression, c'est l'étape la plus sensible. On exige DEUX
      // signatures de deux personnes différentes :
      //   1) PRÉ-VALIDATION — l'opérateur de production (infographe affecté, ou
      //      porteur de « bat:saisie ») soumet le BAT. L'ouvrage NE PROGRESSE PAS :
      //      il reste à l'étape, en attente de contre-validation. La Direction
      //      générale est notifiée.
      //   2) CONTRE-VALIDATION — la Direction générale (« manuscripts:validation »),
      //      qui ne peut PAS être la même personne que le pré-validateur, consulte
      //      puis contre-valide. C'est seulement là que l'ouvrage passe à
      //      l'impression.
      // Le bon à tirer signé par l'auteur (BatRecord « signed ») reste un
      // prérequis des DEUX actes.
      if (targetStatus.code === "VALIDATION_BAT") {
        const latestBat = await prisma.batRecord.findFirst({ where: { manuscriptId: id }, orderBy: { cycleNumber: "desc" } });
        if (!latestBat || latestBat.status !== "signed") {
          return reply.code(409).send({
            code: "bat_not_signed",
            message: "Le BAT n'est pas signé : impossible de valider cette étape.",
          });
        }

        const batStep = await prisma.manuscriptStep.findUnique({
          where: { manuscriptId_statusId: { manuscriptId: id, statusId: targetStatus.id } },
          select: { preValidatedAt: true, preValidatedBy: true },
        });
        const hasFinalAuthority = request.user!.permissions.has("manuscripts:validation");

        // DOUBLE VALIDATION ASSOUPLIE POUR LA DIRECTION GÉNÉRALE (demande
        // opérateur 12/11/2026) : la DG EST l'autorité de contre-validation.
        //   • Quand c'est la DG (« manuscripts:validation ») qui valide → UNE
        //     seule signature suffit, l'ouvrage passe à l'impression directement.
        //   • Quand c'est un opérateur de production / magasinier / DAF → 1re
        //     signature (pré-validation), puis contre-validation par la DG.
        if (!hasFinalAuthority) {
          if (!batStep?.preValidatedAt) {
            // 1re signature — PRÉ-VALIDATION. On trace le pré-validateur, on NOTIFIE
            // la Direction générale, on NE FAIT PAS avancer l'ouvrage.
            await prisma.manuscriptStep.upsert({
              where: { manuscriptId_statusId: { manuscriptId: id, statusId: targetStatus.id } },
              update: { preValidatedAt: now, preValidatedBy: request.user!.id, observations, actualStart: now },
              create: { manuscriptId: id, statusId: targetStatus.id, preValidatedAt: now, preValidatedBy: request.user!.id, actualStart: now, observations },
            });
            await notifyRole({
              roleCode: "DIR_GENERAL",
              type: "autre",
              priority: "high",
              title: `BAT à contre-valider — ${manuscript.manuscriptNumber}`,
              body: `${request.user!.username} a validé le BAT Final de « ${manuscript.title} ». Votre contre-validation est requise pour autoriser l'impression.`,
              entityType: "manuscript",
              entityId: id,
            });
            await writeAuditLog({
              userId: request.user!.id,
              action: "validate",
              entityType: "manuscript",
              entityId: id,
              oldValues: { statusCode: targetStatus.code },
              newValues: { preValidated: true, advanced: false, observations },
              ipAddress: request.ip,
            });
            return reply.send({
              advanced: false,
              pending_counter_validation: true,
              message: "BAT validé — en attente de la contre-validation de la Direction générale pour autoriser l'impression.",
            });
          }
          // Déjà pré-validé par un non-DG : seule la Direction générale contre-valide.
          void writeAuditLog({ userId: request.user!.id, action: "access_denied", entityType: "permission", entityId: "manuscripts:validation", newValues: { reason: "bat_counter_validation", method: request.method, url: request.url }, ipAddress: request.ip }).catch(() => {});
          return reply.code(403).send({
            code: "forbidden",
            message: "Le BAT est déjà pré-validé : seule la Direction générale peut le contre-valider pour autoriser l'impression.",
          });
        }
        // Direction générale : signature unique — l'avancement normal se poursuit
        // (le bloc transactionnel plus bas fait passer l'ouvrage à l'impression et
        // renseigne validatedAt), qu'une pré-validation d'un non-DG ait eu lieu ou non.
      }

      // Ch. 15 §15.4 : l'impression proprement dite suppose un bon de
      // commande au moins transmis à l'imprimeur.
      if (targetStatus.code === "IMPRESSION") {
        const activeOrder = await prisma.purchaseOrder.findFirst({
          where: { quote: { manuscriptId: id }, status: { in: ["sent", "in_production", "completed"] } },
        });
        if (!activeOrder) {
          return reply.code(409).send({
            code: "purchase_order_not_sent",
            message: "Aucun bon de commande transmis à l'imprimeur pour ce manuscrit.",
          });
        }

        // DOUBLE validation (même principe que le BAT Final, demande opérateur
        // 15/10) : 1re signature = opérateur d'impression / infographe
        // (« printing:saisie ») ; 2e signature = Direction générale
        // (« manuscripts:validation »), signataire obligatoirement différent.
        const impStep = await prisma.manuscriptStep.findUnique({
          where: { manuscriptId_statusId: { manuscriptId: id, statusId: targetStatus.id } },
          select: { preValidatedAt: true, preValidatedBy: true },
        });
        const hasFinalAuthority = request.user!.permissions.has("manuscripts:validation");

        // DOUBLE VALIDATION ASSOUPLIE POUR LA DIRECTION GÉNÉRALE (demande
        // opérateur 12/11/2026) : la DG EST l'autorité de contre-validation.
        //   • DG (« manuscripts:validation ») → UNE seule signature, l'impression
        //     est autorisée directement ;
        //   • opérateur impression / magasinier / DAF → 1re signature
        //     (pré-validation), puis contre-validation par la DG.
        if (!hasFinalAuthority) {
          if (!impStep?.preValidatedAt) {
            // 1re signature — PRÉ-VALIDATION. On trace le pré-validateur, on NOTIFIE
            // la Direction générale, on NE FAIT PAS avancer l'ouvrage.
            await prisma.manuscriptStep.upsert({
              where: { manuscriptId_statusId: { manuscriptId: id, statusId: targetStatus.id } },
              update: { preValidatedAt: now, preValidatedBy: request.user!.id, observations, actualStart: now },
              create: { manuscriptId: id, statusId: targetStatus.id, preValidatedAt: now, preValidatedBy: request.user!.id, actualStart: now, observations },
            });
            await notifyRole({
              roleCode: "DIR_GENERAL",
              type: "autre",
              priority: "high",
              title: `Impression à contre-valider — ${manuscript.manuscriptNumber}`,
              body: `${request.user!.username} a validé le lancement de l'impression de « ${manuscript.title} ». Votre contre-validation est requise pour autoriser l'impression.`,
              entityType: "manuscript",
              entityId: id,
            });
            await writeAuditLog({
              userId: request.user!.id,
              action: "validate",
              entityType: "manuscript",
              entityId: id,
              oldValues: { statusCode: targetStatus.code },
              newValues: { preValidated: true, advanced: false, observations },
              ipAddress: request.ip,
            });
            return reply.send({
              advanced: false,
              pending_counter_validation: true,
              message: "Impression validée — en attente de la contre-validation de la Direction générale pour autoriser l'impression.",
            });
          }
          // Déjà pré-validé par un non-DG : seule la Direction générale contre-valide.
          void writeAuditLog({ userId: request.user!.id, action: "access_denied", entityType: "permission", entityId: "manuscripts:validation", newValues: { reason: "impression_counter_validation", method: request.method, url: request.url }, ipAddress: request.ip }).catch(() => {});
          return reply.code(403).send({
            code: "forbidden",
            message: "L'impression est déjà pré-validée : seule la Direction générale peut la contre-valider pour autoriser l'impression.",
          });
        }
        // Direction générale : signature unique — l'avancement normal se poursuit
        // (le bloc transactionnel plus bas fait passer l'ouvrage à l'étape suivante
        // et renseigne validatedAt), qu'une pré-validation d'un non-DG ait eu lieu ou non.
      }

      // Contractualisation (circuit D-010 : BAT Final → Contractualisation →
      // Impression). Étape « chez le DG » (demande opérateur 16/10) :
      //   • le CLIC FINAL est réservé à la Direction générale — la préparation
      //     peut être déléguée (RH, Éditorial, DAF), mais pas ce clic ;
      //   • rien ne part à l'impression tant que le CONTRAT signé des deux
      //     parties (scan) n'est pas déposé dans la rubrique Contrat.
      if (targetStatus.code === CONTRACTUALISATION_CODE) {
        if (!isDirectionGenerale(request.user!)) {
          void writeAuditLog({ userId: request.user!.id, action: "access_denied", entityType: "permission", entityId: "contractualisation:final", newValues: { reason: "final_click_reserved_dg", method: request.method, url: request.url }, ipAddress: request.ip }).catch(() => {});
          return reply.code(403).send({
            code: "forbidden",
            message: "La validation de la contractualisation est réservée à la Direction générale (clic final). La préparation du contrat peut être déléguée, mais pas cette validation.",
          });
        }
        const signedContract = await prisma.contract.findFirst({
          where: { manuscriptId: id, deletedAt: null, documents: { some: { kind: "signed_scan", deletedAt: null } } },
          select: { id: true },
        });
        if (!signedContract) {
          return reply.code(409).send({
            code: "contract_signed_scan_required",
            message: "Déposez d'abord le contrat signé des deux parties (scan) dans la rubrique Contrat de la fiche avant de valider la contractualisation.",
          });
        }
      }

      // Étape « Réception et mise en stock » (D-056, Ch. 14 §14.7 / Ch. 16 §16.4) :
      // regroupe réception → contrôle qualité → entrée en stock. On ne la clôt
      // (vers Commercialisation) que lorsque LES DEUX conditions sont réunies :
      //   (a) au moins une réception a reçu un verdict qualité acceptable, ET
      //   (b) les exemplaires CONFORMES ont été effectivement entrés en stock
      //       (mouvement production_in). Le non-conforme reste isolé, jamais en
      //       stock commercial.
      if (targetStatus.code === "CONTROLE_QUALITE_IMPRESSION") {
        // Rattachement des réceptions : via le bon de commande OU directement à
        // l'ouvrage (réception sans bon, D-061).
        const receiptWhere = { OR: [{ po: { quote: { manuscriptId: id } } }, { manuscriptId: id }] };
        const acceptedReceipt = await prisma.goodsReceipt.findFirst({
          where: { qcVerdict: { in: ["conform", "with_reserves"] }, ...receiptWhere },
        });
        if (!acceptedReceipt) {
          return reply.code(409).send({
            code: "no_accepted_receipt",
            message: "Aucune réception d'exemplaires n'a reçu de verdict de contrôle qualité acceptable.",
          });
        }
        if (manuscript.economicModel === "compte_auteur") {
          // Compte d'auteur (D-064) : pas d'entrée en stock — on exige la REMISE
          // des exemplaires conformes à l'auteur.
          const handed = await prisma.goodsReceipt.findFirst({ where: { authorHandoverAt: { not: null }, ...receiptWhere } });
          if (!handed) {
            return reply.code(409).send({
              code: "no_author_handover",
              message: "Compte d'auteur : les exemplaires conformes n'ont pas encore été remis à l'auteur.",
            });
          }
        } else {
          const printIsbn = await prisma.isbn.findFirst({ where: { manuscriptId: id, format: "print" } });
          const entryMovement = printIsbn
            ? await prisma.stockMovement.findFirst({ where: { isbnId: printIsbn.id, type: "production_in" } })
            : null;
          if (!entryMovement) {
            return reply.code(409).send({
              code: "no_stock_entry",
              message: "Les exemplaires conformes n'ont pas encore été entrés en stock.",
            });
          }
        }
      }

      // Ch. 16 §16.4 — garde-fou conservé pour un ouvrage encore à l'ancienne
      // étape « Entrée en stock » (retirée du circuit actif depuis D-056) :
      // l'entrée en stock ne se valide qu'après un mouvement production_in.
      if (targetStatus.code === "ENTREE_STOCK") {
        const printIsbn = await prisma.isbn.findFirst({ where: { manuscriptId: id, format: "print" } });
        const entryMovement = printIsbn
          ? await prisma.stockMovement.findFirst({ where: { isbnId: printIsbn.id, type: "production_in" } })
          : null;
        if (!entryMovement) {
          return reply.code(409).send({
            code: "no_stock_entry",
            message: "Aucun exemplaire n'a encore été réceptionné en stock pour cet ouvrage.",
          });
        }
      }

      // Ch. 17 §17.2 : la mise en vente suppose une fiche commerciale
      // minimale (prix public défini).
      if (targetStatus.code === "COMMERCIALISATION") {
        const printIsbn = await prisma.isbn.findFirst({ where: { manuscriptId: id, format: "print" } });
        const price = printIsbn ? await prisma.priceList.findFirst({ where: { isbnId: printIsbn.id } }) : null;
        if (!price) {
          return reply.code(409).send({
            code: "price_missing",
            message: "Aucun prix public n'a été défini pour cet ouvrage.",
          });
        }
      }

      // Ch. 17 §17.5 : la première commande ou vente enregistrée matérialise
      // le passage effectif à la commercialisation.
      if (targetStatus.code === "VENTE_LIVRAISON") {
        const printIsbn = await prisma.isbn.findFirst({ where: { manuscriptId: id, format: "print" } });
        const [order, posSale] = printIsbn
          ? await Promise.all([
              prisma.salesOrder.findFirst({ where: { lines: { some: { isbnId: printIsbn.id } }, status: { not: "cancelled" } } }),
              prisma.posSale.findFirst({ where: { isbnId: printIsbn.id } }),
            ])
          : [null, null];
        if (!order && !posSale) {
          return reply.code(409).send({
            code: "no_sale_recorded",
            message: "Aucune commande ou vente n'a encore été enregistrée pour cet ouvrage.",
          });
        }
      }

      // Ch. 4 §4.3 : la réécriture est déclenchée par la correction ou
      // l'expertise — le responsable de l'étape pose le drapeau ici.
      let manuscriptForNextStep = manuscript;
      if (["CORRECTION", "EXPERTISE"].includes(targetStatus.code) && requires_rewrite !== undefined) {
        manuscriptForNextStep = await prisma.manuscript.update({
          where: { id },
          data: { requiresRewrite: requires_rewrite },
        });
      }

      if (outcome === "incomplet") {
        await prisma.manuscriptStep.upsert({
          where: { manuscriptId_statusId: { manuscriptId: id, statusId: targetStatus.id } },
          update: { observations, actualEnd: now },
          create: { manuscriptId: id, statusId: targetStatus.id, actualStart: now, actualEnd: now, observations },
        });
        if (manuscript.ownerId) {
          const notif = {
            type: "autre" as const,
            priority: "high" as const,
            title: "Dossier incomplet",
            body: `Le manuscrit ${manuscript.manuscriptNumber} a un dossier incomplet à l'étape « ${targetStatus.label} ».`,
            entityType: "manuscript",
            entityId: id,
          };
          await prisma.notification.create({ data: { userId: manuscript.ownerId, ...notif } });
          // Alerte écran + push téléphone (app fermée), pas seulement la cloche.
          deliverRealtimeAndPush([manuscript.ownerId], notif);
        }
        return reply.send({ advanced: false, message: "Dossier incomplet : passage à l'étape suivante bloqué." });
      }

      // Verrou « livrable de sortie » (paramétrable) : les étapes qui produisent
      // un fichier pour l'étape suivante ne se valident pas tant que ce fichier
      // n'est pas déposé — pour qu'un manuscrit n'arrive jamais « les mains vides ».
      // Une étape « à option » PASSÉE ne produit pas de livrable : on n'exige
      // alors pas de fichier (le motif du passage suffit).
      if (realizationMode !== "passe" && (await isDeliverableRequired(targetStatus.code))) {
        if (!(await hasStepDeliverable(id, targetStatus.code))) {
          return reply.code(409).send({
            code: "deliverable_missing",
            message: `Livrable manquant — déposez « ${DELIVERABLE_LABELS[targetStatus.code] ?? "le livrable de l'étape"} » avant de passer à l'étape suivante.`,
          });
        }
      }

      // Planification : les DEUX dépôts VC1 sont obligatoires (demande opérateur
      // 11/09/2026) — le manuscrit à corriger ET le fichier des couvertures —
      // avant de passer à l'étape suivante. Une étape « passée » en est dispensée.
      if (realizationMode !== "passe" && targetStatus.code === "PLANIFICATION") {
        const missing = (await vc1State(id)).filter((s) => !s.has_file).map((s) => s.label);
        if (missing.length > 0) {
          return reply.code(409).send({
            code: "vc1_missing",
            message: `Fichiers manquants à la planification — déposez « ${missing.join(" » et « ")} » avant de passer à l'étape suivante.`,
          });
        }
        // L'aperçu (PDF officiel) du planning doit avoir été généré/téléchargé au
        // moins une fois avant de quitter l'étape (demande opérateur 11/09/2026).
        const plan = await prisma.projectPlan.findFirst({ where: { manuscriptId: id, deletedAt: null }, select: { pdfGeneratedAt: true } });
        if (!plan?.pdfGeneratedAt) {
          return reply.code(409).send({
            code: "plan_not_generated",
            message: "Aperçu du planning non téléchargé — ouvrez « Aperçu / Imprimer / PDF » et téléchargez le PDF du planning avant de passer à l'étape suivante.",
          });
        }
      }

      const nextStatus = await findNextApplicableStatus(targetStatus.stepOrder, manuscriptForNextStep);

      // Affectation nominative pour l'étape suivante : on vérifie, AVANT de
      // valider, que la personne désignée peut bien recevoir ce dossier — elle
      // doit être active et rattachée au service de l'étape suivante (ex. on ne
      // confie la mise en page qu'à un maquettiste). Le comité de lecture garde
      // son propre mode de répartition (plusieurs relecteurs, évaluations).
      if (assignee_id) {
        if (!nextStatus) {
          return reply.code(409).send({ code: "no_next_step", message: "Ce manuscrit n'a pas d'étape suivante : aucune affectation possible." });
        }
        if (nextStatus.code === "COMITE_LECTURE") {
          return reply.code(409).send({ code: "dedicated_flow_required", message: "Le comité de lecture se répartit via l'affectation des relecteurs (page Comité de lecture)." });
        }
        const roleFilter = assigneeRoleFilter(nextStatus);
        const assignee = await prisma.user.findFirst({
          where: { id: assignee_id, status: "active", ...(roleFilter ? { userRoles: roleFilter } : {}) },
          select: { id: true },
        });
        if (!assignee) {
          return reply.code(400).send({ code: "invalid_assignee", message: `La personne choisie n'est pas habilitée pour l'étape « ${nextStatus.label} » ou n'est plus active.` });
        }
      }

      // INFOGRAPHE OBLIGATOIRE — DEUX VERROUS (demande opérateur 29/10 puis 23/12) :
      //  (1) envoi en ÉVALUATION (→ Comité de lecture) ;
      //  (2) entrée en CORRECTION éditoriale — car des ouvrages arrivaient en
      //      correction SANS infographe désigné (données/parcours antérieurs au
      //      1er verrou le contournaient). On ne laisse plus un ouvrage entrer en
      //      correction tant que l'infographe de production n'est pas désigné.
      // Dans les deux cas : on accepte la désignation ici (champ « infographe » de
      // l'écran), ou on exige qu'elle existe déjà sur le manuscrit (coverIntegratorId) ;
      // sinon le passage est refusé avec un message explicite.
      const INFOGRAPHE_REQUIRED_NEXT = new Set(["COMITE_LECTURE", "CORRECTION"]);
      let setInfographeId: string | null = null;
      if (nextStatus && INFOGRAPHE_REQUIRED_NEXT.has(nextStatus.code)) {
        if (infographe_id) {
          const info = await prisma.user.findFirst({
            where: { id: infographe_id, status: "active", deletedAt: null, userRoles: { some: { revokedAt: null, role: { department: { code: "INFOG" } } } } },
            select: { id: true },
          });
          if (!info) {
            return reply.code(400).send({ code: "invalid_infographe", message: "L'infographe choisi n'est pas un membre actif du département Infographie." });
          }
          setInfographeId = info.id;
        }
        const effectiveInfographe = setInfographeId ?? manuscript.coverIntegratorId;
        if (!effectiveInfographe) {
          const dest = nextStatus.code === "CORRECTION" ? "en correction" : "en évaluation";
          return reply.code(400).send({
            code: "infographe_required",
            message: `Désignez l'infographe qui traitera l'ouvrage en production avant de l'envoyer ${dest}.`,
          });
        }
      }

      // « MÊME AGENT SUR TOUTE LA PRODUCTION » (demande opérateur 03/10) :
      // l'infographe désigné à l'intégration des corrections de couverture
      // (coverIntegratorId) devient le PROPRIÉTAIRE DE PRODUCTION et suit/exécute
      // les étapes graphiques jusqu'à l'attribution des références. Quand aucune
      // affectation explicite n'est faite, on l'auto-affecte comme responsable de
      // l'étape suivante. Le BAT et l'impression restent au pôle dédié (contre-
      // validés par le DG) : on NE propage PAS au-delà de l'attribution des références.
      const PROD_OWNER_STEPS = ["MISE_EN_PAGE", "INFOGRAPHIE", "ATTRIBUTION_REFERENCES"];
      let autoOwnerId: string | null = null;
      if (!assignee_id && nextStatus && PROD_OWNER_STEPS.includes(nextStatus.code) && manuscript.coverIntegratorId) {
        const owner = await prisma.user.findFirst({ where: { id: manuscript.coverIntegratorId, status: "active" }, select: { id: true } });
        autoOwnerId = owner?.id ?? null;
      }
      const effectiveAssigneeId = assignee_id ?? autoOwnerId;

      // Notifications à pousser sur l'écran + le téléphone (app fermée) APRÈS le
      // commit : les lignes in-app sont créées dans la transaction, mais le push
      // (temps réel + web push) ne part qu'une fois la transaction réellement
      // validée, pour ne pas alerter sur une opération qui pourrait échouer.
      const pushAfterCommit: { userIds: string[]; input: { type: "affectation"; priority: "medium"; title: string; body: string; entityType: string; entityId: string } }[] = [];

      await prisma.$transaction(async (tx) => {
        await tx.manuscriptStep.upsert({
          where: { manuscriptId_statusId: { manuscriptId: id, statusId: targetStatus.id } },
          update: {
            validationBy: request.user!.id,
            validatedAt: now,
            observations,
            actualEnd: now,
            ...(realizationMode ? { realizationMode, skipReason: realizationSkipReason, realizationData: (realizationDataToStore ?? undefined) as never } : {}),
          },
          create: {
            manuscriptId: id,
            statusId: targetStatus.id,
            validationBy: request.user!.id,
            validatedAt: now,
            actualStart: now,
            actualEnd: now,
            observations,
            ...(realizationMode ? { realizationMode, skipReason: realizationSkipReason, realizationData: (realizationDataToStore ?? undefined) as never } : {}),
          },
        });

        if (nextStatus) {
          await tx.manuscript.update({ where: { id }, data: { statusId: nextStatus.id, updatedBy: request.user!.id, ...(setInfographeId ? { coverIntegratorId: setInfographeId } : {}) } });
          await tx.stepTransition.create({
            data: {
              manuscriptId: id,
              fromStatusCode: targetStatus.code,
              toStatusCode: nextStatus.code,
              fromDepartmentId: targetStatus.departmentId,
              toDepartmentId: nextStatus.departmentId,
              responsibleId: request.user!.id,
              observations,
            },
          });

          if (effectiveAssigneeId && nextStatus.code !== "COMITE_LECTURE") {
            // Affectation nominative (explicite OU propriétaire de production
            // auto-affecté) : la personne devient responsable de l'étape suivante
            // et est notifiée personnellement.
            await tx.manuscriptStep.upsert({
              where: { manuscriptId_statusId: { manuscriptId: id, statusId: nextStatus.id } },
              update: { responsibleId: effectiveAssigneeId, plannedStart: now },
              create: { manuscriptId: id, statusId: nextStatus.id, responsibleId: effectiveAssigneeId, plannedStart: now },
            });
            const assignNotif = {
              type: "affectation" as const,
              priority: "medium" as const,
              title: `Dossier confié — ${nextStatus.label}`,
              body: `Le manuscrit ${manuscript.manuscriptNumber} vous est confié pour l'étape « ${nextStatus.label} ».`,
              entityType: "manuscript",
              entityId: id,
            };
            await tx.notification.create({ data: { userId: effectiveAssigneeId, ...assignNotif } });
            pushAfterCommit.push({ userIds: [effectiveAssigneeId], input: assignNotif });
          } else if (nextStatus.departmentId) {
            const departmentUsers = await tx.user.findMany({
              where: { userRoles: { some: { revokedAt: null, role: { departmentId: nextStatus.departmentId } } }, status: "active" },
            });
            // Le comité de lecture fonctionne par AFFECTATION : un relecteur ne
            // voit dans « Mes lectures » que les manuscrits qui lui sont
            // personnellement confiés. À l'arrivée au comité, aucun relecteur
            // n'est encore désigné : le manuscrit est « à répartir » (page
            // Comité de lecture), pas « à lire ». On adapte donc le message pour
            // cette étape — sinon l'opérateur cherche en vain le manuscrit dans
            // « Mes lectures » alors qu'il est en attente d'affectation.
            const isCommittee = nextStatus.code === "COMITE_LECTURE";
            const title = isCommittee ? "Manuscrit à répartir au comité de lecture" : "Nouveau dossier à traiter";
            const body = isCommittee
              ? `Le manuscrit ${manuscript.manuscriptNumber} est arrivé au comité de lecture : ouvrez « Comité de lecture » pour affecter un ou plusieurs relecteurs (il n'apparaît dans « Mes lectures » qu'une fois qu'il vous est confié).`
              : `Le manuscrit ${manuscript.manuscriptNumber} arrive à l'étape « ${nextStatus.label} ».`;
            const deptNotif = { type: "affectation" as const, priority: "medium" as const, title, body, entityType: "manuscript", entityId: id };
            for (const departmentUser of departmentUsers) {
              await tx.notification.create({ data: { userId: departmentUser.id, ...deptNotif } });
            }
            pushAfterCommit.push({ userIds: departmentUsers.map((u) => u.id), input: deptNotif });
          }
        }
      });

      // La transaction est validée : on allume maintenant l'écran et le téléphone
      // des personnes concernées (temps réel + web push), comme pour toute alerte.
      for (const p of pushAfterCommit) deliverRealtimeAndPush(p.userIds, p.input);

      // OUVERTURE DU CYCLE DE CORRECTION (demande opérateur 01/10/2026) : dès que
      // l'ouvrage ENTRE en correction, on ouvre (si besoin) son cycle éditorial —
      // la référence COR-AAAA-NNN existe ainsi avant le premier dépôt.
      if (nextStatus?.code === "CORRECTION") {
        await ensureOpenCorrectionCycle(id, { userId: request.user!.id, userRole: request.user!.roles[0] ?? null });
      }

      // ENTRÉE EN CONTRACTUALISATION (circuit D-010 : BAT Final → Contractualisation
      // → Impression). Le dossier est « chez le DG » : on le prévient explicitement
      // que l'ouvrage est passé à SON NIVEAU pour la contractualisation (établir le
      // contrat, le faire signer, déposer le scan signé des deux parties) — et non
      // « pour autoriser l'impression ». La diffusion au service juridique
      // (notification de département) reste par ailleurs assurée plus haut.
      if (nextStatus?.code === CONTRACTUALISATION_CODE) {
        await notifyRole({
          roleCode: "DIR_GENERAL",
          type: "validation",
          priority: "high",
          title: `Dossier à contractualiser — ${manuscript.manuscriptNumber}`,
          body: `Le BAT de « ${manuscript.title} » est contre-validé : le dossier est passé à votre niveau pour la CONTRACTUALISATION. Établissez le contrat, faites-le signer et déposez le scan signé des deux parties (rubrique Contrat de la fiche). Vous pouvez aussi déléguer la préparation (Éditorial, RH ou DAF). L'impression ne démarrera qu'une fois la contractualisation validée.`,
          entityType: "manuscript",
          entityId: id,
        });
      }

      // CLÔTURE DU CYCLE DE CORRECTION (demande opérateur 01/10/2026) : valider
      // l'étape Correction clôt le cycle éditorial actif de l'ouvrage — statut
      // TERMINÉE, date/heure, qui a clôturé, dernière version corrigée (VCF) et
      // observations historisées. Un nouveau cycle (#2…) pourra être ouvert si
      // l'ouvrage repasse un jour en correction.
      if (targetStatus.code === "CORRECTION") {
        const state = await correctionCycleState(id);
        const finalVersionId = state.find((p) => p.key === "integration_finale")?.version_id ?? null;
        await closeCorrectionCycle(id, {
          userId: request.user!.id,
          userRole: request.user!.roles[0] ?? null,
          finalVersionId,
          closureNote: observations ?? null,
          stepStatus: targetStatus.code,
        });
      }

      // CLÔTURE PAR L'OPÉRATEUR AFFECTÉ (demande opérateur 26–27/09/2026) : quand
      // c'est l'affecté — et non la Direction — qui clôture, les responsables sont
      // notifiés automatiquement de la clôture et du passage à l'étape suivante.
      //   • Correction (par le correcteur) → Directeur éditorial.
      //   • Mise en page (par le maquettiste) → Directeur éditorial + Responsable
      //     production/impression.
      //   • Infographie (par l'infographe) → Directeur éditorial + Responsable
      //     production/impression.
      if (nextStatus && SELF_CLOSE_STEPS.has(targetStatus.code) && !request.user!.permissions.has("manuscripts:validation")) {
        const SELF_CLOSE_NOTIFY: Record<string, { label: string; roles: string[] }> = {
          CORRECTION: { label: "Correction", roles: ["DIR_EDITORIAL"] },
          MISE_EN_PAGE: { label: "Mise en page", roles: ["DIR_EDITORIAL", "RESP_IMPRESSION"] },
          INFOGRAPHIE: { label: "Infographie", roles: ["DIR_EDITORIAL", "RESP_IMPRESSION"] },
          ATTRIBUTION_REFERENCES: { label: "Attribution des références", roles: ["DIR_EDITORIAL"] },
        };
        const cfg = SELF_CLOSE_NOTIFY[targetStatus.code];
        if (cfg) {
          for (const roleCode of cfg.roles) {
            await notifyRole({
              roleCode,
              type: "autre",
              priority: "high",
              title: `${cfg.label} clôturée — ${manuscript.manuscriptNumber}`,
              body: `${request.user!.username} a clôturé la ${cfg.label.toLowerCase()} de « ${manuscript.title} » : l'ouvrage passe en « ${nextStatus.label} ».`,
              entityType: "manuscript",
              entityId: id,
            });
          }
        }
      }

      await writeAuditLog({
        userId: request.user!.id,
        action: "validate",
        entityType: "manuscript",
        entityId: id,
        oldValues: { statusCode: targetStatus.code },
        newValues: {
          statusCode: nextStatus?.code ?? null,
          observations,
          ...(realizationMode ? { realizationMode, skipReason: realizationSkipReason } : {}),
        },
        ipAddress: request.ip,
      });

      return reply.send({ advanced: true, status: nextStatus?.code ?? null, realization_mode: realizationMode });
    },
  );

  // ─────────────────────────────────────────────────────────────────────────
  // CONTRACTUALISATION « chez le DG » (demande opérateur 16/10)
  // ─────────────────────────────────────────────────────────────────────────

  const delegateSchema = z.object({ assignee_id: z.string().uuid(), note: z.string().max(500).optional() });

  // Résumé « contrat + droits d'auteur » d'un dossier, pour l'écran DG.
  async function contractSummary(manuscriptId: string) {
    const contract = await prisma.contract.findFirst({
      where: { manuscriptId, deletedAt: null },
      orderBy: { createdAt: "desc" },
      include: { royaltyTerms: true, documents: { where: { kind: "signed_scan", deletedAt: null }, select: { id: true } } },
    });
    if (!contract) return null;
    const terms = contract.royaltyTerms;
    return {
      id: contract.id,
      contract_number: contract.contractNumber,
      type: contract.type,
      status: contract.status,
      has_signed_scan: contract.documents.length > 0,
      royalty: terms
        ? { base: terms.base, tiers: terms.tiers, advance_amount: terms.advanceAmount, author_free_copies: terms.authorFreeCopies }
        : (contract.financialTerms ?? null),
    };
  }

  // Le DG (clic final) DÉLÈGUE la PRÉPARATION de la contractualisation d'un
  // dossier à l'Éditorial, aux RH ou au DAF. Le délégué prépare le contrat (de
  // CE dossier uniquement) ; le DG garde la validation finale.
  fastify.post(
    "/api/v1/manuscripts/:id/contractualisation/delegate",
    { preHandler: requirePermission("manuscripts", "validation") },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      if (!isDirectionGenerale(request.user!)) {
        return reply.code(403).send({ code: "forbidden", message: "Seule la Direction générale peut déléguer la contractualisation." });
      }
      const parsed = delegateSchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return reply.code(400).send({ code: "validation_error", message: "Champs invalides.", details: parsed.error.issues });
      }
      const manuscript = await prisma.manuscript.findFirst({ where: { id, deletedAt: null }, include: { status: true } });
      if (!manuscript) return reply.code(404).send({ code: "not_found", message: "Manuscrit introuvable." });
      if (manuscript.status.code !== CONTRACTUALISATION_CODE) {
        return reply.code(409).send({ code: "not_at_contractualisation", message: "Ce dossier n'est pas à l'étape Contractualisation." });
      }
      const delegate = await prisma.user.findFirst({
        where: { id: parsed.data.assignee_id, status: "active" },
        include: { userRoles: { where: { revokedAt: null }, include: { role: true } } },
      });
      if (!delegate) return reply.code(404).send({ code: "not_found", message: "Personne à déléguer introuvable ou inactive." });
      const delegateRoles = delegate.userRoles.map((ur) => ur.role.code);
      if (!delegateRoles.some((r) => (CONTRACTUALISATION_DELEGATE_ROLES as readonly string[]).includes(r))) {
        return reply.code(409).send({
          code: "role_not_delegable",
          message: "La contractualisation ne peut être déléguée qu'à la Direction éditoriale, aux RH ou au Responsable administratif et financier (DAF).",
        });
      }
      const statusId = (await getContractualisationStatusId())!;
      await prisma.manuscriptStep.upsert({
        where: { manuscriptId_statusId: { manuscriptId: id, statusId } },
        update: { responsibleId: delegate.id },
        create: { manuscriptId: id, statusId, responsibleId: delegate.id, plannedStart: new Date() },
      });
      const delegNotif = {
        type: "affectation" as const,
        priority: "high" as const,
        title: `Contractualisation déléguée — ${manuscript.manuscriptNumber}`,
        body: `La Direction générale vous confie la PRÉPARATION de la contractualisation de « ${manuscript.title} » : établissez le contrat, faites-le signer et déposez le scan signé des deux parties (rubrique Contrat de la fiche). La validation finale reste au DG.`,
        entityType: "manuscript",
        entityId: id,
      };
      await prisma.notification.create({ data: { userId: delegate.id, ...delegNotif } });
      deliverRealtimeAndPush([delegate.id], delegNotif);
      await writeAuditLog({
        userId: request.user!.id,
        action: "update",
        entityType: "manuscript",
        entityId: id,
        newValues: { contractualisation_delegate: delegate.id, reason: "delegation" },
        ipAddress: request.ip,
      });
      return reply.send({ delegated_to: delegate.id });
    },
  );

  // Retrait de la délégation (le DG reprend la main).
  fastify.delete(
    "/api/v1/manuscripts/:id/contractualisation/delegate",
    { preHandler: requirePermission("manuscripts", "validation") },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      if (!isDirectionGenerale(request.user!)) {
        return reply.code(403).send({ code: "forbidden", message: "Seule la Direction générale peut retirer la délégation." });
      }
      const statusId = await getContractualisationStatusId();
      if (statusId) {
        await prisma.manuscriptStep.updateMany({
          where: { manuscriptId: id, statusId },
          data: { responsibleId: null },
        });
      }
      await writeAuditLog({ userId: request.user!.id, action: "update", entityType: "manuscript", entityId: id, newValues: { contractualisation_delegate: null, reason: "delegation_revoked" }, ipAddress: request.ip });
      return reply.send({ delegated_to: null });
    },
  );

  // Candidats à la délégation de contractualisation : utilisateurs actifs
  // portant un rôle délégable (Éditorial, RH, DAF). Réservé au DG.
  fastify.get(
    "/api/v1/contractualisation/delegate-candidates",
    { preHandler: requirePermission("manuscripts", "validation") },
    async (request, reply) => {
      if (!isDirectionGenerale(request.user!)) {
        return reply.code(403).send({ code: "forbidden", message: "Réservé à la Direction générale." });
      }
      const users = await prisma.user.findMany({
        where: {
          status: "active",
          userRoles: { some: { revokedAt: null, role: { code: { in: [...CONTRACTUALISATION_DELEGATE_ROLES] } } } },
        },
        select: { id: true, username: true, userRoles: { where: { revokedAt: null }, select: { role: { select: { code: true, label: true } } } } },
        orderBy: { username: "asc" },
      });
      const items = users.map((u) => ({
        id: u.id,
        name: u.username,
        roles: u.userRoles
          .map((ur) => ur.role)
          .filter((r) => (CONTRACTUALISATION_DELEGATE_ROLES as readonly string[]).includes(r.code))
          .map((r) => r.label),
      }));
      return reply.send({ items });
    },
  );

  // Écran DG « Dossiers à contractualiser » : les ouvrages à l'étape
  // Contractualisation, avec pour chacun le contrat + les droits d'auteur et le
  // délégué éventuel. Le DG voit tout ; un délégué ne voit que SES dossiers.
  fastify.get(
    "/api/v1/contractualisation/inbox",
    { preHandler: requireAuth },
    async (request, reply) => {
      const statusId = await getContractualisationStatusId();
      if (!statusId) return reply.send({ items: [] });
      const isDg = isDirectionGenerale(request.user!);
      const manuscripts = await prisma.manuscript.findMany({
        where: { deletedAt: null, statusId },
        orderBy: { updatedAt: "desc" },
        select: { id: true, manuscriptNumber: true, title: true },
      });
      const items = [] as unknown[];
      for (const m of manuscripts) {
        const delegateId = await contractualisationDelegateId(m.id);
        if (!isDg && delegateId !== request.user!.id) continue; // un délégué ne voit que ses dossiers
        const delegate = delegateId ? await prisma.user.findUnique({ where: { id: delegateId }, select: { id: true, username: true } }) : null;
        items.push({
          manuscript_id: m.id,
          manuscript_number: m.manuscriptNumber,
          title: m.title,
          delegate: delegate ? { id: delegate.id, name: delegate.username } : null,
          contract: await contractSummary(m.id),
        });
      }
      if (!isDg && items.length === 0) {
        // Ni DG, ni délégué d'aucun dossier : accès refusé proprement.
        const anyDelegation = await prisma.manuscriptStep.findFirst({ where: { statusId, responsibleId: request.user!.id }, select: { id: true } });
        if (!anyDelegation) {
          return reply.code(403).send({ code: "forbidden", message: "Écran réservé à la Direction générale et aux personnes à qui une contractualisation est déléguée." });
        }
      }
      return reply.send({ items, is_direction: isDg, delegate_roles: CONTRACTUALISATION_DELEGATE_ROLES });
    },
  );

  // Écran « Mes corrections » — infos de CLÔTURE de la correction, accessibles au
  // CORRECTEUR (droit « tasks »). Donne l'étape suivante (mise en page), les
  // maquettistes destinataires possibles, et l'état des fichiers exigés (texte
  // VCF + couverture finale) pour savoir si l'on peut clôturer. Lecture seule.
  fastify.get(
    "/api/v1/manuscripts/:id/correction/close-info",
    { preHandler: requirePermission("tasks", "consultation") },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const manuscript = await prisma.manuscript.findFirst({ where: { id, deletedAt: null }, select: { id: true, statusId: true } });
      if (!manuscript) return reply.code(404).send({ code: "not_found", message: "Manuscrit introuvable." });
      const current = await prisma.workflowStatus.findUnique({ where: { id: manuscript.statusId } });
      const atCorrection = current?.code === "CORRECTION";
      const nextStatus = current ? await findNextApplicableStatus(current.stepOrder, manuscript as unknown as Manuscript) : null;
      const roleFilter = nextStatus ? assigneeRoleFilter(nextStatus) : null;
      let maquettistes: { id: string; username: string; role: string | null }[] = [];
      if (atCorrection && nextStatus && roleFilter) {
        const users = await prisma.user.findMany({
          where: { status: "active", userRoles: roleFilter },
          select: { id: true, username: true, userRoles: { where: { revokedAt: null }, select: { role: { select: { label: true, departmentId: true } } } } },
          orderBy: { username: "asc" },
        });
        maquettistes = users.map((u) => ({ id: u.id, username: u.username, role: u.userRoles.find((r) => r.role.departmentId === nextStatus.departmentId)?.role.label ?? u.userRoles[0]?.role.label ?? null }));
      }
      const textMissing = atCorrection ? await missingRequiredCorrectionPhases(id) : [];
      // Cycle couverture désormais obligatoire : « incomplet » tant qu'une phase
      // couverture requise manque (et plus seulement la couverture finale).
      const coverMissingList = atCorrection ? await missingRequiredCoverPhases(id) : [];
      const coverMissing = coverMissingList.length > 0;
      return reply.send({
        at_correction: atCorrection,
        next_step: nextStatus ? { code: nextStatus.code, label: nextStatus.label } : null,
        maquettistes,
        text_missing: textMissing,
        cover_missing: coverMissing,
        cover_missing_list: coverMissingList,
        ready: atCorrection && textMissing.length === 0 && !coverMissing,
      });
    },
  );

  // Candidats à l'affectation nominative de l'étape SUIVANTE : les personnes
  // actives du service de la prochaine étape (ex. les maquettistes pour la mise
  // en page, les infographes pour l'infographie, les correcteurs pour la
  // correction). Sert au sélecteur « Transmettre à… » lors de la validation.
  // Renvoie une liste vide quand l'affectation nominative ne s'applique pas
  // (dernière étape, service non défini, ou comité de lecture — répartition
  // dédiée via l'affectation des relecteurs).
  fastify.get(
    "/api/v1/manuscripts/:id/next-assignees",
    { preHandler: requirePermission("manuscripts", "consultation") },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const manuscript = await prisma.manuscript.findFirst({ where: { id, deletedAt: null } });
      if (!manuscript) return reply.code(404).send({ code: "not_found", message: "Manuscrit introuvable." });
      const current = await prisma.workflowStatus.findUnique({ where: { id: manuscript.statusId } });
      if (!current) return reply.send({ next_step: null, assignees: [] });
      const nextStatus = await findNextApplicableStatus(current.stepOrder, manuscript);
      const roleFilter = nextStatus && nextStatus.code !== "COMITE_LECTURE" ? assigneeRoleFilter(nextStatus) : null;
      if (!nextStatus || !roleFilter) {
        return reply.send({ next_step: nextStatus ? { code: nextStatus.code, label: nextStatus.label } : null, assignees: [] });
      }
      const users = await prisma.user.findMany({
        where: { status: "active", userRoles: roleFilter },
        select: { id: true, username: true, userRoles: { where: { revokedAt: null }, select: { role: { select: { label: true, departmentId: true } } } } },
        orderBy: { username: "asc" },
      });
      const meId = request.user!.id;
      const assignees = users
        .map((u) => ({
          id: u.id,
          username: u.username,
          role: u.userRoles.find((r) => r.role.departmentId === nextStatus.departmentId)?.role.label ?? u.userRoles[0]?.role.label ?? null,
          // TOUS les rôles actifs (D-140) : une même personne peut cumuler
          // (ex. « Directeur général · Responsable juridique ») — l'écran les
          // affiche tous pour qu'on sache à quel titre elle reçoit le dossier.
          roles: [...new Set(u.userRoles.map((r) => r.role.label))],
          is_me: u.id === meId,
        }))
        // « Moi-même » en tête de liste (le DG peut s'attribuer l'étape).
        .sort((a, b) => Number(b.is_me) - Number(a.is_me));
      return reply.send({ next_step: { code: nextStatus.code, label: nextStatus.label }, assignees });
    },
  );

  // Candidats + responsable actuel de l'ÉTAPE COURANTE : sert à CHOISIR ou
  // CHANGER la personne affectée à l'étape en cours (ex. attribuer la Correction
  // éditoriale à tel correcteur, ou corriger une affectation erronée). Le
  // sélecteur ne propose que les personnes du SERVICE de l'étape courante — un
  // infographe ne peut donc jamais être proposé pour la correction.
  fastify.get(
    "/api/v1/manuscripts/:id/current-step-assignees",
    { preHandler: requirePermission("manuscripts", "consultation") },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const manuscript = await prisma.manuscript.findFirst({ where: { id, deletedAt: null }, select: { id: true, statusId: true } });
      if (!manuscript) return reply.code(404).send({ code: "not_found", message: "Manuscrit introuvable." });
      const current = await prisma.workflowStatus.findUnique({ where: { id: manuscript.statusId } });
      if (!current) return reply.send({ step: null, has_department: false, current_assignee: null, assignees: [] });
      const step = await prisma.manuscriptStep.findUnique({
        where: { manuscriptId_statusId: { manuscriptId: id, statusId: manuscript.statusId } },
        select: { responsible: { select: { id: true, username: true } } },
      });
      const roleFilter = assigneeRoleFilter(current);
      let assignees: { id: string; username: string; role: string | null }[] = [];
      if (roleFilter) {
        const users = await prisma.user.findMany({
          where: { status: "active", userRoles: roleFilter },
          select: { id: true, username: true, userRoles: { where: { revokedAt: null }, select: { role: { select: { label: true, departmentId: true } } } } },
          orderBy: { username: "asc" },
        });
        assignees = users.map((u) => ({ id: u.id, username: u.username, role: u.userRoles.find((r) => r.role.departmentId === current.departmentId)?.role.label ?? u.userRoles[0]?.role.label ?? null }));
      }
      return reply.send({
        step: { code: current.code, label: current.label },
        has_department: !!roleFilter,
        current_assignee: step?.responsible ? { id: step.responsible.id, username: step.responsible.username } : null,
        assignees,
      });
    },
  );

  // État de la DOUBLE validation du BAT Final (demande opérateur 03/10/2026) :
  // dit à l'écran si la 1re signature (pré-validation de l'infographe) est posée,
  // par qui, et ce que l'utilisateur courant peut faire — pré-valider (soumettre)
  // ou contre-valider (autorité Direction générale, signataire différent).
  fastify.get(
    "/api/v1/manuscripts/:id/bat-validation-state",
    // Visible à qui peut consulter l'ouvrage, valider les étapes (Direction
    // générale contre-validatrice) ou consulter/soumettre le BAT (infographe).
    {
      preHandler: requireAnyPermission([
        { module: "manuscripts", action: "consultation" },
        { module: "manuscripts", action: "validation" },
        { module: "bat", action: "consultation" },
        { module: "bat", action: "saisie" },
        { module: "printing", action: "consultation" },
        { module: "printing", action: "saisie" },
      ]),
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const manuscript = await prisma.manuscript.findFirst({ where: { id, deletedAt: null }, select: { id: true, statusId: true } });
      if (!manuscript) return reply.code(404).send({ code: "not_found", message: "Manuscrit introuvable." });
      const current = await prisma.workflowStatus.findUnique({ where: { id: manuscript.statusId } });
      // Généralisé aux étapes à double signature (BAT Final ET Impression).
      const preValPerm = current ? DOUBLE_VALIDATION_STEPS[current.code] : undefined;
      const atDouble = Boolean(preValPerm);
      const step = atDouble
        ? await prisma.manuscriptStep.findUnique({
            where: { manuscriptId_statusId: { manuscriptId: id, statusId: manuscript.statusId } },
            select: { preValidatedAt: true, preValidatedBy: true, responsibleId: true },
          })
        : null;
      const preValidator = step?.preValidatedBy
        ? await prisma.user.findUnique({ where: { id: step.preValidatedBy }, select: { id: true, username: true } })
        : null;
      const hasFinalAuthority = request.user!.permissions.has("manuscripts:validation");
      const preValidated = Boolean(step?.preValidatedAt);
      const isAssigned = atDouble && current ? await isAssignedForStep(id, manuscript.statusId, request.user!.id, current.code) : false;
      const canSubmit = (preValPerm ? request.user!.permissions.has(preValPerm) : false) || isAssigned;

      // État du BON À TIRER (print-ready) à l'étape BAT Final : fichier final
      // (intérieur + couverture) déposé, liste de contrôle cochée, bon à tirer
      // signé — ce qui est requis AVANT la 1re signature (demande opérateur 15/10).
      let bat: {
        bat_ready: boolean; bat_has_interior: boolean; bat_has_cover: boolean;
        bat_checklist_total: number; bat_checklist_blocking_remaining: number; bat_signed: boolean;
        bat_convergence_missing: string[]; bat_can_open: boolean; bat_open: boolean;
      } | null = null;
      if (current?.code === "VALIDATION_BAT") {
        const latestBat = await prisma.batRecord.findFirst({
          where: { manuscriptId: id },
          orderBy: { cycleNumber: "desc" },
          select: { status: true, interiorVersionId: true, coverVersionId: true, checklist: { select: { items: { select: { isBlocking: true, checkedAt: true, notApplicable: true } } } } },
        });
        const items = latestBat?.checklist?.items ?? [];
        const blockingRemaining = items.filter((i) => i.isBlocking && !i.checkedAt && !i.notApplicable).length;
        const signed = latestBat?.status === "signed";
        // Un bon à tirer est-il déjà ouvert ? (un BAT actif existe, non annulé)
        const batOpen = Boolean(latestBat && latestBat.status !== "cancelled");
        // Convergence AMONT : ce qui doit être prêt AVANT d'ouvrir le bon à tirer.
        const convergenceMissing = batOpen ? [] : await checkBatConvergence(id);
        bat = {
          bat_has_interior: Boolean(latestBat?.interiorVersionId),
          bat_has_cover: Boolean(latestBat?.coverVersionId),
          bat_checklist_total: items.length,
          bat_checklist_blocking_remaining: blockingRemaining,
          bat_signed: signed,
          // Prêt pour la 1re signature = bon à tirer signé (qui suppose déjà fichiers
          // déposés + points bloquants cochés, contrôlés à la signature du BAT).
          bat_ready: signed,
          bat_convergence_missing: convergenceMissing,
          bat_can_open: convergenceMissing.length === 0,
          bat_open: batOpen,
        };
      }

      return reply.send({
        at_bat: atDouble, // conservé pour compatibilité : « à une étape à double signature »
        step_code: current?.code ?? null,
        pre_validated: preValidated,
        pre_validated_at: step?.preValidatedAt ?? null,
        pre_validator: preValidator ? { id: preValidator.id, username: preValidator.username } : null,
        // Ce que l'utilisateur courant peut faire maintenant :
        //   • can_pre_validate : poser la validation sur une étape non encore
        //     signée — l'opérateur habilité (1re signature) OU la DG (signature
        //     unique, voir single_signature) ;
        //   • single_signature : la DG valide en UNE seule signature (demande
        //     opérateur 12/11) — pas d'attente de contre-validation ;
        //   • can_counter_validate : la DG contre-signe la pré-validation d'un non-DG.
        can_pre_validate: atDouble && !preValidated && (canSubmit || hasFinalAuthority),
        single_signature: atDouble && !preValidated && hasFinalAuthority,
        can_counter_validate: atDouble && preValidated && hasFinalAuthority && step?.preValidatedBy !== request.user!.id,
        is_pre_validator: Boolean(step?.preValidatedBy && step.preValidatedBy === request.user!.id),
        ...(bat ?? {}),
      });
    },
  );

  // REFUS DE LA CONTRE-VALIDATION du BAT Final (demande opérateur 20/12/2026,
  // D-140). Avant, la Direction générale n'avait que « Contre-valider » ou
  // « Revenir à l'étape précédente » : rien pour dire « ce BAT ne va pas, on le
  // reprend ». Ici, la DG refuse AVEC un motif obligatoire :
  //   • la 1re signature (pré-validation) est retirée — l'ouvrage reste au BAT
  //     Final, il n'avance pas ;
  //   • le bon à tirer signé est annulé (statut « cancelled », jamais supprimé)
  //     pour que l'infographe puisse en rouvrir un avec les bons fichiers ;
  //   • l'infographe qui avait signé est prévenu avec le motif ; tout est tracé.
  fastify.post(
    "/api/v1/manuscripts/:id/bat-counter-validation/refuse",
    { preHandler: requirePermission("manuscripts", "validation") },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const parsed = z.object({ reason: z.string().trim().min(5).max(1000) }).safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ code: "validation_error", message: "Indiquez le motif du refus (au moins 5 caractères) : l'infographe doit savoir quoi corriger." });
      }
      const reason = parsed.data.reason;
      const manuscript = await prisma.manuscript.findFirst({
        where: { id, deletedAt: null },
        select: { id: true, title: true, manuscriptNumber: true, statusId: true, status: { select: { code: true } } },
      });
      if (!manuscript) return reply.code(404).send({ code: "not_found", message: "Manuscrit introuvable." });
      if (manuscript.status?.code !== "VALIDATION_BAT") {
        return reply.code(409).send({ code: "invalid_step", message: "Le refus de contre-validation ne s'applique qu'à l'étape BAT Final." });
      }
      const step = await prisma.manuscriptStep.findUnique({
        where: { manuscriptId_statusId: { manuscriptId: id, statusId: manuscript.statusId } },
        select: { preValidatedAt: true, preValidatedBy: true },
      });
      if (!step?.preValidatedAt || !step.preValidatedBy) {
        return reply.code(409).send({ code: "not_pre_validated", message: "Aucune 1re signature à refuser : le BAT n'a pas encore été validé par l'infographie." });
      }
      if (step.preValidatedBy === request.user!.id) {
        return reply.code(409).send({ code: "same_signatory", message: "Vous avez posé la 1re signature : le refus revient à la Direction générale." });
      }
      const preValidatorId = step.preValidatedBy;
      const latestBat = await prisma.batRecord.findFirst({
        where: { manuscriptId: id },
        orderBy: { cycleNumber: "desc" },
        select: { id: true, status: true, cycleNumber: true },
      });

      await prisma.$transaction(async (tx) => {
        await tx.manuscriptStep.update({
          where: { manuscriptId_statusId: { manuscriptId: id, statusId: manuscript.statusId } },
          data: { preValidatedAt: null, preValidatedBy: null },
        });
        if (latestBat && latestBat.status === "signed") {
          await tx.batRecord.update({ where: { id: latestBat.id }, data: { status: "cancelled" } });
        }
      });

      await writeAuditLog({
        userId: request.user!.id,
        action: "update",
        entityType: "manuscript",
        entityId: id,
        oldValues: { preValidatedBy: preValidatorId, batStatus: latestBat?.status ?? null },
        newValues: { counterValidation: "refused", reason, batCancelled: latestBat?.status === "signed" ? latestBat.id : null },
        ipAddress: request.ip,
      });

      await notifyUsers({
        userIds: [preValidatorId],
        type: "validation",
        priority: "high",
        title: `BAT refusé par la Direction générale — ${manuscript.manuscriptNumber}`,
        body: `La Direction générale n'a pas contre-validé le BAT de « ${manuscript.title} ». Motif : ${reason}. Votre 1re signature est retirée${latestBat?.status === "signed" ? " et le bon à tirer signé est annulé" : ""} : corrigez, ouvrez un nouveau bon à tirer, faites-le signer, puis signez à nouveau.`,
        entityType: "manuscript",
        entityId: id,
      });

      return reply.send({
        refused: true,
        bat_cancelled: latestBat?.status === "signed",
        message: "BAT refusé : l'infographe est prévenu avec votre motif. L'ouvrage reste à l'étape BAT Final.",
      });
    },
  );

  // (Ré)affecte le responsable de l'ÉTAPE COURANTE — ex. choisir/changer le
  // correcteur pendant la Correction éditoriale. Validé côté serveur : la
  // personne doit appartenir au SERVICE de l'étape (sinon 400). Tracé + notifié.
  fastify.patch(
    "/api/v1/manuscripts/:id/current-step/assignee",
    { preHandler: requirePermission("manuscripts", "validation") },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const parsed = z.object({ assignee_id: z.string().uuid() }).safeParse(request.body);
      if (!parsed.success) return reply.code(400).send({ code: "validation_error", message: "Choisissez une personne à qui confier l'étape." });
      const manuscript = await prisma.manuscript.findFirst({ where: { id, deletedAt: null }, select: { id: true, statusId: true, title: true, manuscriptNumber: true } });
      if (!manuscript) return reply.code(404).send({ code: "not_found", message: "Manuscrit introuvable." });
      const current = await prisma.workflowStatus.findUnique({ where: { id: manuscript.statusId } });
      const roleFilter = current ? assigneeRoleFilter(current) : null;
      if (!current || !roleFilter) {
        return reply.code(409).send({ code: "no_named_assignment", message: "Cette étape ne se confie pas nominativement à une personne." });
      }
      const assignee = await prisma.user.findFirst({
        where: { id: parsed.data.assignee_id, status: "active", userRoles: roleFilter },
        select: { id: true },
      });
      if (!assignee) {
        return reply.code(400).send({ code: "invalid_assignee", message: `La personne choisie n'est pas habilitée pour l'étape « ${current.label} » ou n'est plus active.` });
      }
      await prisma.manuscriptStep.upsert({
        where: { manuscriptId_statusId: { manuscriptId: id, statusId: current.id } },
        update: { responsibleId: parsed.data.assignee_id },
        create: { manuscriptId: id, statusId: current.id, responsibleId: parsed.data.assignee_id },
      });
      await writeAuditLog({ userId: request.user!.id, action: "update", entityType: "manuscript_step", entityId: id, newValues: { step: current.code, assigned_to: parsed.data.assignee_id }, ipAddress: request.ip });
      await notifyUsers({
        userIds: [parsed.data.assignee_id],
        type: "affectation",
        priority: "high",
        title: `Manuscrit à traiter — ${current.label}`,
        body: `Le manuscrit « ${manuscript.title} » (${manuscript.manuscriptNumber}) vous est confié pour l'étape « ${current.label} ».`,
        entityType: "manuscript",
        entityId: id,
      }).catch(() => undefined);
      return reply.send({ ok: true });
    },
  );

  // « Mes dossiers à traiter » : les manuscrits dont l'ÉTAPE COURANTE m'est
  // personnellement confiée (responsable = moi et étape non encore validée).
  // Accessible à tout utilisateur connecté — chacun ne voit QUE ses propres
  // dossiers (un correcteur/maquettiste/infographe n'a pas forcément le droit
  // large « manuscripts:consultation »). Équivalent de « Mes lectures » pour le
  // reste de la chaîne.
  fastify.get("/api/v1/my-dossiers", { preHandler: requireAuth }, async (request, reply) => {
    const me = request.user!.id;
    const steps = await prisma.manuscriptStep.findMany({
      where: { responsibleId: me, validatedAt: null, manuscript: { deletedAt: null } },
      include: {
        status: { select: { code: true, label: true } },
        manuscript: { select: { id: true, manuscriptNumber: true, title: true, statusId: true } },
      },
      orderBy: [{ plannedStart: "asc" }, { createdAt: "asc" }],
    });
    // On ne garde que les étapes où le manuscrit se trouve ENCORE (l'étape
    // courante) : une étape déjà dépassée n'est plus « à traiter ».
    const rows = steps
      .filter((s) => s.manuscript.statusId === s.statusId)
      .map((s) => ({
        manuscript_id: s.manuscript.id,
        manuscript_number: s.manuscript.manuscriptNumber,
        title: s.manuscript.title,
        step_code: s.status.code,
        step_label: s.status.label,
        since: (s.plannedStart ?? s.createdAt).toISOString(),
      }));
    return reply.send(rows);
  });

  // « Mes travaux de production » (demande opérateur 01/10) — ESPACE UNIQUE du
  // pôle Production : regroupe, pour l'utilisateur connecté, les ouvrages dont
  // une étape DE PRODUCTION lui est confiée, classés par état, avec la tâche
  // active et une progression. Ne crée aucune logique parallèle : on lit les
  // étapes du workflow existant (manuscript_steps) et on réutilise les contrôles
  // de pré-requis (convergence, complétude ISBN) pour détecter « en attente ».
  // Construit le tableau « travaux de production » POUR UN utilisateur donné (le
  // viewer). Réutilisé TEL QUEL par l'écran personnel (viewer = moi) ET par la vue
  // de SUPERVISION du DG (appelée pour chaque infographe), afin que le DG voie
  // EXACTEMENT ce que chaque infographe voit — aucune logique parallèle.
  async function ownProductionWork(viewer: EffectiveUser) {
    const me = viewer.id;
    // Segment « production » du workflow (vraies étapes, dans l'ordre). Sert à la
    // progression X/N et à ne montrer ici que les travaux de production.
    const SEGMENT = ["MISE_EN_PAGE", "INFOGRAPHIE", "ATTRIBUTION_REFERENCES", "VALIDATION_BAT", "IMPRESSION", "CONTROLE_QUALITE_IMPRESSION"];
    const total = SEGMENT.length;

    // Étapes de production ACTIVES qui me sont confiées (étape courante, non validée).
    const activeSteps = await prisma.manuscriptStep.findMany({
      where: { responsibleId: me, validatedAt: null, status: { code: { in: SEGMENT } }, manuscript: { deletedAt: null } },
      include: {
        status: { select: { code: true, label: true } },
        manuscript: { select: { id: true, manuscriptNumber: true, title: true, statusId: true } },
      },
      orderBy: [{ plannedStart: "asc" }, { createdAt: "asc" }],
    });
    const active = activeSteps.filter((s) => s.manuscript.statusId === s.statusId);

    // Étapes de production que j'ai VALIDÉES récemment (bac « Terminés »).
    const doneSteps = await prisma.manuscriptStep.findMany({
      where: { validationBy: me, validatedAt: { not: null }, status: { code: { in: SEGMENT } }, manuscript: { deletedAt: null } },
      include: {
        status: { select: { code: true, label: true } },
        manuscript: { select: { id: true, manuscriptNumber: true, title: true } },
      },
      orderBy: { validatedAt: "desc" },
      // Plafond large : le tableau récapitulatif « Mes travaux de production »
      // compte les étapes livrées par étape — on ne veut pas sous-compter.
      take: 500,
    });

    // Progression : nombre d'étapes du segment déjà VALIDÉES pour chaque ouvrage.
    const manuscriptIds = [...new Set([...active.map((s) => s.manuscript.id), ...doneSteps.map((s) => s.manuscript.id)])];
    const validatedBySegment = manuscriptIds.length
      ? await prisma.manuscriptStep.groupBy({
          by: ["manuscriptId"],
          where: { manuscriptId: { in: manuscriptIds }, validatedAt: { not: null }, status: { code: { in: SEGMENT } } },
          _count: { _all: true },
        })
      : [];
    const doneCountById = new Map(validatedBySegment.map((g) => [g.manuscriptId, g._count._all]));
    const progressionFor = (manuscriptId: string) => ({ done: doneCountById.get(manuscriptId) ?? 0, total });

    // « En attente » : l'étape m'est confiée mais ne peut pas être validée car un
    // pré-requis manque (document/convergence/complétude) — on réutilise les
    // contrôles exacts du workflow pour que le motif soit fiable et explicite.
    const BLOCK_LABELS: Record<string, string> = {
      fiche_technique_incomplete: "fiche technique de fabrication incomplète",
      dos_a_recalculer: "dos à recalculer",
      couverture_non_conforme_ou_sans_droits: "1re de couverture (image + droits) à finaliser",
    };
    async function blockReason(stepCode: string, manuscriptId: string): Promise<string | null> {
      if (stepCode === "INFOGRAPHIE") {
        const missing = await checkMaquetteInfographieConvergence(manuscriptId);
        if (missing.length > 0) return missing.map((m) => BLOCK_LABELS[m] ?? m).join(" ; ");
      }
      if (stepCode === "ATTRIBUTION_REFERENCES") {
        const c = await computeIsbnCompleteness(manuscriptId);
        if (!c.complete) return "référencement ISBN / dépôt légal incomplet";
      }
      return null;
    }

    const activeRows = await Promise.all(
      active.map(async (s) => {
        const started = Boolean(s.actualStart);
        const reason = await blockReason(s.status.code, s.manuscript.id);
        const bucket = reason ? "en_attente" : started ? "en_cours" : "a_traiter";
        return {
          kind: "step" as const,
          manuscript_id: s.manuscript.id,
          manuscript_number: s.manuscript.manuscriptNumber,
          title: s.manuscript.title,
          step_code: s.status.code,
          step_label: s.status.label,
          bucket,
          started,
          blocked_reason: reason,
          detail: null as string | null,
          locked: false as boolean,
          open_target: "manuscript" as "manuscript" | "integration" | "contrats" | "stock",
          progression: progressionFor(s.manuscript.id),
          since: (s.plannedStart ?? s.createdAt).toISOString() as string | null,
        };
      }),
    );

    // INTÉGRATION DE CORRECTION (couverture) — travail de l'infographe/maquettiste
    // (demande opérateur 02/10) : inclus ici pour un point d'entrée unique. On
    // réutilise « Mes intégrations de correction » (branche couverture, actives).
    // Intégrations de couverture ACTIVES (non closes). La règle « uniquement si le
    // correcteur a transmis un rapport de couverture » est déjà appliquée dans
    // myCorrectionIntegrations (branche couverture), donc pas de filtre en doublon.
    const coverIntegrations = (await myCorrectionIntegrations(me)).filter((i) => i.branch === "couverture");
    const integrations = coverIntegrations.filter((i) => !i.closed_at);
    const integrationRows = integrations.map((i) => {
      const restant = i.counts.a_integrer + i.counts.a_revoir;
      const done = Math.max(0, i.counts.total - restant);
      const detail = i.counts.total === 0
        ? "couverture à intégrer (retours du correcteur)"
        : restant > 0
          ? `${restant} correction(s) de couverture à intégrer`
          : i.can_close
            ? "prêt à clore (couverture finale déposée)"
            : "déposer la couverture corrigée finale";
      // Actif = en cours, sauf s'il ne reste qu'à déposer le fichier final (à traiter).
      const bucket = restant === 0 && !i.can_close ? "a_traiter" : "en_cours";
      return {
        kind: "integration" as const,
        manuscript_id: i.id,
        manuscript_number: i.manuscript_number,
        title: i.title,
        step_code: "INTEGRATION_COUVERTURE",
        step_label: "Intégration de correction (couverture)",
        bucket,
        started: true,
        blocked_reason: null as string | null,
        detail,
        progression: { done, total: i.counts.total },
        since: null as string | null,
      };
    });

    // Anti-doublon (demande opérateur 04/12, D-099) : un ouvrage qui a une
    // intégration de couverture OUVERTE ne doit PAS apparaître aussi comme actif à
    // une étape principale (ex. Infographie). Tant que l'intégration n'est pas
    // close, il figure UNIQUEMENT dans « Mes intégrations & corrections ».
    const openIntegrationIds = new Set(integrations.map((i) => i.id));

    // Intégrations de couverture CLOSES → « Livré » de l'étape Intégrations (pour
    // que Total = En cours + Livrés, et que le clic montre les titres livrés).
    const closedIntegrationRows = coverIntegrations
      .filter((i) => i.closed_at && !openIntegrationIds.has(i.id))
      .map((i) => ({
        kind: "integration" as const,
        manuscript_id: i.id,
        manuscript_number: i.manuscript_number,
        title: i.title,
        step_code: "INTEGRATION_COUVERTURE",
        step_label: "Intégration de correction (couverture)",
        bucket: "termine" as const,
        started: true,
        blocked_reason: null as string | null,
        detail: "couverture intégrée" as string | null,
        progression: { done: i.counts.total, total: i.counts.total },
        since: i.closed_at,
      }));

    // « Livrés » PAR ÉTAPE (correctif 15/12/2026) : chaque étape du segment que J'AI
    // validée compte, afin qu'une étape AMONT (ex. Maquette / Mise en page) ne soit
    // pas « avalée » par l'étape la plus avancée de l'ouvrage — avant, on ne gardait
    // que la DERNIÈRE étape franchie par ouvrage, donc Maquette restait à 0 pour tout
    // livre passé ensuite à l'Infographie/aux Références. Désormais un ouvrage figure
    // en « livré » à CHAQUE étape qu'il a franchie (dédup par ouvrage × étape), même
    // s'il est encore actif plus loin.
    const seenDoneStep = new Set<string>();
    const doneRows = doneSteps
      .filter((s) => { const k = `${s.manuscript.id}:${s.status.code}`; if (seenDoneStep.has(k)) return false; seenDoneStep.add(k); return true; })
      .map((s) => ({
        kind: "step" as const,
        manuscript_id: s.manuscript.id,
        manuscript_number: s.manuscript.manuscriptNumber,
        title: s.manuscript.title,
        step_code: s.status.code,
        step_label: s.status.label,
        bucket: "termine" as const,
        started: true,
        blocked_reason: null as string | null,
        detail: null as string | null,
        progression: progressionFor(s.manuscript.id),
        since: (s.validatedAt ?? s.createdAt).toISOString() as string | null,
      }));

    // ÉTAPES À DOUBLE SIGNATURE en attente de MA 1re signature (demande opérateur
    // 15/10). Le BAT Final et l'Impression ne sont pas auto-confiés comme étapes
    // actives (ils ne « descendent » pas dans la file de l'infographe) ; pourtant
    // l'opérateur habilité doit y poser la 1re signature. On les fait donc
    // remonter ici : ouvrages ACTUELLEMENT à ces étapes, PAS encore pré-validés,
    // pour lesquels je détiens le droit de pré-validation. La contre-validation
    // (2e signature) reste, elle, dans « Mes validations de production » (DG).
    const myDoubleCodes = Object.entries(DOUBLE_VALIDATION_STEPS)
      .filter(([, perm]) => viewer.permissions.has(perm))
      .map(([code]) => code);
    let pendingDoubleRows: typeof activeRows = [];
    if (myDoubleCodes.length) {
      const atDouble = await prisma.manuscript.findMany({
        where: { deletedAt: null, status: { code: { in: myDoubleCodes } } },
        select: { id: true, manuscriptNumber: true, title: true, statusId: true, status: { select: { code: true, label: true } } },
        orderBy: { updatedAt: "desc" },
      });
      if (atDouble.length) {
        const dSteps = await prisma.manuscriptStep.findMany({
          where: { manuscriptId: { in: atDouble.map((m) => m.id) }, preValidatedAt: { not: null } },
          select: { manuscriptId: true, statusId: true },
        });
        const preValidatedKey = new Set(dSteps.map((s) => `${s.manuscriptId}:${s.statusId}`));
        pendingDoubleRows = atDouble
          .filter((m) => !preValidatedKey.has(`${m.id}:${m.statusId}`))
          .map((m) => ({
            kind: "step" as const,
            manuscript_id: m.id,
            manuscript_number: m.manuscriptNumber,
            title: m.title,
            step_code: m.status.code,
            step_label: m.status.label,
            bucket: "en_cours" as const,
            started: true,
            blocked_reason: null as string | null,
            detail: m.status.code === "VALIDATION_BAT"
              ? "À signer — 1re signature du BAT Final (la Direction générale contre-valide ensuite)"
              : "À signer — 1re signature du lancement de l'impression (la Direction générale contre-valide ensuite)",
            locked: false as boolean,
            open_target: "manuscript" as "manuscript" | "integration" | "contrats" | "stock",
            progression: progressionFor(m.id),
            since: null as string | null,
          }));
      }
    }

    // Anti-doublon : on retire des lignes « actives » les ouvrages qui ont une
    // intégration de couverture OUVERTE (ils ne figurent que dans Intégrations).
    const activeRowsDeduped = activeRows.filter((r) => !openIntegrationIds.has(r.manuscript_id));

    // ── CHAÎNE COMPLÈTE, VERROUILLÉE PAR RÔLE (demande opérateur, D-100) ────────
    // Contractualisation et Impression sont VISIBLES par tous (lisibilité de la
    // chaîne), mais l'ACTION (« Ouvrir ») n'est ouverte qu'au rôle propriétaire :
    //   • Contractualisation → DG / Directeur éditorial (RH, Finance en délégation),
    //     « Ouvrir » mène à « Contrats & droits d'auteur ».
    //   • Impression → Responsable stock & magasin (priorité), DG, DAF ;
    //     « Ouvrir » mène au tableau Stock & magasin.
    // Ces deux étapes étant gérées ici globalement, on les retire des bacs
    // personnels (évite les doublons).
    const u = viewer;
    const canBat = isDirectionGenerale(u) || u.permissions.has("bat:saisie");
    const canContract = isDirectionGenerale(u) || CONTRACTUALISATION_DELEGATE_ROLES.some((r) => u.roles.includes(r));
    const canImpression = isDirectionGenerale(u) || u.roles.includes("RESP_FINANCE") || u.permissions.has("stock:saisie") || u.permissions.has("printing:saisie");
    // Fin de chaîne — SCOPING PAR INFOGRAPHE (demande opérateur 15/12/2026, affine
    // D-100). `seesAll` = le pôle qui TRAITE l'étape voit TOUT le lot avec la
    // traçabilité « Reçu de [infographe] ». Sinon, chaque infographe ne voit que
    // SES ouvrages (ceux qu'il a produits) et les suit jusqu'au bout en LECTURE
    // SEULE. BAT reste l'étape propre de l'infographe (il signe SES ouvrages).
    //   • Contractualisation → directeur éditorial (DG/RH/DAF en délégation).
    //   • Impression → responsable stock & magasin (DG/DAF ; RH en consultation).
    const chainConfigs = [
      { code: "VALIDATION_BAT", seesAll: false, canAct: canBat, target: "manuscript" as const },
      { code: "CONTRACTUALISATION", seesAll: canContract, canAct: canContract, target: "contrats" as const },
      { code: "IMPRESSION", seesAll: canImpression || u.roles.includes("RESP_RH"), canAct: canImpression, target: "stock" as const },
    ];
    const CHAIN_CODES = new Set(chainConfigs.map((c) => c.code));
    const chainRows: Array<{
      kind: "step"; manuscript_id: string; manuscript_number: string; title: string;
      step_code: string; step_label: string; bucket: string; started: boolean;
      blocked_reason: string | null; detail: string | null; locked: boolean;
      open_target: "manuscript" | "integration" | "contrats" | "stock";
      progression: { done: number; total: number }; since: string | null;
    }> = [];
    // Infographe d'un ouvrage = coverIntegratorId, sinon responsable de l'étape
    // Infographie (même règle que partout). Sert au SCOPING et à la TRAÇABILITÉ.
    const infographeOf = async (ids: string[]): Promise<Map<string, string>> => {
      const map = new Map<string, string>();
      if (!ids.length) return map;
      const ms = await prisma.manuscript.findMany({ where: { id: { in: ids } }, select: { id: true, coverIntegratorId: true } });
      const need: string[] = [];
      for (const m of ms) { if (m.coverIntegratorId) map.set(m.id, m.coverIntegratorId); else need.push(m.id); }
      if (need.length) {
        const steps = await prisma.manuscriptStep.findMany({ where: { manuscriptId: { in: need }, status: { code: "INFOGRAPHIE" }, responsibleId: { not: null } }, orderBy: { createdAt: "desc" }, select: { manuscriptId: true, responsibleId: true } });
        for (const s of steps) if (s.responsibleId && !map.has(s.manuscriptId)) map.set(s.manuscriptId, s.responsibleId);
      }
      return map;
    };
    const nameOfUsers = async (ids: string[]): Promise<Map<string, string>> => {
      const uniq = [...new Set(ids.filter(Boolean))];
      if (!uniq.length) return new Map();
      const us = await prisma.user.findMany({ where: { id: { in: uniq } }, select: { id: true, username: true, employee: { select: { firstName: true, lastName: true } } } });
      return new Map(us.map((x) => [x.id, x.employee ? `${x.employee.firstName} ${x.employee.lastName}`.trim() : x.username]));
    };
    for (const cfg of chainConfigs) {
      const current = await prisma.manuscript.findMany({
        where: { deletedAt: null, status: { code: cfg.code } },
        select: { id: true, manuscriptNumber: true, title: true, status: { select: { code: true, label: true } } },
        orderBy: { updatedAt: "desc" },
      });
      const doneChain = await prisma.manuscriptStep.findMany({
        where: { validatedAt: { not: null }, status: { code: cfg.code }, manuscript: { deletedAt: null, status: { code: { not: cfg.code } } } },
        include: { status: { select: { label: true } }, manuscript: { select: { id: true, manuscriptNumber: true, title: true } } },
        orderBy: { validatedAt: "desc" }, take: 200,
      });
      const info = await infographeOf([...current.map((m) => m.id), ...doneChain.map((s) => s.manuscript.id)]);
      const followOnly = !cfg.seesAll && cfg.code !== "VALIDATION_BAT"; // infographe : suivi en lecture seule
      // Responsable (ouvrage CONFIÉ à qui) de l'étape en cours : le pôle qui TRAITE
      // voit tout le lot, mais n'AGIT que sur SES tâches confiées (demande opérateur
      // 15/12/2026) ; les autres restent en consultation. Le DG garde l'accès complet.
      const isDG = isDirectionGenerale(u);
      const stepResp = new Map<string, string | null>();
      if (cfg.seesAll && current.length) {
        const steps = await prisma.manuscriptStep.findMany({ where: { manuscriptId: { in: current.map((m) => m.id) }, status: { code: cfg.code } }, orderBy: { createdAt: "desc" }, select: { manuscriptId: true, responsibleId: true } });
        for (const s of steps) if (!stepResp.has(s.manuscriptId)) stepResp.set(s.manuscriptId, s.responsibleId);
      }
      const names = cfg.seesAll
        ? await nameOfUsers([...info.values(), ...[...stepResp.values()].filter((v): v is string => Boolean(v))])
        : new Map<string, string>();
      // En cours.
      for (const m of current) {
        const infoId = info.get(m.id) ?? null;
        const trace = cfg.seesAll && infoId ? `Reçu de ${names.get(infoId) ?? "infographe"}` : null;
        if (cfg.seesAll) {
          const resp = stepResp.get(m.id) ?? null;
          const canActBook = isDG || resp === me || (!resp && cfg.canAct); // seulement MA tâche confiée (ou libre)
          const detail = canActBook
            ? trace
            : `${trace ? trace + " · " : ""}confié à ${resp ? (names.get(resp) ?? "un autre responsable") : "personne"} — consultation`;
          chainRows.push({
            kind: "step", manuscript_id: m.id, manuscript_number: m.manuscriptNumber, title: m.title,
            step_code: m.status.code, step_label: m.status.label, bucket: "en_cours", started: true,
            blocked_reason: null, detail, locked: !canActBook, open_target: cfg.target,
            progression: progressionFor(m.id), since: null,
          });
        } else {
          if (infoId !== me) continue; // infographe : seulement MES ouvrages (produits)
          chainRows.push({
            kind: "step", manuscript_id: m.id, manuscript_number: m.manuscriptNumber, title: m.title,
            step_code: m.status.code, step_label: m.status.label, bucket: "en_cours", started: true,
            blocked_reason: null,
            detail: followOnly ? "Consultation — suivi de votre ouvrage" : (cfg.canAct ? null : "Consultation seule (réservé au pôle responsable)."),
            locked: followOnly || !cfg.canAct, open_target: cfg.target, progression: progressionFor(m.id), since: null,
          });
        }
      }
      // Livrés : étape validée et ouvrage passé à la suite (étape franchie).
      const seen = new Set<string>();
      for (const s of doneChain) {
        if (seen.has(s.manuscript.id)) continue;
        seen.add(s.manuscript.id);
        const infoId = info.get(s.manuscript.id) ?? null;
        if (!cfg.seesAll && infoId !== me) continue;
        const trace = cfg.seesAll && infoId ? `Reçu de ${names.get(infoId) ?? "infographe"}` : null;
        chainRows.push({
          kind: "step", manuscript_id: s.manuscript.id, manuscript_number: s.manuscript.manuscriptNumber, title: s.manuscript.title,
          step_code: cfg.code, step_label: s.status.label, bucket: "termine", started: true,
          blocked_reason: null, detail: trace, locked: followOnly || !cfg.canAct, open_target: cfg.target,
          progression: progressionFor(s.manuscript.id), since: (s.validatedAt ?? new Date()).toISOString(),
        });
      }
    }
    // On retire les étapes de fin de chaîne (BAT, Impression) des bacs personnels :
    // elles sont gérées globalement par la chaîne ci-dessus (évite les doublons).
    const notInChain = <T extends { step_code: string }>(rows: T[]) => rows.filter((r) => !CHAIN_CODES.has(r.step_code));
    return [
      ...notInChain(activeRowsDeduped),
      ...integrationRows,
      ...closedIntegrationRows,
      ...notInChain(pendingDoubleRows),
      ...notInChain(doneRows),
      ...chainRows,
    ];
  }

  // Écran personnel : les travaux de production de l'utilisateur connecté.
  fastify.get("/api/v1/my-production-work", { preHandler: requireAuth }, async (request, reply) => {
    return reply.send(await ownProductionWork(request.user!));
  });

  // Vue de SUPERVISION (Direction générale, D-138) : la charge de production de
  // CHAQUE infographe / maquettiste (départements INFOG & MAQ), pour que le DG
  // voie le travail réel des pôles au lieu d'un tableau personnel vide. On réutilise
  // le MÊME calcul par personne (ownProductionWork), donc le DG voit exactement ce
  // que chaque infographe voit. Lecture seule : le DG AGIT via « Mes validations de
  // production » (Pilotage) ; ici il OBSERVE.
  fastify.get(
    "/api/v1/production-work/overview",
    { preHandler: requireAnyRole(["DIR_GENERAL", "ADMIN_GENERAL"]) },
    async (_request, reply) => {
      const people = await prisma.user.findMany({
        where: { status: "active", deletedAt: null, userRoles: { some: { revokedAt: null, role: { department: { code: { in: ["INFOG", "MAQ"] } } } } } },
        select: { id: true, username: true, employee: { select: { firstName: true, lastName: true } } },
        orderBy: { username: "asc" },
      });
      const out: { id: string; name: string; items: Awaited<ReturnType<typeof ownProductionWork>> }[] = [];
      for (const p of people) {
        const viewer = await loadEffectiveUser(p.id);
        const name = p.employee ? `${p.employee.firstName} ${p.employee.lastName}` : p.username;
        out.push({ id: p.id, name, items: viewer ? await ownProductionWork(viewer) : [] });
      }
      return reply.send({ people: out });
    },
  );

  // « Mes validations de production » (demande opérateur 03/10) — TABLEAU DE BORD
  // de la DIRECTION, pendant de « Mes travaux de production » mais orienté
  // VALIDATEUR : les ouvrages arrivés aux étapes de FIN de chaîne que le DG pilote
  // — BAT Final (contre-validation), Contractualisation, Impression, Contrôle
  // qualité. On liste TOUS les ouvrages à ces étapes (pas seulement ceux qui lui
  // sont « confiés »), avec l'action attendue et le motif d'attente (réutilise les
  // mêmes contrôles de pré-requis que la validation d'étape, pour rester fiable).
  fastify.get(
    "/api/v1/my-production-validations",
    { preHandler: requirePermission("manuscripts", "validation") },
    async (request, reply) => {
      const me = request.user!.id;
      // Ordre réel du workflow : BAT(12) → Contractualisation(13) → Impression(14)
      // → Contrôle qualité(15).
      const DG_SEGMENT = ["VALIDATION_BAT", "CONTRACTUALISATION", "IMPRESSION", "CONTROLE_QUALITE_IMPRESSION"];
      const total = DG_SEGMENT.length;

      // Ouvrages ACTUELLEMENT à l'une de ces étapes (quel que soit le responsable).
      const manuscripts = await prisma.manuscript.findMany({
        where: { deletedAt: null, status: { code: { in: DG_SEGMENT } } },
        select: { id: true, manuscriptNumber: true, title: true, statusId: true, status: { select: { code: true, label: true } } },
        orderBy: { updatedAt: "desc" },
      });

      // Étapes DG que J'AI validées récemment (bac « Validés »).
      const doneSteps = await prisma.manuscriptStep.findMany({
        where: { validationBy: me, validatedAt: { not: null }, status: { code: { in: DG_SEGMENT } }, manuscript: { deletedAt: null } },
        include: {
          status: { select: { code: true, label: true } },
          manuscript: { select: { id: true, manuscriptNumber: true, title: true } },
        },
        orderBy: { validatedAt: "desc" },
        take: 500,
      });

      // Progression : nombre d'étapes DG déjà validées pour chaque ouvrage.
      const ids = [...new Set([...manuscripts.map((m) => m.id), ...doneSteps.map((s) => s.manuscript.id)])];
      const validated = ids.length
        ? await prisma.manuscriptStep.groupBy({
            by: ["manuscriptId"],
            where: { manuscriptId: { in: ids }, validatedAt: { not: null }, status: { code: { in: DG_SEGMENT } } },
            _count: { _all: true },
          })
        : [];
      const doneById = new Map(validated.map((g) => [g.manuscriptId, g._count._all]));

      // Action attendue / motif d'attente par étape (mêmes contrôles que la
      // validation d'étape → le statut affiché est fiable).
      async function evaluate(code: string, manuscriptId: string, statusId: string): Promise<{ bucket: "en_attente" | "en_cours"; blocked_reason: string | null; detail: string | null }> {
        if (code === "VALIDATION_BAT") {
          const latestBat = await prisma.batRecord.findFirst({ where: { manuscriptId }, orderBy: { cycleNumber: "desc" } });
          if (!latestBat || latestBat.status !== "signed") return { bucket: "en_attente", blocked_reason: "bon à tirer non signé", detail: null };
          const step = await prisma.manuscriptStep.findUnique({ where: { manuscriptId_statusId: { manuscriptId, statusId } }, select: { preValidatedAt: true } });
          if (!step?.preValidatedAt) return { bucket: "en_attente", blocked_reason: "en attente de la 1re signature de l'infographe", detail: null };
          return { bucket: "en_cours", blocked_reason: null, detail: "à contre-valider (1re signature posée)" };
        }
        if (code === "IMPRESSION") {
          const activeOrder = await prisma.purchaseOrder.findFirst({ where: { quote: { manuscriptId }, status: { in: ["sent", "in_production", "completed"] } } });
          if (!activeOrder) return { bucket: "en_attente", blocked_reason: "bon de commande à transmettre à l'imprimeur", detail: null };
          // Double signature : la DG contre-valide après la 1re signature de l'opérateur.
          const step = await prisma.manuscriptStep.findUnique({ where: { manuscriptId_statusId: { manuscriptId, statusId } }, select: { preValidatedAt: true } });
          if (!step?.preValidatedAt) return { bucket: "en_attente", blocked_reason: "en attente de la 1re signature de l'impression (opérateur)", detail: null };
          return { bucket: "en_cours", blocked_reason: null, detail: "à contre-valider (1re signature posée)" };
        }
        if (code === "CONTROLE_QUALITE_IMPRESSION") {
          const receipt = await prisma.goodsReceipt.findFirst({ where: { po: { quote: { manuscriptId } }, qcVerdict: { in: ["conform", "with_reserves"] } } });
          if (!receipt) return { bucket: "en_attente", blocked_reason: "contrôle qualité des exemplaires à faire", detail: null };
          return { bucket: "en_cours", blocked_reason: null, detail: "à valider (contrôle qualité conforme)" };
        }
        // CONTRACTUALISATION : pas de pré-requis technique particulier ici.
        return { bucket: "en_cours", blocked_reason: null, detail: "à valider (contractualisation)" };
      }

      const activeRows = await Promise.all(
        manuscripts.map(async (m) => {
          const ev = await evaluate(m.status.code, m.id, m.statusId);
          return {
            kind: "step" as const,
            manuscript_id: m.id,
            manuscript_number: m.manuscriptNumber,
            title: m.title,
            step_code: m.status.code,
            step_label: m.status.label,
            bucket: ev.bucket,
            started: ev.bucket === "en_cours",
            blocked_reason: ev.blocked_reason,
            detail: ev.detail,
            progression: { done: doneById.get(m.id) ?? 0, total },
            since: null as string | null,
          };
        }),
      );

      const activeIds = new Set(manuscripts.map((m) => m.id));
      const seen = new Set<string>();
      const doneRows = doneSteps
        .filter((s) => !activeIds.has(s.manuscript.id))
        .filter((s) => (seen.has(s.manuscript.id) ? false : (seen.add(s.manuscript.id), true)))
        .map((s) => ({
          kind: "step" as const,
          manuscript_id: s.manuscript.id,
          manuscript_number: s.manuscript.manuscriptNumber,
          title: s.manuscript.title,
          step_code: s.status.code,
          step_label: s.status.label,
          bucket: "termine" as const,
          started: true,
          blocked_reason: null as string | null,
          detail: null as string | null,
          progression: { done: doneById.get(s.manuscript.id) ?? total, total },
          since: (s.validatedAt ?? s.createdAt).toISOString() as string | null,
        }));

      return reply.send([...activeRows, ...doneRows]);
    },
  );

  // « Mon espace Stock & magasin » (demande opérateur 15/11, D-058) — TABLEAU DE
  // BORD du Responsable Stock : les ouvrages arrivés aux étapes qu'il gère EN
  // PRIORITÉ — Impression (suivi du bon), Réception et mise en stock,
  // Commercialisation. On liste TOUS les ouvrages à ces étapes (pôle, pas
  // seulement ceux qui lui sont « confiés »), avec l'action attendue et le motif
  // d'attente (mêmes contrôles que la validation d'étape, pour rester fiable).
  fastify.get(
    "/api/v1/my-stock-work",
    { preHandler: requirePermission("stock", "consultation") },
    async (_request, reply) => {
      const STOCK_SEGMENT = ["IMPRESSION", "CONTROLE_QUALITE_IMPRESSION", "COMMERCIALISATION"];
      const total = STOCK_SEGMENT.length;

      const manuscripts = await prisma.manuscript.findMany({
        where: { deletedAt: null, status: { code: { in: STOCK_SEGMENT } } },
        select: { id: true, manuscriptNumber: true, title: true, statusId: true, status: { select: { code: true, label: true } } },
        orderBy: { updatedAt: "desc" },
      });

      async function evaluate(code: string, manuscriptId: string): Promise<{ bucket: "en_attente" | "en_cours"; blocked_reason: string | null; detail: string | null }> {
        const printIsbn = await prisma.isbn.findFirst({ where: { manuscriptId, format: "print" } });
        if (code === "IMPRESSION") {
          const sent = await prisma.purchaseOrder.findFirst({ where: { quote: { manuscriptId }, status: { in: ["sent", "in_production", "completed"] } } });
          if (!sent) return { bucket: "en_attente", blocked_reason: "bon de commande à établir / transmettre à l'imprimeur", detail: null };
          return { bucket: "en_cours", blocked_reason: null, detail: "impression lancée — en attente de livraison" };
        }
        if (code === "CONTROLE_QUALITE_IMPRESSION") {
          const accepted = await prisma.goodsReceipt.findFirst({ where: { po: { quote: { manuscriptId } }, qcVerdict: { in: ["conform", "with_reserves"] } } });
          if (!accepted) return { bucket: "en_attente", blocked_reason: "réception des exemplaires et contrôle qualité à faire", detail: null };
          const entry = printIsbn ? await prisma.stockMovement.findFirst({ where: { isbnId: printIsbn.id, type: "production_in" } }) : null;
          if (!entry) return { bucket: "en_cours", blocked_reason: null, detail: "exemplaires conformes à entrer en stock" };
          return { bucket: "en_cours", blocked_reason: null, detail: "à clôturer (conformes entrés en stock)" };
        }
        if (code === "COMMERCIALISATION") {
          const price = printIsbn ? await prisma.priceList.findFirst({ where: { isbnId: printIsbn.id } }) : null;
          if (!price) return { bucket: "en_attente", blocked_reason: "prix public à définir", detail: null };
          return { bucket: "en_cours", blocked_reason: null, detail: "à mettre en vente / clôturer" };
        }
        return { bucket: "en_cours", blocked_reason: null, detail: null };
      }

      const rows = await Promise.all(
        manuscripts.map(async (m) => {
          const ev = await evaluate(m.status.code, m.id);
          return {
            kind: "step" as const,
            manuscript_id: m.id,
            manuscript_number: m.manuscriptNumber,
            title: m.title,
            step_code: m.status.code,
            step_label: m.status.label,
            bucket: ev.bucket,
            started: ev.bucket === "en_cours",
            blocked_reason: ev.blocked_reason,
            detail: ev.detail,
            progression: { done: 0, total },
            since: null as string | null,
          };
        }),
      );
      return reply.send(rows);
    },
  );

  // Retour à l'étape précédente (Ch. 4 §4.5, correction d'erreur) : ramène le
  // manuscrit à l'étape applicable immédiatement précédente et « rouvre » cette
  // étape (sa validation est effacée pour pouvoir être refaite). Tracé au
  // journal d'audit. Réservé aux profils habilités à valider les étapes ; à
  // n'utiliser que pour corriger une validation faite par erreur.
  fastify.post(
    "/api/v1/manuscripts/:id/steps/revert",
    { preHandler: requirePermission("manuscripts", "validation") },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const parsed = revertStepSchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return reply.code(400).send({ code: "validation_error", message: "Champs invalides.", details: parsed.error.issues });
      }

      const manuscript = await prisma.manuscript.findFirst({ where: { id, deletedAt: null }, include: { status: true } });
      if (!manuscript) {
        return reply.code(404).send({ code: "not_found", message: "Manuscrit introuvable." });
      }
      const current = manuscript.status;
      const previous = await findPreviousApplicableStatus(current.stepOrder, manuscript);
      if (!previous) {
        return reply.code(409).send({
          code: "no_previous_step",
          message: `« ${current.label} » est la première étape du circuit : impossible de revenir en arrière.`,
        });
      }

      const now = new Date();
      await prisma.$transaction(async (tx) => {
        // Rouvre l'étape précédente (efface sa validation) pour qu'elle puisse
        // être de nouveau validée normalement.
        await tx.manuscriptStep.updateMany({
          where: { manuscriptId: id, statusId: previous.id },
          data: { validationBy: null, validatedAt: null, actualEnd: null },
        });
        await tx.manuscript.update({ where: { id }, data: { statusId: previous.id, updatedBy: request.user!.id } });
        await tx.stepTransition.create({
          data: {
            manuscriptId: id,
            fromStatusCode: current.code,
            toStatusCode: previous.code,
            fromDepartmentId: current.departmentId,
            toDepartmentId: previous.departmentId,
            responsibleId: request.user!.id,
            observations: parsed.data.reason ?? "Retour à l'étape précédente (correction d'une validation erronée).",
          },
        });
      });

      await writeAuditLog({
        userId: request.user!.id,
        action: "status_change",
        entityType: "manuscript",
        entityId: id,
        oldValues: { statusCode: current.code },
        newValues: { statusCode: previous.code, reverted: true, reason: parsed.data.reason ?? null },
        ipAddress: request.ip,
      });

      return reply.send({ reverted: true, status: previous.code, statusLabel: previous.label });
    },
  );

  // « Non applicable » (D-075) : déclarer (ou rétablir) une étape À VENIR comme
  // non applicable à cet ouvrage (numérique, déjà paru, sans stock…). La
  // navigation la saute ensuite, sans bloquer le passage à la suivante. Motif
  // obligatoire, réversible, tracé.
  fastify.post(
    "/api/v1/manuscripts/:id/steps/:code/not-applicable",
    { preHandler: requirePermission("manuscripts", "validation") },
    async (request, reply) => {
      const { id, code } = request.params as { id: string; code: string };
      const parsed = z.object({ not_applicable: z.boolean(), reason: z.string().trim().max(500).optional() }).safeParse(request.body ?? {});
      if (!parsed.success) return reply.code(400).send({ code: "validation_error", message: "Champs invalides.", details: parsed.error.issues });

      const manuscript = await prisma.manuscript.findFirst({ where: { id, deletedAt: null }, include: { status: true } });
      if (!manuscript) return reply.code(404).send({ code: "not_found", message: "Manuscrit introuvable." });
      const target = await prisma.workflowStatus.findUnique({ where: { code } });
      if (!target) return reply.code(404).send({ code: "status_not_found", message: "Étape inconnue." });

      // On ne touche qu'aux étapes À VENIR (après l'étape courante).
      if (target.stepOrder <= manuscript.status.stepOrder) {
        return reply.code(409).send({ code: "not_future_step", message: "Seule une étape à venir peut être déclarée non applicable." });
      }
      const existing = await prisma.manuscriptStep.findUnique({
        where: { manuscriptId_statusId: { manuscriptId: id, statusId: target.id } },
        select: { validatedAt: true },
      });
      if (existing?.validatedAt) {
        return reply.code(409).send({ code: "step_done", message: "Cette étape a déjà été validée." });
      }

      if (parsed.data.not_applicable) {
        const reason = parsed.data.reason?.trim();
        if (!reason || reason.length < 2) {
          return reply.code(400).send({ code: "reason_required", message: "Indiquez le motif (ex. ouvrage numérique, déjà paru…)." });
        }
        await prisma.manuscriptStep.upsert({
          where: { manuscriptId_statusId: { manuscriptId: id, statusId: target.id } },
          update: { notApplicableAt: new Date(), notApplicableBy: request.user!.id, notApplicableReason: reason },
          create: { manuscriptId: id, statusId: target.id, notApplicableAt: new Date(), notApplicableBy: request.user!.id, notApplicableReason: reason },
        });
      } else {
        await prisma.manuscriptStep.updateMany({
          where: { manuscriptId: id, statusId: target.id },
          data: { notApplicableAt: null, notApplicableBy: null, notApplicableReason: null },
        });
      }

      await writeAuditLog({
        userId: request.user!.id,
        action: "update",
        entityType: "manuscript_step_not_applicable",
        entityId: id,
        newValues: { statusCode: code, notApplicable: parsed.data.not_applicable, reason: parsed.data.reason ?? null },
        ipAddress: request.ip,
      });

      return reply.send({ ok: true, status_code: code, not_applicable: parsed.data.not_applicable });
    },
  );
}
