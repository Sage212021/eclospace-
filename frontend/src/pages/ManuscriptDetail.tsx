import { useEffect, useRef, useState, type CSSProperties } from "react";
import {
  assignReader,
  closeReadingCommittee,
  createExternalReviewer,
  deleteManuscript,
  sealManuscript,
  unsealManuscript,
  getManuscript,
  takeOverStep,
  getManuscriptSourceFileMeta,
  manuscriptSourceFileUrl,
  uploadManuscriptSourceFile,
  listStepAttachments,
  uploadStepAttachment,
  deleteStepDocument,
  stepAttachmentDownloadUrl,
  type StepAttachment,
  getManuscriptBatMeta,
  manuscriptBatFileUrl,
  uploadManuscriptBatFile,
  getManuscriptTimeline,
  listReadingCandidates,
  revertManuscriptStep,
  setManuscriptSegment,
  setPublicationDate,
  submitEditorialDecision,
  getManuscriptDecisionLetter,
  validateDecisionLetter,
  regenerateDecisionLetter,
  sendDecisionLetter,
  previewDecisionLetter,
  getBranding,
  getAcceptanceConditions,
  addAcceptanceCondition,
  liftAcceptanceCondition,
  reopenAcceptanceCondition,
  deleteAcceptanceCondition,
  updateManuscriptRegistration,
  validateStep,
  relaunchManuscriptCircuit,
  getCoverIntegrators,
  getCoverIntegrator,
  setCoverIntegrator,
  getNextAssignees,
  getOptionalStep,
  getBatValidationState,
  refuseBatCounterValidation,
  type BatValidationState,
  listGenres,
  listUsers,
  type AcceptanceConditions,
  type EditorialSegment,
  type Genre,
  type ManuscriptDetail as ManuscriptDetailData,
  type NextAssignee,
  type OptionalStepMeta,
  type ReadingCandidate,
  type TimelineStep,
  type UserSummary,
} from "../api/client";
import { useConfirm } from "../components/ConfirmProvider";
import { BatCounterValidationReview, type BatReviewSummary } from "../components/BatCounterValidationReview";
import { DocPrintMenu } from "../components/DocPrintMenu";
import { printEditorialDecisionLetter, type PrintOpts } from "../lib/print";
import { Spine } from "../components/Spine";
import { ProductionParcours } from "../components/ProductionParcours";
import { StepAssigneeControl } from "../components/StepAssigneeControl";
import { CorrectionReturns } from "../components/CorrectionReturns";
import { IncomingDeliverable } from "../components/IncomingDeliverable";
import { ContractsSection } from "../components/ContractsSection";
import { EditorialQuotesSection } from "../components/EditorialQuotesSection";
import { TasksSection } from "../components/TasksSection";
import { CorrectionSection } from "../components/CorrectionSection";
import { CorrectionCyclePanel } from "../components/CorrectionCyclePanel";
import { CorrectionCycleHistoryPanel } from "../components/CorrectionCycleHistoryPanel";
import { StepDeliverableBlock } from "../components/StepDeliverableBlock";
import { ProductionSection } from "../components/ProductionSection";
import { IsbnSection } from "../components/IsbnSection";
import { BatSection } from "../components/BatSection";
import { PrintingSection } from "../components/PrintingSection";
import { AttachmentsSection } from "../components/AttachmentsSection";
import { GuideObservationsPanel } from "../components/GuideObservationsPanel";
import { ReadingEvaluationsSection } from "../components/ReadingEvaluationsSection";
import { AuthorFilesSection } from "../components/AuthorFilesSection";
import { FundingCheckpoint } from "../components/FundingCheckpoint";
import { FinanceRequestCard } from "../components/FinanceRequestCard";
import { EditorialQuotesInbox } from "../components/EditorialQuotesInbox";
import { AiReadingLauncher } from "../components/AiReadingLauncher";
import { AiTrashSection } from "../components/AiTrashSection";
import { DuplicateTitleBanner } from "../components/DuplicateTitleBanner";
import { SitePublicationSection } from "../components/SitePublicationSection";
import { ManuscriptStockSection } from "../components/ManuscriptStockSection";
import { BookLifeSection } from "../components/BookLifeSection";
import { NotApplicableSteps } from "../components/NotApplicableSteps";
import { ProjectPlanSection } from "../components/ProjectPlanSection";
import { SectionErrorBoundary } from "../components/SectionErrorBoundary";
import { StartingProofPanel } from "../components/StartingProofPanel";
import { pasteTidied } from "../lib/tidyProse";
import { BAT_CONVERGENCE_GUIDE } from "../lib/batConvergenceGuide";

interface ManuscriptDetailProps {
  manuscriptId: string;
  permissions: Set<string>;
  // Rôles de l'utilisateur : seuls ADMIN_GENERAL et DIR_GENERAL voient TOUTE la
  // fiche (toutes les étapes, même futures). Les autres — dont l'éditeur et son
  // assistant — ne voient que les étapes déjà parcourues ou en cours.
  roles?: Set<string>;
  // Rubrique d'où l'ouvrage a été ouvert : sert à ne montrer QUE les tâches de
  // cette étape (le reste est masqué, avec une échappatoire « toute la fiche »).
  originKey?: string;
  onBack: () => void;
  // Ouvrir la fiche d'un AUTRE ouvrage (ex. « voir le dossier » d'un ISBN déjà
  // attribué ailleurs). Optionnel.
  onOpenManuscript?: (id: string) => void;
}

// Rubrique d'origine → module de la fiche à mettre en avant. Absent (ex. depuis
// « Manuscrits » global ou les archives) = fiche complète, comportement inchangé.
const FOCUS_BY_ORIGIN: Record<string, string> = {
  "ed-comite": "committee",
  "ed-direction": "decision",
  "ed-correction": "correction",
  "ed-expertise": "expertise",
  "ed-reecriture": "reecriture",
  "jf-contrats": "contracts",
  "pr-maquette": "production",
  "pr-infographie": "production",
  "pr-isbn": "isbn",
  "pr-bat": "bat",
  "pr-impression": "printing",
  "st-mes-taches": "stock",
  "cm-messages-auteurs": "authors",
};
const FOCUS_LABELS: Record<string, string> = {
  stock: "Réception & stock",
  committee: "Comité de lecture",
  decision: "Direction éditoriale",
  correction: "Correction éditoriale",
  expertise: "Expertise scientifique",
  reecriture: "Réécriture éditoriale",
  contracts: "Contrats & droits",
  production: "Maquette & production",
  isbn: "ISBN & dépôt légal",
  bat: "BAT Final & contrôle qualité",
  printing: "Impression",
  authors: "Messagerie des auteurs",
};

type ManuscriptWithExtras = ManuscriptDetailData;

const CONTRACTUALISATION_STEP_ORDER = 5;
const PLANIFICATION_STEP_ORDER = 6;
const MISE_EN_PAGE_STEP_ORDER = 10;

export function ManuscriptDetail({ manuscriptId, permissions, roles, originKey, onBack, onOpenManuscript }: ManuscriptDetailProps) {
  const confirm = useConfirm();
  const [manuscript, setManuscript] = useState<ManuscriptWithExtras | null>(null);
  const [timeline, setTimeline] = useState<TimelineStep[]>([]);
  const [message, setMessage] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const [error, setError] = useState<string | null>(null);
  // Focalisation par rubrique : on n'affiche que les sections de l'étape d'où
  // l'ouvrage a été ouvert. « Voir toute la fiche » lève la restriction.
  const [showAll, setShowAll] = useState(false);
  const [editFiche, setEditFiche] = useState(false);
  const [relaunch, setRelaunch] = useState(false);
  // Dépliage sur place du pré-requis (fiche technique / liste ISBN) DANS le
  // panneau de validation : on n'essaie plus de « défiler » vers une section
  // ailleurs dans la page (peu fiable selon le navigateur/téléphone) — la
  // section s'ouvre directement sous le rappel.
  const [prereqOpen, setPrereqOpen] = useState(false);
  // Reprise d'un dossier confié à un collègue (motif obligatoire + traçabilité).
  const [takeoverMotif, setTakeoverMotif] = useState("");
  const [takeoverBusy, setTakeoverBusy] = useState(false);
  // Infographe en charge de la production, désigné OBLIGATOIREMENT à l'envoi en
  // évaluation (étape VERIF_ADMIN → Comité de lecture).
  const [evalInfographes, setEvalInfographes] = useState<{ id: string; name: string }[]>([]);
  const [evalInfographeId, setEvalInfographeId] = useState("");
  const evalStatusCode = manuscript?.status.code;
  const evalManuscriptId = manuscript?.id;
  useEffect(() => {
    if (evalStatusCode !== "VERIF_ADMIN" || !evalManuscriptId) return;
    let alive = true;
    void (async () => {
      try {
        const [list, current] = await Promise.all([getCoverIntegrators(), getCoverIntegrator(evalManuscriptId).catch(() => null)]);
        if (!alive) return;
        setEvalInfographes(list);
        if (current?.integrator?.id) setEvalInfographeId(current.integrator.id);
      } catch {
        if (alive) setEvalInfographes([]);
      }
    })();
    return () => { alive = false; };
  }, [evalStatusCode, evalManuscriptId]);
  const focus = originKey ? FOCUS_BY_ORIGIN[originKey] ?? null : null;
  const activeFocus = showAll ? null : focus;
  // La vue « Réception & stock » (arrivée depuis « Mon espace Stock & magasin »)
  // regroupe les rubriques utiles à cette étape : réception/mise en stock, stock,
  // et l'échange de fichiers avec l'auteur (dépôt de scans / remise au compte
  // d'auteur). Les autres rubriques restent masquées (vue centrée).
  const STOCK_FOCUS_SHOW = new Set(["printing", "stock", "authors"]);
  const show = (mod: string) =>
    activeFocus === null || activeFocus === mod || (activeFocus === "stock" && STOCK_FOCUS_SHOW.has(mod));

  // Amène à une section (ancre) de façon FIABLE : on révèle toute la fiche (au
  // cas où la section est masquée par la vue centrée), puis on ATTEND que la
  // section soit montée (petite boucle — le scroll partait parfois trop tôt),
  // on défile, et on fait clignoter un contour doré pour bien la repérer.
  const refresh = async () => {
    const [m, t] = await Promise.all([getManuscript(manuscriptId), getManuscriptTimeline(manuscriptId)]);
    setManuscript(m);
    setTimeline(t);
    // Jeton de rechargement : incrémenté à CHAQUE rafraîchissement pour que les
    // sous-panneaux qui gardent leur propre état (ex. l'état des deux signatures
    // du BAT Final) se resynchronisent, même quand l'ouvrage ne change pas
    // d'étape (cas de la 1re signature, qui ne fait pas avancer l'ouvrage).
    setReloadToken((n) => n + 1);
    return m;
  };

  useEffect(() => {
    refresh().catch((e) => setError(e.message));
  }, [manuscriptId]);

  // D-067 : arrivée depuis « Mon espace Stock & magasin » (focus « stock ») →
  // on amène DIRECTEMENT l'utilisateur sur la rubrique « Réception · contrôle
  // qualité · mise en stock » (ancre #fiche-reception), sans qu'il ait à faire
  // défiler la fiche. La rubrique se monte après le chargement du manuscrit, et
  // parfois un instant après le premier rendu : on réessaie quelques fois, puis
  // on défile en douceur et on fait clignoter un contour doré pour la repérer.
  useEffect(() => {
    if (activeFocus !== "stock" || !manuscript) return;
    let tries = 0;
    let timer: ReturnType<typeof setTimeout>;
    const tryScroll = () => {
      const el = document.getElementById("fiche-reception");
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "start" });
        const prev = el.style.boxShadow;
        el.style.boxShadow = "0 0 0 2px #D9B21A";
        setTimeout(() => { el.style.boxShadow = prev; }, 1400);
        return;
      }
      if (tries++ < 25) timer = setTimeout(tryScroll, 120);
    };
    timer = setTimeout(tryScroll, 120);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeFocus, manuscript?.id]);

  if (!manuscript) return <div style={{ padding: "clamp(16px, 4vw, 32px)" }}>Chargement…</div>;

  const canValidate = permissions.has("manuscripts:validation");
  const canEditFiche = permissions.has("manuscripts:saisie");
  // Bon de commande (Impression) — ouvert à 3 fonctions : Impression, Stock &
  // magasin, DAF. Ces fonctions voient le MÊME écran/bon du manuscrit en cours.
  const canSeePrinting = permissions.has("printing:consultation") || permissions.has("stock:consultation") || permissions.has("finance:consultation");
  // Étape « Réception et mise en stock » (D-056) : réception + contrôle qualité +
  // entrée en stock, pilotée par le pôle Stock & magasin (principal), avec DAF et
  // Impression également habilités, la Direction générale via printing:administration.
  const canReceiveStock =
    permissions.has("stock:saisie") ||
    permissions.has("printing:saisie") ||
    permissions.has("finance:saisie") ||
    permissions.has("printing:administration");
  const bonFunctions = ([
    permissions.has("printing:saisie") ? { value: "impression", label: "Responsable Impression" } : null,
    permissions.has("stock:saisie") ? { value: "stock", label: "Responsable Stock & magasin" } : null,
    permissions.has("finance:saisie") ? { value: "daf", label: "DAF" } : null,
    // La Direction générale (printing:administration) peut aussi établir le bon.
    permissions.has("printing:administration") ? { value: "direction", label: "Direction générale" } : null,
  ].filter(Boolean)) as { value: string; label: string }[];
  const canAssignReader = permissions.has("comite_lecture:saisie");
  const canCloseCommittee = permissions.has("comite_lecture:validation");
  const canDecide = permissions.has("decision_editoriale:validation");
  // Pré-requis obligatoire à remplir AVANT de valider l'étape courante (fiche
  // technique, liste ISBN…), selon l'étape.
  const stepPrereq = STEP_PREREQ[manuscript.status.code];
  const canSeePrereq = stepPrereq ? permissions.has(stepPrereq.perm) : false;
  // Le pré-requis est déplié sur place dans le panneau de validation.
  const prereqInlineProduction = prereqOpen && canSeePrereq && stepPrereq?.anchor === "fiche-technique-fabrication";
  const prereqInlineIsbn = prereqOpen && canSeePrereq && stepPrereq?.anchor === "isbn-references";

  // Dossier CONFIÉ À UN COLLÈGUE : lecture seule pour les autres (pas de
  // modification accidentelle du travail d'autrui). Un responsable peut le
  // « prendre » (motif obligatoire, tracé, collègue notifié).
  const confieAutrui = !!manuscript.currentAssignee && manuscript.assignedToMe === false;
  // Planning du projet : éditable par le Directeur éditorial / l'Assistant
  // éditorial (manuscripts:saisie) ou le chef de projet (tasks:saisie), à toute
  // étape tant que l'ouvrage n'est pas à l'archivage.
  const canManagePlan = (permissions.has("manuscripts:saisie") || permissions.has("tasks:saisie")) && manuscript.status.code !== "ARCHIVAGE";

  // ACCÈS À LA FICHE (demande opérateur 01/10) : seuls l'administrateur et le
  // Directeur général voient TOUTE la fiche (toutes les étapes, même futures).
  // Les autres — éditeur, assistant, pôles — ne voient que les sections des
  // étapes DÉJÀ PARCOURUES ou EN COURS (pas les étapes futures). On se base sur
  // les étapes réellement franchies (manuscript.steps), pas sur des numéros.
  // Espace de travail éditorial (tâches, cycle de correction, assistants IA
  // Correction/Expertise/Réécriture) : visible pour TOUT profil pouvant agir sur
  // l'ouvrage (correcteur, assistant/éditeur, direction générale, admin) — pas
  // seulement ceux qui ont « tasks » (demande opérateur 01/10). Les outils
  // (lancer l'IA…) suivent le même périmètre d'action.
  const canSeeEditorialWorkspace =
    permissions.has("tasks:consultation") ||
    permissions.has("manuscripts:saisie") ||
    permissions.has("manuscripts:validation") ||
    permissions.has("manuscripts:administration");
  const canUseEditorialTools =
    permissions.has("tasks:saisie") ||
    permissions.has("manuscripts:saisie") ||
    permissions.has("manuscripts:validation") ||
    permissions.has("manuscripts:administration");

  const fullFicheAccess = !!roles && (roles.has("ADMIN_GENERAL") || roles.has("DIR_GENERAL"));
  const reachedSteps = new Set((manuscript.steps ?? []).map((s) => s.status.code));
  const stageReached = (codes: string[]) => fullFicheAccess || codes.some((c) => reachedSteps.has(c));
  async function handleTakeOver() {
    if (takeoverMotif.trim().length < 5) { setError("Indiquez un motif d'au moins 5 caractères pour prendre ce dossier."); return; }
    setTakeoverBusy(true); setError(null);
    try {
      await takeOverStep(manuscriptId, takeoverMotif.trim());
      setTakeoverMotif("");
      const m = await refresh();
      setMessage(`Dossier repris. ${m.currentAssignee?.username ?? "Vous"} en êtes désormais responsable — l'action est tracée et le collègue a été notifié.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Reprise impossible.");
    } finally {
      setTakeoverBusy(false);
    }
  }

  async function handle(action: () => Promise<unknown>, successMessage: string) {
    setError(null);
    setMessage(null);
    try {
      await action();
      setMessage(successMessage);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Une action a échoué.");
    }
  }

  // Validation en deux temps : toute action d'étape (valider, revenir en
  // arrière, décider) est précédée d'une confirmation pour éviter les erreurs.
  async function confirmThen(
    opts: { title: string; message: string; detail?: string; confirmLabel?: string; tone?: "default" | "danger" },
    action: () => Promise<unknown>,
    successMessage: string,
  ) {
    if (await confirm(opts)) await handle(action, successMessage);
  }

  function scrollToActions() {
    window.requestAnimationFrame(() =>
      document.getElementById("fiche-actions")?.scrollIntoView({ behavior: "smooth", block: "start" }),
    );
  }

  // Enchaînement des étapes (demande opérateur) : après une validation qui fait
  // AVANCER le manuscrit, si l'étape suivante n'a PAS été confiée à quelqu'un
  // d'autre, on enchaîne directement — on lève la « vue centrée » et on amène
  // l'utilisateur sur l'action suivante, sans repasser par le menu. Si l'étape
  // a été confiée à un tiers, on ne force pas : on l'informe simplement.
  async function advanceAfterValidation(confided: boolean) {
    const previous = manuscript?.status.code;
    const m = await refresh();
    const advanced = m.status.code !== previous;
    if (advanced) {
      // On reste sur la fiche : on lève la vue centrée et on amène l'utilisateur
      // sur la suite. Le « Fil du projet » ci-dessus montre déjà la nouvelle
      // étape active (et son pôle / sa personne), même si elle a été transmise à
      // quelqu'un d'autre — pas besoin de repasser par le menu.
      setShowAll(true);
      setMessage(
        confided
          ? `Étape validée et transmise. Étape suivante : « ${m.status.label} » — visible dans le fil du projet ci-dessus.`
          : `Étape validée. Étape suivante : « ${m.status.label} » — continuez ci-dessous.`,
      );
      scrollToActions();
    } else if (confided) {
      setMessage("Étape validée et confiée : la personne désignée est notifiée.");
    } else {
      setMessage("Étape validée.");
    }
  }

  // Comme confirmThen, mais enchaîne sur l'étape suivante après une validation.
  async function confirmThenAdvance(
    opts: { title: string; message: string; detail?: string; confirmLabel?: string; tone?: "default" | "danger" },
    action: () => Promise<unknown>,
    confided = false,
  ) {
    if (!(await confirm(opts))) return;
    setError(null);
    setMessage(null);
    try {
      await action();
      await advanceAfterValidation(confided);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Échec de la validation.");
    }
  }

  // Archivage définitif (scellé) : verrouille le dossier en lecture seule ; seule
  // l'administration peut le rouvrir (motif obligatoire).
  async function handleSeal() {
    const ok = await confirm({
      title: "Sceller le dossier (archivage définitif)",
      message: `Archiver définitivement et verrouiller « ${manuscript!.title} » ?`,
      detail: "Le dossier passera en LECTURE SEULE : plus aucune modification ni retrait de document. Seul un administrateur pourra le rouvrir (avec motif).",
      confirmLabel: "Sceller le dossier",
    });
    if (!ok) return;
    await handle(() => sealManuscript(manuscript!.id), "Dossier scellé : archivé définitivement, en lecture seule.");
  }
  async function handleUnseal() {
    const reason = window.prompt(`Rouvrir le dossier scellé « ${manuscript!.title} » ?\n\nMotif obligatoire (ce que vous allez corriger) :`, "");
    if (reason === null) return;
    if (!reason.trim()) { setError("Motif de réouverture obligatoire."); return; }
    await handle(() => unsealManuscript(manuscript!.id, reason.trim()), "Dossier rouvert : modifications possibles. Pensez à le re-sceller une fois corrigé.");
  }

  return (
    <div style={{ padding: "clamp(16px, 4vw, 32px)", maxWidth: 760 }}>
      {/* Barre d'actions standard — toujours visible en haut de la fiche, pour
          ne pas avoir à chercher : Retour · Imprimer · (Valider l'étape) ·
          Supprimer. La validation détaillée reste dans « Étape courante » ; ce
          bouton y amène directement. La suppression est logique et réservée au
          niveau administration. */}
      <div
        style={{
          position: "sticky",
          top: 0,
          zIndex: 5,
          display: "flex",
          flexWrap: "wrap",
          gap: 8,
          alignItems: "center",
          background: "var(--paper, #F8F9FB)",
          borderBottom: "1px solid var(--line)",
          padding: "8px 0",
          marginBottom: 12,
        }}
      >
        <button onClick={onBack} style={barBtn()}>← Retour</button>
        <button onClick={() => window.print()} style={barBtn()}>🖨 Imprimer</button>
        {canValidate && (
          <button
            onClick={() => document.getElementById("fiche-actions")?.scrollIntoView({ behavior: "smooth", block: "start" })}
            style={barBtn("primary")}
          >
            ✓ Valider → étape suivante
          </button>
        )}
        {canEditFiche && (
          <button
            onClick={() => setEditFiche(true)}
            disabled={manuscript.registrationLocked}
            title={manuscript.registrationLocked ? "Fiche verrouillée : le contrat est signé." : "Corriger une erreur ou un oubli de la fiche"}
            style={{ ...barBtn(), opacity: manuscript.registrationLocked ? 0.5 : 1, cursor: manuscript.registrationLocked ? "not-allowed" : "pointer" }}
          >
            ✎ Modifier la fiche
          </button>
        )}
        {canEditFiche && manuscript.isBackCatalogue && !manuscript.registrationLocked && (
          <button
            onClick={() => setRelaunch(true)}
            title="Archivage : faire repasser cet ouvrage du fonds par TOUT le circuit (inscription → mise en page → références → infographie → BAT…), chaque étape marquée."
            style={barBtn()}
          >
            ♻️ Relancer le parcours complet
          </button>
        )}
        {canValidate && manuscript.status.code === "ARCHIVAGE" && !manuscript.sealed && (
          <button onClick={handleSeal} style={barBtn()} title="Archiver définitivement : verrouille le dossier en lecture seule.">
            🔒 Sceller le dossier
          </button>
        )}
        {manuscript.sealed && permissions.has("manuscripts:administration") && (
          <button onClick={handleUnseal} style={barBtn()} title="Rouvrir le dossier scellé (motif obligatoire, tracé).">
            🔓 Rouvrir le dossier
          </button>
        )}
        <span style={{ flex: 1 }} />
        {permissions.has("manuscripts:administration") && (
          <button
            onClick={async () => {
              const ok = await confirm({
                title: "Supprimer le manuscrit",
                message: `Supprimer « ${manuscript.title} » ?`,
                detail: "Suppression logique : le dossier disparaît des listes mais reste conservé en base et l'action est tracée au journal. À n'utiliser que pour un dossier créé par erreur.",
                tone: "danger",
                confirmLabel: "Supprimer",
              });
              if (!ok) return;
              try {
                await deleteManuscript(manuscript.id);
                onBack();
              } catch (e) {
                setError(e instanceof Error ? e.message : "Suppression impossible.");
              }
            }}
            style={barBtn("danger")}
          >
            🗑 Supprimer le manuscrit
          </button>
        )}
      </div>

      <DuplicateTitleBanner manuscriptId={manuscript.id} onOpenManuscript={onOpenManuscript} />

      {manuscript.sealed && (
        <div style={{ background: "var(--eclosion-soft, #eef1f7)", border: "1px solid var(--ink, #0b0b0c)", color: "var(--ink, #0b0b0c)", borderRadius: 8, padding: "10px 14px", fontSize: 13, fontWeight: 600, marginBottom: 12 }}>
          🔒 Dossier scellé — archivé définitivement, en lecture seule. Aucune modification ni retrait de document n'est possible.{" "}
          {permissions.has("manuscripts:administration")
            ? "Utilisez « Rouvrir le dossier » (motif requis) pour corriger."
            : "Seul un administrateur peut le rouvrir."}
        </div>
      )}

      {editFiche && (
        <EditFicheModal
          manuscript={manuscript}
          onClose={() => setEditFiche(false)}
          onSaved={async () => {
            setEditFiche(false);
            setMessage("Fiche corrigée. La modification est tracée au journal.");
            await refresh();
          }}
          onError={(m) => setError(m)}
        />
      )}

      {relaunch && (
        <RelaunchCircuitModal
          manuscript={manuscript}
          onClose={() => setRelaunch(false)}
          onDone={async (msg) => {
            setRelaunch(false);
            setMessage(msg);
            await refresh();
          }}
        />
      )}

      <h1 style={{ fontFamily: "var(--font-title)", fontSize: 20, margin: 0 }}>{manuscript.title}</h1>
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", margin: "2px 0 0" }}>
        <span style={{ fontFamily: "var(--font-mono)", color: "var(--muted)", fontSize: 12 }}>{manuscript.manuscriptNumber}</span>
        {/* Statut = où en est l'ouvrage (ex. « En correction ») : repère immédiat,
            sans détailler le processus interne de l'étape. */}
        <span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12.5, fontWeight: 700, color: "var(--eclosion-dark, #9a7a12)", background: "var(--eclosion-soft, #f6efd8)", border: "1px solid var(--eclosion, #d9b21a)", borderRadius: 999, padding: "2px 11px" }}>
          <span style={{ width: 8, height: 8, borderRadius: "50%", background: "var(--eclosion, #d9b21a)" }} />
          {manuscript.sealed
            ? "Dossier clôturé (scellé)"
            : manuscript.economicModel === "compte_auteur" && manuscript.status.code === "CONTROLE_QUALITE_IMPRESSION"
              ? "Réception et remise à l'auteur"
              : manuscript.status.label}
        </span>
      </div>
      <p style={{ fontSize: 13 }}>
        Auteur : {manuscript.workContributors.map((c) => `${c.partner.firstName} ${c.partner.lastName}`).join(", ")} · Genre :{" "}
        {manuscript.genre?.label ?? "—"} · Responsable : {manuscript.owner.username}
      </p>

      {/* Statut global du CYCLE de correction éditoriale (demande opérateur
          01/10) : visible tant que le cycle n'est pas clôturé, à travers tous les
          allers-retours. Rappelle qu'un seul cycle est ouvert à la fois. */}
      {manuscript.correctionOpen && (
        <div style={{ marginTop: 12, background: "var(--eclosion-soft, #f6efd8)", border: "2px solid var(--eclosion, #D9B21A)", borderRadius: 10, padding: "12px 14px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <div style={{ fontSize: 15, fontWeight: 800, color: "#0B0B0C", letterSpacing: 0.3 }}>🔵 CORRECTION ÉDITORIALE EN COURS</div>
            {manuscript.correctionCycle && (
              <span style={{ fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", fontSize: 12.5, fontWeight: 700, color: "#0B0B0C", background: "#fff", border: "1px solid var(--eclosion, #D9B21A)", borderRadius: 6, padding: "2px 8px" }}>
                Correction #{manuscript.correctionCycle.cycleNumber} · {manuscript.correctionCycle.reference}
              </span>
            )}
          </div>
          <div style={{ fontSize: 12.5, color: "var(--ink)", marginTop: 4, lineHeight: 1.5 }}>
            Un seul cycle de correction est ouvert pour cet ouvrage. Tous les allers-retours (correcteur, éditeur, infographe) appartiennent à ce même cycle — il reste actif jusqu'à sa clôture (validation finale de la correction). Aucune seconde fiche de correction ne peut être créée en parallèle.
          </div>
        </div>
      )}

      {/* Historique des cycles de correction (Phase 2) : référence, statut
          (En cours / Terminée), frise des mouvements et fiche de clôture. */}
      {(manuscript.correctionOpen || stageReached(["CORRECTION"])) && (
        <CorrectionCycleHistoryPanel manuscriptId={manuscript.id} />
      )}

      <SourceFileBlock
        manuscriptId={manuscript.id}
        canDeposit={permissions.has("manuscripts:saisie")}
        onMessage={setMessage}
        onError={setError}
      />

      <PublicationDateBlock
        manuscript={manuscript}
        canEdit={permissions.has("manuscripts:saisie")}
        onSaved={(msg) => handle(async () => {}, msg)}
        onError={setError}
      />

      {/* Segment éditorial : classe l'ouvrage pour la ventilation du chiffre
          d'affaires (livre scolaire & parascolaire vs général & littérature). */}
      {permissions.has("manuscripts:consultation") && (
        <div style={{ background: "var(--card)", border: "1px solid var(--line)", borderRadius: 10, padding: 14, marginTop: 12, display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
          <div style={{ fontSize: 13 }}>
            <span style={{ fontWeight: 600 }}>Segment éditorial</span>
            <span style={{ color: "var(--muted)" }}> — pour la ventilation du chiffre d'affaires</span>
          </div>
          {permissions.has("manuscripts:saisie") ? (
            <select
              value={manuscript.editorialSegment ?? ""}
              onChange={(e) => handle(() => setManuscriptSegment(manuscript.id, e.target.value as EditorialSegment), "Segment éditorial enregistré.")}
              style={{ padding: "6px 10px", borderRadius: 6, border: "1px solid var(--line)", fontSize: 13 }}
            >
              <option value="" disabled>— à classer —</option>
              <option value="scolaire">Livre scolaire &amp; parascolaire</option>
              <option value="general">Livre général &amp; littérature</option>
            </select>
          ) : (
            <span style={{ fontSize: 13, color: manuscript.editorialSegment ? "var(--ink)" : "var(--amber)" }}>
              {manuscript.editorialSegment === "scolaire" ? "Livre scolaire & parascolaire" : manuscript.editorialSegment === "general" ? "Livre général & littérature" : "à classer"}
            </span>
          )}
        </div>
      )}

      <Spine steps={timeline} currentStatusCode={manuscript.status.code} />

      {/* Parcours de production (Lot B) : vue dédiée ✓ / → / 🔒 + progression,
          affichée dès que l'ouvrage est entré en production. */}
      {reachedSteps.has("MISE_EN_PAGE") && (
        <ProductionParcours timeline={timeline} currentStatusCode={manuscript.status.code} />
      )}

      {/* Étapes non applicables (D-075) : cas particuliers (numérique, déjà paru…).
          Réservé aux profils qui valident les étapes. */}
      {canValidate && (
        <NotApplicableSteps manuscriptId={manuscript.id} timeline={timeline} onChanged={() => { void refresh(); }} />
      )}

      {/* Retours de correction (lecture seule) : consultables sur la fiche
          globale APRÈS l'étape Correction (en production, stock…). Pendant la
          correction, le cycle complet est déjà affiché plus bas. Se masque seul
          s'il n'y a aucun retour. */}
      {manuscript.status.code !== "CORRECTION" && (permissions.has("manuscripts:consultation") || permissions.has("tasks:consultation")) && (
        <CorrectionReturns manuscriptId={manuscript.id} />
      )}

      {/* À l'INFOGRAPHIE : l'infographe récupère la MAQUETTE déposée par le
          maquettiste (livrable de la mise en page), pour caler la couverture. */}
      {manuscript.status.code === "INFOGRAPHIE" && (permissions.has("manuscripts:consultation") || permissions.has("tasks:consultation")) && (
        <IncomingDeliverable manuscriptId={manuscript.id} fromStepCode="MISE_EN_PAGE" title="Maquette reçue de la mise en page" />
      )}

      {message && (
        <div style={{ background: "var(--eclosion-soft)", color: "var(--eclosion)", borderRadius: 6, padding: "8px 12px", fontSize: 13, marginTop: 12 }}>
          {message}
        </div>
      )}
      {error && (
        <div style={{ background: "var(--alert-soft)", color: "var(--alert)", borderRadius: 6, padding: "8px 12px", fontSize: 13, marginTop: 12 }}>
          {error}
        </div>
      )}

      <div id="fiche-actions" style={{ background: "var(--card)", border: "1px solid var(--line)", borderRadius: 10, padding: 18, marginTop: 20, scrollMarginTop: 12 }}>
        <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 10 }}>Étape courante : {manuscript.status.label}</div>

        {/* « Confier l'étape » directement sur la fiche (demande opérateur 03/10,
            cas « Rêver en Afrique ») : les profils habilités (direction, resp.
            production/infographie) choisissent ici la personne responsable de
            l'étape courante — ex. confier l'attribution des références à un
            infographe — sans passer par la liste par étape. L'encart se masque
            tout seul aux étapes qui ne se confient pas nominativement. */}
        {canValidate && <StepAssigneeControl manuscriptId={manuscript.id} canAssign={canValidate} display="block" />}

        {/* Infographe de production OBLIGATOIRE avant la correction (D-144). Aux
            étapes éditoriales (planification → correction), si l'infographe n'est
            pas désigné, on l'exige ici — l'ouvrage ne peut pas partir en correction
            sans lui (verrou backend). Corrige aussi les ouvrages déjà en correction
            sans infographe. Désignation à VERIF_ADMIN gérée par son propre champ. */}
        {["PLANIFICATION", "EXPERTISE", "REECRITURE", "CORRECTION"].includes(manuscript.status.code) && (
          <ProductionInfographeDesigner
            manuscriptId={manuscript.id}
            canEdit={canValidate || permissions.has("manuscripts:saisie") || permissions.has("tasks:saisie")}
            onChanged={refresh}
            onError={setError}
          />
        )}

        {/* Un manuscrit resté à « Réception » (donnée ancienne : la création
            fait normalement passer directement à la vérification) : bouton pour
            le débloquer vers la vérification administrative. */}
        {manuscript.status.code === "RECEPTION" && canValidate && (
          <div style={{ display: "flex", gap: 8 }}>
            <ActionButton
              onClick={() =>
                confirmThenAdvance(
                  {
                    title: "Valider la réception",
                    message: "Confirmer la réception de ce manuscrit ?",
                    detail: "Le manuscrit passera à la vérification administrative.",
                    confirmLabel: "Réception confirmée",
                  },
                  () => validateStep(manuscript.id, "RECEPTION", { outcome: "conforme" }),
                )
              }
            >
              Réception confirmée
            </ActionButton>
          </div>
        )}

        {manuscript.status.code === "VERIF_ADMIN" && canValidate && (
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "flex-end" }}>
            <label style={{ fontSize: 12, display: "flex", flexDirection: "column", gap: 4 }}>
              <span>Infographe en charge de la production <span style={{ color: "var(--danger, #B23A2E)" }}>*</span></span>
              <select
                value={evalInfographeId}
                onChange={(e) => setEvalInfographeId(e.target.value)}
                style={{ padding: "7px 9px", border: "1px solid var(--line)", borderRadius: 8, fontSize: 13, minWidth: 220 }}
              >
                <option value="">— Choisir l'infographe —</option>
                {evalInfographes.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
              </select>
            </label>
            <ActionButton
              disabled={!evalInfographeId}
              onClick={() =>
                confirmThenAdvance(
                  {
                    title: "Envoyer en évaluation",
                    message: "Confirmer que le dossier est conforme et l'envoyer au comité de lecture ?",
                    detail: `L'ouvrage part en évaluation ; l'infographe désigné en suivra la production.`,
                    confirmLabel: "Envoyer en évaluation",
                  },
                  () => validateStep(manuscript.id, "VERIF_ADMIN", { outcome: "conforme", infographe_id: evalInfographeId }),
                )
              }
            >
              Dossier conforme
            </ActionButton>
            <SecondaryButton
              onClick={() =>
                confirmThen(
                  {
                    title: "Dossier incomplet",
                    message: "Signaler ce dossier comme incomplet ?",
                    detail: "Le secrétariat sera notifié ; le passage à l'étape suivante reste bloqué.",
                    confirmLabel: "Signaler incomplet",
                  },
                  () => validateStep(manuscript.id, "VERIF_ADMIN", { outcome: "incomplet", observations: "Pièces manquantes" }),
                  "Dossier incomplet : le secrétariat a été notifié.",
                )
              }
            >
              Dossier incomplet
            </SecondaryButton>
          </div>
        )}

        {manuscript.status.code === "COMITE_LECTURE" && canAssignReader && (
          <AssignReaderForm
            manuscriptId={manuscript.id}
            onAssigned={() => handle(async () => {}, "Lecteur affecté.")}
            onError={setError}
          />
        )}

        {manuscript.status.code === "COMITE_LECTURE" && canAssignReader && (
          <AiReadingLauncher manuscriptId={manuscript.id} workType="evaluation" stepCode="COMITE_LECTURE" title="Relecture IA — Rapport d'évaluation" />
        )}

        {manuscript.status.code === "COMITE_LECTURE" && canCloseCommittee && (
          <div style={{ marginTop: 12 }}>
            <SecondaryButton
              onClick={() =>
                confirmThen(
                  {
                    title: "Clore le comité",
                    message: "Clore le comité de lecture et passer à la décision éditoriale ?",
                    detail: "Les lectures encore en attente seront annulées.",
                    confirmLabel: "Clore le comité",
                  },
                  () => closeReadingCommittee(manuscript.id),
                  "Comité clos : le manuscrit passe à la décision éditoriale.",
                )
              }
            >
              Clore le comité et passer à la décision
            </SecondaryButton>
            <p style={{ fontSize: 12, color: "var(--muted)", margin: "6px 0 0" }}>
              Annule les lectures encore en attente et transmet le dossier à la décision éditoriale (au moins un rapport de lecture doit être remis).
            </p>
          </div>
        )}

        {show("committee") && permissions.has("comite_lecture:consultation") && (
          <ReadingEvaluationsSection
            manuscriptId={manuscript.id}
            canManage={canAssignReader}
            onChanged={() => refresh().catch((e) => setError(e.message))}
          />
        )}

        {show("authors") && permissions.has("manuscripts:consultation") && (
          <AuthorFilesSection manuscriptId={manuscript.id} canManage={permissions.has("manuscripts:saisie")} />
        )}

        {manuscript.status.code === "DECISION_EDITORIALE" && canDecide && (
          <EditorialDecisionForm
            manuscriptId={manuscript.id}
            confirm={confirm}
            onDecided={() => advanceAfterValidation(false)}
            onError={setError}
          />
        )}

        {/* Lettre officielle à l'auteur : dès qu'une décision donnant lieu à une
            lettre a été prise, on peut la (ré)imprimer à l'en-tête de la maison. */}
        {canDecide && <DecisionLetterCard manuscriptId={manuscript.id} />}

        {/* Planification du projet : modifiable par le Directeur éditorial et
            l'Assistant éditorial (manuscripts:saisie) — ou le chef de projet
            (tasks:saisie) — à TOUTE étape tant que l'ouvrage n'est pas à
            l'archivage (demande opérateur 01/10). À la Planification, tout le
            monde la voit (lecture) ; aux autres étapes, seuls ceux qui peuvent
            l'éditer l'affichent (pas de fouillis pour les exécutants). */}
        {manuscript.status.code !== "ARCHIVAGE" && (manuscript.status.code === "PLANIFICATION" || canManagePlan) && (
          <SectionErrorBoundary
            fallback={
              <div style={{ background: "#fff", border: "1px solid var(--line)", borderRadius: 12, padding: 16 }}>
                <h3 style={{ margin: "0 0 8px", fontSize: 15 }}>Planification du projet</h3>
                <div style={{ background: "#fbf3e0", color: "var(--warn, #B87400)", border: "1px solid #eddcae", borderRadius: 8, padding: "10px 12px", fontSize: 13 }}>
                  La carte du planning n'a pas pu s'afficher. Rechargez la page (Ctrl+Maj+R). Vos données ne sont pas perdues.
                </div>
              </div>
            }
          >
            <ProjectPlanSection
              manuscriptId={manuscript.id}
              manuscriptTitle={manuscript.title}
              manuscriptNumber={manuscript.manuscriptNumber}
              canManage={canManagePlan}
            />
          </SectionErrorBoundary>
        )}

        {manuscript.status.code === "PLANIFICATION" && (
          <>
            {/* Deux dépôts de fichiers propres à cette étape : le manuscrit qui
                partira en correction éditoriale, et le fichier des couvertures
                (1ère + dos + 4ᵉ). */}
            <StartingProofPanel manuscriptId={manuscript.id} canManage={permissions.has("manuscripts:saisie") || permissions.has("tasks:saisie")} />
          </>
        )}

        {/* Acceptation sous conditions (audit éditorial, point n°2) : suivi des
            conditions à lever avant l'entrée en production (mise en page). */}
        {(permissions.has("decision_editoriale:consultation") || canDecide || !!roles?.has("ASSISTANT_EDITORIAL")) && manuscript.status.stepOrder >= PLANIFICATION_STEP_ORDER && manuscript.status.stepOrder < MISE_EN_PAGE_STEP_ORDER && (
          <AcceptanceConditionsPanel manuscriptId={manuscript.id} canManage={canDecide || !!roles?.has("ASSISTANT_EDITORIAL")} confirm={confirm} onError={setError} />
        )}

        {confieAutrui && (
          <div style={{ background: "var(--ivory, #FAF8F2)", border: "1px solid var(--eclosion, #D9B21A)", borderRadius: 8, padding: "11px 13px", marginBottom: 12 }}>
            <div style={{ fontSize: 13, color: "var(--ink)", lineHeight: 1.5 }}>
              📁 <strong>Dossier confié à {manuscript.currentAssignee?.username}.</strong> Vous le <strong>consultez</strong> — les modifications sont verrouillées pour ne pas empiéter sur son travail.
            </div>
            {manuscript.canTakeOver ? (
              <div style={{ marginTop: 9 }}>
                <label style={{ display: "block", fontSize: 12, color: "var(--muted)", marginBottom: 4 }}>
                  Pour intervenir, <strong>prenez le dossier</strong> (motif obligatoire — action tracée au journal, {manuscript.currentAssignee?.username} sera notifié) :
                </label>
                <textarea
                  value={takeoverMotif}
                  onChange={(e) => setTakeoverMotif(e.target.value)}
                  rows={2}
                  placeholder="Ex. : maquettiste absent, échéance imprimeur demain — je reprends la mise en page."
                  style={{ width: "100%", padding: "8px 10px", border: "1px solid var(--line)", borderRadius: 6, fontSize: 13, fontFamily: "inherit", boxSizing: "border-box" }}
                />
                <button
                  type="button"
                  disabled={takeoverBusy || takeoverMotif.trim().length < 5}
                  onClick={handleTakeOver}
                  style={{ marginTop: 6, background: "var(--eclosion, #D9B21A)", color: "#0B0B0C", border: "none", borderRadius: 6, padding: "7px 14px", fontSize: 13, fontWeight: 700, cursor: takeoverBusy || takeoverMotif.trim().length < 5 ? "not-allowed" : "pointer", opacity: takeoverBusy || takeoverMotif.trim().length < 5 ? 0.6 : 1 }}
                >
                  {takeoverBusy ? "Reprise…" : "Prendre le dossier"}
                </button>
              </div>
            ) : (
              <div style={{ marginTop: 6, fontSize: 12, color: "var(--muted)" }}>Seul un responsable peut prendre ce dossier confié à un collègue.</div>
            )}
          </div>
        )}

        {manuscript.status.code === "CORRECTION" && !confieAutrui && (
          <div style={{ background: "var(--eclosion-soft)", border: "1px solid var(--eclosion)", borderRadius: 8, padding: "10px 13px", fontSize: 12.5, color: "var(--ink)", marginBottom: 12 }}>
            <strong>Étape de correction — dans l'ordre :</strong>
            <ol style={{ margin: "6px 0 0", paddingLeft: 18, lineHeight: 1.6 }}>
              <li>Le correcteur dépose le manuscrit corrigé dans « Correction et versions » (plus bas) et signale ses points bloquants.</li>
              <li>Les points bloquants sont levés (sinon la validation est refusée).</li>
              <li>Vous validez l'étape ci-dessous — le manuscrit passe alors à la mise en page.</li>
            </ol>
          </div>
        )}

        {GENERIC_VALIDATION_STEPS.includes(manuscript.status.code) && (
          <StepAttachments
            manuscriptId={manuscript.id}
            stepLabel={manuscript.status.label}
            canDeposit={canEditFiche && !confieAutrui}
            onError={setError}
          />
        )}

        {/* PLANIFICATION : plus de dépôt de fichier de planning — le planning est
            saisi dans « Planification du projet » (ProjectPlanSection) ci-dessus. */}
        {GENERIC_VALIDATION_STEPS.includes(manuscript.status.code) && manuscript.status.code !== "PLANIFICATION" && (
          <StepDeliverableBlock
            manuscriptId={manuscript.id}
            stepCode={manuscript.status.code}
            // Aux étapes à DOUBLE signature, le préparateur (infographe bat:saisie,
            // impression printing:saisie) doit pouvoir DÉPOSER les fichiers (intérieur
            // + couverture, scans) même quand le dossier est confié au validateur —
            // c'est lui qui prépare le bon à tirer (D-107).
            canManage={
              ((canEditFiche || permissions.has("tasks:saisie")) && !confieAutrui)
              || (manuscript.status.code === "VALIDATION_BAT" && permissions.has("bat:saisie"))
              || (manuscript.status.code === "IMPRESSION" && permissions.has("printing:saisie"))
            }
          />
        )}

        {/* À l'étape Impression : la rubrique opérationnelle « Impression et
            fabrication » (devis, bon de commande, réception) est présentée ICI,
            juste au-dessus du feu vert « Valider l'impression » (demande opérateur). */}
        {manuscript.status.code === "IMPRESSION" && canSeePrinting && (
          <div style={{ marginTop: 12 }}>
            <ImpressionHandoffBlock manuscriptId={manuscript.id} />
            {/* À l'étape Impression : devis + bon de commande uniquement. La
                réception/contrôle qualité/mise en stock appartient à l'étape
                suivante « Réception et mise en stock » (D-056) — on la masque
                donc ici (canReceiveStock=false). */}
            <PrintingSection
              manuscriptId={manuscript.id}
              canManage={permissions.has("printing:saisie")}
              canValidate={permissions.has("printing:validation")}
              canManageBon={bonFunctions.length > 0}
              canReceiveStock={false}
              bonFunctions={bonFunctions}
            />
          </div>
        )}

        {GENERIC_VALIDATION_STEPS.includes(manuscript.status.code)
          // Étapes à DOUBLE validation (BAT Final, Impression) : l'opérateur de
          // production habilité (bat:saisie / printing:saisie) voit le panneau
          // pour poser la 1re signature ; la Direction générale (canValidate) le
          // voit pour contre-valider — MÊME quand l'ouvrage lui est confié.
          && (canValidate || manuscript.canSelfClose
              || (manuscript.status.code === "VALIDATION_BAT" && permissions.has("bat:saisie"))
              || (manuscript.status.code === "IMPRESSION" && permissions.has("printing:saisie")))
          && (!confieAutrui
              || (canValidate && OPTIONAL_DECISION_STEPS.includes(manuscript.status.code))
              // Double signature : le PRÉPARATEUR (bat:saisie / printing:saisie) pose
              // la 1re signature MÊME quand le dossier est confié au validateur (le
              // DG). Avant, seule la contre-validation (canValidate) passait ici, ce
              // qui empêchait l'infographe de signer/déposer (D-107).
              || (manuscript.status.code === "VALIDATION_BAT" && (canValidate || permissions.has("bat:saisie")))
              || (manuscript.status.code === "IMPRESSION" && (canValidate || permissions.has("printing:saisie")))) && (
          <>
            <GenericStepValidation
              manuscriptId={manuscript.id}
              manuscriptTitle={manuscript.title}
              stepCode={manuscript.status.code}
              authorAccount={manuscript.economicModel === "compte_auteur"}
              reloadToken={reloadToken}
              confirm={confirm}
              onValidated={(_status, opts) => advanceAfterValidation(opts?.confided ?? false)}
              onPending={(msg) => { setMessage(msg); void refresh(); }}
              onError={setError}
              prereqLabel={stepPrereq?.label ?? null}
              prereqCanSee={canSeePrereq}
              prereqOpen={prereqOpen}
              onGoToPrereq={() => setPrereqOpen((v) => !v)}
            />
            {/* Le pré-requis s'ouvre SUR PLACE, juste sous le rappel : on remplit
                la fiche technique / la liste ISBN sans quitter le panneau ni
                chercher la section ailleurs dans la page. */}
            {prereqInlineProduction && (
              <div style={{ marginTop: 10 }}>
                <ProductionSection manuscriptId={manuscript.id} canManage={permissions.has("production:saisie")} startOpen />
              </div>
            )}
            {prereqInlineIsbn && (
              <div style={{ marginTop: 10 }}>
                <IsbnSection manuscriptId={manuscript.id} canManage={permissions.has("isbn:saisie")} startOpen onOpenManuscript={onOpenManuscript} manuscriptTitle={manuscript.title} manuscriptNumber={manuscript.manuscriptNumber} />
              </div>
            )}
          </>
        )}

        {!["RECEPTION", "VERIF_ADMIN", "COMITE_LECTURE", "DECISION_EDITORIALE", ...GENERIC_VALIDATION_STEPS].includes(
          manuscript.status.code,
        ) && (
          <p style={{ fontSize: 13, color: "var(--muted)" }}>
            Aucune action disponible à cette étape (étape terminale ou pilotée ailleurs).
          </p>
        )}

        {/* Retour arrière : corriger une étape validée par erreur. Réservé aux
            profils habilités à valider (comme la validation elle-même). */}
        {canValidate && manuscript.status.stepOrder > 1 && manuscript.status.code === "VALIDATION_BAT" && (
          // Au BAT Final, la décision de la DG est « Contre-valider » ou « Refuser »
          // (D-140) : le retour arrière n'est qu'une correction technique, on le
          // garde accessible mais discret pour ne pas le confondre avec un refus.
          <div style={{ marginTop: 14, textAlign: "center" }}>
            <button
              type="button"
              onClick={() =>
                confirmThen(
                  {
                    title: "Revenir à l'étape précédente ?",
                    message: `Confirmez-vous de ramener « ${manuscript.title} » à l'étape précédant « ${manuscript.status.label} » ?`,
                    detail: "⚠ À n'utiliser que pour corriger une validation faite PAR ERREUR (pour un BAT qui ne convient pas, utilisez plutôt « Refuser et renvoyer à l'infographie »). L'étape « " + manuscript.status.label + " » est annulée et l'étape précédente redevient active. Action tracée au journal.",
                    tone: "danger",
                    confirmLabel: "Oui, revenir en arrière",
                  },
                  () => revertManuscriptStep(manuscript.id),
                  "Manuscrit ramené à l'étape précédente.",
                )
              }
              style={{ background: "none", border: "none", color: "var(--muted)", fontSize: 12.5, textDecoration: "underline", cursor: "pointer", minHeight: 40, padding: "4px 8px" }}
            >
              Autres actions : revenir à l'étape précédente (correction d'erreur)
            </button>
          </div>
        )}
        {canValidate && manuscript.status.stepOrder > 1 && manuscript.status.code !== "VALIDATION_BAT" && (
          <div style={{ marginTop: 16, paddingTop: 12, borderTop: "1px dashed var(--line)" }}>
            <button
              onClick={() =>
                confirmThen(
                  {
                    title: "Revenir à l'étape précédente ?",
                    message: `Confirmez-vous de ramener « ${manuscript.title} » à l'étape précédant « ${manuscript.status.label} » ?`,
                    detail: "⚠ À n'utiliser que pour corriger une validation faite PAR ERREUR. Conséquences : l'étape « " + manuscript.status.label + " » est annulée, l'étape précédente redevient active, et le travail lié à l'étape en cours peut être à refaire. Action tracée au journal. Ne rien faire si vous n'êtes pas sûr.",
                    tone: "danger",
                    confirmLabel: "Oui, revenir en arrière",
                  },
                  () => revertManuscriptStep(manuscript.id),
                  "Manuscrit ramené à l'étape précédente.",
                )
              }
              style={{ background: "#fff", color: "var(--alert)", border: "1px solid var(--alert)", borderRadius: 6, padding: "7px 13px", fontSize: 12.5, cursor: "pointer" }}
            >
              ↩ Revenir à l'étape précédente
            </button>
            <p style={{ fontSize: 11.5, color: "var(--muted)", margin: "6px 0 0" }}>
              Corrige une étape validée par erreur (l'étape précédente redevient active).
            </p>
          </div>
        )}
      </div>

      {/* À l'étape BAT Final, la préparation du bon à tirer (dépôt du fichier
          final, liste de contrôle, scan signé, signature) s'affiche DIRECTEMENT
          sous le panneau de validation — plus besoin de la chercher ni de
          défiler (demande opérateur 15/10). */}
      {manuscript.status.code === "VALIDATION_BAT"
        && (permissions.has("bat:consultation") || permissions.has("bat:saisie") || permissions.has("bat:validation")) && (
        <BatSection
          manuscriptId={manuscript.id}
          // BAT Final = étape à DEUX intervenants (l'infographe PRÉPARE/dépose et
          // pose la 1re signature ; la Direction générale CONTRE-VALIDE). Le dépôt
          // ne doit donc PAS être verrouillé par « dossier confié à autrui » : le
          // backend n'exige que « bat:saisie » pour déposer/signer (D-107).
          canManage={permissions.has("bat:saisie")}
          canValidate={permissions.has("bat:validation")}
        />
      )}

      {/* Bandeau de focalisation : indique qu'on ne voit que l'étape d'origine,
          et propose d'afficher toute la fiche. */}
      {focus && (
        <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", background: "var(--eclosion-soft)", border: "1px solid var(--eclosion)", borderRadius: 8, padding: "8px 12px", fontSize: 12.5, marginTop: 12 }}>
          <span style={{ color: "var(--ink)" }}>
            {activeFocus ? <>Vue centrée sur <strong>{FOCUS_LABELS[focus]}</strong> — seules les tâches de cette étape sont affichées.</> : <>Vous voyez <strong>toute la fiche</strong>.</>}
          </span>
          <button onClick={() => setShowAll((v) => !v)} style={{ marginLeft: "auto", background: "#fff", border: "1px solid var(--eclosion)", color: "var(--eclosion-dark, #9a7a12)", borderRadius: 6, padding: "4px 10px", fontSize: 12, fontWeight: 600, cursor: "pointer" }}>
            {showAll ? `↩ Revenir à « ${FOCUS_LABELS[focus]} »` : "Voir toute la fiche"}
          </button>
        </div>
      )}

      {show("contracts") && manuscript.status.stepOrder >= CONTRACTUALISATION_STEP_ORDER && permissions.has("contracts:consultation") && (
        <ContractsSection
          manuscriptId={manuscript.id}
          defaultPartnerId={manuscript.workContributors[0]?.partner.id ?? ""}
          canCreate={permissions.has("contracts:saisie")}
          canValidate={permissions.has("contracts:validation")}
          canRemitAuthor={permissions.has("stock:saisie")}
        />
      )}

      {show("contracts") && permissions.has("manuscripts:consultation") && (
        <FundingCheckpoint
          manuscriptId={manuscript.id}
          fundingMode={manuscript.fundingMode ?? "publisher"}
          quoteDecision={manuscript.quoteDecision ?? "pending"}
          quoteDecisionNote={manuscript.quoteDecisionNote}
          canManage={permissions.has("manuscripts:saisie")}
          onChanged={() => refresh().catch((e) => setError(e.message))}
        />
      )}

      {/* Demandes à la Finance depuis la fiche : devis / facture frais de dépôt. */}
      {show("contracts") && permissions.has("manuscripts:consultation") && (
        <FinanceRequestCard manuscriptId={manuscript.id} canRequest={permissions.has("manuscripts:saisie")} />
      )}

      {show("finance") && permissions.has("finance:consultation") && (
        <EditorialQuotesSection
          manuscriptId={manuscript.id}
          defaultPartnerId={manuscript.workContributors[0]?.partner.id ?? ""}
          canCreate={permissions.has("finance:saisie")}
          canValidate={permissions.has("finance:validation")}
          canAdmin={permissions.has("finance:administration")}
        />
      )}

      {/* Circuit devis : côté Éditorial (devis transmis par la Finance pour cet
          ouvrage). Visible sur les rubriques Contrats/Finance pour l'éditorial. */}
      {(show("finance") || show("contracts")) && (permissions.has("manuscripts:saisie") || permissions.has("manuscripts:validation")) && (
        <EditorialQuotesInbox manuscriptId={manuscript.id} />
      )}

      {/* Espace de travail éditorial (tâches, cycle de correction, assistants IA
          Expertise / Réécriture / Correction) : visible en « vue centrée » sur
          ces rubriques OU, quel que soit l'endroit d'où l'ouvrage a été ouvert,
          dès que l'ouvrage EST à l'une de ces étapes (pour que les branchements
          IA apparaissent toujours au bon endroit). */}
      {(((show("correction") || show("expertise") || show("reecriture")) && manuscript.status.stepOrder >= PLANIFICATION_STEP_ORDER)
        || ["EXPERTISE", "REECRITURE", "CORRECTION"].includes(manuscript.status.code))
        && canSeeEditorialWorkspace && (
        <>
          <TasksSection manuscriptId={manuscript.id} canManage={permissions.has("tasks:saisie")} />
          <CorrectionCyclePanel manuscriptId={manuscript.id} manuscriptTitle={manuscript.title} canManage={canUseEditorialTools} />
          {canUseEditorialTools && (
            <>
              {/* Chaque assistant IA n'apparaît QU'À son étape (demande opérateur
                  12/09/2026) : Correction en Correction, Expertise en Expertise,
                  Réécriture en Réécriture. */}
              {manuscript.status.code === "CORRECTION" && (
                <>
                  <AiReadingLauncher manuscriptId={manuscript.id} workType="correction_1" stepCode="CORRECTION" title="Relecture IA — BAT1" hint="Produit aussi le manuscrit corrigé BAT1 (à intégrer par le correcteur). Coût plus élevé qu'un simple rapport." />
                  <AiReadingLauncher manuscriptId={manuscript.id} workType="correction_2" stepCode="CORRECTION" title="Relecture IA — BAT2" hint="Produit aussi le manuscrit corrigé BAT2 (à intégrer par le correcteur). Coût plus élevé qu'un simple rapport." />
                  <AiReadingLauncher manuscriptId={manuscript.id} workType="couverture" stepCode="CORRECTION" title="Relecture IA — Couverture (1ʳᵉ, dos, 4ᵉ)" askCoverPass hint="Choisissez le passage : BAT1 (1ᵉʳ) ou BAT2. Au BAT2, l'IA reçoit le rapport du BAT précédent, vérifie les intégrations, ce qui manque et les améliorations." />
                </>
              )}
              {/* Assistant IA « Expertise scientifique » — uniquement à l'étape Expertise. */}
              {manuscript.status.code === "EXPERTISE" && (
                <AiReadingLauncher
                  manuscriptId={manuscript.id}
                  workType="expertise"
                  stepCode="EXPERTISE"
                  title="🤖 Expertise scientifique IA"
                  hint="Produit un rapport d'expertise scientifique (grille en 18 points, Constat/Problème/Explication/Recommandation) + une proposition d'avis assistée par IA. Aide à la décision — jamais une expertise humaine. Choisissez les objectifs ci-dessous ou précisez le domaine scientifique."
                  presetGroups={[
                    { title: "Expertise ciblée (cumulable)", options: ["Analyse de la problématique", "Analyse des objectifs", "Analyse des hypothèses", "Analyse de la méthodologie", "Analyse de la cohérence scientifique", "Analyse de la structure", "Analyse de la qualité argumentative", "Analyse des résultats", "Analyse de la discussion", "Analyse des références bibliographiques", "Identification des affirmations nécessitant des sources", "Identification des incohérences", "Identification des contradictions", "Identification des lacunes scientifiques", "Analyse des limites du travail"] },
                    { title: "Expertise complète", options: ["Expertise scientifique complète (analyse structurée de tout le document)"] },
                  ]}
                />
              )}
              {/* Assistant IA « Réécriture » — uniquement à l'étape Réécriture. */}
              {manuscript.status.code === "REECRITURE" && (
                <AiReadingLauncher
                  manuscriptId={manuscript.id}
                  workType="reecriture"
                  stepCode="REECRITURE"
                  title="🤖 Réécriture IA"
                  hint="Produit une VERSION RÉÉCRITE (l'original est conservé, jamais écrasé) + un rapport de réécriture. Choisissez le type et le degré de préservation de la voix ci-dessous ; vous pouvez aussi cibler des paragraphes dans la consigne."
                  presetGroups={[
                    { title: "Type de réécriture", options: ["Correction linguistique", "Amélioration stylistique", "Réécriture approfondie", "Réécriture académique", "Réécriture professionnelle"] },
                    { title: "Préserver la voix de l'auteur", options: ["Préservation de la voix : minimale", "Préservation de la voix : modérée", "Préservation de la voix : importante"] },
                  ]}
                />
              )}
            </>
          )}
          <CorrectionSection manuscriptId={manuscript.id} canManage={permissions.has("tasks:saisie")} />
          {/* Corbeille du dossier : productions IA / versions de travail retirées,
              restaurables. Masquée tant qu'elle est vide (cahier des charges §45). */}
          <AiTrashSection manuscriptId={manuscript.id} />
        </>
      )}

      {show("production") && stageReached(["MISE_EN_PAGE", "INFOGRAPHIE"]) && manuscript.status.stepOrder >= MISE_EN_PAGE_STEP_ORDER && permissions.has("production:consultation") && (
        // La maquette se dépose à UN SEUL endroit : « Livrable de l'étape —
        // Maquette mise en page » (plus haut). L'ancien bloc « Maquette — mise
        // en page » (dépôt parallèle débranché) a été retiré pour éviter le
        // double emploi et l'incohérence « à remettre ».
        // Évite le doublon quand la fiche technique est déjà dépliée dans le
        // panneau de validation ci-dessus.
        !prereqInlineProduction && (
          <ProductionSection manuscriptId={manuscript.id} canManage={permissions.has("production:saisie") && !confieAutrui} />
        )
      )}

      {show("isbn") && stageReached(["ATTRIBUTION_REFERENCES"]) && manuscript.status.stepOrder >= MISE_EN_PAGE_STEP_ORDER && permissions.has("isbn:consultation") && !prereqInlineIsbn && (
        <IsbnSection manuscriptId={manuscript.id} canManage={permissions.has("isbn:saisie") && !confieAutrui} onOpenManuscript={onOpenManuscript} manuscriptTitle={manuscript.title} manuscriptNumber={manuscript.manuscriptNumber} />
      )}

      {show("bat") && stageReached(["VALIDATION_BAT"]) && manuscript.status.stepOrder >= MISE_EN_PAGE_STEP_ORDER && (permissions.has("bat:consultation") || permissions.has("bat:saisie") || permissions.has("bat:validation")) && (
        <>
          {/* Le BAT REÇOIT (lecture seule) la maquette du maquettiste et la
              couverture de l'infographe — les mêmes livrables, un seul dépôt en
              amont ; il ne les redépose pas. */}
          <IncomingDeliverable manuscriptId={manuscript.id} fromStepCode="MISE_EN_PAGE" title="Maquette reçue de la mise en page" />
          <IncomingDeliverable manuscriptId={manuscript.id} fromStepCode="INFOGRAPHIE" title="Couverture reçue de l'infographie" />
          <BatHandoffBlock
            manuscriptId={manuscript.id}
            canDeposit={permissions.has("bat:saisie") && !confieAutrui}
            onMessage={setMessage}
            onError={setError}
          />
          {/* À l'étape VALIDATION_BAT, le bon à tirer est affiché PLUS HAUT,
              juste sous le panneau de validation (évite le doublon). Ici on ne
              le montre qu'aux étapes suivantes (impression…), pour relecture. */}
          {manuscript.status.code !== "VALIDATION_BAT" && (
            <BatSection
              manuscriptId={manuscript.id}
              canManage={permissions.has("bat:saisie") && !confieAutrui}
              canValidate={permissions.has("bat:validation") && !confieAutrui}
            />
          )}
          {permissions.has("bat:saisie") && (
            <AiReadingLauncher manuscriptId={manuscript.id} workType="couverture" stepCode="VALIDATION_BAT" title="Relecture IA — Couverture (BAT Final)" />
          )}
        </>
      )}

      {/* À l'étape IMPRESSION, cette rubrique est déjà affichée plus haut (dans le
          panneau d'étape, au-dessus de « Valider l'impression »). Ici, on la montre
          aux étapes suivantes (Contrôle qualité…) pour le suivi/l'historique. */}
      {show("printing") && (stageReached(["IMPRESSION", "CONTROLE_QUALITE_IMPRESSION"]) || manuscript.status.code === "CONTROLE_QUALITE_IMPRESSION") && manuscript.status.code !== "IMPRESSION" && manuscript.status.stepOrder >= MISE_EN_PAGE_STEP_ORDER && canSeePrinting && (
        <>
          <ImpressionHandoffBlock manuscriptId={manuscript.id} />
          <PrintingSection
            manuscriptId={manuscript.id}
            canManage={permissions.has("printing:saisie")}
            canValidate={permissions.has("printing:validation")}
            canManageBon={bonFunctions.length > 0}
            canReceiveStock={canReceiveStock}
            bonFunctions={bonFunctions}
            economicModel={manuscript.economicModel ?? null}
            onEconomicModelChanged={() => { void refresh(); }}
            // D-067 : à l'étape « Réception · contrôle qualité · mise en stock »,
            // l'Impression est une étape SÉPARÉE, déjà faite plus haut. Cette
            // rubrique ne montre donc QUE le modèle économique + la réception /
            // contrôle qualité / entrée en stock (ou remise à l'auteur) : pas de
            // devis ni de bons de commande (ils appartiennent à l'Impression).
            receptionOnly
            anchorId="fiche-reception"
            // Ouvert d'emblée à l'étape « Réception et mise en stock » (ou quand on
            // arrive depuis « Mon espace Stock & magasin ») : la réception /
            // contrôle qualité / entrée en stock (ou remise à l'auteur) est visible
            // sans avoir à déplier (D-066).
            defaultOpen={activeFocus === "stock" || manuscript.status.code === "CONTROLE_QUALITE_IMPRESSION"}
            // Clôture de l'étape DEPUIS la carte de réception (D-079) : proposée
            // seulement quand l'étape courante EST la réception et que l'utilisateur
            // peut la clôturer. Lève l'incohérence « tout est fait mais EN COURS ».
            onCloseStep={
              manuscript.status.code === "CONTROLE_QUALITE_IMPRESSION" && (canValidate || manuscript.canSelfClose)
                ? () =>
                    confirmThenAdvance(
                      {
                        title: "Clôturer l'étape",
                        message: `Clôturer « ${manuscript.economicModel === "compte_auteur" ? "Réception et remise à l'auteur" : "Réception et mise en stock"} » et passer à la suite ?`,
                      },
                      () => validateStep(manuscript.id, "CONTROLE_QUALITE_IMPRESSION", {}),
                    )
                : undefined
            }
            stepCloseLabel={manuscript.economicModel === "compte_auteur" ? "Valider la réception et remise à l'auteur" : "Valider la réception et mise en stock"}
          />
        </>
      )}

      {/* Stock de l'ouvrage (table + mise en stock directe de secours) : placé
          APRÈS la réception / contrôle qualité / entrée en stock (D-061), pour que
          l'étape se lise dans l'ordre et que « Ajouter au stock » reste un secours. */}
      {/* Masqué pour un compte d'auteur : les exemplaires sont remis à l'auteur,
          l'ouvrage n'entre jamais en stock (retour opérateur). */}
      {permissions.has("stock:consultation") && show("stock") && manuscript.economicModel !== "compte_auteur" && (
        <ManuscriptStockSection manuscriptId={manuscript.id} canManage={permissions.has("stock:saisie")} />
      )}

      {/* « Vie du livre » (D-074) : tableau de bord d'exploitation du titre, dès
          qu'il est entré en réception / mise en stock (il a une vie commerciale). */}
      {permissions.has("manuscripts:consultation") && reachedSteps.has("CONTROLE_QUALITE_IMPRESSION") && (show("stock") || show("printing")) && (
        <BookLifeSection manuscriptId={manuscript.id} />
      )}

      {/* Site vitrine : publication de l'ouvrage sur la boutique WordPress
          (action du maquettiste), à partir de la mise en page. */}
      {show("production") && stageReached(["MISE_EN_PAGE", "INFOGRAPHIE"]) && manuscript.status.stepOrder >= MISE_EN_PAGE_STEP_ORDER && permissions.has("manuscripts:consultation") && (
        <SitePublicationSection manuscriptId={manuscript.id} canPublish={permissions.has("production:administration")} />
      )}

      {/* Pièces jointes : disponibles à toutes les étapes, pour tous les pôles
          autorisés (couvertures, contrats scannés, pièces finance, archivage…). */}
      {activeFocus === null && permissions.has("documents:consultation") && (
        <>
          <GuideObservationsPanel manuscriptId={manuscript.id} canManage={permissions.has("comite_lecture:saisie") || permissions.has("manuscripts:saisie") || permissions.has("tasks:saisie")} />
          <AttachmentsSection manuscriptId={manuscript.id} canManage={permissions.has("documents:saisie")} />
        </>
      )}
    </div>
  );
}

// Date de parution / antidatage (spéc. fonctionnelle §8) : affiche la date de
// parution et, pour les profils habilités, permet de la renseigner ou de la
// corriger. Toute saisie est datée du jour au journal (l'antidatage y est
// signalé), qu'il s'agisse d'un ouvrage déjà paru ou d'une parution à venir.
function PublicationDateBlock({
  manuscript,
  canEdit,
  onSaved,
  onError,
}: {
  manuscript: ManuscriptWithExtras;
  canEdit: boolean;
  onSaved: (message: string) => void;
  onError: (message: string) => void;
}) {
  const current = manuscript.publicationDate ? manuscript.publicationDate.slice(0, 10) : "";
  const [editing, setEditing] = useState(false);
  const [date, setDate] = useState(current);
  const [saving, setSaving] = useState(false);

  async function save() {
    if (!date) return;
    setSaving(true);
    try {
      await setPublicationDate(manuscript.id, date);
      setEditing(false);
      onSaved("Date de parution enregistrée.");
    } catch (err) {
      onError(err instanceof Error ? err.message : "Échec de l'enregistrement de la date de parution.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", marginTop: 4, fontSize: 13 }}>
      <span style={{ color: "var(--muted)" }}>Date de parution :</span>
      <strong style={{ fontFamily: "var(--font-mono)" }}>
        {manuscript.publicationDate ? new Date(manuscript.publicationDate).toLocaleDateString("fr-FR") : "non renseignée"}
      </strong>
      {manuscript.isBackCatalogue && (
        <span style={{ background: "var(--eclosion-soft)", color: "var(--eclosion)", borderRadius: 999, padding: "1px 8px", fontSize: 11 }}>
          ouvrage déjà paru
        </span>
      )}
      {canEdit && !editing && (
        <button
          onClick={() => {
            setDate(current);
            setEditing(true);
          }}
          className="linklike"
          style={{ background: "none", border: "none", color: "var(--eclosion)", cursor: "pointer", fontSize: 12, padding: 0 }}
        >
          {manuscript.publicationDate ? "Modifier" : "Renseigner"}
        </button>
      )}
      {canEdit && editing && (
        <span style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} style={{ padding: 4, fontSize: 12 }} />
          <button
            onClick={save}
            disabled={saving || !date}
            style={{ background: "var(--eclosion)", color: "#fff", border: "none", borderRadius: 6, padding: "4px 10px", fontSize: 12, cursor: saving ? "default" : "pointer" }}
          >
            Enregistrer
          </button>
          <button onClick={() => setEditing(false)} style={{ background: "none", border: "none", color: "var(--muted)", cursor: "pointer", fontSize: 12 }}>
            Annuler
          </button>
        </span>
      )}
    </div>
  );
}

// Fichier source du manuscrit : le dépôt à la réception (entrée du circuit).
// Une fois déposé, il est lu par le comité de lecture puis par le correcteur.
// Le secrétariat éditorial (manuscripts:saisie) le dépose sans droit « documents ».
function SourceFileBlock({
  manuscriptId,
  canDeposit,
  onMessage,
  onError,
}: {
  manuscriptId: string;
  canDeposit: boolean;
  onMessage: (m: string) => void;
  onError: (m: string) => void;
}) {
  const [hasFile, setHasFile] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);

  const load = () =>
    getManuscriptSourceFileMeta(manuscriptId)
      .then((m) => setHasFile(m.has_file))
      .catch(() => setHasFile(false));
  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [manuscriptId]);

  async function deposit(file: File) {
    setBusy(true);
    try {
      await uploadManuscriptSourceFile(manuscriptId, file);
      onMessage("Fichier du manuscrit déposé — il sera lu par le comité de lecture et le correcteur.");
      await load();
    } catch (e) {
      onError(e instanceof Error ? e.message : "Dépôt impossible.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ background: "var(--card)", border: "1px solid var(--line)", borderRadius: 10, padding: 14, marginTop: 12, display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
      <span style={{ fontSize: 10.5, fontWeight: 700, textTransform: "uppercase", letterSpacing: 0.4, color: "var(--eclosion-dark, #9a7a12)", background: "var(--eclosion-soft)", borderRadius: 999, padding: "2px 9px", whiteSpace: "nowrap" }}>
        Manuscrit (source)
      </span>
      {hasFile ? (
        <>
          <a href={manuscriptSourceFileUrl(manuscriptId)} target="_blank" rel="noreferrer" style={{ color: "var(--eclosion-dark)", fontWeight: 600, fontSize: 13 }}>
            📄 Ouvrir le manuscrit déposé
          </a>
          <a href={manuscriptSourceFileUrl(manuscriptId)} download style={{ color: "var(--eclosion-dark)", fontWeight: 600, fontSize: 13 }}>
            ⬇️ Télécharger
          </a>
        </>
      ) : (
        <span style={{ color: "var(--eclosion-retard, #C4661F)", fontSize: 13 }}>
          Aucun fichier manuscrit déposé — obligatoire avant le passage au comité de lecture.
        </span>
      )}
      {canDeposit && (
        <label style={{ cursor: busy ? "default" : "pointer", fontWeight: 600, color: "var(--muted)", border: "1px solid var(--line)", borderRadius: 6, padding: "4px 10px", fontSize: 12.5 }}>
          {busy ? "Envoi…" : hasFile ? "Remplacer le fichier" : "Déposer le fichier du manuscrit"}
          <input
            type="file"
            style={{ display: "none" }}
            disabled={busy}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) deposit(f);
              e.target.value = "";
            }}
          />
        </label>
      )}
      <span style={{ color: "var(--muted)", fontSize: 11.5 }}>→ lu par le comité de lecture, puis le correcteur</span>
    </div>
  );
}


// Étape BAT : entrée = la maquette (produite par la mise en page), sortie = le
// BAT signé (reçu par l'impression). La qualité (bat:saisie) dépose sans droit
// « documents ».
function BatHandoffBlock({
  manuscriptId,
  canDeposit,
  onMessage,
  onError,
}: {
  manuscriptId: string;
  canDeposit: boolean;
  onMessage: (m: string) => void;
  onError: (m: string) => void;
}) {
  const [meta, setMeta] = useState<Awaited<ReturnType<typeof getManuscriptBatMeta>> | null>(null);
  const [busy, setBusy] = useState(false);

  const load = () => getManuscriptBatMeta(manuscriptId).then(setMeta).catch(() => setMeta(null));
  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [manuscriptId]);

  async function deposit(file: File) {
    setBusy(true);
    try {
      await uploadManuscriptBatFile(manuscriptId, file);
      onMessage("BAT signé déposé — il sera reçu par l'impression.");
      await load();
    } catch (e) {
      onError(e instanceof Error ? e.message : "Dépôt impossible.");
    } finally {
      setBusy(false);
    }
  }

  async function removeBat() {
    if (!meta?.bat_doc_id) return;
    if (!window.confirm("Retirer le BAT déposé par erreur ? Vous pourrez en déposer un autre ensuite.")) return;
    setBusy(true);
    try {
      await deleteStepDocument(manuscriptId, meta.bat_doc_id);
      onMessage("BAT retiré. Vous pouvez déposer le bon fichier.");
      await load();
    } catch (e) {
      onError(e instanceof Error ? e.message : "Retrait impossible.");
    } finally {
      setBusy(false);
    }
  }

  const row: React.CSSProperties = { display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center", fontSize: 13 };
  return (
    <div style={{ background: "var(--card)", border: "1px solid var(--line)", borderRadius: 10, padding: 14, marginTop: 12, display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ fontSize: 13, fontWeight: 600 }}>BAT — bon à tirer</div>
      {/* La maquette et la couverture reçues sont affichées au-dessus (blocs
          « … reçue de … »), lues sur le livrable unique de chaque étape. */}
      <div style={row}>
        <span style={handoffTag("out")}>À remettre</span>
        {meta?.bat_has_file && (
          <a href={manuscriptBatFileUrl(manuscriptId)} target="_blank" rel="noreferrer" style={{ color: "var(--eclosion-dark)", fontWeight: 600 }}>
            📄 Ouvrir le BAT signé
          </a>
        )}
        {canDeposit && (
          <label style={{ cursor: busy ? "default" : "pointer", fontWeight: 600, color: "var(--muted)", border: "1px solid var(--line)", borderRadius: 6, padding: "4px 10px", fontSize: 12.5 }}>
            {busy ? "Envoi…" : meta?.bat_has_file ? "Remplacer le BAT signé" : "Déposer le BAT signé (fichier)"}
            <input
              type="file"
              style={{ display: "none" }}
              disabled={busy}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) deposit(f);
                e.target.value = "";
              }}
            />
          </label>
        )}
        {canDeposit && meta?.bat_has_file && meta?.bat_can_correct && (
          <button onClick={removeBat} disabled={busy} style={{ fontWeight: 600, color: "var(--alert)", background: "#fff", border: "1px solid var(--alert)", borderRadius: 6, padding: "4px 10px", fontSize: 12.5, cursor: busy ? "default" : "pointer" }}>
            Retirer le BAT
          </button>
        )}
        <span style={{ color: "var(--muted)", fontSize: 11.5 }}>→ reçu par l'impression</span>
      </div>
    </div>
  );
}

// Étape Impression : entrée = le BAT signé (à transmettre à l'imprimeur). La
// sortie est physique — les exemplaires imprimés entrent en stock (gérée par la
// section Impression / le stock). Bloc d'entrée seul, pour ouvrir le fichier reçu.
function ImpressionHandoffBlock({ manuscriptId }: { manuscriptId: string }) {
  const [hasBat, setHasBat] = useState<boolean | null>(null);
  useEffect(() => {
    getManuscriptBatMeta(manuscriptId)
      .then((m) => setHasBat(m.bat_has_file))
      .catch(() => setHasBat(false));
  }, [manuscriptId]);
  const row: React.CSSProperties = { display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center", fontSize: 13 };
  return (
    <div style={{ background: "var(--card)", border: "1px solid var(--line)", borderRadius: 10, padding: 14, marginTop: 12, display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ fontSize: 13, fontWeight: 600 }}>Impression</div>
      <div style={row}>
        <span style={handoffTag("in")}>À imprimer</span>
        {hasBat ? (
          <>
            <a href={manuscriptBatFileUrl(manuscriptId)} target="_blank" rel="noreferrer" style={{ color: "var(--eclosion-dark)", fontWeight: 600 }}>
              📄 Ouvrir le BAT signé
            </a>
            <a href={manuscriptBatFileUrl(manuscriptId)} download style={{ color: "var(--eclosion-dark)", fontWeight: 600 }}>
              ⬇️ Télécharger
            </a>
          </>
        ) : (
          <span style={{ color: "var(--muted)" }}>Le BAT signé n'a pas encore été déposé par le contrôle qualité.</span>
        )}
        <span style={{ color: "var(--muted)", fontSize: 11.5 }}>à transmettre à l'imprimeur</span>
      </div>
      <div style={row}>
        <span style={handoffTag("out")}>En sortie</span>
        <span style={{ color: "var(--muted)" }}>Les exemplaires imprimés entrent en stock (bon de commande et réception ci-dessous).</span>
      </div>
    </div>
  );
}

// Étiquette entrée/sortie réutilisée par les blocs de transmission d'étape.
function handoffTag(dir: "in" | "out"): React.CSSProperties {
  return {
    fontSize: 10.5,
    fontWeight: 700,
    textTransform: "uppercase",
    letterSpacing: 0.4,
    color: dir === "in" ? "var(--eclosion-dark, #9a7a12)" : "#2E6B4F",
    background: dir === "in" ? "var(--eclosion-soft)" : "#DDF0E5",
    borderRadius: 999,
    padding: "2px 9px",
    whiteSpace: "nowrap",
  };
}

// Bouton de la barre d'actions standard (haut de fiche). Trois tons : neutre,
// primaire (validation), danger (suppression).
function barBtn(tone: "neutral" | "primary" | "danger" = "neutral"): React.CSSProperties {
  const base: React.CSSProperties = {
    border: "1px solid var(--line)",
    borderRadius: 8,
    padding: "7px 13px",
    fontSize: 13,
    fontWeight: 600,
    cursor: "pointer",
    background: "#fff",
    color: "var(--ink)",
    whiteSpace: "nowrap",
  };
  if (tone === "primary") return { ...base, background: "var(--eclosion)", borderColor: "var(--eclosion)", color: "#fff" };
  if (tone === "danger") return { ...base, color: "var(--alert)", borderColor: "var(--alert)" };
  return base;
}

function ActionButton({ children, onClick, disabled, title }: { children: React.ReactNode; onClick: () => void; disabled?: boolean; title?: string }) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      title={title}
      // Texte NOIR sur or (D-140) : le blanc sur #D9B21A est trop peu contrasté
      // (≈ 2:1), illisible en plein soleil sur téléphone. Charte : or + noir.
      style={{ background: "var(--eclosion)", color: "#0B0B0C", border: "none", borderRadius: 6, padding: "8px 14px", minHeight: 40, fontSize: 13, fontWeight: 700, cursor: disabled ? "not-allowed" : "pointer", opacity: disabled ? 0.55 : 1 }}
    >
      {children}
    </button>
  );
}

function SecondaryButton({ children, onClick }: { children: React.ReactNode; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      style={{ background: "#fff", color: "var(--alert)", border: "1px solid var(--alert)", borderRadius: 6, padding: "8px 14px", fontSize: 13, cursor: "pointer" }}
    >
      {children}
    </button>
  );
}

function AssignReaderForm({
  manuscriptId,
  onAssigned,
  onError,
}: {
  manuscriptId: string;
  onAssigned: () => void;
  onError: (message: string) => void;
}) {
  const [users, setUsers] = useState<ReadingCandidate[]>([]);
  const [readerId, setReaderId] = useState("");
  const [dueAt, setDueAt] = useState("");
  const [showExternal, setShowExternal] = useState(false);
  const [ext, setExt] = useState({ username: "", email: "", password: "" });
  const [creating, setCreating] = useState(false);

  const reload = (selectId?: string) =>
    // Comptes habilités (correcteur, comité, assistant/directeur éditorial, DG)
    // et relecteurs externes — jamais un auteur ou un autre pôle.
    listReadingCandidates().then((u) => {
      setUsers(u);
      if (selectId) setReaderId(selectId);
      else if (u[0] && !readerId) setReaderId(u[0].id);
    });

  useEffect(() => {
    reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function createExternal() {
    if (creating) return;
    if (!ext.username.trim() || !ext.email.trim() || !ext.password) {
      onError("Relecteur externe : identifiant, e-mail et mot de passe sont requis.");
      return;
    }
    setCreating(true);
    try {
      const created = await createExternalReviewer({ username: ext.username.trim(), email: ext.email.trim(), password: ext.password });
      await reload(created.id);
      setShowExternal(false);
      setExt({ username: "", email: "", password: "" });
    } catch (err) {
      onError(err instanceof Error ? err.message : "Création du relecteur externe impossible.");
    } finally {
      setCreating(false);
    }
  }

  return (
    <div>
      {users.length === 0 ? (
        <p style={{ fontSize: 13, color: "var(--muted)", margin: "0 0 10px" }}>
          Aucun relecteur disponible. Créez un relecteur externe ci-dessous, ou attribuez un rôle éditorial (correcteur,
          comité de lecture…) à un compte dans « Utilisateurs & rôles ».
        </p>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!readerId) return;
            assignReader(manuscriptId, readerId, new Date(dueAt).toISOString())
              .then(onAssigned)
              .catch((err) => onError(err instanceof Error ? err.message : "Affectation impossible."));
          }}
          style={{ display: "flex", gap: 8, alignItems: "flex-end", flexWrap: "wrap" }}
        >
          <label style={{ fontSize: 12 }}>
            Lecteur
            <select value={readerId} onChange={(e) => setReaderId(e.target.value)} style={{ display: "block", padding: 6 }}>
              {users.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.username}{u.external ? " · externe" : ""}
                </option>
              ))}
            </select>
          </label>
          <label style={{ fontSize: 12 }}>
            Échéance
            <input type="date" value={dueAt} onChange={(e) => setDueAt(e.target.value)} required style={{ display: "block", padding: 6 }} />
          </label>
          <ActionButton onClick={() => {}}>Affecter</ActionButton>
        </form>
      )}

      {/* Relecteur externe : compte dédié à accès limité (espace relecteur). */}
      <div style={{ marginTop: 10 }}>
        {!showExternal ? (
          <button
            onClick={() => setShowExternal(true)}
            style={{ background: "none", border: "none", color: "var(--eclosion, #d9b21a)", cursor: "pointer", fontSize: 12.5, padding: 0, textDecoration: "underline" }}
          >
            + Relecteur externe (compte dédié)
          </button>
        ) : (
          <div style={{ border: "1px dashed var(--line)", borderRadius: 10, padding: 12, display: "grid", gap: 8, maxWidth: 420 }}>
            <div style={{ fontSize: 12.5, fontWeight: 600, color: "var(--ink)" }}>Nouveau relecteur externe</div>
            <input value={ext.username} onChange={(e) => setExt((f) => ({ ...f, username: e.target.value }))} placeholder="Identifiant (ex. j.dupont.ext)" autoCapitalize="off" autoCorrect="off" spellCheck={false} style={extInp} />
            <input type="email" value={ext.email} onChange={(e) => setExt((f) => ({ ...f, email: e.target.value }))} placeholder="E-mail" autoCapitalize="off" autoCorrect="off" spellCheck={false} style={extInp} />
            <input type="text" value={ext.password} onChange={(e) => setExt((f) => ({ ...f, password: e.target.value }))} placeholder="Mot de passe (min. 8 car., une majuscule, un chiffre)" autoCapitalize="off" autoCorrect="off" spellCheck={false} style={extInp} />
            <p style={{ fontSize: 11.5, color: "var(--muted)", margin: 0 }}>Le relecteur reçoit un compte à accès limité (espace relecteur) pour faire ses lectures. Communiquez-lui l'identifiant et le mot de passe.</p>
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
              <button onClick={() => setShowExternal(false)} style={{ background: "#fff", border: "1px solid var(--line)", borderRadius: 8, padding: "6px 12px", fontSize: 13, cursor: "pointer" }}>Annuler</button>
              <button onClick={createExternal} disabled={creating} style={{ background: "var(--eclosion)", color: "#fff", border: "none", borderRadius: 8, padding: "7px 14px", fontWeight: 700, fontSize: 13, cursor: "pointer" }}>Créer le relecteur</button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

const extInp: React.CSSProperties = { padding: "8px 11px", border: "1px solid var(--line)", borderRadius: 8, fontSize: 13.5, boxSizing: "border-box", width: "100%" };

const DECISION_LABELS: Record<string, string> = {
  acceptation: "Acceptation",
  acceptation_conditions: "Acceptation sous conditions",
  revision: "Révision demandée (nouvelle soumission possible)",
  attente: "Mise en attente",
  refus: "Refus",
  refus_resoumission: "Refus avec possibilité de nouvelle soumission",
};

function AcceptanceConditionsPanel({
  manuscriptId,
  canManage,
  confirm,
  onError,
}: {
  manuscriptId: string;
  canManage: boolean;
  confirm: (opts: { title: string; message: string; detail?: string; confirmLabel?: string; tone?: "default" | "danger" }) => Promise<boolean>;
  onError: (message: string) => void;
}) {
  const [data, setData] = useState<AcceptanceConditions | null>(null);
  const [newLabel, setNewLabel] = useState("");
  const [busy, setBusy] = useState(false);

  const load = async () => {
    try {
      setData(await getAcceptanceConditions(manuscriptId));
    } catch (e) {
      onError(e instanceof Error ? e.message : "Échec du chargement des conditions.");
    }
  };
  useEffect(() => {
    load().catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [manuscriptId]);

  // N'apparaît que pour une acceptation sous conditions (ou s'il reste des
  // conditions tracées) : aucune pollution pour les autres décisions.
  if (!data || (!data.conditional && data.total === 0)) return null;

  const add = async () => {
    const label = newLabel.trim();
    if (!label) return;
    setBusy(true);
    try {
      await addAcceptanceCondition(manuscriptId, label);
      setNewLabel("");
      await load();
    } catch (e) {
      onError(e instanceof Error ? e.message : "Échec de l'ajout.");
    } finally {
      setBusy(false);
    }
  };
  const lift = async (id: string, label: string) => {
    const ok = await confirm({ title: "Lever la condition", message: `Confirmer que la condition est remplie ?`, detail: label, confirmLabel: "Lever la condition" });
    if (!ok) return;
    try {
      await liftAcceptanceCondition(id);
      await load();
    } catch (e) {
      onError(e instanceof Error ? e.message : "Échec.");
    }
  };
  const reopen = async (id: string) => {
    try {
      await reopenAcceptanceCondition(id);
      await load();
    } catch (e) {
      onError(e instanceof Error ? e.message : "Échec.");
    }
  };
  const remove = async (id: string, label: string) => {
    const ok = await confirm({ title: "Retirer la condition", message: "Retirer cette condition de la liste ?", detail: label, tone: "danger", confirmLabel: "Retirer" });
    if (!ok) return;
    try {
      await deleteAcceptanceCondition(id);
      await load();
    } catch (e) {
      onError(e instanceof Error ? e.message : "Échec.");
    }
  };

  const allLifted = data.remaining === 0 && data.total > 0;
  return (
    <div style={{ background: "var(--eclosion-soft)", border: "1px solid var(--eclosion)", borderRadius: 8, padding: "10px 13px", fontSize: 12.5, color: "var(--ink)", marginBottom: 12 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 6 }}>
        <strong>Acceptation sous conditions — conditions à lever</strong>
        <span
          style={{
            fontSize: 11,
            fontWeight: 700,
            padding: "2px 8px",
            borderRadius: 999,
            background: allLifted ? "rgba(200,154,27,0.15)" : data.remaining > 0 ? "rgba(196,102,31,0.15)" : "transparent",
            color: allLifted ? "var(--eclosion)" : data.remaining > 0 ? "#C4661F" : "var(--muted)",
          }}
        >
          {data.total === 0 ? "aucune condition" : allLifted ? "toutes levées" : `${data.remaining} à lever / ${data.total}`}
        </span>
      </div>
      {data.remaining > 0 && (
        <p style={{ margin: "0 0 8px", color: "#C4661F", fontSize: 11.5 }}>
          Le manuscrit ne pourra pas entrer en mise en page tant que toutes les conditions ne sont pas levées.
        </p>
      )}
      {data.total === 0 ? (
        <p style={{ margin: "0 0 8px", color: "var(--muted)", fontSize: 11.5 }}>Aucune condition listée. Ajoutez celles posées par le comité pour en assurer le suivi.</p>
      ) : (
        <ul style={{ listStyle: "none", margin: "0 0 8px", padding: 0, display: "flex", flexDirection: "column", gap: 6 }}>
          {data.items.map((c) => (
            <li key={c.id} style={{ display: "flex", alignItems: "flex-start", gap: 8, padding: "6px 8px", background: "var(--surface, #fff)", border: "1px solid var(--line)", borderRadius: 6 }}>
              <span style={{ fontSize: 14, lineHeight: "18px" }}>{c.lifted ? "✅" : "⏳"}</span>
              <div style={{ flex: 1 }}>
                <div style={{ textDecoration: c.lifted ? "line-through" : "none", opacity: c.lifted ? 0.7 : 1 }}>{c.label}</div>
                {c.lifted && (
                  <div style={{ fontSize: 10.5, color: "var(--muted)" }}>
                    Levée{c.lifted_by ? ` par ${c.lifted_by}` : ""}{c.lifted_at ? ` le ${new Date(c.lifted_at).toLocaleDateString("fr-FR")}` : ""}
                  </div>
                )}
              </div>
              {canManage && (
                <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
                  {c.lifted ? (
                    <button type="button" onClick={() => reopen(c.id)} style={smallBtnStyle}>Rouvrir</button>
                  ) : (
                    <button type="button" onClick={() => lift(c.id, c.label)} style={{ ...smallBtnStyle, borderColor: "var(--eclosion)", color: "var(--eclosion)" }}>Lever</button>
                  )}
                  <button type="button" onClick={() => remove(c.id, c.label)} style={{ ...smallBtnStyle, color: "#C24B3A", borderColor: "#C24B3A" }}>Retirer</button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {canManage && data.conditional && (
        <div style={{ display: "flex", gap: 6 }}>
          <input
            value={newLabel}
            onChange={(e) => setNewLabel(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }}
            placeholder="Ajouter une condition…"
            style={{ flex: 1, padding: "6px 8px", fontSize: 12, border: "1px solid var(--line)", borderRadius: 6 }}
          />
          <button type="button" onClick={add} disabled={busy || !newLabel.trim()} style={{ ...smallBtnStyle, borderColor: "var(--eclosion)", color: "var(--eclosion)" }}>Ajouter</button>
        </div>
      )}
    </div>
  );
}

const smallBtnStyle: CSSProperties = {
  fontSize: 11,
  padding: "3px 8px",
  borderRadius: 6,
  border: "1px solid var(--line)",
  background: "transparent",
  cursor: "pointer",
  color: "var(--ink)",
};

// Lettre officielle de décision, (ré)imprimable à l'en-tête de la maison une fois
// la décision prise. Se masque tant qu'aucune lettre n'existe pour le dossier.
// État visuel de la lettre (aperçu → validation → envoi → réception).
const LETTER_STATUS_META: Record<string, { label: string; bg: string; fg: string }> = {
  a_valider: { label: "🟠 À valider (aperçu)", bg: "#F4E9BE", fg: "#8A6D00" },
  validee: { label: "✅ Validée — prête à envoyer", bg: "#DEE7DE", fg: "#2F7D4A" },
  envoyee: { label: "📤 Envoyée", bg: "#E3E8F0", fg: "#2A4A7A" },
};

function DecisionLetterCard({ manuscriptId }: { manuscriptId: string }) {
  const [letter, setLetter] = useState<Awaited<ReturnType<typeof getManuscriptDecisionLetter>> | null>(null);
  const [cachet, setCachet] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const load = () => getManuscriptDecisionLetter(manuscriptId).then(setLetter).catch(() => setLetter(null));
  useEffect(() => {
    let alive = true;
    getManuscriptDecisionLetter(manuscriptId).then((l) => { if (alive) setLetter(l); }).catch(() => { if (alive) setLetter(null); });
    getBranding().then((b) => { if (alive) setCachet(b.cachet_editoriale); }).catch(() => {});
    return () => { alive = false; };
  }, [manuscriptId]);

  if (!letter) return null;
  const lc = letter.letter;
  const status = lc?.status ?? null;

  async function act(run: () => Promise<unknown>, okMsg: string, confirmText?: string) {
    if (confirmText && !window.confirm(confirmText)) return;
    setBusy(true); setErr(null); setMsg(null);
    try { await run(); await load(); setMsg(okMsg); }
    catch (e) { setErr(e instanceof Error ? e.message : "Action impossible."); }
    finally { setBusy(false); }
  }

  // Sous-état d'accusé de réception quand la lettre est envoyée.
  const receipt = status === "envoyee"
    ? lc?.delivery_failed_at ? "⚠️ Échec de livraison"
      : lc?.received_at ? `🟢 Réception confirmée par l'auteur${lc.received_at ? ` le ${new Date(lc.received_at).toLocaleDateString("fr-FR")}` : ""}`
      : lc?.opened_at ? "🔵 Lettre consultée par l'auteur"
      : "🟠 Envoyée — en attente de réception"
    : null;
  const meta = status ? LETTER_STATUS_META[status] : null;

  return (
    <div style={{ border: "1px solid var(--line)", borderRadius: 8, padding: "12px 14px", marginBottom: 12, background: "var(--paper, #faf8f2)" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", justifyContent: "space-between" }}>
        <div>
          <div style={{ fontSize: 13, fontWeight: 700 }}>Lettre officielle à l'auteur — {DECISION_LABELS[letter.decision] ?? letter.decision}</div>
          <div style={{ fontSize: 12, color: "var(--muted)" }}>{letter.layout.objet}</div>
        </div>
        <DocPrintMenu label="Imprimer la lettre" onPrint={(o) => printEditorialDecisionLetter(letter.layout, o, cachet)} />
      </div>

      {meta && (
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginTop: 10 }}>
          <span style={{ background: meta.bg, color: meta.fg, borderRadius: 999, padding: "2px 10px", fontSize: 12, fontWeight: 700 }}>{meta.label}</span>
          {receipt && <span style={{ fontSize: 12, color: "var(--muted)" }}>{receipt}</span>}
          {status === "envoyee" && lc?.sent_at && <span style={{ fontSize: 11.5, color: "var(--muted)" }}>· envoyée le {new Date(lc.sent_at).toLocaleString("fr-FR")}{lc.recipient_email ? ` à ${lc.recipient_email}` : ""}</span>}
        </div>
      )}

      {err && <div style={{ background: "var(--alert-soft, #F6E2DE)", color: "var(--alert, #B23A2E)", borderRadius: 6, padding: "6px 10px", fontSize: 12.5, marginTop: 8 }}>{err}</div>}
      {msg && <div style={{ background: "var(--eclosion-soft)", color: "var(--eclosion)", borderRadius: 6, padding: "6px 10px", fontSize: 12.5, marginTop: 8 }}>{msg}</div>}

      {/* Cycle « Aperçu → Validation → Envoi » : aucun envoi automatique. */}
      {status === "a_valider" && (
        <div style={{ marginTop: 10 }}>
          <p style={{ fontSize: 12, color: "var(--muted)", margin: "0 0 8px", lineHeight: 1.6 }}>
            <b>Vérifiez l'aperçu ci-dessus</b> (nom de l'auteur, titre, décision, conditions, coordonnées, mise en page) avant toute chose. La lettre ne partira pas tant que vous ne l'aurez pas validée puis envoyée vous-même.
          </p>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button type="button" disabled={busy} onClick={() => act(() => validateDecisionLetter(manuscriptId), "Lettre validée : prête à être envoyée.", "Après validation, la lettre sera prête à être envoyée à l'auteur. Voulez-vous continuer ?")}
              style={{ background: "var(--eclosion)", color: "#0B0B0C", border: "none", borderRadius: 6, padding: "8px 14px", fontSize: 13, fontWeight: 700, cursor: busy ? "default" : "pointer" }}>
              Valider la lettre et préparer l'envoi
            </button>
            <button type="button" disabled={busy} onClick={() => act(() => regenerateDecisionLetter(manuscriptId), "Lettre régénérée depuis le dossier.")}
              style={{ background: "#fff", color: "var(--ink)", border: "1px solid var(--line)", borderRadius: 6, padding: "8px 14px", fontSize: 13, fontWeight: 600, cursor: busy ? "default" : "pointer" }}
              title="Après avoir corrigé une donnée (nom, conditions…), régénère la lettre">
              Modifier / Corriger (régénérer)
            </button>
          </div>
        </div>
      )}
      {status === "validee" && (
        <div style={{ marginTop: 10, display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button type="button" disabled={busy} onClick={() => act(async () => { const r = await sendDecisionLetter(manuscriptId); if (!r.delivered) throw new Error("La lettre est marquée envoyée mais l'e-mail n'a pas pu être remis (vérifiez la configuration e-mail)."); }, "Décision envoyée à l'auteur.", "Envoyer maintenant la décision à l'auteur par e-mail ?")}
            style={{ background: "var(--eclosion)", color: "#0B0B0C", border: "none", borderRadius: 6, padding: "8px 14px", fontSize: 13, fontWeight: 700, cursor: busy ? "default" : "pointer" }}>
            Envoyer la décision à l'auteur
          </button>
          <button type="button" disabled={busy} onClick={() => act(() => regenerateDecisionLetter(manuscriptId), "Lettre remise à « à valider » pour correction.")}
            style={{ background: "#fff", color: "var(--ink)", border: "1px solid var(--line)", borderRadius: 6, padding: "8px 14px", fontSize: 13, fontWeight: 600, cursor: busy ? "default" : "pointer" }}>
            Modifier / Corriger
          </button>
        </div>
      )}
      <p style={{ fontSize: 11, color: "var(--muted)", margin: "8px 0 0" }}>
        En-tête de la maison ; le bloc « Pour Éclosion Édition » (signature, cachet, nom du responsable) est à remplir à la main après impression. Choisissez « papier à en-tête intégré » ou « vierge » pour imprimer sur votre papier officiel.
      </p>
    </div>
  );
}

function EditorialDecisionForm({
  manuscriptId,
  confirm,
  onDecided,
  onError,
}: {
  manuscriptId: string;
  confirm: (opts: { title: string; message: string; detail?: string; confirmLabel?: string; tone?: "default" | "danger" }) => Promise<boolean>;
  onDecided: (message: string) => void;
  onError: (message: string) => void;
}) {
  const [decision, setDecision] = useState<"acceptation" | "acceptation_conditions" | "revision" | "attente" | "refus" | "refus_resoumission">("acceptation");
  const [motivation, setMotivation] = useState("");
  // Éléments COMMUNICABLES à l'auteur (la lettre n'en extrait que ceux-ci) :
  // points essentiels retenus + message complémentaire de la Direction.
  const [pointsText, setPointsText] = useState("");
  const [authorMessage, setAuthorMessage] = useState("");

  // Décisions qui déclenchent une lettre à l'auteur (toutes sauf « mise en attente »).
  const LETTER_DECISIONS = ["acceptation", "acceptation_conditions", "revision", "refus", "refus_resoumission"];
  // Décisions terminales (le dossier quitte l'étape décision) : acceptations →
  // planification ; refus / refus-resoumission → archivage. Révision et attente
  // laissent le dossier ouvert (en attente d'une version révisée).
  const TERMINAL = ["acceptation", "acceptation_conditions", "refus", "refus_resoumission"];
  // Décisions pour lesquelles on saisit des « points communicables » (conditions /
  // axes de révision / motifs) — pas l'acceptation simple ni le refus sec.
  const showPoints = ["acceptation_conditions", "revision", "refus_resoumission"].includes(decision);
  const pointsLabel =
    decision === "revision"
      ? "Axes de révision communiqués à l'auteur (un par ligne)"
      : decision === "refus_resoumission"
        ? "Motifs communiqués à l'auteur (un par ligne)"
        : "Conditions communiquées à l'auteur (une par ligne)";

  // Aperçu / impression de la lettre POUR LA DÉCISION EN COURS de sélection
  // (avant enregistrement) : la lettre correspond exactement à la décision choisie.
  async function printPreview(opts: PrintOpts) {
    const points = showPoints ? pointsText.split("\n").map((c) => c.trim()).filter((c) => c.length > 0) : [];
    try {
      const [res, brand] = await Promise.all([
        previewDecisionLetter(manuscriptId, {
          decision,
          author_message: authorMessage.trim() || undefined,
          author_points: points.length ? points : undefined,
        }),
        getBranding().catch(() => null),
      ]);
      printEditorialDecisionLetter(res.layout, opts, brand?.cachet_editoriale ?? null);
    } catch (e) {
      onError(e instanceof Error ? e.message : "Aperçu de la lettre impossible.");
    }
  }

  async function submit() {
    const points = showPoints ? pointsText.split("\n").map((c) => c.trim()).filter((c) => c.length > 0) : [];
    // Pour l'acceptation sous conditions, les points servent aussi de conditions
    // à lever (bloquantes avant la mise en page).
    const conditions = decision === "acceptation_conditions" ? points : [];
    const terminal = TERMINAL.includes(decision);
    const ok = await confirm({
      title: "Décision éditoriale",
      message: `Enregistrer la décision « ${DECISION_LABELS[decision]} » ?`,
      detail: terminal
        ? ["refus", "refus_resoumission"].includes(decision)
          ? "Le dossier est clôturé (archivage)." + (decision === "refus_resoumission" ? " Une nouvelle version repartira comme un nouveau dossier." : "")
          : decision === "acceptation_conditions"
            ? `Le manuscrit passe à la planification.${conditions.length ? ` ${conditions.length} condition(s) à lever avant la mise en page.` : ""}`
            : "Le manuscrit passe à la planification."
        : "Le dossier reste ouvert à l'étape de décision (en attente d'une version révisée).",
      tone: ["refus", "refus_resoumission"].includes(decision) ? "danger" : "default",
      confirmLabel: "Enregistrer la décision",
    });
    if (!ok) return;
    try {
      const res = await submitEditorialDecision(manuscriptId, decision, motivation, conditions, {
        author_message: authorMessage,
        author_points: points,
      });
      const notified = (res as { authorNotifiedTo?: string | null } | undefined)?.authorNotifiedTo;
      onDecided(
        `Décision enregistrée : ${DECISION_LABELS[decision]}.` +
          (LETTER_DECISIONS.includes(decision)
            ? notified
              ? ` Une lettre officielle a été adressée à l'auteur (${notified}).`
              : " ⚠ Aucune adresse e-mail auteur : imprimez la lettre et répondez manuellement."
            : ""),
      );
    } catch (err) {
      onError(err instanceof Error ? err.message : "Échec de l'enregistrement de la décision.");
    }
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <label style={{ fontSize: 12, display: "block", marginBottom: 8 }}>
        Décision
        <select value={decision} onChange={(e) => setDecision(e.target.value as typeof decision)} style={{ display: "block", padding: 6, marginTop: 4 }}>
          <option value="acceptation">Acceptation</option>
          <option value="acceptation_conditions">Acceptation sous conditions</option>
          <option value="revision">Révision demandée (nouvelle soumission possible)</option>
          <option value="attente">Mise en attente</option>
          <option value="refus">Refus</option>
          <option value="refus_resoumission">Refus avec possibilité de nouvelle soumission</option>
        </select>
      </label>
      <label style={{ fontSize: 12, display: "block", marginBottom: 8 }}>
        Motivation interne (obligatoire — dossier, jamais reproduite dans la lettre)
        <textarea
          value={motivation}
          onChange={(e) => setMotivation(e.target.value)}
          onPaste={(e) => pasteTidied(e, motivation, setMotivation)}
          required
          rows={3}
          style={{ display: "block", width: "100%", padding: 8, marginTop: 4, fontFamily: "inherit", fontSize: 13 }}
        />
      </label>

      {/* Éléments communicables à l'auteur : la lettre officielle n'extrait que
          ceux-ci (jamais le rapport du comité ni la motivation interne). */}
      {LETTER_DECISIONS.includes(decision) && (
        <div style={{ border: "1px solid var(--line)", borderRadius: 8, padding: "10px 12px", marginBottom: 8, background: "var(--paper, #faf8f2)" }}>
          <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>À communiquer à l'auteur (lettre officielle)</div>
          {showPoints && (
            <label style={{ fontSize: 12, display: "block", marginBottom: 8 }}>
              {pointsLabel}
              <textarea
                value={pointsText}
                onChange={(e) => setPointsText(e.target.value)}
                rows={3}
                placeholder={"Ex. : Revoir la structure du chapitre 4\nÉtoffer la partie méthodologique"}
                style={{ display: "block", width: "100%", padding: 8, marginTop: 4, fontFamily: "inherit", fontSize: 13 }}
              />
              {decision === "acceptation_conditions" && (
                <span style={{ display: "block", marginTop: 4, color: "var(--muted, #667)", fontSize: 11 }}>
                  Ces points sont aussi enregistrés comme conditions à lever avant la mise en page.
                </span>
              )}
            </label>
          )}
          <label style={{ fontSize: 12, display: "block" }}>
            Message complémentaire de la Direction (facultatif)
            <textarea
              value={authorMessage}
              onChange={(e) => setAuthorMessage(e.target.value)}
              onPaste={(e) => pasteTidied(e, authorMessage, setAuthorMessage)}
              rows={2}
              placeholder="Phrase d'accompagnement, précision, encouragement…"
              style={{ display: "block", width: "100%", padding: 8, marginTop: 4, fontFamily: "inherit", fontSize: 13 }}
            />
          </label>
          <span style={{ display: "block", marginTop: 6, color: "var(--muted, #667)", fontSize: 11 }}>
            La lettre reprend un modèle institutionnel sobre + ces éléments. Elle se termine par « Pour Éclosion Édition » avec une zone de signature et de cachet (à signer après impression).
          </span>
          {/* Aperçu aligné sur la décision EN COURS (avant enregistrement). */}
          <div style={{ marginTop: 10 }}>
            <DocPrintMenu label={`Aperçu de la lettre « ${DECISION_LABELS[decision]} »`} onPrint={printPreview} />
            <span style={{ display: "block", marginTop: 4, color: "var(--muted, #667)", fontSize: 11 }}>
              Vérifiez la lettre AVANT d'enregistrer : elle correspond exactement à la décision sélectionnée.
            </span>
          </div>
        </div>
      )}
      <ActionButton onClick={() => {}}>Enregistrer la décision</ActionButton>
    </form>
  );
}

const STEP_ACTION_LABELS: Record<string, string> = {
  CONTRACTUALISATION: "Valider la contractualisation",
  PLANIFICATION: "Valider la planification",
  CORRECTION: "Valider la correction",
  EXPERTISE: "Valider l'expertise scientifique",
  REECRITURE: "Valider la réécriture",
  MISE_EN_PAGE: "Valider la mise en page",
  INFOGRAPHIE: "Valider l'infographie",
  ATTRIBUTION_REFERENCES: "Valider l'attribution des références",
  VALIDATION_BAT: "Valider le BAT",
  IMPRESSION: "Valider l'impression",
  CLOTURE_PRODUCTION: "Valider la clôture de production",
  CONTROLE_QUALITE_IMPRESSION: "Valider la réception et mise en stock",
  ENTREE_STOCK: "Valider l'entrée en stock",
  COMMERCIALISATION: "Valider la commercialisation",
  VENTE_LIVRAISON: "Valider la vente et livraison",
  SUIVI_POST_PUBLICATION: "Valider le suivi post-publication",
};

// Toutes les étapes que le responsable fait avancer par une simple validation
// depuis la fiche (le backend garde ses prérequis : fiche technique, BAT signé,
// bon de commande, prix public… et renvoie un message clair si l'un manque).
// Les étapes à flux dédié (réception, vérif. admin, comité, décision) ont leur
// propre bloc d'action ; l'archivage est terminal.
// Pré-requis obligatoire à remplir AVANT de valider certaines étapes (sinon le
// passage est refusé côté serveur) : libellé, ancre de la section à remplir, et
// droit qui permet de la voir. Sert au rappel actionnable près du bouton Valider.
const STEP_PREREQ: Record<string, { label: string; anchor: string; perm: string }> = {
  MISE_EN_PAGE: { label: "la fiche technique de fabrication (format, nombre de pages, papier, dos, reliure)", anchor: "fiche-technique-fabrication", perm: "production:consultation" },
  INFOGRAPHIE: { label: "la fiche technique de fabrication (format, nombre de pages, papier, dos, reliure)", anchor: "fiche-technique-fabrication", perm: "production:consultation" },
  ATTRIBUTION_REFERENCES: { label: "la liste de contrôle ISBN / dépôt légal / métadonnées", anchor: "isbn-references", perm: "isbn:consultation" },
};

// Étapes éditoriales « à option » : RÉALISER ou PASSER est une décision de la
// DIRECTION ÉDITORIALE. Même quand l'ouvrage est nominativement confié à un
// collègue pour cette étape, un validateur doit pouvoir trancher (réaliser /
// passer) sans avoir à « prendre le dossier » — sinon le carré de décision
// (comme en Expertise) disparaît dès qu'un responsable est désigné (constat
// opérateur 01/10 sur la Réécriture).
// Désignation de l'INFOGRAPHE DE PRODUCTION sur la fiche (D-144). Un ouvrage ne
// doit JAMAIS entrer en correction sans infographe désigné (verrou backend :
// « infographe_required »). Ce panneau s'affiche aux étapes éditoriales (avant la
// correction et pendant) quand l'infographe manque : l'éditeur le désigne ici, en
// un clic, puis l'ouvrage peut partir en correction. Silencieux quand il existe
// déjà (petite ligne de confirmation). Corrige aussi les ouvrages déjà en
// correction sans infographe (données/parcours antérieurs au verrou).
function ProductionInfographeDesigner({ manuscriptId, canEdit, onChanged, onError }: { manuscriptId: string; canEdit: boolean; onChanged: () => void; onError: (m: string) => void }) {
  const [list, setList] = useState<{ id: string; name: string }[]>([]);
  const [current, setCurrent] = useState<{ id: string; name: string } | null>(null);
  const [choice, setChoice] = useState("");
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const [l, c] = await Promise.all([getCoverIntegrators(), getCoverIntegrator(manuscriptId).catch(() => null)]);
        if (!alive) return;
        setList(l);
        setCurrent(c?.integrator ?? null);
        setChoice(c?.integrator?.id ?? "");
      } catch {
        /* liste indisponible : on reste silencieux */
      } finally {
        if (alive) setLoaded(true);
      }
    })();
    return () => { alive = false; };
  }, [manuscriptId]);

  async function save() {
    if (!choice) return;
    setBusy(true);
    try {
      await setCoverIntegrator(manuscriptId, choice);
      const picked = list.find((u) => u.id === choice) ?? null;
      setCurrent(picked);
      setEditing(false);
      onChanged();
    } catch (e) {
      onError(e instanceof Error ? e.message : "Désignation impossible.");
    } finally {
      setBusy(false);
    }
  }

  if (!loaded) return null;

  // Infographe déjà désigné : simple ligne de confirmation (modifiable).
  if (current && !editing) {
    return (
      <div style={{ marginTop: 10, fontSize: 12.5, color: "var(--muted)", display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
        <span>🎨 Infographe de production : <strong style={{ color: "var(--ink)" }}>{current.name}</strong></span>
        {canEdit && <button onClick={() => setEditing(true)} style={{ ...smallBtnStyle, color: "var(--eclosion)", border: "none", background: "transparent", textDecoration: "underline" }}>Changer</button>}
      </div>
    );
  }

  // Infographe manquant : alerte + sélecteur (bloquant pour le passage en correction).
  if (!canEdit) {
    return (
      <div style={{ marginTop: 10, padding: "8px 12px", borderRadius: 8, background: "var(--alert-soft, #F7E6E3)", color: "var(--alert, #B23A2E)", fontSize: 12.5 }}>
        ⚠️ Aucun infographe de production n'est désigné pour cet ouvrage.
      </div>
    );
  }
  return (
    <div style={{ marginTop: 10, padding: 12, borderRadius: 8, border: "1px solid var(--alert, #B23A2E)", background: "var(--alert-soft, #F7E6E3)" }}>
      <div style={{ fontSize: 12.5, fontWeight: 700, color: "var(--alert, #B23A2E)", marginBottom: 8 }}>
        ⚠️ Infographe de production non désigné — obligatoire avant d'envoyer l'ouvrage en correction.
      </div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "flex-end" }}>
        <label style={{ fontSize: 12, display: "flex", flexDirection: "column", gap: 4 }}>
          <span>Infographe en charge de la production</span>
          <select value={choice} onChange={(e) => setChoice(e.target.value)} style={{ padding: "7px 9px", border: "1px solid var(--line)", borderRadius: 8, fontSize: 13, minWidth: 220 }}>
            <option value="">— Choisir l'infographe —</option>
            {list.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
          </select>
        </label>
        <button onClick={save} disabled={!choice || busy} style={{ ...smallBtnStyle, padding: "7px 12px", fontSize: 12.5, background: "var(--eclosion)", color: "#fff", border: "none", opacity: !choice || busy ? 0.6 : 1 }}>
          {busy ? "Désignation…" : "Désigner l'infographe"}
        </button>
        {current && <button onClick={() => setEditing(false)} disabled={busy} style={{ ...smallBtnStyle, padding: "7px 12px", fontSize: 12.5 }}>Annuler</button>}
      </div>
    </div>
  );
}

const OPTIONAL_DECISION_STEPS = ["EXPERTISE", "REECRITURE", "PLANIFICATION"];

const GENERIC_VALIDATION_STEPS = [
  "PLANIFICATION",
  "CORRECTION",
  "EXPERTISE",
  "REECRITURE",
  "MISE_EN_PAGE",
  "INFOGRAPHIE",
  "ATTRIBUTION_REFERENCES",
  "VALIDATION_BAT",
  "CONTRACTUALISATION",
  "IMPRESSION",
  "CLOTURE_PRODUCTION",
  "CONTROLE_QUALITE_IMPRESSION",
  "ENTREE_STOCK",
  "COMMERCIALISATION",
  "VENTE_LIVRAISON",
  "SUIVI_POST_PUBLICATION",
];

// Dépôt libre de fichiers / scans à l'étape courante (demande opérateur du
// 19/08/2026) : l'acteur de l'étape joint une fiche technique, un justificatif,
// un document scanné… Chaque pièce est versionnée et téléchargeable.
function fmtSize(n: number | null): string {
  if (!n || n <= 0) return "";
  if (n < 1024) return `${n} o`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} Ko`;
  return `${(n / (1024 * 1024)).toFixed(1)} Mo`;
}
function StepAttachments({
  manuscriptId,
  stepLabel,
  canDeposit,
  onError,
}: {
  manuscriptId: string;
  stepLabel: string;
  canDeposit: boolean;
  onError: (m: string) => void;
}) {
  const [files, setFiles] = useState<StepAttachment[]>([]);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const load = () => listStepAttachments(manuscriptId).then(setFiles).catch(() => setFiles([]));
  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [manuscriptId]);

  async function onPick(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setBusy(true);
    try {
      await uploadStepAttachment(manuscriptId, file, stepLabel);
      await load();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Dépôt impossible.");
    } finally {
      setBusy(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  }

  async function removeFile(docId: string) {
    if (!window.confirm("Retirer ce fichier déposé par erreur ? Les autres fichiers de l'étape sont conservés.")) return;
    setBusy(true);
    try {
      await deleteStepDocument(manuscriptId, docId);
      await load();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Retrait impossible.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ border: "1px dashed var(--line)", borderRadius: 8, padding: "10px 13px", marginBottom: 12 }}>
      <div style={{ fontSize: 12.5, fontWeight: 600, marginBottom: 6 }}>📎 Documents de l'étape (dépôt de fichiers / scans)</div>
      {files.length === 0 ? (
        <p style={{ fontSize: 12.5, color: "var(--muted)", margin: "0 0 8px" }}>Aucune pièce déposée pour l'instant.</p>
      ) : (
        <ul style={{ listStyle: "none", padding: 0, margin: "0 0 8px" }}>
          {files.map((f) => (
            <li key={f.id} style={{ fontSize: 12.5, padding: "3px 0", borderTop: "1px solid var(--line)", display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              {f.version_id ? (
                <a href={stepAttachmentDownloadUrl(manuscriptId, f.version_id)} target="_blank" rel="noreferrer" style={{ color: "var(--eclosion-dark, #9a7a12)", textDecoration: "underline", fontWeight: 600 }}>
                  📄 {f.title}
                </a>
              ) : (
                <span>{f.title}</span>
              )}
              <span style={{ color: "var(--muted)" }}>{fmtSize(f.file_size)} · {new Date(f.created_at).toLocaleDateString("fr-FR")}</span>
              {f.can_correct && (
                <button type="button" onClick={() => removeFile(f.id)} disabled={busy} style={{ color: "var(--alert)", background: "none", border: "none", fontSize: 12, fontWeight: 600, cursor: busy ? "default" : "pointer", textDecoration: "underline", padding: 0 }}>
                  Retirer
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {canDeposit && (
        <div>
          <input ref={inputRef} type="file" onChange={onPick} disabled={busy} style={{ display: "none" }} />
          <button
            type="button"
            onClick={() => inputRef.current?.click()}
            disabled={busy}
            style={{ background: "#fff", color: "var(--eclosion-dark, #9a7a12)", border: "1px solid var(--eclosion)", borderRadius: 6, padding: "6px 12px", fontSize: 12.5, fontWeight: 600, cursor: "pointer" }}
          >
            {busy ? "Envoi…" : "＋ Déposer un fichier / scan"}
          </button>
        </div>
      )}
    </div>
  );
}

// Étapes pilotées par le moteur de workflow générique (Ch. 4 §4.2), au-delà
// de la décision éditoriale. La réécriture (Ch. 4 §4.3) est activée mais
// facultative (décision opérateur du 04/07/2026) : le responsable de la
// correction décide ici si elle est nécessaire.
function GenericStepValidation({
  manuscriptId,
  stepCode,
  authorAccount = false,
  reloadToken = 0,
  confirm,
  onValidated,
  onPending,
  onError,
  prereqLabel = null,
  prereqCanSee = false,
  prereqOpen = false,
  onGoToPrereq,
  manuscriptTitle = null,
}: {
  manuscriptId: string;
  manuscriptTitle?: string | null;
  stepCode: string;
  authorAccount?: boolean;
  reloadToken?: number;
  confirm: (opts: { title: string; message: string; detail?: string; confirmLabel?: string }) => Promise<boolean>;
  onValidated: (status: string | null, opts?: { confided?: boolean }) => void;
  onPending?: (message: string) => void;
  onError: (message: string) => void;
  prereqLabel?: string | null;
  prereqCanSee?: boolean;
  prereqOpen?: boolean;
  onGoToPrereq?: () => void;
}) {
  const [requiresRewrite, setRequiresRewrite] = useState(false);
  const [assignees, setAssignees] = useState<NextAssignee[]>([]);
  const [nextLabel, setNextLabel] = useState<string | null>(null);
  const [assigneeId, setAssigneeId] = useState("");
  // Étape « à option » (Expertise, Réécriture, Projet) : décision Réaliser/Passer.
  const [optMeta, setOptMeta] = useState<OptionalStepMeta | null>(null);
  const [decision, setDecision] = useState<"realise" | "passe">("realise");
  const [skipReason, setSkipReason] = useState("");
  const [realization, setRealization] = useState<Record<string, string>>({});
  // Erreur affichée JUSTE à côté du bouton (en plus du bandeau haut de page) :
  // sur mobile, le refus apparaissait tout en haut, hors de l'écran — d'où
  // l'impression que « Valider » ne faisait rien.
  const [localError, setLocalError] = useState<string | null>(null);
  // Étapes à DOUBLE validation (BAT Final, Impression) : état des deux signatures.
  const isBat = stepCode === "VALIDATION_BAT";
  const isImpression = stepCode === "IMPRESSION";
  const isDouble = isBat || isImpression;
  const [batState, setBatState] = useState<BatValidationState | null>(null);
  // Nom affiché de l'acte selon l'étape (« le BAT » / « l'impression »).
  const doubleNoun = isImpression ? "l'impression" : "le BAT";
  // Complément de nom (« la 1re signature DU BAT », pas « de le BAT »).
  const ofNoun = isImpression ? "de l'impression" : "du BAT";
  // CONTRE-VALIDATION DU BAT par la Direction générale (D-140) : écran de revue
  // organisé (alertes → chronologie → 3 pièces à ouvrir → décision), motif
  // possible et refus motivé.
  const counterMode = isBat && !!batState?.pre_validated && !!batState?.can_counter_validate;
  const [review, setReview] = useState<BatReviewSummary | null>(null);
  const [decisionNote, setDecisionNote] = useState("");
  const [refusing, setRefusing] = useState(false);

  const doubleLabel =
    batState == null
      ? `Valider ${doubleNoun}`
      : batState.single_signature
        // Direction générale : une seule signature suffit — pas de « 1re signature ».
        ? `Valider ${doubleNoun}`
        : !batState.pre_validated
          ? `Valider ${doubleNoun} (1re signature)`
          : `Contre-valider ${doubleNoun} (Direction générale)`;
  // Compte d'auteur : la « réception et mise en stock » est en réalité une remise
  // à l'auteur (pas de stock) → libellé adapté.
  const authorStepLabel = authorAccount && stepCode === "CONTROLE_QUALITE_IMPRESSION" ? "Valider la réception et remise à l'auteur" : null;
  const label = isDouble ? doubleLabel : (authorStepLabel ?? STEP_ACTION_LABELS[stepCode] ?? "Valider cette étape");

  // Qui pourra prendre le dossier à l'étape SUIVANTE (maquettiste, infographe,
  // correcteur…) : on propose de le confier nommément à l'un d'eux.
  useEffect(() => {
    let alive = true;
    getNextAssignees(manuscriptId)
      .then((r) => { if (alive) { setAssignees(r.assignees); setNextLabel(r.next_step?.label ?? null); } })
      .catch(() => { if (alive) { setAssignees([]); setNextLabel(null); } });
    getOptionalStep(manuscriptId, stepCode)
      .then((m) => { if (alive) { setOptMeta(m); if (m.is_optional && m.mode === "obligatoire") setDecision("realise"); } })
      .catch(() => { if (alive) setOptMeta(null); });
    if (stepCode === "VALIDATION_BAT" || stepCode === "IMPRESSION") {
      getBatValidationState(manuscriptId)
        .then((s) => { if (alive) setBatState(s); })
        .catch(() => { if (alive) setBatState(null); });
    }
    return () => { alive = false; };
    // reloadToken : resynchronise l'état des deux signatures après la 1re
    // signature (qui ne change ni l'ouvrage ni l'étape) — sinon le bouton
    // « Valider (1re signature) » restait affiché et un 2e clic échouait.
  }, [manuscriptId, stepCode, reloadToken]);

  const isOptional = optMeta?.is_optional === true;
  const canSkip = optMeta?.is_optional === true && optMeta.mode === "facultative";

  async function handleValidate() {
    const chosen = assignees.find((a) => a.id === assigneeId);
    const passing = isOptional && decision === "passe";
    if (counterMode) {
      // Confirmation de la CONTRE-VALIDATION (D-140) : on récapitule ce qui a été
      // regardé et les alertes encore ouvertes. Elles ne bloquent pas (c'est la
      // décision de la DG), mais elles doivent être acceptées en connaissance de
      // cause — et elles sont inscrites dans la trace de la validation.
      const alerts = review?.alerts ?? [];
      const viewed = review?.viewed ?? [];
      const total = review?.total ?? 0;
      const ok = await confirm({
        title: "Autoriser l'impression ?",
        message: `Vous contre-validez le BAT${chosen ? ` et confiez la contractualisation à ${chosen.is_me ? "vous-même" : chosen.username}` : ""}.`,
        detail: [
          `Pièces consultées : ${viewed.length} sur ${total}${viewed.length > 0 ? ` (${viewed.join(", ")})` : ""}.`,
          alerts.length > 0 ? `⚠ ${alerts.length} alerte${alerts.length > 1 ? "s" : ""} non résolue${alerts.length > 1 ? "s" : ""} : ${alerts.join(" ")}` : "Aucune alerte.",
        ].join("\n"),
        confirmLabel: alerts.length > 0 ? "Je valide malgré l'alerte" : "Confirmer la contre-validation",
      });
      if (!ok) return;
      const trace = [
        decisionNote.trim() ? `Commentaire DG : ${decisionNote.trim()}` : null,
        `Pièces consultées avant contre-validation : ${viewed.length}/${total}${viewed.length > 0 ? ` (${viewed.join(", ")})` : ""}.`,
        alerts.length > 0 ? `Alertes acceptées : ${alerts.join(" ")}` : null,
      ].filter(Boolean).join("\n");
      setLocalError(null);
      try {
        const result = await validateStep(manuscriptId, stepCode, { observations: trace, ...(assigneeId ? { assignee_id: assigneeId } : {}) });
        onValidated(result.status, { confided: Boolean(assigneeId) });
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Échec de la contre-validation.";
        setLocalError(msg);
        onError(msg);
      }
      return;
    }
    const ok = await confirm({
      title: passing ? "Passer l'étape" : "Valider l'étape",
      message: passing ? `Passer l'étape « ${optMeta && optMeta.is_optional ? optMeta.label : ""} » ?` : `${label} ?`,
      detail: passing
        ? "L'étape sera marquée « passée » (avec votre motif) et le manuscrit avancera à l'étape suivante."
        : chosen
          ? `Le manuscrit passera à l'étape suivante et sera confié à ${chosen.username}.`
          : "Le manuscrit passera à l'étape suivante.",
      confirmLabel: passing ? "Passer l'étape" : label,
    });
    if (!ok) return;
    setLocalError(null);
    try {
      const result = await validateStep(manuscriptId, stepCode, {
        ...(stepCode === "CORRECTION" ? { requires_rewrite: requiresRewrite } : {}),
        ...(assigneeId ? { assignee_id: assigneeId } : {}),
        ...(isOptional
          ? passing
            ? { step_decision: "passe", skip_reason: skipReason }
            : { step_decision: "realise", realization }
          : {}),
      });
      // BAT à double validation : la 1re signature (pré-validation) NE FAIT PAS
      // avancer l'ouvrage — on affiche l'attente de contre-validation et on
      // rafraîchit l'état (le bouton passe alors à « Contre-valider »).
      if (result.pending_counter_validation) {
        onPending?.(result.message ?? "BAT validé — en attente de la contre-validation de la Direction générale.");
        return;
      }
      // Confié à un tiers = une personne précise a été désignée pour l'étape
      // suivante → on n'enchaîne pas automatiquement côté validateur.
      onValidated(result.status, { confided: Boolean(assigneeId) });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Échec de la validation.";
      setLocalError(msg);
      onError(msg);
    }
  }

  async function handleRefuse() {
    const reason = decisionNote.trim();
    if (reason.length < 5) {
      setLocalError("Écrivez dans « Commentaire » ce qui ne va pas (au moins 5 caractères) : l'infographe doit savoir quoi corriger.");
      return;
    }
    const ok = await confirm({
      title: "Refuser le BAT ?",
      message: "Le BAT sera renvoyé à l'infographie avec votre commentaire.",
      detail: `La 1re signature est retirée et le bon à tirer signé est annulé (il reste consultable dans l'historique). L'infographe devra corriger, rouvrir un bon à tirer, le faire signer et signer à nouveau.\n\nVotre commentaire : « ${reason} »`,
      confirmLabel: "Refuser le BAT",
    });
    if (!ok) return;
    setRefusing(true);
    setLocalError(null);
    try {
      const r = await refuseBatCounterValidation(manuscriptId, reason);
      setDecisionNote("");
      onPending?.(r.message);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Échec du refus.";
      setLocalError(msg);
      onError(msg);
    } finally {
      setRefusing(false);
    }
  }

  return (
    <div>
      {optMeta?.is_optional && (
        <div style={{ background: "var(--eclosion-soft)", border: "1px solid var(--eclosion)", borderRadius: 8, padding: "11px 13px", marginBottom: 12 }}>
          <div style={{ fontSize: 13, fontWeight: 600 }}>
            Étape « {optMeta.label} » —{" "}
            <span style={{ color: optMeta.mode === "obligatoire" ? "var(--eclosion-retard, #C4661F)" : "var(--muted)" }}>
              {optMeta.mode === "obligatoire" ? "obligatoire" : "facultative"}
            </span>
          </div>
          <div style={{ display: "flex", gap: 16, margin: "8px 0", flexWrap: "wrap" }}>
            <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13 }}>
              <input type="radio" name={`dec-${stepCode}`} checked={decision === "realise"} onChange={() => setDecision("realise")} />
              Réaliser l'étape
            </label>
            {canSkip && (
              <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13 }}>
                <input type="radio" name={`dec-${stepCode}`} checked={decision === "passe"} onChange={() => setDecision("passe")} />
                Passer l'étape
              </label>
            )}
          </div>
          {decision === "realise" ? (
            <div style={{ display: "grid", gap: 8 }}>
              {optMeta.fields.map((f) => (
                <label key={f.key} style={{ display: "flex", flexDirection: "column", gap: 3, fontSize: 12 }}>
                  <span style={{ color: "var(--muted)" }}>{f.label}{f.required ? " *" : ""}</span>
                  {f.type === "textarea" ? (
                    <textarea rows={2} value={realization[f.key] ?? ""} onChange={(e) => setRealization((r) => ({ ...r, [f.key]: e.target.value }))} style={{ padding: "7px 9px", border: "1px solid var(--line)", borderRadius: 6, fontSize: 13, resize: "vertical" }} />
                  ) : f.type === "select" ? (
                    <select value={realization[f.key] ?? ""} onChange={(e) => setRealization((r) => ({ ...r, [f.key]: e.target.value }))} style={{ padding: "7px 9px", border: "1px solid var(--line)", borderRadius: 6, fontSize: 13 }}>
                      <option value="">— choisir —</option>
                      {(f.options ?? []).map((o) => (<option key={o.value} value={o.value}>{o.label}</option>))}
                    </select>
                  ) : (
                    <input type={f.type === "number" ? "number" : "text"} value={realization[f.key] ?? ""} onChange={(e) => setRealization((r) => ({ ...r, [f.key]: e.target.value }))} style={{ padding: "7px 9px", border: "1px solid var(--line)", borderRadius: 6, fontSize: 13 }} />
                  )}
                </label>
              ))}
              <span style={{ fontSize: 11.5, color: "var(--muted)" }}>
                Le fichier attendu (rapport, version, fiche…) se dépose dans le bloc « Livrable de l'étape » ci-dessus.
              </span>
            </div>
          ) : (
            <label style={{ display: "flex", flexDirection: "column", gap: 3, fontSize: 12 }}>
              <span style={{ color: "var(--muted)" }}>Motif du passage (obligatoire) *</span>
              <textarea rows={2} value={skipReason} onChange={(e) => setSkipReason(e.target.value)} style={{ padding: "7px 9px", border: "1px solid var(--line)", borderRadius: 6, fontSize: 13, resize: "vertical" }} placeholder="Ex. : ouvrage non scientifique, pas de réécriture nécessaire…" />
            </label>
          )}
        </div>
      )}
      {stepCode === "CORRECTION" && (
        <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13, marginBottom: 10 }}>
          <input type="checkbox" checked={requiresRewrite} onChange={(e) => setRequiresRewrite(e.target.checked)} />
          Cette version nécessite une réécriture avant de poursuivre
        </label>
      )}
      {counterMode && batState && (
        <BatCounterValidationReview manuscriptId={manuscriptId} manuscriptTitle={manuscriptTitle} batState={batState} onSummary={setReview} />
      )}
      {isDouble && batState && !counterMode && (
        <div style={{
          background: batState.pre_validated ? "var(--eclosion-soft, #FAF3DA)" : "var(--amber-soft, #F6E7D2)",
          border: `1px solid ${batState.pre_validated ? "var(--eclosion, #D9B21A)" : "#E7C98A"}`,
          color: "#5a4a10", borderRadius: 8, padding: "10px 13px", fontSize: 12.5, marginBottom: 12, lineHeight: 1.55,
        }}>
          <div style={{ fontWeight: 700, marginBottom: 3 }}>{isImpression ? "Lancement de l'impression" : "BAT Final"} — {batState.single_signature ? "validation Direction générale" : "double validation"}</div>
          {batState.single_signature ? (
            <span>
              Vous validez au titre de la <strong>Direction générale</strong> : <strong>une seule signature suffit</strong>.
              Votre validation autorise {isImpression ? "directement l'impression" : "directement le passage à l'impression"}, sans contre-validation.
            </span>
          ) : !batState.pre_validated ? (
            <span>
              {isImpression ? "Le lancement de l'impression" : "Le BAT Final autorise l'impression : il"} demande <strong>deux signatures</strong>. Votre validation est la
              <strong> 1re signature</strong> ; elle sera ensuite soumise à la <strong>contre-validation de la Direction générale</strong>.
              L'impression ne démarrera qu'une fois contre-validée.
            </span>
          ) : batState.is_pre_validator ? (
            <span>
              Vous avez validé {doubleNoun}{batState.pre_validated_at ? ` le ${new Date(batState.pre_validated_at).toLocaleDateString("fr-FR")}` : ""}.
              <strong> En attente de la contre-validation de la Direction générale</strong> pour autoriser l'impression.
            </span>
          ) : batState.can_counter_validate ? (
            <span>
              La <strong>1re signature</strong> {ofNoun} a été posée{batState.pre_validator ? ` par ${batState.pre_validator.username}` : ""}.
              <strong> Votre contre-validation autorisera l'impression.</strong>
            </span>
          ) : (
            <span>
              La <strong>1re signature</strong> {ofNoun} a été posée{batState.pre_validator ? ` par ${batState.pre_validator.username}` : ""}.
              <strong> En attente de la contre-validation de la Direction générale.</strong>
            </span>
          )}
          {/* Repère : oriente vers la rubrique opérationnelle (devis, bon de
              commande, réception) — distincte du feu vert « Valider l'impression ». */}
          {isImpression && (
            <div style={{ marginTop: 8, paddingTop: 8, borderTop: "1px dashed #E7C98A" }}>
              💡 Avant de valider : préparez le <strong>devis</strong> et le <strong>bon de commande</strong> dans la rubrique <strong>« Impression et fabrication »</strong> (plus bas sur cette fiche) — imprimeur, devis, bon de commande, puis réception des exemplaires.
            </div>
          )}
        </div>
      )}
      {/* État du BON À TIRER avant la 1re signature du BAT Final : fichier final
          (intérieur + couverture) + liste de contrôle + signature du bon à tirer.
          Tant que ce n'est pas prêt, la 1re signature est bloquée (demande 15/10). */}
      {/* Convergence AMONT : ce qui doit être prêt AVANT de pouvoir ouvrir le bon
          à tirer. Tant que la liste n'est pas vide, « Ouvrir le bon à tirer » est
          refusé — on dit donc à l'infographe, en clair, quoi préparer (D-111). */}
      {isBat && batState && batState.bat_open === false && (batState.bat_convergence_missing?.length ?? 0) > 0 && (
        <div style={{ background: "var(--alert-soft)", color: "var(--alert)", border: "1px solid var(--alert)", borderRadius: 8, padding: "10px 13px", fontSize: 12.5, marginBottom: 12, lineHeight: 1.55 }}>
          <div style={{ fontWeight: 700, marginBottom: 4 }}>⚠️ Le bon à tirer ne peut pas encore être ouvert — à préparer d'abord :</div>
          <ul style={{ margin: 0, paddingLeft: 18 }}>
            {batState.bat_convergence_missing!.map((k) => <li key={k} style={{ marginBottom: 3 }}>{BAT_CONVERGENCE_GUIDE[k] ?? k}</li>)}
          </ul>
          <div style={{ marginTop: 6, fontStyle: "italic" }}>Une fois ces éléments prêts, revenez ici : « Ouvrir le bon à tirer » deviendra possible.</div>
        </div>
      )}
      {isBat && batState && batState.can_pre_validate && batState.bat_signed === false && (
        <div style={{ background: "var(--amber-soft, #F6E7D2)", border: "1px solid #E7C98A", color: "#5a4a10", borderRadius: 8, padding: "10px 13px", fontSize: 12.5, marginBottom: 12, lineHeight: 1.6 }}>
          <div style={{ fontWeight: 700, marginBottom: 4 }}>Suivi de la préparation du bon à tirer <span style={{ fontWeight: 400 }}>(ces voyants se cochent tout seuls — rien à cliquer ici)</span></div>
          <div>{batState.bat_has_interior ? "✅" : "⬜"} Fichier intérieur (texte) déposé</div>
          <div>{batState.bat_has_cover ? "✅" : "⬜"} Fichier couverture déposé</div>
          <div>{(batState.bat_checklist_blocking_remaining ?? 1) === 0 && (batState.bat_checklist_total ?? 0) > 0 ? "✅" : "⬜"} Liste de contrôle cochée{(batState.bat_checklist_total ?? 0) > 0 ? ` (${(batState.bat_checklist_total ?? 0) - (batState.bat_checklist_blocking_remaining ?? 0)}/${batState.bat_checklist_total} points essentiels)` : ""}</div>
          <div>{batState.bat_signed ? "✅" : "⬜"} Bon à tirer signé</div>
          <div style={{ marginTop: 6 }}>Préparez le bon à tirer dans l'encadré <strong>« BAT Final et contrôle qualité »</strong> affiché <strong>juste en dessous</strong> : déposez le fichier final (intérieur + couverture), cochez la liste de contrôle, déposez le scan signé par l'auteur, puis signez. La 1re signature deviendra alors possible.</div>
        </div>
      )}
      {counterMode && (
        <div style={{ fontSize: 15, fontWeight: 700, margin: "4px 0 8px", paddingTop: 10, borderTop: "2px solid var(--eclosion, #D9B21A)" }}>Votre décision</div>
      )}
      {assignees.length > 0 && (!isDouble || (!!batState?.pre_validated && !!batState?.can_counter_validate)) && (
        <label style={{ display: "block", fontSize: 13, marginBottom: 10 }}>
          <span style={{ display: "block", color: "var(--muted)", marginBottom: 4 }}>
            Transmettre à{nextLabel ? ` (${nextLabel})` : ""} :
          </span>
          <select value={assigneeId} onChange={(e) => setAssigneeId(e.target.value)} style={{ padding: "9px 10px", border: "1px solid var(--line)", borderRadius: 6, fontSize: 13, minWidth: 240, maxWidth: "100%", minHeight: 44 }}>
            <option value="">{counterMode ? "Toutes les personnes habilitées (personne désignée)" : "Tout le service (personne désignée)"}</option>
            {assignees.map((a) => {
              // Tous les rôles de la personne (D-140) : on sait à quel titre elle
              // reçoit le dossier ; « Moi-même » pour s'attribuer l'étape.
              const roles = a.roles && a.roles.length > 0 ? a.roles.join(" · ") : a.role;
              return (
                <option key={a.id} value={a.id}>{a.is_me ? `Moi-même — ${a.username}` : a.username}{roles ? ` — ${roles}` : ""}</option>
              );
            })}
          </select>
          <span style={{ display: "block", color: "var(--muted)", fontSize: 11.5, marginTop: 3 }}>
            Sans choix, toutes les personnes habilitées sont prévenues. En désignant une personne, elle seule est prévenue et devient responsable de l'étape.
          </span>
        </label>
      )}
      {counterMode && (
        <label style={{ display: "block", fontSize: 13, marginBottom: 10 }}>
          <span style={{ display: "block", color: "var(--muted)", marginBottom: 4 }}>
            Commentaire <span style={{ fontSize: 11.5 }}>(obligatoire si vous refusez)</span>
          </span>
          <textarea
            rows={3}
            value={decisionNote}
            onChange={(e) => setDecisionNote(e.target.value)}
            placeholder="Ex. : la couverture ne correspond pas à l'intérieur"
            style={{ width: "100%", boxSizing: "border-box", padding: "8px 10px", border: "1px solid var(--line)", borderRadius: 6, fontSize: 13, resize: "vertical", fontFamily: "inherit" }}
          />
        </label>
      )}
      {prereqLabel && (
        <div style={{ background: "var(--amber-soft, #F6E7D2)", border: "1px solid #E7C98A", color: "#8A5A00", borderRadius: 8, padding: "9px 12px", fontSize: 12.5, marginBottom: 10, lineHeight: 1.5 }}>
          ⚠ <strong>{prereqLabel}</strong> doit être renseigné(e) <strong>avant</strong> de valider — sinon le passage à l'étape suivante est refusé.{" "}
          {prereqCanSee ? (
            <button type="button" onClick={() => onGoToPrereq?.()} style={{ background: prereqOpen ? "var(--eclosion, #D9B21A)" : "#fff", border: "1px solid var(--eclosion, #D9B21A)", color: prereqOpen ? "#0B0B0C" : "var(--eclosion-dark, #9a7a12)", fontWeight: 700, borderRadius: 6, cursor: "pointer", padding: "4px 10px", fontSize: 12.5 }}>
              {prereqOpen ? "Masquer la section ▴" : "Remplir la section ici ▾"}
            </button>
          ) : (
            <span style={{ fontWeight: 600 }}>Renseigné(e) par le pôle responsable de l'étape.</span>
          )}
        </div>
      )}
      {localError && (
        <div style={{ marginTop: 10, background: "var(--alert-soft)", color: "var(--alert)", border: "1px solid var(--alert)", borderRadius: 8, padding: "9px 12px", fontSize: 12.5, lineHeight: 1.5 }}>
          ⚠ {localError}
        </div>
      )}
      {/* BAT : on n'affiche le bouton que si l'utilisateur courant a bien une
          action (pré-valider ou contre-valider). Le pré-validateur en attente, ou
          un tiers sans autorité de contre-validation, ne voient que l'état. */}
      {(!isDouble || !batState || batState.can_pre_validate || batState.can_counter_validate) && (() => {
        // Verrou 1re signature du BAT Final : tant que le bon à tirer n'est pas
        // signé (fichier final + liste de contrôle), on empêche la validation.
        const batBlocks = isBat && !!batState && batState.can_pre_validate && batState.bat_signed === false;
        return (
          <ActionButton
            onClick={handleValidate}
            disabled={batBlocks}
            title={batBlocks ? "Préparez d'abord le bon à tirer (fichier final + liste de contrôle + signature) dans la section « BAT Final et contrôle qualité »." : undefined}
          >
            {isOptional && decision === "passe" ? "Passer l'étape" : label}
          </ActionButton>
        );
      })()}
      {counterMode && (
        <div style={{ marginTop: 10 }}>
          <button
            type="button"
            onClick={handleRefuse}
            disabled={refusing}
            style={{ background: "#fff", color: "var(--alert)", border: "1px solid var(--alert)", borderRadius: 6, padding: "8px 14px", minHeight: 40, fontSize: 13, fontWeight: 600, cursor: refusing ? "wait" : "pointer", opacity: refusing ? 0.6 : 1 }}
          >
            Refuser et renvoyer à l'infographie
          </button>
          <div style={{ fontSize: 11.5, color: "var(--muted)", marginTop: 4 }}>
            Retire la 1re signature et annule le bon à tirer signé : l'infographe reçoit votre commentaire et refait le BAT. L'ouvrage reste au BAT Final.
          </div>
        </div>
      )}
    </div>
  );
}

// Édition de la fiche d'enregistrement (correction d'erreur/oubli) — ouvrage +
// identité complète de l'auteur + frais de dépôt + délai de réponse. Motif
// obligatoire ; verrouillée dès contrat signé (bouton d'ouverture désactivé).
const FICHE_INPUT: React.CSSProperties = { width: "100%", padding: "8px 10px", border: "1px solid var(--line)", borderRadius: 6, fontSize: 13 };
function FField({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label style={{ display: "block", fontSize: 12, color: "var(--muted)" }}>
      <span style={{ display: "block", marginBottom: 4 }}>{label}</span>
      {children}
    </label>
  );
}
function d10(v?: string | null): string {
  return v ? String(v).slice(0, 10) : "";
}

// Relancer le parcours COMPLET d'un ouvrage du fonds (archivage, D-105) : on
// choisit l'infographe pressenti, on peut retirer une date de parution erronée,
// et on confirme avec un motif. L'ouvrage repart à l'inscription et traverse
// toutes les étapes marquées.
function RelaunchCircuitModal({
  manuscript,
  onClose,
  onDone,
}: {
  manuscript: ManuscriptDetailData;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const [integrators, setIntegrators] = useState<{ id: string; name: string }[]>([]);
  const [integratorId, setIntegratorId] = useState("");
  // Statut de publication : « published » = déjà paru (on conserve/saisit la vraie
  // date, elle fait foi) ; « unpublished » = première publication (on retire la date).
  const [pubStatus, setPubStatus] = useState<"published" | "unpublished">(manuscript.publicationDate ? "published" : "unpublished");
  const [pubDate, setPubDate] = useState(manuscript.publicationDate ? String(manuscript.publicationDate).slice(0, 10) : "");
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [localErr, setLocalErr] = useState<string | null>(null);

  useEffect(() => {
    getCoverIntegrators().then(setIntegrators).catch(() => {});
  }, []);

  async function submit() {
    setLocalErr(null);
    if (reason.trim().length < 3) {
      setLocalErr("Indiquez le motif (au moins 3 caractères).");
      return;
    }
    if (pubStatus === "published" && !pubDate) {
      setLocalErr("Indiquez la date de publication réelle (ou choisissez « pas encore publié »).");
      return;
    }
    setSaving(true);
    try {
      await relaunchManuscriptCircuit(manuscript.id, {
        reason: reason.trim(),
        cover_integrator_id: integratorId || undefined,
        ...(pubStatus === "unpublished" ? { clear_publication_date: true } : { publication_date: pubDate }),
      });
      onDone("Parcours relancé : l'ouvrage repart à l'inscription et traversera toutes les étapes (mise en page comprise).");
    } catch (err) {
      setLocalErr(err instanceof Error ? err.message : "Relancement impossible.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      onClick={onClose}
      style={{ position: "fixed", inset: 0, background: "rgba(11,18,32,.55)", zIndex: 50, display: "flex", alignItems: "flex-start", justifyContent: "center", padding: "24px 12px", overflowY: "auto" }}
    >
      <div onClick={(e) => e.stopPropagation()} style={{ background: "var(--card, #fff)", borderRadius: 12, padding: 20, width: "min(560px, 100%)", boxShadow: "0 12px 40px rgba(0,0,0,.25)" }}>
        <h2 style={{ fontFamily: "var(--font-title)", fontSize: 18, margin: "0 0 4px" }}>Relancer le parcours complet — {manuscript.manuscriptNumber}</h2>
        <p style={{ fontSize: 12.5, color: "var(--muted)", margin: "0 0 14px", lineHeight: 1.5 }}>
          Archivage : l'ouvrage repart à l'<strong>inscription</strong> et traverse <strong>toutes les étapes</strong> (vérification → … → correction → <strong>mise en page</strong> → références → infographie → BAT…), chacune marquée sur les tableaux. Les étapes déjà faites sont remises à « à faire » pour être re-parcourues. À utiliser pour archiver un ouvrage du fonds, « comme s'il n'avait jamais été édité ».
        </p>

        {localErr && (
          <div style={{ background: "var(--alert-soft)", color: "var(--alert)", borderRadius: 6, padding: "8px 11px", fontSize: 12.5, marginBottom: 10 }}>{localErr}</div>
        )}

        <div style={{ display: "grid", gap: 12 }}>
          <FField label="Infographe pressenti (facultatif — délégué dès maintenant)">
            <select style={FICHE_INPUT} value={integratorId} onChange={(e) => setIntegratorId(e.target.value)}>
              <option value="">— À désigner plus tard —</option>
              {integrators.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
            </select>
          </FField>

          <FField label="Statut de publication de cet ouvrage">
            <select style={FICHE_INPUT} value={pubStatus} onChange={(e) => setPubStatus(e.target.value as "published" | "unpublished")}>
              <option value="unpublished">Pas encore publié — première publication (retirer la date)</option>
              <option value="published">Déjà publié — conserver la date réelle (elle fait foi)</option>
            </select>
          </FField>
          {pubStatus === "published" && (
            <FField label="Date de publication réelle *">
              <input type="date" style={FICHE_INPUT} value={pubDate} max={new Date().toISOString().slice(0, 10)} onChange={(e) => setPubDate(e.target.value)} />
            </FField>
          )}

          <FField label="Motif (tracé au journal) *">
            <input style={FICHE_INPUT} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="ex. archivage du parcours de production" />
          </FField>
        </div>

        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 16 }}>
          <button type="button" onClick={onClose} disabled={saving} style={barBtn()}>Annuler</button>
          <button type="button" onClick={submit} disabled={saving} style={{ ...barBtn("primary"), opacity: saving ? 0.6 : 1 }}>
            {saving ? "Relancement…" : "♻️ Relancer le parcours"}
          </button>
        </div>
      </div>
    </div>
  );
}

function EditFicheModal({
  manuscript,
  onClose,
  onSaved,
  onError,
}: {
  manuscript: ManuscriptDetailData;
  onClose: () => void;
  onSaved: () => void;
  onError: (m: string) => void;
}) {
  const author = manuscript.workContributors.find((c) => c.role === "author")?.partner ?? manuscript.workContributors[0]?.partner;
  const [genres, setGenres] = useState<Genre[]>([]);
  const [users, setUsers] = useState<UserSummary[]>([]);
  const [saving, setSaving] = useState(false);
  const [reason, setReason] = useState("");
  // Erreur affichée DANS le modal (l'ancienne bannière parente était masquée par
  // le voile du modal — le bouton semblait « ne pas réagir »).
  const [localErr, setLocalErr] = useState<string | null>(null);
  const [form, setForm] = useState({
    title: manuscript.title ?? "",
    subtitle: manuscript.subtitle ?? "",
    language: manuscript.language ?? "fr",
    genre_id: manuscript.genreId ?? manuscript.genre?.id ?? "",
    owner_id: manuscript.owner.id,
    evaluation_fee_choice: (manuscript.evaluationFeeChoice ?? "non_defini") as "non_defini" | "a_payer" | "sans_frais",
    author_response_delay_days: manuscript.authorResponseDelayDays != null ? String(manuscript.authorResponseDelayDays) : "",
  });
  const [a, setA] = useState({
    first_name: author?.firstName ?? "",
    last_name: author?.lastName ?? "",
    pen_name: author?.penName ?? "",
    nationality: author?.nationality ?? "",
    birth_date: d10(author?.birthDate),
    birth_place: author?.birthPlace ?? "",
    profession: author?.profession ?? "",
    id_type: author?.idType ?? "",
    id_number: author?.idNumber ?? "",
    id_issued_date: d10(author?.idIssuedDate),
    id_issued_place: author?.idIssuedPlace ?? "",
    niu: author?.niu ?? "",
    country: author?.country ?? "",
    city: author?.city ?? "",
    quartier: author?.quartier ?? "",
    address: author?.address ?? "",
    postal_box: author?.postalBox ?? "",
    email: author?.email ?? "",
    phone: author?.phone ?? "",
    whatsapp: author?.whatsapp ?? "",
    other_contact: author?.otherContact ?? "",
  });
  const set = (k: keyof typeof a, v: string) => setA((cur) => ({ ...cur, [k]: v }));
  const setF = (k: keyof typeof form, v: string) => setForm((cur) => ({ ...cur, [k]: v }));

  useEffect(() => {
    listGenres().then(setGenres).catch(() => {});
    listUsers().then(setUsers).catch(() => {});
  }, []);

  async function submit() {
    setLocalErr(null);
    if (!a.first_name.trim() || !a.last_name.trim()) {
      setLocalErr("Le nom et le prénom de l'auteur sont obligatoires.");
      return;
    }
    if (!form.title.trim()) {
      setLocalErr("Le titre de l'ouvrage est obligatoire.");
      return;
    }
    if (reason.trim().length < 3) {
      setLocalErr("Indiquez le motif de la correction (au moins 3 caractères) dans le champ ci-dessous.");
      return;
    }
    setSaving(true);
    try {
      // Dates : vide → non transmis ; sinon ISO (le serveur efface avec \"\").
      const authorPayload: Record<string, string> = { first_name: a.first_name.trim(), last_name: a.last_name.trim() };
      for (const [k, v] of Object.entries(a)) {
        if (k === "first_name" || k === "last_name") continue;
        if (k === "birth_date" || k === "id_issued_date") {
          authorPayload[k] = v ? new Date(v).toISOString() : "";
        } else {
          authorPayload[k] = v;
        }
      }
      await updateManuscriptRegistration(manuscript.id, {
        modification_reason: reason.trim(),
        title: form.title.trim() || undefined,
        subtitle: form.subtitle,
        language: form.language.trim() || undefined,
        genre_id: form.genre_id || undefined,
        owner_id: form.owner_id || undefined,
        evaluation_fee_choice: form.evaluation_fee_choice,
        author_response_delay_days: form.author_response_delay_days.trim() ? Number(form.author_response_delay_days) : null,
        author: authorPayload as unknown as Parameters<typeof updateManuscriptRegistration>[1]["author"],
      });
      onSaved();
    } catch (err) {
      setLocalErr(err instanceof Error ? err.message : "Enregistrement impossible.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      onClick={onClose}
      style={{ position: "fixed", inset: 0, background: "rgba(11,18,32,.55)", zIndex: 50, display: "flex", alignItems: "flex-start", justifyContent: "center", padding: "24px 12px", overflowY: "auto" }}
    >
      <div onClick={(e) => e.stopPropagation()} style={{ background: "var(--card, #fff)", borderRadius: 12, padding: 20, width: "min(720px, 100%)", boxShadow: "0 12px 40px rgba(0,0,0,.25)" }}>
        <h2 style={{ fontFamily: "var(--font-title)", fontSize: 18, margin: "0 0 4px" }}>Modifier la fiche — {manuscript.manuscriptNumber}</h2>
        <p style={{ fontSize: 12.5, color: "var(--muted)", margin: "0 0 14px" }}>
          Corrigez une erreur ou complétez un oubli. Chaque modification est tracée au journal avec son motif. La fiche se verrouille dès la signature du contrat.
        </p>

        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
          <div style={{ gridColumn: "1 / -1", fontWeight: 700, fontSize: 13, color: "var(--eclosion-dark, #9a7a12)", marginTop: 2 }}>Ouvrage</div>
          <FField label="Titre *"><input style={FICHE_INPUT} value={form.title} onChange={(e) => setF("title", e.target.value)} /></FField>
          <FField label="Sous-titre"><input style={FICHE_INPUT} value={form.subtitle} onChange={(e) => setF("subtitle", e.target.value)} /></FField>
          <FField label="Langue *"><input style={FICHE_INPUT} value={form.language} onChange={(e) => setF("language", e.target.value)} /></FField>
          <FField label="Domaine"><select style={FICHE_INPUT} value={form.genre_id} onChange={(e) => setF("genre_id", e.target.value)}>{genres.map((g) => <option key={g.id} value={g.id}>{g.label}</option>)}</select></FField>
          <FField label="Responsable du dossier"><select style={FICHE_INPUT} value={form.owner_id} onChange={(e) => setF("owner_id", e.target.value)}>{users.map((u) => <option key={u.id} value={u.id}>{u.username}</option>)}</select></FField>

          <div style={{ gridColumn: "1 / -1", fontWeight: 700, fontSize: 13, color: "var(--eclosion-dark, #9a7a12)", marginTop: 8 }}>Auteur — état civil</div>
          <FField label="Prénom *"><input style={FICHE_INPUT} value={a.first_name} onChange={(e) => set("first_name", e.target.value)} /></FField>
          <FField label="Nom *"><input style={FICHE_INPUT} value={a.last_name} onChange={(e) => set("last_name", e.target.value)} /></FField>
          <FField label="Pseudonyme"><input style={FICHE_INPUT} value={a.pen_name} onChange={(e) => set("pen_name", e.target.value)} /></FField>
          <FField label="Nationalité"><input style={FICHE_INPUT} value={a.nationality} onChange={(e) => set("nationality", e.target.value)} /></FField>
          <FField label="Date de naissance"><input type="date" style={FICHE_INPUT} value={a.birth_date} onChange={(e) => set("birth_date", e.target.value)} /></FField>
          <FField label="Lieu de naissance"><input style={FICHE_INPUT} value={a.birth_place} onChange={(e) => set("birth_place", e.target.value)} /></FField>
          <FField label="Travail / emploi"><input style={FICHE_INPUT} value={a.profession} onChange={(e) => set("profession", e.target.value)} /></FField>

          <div style={{ gridColumn: "1 / -1", fontWeight: 700, fontSize: 13, color: "var(--eclosion-dark, #9a7a12)", marginTop: 8 }}>Auteur — pièce d'identité</div>
          <FField label="Type de pièce">
            <select style={FICHE_INPUT} value={a.id_type} onChange={(e) => set("id_type", e.target.value)}>
              <option value="">—</option>
              <option value="CNI">Carte nationale d'identité (CNI)</option>
              <option value="Passeport">Passeport</option>
              <option value="Carte de séjour">Carte de séjour</option>
              <option value="Permis de conduire">Permis de conduire</option>
              <option value="Récépissé">Récépissé</option>
              <option value="Autre">Autre</option>
            </select>
          </FField>
          <FField label="Numéro de la pièce"><input style={FICHE_INPUT} value={a.id_number} onChange={(e) => set("id_number", e.target.value)} /></FField>
          <FField label="Délivrée le"><input type="date" style={FICHE_INPUT} value={a.id_issued_date} onChange={(e) => set("id_issued_date", e.target.value)} /></FField>
          <FField label="Délivrée à"><input style={FICHE_INPUT} value={a.id_issued_place} onChange={(e) => set("id_issued_place", e.target.value)} /></FField>
          <FField label="NIU (identifiant fiscal)"><input style={FICHE_INPUT} value={a.niu} onChange={(e) => set("niu", e.target.value)} /></FField>

          <div style={{ gridColumn: "1 / -1", fontWeight: 700, fontSize: 13, color: "var(--eclosion-dark, #9a7a12)", marginTop: 8 }}>Auteur — coordonnées & résidence</div>
          <FField label="Pays"><input style={FICHE_INPUT} value={a.country} onChange={(e) => set("country", e.target.value)} /></FField>
          <FField label="Ville"><input style={FICHE_INPUT} value={a.city} onChange={(e) => set("city", e.target.value)} /></FField>
          <FField label="Quartier"><input style={FICHE_INPUT} value={a.quartier} onChange={(e) => set("quartier", e.target.value)} /></FField>
          <FField label="Résidence / adresse"><input style={FICHE_INPUT} value={a.address} onChange={(e) => set("address", e.target.value)} /></FField>
          <FField label="Boîte postale (BP)"><input style={FICHE_INPUT} value={a.postal_box} onChange={(e) => set("postal_box", e.target.value)} /></FField>
          <FField label="E-mail"><input type="email" style={FICHE_INPUT} value={a.email} onChange={(e) => set("email", e.target.value)} /></FField>
          <FField label="Téléphone"><input style={FICHE_INPUT} value={a.phone} onChange={(e) => set("phone", e.target.value)} /></FField>
          <FField label="WhatsApp"><input style={FICHE_INPUT} value={a.whatsapp} onChange={(e) => set("whatsapp", e.target.value)} /></FField>
          <FField label="Autre moyen de contact"><input style={FICHE_INPUT} value={a.other_contact} onChange={(e) => set("other_contact", e.target.value)} /></FField>

          <div style={{ gridColumn: "1 / -1", fontWeight: 700, fontSize: 13, color: "var(--eclosion-dark, #9a7a12)", marginTop: 8 }}>Traitement éditorial</div>
          <FField label="Frais de dépôt pour évaluation">
            <select style={FICHE_INPUT} value={form.evaluation_fee_choice} onChange={(e) => setF("evaluation_fee_choice", e.target.value)}>
              <option value="non_defini">À décider plus tard</option>
              <option value="a_payer">À payer par l'auteur</option>
              <option value="sans_frais">Sans frais</option>
            </select>
          </FField>
          <FField label="Délai de réponse à l'auteur (jours)"><input type="number" min={0} style={FICHE_INPUT} value={form.author_response_delay_days} onChange={(e) => setF("author_response_delay_days", e.target.value)} /></FField>
        </div>

        <div style={{ marginTop: 14, borderTop: "1px solid var(--line)", paddingTop: 12 }}>
          <FField label="Motif de la correction * (tracé au journal)">
            <input style={FICHE_INPUT} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Ex. Nom de l'auteur mal orthographié à la saisie." />
          </FField>
        </div>

        {localErr && (
          <div style={{ marginTop: 12, background: "var(--alert-soft, #f8e3dc)", color: "var(--alert, #C4661F)", border: "1px solid var(--alert, #C4661F)", borderRadius: 8, padding: "8px 12px", fontSize: 13 }}>
            {localErr}
          </div>
        )}
        <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 14 }}>
          <button onClick={onClose} style={barBtn()}>Annuler</button>
          {/* Le bouton reste cliquable : la validation renvoie un message clair DANS
              le modal (avant, il était désactivé/silencieux → « ne réagit pas »). */}
          <button onClick={submit} disabled={saving} style={{ ...barBtn("primary"), opacity: saving ? 0.6 : 1 }}>
            {saving ? "Enregistrement…" : "Enregistrer les corrections"}
          </button>
        </div>
      </div>
    </div>
  );
}
