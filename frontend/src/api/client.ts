// En production, le frontend compilé est servi par le backend sur la MÊME
// origine : on utilise donc des URL relatives ("") pour que les appels partent
// vers le bon hôte quel que soit le domaine de déploiement (Scalingo…).
// En développement, le frontend (Vite, port 5173) doit viser le backend sur le
// port 3000. VITE_API_BASE reste surchargeable si besoin.
// Auparavant, le repli sur "http://localhost:3000" en production faisait échouer
// silencieusement la connexion (requête bloquée pour contenu mixte sur une page
// HTTPS) — le bouton « Se connecter » semblait alors ne rien faire.
const API_BASE = import.meta.env.VITE_API_BASE ?? (import.meta.env.DEV ? "http://localhost:3000" : "");

export interface EffectiveUser {
  id: string;
  username: string;
  email: string;
  mfa_enabled: boolean;
  language?: "fr" | "en";
  account_type?: "internal" | "external";
  roles: string[];
  permissions: string[];
  impersonating?: boolean;
  impersonator?: { id: string; username: string } | null;
}

interface ApiError {
  code: string;
  message: string;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, {
    ...init,
    credentials: "include",
    // Toujours interroger le réseau (jamais le cache HTTP du navigateur/proxy) :
    // sinon une lecture juste après une saisie peut renvoyer l'ancienne donnée
    // — d'où l'impression que « ça met 1–2 min à s'actualiser » voire qu'il faut
    // se reconnecter. Les données de l'ERP doivent toujours être fraîches.
    cache: "no-store",
    // Ne déclarer le type JSON que s'il y a un corps : sinon Fastify rejette une
    // requête POST sans corps (FST_ERR_CTP_EMPTY_JSON_BODY).
    headers: { ...(init?.body ? { "Content-Type": "application/json" } : {}), ...init?.headers },
  });
  if (!response.ok) {
    const error = (await response.json().catch(() => null)) as ApiError | null;
    const err = new Error(error?.message ?? `Erreur ${response.status}`) as Error & { status?: number };
    err.status = response.status;
    throw err;
  }
  return response.json() as Promise<T>;
}

export function fetchMe(): Promise<EffectiveUser> {
  return request<EffectiveUser>("/api/v1/me");
}

// Grands indicateurs du tableau de bord. Chaque valeur est null si l'utilisateur
// n'a pas la permission de consultation correspondante (l'indicateur est alors masqué).
export interface PipelineStage {
  code: string;
  label: string;
  step_order: number;
  count: number;
}

export interface DashboardStats {
  ouvrages: number | null;
  ouvrages_en_cours: number | null;
  utilisateurs: number | null;
  ventes: number | null;
  chiffre_affaires: number | null;
  // "company" = CA global entreprise ; "team" = total de tous les commerciaux ;
  // "own" = CA du commercial connecté.
  chiffre_affaires_scope?: "company" | "team" | "own" | null;
  stock: number | null;
  ruptures: number | null;
  taches_en_retard: number | null;
  pipeline: PipelineStage[] | null;
  // Nombre total d'étapes du circuit (pour l'avancement réel de chaque étape).
  pipeline_steps_total: number | null;
}

export function getDashboardStats() {
  return request<DashboardStats>("/api/v1/dashboard/stats");
}

// Chiffre d'affaires ventilé par famille (facturé / encaissé / créances).
export interface RevenueFamily {
  key: "livre_scolaire" | "livre_general" | "communication" | "prestations";
  label: string;
  factureHt: number;
  facture: number;
  encaisse: number;
  creances: number;
}
export interface RevenueByFamily {
  families: RevenueFamily[];
  total: { factureHt: number; facture: number; encaisse: number; creances: number };
}
export function getRevenueByFamily() {
  return request<RevenueByFamily>("/api/v1/dashboard/revenue-by-family");
}

// Bilan par année : grands indicateurs déclinés par année + mouvement global.
export interface AnnualSummary {
  years: number[];
  year: number;
  ca: RevenueByFamily;
  ouvrages_parus: number;
  exemplaires: { scolaire: number; simple: number };
  droits_verses: number;
  global: {
    per_year: { year: number; ca_facture: number; ca_encaisse: number; ouvrages_parus: number }[];
    total: {
      ca_facture: number;
      ca_encaisse: number;
      ouvrages_parus: number;
      exemplaires_scolaire: number;
      exemplaires_simple: number;
      droits_verses: number;
    };
  };
}
export function getAnnualSummary(year?: number) {
  const qs = year ? `?year=${encodeURIComponent(String(year))}` : "";
  return request<AnnualSummary>(`/api/v1/dashboard/annual-summary${qs}`);
}

// Recherche rapide de la barre supérieure : un aperçu léger et cliquable par
// ouvrage (titre, auteur, ISBN). Filtrée côté serveur selon les droits.
export interface QuickSearchResult {
  id: string;
  manuscriptNumber: string;
  title: string;
  author: string | null;
  isbn: string | null;
}

export function quickSearch(q: string) {
  return request<{ results: QuickSearchResult[] }>(`/api/v1/quick-search?q=${encodeURIComponent(q)}`);
}

// Noms des personnes connectées, regroupés par grand pôle. Réservé aux profils
// habilités : Direction générale et super-administrateur (tous les pôles), ou
// chef de département (son seul grand pôle). 403 sinon.
export interface PolePresenceUser {
  name: string;
  activity: "active" | "away";
}

export interface PolePresence {
  pole: string;
  users: PolePresenceUser[];
}

export function getPresenceNames() {
  return request<{ total: number; poles: PolePresence[] }>("/api/v1/presence/names");
}

export function login(username: string, password: string) {
  return request<{ requires_2fa: boolean; challenge_id?: string }>("/api/v1/auth/login", {
    method: "POST",
    body: JSON.stringify({ username, password }),
  });
}

export function verifyTwoFactor(challengeId: string, code: string) {
  return request<{ requires_2fa: false }>("/api/v1/auth/2fa", {
    method: "POST",
    body: JSON.stringify({ challenge_id: challengeId, code }),
  });
}

// Sécurité du compte (Ch. 2)
export function changePassword(currentPassword: string, newPassword: string) {
  return request<{ ok: true }>("/api/v1/auth/change-password", {
    method: "POST",
    body: JSON.stringify({ current_password: currentPassword, new_password: newPassword }),
  });
}

export function requestIdentifierChange(input: { current_password: string; new_username?: string; new_email?: string }) {
  return request<{ ok: true; email_sent: boolean; confirmation_url?: string }>("/api/v1/auth/request-identifier-change", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function confirmIdentifierChange(token: string) {
  return request<{ ok: true }>("/api/v1/auth/confirm-identifier-change", {
    method: "POST",
    body: JSON.stringify({ token }),
  });
}

export interface Notification {
  id: string;
  type: string;
  title: string;
  body: string;
  priority: "low" | "medium" | "high" | "critical";
  entityType: string | null;
  entityId: string | null;
  readAt: string | null;
  createdAt: string;
}

export function listUnreadNotifications() {
  return request<Notification[]>("/api/v1/notifications?unread=true");
}

export function listNotifications() {
  return request<Notification[]>("/api/v1/notifications");
}

export function markNotificationRead(id: string, read = true) {
  return request<Notification>(`/api/v1/notifications/${id}`, { method: "PATCH", body: JSON.stringify({ read }) });
}

export function markAllNotificationsRead() {
  return request<{ ok: true; updated: number }>("/api/v1/notifications/read-all", { method: "POST" });
}

export function logout() {
  return request<{ ok: true }>("/api/v1/auth/logout", { method: "POST" });
}

// --- Lot 1 : secrétariat éditorial, comité de lecture, décision éditoriale ---

export interface Genre {
  id: string;
  code: string;
  label: string;
}

export interface UserSummary {
  id: string;
  username: string;
  email: string;
}

export interface Manuscript {
  id: string;
  manuscriptNumber: string;
  title: string;
  subtitle: string | null;
  language: string;
  origin: "soumission" | "commande";
  priorityScore: string;
  priorityOverride: string | null;
  receivedAt: string;
  publicationDate: string | null;
  isBackCatalogue: boolean;
  economicModel?: "compte_editeur" | "compte_auteur" | "compte_demi" | "autre" | null;
  status: { code: string; label: string; stepOrder: number };
  genre: Genre | null;
  collection: { id: string; label: string } | null;
  fundingMode?: "publisher" | "author";
  quoteDecision?: "pending" | "requested" | "deferred" | "skipped";
  quoteDecisionNote?: string | null;
  // Segment éditorial (base de la ventilation du CA livre). Null = non classé.
  editorialSegment?: EditorialSegment | null;
  // Responsable de l'étape courante (renseigné par la liste par étape) + « ce
  // dossier m'est-il confié ? » — sert au rangement (mes dossiers / confiés à
  // un collègue) et au verrou « consultation ».
  currentAssignee?: { id: string; username: string } | null;
  assignedToMe?: boolean;
  // Date d'entrée dans l'étape courante (pour ranger les écrans par étape puis
  // par ancienneté). Repli serveur sur la date de réception si le pas est absent.
  stageEnteredAt?: string;
}

export type EditorialSegment = "scolaire" | "general";
// Classe un ouvrage dans un segment éditorial (scolaire & parascolaire, ou
// général & littérature) — renseigné par l'éditorial.
export function setManuscriptSegment(id: string, segment: EditorialSegment) {
  return request<Manuscript>(`/api/v1/manuscripts/${id}`, { method: "PATCH", body: JSON.stringify({ editorial_segment: segment }) });
}

export type FundingMode = "publisher" | "author";
export type QuoteDecision = "pending" | "requested" | "deferred" | "skipped";
export function setManuscriptFunding(id: string, input: { funding_mode?: FundingMode; decision?: QuoteDecision; note?: string }) {
  return request<{ funding_mode: FundingMode; quote_decision: QuoteDecision; quote_decision_note: string | null }>(`/api/v1/manuscripts/${id}/funding`, { method: "PATCH", body: JSON.stringify(input) });
}
export interface PendingQuoteRow {
  id: string;
  reference: string;
  title: string;
  author_name: string;
  decision: QuoteDecision;
  has_draft: boolean;
}
export function getPendingQuotes() {
  return request<PendingQuoteRow[]>("/api/v1/finance/pending-quotes");
}

export interface TimelineStep {
  status_code: string;
  label: string;
  step_order: number;
  is_conditional: boolean;
  // Étape applicable à CET ouvrage (D-064) : une étape conditionnelle non requise
  // (ex. commercialisation/vente/suivi pour un compte d'auteur) n'est pas affichée.
  applicable?: boolean;
  // Étape déclarée « Non applicable » (D-075) par un responsable (numérique, déjà paru…).
  not_applicable?: boolean;
  not_applicable_reason?: string | null;
  state?: "done" | "current" | "todo";
  department?: string | null;
  assignee?: string | null;
  started_at?: string | null;
  validated_at: string | null;
  planned_end: string | null;
  actual_end: string | null;
  late: boolean;
}

export function listGenres() {
  return request<Genre[]>("/api/v1/genres");
}

export function listUsers() {
  return request<UserSummary[]>("/api/v1/users");
}

// ── Contractualisation « chez le DG » (circuit BAT → Contractualisation → Impression)
export interface ContractualisationItem {
  manuscript_id: string;
  manuscript_number: string;
  title: string;
  delegate: { id: string; name: string } | null;
  contract:
    | {
        id: string;
        contract_number: string;
        type: string;
        status: string;
        has_signed_scan: boolean;
        royalty: unknown | null;
      }
    | null;
}
export interface ContractualisationInbox {
  items: ContractualisationItem[];
  is_direction: boolean;
  delegate_roles: string[];
}
export interface DelegateCandidate {
  id: string;
  name: string;
  roles: string[];
}
export function getContractualisationInbox() {
  return request<ContractualisationInbox>("/api/v1/contractualisation/inbox");
}
export function getContractualisationDelegateCandidates() {
  return request<{ items: DelegateCandidate[] }>("/api/v1/contractualisation/delegate-candidates");
}
export function delegateContractualisation(manuscriptId: string, assigneeId: string) {
  return request<{ delegated_to: string }>(`/api/v1/manuscripts/${manuscriptId}/contractualisation/delegate`, {
    method: "POST",
    body: JSON.stringify({ assignee_id: assigneeId }),
  });
}
export function revokeContractualisationDelegation(manuscriptId: string) {
  return request<{ delegated_to: null }>(`/api/v1/manuscripts/${manuscriptId}/contractualisation/delegate`, {
    method: "DELETE",
  });
}

export interface CatalogueFilters {
  status?: string;
  genre?: string;
  collection?: string;
  language?: string;
  back_catalogue?: "true" | "false";
  published_from?: string;
  published_to?: string;
  q?: string;
  sort?: "priority" | "received_at" | "publication_date" | "title";
  order?: "asc" | "desc";
  // Périmètre personnel : à une étape donnée, ne renvoyer que les ouvrages qui
  // me sont confiés ou pas encore assignés (exécutant qui ne voit pas les
  // dossiers d'un collègue).
  mine?: "true" | "false";
}

export function listManuscripts(filters?: CatalogueFilters) {
  const params = new URLSearchParams();
  params.set("sort", filters?.sort ?? "priority");
  for (const key of ["status", "genre", "collection", "language", "back_catalogue", "published_from", "published_to", "q", "order", "mine"] as const) {
    const value = filters?.[key];
    if (value) params.set(key, value);
  }
  return request<Manuscript[]>(`/api/v1/manuscripts?${params.toString()}`);
}

// Historique des manuscrits reçus / inscrits, groupés par jour (accordéon).
export interface ManuscriptHistoryItem {
  id: string;
  manuscript_number: string;
  title: string;
  origin: string | null;
  status_label: string;
  status_code: string;
  at: string;
}
export interface ManuscriptHistoryDay {
  date: string;
  count: number;
  items: ManuscriptHistoryItem[];
}
export function getManuscriptsHistoryByDay() {
  return request<ManuscriptHistoryDay[]>("/api/v1/manuscripts/history-by-day");
}

// --- Domaines & collections (gestion du catalogue, spéc. fonctionnelle §6) ---

export interface Collection {
  id: string;
  code: string;
  label: string;
}

export function listCollections() {
  return request<Collection[]>("/api/v1/collections");
}

export function createGenre(label: string, code?: string) {
  return request<Genre>("/api/v1/genres", { method: "POST", body: JSON.stringify({ label, ...(code ? { code } : {}) }) });
}

export function deleteGenre(id: string) {
  return request<{ ok: true }>(`/api/v1/genres/${id}`, { method: "DELETE" });
}

export function createCollection(label: string, code?: string) {
  return request<Collection>("/api/v1/collections", { method: "POST", body: JSON.stringify({ label, ...(code ? { code } : {}) }) });
}

export function deleteCollection(id: string) {
  return request<{ ok: true }>(`/api/v1/collections/${id}`, { method: "DELETE" });
}

// Auteur complet (partenaire) tel que renvoyé sur la fiche détaillée, pour
// pré-remplir l'édition de la fiche d'enregistrement.
export interface ManuscriptAuthorPartner extends AuthorIdentity {
  id: string;
  firstName: string;
  lastName: string;
  penName?: string | null;
  email?: string | null;
  phone?: string | null;
  whatsapp?: string | null;
  idType?: string | null;
  country?: string | null;
  city?: string | null;
  quartier?: string | null;
  postalBox?: string | null;
  otherContact?: string | null;
  niu?: string | null;
}
export type ManuscriptDetail = Manuscript & {
  genreId?: string | null;
  evaluationFeeChoice?: "non_defini" | "a_payer" | "sans_frais";
  authorResponseDelayDays?: number | null;
  registrationLocked?: boolean;
  sealed?: boolean;
  sealedAt?: string | null;
  // Le profil AFFECTÉ (correcteur, maquettiste) peut clôturer lui-même l'étape
  // courante sans le droit large de validation.
  canSelfClose?: boolean;
  // « Ce dossier est-il confié à un collègue ? » — verrou consultation, et
  // droit de « prendre le dossier » (responsable, motif + traçabilité).
  canTakeOver?: boolean;
  // Cycle de correction éditoriale ouvert (badge « EN COURS » + blocage 2e cycle).
  correctionOpen?: boolean;
  // Cycle de correction ACTIF (référence COR-AAAA-NNN + n° Correction #N).
  correctionCycle?: { id: string; reference: string; cycleNumber: number; status: "en_cours" | "terminee" } | null;
  // Étapes franchies (pour l'accès « étapes parcourues / en cours seulement »).
  steps?: { status: { code: string; stepOrder: number } }[];
  workContributors: { role?: string; partner: ManuscriptAuthorPartner }[];
  owner: UserSummary;
};
export function getManuscript(id: string) {
  return request<ManuscriptDetail>(`/api/v1/manuscripts/${id}`);
}
// « Prendre le dossier » confié à un collègue : motif obligatoire, tracé au
// journal, collègue notifié. Réservé aux responsables (production/direction).
export function takeOverStep(id: string, motif: string) {
  return request<{ ok: true }>(`/api/v1/manuscripts/${id}/step/take-over`, { method: "POST", body: JSON.stringify({ motif }) });
}

// Scellé d'archivage définitif : verrouille le dossier en lecture seule.
export function sealManuscript(id: string) {
  return request<{ id: string; sealed: boolean }>(`/api/v1/manuscripts/${id}/seal`, { method: "POST" });
}
export function unsealManuscript(id: string, reason: string) {
  return request<{ id: string; sealed: boolean }>(`/api/v1/manuscripts/${id}/unseal`, { method: "POST", body: JSON.stringify({ reason }) });
}

// Correction de la fiche d'enregistrement (ouvrage + auteur + frais/délai) tant
// que le contrat n'est pas signé. Motif obligatoire ; tout est tracé au journal.
export interface EditRegistrationInput {
  modification_reason: string;
  title?: string;
  subtitle?: string;
  language?: string;
  genre_id?: string;
  owner_id?: string;
  evaluation_fee_choice?: "non_defini" | "a_payer" | "sans_frais";
  author_response_delay_days?: number | null;
  author?: NewAuthorInput;
}
export function updateManuscriptRegistration(id: string, input: EditRegistrationInput) {
  return request<Manuscript>(`/api/v1/manuscripts/${id}/registration`, { method: "PATCH", body: JSON.stringify(input) });
}

export function getManuscriptTimeline(id: string) {
  return request<TimelineStep[]>(`/api/v1/manuscripts/${id}/timeline`);
}

// « Vie du livre » (D-074) : tableau de bord d'exploitation par titre.
export interface BookLife {
  title: string;
  reference: string;
  authors: string[];
  economic_model: string | null;
  publication_date: string | null;
  isbn13: string | null;
  price: { amount: number; currency: string } | null;
  fabrication: { print_runs: number; receptions: number; received: number; conform: number; defective: number; handed_to_author: number };
  reprints: { number: number; label: string; po_number: string; quantity: number; date: string; printer: string | null; status: string }[];
  stock: { vendable: number; declasse: number; total: number };
  sales: { pos_quantity: number; pos_revenue: number; delivered_quantity: number; returns_quantity: number };
  author_copies: number;
  royalties: { has_contract: boolean; earned: number; paid: number; balance_due: number; statements: number };
  events: { date: string; type: string; label: string; detail?: string }[];
}
export function getBookLife(id: string) {
  return request<BookLife>(`/api/v1/manuscripts/${id}/book-life`);
}

// Déclarer (ou rétablir) une étape À VENIR comme « non applicable » (D-075).
export function setStepNotApplicable(manuscriptId: string, code: string, notApplicable: boolean, reason?: string) {
  return request<{ ok: true; status_code: string; not_applicable: boolean }>(
    `/api/v1/manuscripts/${manuscriptId}/steps/${code}/not-applicable`,
    { method: "POST", body: JSON.stringify({ not_applicable: notApplicable, reason }) },
  );
}

// Identité de l'auteur saisie à l'enregistrement du manuscrit (facultative,
// hors nom/prénom) : reprise en tête du contrat d'édition.
export interface NewAuthorInput {
  first_name: string;
  last_name: string;
  pen_name?: string;
  email?: string;
  phone?: string;
  whatsapp?: string;
  address?: string;
  birth_date?: string;
  birth_place?: string;
  nationality?: string;
  profession?: string;
  id_type?: string;
  id_number?: string;
  id_issued_date?: string;
  id_issued_place?: string;
  country?: string;
  city?: string;
  quartier?: string;
  postal_box?: string;
  other_contact?: string;
  niu?: string;
}

export function createManuscript(input: {
  title: string;
  genre_id: string;
  language: string;
  owner_id: string;
  evaluation_fee_choice?: "non_defini" | "a_payer" | "sans_frais";
  author_response_delay_days?: number;
  cover_integrator_id?: string | null;
  author: NewAuthorInput;
}) {
  return request<Manuscript>("/api/v1/manuscripts", { method: "POST", body: JSON.stringify(input) });
}

// Import d'un ouvrage déjà paru (spéc. fonctionnelle §8) : saisie directe dans
// le catalogue avec sa date de parution historique.
export function importManuscript(input: {
  title: string;
  genre_id: string;
  language: string;
  owner_id: string;
  author: { first_name: string; last_name: string };
  publication_date: string;
}) {
  return request<Manuscript>("/api/v1/manuscripts/import", { method: "POST", body: JSON.stringify(input) });
}

// Import EN MASSE d'ouvrages déjà parus (fonds) pour alimenter le catalogue.
export interface BulkImportRow {
  title: string;
  author: string;
  genre: string;
  collection?: string;
  publication_date: string;
  summary?: string;
  isbn?: string;
  age_range?: string;
}
export interface BulkImportResult {
  created: number;
  skipped: number;
  errors: number;
  results: { row: number; title: string; status: "created" | "skipped" | "error"; message?: string; id?: string }[];
}
export function bulkImportManuscripts(rows: BulkImportRow[]) {
  return request<BulkImportResult>("/api/v1/manuscripts/import/bulk", { method: "POST", body: JSON.stringify({ rows }) });
}

// Renseigner / corriger la date de parution d'un ouvrage (antidatage tracé, §8).
export function setPublicationDate(manuscriptId: string, publicationDate: string, note?: string) {
  return request<Manuscript>(`/api/v1/manuscripts/${manuscriptId}/publication-date`, {
    method: "POST",
    body: JSON.stringify({ publication_date: publicationDate, ...(note ? { note } : {}) }),
  });
}

export function validateStep(
  manuscriptId: string,
  step: string,
  options?: {
    observations?: string;
    outcome?: "conforme" | "incomplet";
    requires_rewrite?: boolean;
    assignee_id?: string;
    // Infographe en charge de la production, désigné à l'envoi en évaluation
    // (obligatoire au passage vers le Comité de lecture).
    infographe_id?: string | null;
    // Étapes « à option » (Expertise, Réécriture, Projet) : décision de l'opérateur.
    step_decision?: "realise" | "passe";
    skip_reason?: string;
    realization?: Record<string, string | number>;
  },
) {
  return request<{ advanced: boolean; status: string | null; realization_mode?: string | null; pending_counter_validation?: boolean; message?: string }>(`/api/v1/manuscripts/${manuscriptId}/steps/${step}/validate`, {
    method: "POST",
    body: JSON.stringify(options ?? {}),
  });
}

// Étape « à option » (Expertise, Réécriture, Projet) : méta pour piloter le
// panneau « Réaliser / Passer » et les éléments à renseigner quand on réalise.
export interface OptionalStepField {
  key: string;
  label: string;
  type: "text" | "textarea" | "number" | "select";
  required: boolean;
  options?: { value: string; label: string }[];
}
export type OptionalStepMeta =
  | { step_code: string; is_optional: false }
  | {
      step_code: string;
      is_optional: true;
      mode: "facultative" | "obligatoire";
      label: string;
      fields: OptionalStepField[];
      decided_mode: "realise" | "passe" | null;
      skip_reason: string | null;
      data: Record<string, unknown> | null;
    };
export function getOptionalStep(manuscriptId: string, code: string) {
  return request<OptionalStepMeta>(`/api/v1/manuscripts/${manuscriptId}/optional-step/${code}`);
}

// État de la DOUBLE validation du BAT Final : 1re signature (pré-validation) posée
// ou non, par qui, et ce que l'utilisateur courant peut faire.
export interface BatValidationState {
  at_bat: boolean;
  step_code?: string | null;
  pre_validated: boolean;
  pre_validated_at: string | null;
  pre_validator: { id: string; username: string } | null;
  can_pre_validate: boolean;
  // La Direction générale valide en UNE seule signature (pas de contre-validation).
  single_signature?: boolean;
  can_counter_validate: boolean;
  is_pre_validator: boolean;
  // État du bon à tirer (print-ready) — présent uniquement à l'étape BAT Final.
  bat_ready?: boolean;
  bat_has_interior?: boolean;
  bat_has_cover?: boolean;
  bat_checklist_total?: number;
  bat_checklist_blocking_remaining?: number;
  bat_signed?: boolean;
  // Convergence amont : éléments requis AVANT d'ouvrir le bon à tirer.
  bat_convergence_missing?: string[];
  bat_can_open?: boolean;
  bat_open?: boolean;
}
export function getBatValidationState(manuscriptId: string) {
  return request<BatValidationState>(`/api/v1/manuscripts/${manuscriptId}/bat-validation-state`);
}

// Refus motivé de la contre-validation du BAT Final par la Direction générale
// (D-140) : retire la 1re signature, annule le bon à tirer signé, prévient
// l'infographe avec le motif. L'ouvrage reste à l'étape BAT Final.
export function refuseBatCounterValidation(manuscriptId: string, reason: string) {
  return request<{ refused: boolean; bat_cancelled: boolean; message: string }>(
    `/api/v1/manuscripts/${manuscriptId}/bat-counter-validation/refuse`,
    { method: "POST", body: JSON.stringify({ reason }) },
  );
}

// Paramètre : mode (facultative / obligatoire) des étapes « à option ».
export interface WorkflowStepModesConfig {
  modes: Record<"EXPERTISE" | "REECRITURE" | "PLANIFICATION", "facultative" | "obligatoire">;
  steps: { code: string; label: string }[];
}
export function getWorkflowStepModes() {
  return request<WorkflowStepModesConfig>("/api/v1/workflow-step-modes");
}
export function updateWorkflowStepModes(modes: WorkflowStepModesConfig["modes"]) {
  return request<WorkflowStepModesConfig>("/api/v1/workflow-step-modes", { method: "PUT", body: JSON.stringify({ modes }) });
}

// Candidats à l'affectation nominative de l'étape suivante (maquettiste,
// infographe, correcteur…). Liste vide quand l'affectation ne s'applique pas.
export interface NextAssignee {
  id: string;
  username: string;
  role: string | null;
  // Tous les rôles actifs de la personne (ex. « Directeur général · Responsable
  // juridique ») et « c'est moi » (affiché « Moi-même ») — D-140.
  roles?: string[];
  is_me?: boolean;
}
export function getNextAssignees(manuscriptId: string) {
  return request<{ next_step: { code: string; label: string } | null; assignees: NextAssignee[] }>(
    `/api/v1/manuscripts/${manuscriptId}/next-assignees`,
  );
}

// Clôture de la correction (écran « Mes corrections ») : étape suivante,
// maquettistes destinataires, et état des fichiers exigés (texte VCF + couverture
// finale). Accessible au correcteur (droit « tasks »).
export interface CorrectionCloseInfo {
  at_correction: boolean;
  next_step: { code: string; label: string } | null;
  maquettistes: NextAssignee[];
  text_missing: string[];
  cover_missing: boolean;
  ready: boolean;
}
export function getCorrectionCloseInfo(manuscriptId: string) {
  return request<CorrectionCloseInfo>(`/api/v1/manuscripts/${manuscriptId}/correction/close-info`);
}

// Responsable + candidats de l'ÉTAPE COURANTE : pour choisir/changer la personne
// affectée à l'étape en cours (ex. le correcteur pendant la Correction éditoriale).
export interface CurrentStepAssignees {
  step: { code: string; label: string } | null;
  has_department: boolean;
  current_assignee: { id: string; username: string } | null;
  assignees: NextAssignee[];
}
export function getCurrentStepAssignees(manuscriptId: string) {
  return request<CurrentStepAssignees>(`/api/v1/manuscripts/${manuscriptId}/current-step-assignees`);
}
export function assignCurrentStep(manuscriptId: string, assigneeId: string) {
  return request<{ ok: true }>(`/api/v1/manuscripts/${manuscriptId}/current-step/assignee`, { method: "PATCH", body: JSON.stringify({ assignee_id: assigneeId }) });
}

// « Mes dossiers à traiter » : les manuscrits dont l'étape courante m'est
// personnellement confiée (équivalent de « Mes lectures » pour toute la chaîne).
export interface MyDossier {
  manuscript_id: string;
  manuscript_number: string;
  title: string;
  step_code: string;
  step_label: string;
  since: string;
}
export function getMyDossiers() {
  return request<MyDossier[]>("/api/v1/my-dossiers");
}

// « Mes travaux de production » : travaux de prod confiés à l'utilisateur,
// classés par état (en_cours / a_traiter / en_attente / termine), avec la tâche
// active et une progression sur le segment de production.
export type ProductionBucket = "en_cours" | "a_traiter" | "en_attente" | "termine";
export interface MyProductionWork {
  kind: "step" | "integration";
  manuscript_id: string;
  manuscript_number: string;
  title: string;
  step_code: string;
  step_label: string;
  bucket: ProductionBucket;
  started: boolean;
  blocked_reason: string | null;
  detail: string | null;
  // Chaîne complète verrouillée par rôle (D-100) : `locked` = l'utilisateur ne peut
  // que consulter cette étape ; `open_target` = où mène « Ouvrir » (fiche manuscrit,
  // intégration, « Contrats & droits d'auteur », ou tableau Stock & magasin).
  locked?: boolean;
  open_target?: "manuscript" | "integration" | "contrats" | "stock";
  progression: { done: number; total: number };
  since: string | null;
}
export function getMyProductionWork() {
  return request<MyProductionWork[]>("/api/v1/my-production-work");
}
// Vue de SUPERVISION (DG) : la charge de production de chaque infographe /
// maquettiste, pour voir le travail réel des pôles. Même forme de lignes.
export interface ProductionWorkOverviewPerson { id: string; name: string; items: MyProductionWork[] }
export function getProductionWorkOverview() {
  return request<{ people: ProductionWorkOverviewPerson[] }>("/api/v1/production-work/overview");
}
// « Mes validations de production » (DG) : même forme de lignes, étapes de fin de
// chaîne que la Direction pilote/valide.
export function getMyProductionValidations() {
  return request<MyProductionWork[]>("/api/v1/my-production-validations");
}
// « Mon espace Stock & magasin » (D-058) : les ouvrages aux étapes gérées en
// priorité par le Responsable Stock (Impression, Réception et mise en stock,
// Commercialisation). Même forme de lignes que « Mes travaux de production ».
export function getMyStockWork() {
  return request<MyProductionWork[]>("/api/v1/my-stock-work");
}

// Retour à l'étape précédente (correction d'une validation faite par erreur).
export function revertManuscriptStep(manuscriptId: string, reason?: string) {
  return request<{ reverted: boolean; status: string | null; statusLabel: string }>(
    `/api/v1/manuscripts/${manuscriptId}/steps/revert`,
    { method: "POST", body: JSON.stringify(reason ? { reason } : {}) },
  );
}

// Suppression logique d'un manuscrit (réservée au niveau administration).
export function deleteManuscript(manuscriptId: string) {
  return request<{ deleted: boolean }>(`/api/v1/manuscripts/${manuscriptId}/delete`, { method: "POST" });
}

// Nettoyage : fiches catalogue incomplètes (à compléter) et essais à épurer.
export interface CatalogueIncompleteRow {
  id: string;
  manuscript_number: string;
  title: string;
  missing: string[];
}
export function getCatalogueIncomplete() {
  return request<CatalogueIncompleteRow[]>("/api/v1/manuscripts/catalogue-incomplete");
}
export interface PurgeCandidateRow {
  id: string;
  manuscript_number: string;
  title: string;
  stage: string | null;
  step_order: number | null;
  safe: boolean;
  blockers: string[];
}
export function getPurgeCandidates() {
  return request<PurgeCandidateRow[]>("/api/v1/manuscripts/purge-candidates");
}
export function purgeManuscripts(ids: string[]) {
  return request<{ archived_count: number; archived: string[]; skipped: { id: string; reason: string }[] }>("/api/v1/manuscripts/purge", { method: "POST", body: JSON.stringify({ ids }) });
}

// Doublons potentiels : fiches partageant un même titre normalisé.
export interface DuplicateManuscriptRow {
  id: string;
  manuscript_number: string;
  title: string;
  stage: string | null;
  author: string | null;
  created_at: string;
  safe: boolean;
  blockers: string[];
}
export interface DuplicateGroup {
  title: string;
  count: number;
  manuscripts: DuplicateManuscriptRow[];
}
export function getDuplicateManuscripts() {
  return request<DuplicateGroup[]>("/api/v1/manuscripts/duplicates");
}

// Fusion de deux fiches : `keeperId` = fiche principale (conservée), `loserId` =
// fiche secondaire (réunie dans la principale, alias). Renvoie les compteurs de
// déplacement et les conflits conservés sur la secondaire.
export interface MergeFichesResult {
  merged: boolean;
  merge_id: string;
  counts: Record<string, number>;
  conflicts: { model: string; reason: string }[];
}
export function mergeManuscriptFiches(keeperId: string, loserId: string) {
  return request<MergeFichesResult>(`/api/v1/manuscripts/${keeperId}/merge`, { method: "POST", body: JSON.stringify({ loser_id: loserId }) });
}
export function undoManuscriptMerge(mergeId: string) {
  return request<{ undone: boolean; loserId: string; keeperId: string }>(`/api/v1/manuscripts/merges/${mergeId}/undo`, { method: "POST" });
}

// ── Veille des abonnements & paiements numériques (administration) ──
export interface DigitalService {
  id: string; key: string; name: string; description: string | null;
  kind: "subscription_monthly" | "usage_based";
  billing_url: string | null; billing_label: string | null; currency: string;
  next_due_date: string | null; monthly_budget: number | null; current_usage: number | null; usage_period: string | null;
  active: boolean; sort_order: number;
  status: "a_jour" | "a_surveiller" | "en_retard"; days_to_due: number | null; usage_pct: number | null;
  // Lecture automatique de la consommation (ex. "anthropic_cost") : source,
  // dernière synchro, dernière erreur, et si la clé est configurée côté hébergeur.
  usage_auto_source: string | null; usage_synced_at: string | null; usage_sync_error: string | null; auto_usage_configured: boolean | null;
}
export interface DigitalServicesResponse { services: DigitalService[]; summary: { total: number; to_watch: number; late: number } }
export interface DigitalServicePayment {
  id: string; amount: number; currency: string; paid_at: string; reference: string | null; method: string | null;
  status: "confirmed" | "pending"; new_due_date: string | null; receipt_document_id: string | null; note: string | null; created_at: string;
}
export function getDigitalServices() { return request<DigitalServicesResponse>("/api/v1/digital-services"); }
export function createDigitalService(body: Record<string, unknown>) { return request<DigitalService>("/api/v1/digital-services", { method: "POST", body: JSON.stringify(body) }); }
export function updateDigitalService(id: string, body: Record<string, unknown>) { return request<DigitalService>(`/api/v1/digital-services/${id}`, { method: "PATCH", body: JSON.stringify(body) }); }
export function deleteDigitalService(id: string) { return request<{ removed: boolean }>(`/api/v1/digital-services/${id}`, { method: "DELETE" }); }
export function getDigitalServicePayments(id: string) { return request<DigitalServicePayment[]>(`/api/v1/digital-services/${id}/payments`); }
export function addDigitalServicePayment(id: string, body: Record<string, unknown>) { return request<{ id: string; status: string }>(`/api/v1/digital-services/${id}/payments`, { method: "POST", body: JSON.stringify(body) }); }
export function syncDigitalServiceUsage(id: string) { return request<DigitalService>(`/api/v1/digital-services/${id}/sync-usage`, { method: "POST" }); }

// Doublon possible sur une fiche précise : autres ouvrages au même titre.
export interface TitleTwin {
  id: string;
  manuscript_number: string;
  title: string;
  stage: string | null;
}
export function getTitleDuplicates(manuscriptId: string) {
  return request<TitleTwin[]>(`/api/v1/manuscripts/${manuscriptId}/title-duplicates`);
}

// Fichier source du manuscrit (dépôt à la réception → entrée du circuit).
export function getManuscriptSourceFileMeta(manuscriptId: string) {
  return request<{ has_file: boolean; mime_type: string | null }>(`/api/v1/manuscripts/${manuscriptId}/source-file/meta`);
}
export function manuscriptSourceFileUrl(manuscriptId: string): string {
  return `${API_BASE}/api/v1/manuscripts/${manuscriptId}/source-file`;
}
export async function uploadManuscriptSourceFile(manuscriptId: string, file: File) {
  const form = new FormData();
  form.append("file", file);
  const response = await fetch(`${API_BASE}/api/v1/manuscripts/${manuscriptId}/source-file`, { method: "POST", credentials: "include", body: form });
  if (!response.ok) throw new Error((await response.json().catch(() => ({}))).message ?? "Dépôt impossible.");
  return response.json() as Promise<{ has_file: boolean; version_number: number }>;
}

// Pièces jointes d'étape : dépôt libre de fichiers / scans par l'acteur de l'étape.
export interface StepAttachment {
  id: string;
  title: string;
  created_at: string;
  version_id: string | null;
  file_size: number | null;
  mime_type: string | null;
  can_correct?: boolean;
}

// Retrait d'un fichier d'étape déposé par erreur (livrable, pièce, maquette,
// BAT, manuscrit corrigé). Suppression logique côté serveur (auteur/direction).
export function deleteStepDocument(manuscriptId: string, docId: string) {
  return request<{ removed: boolean }>(`/api/v1/manuscripts/${manuscriptId}/step-documents/${docId}`, { method: "DELETE" });
}
export function listStepAttachments(manuscriptId: string) {
  return request<StepAttachment[]>(`/api/v1/manuscripts/${manuscriptId}/step-attachments`);
}

// Corbeille du dossier : pièces de travail (rapports IA, versions réécrites,
// livrables) retirées du dossier actif (suppression logique) + restauration.
export interface TrashItem {
  id: string;
  title: string;
  category: string;
  created_at: string;
  deleted_at: string;
  can_restore: boolean;
}
export function listManuscriptTrash(manuscriptId: string) {
  return request<TrashItem[]>(`/api/v1/manuscripts/${manuscriptId}/trash`);
}
export function restoreStepDocument(manuscriptId: string, docId: string) {
  return request<{ restored: boolean }>(`/api/v1/manuscripts/${manuscriptId}/step-documents/${docId}/restore`, { method: "POST" });
}
export async function uploadStepAttachment(manuscriptId: string, file: File, stepLabel: string) {
  const form = new FormData();
  form.append("file", file);
  const url = `${API_BASE}/api/v1/manuscripts/${manuscriptId}/step-attachments?step_label=${encodeURIComponent(stepLabel)}`;
  const response = await fetch(url, { method: "POST", credentials: "include", body: form });
  if (!response.ok) throw new Error((await response.json().catch(() => ({}))).message ?? "Dépôt impossible.");
  return response.json() as Promise<{ id: string; version_id: string; title: string }>;
}
export function stepAttachmentDownloadUrl(manuscriptId: string, versionId: string): string {
  return `${API_BASE}/api/v1/manuscripts/${manuscriptId}/step-attachments/${versionId}/download`;
}

// Correction éditoriale en deux temps (rapport → intégration → 2e relecture →
// intégration finale). Chaque phase = un dépôt de fichier ; les livrables se
// téléchargent via la route step-attachments.
export interface CorrectionPhaseState {
  key: string;
  label: string;
  required: boolean;
  has_file: boolean;
  doc_id?: string | null;
  can_correct?: boolean;
  version_id: string | null;
  version_number?: number | null;
  filename: string | null;
  created_at: string | null;
  uploaded_by_name?: string | null;
}
export function getCorrectionCycle(manuscriptId: string) {
  return request<CorrectionPhaseState[]>(`/api/v1/manuscripts/${manuscriptId}/correction-cycle`);
}
// Rapports de correction de la couverture (branche infographe).
export function getCoverCorrectionCycle(manuscriptId: string) {
  return request<CorrectionPhaseState[]>(`/api/v1/manuscripts/${manuscriptId}/cover-correction-cycle`);
}
export async function uploadCorrectionPhase(manuscriptId: string, phase: string, file: File, extra?: { motive?: string; observations?: string }) {
  const form = new FormData();
  form.append("file", file);
  if (extra?.motive) form.append("motive", extra.motive);
  if (extra?.observations) form.append("observations", extra.observations);
  const response = await fetch(`${API_BASE}/api/v1/manuscripts/${manuscriptId}/correction-cycle/${phase}`, { method: "POST", credentials: "include", body: form });
  if (!response.ok) throw new Error((await response.json().catch(() => ({}))).message ?? "Dépôt impossible.");
  return response.json() as Promise<{ version_id: string; phase: string; label: string }>;
}

// Historique des cycles de correction éditoriale (Phase 2) : référence, statut,
// frise des mouvements et fiche de clôture.
export interface CorrectionCycleMovement {
  id: string;
  at: string;
  kind: "opened" | "deposit" | "replacement" | "reassign" | "closed" | "note";
  userId: string | null;
  userName: string | null;
  userRole: string | null;
  recipientId: string | null;
  recipientName: string | null;
  motive: string | null;
  observations: string | null;
  documentVersionId: string | null;
  stepStatus: string | null;
}
export interface CorrectionCycleHistory {
  id: string;
  cycleNumber: number;
  reference: string;
  status: "en_cours" | "terminee";
  openedAt: string;
  openedByName: string | null;
  closedAt: string | null;
  closedByName: string | null;
  closureNote: string | null;
  finalVersionId: string | null;
  movements: CorrectionCycleMovement[];
}
export function getCorrectionCycles(manuscriptId: string) {
  return request<CorrectionCycleHistory[]>(`/api/v1/manuscripts/${manuscriptId}/correction-cycles`);
}

// « Version à corriger » (VC1) — dossier de départ déposé à la Décision
// éditoriale (manuscrit + couverture 1ère/dos/4ème).
export interface Vc1SlotState {
  key: string;
  label: string;
  has_file: boolean;
  from_dossier?: boolean; // true = repli sur la matière déjà au dossier (lecture seule)
  doc_id?: string | null;
  can_correct?: boolean;
  version_id: string | null;
  filename: string | null;
}
export function getVc1(manuscriptId: string) {
  return request<Vc1SlotState[]>(`/api/v1/manuscripts/${manuscriptId}/vc1`);
}
export async function uploadVc1(manuscriptId: string, slot: string, file: File) {
  const form = new FormData();
  form.append("file", file);
  const response = await fetch(`${API_BASE}/api/v1/manuscripts/${manuscriptId}/vc1/${slot}`, { method: "POST", credentials: "include", body: form });
  if (!response.ok) throw new Error((await response.json().catch(() => ({}))).message ?? "Dépôt impossible.");
  return response.json() as Promise<{ version_id: string; slot: string; label: string }>;
}

// Intégrateur des corrections (relais du cycle) : liste des désignables, état
// courant (intégrateur + « à qui la main »), et désignation.
export interface CorrectionIntegratorState {
  integrator: { id: string; name: string } | null;
  current_actor: "correcteur" | "integrateur" | "termine";
}
export function getCorrectionIntegrators() {
  return request<{ id: string; name: string }[]>(`/api/v1/correction-integrators`);
}
export function getCorrectionIntegrator(manuscriptId: string) {
  return request<CorrectionIntegratorState>(`/api/v1/manuscripts/${manuscriptId}/correction-integrator`);
}
export function setCorrectionIntegrator(manuscriptId: string, userId: string | null) {
  return request<{ ok: boolean }>(`/api/v1/manuscripts/${manuscriptId}/correction-integrator`, { method: "PUT", body: JSON.stringify({ user_id: userId }) });
}
// Infographe désigné pour l'intégration de la correction de COUVERTURE.
export function getCoverIntegrators() {
  return request<{ id: string; name: string }[]>(`/api/v1/cover-integrators`);
}
export function getCoverIntegrator(manuscriptId: string) {
  return request<{ integrator: { id: string; name: string } | null }>(`/api/v1/manuscripts/${manuscriptId}/cover-integrator`);
}
export function setCoverIntegrator(manuscriptId: string, userId: string | null) {
  return request<{ ok: boolean }>(`/api/v1/manuscripts/${manuscriptId}/cover-integrator`, { method: "PUT", body: JSON.stringify({ user_id: userId }) });
}
// Relancer le parcours COMPLET d'un ouvrage du fonds (archivage) : repart à la
// Réception et traverse toutes les étapes marquées (D-105).
export function relaunchManuscriptCircuit(
  manuscriptId: string,
  payload: { reason: string; cover_integrator_id?: string; owner_id?: string; clear_publication_date?: boolean; publication_date?: string },
) {
  return request<{ ok: boolean }>(`/api/v1/manuscripts/${manuscriptId}/relaunch-circuit`, { method: "POST", body: JSON.stringify(payload) });
}

// Guide éditorial d'amélioration (SAGE) + ses observations suivables (Phase 2).
export interface GuideObservation {
  id: string; code: string; number: number; title: string | null; priority: string;
  location: string | null; recommendation: string | null; status: string; note: string | null;
  // Mode « assistance à la réécriture » (Phase 2b).
  rewrite_status: string; rewrite_original: string | null; rewrite_problem: string | null;
  rewrite_proposal: string | null; rewrite_justification: string | null;
}
export interface ImprovementGuideState {
  guide: { document_id: string; title: string; created_at: string; validated: boolean; version_id: string | null } | null;
  observations: GuideObservation[];
}
export function getImprovementGuide(manuscriptId: string) {
  return request<ImprovementGuideState>(`/api/v1/manuscripts/${manuscriptId}/improvement-guide`);
}
export function updateGuideObservation(manuscriptId: string, obsId: string, input: { status?: string; note?: string | null }) {
  return request<{ ok: true; status: string }>(`/api/v1/manuscripts/${manuscriptId}/improvement-guide/observations/${obsId}`, { method: "PATCH", body: JSON.stringify(input) });
}
export function validateImprovementGuide(manuscriptId: string) {
  return request<{ ok: true }>(`/api/v1/manuscripts/${manuscriptId}/improvement-guide/validate`, { method: "POST" });
}
export function requestGuideRewrite(manuscriptId: string, obsId: string) {
  return request<{ ok: true; status: string }>(`/api/v1/manuscripts/${manuscriptId}/improvement-guide/observations/${obsId}/rewrite`, { method: "POST" });
}
export function decideGuideRewrite(manuscriptId: string, obsId: string, input: { decision: "acceptee" | "modifiee" | "refusee"; proposal?: string }) {
  return request<{ ok: true; status: string }>(`/api/v1/manuscripts/${manuscriptId}/improvement-guide/observations/${obsId}/rewrite`, { method: "PATCH", body: JSON.stringify(input) });
}

// Livrable de sortie d'une étape (verrou « pas d'avancement sans le fichier »).
export interface StepDeliverableMeta {
  step_code: string;
  required: boolean;
  label: string;
  has_file: boolean;
  doc_id?: string | null;
  can_correct?: boolean;
  version_id: string | null;
  filename: string | null;
  created_at: string | null;
}
export function getStepDeliverable(manuscriptId: string, code: string) {
  return request<StepDeliverableMeta>(`/api/v1/manuscripts/${manuscriptId}/step-deliverable/${code}`);
}
export async function uploadStepDeliverable(manuscriptId: string, code: string, file: File) {
  const form = new FormData();
  form.append("file", file);
  const response = await fetch(`${API_BASE}/api/v1/manuscripts/${manuscriptId}/step-deliverable/${code}`, { method: "POST", credentials: "include", body: form });
  if (!response.ok) throw new Error((await response.json().catch(() => ({}))).message ?? "Dépôt impossible.");
  return response.json() as Promise<{ version_id: string; step_code: string }>;
}

// Paramètre : étapes soumises au verrou « livrable de sortie ».
export interface WorkflowDeliverableConfig {
  steps: string[];
  candidates: { code: string; label: string }[];
}
export function getWorkflowDeliverableSteps() {
  return request<WorkflowDeliverableConfig>("/api/v1/workflow-deliverable-steps");
}
export function updateWorkflowDeliverableSteps(steps: string[]) {
  return request<WorkflowDeliverableConfig>("/api/v1/workflow-deliverable-steps", { method: "PUT", body: JSON.stringify({ steps }) });
}

// Étape Maquette : entrée = manuscrit corrigé, sortie = maquette mise en page.
export function getManuscriptLayoutMeta(manuscriptId: string) {
  return request<{ corrected_has_file: boolean; layout_has_file: boolean; corrected_doc_id: string | null; corrected_can_correct: boolean; layout_doc_id: string | null; layout_can_correct: boolean }>(`/api/v1/manuscripts/${manuscriptId}/layout-file/meta`);
}
export function manuscriptCorrectedFileUrl(manuscriptId: string): string {
  return `${API_BASE}/api/v1/manuscripts/${manuscriptId}/corrected-file`;
}
export function manuscriptLayoutFileUrl(manuscriptId: string): string {
  return `${API_BASE}/api/v1/manuscripts/${manuscriptId}/layout-file`;
}
export async function uploadManuscriptLayoutFile(manuscriptId: string, file: File) {
  const form = new FormData();
  form.append("file", file);
  const response = await fetch(`${API_BASE}/api/v1/manuscripts/${manuscriptId}/layout-file`, { method: "POST", credentials: "include", body: form });
  if (!response.ok) throw new Error((await response.json().catch(() => ({}))).message ?? "Dépôt impossible.");
  return response.json() as Promise<{ has_file: boolean; version_number: number }>;
}

// Étape BAT : entrée = maquette, sortie = BAT signé (reçu par l'impression).
export function getManuscriptBatMeta(manuscriptId: string) {
  return request<{ layout_has_file: boolean; bat_has_file: boolean; bat_doc_id: string | null; bat_can_correct: boolean }>(`/api/v1/manuscripts/${manuscriptId}/bat-file/meta`);
}
export function manuscriptBatFileUrl(manuscriptId: string): string {
  return `${API_BASE}/api/v1/manuscripts/${manuscriptId}/bat-file`;
}
export async function uploadManuscriptBatFile(manuscriptId: string, file: File) {
  const form = new FormData();
  form.append("file", file);
  const response = await fetch(`${API_BASE}/api/v1/manuscripts/${manuscriptId}/bat-file`, { method: "POST", credentials: "include", body: form });
  if (!response.ok) throw new Error((await response.json().catch(() => ({}))).message ?? "Dépôt impossible.");
  return response.json() as Promise<{ has_file: boolean; version_number: number }>;
}

export interface ReadingEvaluationScore {
  score: string | number;
  comment: string | null;
  criterion: { id: string; label: string; coefficient: string | number };
}
export interface ReadingEvaluation {
  recommendation: string;
  recommendationNote?: string | null;
  reviewerName?: string | null;
  globalScore: string | number;
  rating: string;
  overallComment: string | null;
  submittedAt: string;
  scores: ReadingEvaluationScore[];
}
export interface ReadingAssignment {
  id: string;
  manuscriptId: string;
  readerId: string;
  dueAt: string;
  submittedAt: string | null;
  status: "pending" | "submitted" | "late" | "cancelled";
  manuscript?: { id: string; manuscriptNumber: string; title: string };
  // Infographe de production désigné (coverIntegrator), fixé dès l'envoi en évaluation.
  infographe?: { id: string; name: string } | null;
  reader?: { username: string };
  evaluation?: ReadingEvaluation | null;
  hasReportFile?: boolean;
  reportFileName?: string | null;
  // Entrée de la mission : le fichier manuscrit confié au relecteur, s'il est
  // déposé sur l'ouvrage (téléchargeable via readingManuscriptFileUrl).
  manuscriptHasFile?: boolean;
  manuscriptFileTitle?: string | null;
  // Déclaration de conflit d'intérêt (point n°3), si renseignée à la remise.
  conflictDeclaredAt?: string | null;
  conflictHasConflict?: boolean | null;
  conflictDetails?: string | null;
}

// Candidats à l'affectation d'une lecture/correction : comptes internes
// habilités (correcteur, comité, assistant/directeur éditorial, DG) et
// relecteurs externes (comptes externes dédiés), marqués `external`.
export interface ReadingCandidate {
  id: string;
  username: string;
  external: boolean;
}
export function listReadingCandidates() {
  return request<ReadingCandidate[]>("/api/v1/reading-candidates");
}

// Crée un relecteur externe (compte externe dédié + rôle comité de lecture).
export function createExternalReviewer(input: { username: string; email: string; password: string }) {
  return request<ReadingCandidate>("/api/v1/reading-candidates/external", { method: "POST", body: JSON.stringify(input) });
}

export function assignReader(manuscriptId: string, readerId: string, dueAt: string) {
  return request<ReadingAssignment>(`/api/v1/manuscripts/${manuscriptId}/reading-assignments`, {
    method: "POST",
    body: JSON.stringify({ reader_id: readerId, due_at: dueAt }),
  });
}

export function listMyReadingAssignments() {
  return request<ReadingAssignment[]>("/api/v1/reading-assignments?reader=me");
}

export interface EvaluationCriterion {
  id: string;
  label: string;
  coefficient: string;
}

export function listEvaluationCriteria(opts?: { manuscriptId?: string; genreId?: string }) {
  // Grille adaptée : au type choisi par le relecteur (genreId) en priorité,
  // sinon au type de l'ouvrage (manuscriptId), sinon grille par défaut.
  const q = opts?.genreId ? `?genre=${opts.genreId}` : opts?.manuscriptId ? `?manuscript=${opts.manuscriptId}` : "";
  return request<EvaluationCriterion[]>(`/api/v1/evaluation-criteria${q}`);
}

// — Administration de la grille d'évaluation (critères + coefficients) —
export interface EvaluationCriterionAdmin {
  id: string;
  label: string;
  coefficient: string;
  isActive: boolean;
}
// scope : "default" (grille par défaut) ou l'identifiant d'un domaine.
export function listAllEvaluationCriteria(scope?: string) {
  const q = scope && scope !== "default" ? `?genre=${scope}` : "";
  return request<{ criteria: EvaluationCriterionAdmin[]; active_coefficient_sum: number; scope: string; genres_with_own_grid: string[] }>(`/api/v1/evaluation-criteria/all${q}`);
}
export function createEvaluationCriterion(input: { label: string; coefficient: number; genre_id?: string | null }) {
  return request<EvaluationCriterionAdmin>("/api/v1/evaluation-criteria", { method: "POST", body: JSON.stringify(input) });
}
export function cloneDefaultGrid(genreId: string) {
  return request<{ ok: boolean; copied: number }>("/api/v1/evaluation-criteria/clone-default", { method: "POST", body: JSON.stringify({ genre_id: genreId }) });
}
export function updateEvaluationCriterion(id: string, input: { label?: string; coefficient?: number; is_active?: boolean }) {
  return request<EvaluationCriterionAdmin>(`/api/v1/evaluation-criteria/${id}`, { method: "PATCH", body: JSON.stringify(input) });
}
export function deactivateEvaluationCriterion(id: string) {
  return request<{ ok: boolean }>(`/api/v1/evaluation-criteria/${id}`, { method: "DELETE" });
}

export interface WorkflowStatusRef {
  code: string;
  label: string;
  stepOrder: number;
  isConditional: boolean;
}
export function listWorkflowStatuses() {
  return request<WorkflowStatusRef[]>("/api/v1/workflow-statuses");
}

export interface ProductionTrackingItem {
  id: string;
  title: string;
  manuscriptNumber: string;
  author: string | null;
  statusCode: string;
  statusLabel: string;
  stepOrder: number;
}
export function listProductionTracking() {
  return request<ProductionTrackingItem[]>("/api/v1/production-tracking");
}

export function submitEvaluation(
  assignmentId: string,
  input: {
    scores: { criterion_id: string; score: number; comment?: string }[];
    overall_comment?: string;
    recommendation: "accept" | "accept_minor" | "accept_major" | "rewrite" | "new_expertise" | "reject" | "reject_encourage" | "personnalisee";
    recommendation_note?: string;
    reviewer_name?: string;
    conflict_declaration?: { has_conflict: boolean; details?: string };
    grid_genre_id?: string;
  },
) {
  return request(`/api/v1/reading-assignments/${assignmentId}/evaluation`, { method: "POST", body: JSON.stringify(input) });
}

// Notes proposées par le dernier rapport IA d'évaluation (couples libellé → note
// /10), pour pré-remplir les curseurs de la grille dans « Mes lectures ».
export function getAiEvaluationScores(assignmentId: string) {
  return request<{ available: boolean; scores: { label: string; score: number }[]; reportDate: string | null }>(
    `/api/v1/reading-assignments/${assignmentId}/ai-evaluation-scores`,
  );
}

// Règles « comité professionnel » (audit éditorial, point n°3), activables.
export interface ReadingCommitteeRules {
  quorumEnabled: boolean;
  quorum: number;
  conflictEnabled: boolean;
}
export function getReadingCommitteeRules() {
  return request<{ rules: ReadingCommitteeRules; defaults: ReadingCommitteeRules }>(`/api/v1/reading-committee-rules`);
}
export function updateReadingCommitteeRules(rules: ReadingCommitteeRules) {
  return request<{ ok: true; rules: ReadingCommitteeRules }>(`/api/v1/reading-committee-rules`, { method: "PUT", body: JSON.stringify(rules) });
}

// — IA éditoriale (Lot IA-0) : configuration + bibliothèque de prompts —
export type AiModelPreset = "leger" | "intermediaire" | "premium";
export type AiWorkType = "evaluation" | "correction_1" | "correction_2" | "couverture" | "expertise" | "reecriture";
export interface AiEditorialConfigView {
  enabled: boolean;
  accountLabel: string;
  models: Record<AiWorkType, AiModelPreset>;
  allowedConfidentiality: string[];
  apiKeyConfigured: boolean;
  apiKeyLast4: string | null;
  modelPresets: Record<AiModelPreset, { id: string; label: string }>;
}
export interface AiConfigInput {
  enabled: boolean;
  account_label: string;
  models: Record<AiWorkType, AiModelPreset>;
  allowed_confidentiality: string[];
  api_key?: string;
}
export interface AiPrompt {
  id: string;
  workType: AiWorkType;
  label: string;
  systemPrompt: string;
  userTemplate: string;
  reportTemplate: unknown;
  version: number;
  updatedAt: string;
}
export function getAiEditorialConfig() {
  return request<AiEditorialConfigView>(`/api/v1/ai-editorial/config`);
}
export function saveAiEditorialConfig(input: AiConfigInput) {
  return request<AiEditorialConfigView>(`/api/v1/ai-editorial/config`, { method: "PUT", body: JSON.stringify(input) });
}
export function testAiEditorialConnection() {
  return request<{ ok: true; model: string }>(`/api/v1/ai-editorial/test-connection`, { method: "POST", body: "{}" });
}
export function listAiPrompts() {
  return request<{ prompts: AiPrompt[]; work_types: AiWorkType[]; model_presets: Record<AiModelPreset, { id: string; label: string }> }>(`/api/v1/ai-editorial/prompts`);
}
export function saveAiPrompt(workType: AiWorkType, input: { label: string; system_prompt: string; user_template: string; report_template: unknown }) {
  return request<AiPrompt>(`/api/v1/ai-editorial/prompts/${workType}`, { method: "PUT", body: JSON.stringify(input) });
}
// — IA éditoriale (Lot IA-1) : lancement d'une relecture + journal —
export interface AiJob {
  id: string;
  workType: AiWorkType;
  status: "en_attente" | "en_cours" | "termine" | "erreur" | "annule";
  model: string;
  costEstimate: string | null;
  editorRecommendation: string | null;
  errorMessage: string | null;
  launchedAt: string;
  finishedAt: string | null;
  reportAvailable?: boolean;
  // Avancement d'un lancement long (ex. génération du manuscrit corrigé) :
  // libellé de phase + tranches faites/total, pour un affichage « 3/12 ».
  progressLabel?: string | null;
  progressDone?: number | null;
  progressTotal?: number | null;
}
// L'analyse est désormais lancée EN ARRIÈRE-PLAN : la requête répond aussitôt
// avec l'identifiant du job (statut suivi via listAiJobs). Fini les erreurs 504.
export function runAiEditorial(input: { manuscript_id: string; work_type: AiWorkType; step_code?: string; editor_recommendation?: string; cover_pass?: "BAT1" | "BAT2"; grid_genre_id?: string; book_type_code?: string | null; support?: string | null }) {
  return request<{ jobId: string; started: boolean }>(`/api/v1/ai-editorial/run`, { method: "POST", body: JSON.stringify(input) });
}
// Moteur de correction éditoriale : types d'ouvrage + supports (pour les
// sélecteurs). La grille adaptée se charge ensuite automatiquement côté serveur.
export interface BookTypeOption { code: string; label: string; }
export interface SupportOption { code: string; label: string; }
export function getCorrectionBookTypes() {
  return request<{ book_types: BookTypeOption[]; supports: SupportOption[] }>(`/api/v1/ai-editorial/book-types`);
}
// Anomalies de correction (Lot 3) : validation humaine ligne par ligne.
export interface CorrectionAnomaly {
  id: string; job_id: string; work_type: AiWorkType; cover_pass: "BAT1" | "BAT2" | null; job_launched_at: string;
  number: number; severity: string; face: string | null; location: string | null;
  element: string | null; observation: string | null; proposal: string | null; justification: string | null;
  status: string; resolution_note: string | null; decided_by_name: string | null; decided_at: string | null;
  // 2ᵉ temps — intégration (a_integrer · integree · a_revoir · non_applicable).
  integration_status: string; integration_note: string | null; integrated_by_name: string | null; integrated_at: string | null;
}
export interface AnomalySummary { total: number; a_traiter: number; acceptee: number; modifiee: number; rejetee: number; a_verifier: number; }
export interface AnomalyIntegration { a_integrer: number; integree: number; a_revoir: number; non_applicable: number; }
export function getCorrectionAnomalies(manuscriptId: string) {
  return request<{ summary: AnomalySummary; integration: AnomalyIntegration; anomalies: CorrectionAnomaly[]; repairing?: number }>(`/api/v1/manuscripts/${manuscriptId}/correction-anomalies`);
}
export function decideCorrectionAnomaly(id: string, input: { status: string; resolution_note?: string | null }) {
  return request<{ ok: boolean }>(`/api/v1/correction-anomalies/${id}`, { method: "PATCH", body: JSON.stringify(input) });
}
// 2ᵉ temps — l'intégrateur coche l'application de la correction dans le fichier.
export function integrateCorrectionAnomaly(id: string, input: { integration_status: string; note?: string | null }) {
  return request<{ ok: boolean }>(`/api/v1/correction-anomalies/${id}/integration`, { method: "PATCH", body: JSON.stringify(input) });
}
export interface MyIntegrationItem {
  id: string; manuscript_number: string; title: string; status_code: string; status_label: string;
  branch: "texte" | "couverture";
  counts: { a_integrer: number; integree: number; a_revoir: number; non_applicable: number; total: number };
  // Clôture perso de l'intégration (rangement vers l'accordéon « Historique »).
  closed_at: string | null;
  // Le fichier final de la branche est déposé → la clôture est autorisée.
  can_close: boolean;
}
export function listMyCorrectionIntegrations() {
  return request<{ manuscripts: MyIntegrationItem[] }>("/api/v1/my-correction-integrations");
}
// Clore / rouvrir l'intégration d'un ouvrage (par branche texte / couverture).
export function setIntegrationClosure(manuscriptId: string, branch: "texte" | "couverture", closed: boolean) {
  return request<{ id: string; branch: string; closed: boolean }>(`/api/v1/manuscripts/${manuscriptId}/integration-closure`, { method: "PUT", body: JSON.stringify({ branch, closed }) });
}
export function extractAnomalies(jobId: string) {
  return request<{ created: number; skipped: boolean }>(`/api/v1/ai-editorial/jobs/${jobId}/extract-anomalies`, { method: "POST" });
}
// Rattrapage : (re)génère les anomalies manquantes de toutes les relectures
// terminées d'un ouvrage (corrections livrées sans anomalies). Idempotent.
export function backfillCorrectionAnomalies(manuscriptId: string) {
  return request<{ jobs: number; repaired: number; created: number; problems?: string[] }>(`/api/v1/manuscripts/${manuscriptId}/correction-anomalies/backfill`, { method: "POST" });
}
// Paramétrage éditable des grilles de correction (admin éditorial).
export interface CorrectionControlPointView { id: string; label: string; defaultSeverity: string; displayOrder: number; isActive: boolean; }
export interface CorrectionProfileView { id: string; bookTypeCode: string | null; label: string; isActive: boolean; controlPoints: CorrectionControlPointView[]; }
export interface BookTypeAdmin { id: string; code: string; label: string; displayOrder: number; isActive: boolean; }
export function getCorrectionProfilesAdmin() {
  return request<{ book_types: BookTypeAdmin[]; supports: SupportOption[]; profiles: CorrectionProfileView[]; severities: string[] }>(`/api/v1/ai-editorial/correction-profiles`);
}
export function saveBookType(code: string, input: { label: string; display_order?: number; is_active?: boolean }) {
  return request<{ ok: boolean }>(`/api/v1/ai-editorial/book-types/${code}`, { method: "PUT", body: JSON.stringify(input) });
}
export function saveCorrectionProfile(code: string, input: { label: string; points: { label: string; default_severity: string; is_active?: boolean }[] }) {
  return request<{ ok: boolean }>(`/api/v1/ai-editorial/correction-profiles/${code}`, { method: "PUT", body: JSON.stringify(input) });
}
export function listAiJobs(manuscriptId: string) {
  return request<{ jobs: AiJob[] }>(`/api/v1/ai-editorial/jobs?manuscript=${manuscriptId}`);
}
// Arrête un lancement IA en cours (bouton « Stopper »).
export function cancelAiJob(jobId: string) {
  return request<{ ok: boolean }>(`/api/v1/ai-editorial/jobs/${jobId}/cancel`, { method: "POST" });
}
// Comparaison avant/après d'une réécriture IA : texte original vs texte réécrit.
export function aiJobComparison(jobId: string) {
  return request<{ original: string; rewritten: string }>(`/api/v1/ai-editorial/jobs/${jobId}/comparison`);
}
// Livrables produits par une relecture IA (rapport, version réécrite…).
export interface AiJobDocument { id: string; title: string; category: string; file_size: number | null; mime_type: string | null; }
export function aiJobDocuments(jobId: string) {
  return request<{ documents: AiJobDocument[] }>(`/api/v1/ai-editorial/jobs/${jobId}/documents`);
}
export function aiJobDocumentDownloadUrl(jobId: string, docId: string): string {
  return `${API_BASE}/api/v1/ai-editorial/jobs/${jobId}/documents/${docId}/download`;
}
// Lien direct vers le rapport produit par une relecture IA. Accessible là où on
// a lancé l'analyse (Mes lectures, Correction éditoriale), sans le droit GED :
// le contrôle d'accès côté serveur suffit (mêmes droits que la liste des jobs).
export function aiJobReportDownloadUrl(jobId: string, entete = false): string {
  return `${API_BASE}/api/v1/ai-editorial/jobs/${jobId}/report${entete ? "?entete=1" : ""}`;
}

// — Cohérence des dossiers (maintenance workflow) —
export interface IncoherentManuscript {
  id: string;
  number: string;
  title: string;
  current: { code: string; label: string; order: number };
  stray_steps: { code: string; label: string; order: number; responsible: string | null }[];
}
export function getStepConsistency() {
  return request<{ manuscripts: IncoherentManuscript[] }>(`/api/v1/maintenance/step-consistency`);
}
export function realignStepConsistency(manuscriptIds?: string[]) {
  return request<{ realigned: number; steps_reset: number; tasks_cancelled: number }>(`/api/v1/maintenance/step-consistency/realign`, {
    method: "POST",
    body: JSON.stringify(manuscriptIds ? { manuscript_ids: manuscriptIds } : {}),
  });
}

// Missions de lecture d'un manuscrit (comité / direction) — avec évaluations.
export function listManuscriptReadingAssignments(manuscriptId: string) {
  return request<ReadingAssignment[]>(`/api/v1/reading-assignments?manuscript=${manuscriptId}`);
}

// Retire (annule) une mission de lecture erronée ou en doublon. Renvoie
// advanced=true si ce retrait a permis de transmettre le dossier à la décision.
export function cancelReadingAssignment(assignmentId: string) {
  return request<{ ok: boolean; advanced: boolean }>(`/api/v1/reading-assignments/${assignmentId}/cancel`, { method: "POST" });
}

// Clôt le comité de lecture (responsable éditorial) : annule les missions en
// attente et transmet le manuscrit à la décision éditoriale.
export function closeReadingCommittee(manuscriptId: string) {
  return request<{ ok: boolean; advanced: boolean }>(`/api/v1/manuscripts/${manuscriptId}/close-reading-committee`, { method: "POST" });
}

// Tableau de bord du sous-module « Comité de lecture » (refonte éditoriale) :
// manuscrits au comité regroupés par sous-état + indicateurs. Réservé côté
// serveur aux rôles éditorial/direction (403 sinon).
export type CommitteeSubState = "a_affecter" | "en_lecture" | "rapports_remis";
export interface CommitteeManuscript {
  id: string;
  manuscript_number: string;
  title: string;
  received_at: string;
  sub_state: CommitteeSubState;
  assigned: number;
  submitted: number;
  pending: number;
  late: number;
}
export interface ReadingCommitteeDashboard {
  en_comite: number;
  a_affecter: number;
  en_lecture: number;
  rapports_remis: number;
  en_retard: number;
  rapports_en_attente: number;
  relecteurs_actifs: number;
  manuscripts: CommitteeManuscript[];
}
export function getReadingCommitteeDashboard() {
  return request<ReadingCommitteeDashboard>("/api/v1/editorial/reading-committee/dashboard");
}

// Tableau de bord du sous-module « Direction éditoriale » (refonte éditoriale) :
// file « à décider » (avec synthèse des avis), historique des décisions +
// indicateurs. Réservé côté serveur aux rôles éditorial/direction (403 sinon).
export interface PendingDecision {
  id: string;
  manuscript_number: string;
  title: string;
  received_at: string;
  jours_attente: number;
  evaluations: number;
  score_moyen: number | null;
  ecart_avis: boolean;
  en_retard: boolean;
}
export interface DecisionHistoryItem {
  id: string;
  manuscript_number: string;
  title: string;
  decision: string;
  decided_at: string;
  motivation: string;
}
export interface EditorialDecisionDashboard {
  en_attente: number;
  avis_divergents: number;
  en_retard: number;
  taux_acceptation: number | null;
  delai_moyen_decision_jours: number | null;
  pending: PendingDecision[];
  historique: DecisionHistoryItem[];
}
export function getEditorialDecisionDashboard() {
  return request<EditorialDecisionDashboard>("/api/v1/editorial/decisions/dashboard");
}

// Tableau de bord du sous-module « Correction éditoriale » (refonte éditoriale) :
// manuscrits en correction regroupés par sous-état + indicateurs. Réservé côté
// serveur aux rôles éditorial/direction (403 sinon).
export type CorrectionSubState = "a_affecter" | "a_demarrer" | "en_cours" | "prets_a_valider";
export interface CorrectionManuscript {
  id: string;
  manuscript_number: string;
  title: string;
  author: string | null;
  received_at: string;
  correction_started_at: string | null;
  sub_state: CorrectionSubState;
  progress_pct: number;
  phases_done: number;
  phases_total: number;
  text_done: number;
  cover_done: number;
  started: boolean;
  in_second_correction: boolean;
  waiting_return: boolean;
  blocking: number;
  en_retard: boolean;
  infographe_id: string | null;
  infographe_name: string | null;
  correcteur_id: string | null;
  correcteur_name: string | null;
}
export interface CorrectionDashboard {
  en_correction: number;
  a_affecter: number;
  a_demarrer: number;
  en_cours: number;
  prets_a_valider: number;
  nouveaux_a_traiter: number;
  deuxieme_correction: number;
  en_attente_retour: number;
  points_bloquants: number;
  points_bloquants_total: number;
  en_retard: number;
  taux_moyen: number;
  manuscripts: CorrectionManuscript[];
}
export function getCorrectionDashboard() {
  return request<CorrectionDashboard>("/api/v1/editorial/correction/dashboard");
}

// Fichier externe de rapport de relecture : dépôt (relecteur) et téléchargement.
export async function uploadReadingReportFile(assignmentId: string, file: File) {
  const form = new FormData();
  form.append("file", file);
  const response = await fetch(`${API_BASE}/api/v1/reading-assignments/${assignmentId}/report-file`, {
    method: "POST",
    credentials: "include",
    body: form,
  });
  if (!response.ok) {
    const error = await response.json().catch(() => null);
    throw new Error(error?.message ?? `Erreur ${response.status}`);
  }
  return response.json() as Promise<{ has_report_file: boolean; report_file_name: string }>;
}

export function readingReportFileUrl(assignmentId: string): string {
  return `${API_BASE}/api/v1/reading-assignments/${assignmentId}/report-file`;
}

// Entrée du relecteur : téléchargement du manuscrit confié, depuis sa mission.
export function readingManuscriptFileUrl(assignmentId: string): string {
  return `${API_BASE}/api/v1/reading-assignments/${assignmentId}/manuscript-file`;
}

// « Joindre à l'ouvrage » : verse le rapport (fichier déposé) comme pièce
// officielle de l'ouvrage (reçue par la Direction éditoriale).
export function attachReadingReport(assignmentId: string) {
  return request<{ attached: boolean; document_id: string }>(`/api/v1/reading-assignments/${assignmentId}/attach-report`, { method: "POST" });
}

// Envoi par e-mail de la version finale du rapport (PDF fusionné, en base64).
export function emailReadingReport(assignmentId: string, input: { to: string; subject?: string; message?: string; pdf_base64: string; file_name?: string }) {
  return request<{ sent: boolean }>(`/api/v1/reading-assignments/${assignmentId}/email-report`, { method: "POST", body: JSON.stringify(input) });
}

export type EditorialDecisionValue = "acceptation" | "acceptation_conditions" | "revision" | "attente" | "refus" | "refus_resoumission";

export function submitEditorialDecision(
  manuscriptId: string,
  decision: EditorialDecisionValue,
  motivation: string,
  conditions?: string[],
  communicable?: { author_message?: string; author_points?: string[] },
) {
  return request<{ authorNotifiedTo?: string | null }>(`/api/v1/manuscripts/${manuscriptId}/editorial-decision`, {
    method: "POST",
    body: JSON.stringify({
      decision,
      motivation,
      ...(conditions && conditions.length ? { conditions } : {}),
      ...(communicable?.author_message?.trim() ? { author_message: communicable.author_message.trim() } : {}),
      ...(communicable?.author_points && communicable.author_points.length ? { author_points: communicable.author_points } : {}),
    }),
  });
}

// Suivi des acceptations « sous conditions » (audit éditorial, point n°2).
export interface AcceptanceCondition {
  id: string;
  label: string;
  created_at: string;
  created_by: string | null;
  lifted: boolean;
  lifted_at: string | null;
  lifted_by: string | null;
  lift_note: string | null;
}
export interface AcceptanceConditions {
  items: AcceptanceCondition[];
  total: number;
  lifted: number;
  remaining: number;
  conditional: boolean;
}
export function getAcceptanceConditions(manuscriptId: string) {
  return request<AcceptanceConditions>(`/api/v1/manuscripts/${manuscriptId}/acceptance-conditions`);
}
export function addAcceptanceCondition(manuscriptId: string, label: string) {
  return request<{ id: string; label: string }>(`/api/v1/manuscripts/${manuscriptId}/acceptance-conditions`, { method: "POST", body: JSON.stringify({ label }) });
}
export function liftAcceptanceCondition(condId: string, note?: string) {
  return request<{ ok: true }>(`/api/v1/acceptance-conditions/${condId}/lift`, { method: "POST", body: JSON.stringify({ note }) });
}
export function reopenAcceptanceCondition(condId: string) {
  return request<{ ok: true }>(`/api/v1/acceptance-conditions/${condId}/reopen`, { method: "POST" });
}
export function deleteAcceptanceCondition(condId: string) {
  return request<{ ok: true }>(`/api/v1/acceptance-conditions/${condId}`, { method: "DELETE" });
}

// Modèles de lettres de décision éditoriale (réponse à l'auteur).
export interface EditorialLetterTemplate { subject: string; body: string }
export type EditorialLetterKey = "acceptation" | "acceptation_conditions" | "revision" | "refus" | "refus_resoumission";
export interface EditorialLetters {
  templates: Record<EditorialLetterKey, EditorialLetterTemplate>;
  keys: EditorialLetterKey[];
  labels: Record<EditorialLetterKey, string>;
  defaults: Record<EditorialLetterKey, EditorialLetterTemplate>;
  placeholders: string[];
}
export function getEditorialDecisionLetters() {
  return request<EditorialLetters>(`/api/v1/editorial-decision-letters`);
}
export function updateEditorialDecisionLetters(templates: Partial<Record<EditorialLetterKey, EditorialLetterTemplate>>) {
  return request<{ ok: true }>(`/api/v1/editorial-decision-letters`, { method: "PUT", body: JSON.stringify(templates) });
}
export interface DecisionLetterLayout {
  place: string;
  date: string;
  recipient: string;
  objet: string;
  paragraphs: string[];
  maison: string;
}
// Cycle de vie de la lettre (aperçu → validation → envoi → réception).
export interface DecisionLetterLifecycle {
  id: string;
  status: "brouillon" | "a_valider" | "validee" | "envoyee";
  version: number;
  subject: string;
  letter_key: string;
  recipient_email: string | null;
  generated_by: string | null; generated_at: string;
  validated_by: string | null; validated_at: string | null;
  sent_by: string | null; sent_at: string | null;
  opened_at: string | null; received_at: string | null; delivery_failed_at: string | null;
}
export function getManuscriptDecisionLetter(manuscriptId: string) {
  return request<{ decision: string; subject: string; body: string; layout: DecisionLetterLayout; author_email: string | null; notified_at: string | null; notified_to: string | null; letter: DecisionLetterLifecycle | null }>(`/api/v1/manuscripts/${manuscriptId}/decision-letter`);
}
// Cycle de vie de la lettre : régénérer (après correction) / valider / envoyer.
export function regenerateDecisionLetter(manuscriptId: string) {
  return request<{ letter: DecisionLetterLifecycle }>(`/api/v1/manuscripts/${manuscriptId}/decision-letter/regenerate`, { method: "POST" });
}
export function validateDecisionLetter(manuscriptId: string) {
  return request<{ letter: DecisionLetterLifecycle }>(`/api/v1/manuscripts/${manuscriptId}/decision-letter/validate`, { method: "POST" });
}
export function sendDecisionLetter(manuscriptId: string) {
  return request<{ letter: DecisionLetterLifecycle; delivered: boolean }>(`/api/v1/manuscripts/${manuscriptId}/decision-letter/send`, { method: "POST" });
}
// Page publique d'accusé de réception (auteur, lien par jeton — sans compte).
export function getPublicDecisionLetter(token: string) {
  return request<{ subject: string; body: string; maison: string; confirmed_at: string | null }>(`/api/v1/public/decision-letter/${token}`);
}
export function confirmPublicDecisionLetter(token: string) {
  return request<{ confirmed_at: string }>(`/api/v1/public/decision-letter/${token}/confirm`, { method: "POST" });
}

// Aperçu de la lettre pour la décision EN COURS de saisie (avant enregistrement) :
// la lettre correspond exactement à la décision sélectionnée + éléments communicables.
export function previewDecisionLetter(manuscriptId: string, input: { decision: EditorialDecisionValue; author_message?: string; author_points?: string[] }) {
  return request<{ decision: string; subject: string; body: string; layout: DecisionLetterLayout }>(
    `/api/v1/manuscripts/${manuscriptId}/decision-letter/preview`,
    { method: "POST", body: JSON.stringify(input) },
  );
}

// --- Lot 2 : contrats, tâches/Gantt, correction et comparateur ---

export type ContractStatus = "preparation" | "legal_review" | "direction_approval" | "awaiting_signature" | "active" | "expired" | "terminated";

// Fiche Partenaire unique (décision opérateur du 04/07/2026) : couvre
// l'auteur et tous les prestataires externes (correcteur, traducteur,
// illustrateur, maquettiste, graphiste, imprimeur, consultant, autre).
export type PartnerCategory =
  | "auteur"
  | "correcteur"
  | "traducteur"
  | "illustrateur"
  | "maquettiste"
  | "graphiste"
  | "imprimeur"
  | "consultant"
  | "autre";

// Identité civile de l'auteur reprise en tête du contrat d'édition (facultative).
export interface AuthorIdentity {
  address?: string | null;
  birthDate?: string | null;
  birthPlace?: string | null;
  nationality?: string | null;
  profession?: string | null;
  idNumber?: string | null;
  idIssuedDate?: string | null;
  idIssuedPlace?: string | null;
}

export interface Partner extends AuthorIdentity {
  id: string;
  category: PartnerCategory;
  firstName: string;
  lastName: string;
  penName?: string | null;
  email?: string | null;
  phone?: string | null;
  whatsapp?: string | null;
}

export function listPartners(category?: PartnerCategory) {
  const query = category ? `?category=${category}` : "";
  return request<Partner[]>(`/api/v1/partners${query}`);
}

export function createPartner(input: {
  category: PartnerCategory;
  first_name: string;
  last_name: string;
  pen_name?: string;
  email?: string;
  phone?: string;
  whatsapp?: string;
}) {
  return request<Partner>("/api/v1/partners", { method: "POST", body: JSON.stringify(input) });
}

// Modification des coordonnées d'un partenaire (e-mail, téléphone, WhatsApp…).
export function updatePartner(
  id: string,
  input: {
    pen_name?: string;
    email?: string;
    phone?: string;
    whatsapp?: string;
    address?: string;
    birth_date?: string;
    birth_place?: string;
    nationality?: string;
    profession?: string;
    id_number?: string;
    id_issued_date?: string;
    id_issued_place?: string;
  },
) {
  return request<Partner>(`/api/v1/partners/${id}`, { method: "PATCH", body: JSON.stringify(input) });
}

export interface Contract {
  id: string;
  contractNumber: string;
  type: string;
  // Modèle économique (D-054) ; null pour les contrats antérieurs.
  economicModel?: "compte_editeur" | "compte_auteur" | "compte_demi" | "autre" | null;
  status: ContractStatus;
  signedAt: string | null;
  partner: { id: string; firstName: string; lastName: string; email?: string | null; phone?: string | null; whatsapp?: string | null } & AuthorIdentity;
  manuscript: { id: string; manuscriptNumber: string; title: string } | null;
  // Traçabilité : noms lisibles du saisisseur et du dernier modificateur.
  createdByName?: string | null;
  updatedByName?: string | null;
  createdAt?: string;
  updatedAt?: string;
  // Contrat établi par anticipation (D-142) : étape du manuscrit au moment de
  // l'établissement, motif de l'exception, et droit de l'utilisateur courant à
  // le compléter (auteur de l'anticipation ou Direction générale).
  creationStepCode?: string | null;
  creationStepLabel?: string | null;
  anticipated?: boolean;
  anticipationReason?: string | null;
  viewerCanEdit?: boolean;
}

export function listContracts(manuscriptId?: string) {
  const query = manuscriptId ? `?manuscript=${manuscriptId}` : "";
  return request<Contract[]>(`/api/v1/contracts${query}`);
}

// Fiche contractuelle détaillée (pour l'impression) : portée et clauses de droits.
export interface RoyaltyTier {
  up_to: number | null;
  rate: number;
}

export type SignatureParty = "author" | "publisher";

export interface ContractSignature {
  id: string;
  party: SignatureParty;
  signerName: string;
  signedAt: string;
  termsHash: string;
  note: string | null;
}

export interface ContractClause {
  title: string;
  body: string;
}

export interface ContractDetail extends Contract {
  effectiveAt?: string | null;
  durationMonths?: number | null;
  // Termes financiers (JSON) : paliers de droits pour l'édition, ou conditions
  // de prestation (service_cost, service_deposit, service_copies, service_delivery)
  // pour un contrat de prestation / à compte d'auteur (D-054).
  financialTerms?: Record<string, unknown> | null;
  customClauses?: ContractClause[] | null;
  articleOverrides?: Record<string, string> | null;
  territories: string[];
  languages: string[];
  formats: string[];
  royaltyTerms?: {
    base: string;
    tiers: RoyaltyTier[];
    advanceAmount: string | null;
    taxWithholdingPct: string | null;
    statementPeriodicity: string | null;
  } | null;
  signatures?: ContractSignature[];
}

export function getContract(id: string) {
  return request<ContractDetail>(`/api/v1/contracts/${id}`);
}

// Bibliothèque de modèles de contrat (§9) : texte par défaut d'un article, par
// type de document (edition | service), éditable sans code.
export interface ContractClauseTemplateRow {
  template_key: "edition" | "service" | "auteur" | "demi";
  article_number: number;
  body: string;
  updated_at?: string;
}
export function getContractTemplates() {
  return request<ContractClauseTemplateRow[]>("/api/v1/contract-templates");
}
export function setContractClauseTemplate(template_key: "edition" | "service" | "auteur" | "demi", article_number: number, body: string) {
  return request<{ ok: true }>("/api/v1/contract-templates", { method: "PUT", body: JSON.stringify({ template_key, article_number, body }) });
}

// Signature « simple / interne » d'une partie (Phase B) : accord horodaté, lié à
// une empreinte des clauses, tracé au journal. Renvoie le contrat rafraîchi.
export function signContract(
  id: string,
  input: { party: SignatureParty; signer_name: string; consent: boolean; note?: string },
) {
  return request<ContractDetail>(`/api/v1/contracts/${id}/sign`, { method: "POST", body: JSON.stringify(input) });
}

// Modifier les termes d'un contrat non signé (type, taux, avance, durée).
export function updateContractTerms(id: string, input: { type?: string; economic_model?: string | null; duration_months?: number | null; rate?: number; advance_amount?: number; service_cost?: number; service_deposit?: number; service_copies?: number; service_delivery?: string; editorial_fees?: number; print_copies?: number; print_unit_cost?: number; sale_price_min?: number; logo_pct?: number; distribution_pct?: number; duration_years?: number; territory?: string; total_cost?: number; author_cost_share_pct?: number; author_revenue_share_pct?: number; sale_price?: number; statement_periodicity?: string; print_run?: number; public_price_ht?: number; publication_date?: string; signing_date?: string }) {
  return request<ContractDetail>(`/api/v1/contracts/${id}/terms`, { method: "PATCH", body: JSON.stringify(input) });
}

// Ajouter un article (clause) à un contrat non signé.
export function addContractClause(id: string, input: { title: string; body: string }) {
  return request<ContractDetail>(`/api/v1/contracts/${id}/clauses`, { method: "POST", body: JSON.stringify(input) });
}
// Remplacer la liste des clauses (modifier / retirer / réordonner) — non signé.
export function replaceContractClauses(id: string, clauses: { title: string; body: string }[]) {
  return request<ContractDetail>(`/api/v1/contracts/${id}/clauses`, { method: "PUT", body: JSON.stringify({ clauses }) });
}
// Surcharger le texte d'un article standard (texte vide = revenir au modèle) — non signé.
export function setContractArticleOverride(id: string, article: number, text: string) {
  return request<ContractDetail>(`/api/v1/contracts/${id}/article-overrides`, { method: "PUT", body: JSON.stringify({ article, text }) });
}

export function createContract(input: {
  type: string;
  economic_model?: string;
  manuscript_id?: string;
  partner_id: string;
  parent_contract_id?: string;
  duration_months?: number;
  financial_terms: Record<string, unknown>;
  anticipation_reason?: string;
}) {
  return request<Contract>("/api/v1/contracts", { method: "POST", body: JSON.stringify(input) });
}

export function updateContractStatus(id: string, status: ContractStatus) {
  return request<Contract>(`/api/v1/contracts/${id}/status`, { method: "PATCH", body: JSON.stringify({ status }) });
}

// Tableau de bord des contrats (refonte CLM, phase 1) : répartition par statut,
// avenants, avances, échéances à venir + retards, contrats restaurables.
export interface ContractsDashboard {
  total: number;
  by_status: Record<ContractStatus, number>;
  with_amendments: number;
  advances_total: number;
  expiring: ContractDeadline[];
  deleted: { id: string; contract_number: string; title: string | null; partner_name: string; deleted_at: string | null }[];
}
export interface ContractDeadline {
  id: string;
  contract_number: string;
  title: string | null;
  partner_name: string;
  status: ContractStatus;
  expiry: string;
  renewal_notice_deadline: string;
  days_left: number;
  notice_days_left: number;
  overdue: boolean;
  notice_passed: boolean;
  level: "critique" | "attention";
}
export function getContractsDashboard() {
  return request<ContractsDashboard>("/api/v1/contracts/dashboard");
}
export function restoreContract(id: string) {
  return request<{ restored: boolean }>(`/api/v1/contracts/${id}/restore`, { method: "POST" });
}
// Déclenche l'envoi des alertes d'échéance en attente à la Direction (bouton
// « Vérifier maintenant »). Renvoie le nombre d'alertes nouvellement émises.
export function runContractAlerts() {
  return request<{ created: number }>("/api/v1/contracts/alerts/run", { method: "POST" });
}

// --- Pièces numérisées d'un contrat (contrat signé scanné, annexes) --------
export type ContractDocumentKind = "signed_scan" | "annexe";
export interface ContractDocument {
  id: string;
  kind: ContractDocumentKind;
  label: string;
  name: string;
  mime: string;
  size: number;
  uploaded_by: string | null;
  created_at: string;
}

export function listContractDocuments(contractId: string) {
  return request<ContractDocument[]>(`/api/v1/contracts/${contractId}/documents`);
}

export async function uploadContractDocument(
  contractId: string,
  input: { label: string; kind: ContractDocumentKind; file: File },
): Promise<ContractDocument> {
  const form = new FormData();
  if (input.label) form.append("label", input.label);
  form.append("kind", input.kind);
  form.append("file", input.file);
  const res = await fetch(`${API_BASE}/api/v1/contracts/${contractId}/documents`, {
    method: "POST",
    credentials: "include",
    body: form,
  });
  if (!res.ok) throw new Error(((await res.json().catch(() => null)) as { message?: string } | null)?.message ?? `Erreur ${res.status}`);
  return res.json() as Promise<ContractDocument>;
}

export function contractDocumentDownloadUrl(contractId: string, docId: string): string {
  return `${API_BASE}/api/v1/contracts/${contractId}/documents/${docId}/download`;
}

export function deleteContractDocument(contractId: string, docId: string) {
  return request<{ ok: true }>(`/api/v1/contracts/${contractId}/documents/${docId}`, { method: "DELETE" });
}

// Journal d'envoi du contrat — preuve de transmission à l'auteur (messagerie
// interne ou WhatsApp). Append-only : chaque envoi est un nouvel enregistrement.
export type ContractDispatchChannel = "messagerie_interne" | "whatsapp";
export interface ContractDispatch {
  id: string;
  contract_id: string;
  channel: ContractDispatchChannel;
  document_label: string;
  recipient: string;
  note: string;
  sent_at: string;
  sent_by_name: string | null;
}

export function listContractDispatches(contractId: string) {
  return request<ContractDispatch[]>(`/api/v1/contracts/${contractId}/dispatches`);
}

export function recordContractDispatch(
  contractId: string,
  input: { channel: ContractDispatchChannel; document_label?: string; recipient?: string; note?: string },
) {
  return request<ContractDispatch>(`/api/v1/contracts/${contractId}/dispatches`, { method: "POST", body: JSON.stringify(input) });
}

// Suppression logique d'un contrat non signé (contrat de test, brouillon…).
// Refusée côté serveur dès qu'une signature existe (409 contract_signed).
export function deleteContract(id: string) {
  return request<{ deleted: true }>(`/api/v1/contracts/${id}`, { method: "DELETE" });
}

// --- Devis de prestation (éditoriale / impression / communication) --------
export type EditorialQuoteStatus = "draft" | "sent" | "accepted" | "refused" | "expired" | "invoiced";
export type QuoteAcceptanceMethod = "online_link" | "internal" | "paper";
export type ServiceType = "editorial" | "impression" | "communication";

export interface EditorialQuoteLine {
  id: string;
  description: string;
  quantity: number;
  unitPrice: string;
  taxRate: string;
  lineTotal: string;
}

export interface EditorialQuote {
  id: string;
  quoteNumber: string;
  serviceType: ServiceType;
  status: EditorialQuoteStatus;
  currency: string;
  totalHt: string;
  totalTax: string;
  totalTtc: string;
  validUntil: string | null;
  notes: string | null;
  exclusionsNote: string | null;
  acceptedAt: string | null;
  acceptanceMethod: QuoteAcceptanceMethod | null;
  signerName: string | null;
  invoiceId: string | null;
  partner: { id: string; firstName: string; lastName: string; email: string | null } | null;
  customer: { id: string; name: string; email: string | null } | null;
  manuscript: { id: string; manuscriptNumber: string; title: string } | null;
  lines: EditorialQuoteLine[];
}

export function listEditorialQuotes(manuscriptId?: string) {
  const q = manuscriptId ? `?manuscript=${manuscriptId}` : "";
  return request<EditorialQuote[]>(`/api/v1/editorial-quotes${q}`);
}

export function getEditorialQuote(id: string) {
  return request<EditorialQuote>(`/api/v1/editorial-quotes/${id}`);
}

export function createEditorialQuote(input: {
  service_type?: ServiceType;
  partner_id?: string;
  customer_id?: string;
  manuscript_id?: string;
  currency?: string;
  valid_until?: string;
  notes?: string;
  lines: { description: string; quantity: number; unit_price: number; tax_rate?: number }[];
}) {
  return request<EditorialQuote>("/api/v1/editorial-quotes", { method: "POST", body: JSON.stringify(input) });
}

// Prépare l'envoi pour signature en ligne : renvoie le lien (et l'envoie par
// e-mail à l'auteur si une adresse est connue).
export function deleteEditorialQuote(id: string) {
  return request<{ ok: true }>(`/api/v1/editorial-quotes/${id}`, { method: "DELETE" });
}
export function resetEditorialQuoteChain(id: string) {
  return request<{ ok: true; purged: { quoteNumber: string; invoiceNumber?: string } }>(`/api/v1/editorial-quotes/${id}/reset`, { method: "DELETE" });
}
export function sendEditorialQuote(id: string) {
  return request<{ quote: EditorialQuote; sign_path: string; sign_url: string | null; email_sent: boolean }>(
    `/api/v1/editorial-quotes/${id}/send`,
    { method: "POST" },
  );
}

// Enregistre l'accord de l'auteur en interne (①) ou par devis papier scanné (②).
export function acceptEditorialQuote(id: string, input: { method: "internal" | "paper"; signer_name: string; consent: boolean; note?: string }) {
  return request<EditorialQuote>(`/api/v1/editorial-quotes/${id}/accept`, { method: "POST", body: JSON.stringify(input) });
}

export function invoiceEditorialQuote(id: string, advance?: { advance_amount: number; advance_label?: string; advance_method?: string }) {
  return request<InvoiceDetail>(`/api/v1/editorial-quotes/${id}/invoice`, { method: "POST", body: JSON.stringify(advance ?? {}) });
}

// Circuit devis → Éditorial → client → facture.
export function handQuoteToEditorial(id: string) {
  return request<EditorialQuote>(`/api/v1/editorial-quotes/${id}/hand-to-editorial`, { method: "POST" });
}
export interface EditorialQuoteInboxRow {
  id: string;
  quote_number: string;
  status: string;
  total_ttc: string;
  currency: string;
  manuscript: { id: string; title: string } | null;
  client: string | null;
  client_email: string | null;
  client_whatsapp: string | null;
  initiated_by: string | null;
  handed_at: string | null;
  accepted_at: string | null;
}
export function getEditorialQuotesInbox(manuscriptId?: string) {
  return request<EditorialQuoteInboxRow[]>(`/api/v1/editorial/quotes${manuscriptId ? `?manuscript=${manuscriptId}` : ""}`);
}

// --- Signature en ligne par l'auteur (page publique, sans compte) ----------
export interface PublicQuote {
  quote_number: string;
  status: EditorialQuoteStatus;
  author: string;
  manuscript_title: string | null;
  currency: string;
  exclusions_note: string | null;
  valid_until: string | null;
  total_ht: string;
  total_tax: string;
  total_ttc: string;
  accepted_at: string | null;
  lines: { description: string; quantity: number; unit_price: string; tax_rate: string; line_total: string }[];
}

export function getPublicQuote(token: string) {
  return request<PublicQuote>(`/api/v1/public/editorial-quotes/${token}`);
}

export function signPublicQuote(token: string, input: { signer_name: string; consent: boolean }) {
  return request<{ ok: boolean; quote_number: string }>(`/api/v1/public/editorial-quotes/${token}/sign`, {
    method: "POST",
    body: JSON.stringify(input),
  });
}

// --- Rapports hebdomadaires + objectifs (Demande 3) -----------------------
export interface Objective {
  id: string;
  userId: string;
  title: string;
  description: string | null;
  targetValue: string | null;
  unit: string | null;
  periodStart: string;
  periodEnd: string;
  weight: number;
  status: "active" | "achieved" | "archived";
  user?: { id: string; username: string };
}

export function listObjectives(userId?: string) {
  const q = userId ? `?user_id=${userId}` : "";
  return request<Objective[]>(`/api/v1/objectives${q}`);
}

export function createObjective(input: {
  user_id: string;
  title: string;
  description?: string;
  target_value?: number;
  unit?: string;
  period_start: string;
  period_end: string;
  weight?: number;
}) {
  return request<Objective>("/api/v1/objectives", { method: "POST", body: JSON.stringify(input) });
}

export type WeeklyReportStatus = "draft" | "submitted" | "validated" | "returned";

export interface WeeklyReportObjectiveLine {
  id: string;
  objectiveId: string | null;
  label: string | null;
  progressPct: number;
  comment: string | null;
  objective?: { id: string; title: string; targetValue: string | null; unit: string | null } | null;
}

export interface WeeklyReport {
  id: string;
  userId: string;
  pole: string;
  periodStart: string;
  periodEnd: string;
  status: WeeklyReportStatus;
  achievements: string | null;
  research: string | null;
  difficulties: string | null;
  nextPlan: string | null;
  submittedAt: string | null;
  validatedAt: string | null;
  validationComment: string | null;
  user?: { id: string; username: string };
  validatedBy?: { id: string; username: string } | null;
  objectives: WeeklyReportObjectiveLine[];
}

// Récupère (ou crée) le rapport de l'agent pour la période courante.
export function currentWeeklyReport() {
  return request<WeeklyReport>("/api/v1/weekly-reports", { method: "POST" });
}

export function listWeeklyReports(params?: { status?: string; user_id?: string }) {
  const qs = new URLSearchParams(params as Record<string, string>).toString();
  return request<WeeklyReport[]>(`/api/v1/weekly-reports${qs ? `?${qs}` : ""}`);
}

export function getWeeklyReport(id: string) {
  return request<WeeklyReport>(`/api/v1/weekly-reports/${id}`);
}

export function patchWeeklyReport(
  id: string,
  input: {
    achievements?: string;
    research?: string;
    difficulties?: string;
    next_plan?: string;
    objectives?: { objective_id?: string; label?: string; progress_pct: number; comment?: string }[];
  },
) {
  return request<WeeklyReport>(`/api/v1/weekly-reports/${id}`, { method: "PATCH", body: JSON.stringify(input) });
}

export function submitWeeklyReport(id: string) {
  return request<WeeklyReport>(`/api/v1/weekly-reports/${id}/submit`, { method: "POST" });
}

export function validateWeeklyReport(id: string, input: { decision: "validate" | "return"; comment?: string }) {
  return request<WeeklyReport>(`/api/v1/weekly-reports/${id}/validate`, { method: "POST", body: JSON.stringify(input) });
}

export type TaskStatus = "non_commencee" | "en_cours" | "suspendue" | "terminee" | "validee";

export interface Task {
  id: string;
  title: string;
  type: string;
  status: TaskStatus;
  progressPct: number;
  plannedStart: string | null;
  plannedEnd: string | null;
  dependsOnTaskId: string | null;
  assignee: { id: string; username: string } | null;
}

export function listTasks(manuscriptId: string) {
  return request<Task[]>(`/api/v1/tasks?manuscript=${manuscriptId}`);
}

export function createTask(
  manuscriptId: string,
  input: { title: string; type: string; assignee_id?: string; planned_start?: string; planned_end?: string; depends_on_task_id?: string },
) {
  return request<Task>(`/api/v1/manuscripts/${manuscriptId}/tasks`, { method: "POST", body: JSON.stringify(input) });
}

export function patchTask(id: string, input: { status?: TaskStatus; progress_pct?: number }) {
  return request<Task>(`/api/v1/tasks/${id}`, { method: "PATCH", body: JSON.stringify(input) });
}

export interface TaskComment {
  id: string;
  body: string;
  isBlocking: boolean;
  resolvedAt: string | null;
  author: { id: string; username: string };
}

export function listTaskComments(taskId: string) {
  return request<TaskComment[]>(`/api/v1/tasks/${taskId}/comments`);
}

export function addTaskComment(taskId: string, body: string, isBlocking: boolean) {
  return request<TaskComment>(`/api/v1/tasks/${taskId}/comments`, {
    method: "POST",
    body: JSON.stringify({ body, is_blocking: isBlocking }),
  });
}

export function resolveTaskComment(id: string) {
  return request<TaskComment>(`/api/v1/task-comments/${id}/resolve`, { method: "PATCH" });
}

// « Mes corrections » : boîte de travail du correcteur — ses tâches de
// correction, avec l'entrée (manuscrit à corriger) et la sortie (version
// corrigée à déposer, reçue par la Maquette).
export interface MyCorrectionTask {
  id: string;
  title: string;
  type: string;
  status: TaskStatus;
  progressPct: number;
  // Avancement RÉEL de la correction (phases du circuit réellement déposées).
  correctionPct: number;
  textDone: number;
  coverDone: number;
  phasesDone: number;
  phasesTotal: number;
  plannedEnd: string | null;
  manuscript: { id: string; manuscriptNumber: string; title: string } | null;
  // Infographe responsable (coverIntegrator) — pour le classement par infographe.
  infographe: { id: string; name: string } | null;
  manuscriptHasFile: boolean;
  correctedHasFile: boolean;
  // Correction encore ouverte (manuscrit toujours à l'étape Correction) : une
  // tâche marquée « terminée » mais non clôturée reste classée « En cours ».
  correctionOpen: boolean;
}
export function listMyCorrections() {
  return request<MyCorrectionTask[]>("/api/v1/my-corrections");
}
// Entrée : téléchargement du manuscrit à corriger, depuis la tâche.
export function taskManuscriptFileUrl(taskId: string): string {
  return `${API_BASE}/api/v1/tasks/${taskId}/manuscript-file`;
}
// Sortie : dépôt de la version corrigée (multipart).
export async function uploadCorrectedFile(taskId: string, file: File) {
  const form = new FormData();
  form.append("file", file);
  const response = await fetch(`${API_BASE}/api/v1/tasks/${taskId}/corrected-file`, { method: "POST", credentials: "include", body: form });
  if (!response.ok) throw new Error((await response.json().catch(() => ({}))).message ?? "Dépôt impossible.");
  return response.json() as Promise<{ corrected_has_file: boolean; version_number: number }>;
}

export interface DocumentSummary {
  id: string;
  title: string;
  category: string;
  confidentiality: string;
}

export interface DocumentVersionSummary {
  id: string;
  versionNumber: number;
  mimeType: string;
  changeSummary: string | null;
  uploadedAt: string;
}

export function createDocument(input: {
  entity_type: string;
  entity_id: string;
  category: string;
  title: string;
  confidentiality?: string;
}) {
  return request<DocumentSummary>("/api/v1/documents", { method: "POST", body: JSON.stringify(input) });
}

// Lien de téléchargement d'une version (le navigateur envoie le cookie de
// session sur la même origine ; l'accès est contrôlé côté serveur).
export function documentVersionDownloadUrl(versionId: string): string {
  return `${API_BASE}/api/v1/document-versions/${versionId}/download`;
}

// ── Planning annuel des événements ──────────────────────────────────────────
export type AnnualEventStatus = "a_venir" | "a_confirmer" | "tenu" | "non_tenu";
export interface AnnualEvent {
  id: string;
  title: string;
  description: string | null;
  start_date: string;
  end_date: string | null;
  location: string | null;
  dg_present: boolean;
  status: AnnualEventStatus;
  show_in_banner: boolean;
  has_affiche: boolean;
  updated_at: string;
}
export interface AnnualEventInput {
  title: string;
  description?: string;
  start_date: string;
  end_date?: string;
  location?: string;
  dg_present?: boolean;
  status?: AnnualEventStatus;
  show_in_banner?: boolean;
}

export function listAnnualEvents() {
  return request<AnnualEvent[]>("/api/v1/annual-events");
}
export function createAnnualEvent(input: AnnualEventInput) {
  return request<AnnualEvent>("/api/v1/annual-events", { method: "POST", body: JSON.stringify(input) });
}
export function updateAnnualEvent(id: string, input: Partial<AnnualEventInput>) {
  return request<AnnualEvent>(`/api/v1/annual-events/${id}`, { method: "PATCH", body: JSON.stringify(input) });
}
export function deleteAnnualEvent(id: string) {
  return request<{ ok: true }>(`/api/v1/annual-events/${id}`, { method: "DELETE" });
}
// Lien direct de l'affiche (image affichée telle quelle, sans téléchargement).
// Le paramètre `v` casse le cache après une mise à jour de l'affiche.
export function annualEventAfficheUrl(id: string, version?: string, thumb?: boolean): string {
  const q = new URLSearchParams();
  if (version) q.set("v", version);
  if (thumb) q.set("size", "thumb"); // miniature légère pour les aperçus/listes
  const s = q.toString();
  return `${API_BASE}/api/v1/annual-events/${id}/affiche${s ? `?${s}` : ""}`;
}
export async function uploadAnnualEventAffiche(id: string, file: File) {
  const form = new FormData();
  form.append("file", file);
  const response = await fetch(`${API_BASE}/api/v1/annual-events/${id}/affiche`, { method: "POST", credentials: "include", body: form });
  if (!response.ok) {
    const error = await response.json().catch(() => null);
    throw new Error(error?.message ?? `Erreur ${response.status}`);
  }
  return response.json() as Promise<AnnualEvent>;
}

// Couverture « prête pour le web » : version légère (JPG de très bonne qualité)
// transformée à la volée depuis la couverture d'impression. C'est ce lien que le
// maquettiste utilise pour joindre l'image à la fiche du site.
export function siteCoverDownloadUrl(manuscriptId: string, thumb?: boolean): string {
  return `${API_BASE}/api/v1/manuscripts/${manuscriptId}/site-cover${thumb ? "?size=thumb" : ""}`;
}

// « Signaler au pôle » : notifier les titulaires d'un rôle qu'une pièce est
// disponible (la pièce ne bouge pas).
export function notifyDocument(documentId: string, roleCode: string) {
  return request<{ ok: true }>(`/api/v1/documents/${documentId}/notify`, {
    method: "POST",
    body: JSON.stringify({ role_code: roleCode }),
  });
}

export function listDocuments(entityType: string, entityId: string) {
  return request<DocumentSummary[]>(`/api/v1/documents?entity_type=${entityType}&entity_id=${entityId}`);
}

export function listDocumentVersions(documentId: string) {
  return request<DocumentVersionSummary[]>(`/api/v1/documents/${documentId}/versions`);
}

export async function uploadDocumentVersion(documentId: string, file: File, changeSummary?: string) {
  const form = new FormData();
  form.append("file", file);
  if (changeSummary) form.append("change_summary", changeSummary);
  const response = await fetch(`${API_BASE}/api/v1/documents/${documentId}/versions`, {
    method: "POST",
    credentials: "include",
    body: form,
  });
  if (!response.ok) {
    const error = await response.json().catch(() => null);
    throw new Error(error?.message ?? `Erreur ${response.status}`);
  }
  return response.json() as Promise<DocumentVersionSummary>;
}

export interface ComparisonChange {
  type: "added" | "removed" | "unchanged";
  value: string;
}

export interface ComparisonReport {
  left_version: number;
  right_version: number;
  additions: number;
  deletions: number;
  modifications: number;
  changes: ComparisonChange[];
}

export function compareVersions(leftId: string, rightId: string) {
  return request<ComparisonReport>("/api/v1/document-versions/compare", {
    method: "POST",
    body: JSON.stringify({ left_id: leftId, right_id: rightId }),
  });
}

// --- Lot 3 : Maquette, Infographie, ISBN/dépôt légal/métadonnées, BAT, Impression ---

export interface ProductionSpecs {
  trimFormat: string | null;
  finalPages: number | null;
  paperInterior: string | null;
  paperInteriorGsm: number | null;
  paperCover: string | null;
  binding: string | null;
  lamination: string | null;
  spineWidthMm: string | null;
  spineNeedsRecalc: boolean;
  // Composition / typographie (Ch. 11 §11.4) — facultatif, modifiable à volonté.
  typeface: string | null;
  fontSizePt: string | null;
  leading: string | null;
  margins: string | null;
  layoutName: string | null;
}

export function getProductionSpecs(manuscriptId: string) {
  return request<ProductionSpecs | null>(`/api/v1/manuscripts/${manuscriptId}/production-specs`);
}

export function updateProductionSpecs(manuscriptId: string, input: Partial<{
  trim_format: string;
  final_pages: number;
  paper_interior: string;
  paper_interior_gsm: number;
  paper_cover: string;
  binding: string;
  lamination: string;
  typeface: string;
  font_size_pt: string;
  leading: string;
  margins: string;
  layout_name: string;
}>) {
  return request<ProductionSpecs>(`/api/v1/manuscripts/${manuscriptId}/production-specs`, { method: "PATCH", body: JSON.stringify(input) });
}

export type ImageAssetType = "couverture_1" | "couverture_4" | "dos" | "rabat" | "illustration_interieure" | "visuel_marketing";
export type RightsOrigin = "creation_interne" | "banque_images" | "fourni_par_auteur";

export interface ImageAsset {
  id: string;
  type: ImageAssetType;
  resolutionDpi: number | null;
  colorMode: string | null;
  technicalOk: boolean;
  rightsOrigin: RightsOrigin | null;
  can_correct?: boolean;
  has_file?: boolean;
  mime_type?: string | null;
}

export function listImageAssets(manuscriptId: string) {
  return request<ImageAsset[]>(`/api/v1/manuscripts/${manuscriptId}/image-assets`);
}

// Renseigner l'origine des droits d'un visuel déjà déposé (sans re-téléverser).
export function setImageAssetRights(manuscriptId: string, assetId: string, rightsOrigin: RightsOrigin) {
  return request<ImageAsset>(`/api/v1/manuscripts/${manuscriptId}/image-assets/${assetId}/rights`, {
    method: "PATCH",
    body: JSON.stringify({ rights_origin: rightsOrigin }),
  });
}

// Dépôt d'un visuel AVEC son image (la 1ère de couverture alimente le site).
export async function uploadImageAssetFile(manuscriptId: string, type: ImageAssetType, file: File, rightsOrigin?: RightsOrigin) {
  const form = new FormData();
  form.append("type", type);
  if (rightsOrigin) form.append("rights_origin", rightsOrigin);
  form.append("file", file);
  const response = await fetch(`${API_BASE}/api/v1/manuscripts/${manuscriptId}/image-assets/upload`, { method: "POST", credentials: "include", body: form });
  if (!response.ok) {
    const err = await response.json().catch(() => ({ message: "Dépôt impossible." }));
    throw new Error(err.message ?? "Dépôt impossible.");
  }
  return response.json() as Promise<ImageAsset>;
}

// URL de l'image d'un visuel (aperçu / téléchargement).
export function imageAssetFileUrl(manuscriptId: string, assetId: string): string {
  return `${API_BASE}/api/v1/manuscripts/${manuscriptId}/image-assets/${assetId}/file`;
}

// Retrait d'un visuel déposé par erreur (suppression logique ; auteur/direction).
export function deleteImageAsset(manuscriptId: string, assetId: string) {
  return request<{ removed: boolean }>(`/api/v1/manuscripts/${manuscriptId}/image-assets/${assetId}`, { method: "DELETE" });
}

export function createImageAsset(
  manuscriptId: string,
  input: { type: ImageAssetType; resolution_dpi?: number; color_mode?: string; rights_origin?: RightsOrigin },
) {
  return request<ImageAsset>(`/api/v1/manuscripts/${manuscriptId}/image-assets`, { method: "POST", body: JSON.stringify(input) });
}

export interface IsbnPoolSummary {
  id: string;
  prefix: string;
  digitWidth: number;
  available: number;
}

export function listIsbnPools() {
  return request<{ pools: IsbnPoolSummary[]; total_available: number; alert_threshold: number; low_stock: boolean }>("/api/v1/isbn-pools");
}

export function createIsbnPool(input: { prefix: string; digit_width: number; range_start: number; range_end: number }) {
  return request<IsbnPoolSummary>("/api/v1/isbn-pools", { method: "POST", body: JSON.stringify(input) });
}

export type IsbnFormat = "print" | "epub" | "pdf" | "audio";

export interface Isbn {
  id: string;
  isbn13: string;
  format: IsbnFormat;
  status: string;
}

export function listIsbns(manuscriptId: string) {
  return request<Isbn[]>(`/api/v1/manuscripts/${manuscriptId}/isbn`);
}

// Compte auteur (§14) : exemplaires dus (contrat) vs effectivement remis.
export type AuthorCopyCategory = "contractuel" | "gratuit" | "promotionnel" | "evenement" | "achete" | "autre";
export interface AuthorAccount {
  author_free_copies: number | null;
  encore_dus: number | null;
  remis_total: number;
  remis_contractuel: number;
  by_category: Record<AuthorCopyCategory, number>;
  entries: { id: string; category: AuthorCopyCategory; category_label: string; quantity: number; note: string | null; delivered_at: string }[];
}
export function getAuthorAccount(contractId: string) {
  return request<AuthorAccount>(`/api/v1/author-copies/account?contract_id=${encodeURIComponent(contractId)}`);
}
export function setAuthorFreeCopies(contractId: string, value: number | null) {
  return request<{ author_free_copies: number | null }>(`/api/v1/contracts/${contractId}/author-free-copies`, { method: "PATCH", body: JSON.stringify({ author_free_copies: value }) });
}
export function recordAuthorCopy(input: { partner_id: string; isbn_id: string; contract_id?: string; category: AuthorCopyCategory; quantity: number; from_location_id: string; note?: string }) {
  return request(`/api/v1/author-copies`, { method: "POST", body: JSON.stringify(input) });
}

// Catalogue global des ISBN (avec le titre de l'ouvrage) — sélecteur des lignes
// « livre scolaire » à facturer.
export interface IsbnCatalogueItem {
  id: string;
  isbn13: string;
  format: IsbnFormat;
  status: string;
  manuscript: { title: string; subtitle?: string | null; editorialSegment?: EditorialSegment | null } | null;
  // Prix courant HT (dernier tarif), pour pré-remplir le prix unitaire à la sélection.
  price_ht?: number | null;
}
export function listIsbnCatalogue(format?: IsbnFormat) {
  return request<IsbnCatalogueItem[]>(`/api/v1/isbns${format ? `?format=${format}` : ""}`);
}

export function assignIsbn(manuscriptId: string, format: IsbnFormat, poolId?: string) {
  return request<Isbn>(`/api/v1/manuscripts/${manuscriptId}/isbn`, {
    method: "POST",
    body: JSON.stringify({ format, pool_id: poolId }),
  });
}

// Banque des ISBN (Lot 1) : source centrale, classée par statut.
export type IsbnBankStatus = "disponible" | "attribue" | "annule";
export interface IsbnBankItem {
  id: string;
  isbn13: string;
  bank_status: IsbnBankStatus;
  status: string;
  format: IsbnFormat;
  title: string | null;
  author: string | null;
  manuscript_id: string | null;
  manuscript_number: string | null;
  assigned_at: string | null;
  assigned_by: string | null;
  observations: string | null;
  created_at: string;
}
export interface IsbnBankResponse {
  summary: { total: number; disponible: number; attribue: number; annule: number };
  items: IsbnBankItem[];
}
export function getIsbnBank(params?: { q?: string; status?: IsbnBankStatus; format?: IsbnFormat }) {
  const qs = new URLSearchParams();
  if (params?.q) qs.set("q", params.q);
  if (params?.status) qs.set("status", params.status);
  if (params?.format) qs.set("format", params.format);
  const s = qs.toString();
  return request<IsbnBankResponse>(`/api/v1/isbn-bank${s ? `?${s}` : ""}`);
}
export function cancelIsbn(isbnId: string, observations?: string) {
  return request<Isbn>(`/api/v1/isbn/${isbnId}/cancel`, { method: "POST", body: JSON.stringify({ observations }) });
}
// Import des anciens ISBN (Lot 4) : lignes lues côté client depuis un CSV.
export interface IsbnImportRow { isbn13: string; title?: string; author?: string; format?: IsbnFormat; status?: IsbnBankStatus; assigned_at?: string }
export interface IsbnImportResult { created: number; duplicates: number; errors: { line: number; isbn13: string; reason: string }[] }
export function importIsbnBank(rows: IsbnImportRow[]) {
  return request<IsbnImportResult>(`/api/v1/isbn-bank/import`, { method: "POST", body: JSON.stringify({ rows }) });
}

// Chargement de nouveaux ISBN DISPONIBLES (écran Administrateur) : liste de
// numéros neufs à valider (13 chiffres + chiffre de contrôle) et à charger.
export interface IsbnLoadResult { created: number; created_list: string[]; duplicates: number; invalid: { value: string; reason: string }[] }
export function loadIsbns(isbns: string[], format?: IsbnFormat, observations?: string) {
  return request<IsbnLoadResult>(`/api/v1/isbn-bank/load`, { method: "POST", body: JSON.stringify({ isbns, format, observations }) });
}

// Attribution par numéro (Lot 3 — parcours §9) : recherche dans la banque puis action.
export type IsbnLookupCase = "absent" | "disponible" | "attribue_libre" | "attribue_courant" | "attribue_autre" | "annule";
export interface IsbnLookupResult {
  case: IsbnLookupCase;
  isbn: { id: string; isbn13: string; format: IsbnFormat; status: string; title: string | null; author: string | null; assigned_at: string | null } | null;
  other_manuscript: { id: string; number: string; title: string } | null;
}
export function lookupIsbn(manuscriptId: string, isbn13: string) {
  return request<IsbnLookupResult>(`/api/v1/manuscripts/${manuscriptId}/isbn/lookup?isbn13=${encodeURIComponent(isbn13)}`);
}
export interface IsbnByNumberResult {
  outcome: "attributed" | "attached" | "registered_and_attributed" | "already_attached";
  isbn: Isbn;
}
export function attributeIsbnByNumber(manuscriptId: string, input: { isbn13: string; format?: IsbnFormat; observations?: string }) {
  return request<IsbnByNumberResult>(`/api/v1/manuscripts/${manuscriptId}/isbn/by-number`, { method: "POST", body: JSON.stringify(input) });
}
// Rattacher un ISBN EXISTANT (déjà paru) au manuscrit en cours (par id d'ISBN).
export function rattachExistingIsbn(manuscriptId: string, isbnId: string) {
  return request<{ outcome: string }>(`/api/v1/manuscripts/${manuscriptId}/isbn/${isbnId}/rattach`, { method: "POST" });
}

export function isbnBarcodeUrl(isbnId: string) {
  return `${API_BASE}/api/v1/isbn/${isbnId}/barcode`;
}

export interface LegalDeposit {
  id: string;
  country: string;
  depository: string;
  copiesRequired: number;
  status: string;
  depositedAt: string | null;
}

export function listLegalDeposits(manuscriptId: string) {
  return request<LegalDeposit[]>(`/api/v1/manuscripts/${manuscriptId}/legal-deposits`);
}

export function createLegalDeposit(manuscriptId: string, input: { country: string; depository: string; copies_required: number }) {
  return request<LegalDeposit>(`/api/v1/manuscripts/${manuscriptId}/legal-deposits`, { method: "POST", body: JSON.stringify(input) });
}
// Correction d'une fiche de dépôt légal déjà enregistrée (pays / organisme /
// exemplaires / statut).
export function updateLegalDeposit(id: string, input: { country?: string; depository?: string; copies_required?: number; status?: string }) {
  return request<LegalDeposit>(`/api/v1/legal-deposits/${id}`, { method: "PATCH", body: JSON.stringify(input) });
}

export type EditionType = "compte_editeur" | "compte_auteur" | "coedition" | "coproduction" | "partenariat" | "autre";
export type CommercializationStatus = "a_paraitre" | "disponible" | "epuise" | "arret_commercialisation";

export interface WorkMetadata {
  version: number;
  summary: string | null;
  weightGrams: number | null;
  themaCodes: string[];
  editionType: EditionType | null;
  pricePublic: string | null;
  pricePro: string | null;
  proDiscountPct: string | null;
  priceEditeur: string | null;
  editorDiscountPct: string | null;
  pricePromo: string | null;
  unitProductionCost: string | null;
  commercializationStatus: CommercializationStatus | null;
  isSchoolBook: boolean;
  schoolLevel: string | null;
  schoolSubject: string | null;
  schoolYear: string | null;
}

export function getWorkMetadata(manuscriptId: string) {
  return request<WorkMetadata | null>(`/api/v1/manuscripts/${manuscriptId}/metadata`);
}

export type WorkMetadataInput = Partial<{
  summary: string;
  weight_grams: number;
  thema_codes: string[];
  edition_type: EditionType | null;
  price_public: number | null;
  price_pro: number | null;
  pro_discount_pct: number | null;
  price_editeur: number | null;
  editor_discount_pct: number | null;
  price_promo: number | null;
  unit_production_cost: number | null;
  commercialization_status: CommercializationStatus | null;
  is_school_book: boolean;
  school_level: string | null;
  school_subject: string | null;
  school_year: string | null;
}>;

export function updateWorkMetadata(manuscriptId: string, input: WorkMetadataInput) {
  return request<WorkMetadata>(`/api/v1/manuscripts/${manuscriptId}/metadata`, { method: "PATCH", body: JSON.stringify(input) });
}

export function getIsbnCompleteness(manuscriptId: string) {
  return request<{ complete: boolean; missing: string[] }>(`/api/v1/manuscripts/${manuscriptId}/isbn-completeness`);
}

export interface ChecklistItem {
  id: string;
  label: string;
  isBlocking: boolean;
  notApplicable: boolean;
  checkedAt: string | null;
  observation: string | null;
}

export interface BatRecord {
  id: string;
  cycleNumber: number;
  status: "in_control" | "corrections_requested" | "awaiting_signature" | "signed" | "cancelled";
  checklist: { items: ChecklistItem[] } | null;
  anomalies: { id: string; description: string; severity: "minor" | "major" | "blocking"; resolvedAt: string | null }[];
  // Scan du BAT Final signé par l'auteur (preuve requise avant la signature).
  signedScanVersionId?: string | null;
  // Fichiers du bon à tirer (corrigeables tant que le BAT n'est pas signé).
  interiorVersionId?: string | null;
  coverVersionId?: string | null;
}

export function listBatRecords(manuscriptId: string) {
  return request<BatRecord[]>(`/api/v1/manuscripts/${manuscriptId}/bat`);
}

export function openBat(manuscriptId: string, interiorVersionId: string, coverVersionId: string) {
  return request<BatRecord>(`/api/v1/manuscripts/${manuscriptId}/bat`, {
    method: "POST",
    body: JSON.stringify({ interior_version_id: interiorVersionId, cover_version_id: coverVersionId }),
  });
}

// Corriger les fichiers du bon à tirer (intérieur et/ou couverture) tant qu'il
// n'est pas signé — en cas de fichier sélectionné par erreur.
export function updateBatFiles(batId: string, files: { interiorVersionId?: string; coverVersionId?: string }) {
  return request<BatRecord>(`/api/v1/bat/${batId}/files`, {
    method: "PATCH",
    body: JSON.stringify({ interior_version_id: files.interiorVersionId, cover_version_id: files.coverVersionId }),
  });
}

// ── Éditeur littéraire IA (« ÉCLOSION ÉDITORIAL IA ») — Lot A (DG + admin)
export interface AiEditorMessage {
  id: string;
  kind: "diagnostic" | "chat" | "coherence" | "impact" | "documentaire" | "traduction" | "fiche_lecture" | "presentation" | "lettre_auteur" | "titrologie" | "copyedit" | "bibliographie" | "typographie";
  role: "user" | "assistant";
  content: string;
  status: "pending" | "done" | "erreur";
  error_message: string | null;
  created_at: string;
  created_by: string | null;
  attachment?: { name: string; lu: boolean } | null;
}
export type RewriteMode = "fidele" | "renforce" | "alternatif";
export interface AiEditorRewrite {
  id: string;
  mode: RewriteMode;
  instruction: string | null;
  source_text: string;
  proposed_text: string;
  explanation: string | null;
  status: "pending" | "done" | "erreur" | "accepted" | "rejected";
  error_message: string | null;
  created_at: string;
  decided_at: string | null;
}
export interface AiEditorDossier {
  manuscript: { id: string; number: string; title: string; genre: string | null };
  sources: { has_manuscript_file: boolean; has_evaluation_report: boolean };
  memory: { passage_count: number };
  chapters: string[];
  messages: AiEditorMessage[];
  rewrites: AiEditorRewrite[];
}
export interface AiEditorConversation {
  manuscript_id: string;
  number: string;
  title: string;
  message_count: number;
  last_activity: string | null;
}
export function listAiEditorConversations() {
  return request<{ conversations: AiEditorConversation[] }>("/api/v1/ai-editor");
}
export function getAiEditor(manuscriptId: string) {
  return request<AiEditorDossier>(`/api/v1/ai-editor/${manuscriptId}`);
}
export function deleteAiEditorMessage(messageId: string) {
  return request<{ ok: true }>(`/api/v1/ai-editor/messages/${messageId}`, { method: "DELETE" });
}
export function diagnoseAiEditor(manuscriptId: string) {
  return request<{ message_id: string }>(`/api/v1/ai-editor/${manuscriptId}/diagnose`, { method: "POST" });
}
export async function sendAiEditorMessage(manuscriptId: string, content: string, file?: File | null) {
  if (file) {
    // Multipart : question + document joint (PDF/.docx/texte/image) que SAGE lit.
    const form = new FormData();
    if (content) form.append("content", content);
    form.append("file", file);
    const res = await fetch(`${API_BASE}/api/v1/ai-editor/${manuscriptId}/message`, { method: "POST", credentials: "include", body: form });
    if (!res.ok) throw new Error(((await res.json().catch(() => null)) as { message?: string } | null)?.message ?? `Erreur ${res.status}`);
    return res.json() as Promise<{ user_message_id: string; assistant_message_id: string }>;
  }
  return request<{ user_message_id: string; assistant_message_id: string }>(`/api/v1/ai-editor/${manuscriptId}/message`, {
    method: "POST",
    body: JSON.stringify({ content }),
  });
}
export function requestAiEditorCoherence(manuscriptId: string) {
  return request<{ message_id: string }>(`/api/v1/ai-editor/${manuscriptId}/coherence`, { method: "POST" });
}
export function requestAiEditorImpact(manuscriptId: string, change: string) {
  return request<{ user_message_id: string; assistant_message_id: string }>(`/api/v1/ai-editor/${manuscriptId}/impact`, { method: "POST", body: JSON.stringify({ change }) });
}
export function requestAiEditorDocumentaire(manuscriptId: string) {
  return request<{ message_id: string }>(`/api/v1/ai-editor/${manuscriptId}/documentaire`, { method: "POST" });
}
export function requestAiEditorTranslation(manuscriptId: string, source_text: string, target_lang: "fr" | "en") {
  return request<{ user_message_id: string; assistant_message_id: string }>(`/api/v1/ai-editor/${manuscriptId}/translate`, { method: "POST", body: JSON.stringify({ source_text, target_lang }) });
}
export function requestAiEditorRewrite(manuscriptId: string, input: { mode: RewriteMode; source_text: string; instruction?: string }) {
  return request<{ rewrite_id: string }>(`/api/v1/ai-editor/${manuscriptId}/rewrite`, { method: "POST", body: JSON.stringify(input) });
}
// URL de téléchargement Word (.docx) d'un livrable de réécriture (cookie de session).
export function aiEditorRewriteDocxUrl(rewriteId: string): string {
  return `${API_BASE}/api/v1/ai-editor/rewrites/${rewriteId}/export.docx`;
}
export function decideAiEditorRewrite(rewriteId: string, decision: "accepted" | "rejected") {
  return request<{ id: string; status: string }>(`/api/v1/ai-editor/rewrites/${rewriteId}/decision`, { method: "POST", body: JSON.stringify({ decision }) });
}
// Livrables éditoriaux (Lot F) : fiche de lecture, textes de présentation, lettre à l'auteur.
export function requestAiEditorFicheLecture(manuscriptId: string) {
  return request<{ message_id: string }>(`/api/v1/ai-editor/${manuscriptId}/fiche-lecture`, { method: "POST" });
}
export function requestAiEditorPresentation(manuscriptId: string) {
  return request<{ message_id: string }>(`/api/v1/ai-editor/${manuscriptId}/presentation`, { method: "POST" });
}
export function requestAiEditorLettreAuteur(manuscriptId: string) {
  return request<{ message_id: string }>(`/api/v1/ai-editor/${manuscriptId}/lettre-auteur`, { method: "POST" });
}
export function requestAiEditorTitrologie(manuscriptId: string) {
  return request<{ message_id: string }>(`/api/v1/ai-editor/${manuscriptId}/titrologie`, { method: "POST" });
}
// Préparation de copie & normes (Lot G).
export function requestAiEditorBibliographie(manuscriptId: string) {
  return request<{ message_id: string }>(`/api/v1/ai-editor/${manuscriptId}/bibliographie`, { method: "POST" });
}
export function requestAiEditorTypographie(manuscriptId: string) {
  return request<{ message_id: string }>(`/api/v1/ai-editor/${manuscriptId}/typographie`, { method: "POST" });
}
export function requestAiEditorCopyedit(manuscriptId: string, input: { chapter?: string; source_text?: string }) {
  return request<{ user_message_id: string; assistant_message_id: string }>(`/api/v1/ai-editor/${manuscriptId}/copyedit`, { method: "POST", body: JSON.stringify(input) });
}
// Journal éditorial : historique lisible de toutes les interventions de SAGE.
export interface AiEditorJournalEvent {
  at: string;
  kind: string;
  label: string;
  actor: string | null;
  status: string | null;
  detail: string | null;
}
export function getAiEditorJournal(manuscriptId: string) {
  return request<{ events: AiEditorJournalEvent[] }>(`/api/v1/ai-editor/${manuscriptId}/journal`);
}

// ── Espace de dialogue privé DG ↔ SAGE (« Échanger avec SAGE ») ──────────────
export interface SageConversation {
  id: string;
  title: string;
  created_at: string;
  updated_at: string;
  message_count: number;
}
export interface SageAttachment {
  kind: string;
  // Document restitué par SAGE (téléchargeable).
  version_id?: string;
  label?: string;
  manuscript?: string;
  download_path?: string;
  // Fichier joint par le DG (kind === "upload").
  name?: string;
  mime?: string;
  size?: number;
  lu?: boolean;
  note?: string | null;
}
export interface SageMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  status: "pending" | "done" | "erreur";
  error_message: string | null;
  attachments: SageAttachment[] | null;
  created_at: string;
}
// URL absolue de téléchargement d'un document proposé par SAGE (cookie de session).
export function sageAttachmentUrl(downloadPath: string): string {
  return `${API_BASE}${downloadPath}`;
}
// URL de téléchargement Word (.docx) d'un message de SAGE (document rédigé).
export function sageMessageDocxUrl(conversationId: string, messageId: string): string {
  return `${API_BASE}/api/v1/sage/conversations/${conversationId}/messages/${messageId}/export.docx`;
}
export interface SageDossier {
  id: string;
  title: string;
  messages: SageMessage[];
}
export function listSageConversations() {
  return request<{ conversations: SageConversation[] }>("/api/v1/sage/conversations");
}
export function getSageConversation(id: string) {
  return request<SageDossier>(`/api/v1/sage/conversations/${id}`);
}
export function createSageConversation(input?: { title?: string; content?: string }) {
  return request<{ id: string; title: string; assistant_message_id: string | null }>("/api/v1/sage/conversations", { method: "POST", body: JSON.stringify(input ?? {}) });
}
export async function sendSageMessage(id: string, content: string, file?: File | null) {
  if (file) {
    const form = new FormData();
    form.append("content", content);
    form.append("file", file);
    const response = await fetch(`${API_BASE}/api/v1/sage/conversations/${id}/messages`, { method: "POST", credentials: "include", body: form });
    if (!response.ok) throw new Error((await response.json().catch(() => null))?.message ?? "Envoi impossible.");
    return (await response.json()) as { user_message_id: string; assistant_message_id: string };
  }
  return request<{ user_message_id: string; assistant_message_id: string }>(`/api/v1/sage/conversations/${id}/messages`, { method: "POST", body: JSON.stringify({ content }) });
}
export function renameSageConversation(id: string, title: string) {
  return request<{ id: string; title: string }>(`/api/v1/sage/conversations/${id}`, { method: "PATCH", body: JSON.stringify({ title }) });
}
export function archiveSageConversation(id: string) {
  return request<{ ok: true }>(`/api/v1/sage/conversations/${id}`, { method: "DELETE" });
}
// Mémoire institutionnelle & éditoriale validée (connaissances de la maison).
export type SageKnowledgeCategory = "institution" | "editorial" | "procedure" | "collection" | "decision" | "autre";
export interface SageKnowledge {
  id: string;
  category: SageKnowledgeCategory;
  title: string;
  content: string;
  status: string;
  source: string;
  rationale: string | null;
  created_at: string;
  updated_at: string;
}
export interface SageLearningRun {
  id: string;
  status: "pending" | "done" | "erreur";
  summary: string;
  proposal_count: number;
  error_message: string | null;
  created_at: string;
}
export function listSageKnowledge() {
  return request<{ entries: SageKnowledge[] }>("/api/v1/sage/knowledge");
}
export function createSageKnowledge(input: { category: SageKnowledgeCategory; title: string; content: string }) {
  return request<{ id: string }>("/api/v1/sage/knowledge", { method: "POST", body: JSON.stringify(input) });
}
export function updateSageKnowledge(id: string, input: Partial<{ category: SageKnowledgeCategory; title: string; content: string }>) {
  return request<{ id: string }>(`/api/v1/sage/knowledge/${id}`, { method: "PATCH", body: JSON.stringify(input) });
}
export function deleteSageKnowledge(id: string) {
  return request<{ ok: true }>(`/api/v1/sage/knowledge/${id}`, { method: "DELETE" });
}
export function validateSageKnowledge(id: string) {
  return request<{ id: string; status: string }>(`/api/v1/sage/knowledge/${id}/validate`, { method: "POST" });
}
export function analyzeSageLearning() {
  return request<{ run_id: string }>("/api/v1/sage/learning/analyze", { method: "POST" });
}
export function getSageLearningLatest() {
  return request<{ run: SageLearningRun | null }>("/api/v1/sage/learning/latest");
}
// Audit INTERNE du catalogue Éclospace (lecture seule, déterministe).
export type CatalogueAuditCategory = "urgentes" | "editoriales" | "commerciales" | "presentation" | "a_confirmer";
export type CatalogueAuditPriority = "urgent" | "important" | "mineur";
export interface CatalogueAuditFinding {
  category: CatalogueAuditCategory;
  priority: CatalogueAuditPriority;
  manuscript_id: string;
  manuscript_ref: string;
  manuscript_title: string;
  field: string;
  current: string;
  suggestion: string;
  reason: string;
}
export interface CatalogueAudit {
  generated_at: string;
  total_manuscripts: number;
  counts: Record<CatalogueAuditCategory, number>;
  findings: CatalogueAuditFinding[];
  note: string;
}
export function getCatalogueAudit() {
  return request<CatalogueAudit>("/api/v1/sage/catalogue-audit");
}

export function toggleChecklistItem(itemId: string, checked: boolean) {
  return request<ChecklistItem>(`/api/v1/checklist-items/${itemId}`, { method: "PATCH", body: JSON.stringify({ checked }) });
}

export function addBatAnomaly(batId: string, description: string, severity: "minor" | "major" | "blocking") {
  return request(`/api/v1/bat/${batId}/anomalies`, { method: "POST", body: JSON.stringify({ description, severity }) });
}

export function updateBatStatus(batId: string, status: "corrections_requested" | "awaiting_signature") {
  return request<BatRecord>(`/api/v1/bat/${batId}/status`, { method: "PATCH", body: JSON.stringify({ status }) });
}

export function signBat(batId: string, authorApproval?: boolean) {
  return request(`/api/v1/bat/${batId}/sign`, { method: "POST", body: JSON.stringify({ author_approval: authorApproval ?? false }) });
}

// Dépôt du scan du BAT Final signé par l'auteur (preuve) + lien de consultation.
export async function uploadBatSignedScan(batId: string, file: File) {
  const form = new FormData();
  form.append("file", file);
  const response = await fetch(`${API_BASE}/api/v1/bat/${batId}/signed-scan`, { method: "POST", credentials: "include", body: form });
  if (!response.ok) throw new Error((await response.json().catch(() => ({}))).message ?? "Dépôt du scan impossible.");
  return response.json() as Promise<{ ok: true; version_id: string }>;
}
export function batSignedScanUrl(batId: string): string {
  return `${API_BASE}/api/v1/bat/${batId}/signed-scan`;
}

export interface Printer {
  id: string;
  specialties: string[];
  paymentTerms?: string | null;
  partner: {
    id: string; firstName: string; lastName: string;
    city?: string | null; phone?: string | null; email?: string | null;
    niu?: string | null; rccm?: string | null; bankAccount?: string | null;
  };
}

export function listPrinters() {
  return request<Printer[]>("/api/v1/printers");
}

// Ajout rapide d'un imprimeur (carnet), depuis la rubrique Impression de la fiche.
export function createPrinterQuick(body: { name: string; city?: string; phone?: string; email?: string; niu?: string; rccm?: string; bank_account?: string; specialties?: string[]; payment_terms?: string }) {
  return request<Printer>("/api/v1/printers/quick", { method: "POST", body: JSON.stringify(body) });
}

export interface DesignationLine { label: string; amount: number }
export interface PrintQuote {
  id: string;
  status: "requested" | "received" | "selected" | "declined";
  quantities: number[];
  amounts: Record<string, number> | null;
  // Détail du devis par tirage : { "500": [{ label, amount }, …] }.
  designations?: Record<string, DesignationLine[]> | null;
  selectedQuantity?: number | null;
  leadTimeDays: number | null;
  printer: { id: string; partner: { firstName: string; lastName: string } };
}

export function listPrintQuotes(manuscriptId: string) {
  return request<{ quotes: PrintQuote[]; comparison: { quote_id: string; unit_costs: Record<string, number> }[] }>(
    `/api/v1/manuscripts/${manuscriptId}/print-quotes`,
  );
}

export function requestPrintQuote(manuscriptId: string, printerId: string, quantities: number[]) {
  return request<PrintQuote>(`/api/v1/manuscripts/${manuscriptId}/print-quotes`, {
    method: "POST",
    body: JSON.stringify({ printer_id: printerId, quantities }),
  });
}

export function recordPrintQuoteAmounts(
  quoteId: string,
  amounts: Record<string, number>,
  leadTimeDays?: number,
  designations?: Record<string, DesignationLine[]>,
) {
  return request<PrintQuote>(`/api/v1/print-quotes/${quoteId}`, {
    method: "PATCH",
    body: JSON.stringify({ amounts, lead_time_days: leadTimeDays, designations }),
  });
}

export function selectPrintQuote(quoteId: string, selectionMotive: string, chosenQuantity: number) {
  return request<PrintQuote>(`/api/v1/print-quotes/${quoteId}/select`, {
    method: "POST",
    body: JSON.stringify({ selection_motive: selectionMotive, chosen_quantity: chosenQuantity }),
  });
}

// Suppression (logique) d'un devis en double / erroné, tant qu'aucun bon de
// commande n'en a découlé.
export function deletePrintQuote(quoteId: string) {
  return request<{ ok: boolean }>(`/api/v1/print-quotes/${quoteId}`, { method: "DELETE" });
}

// Modification d'un bon de commande au brouillon (aperçu + modifier) : date et
// lieu de livraison, tolérance de quantité, consignes à l'imprimeur.
export function updatePurchaseOrder(id: string, input: {
  delivery_due?: string | null;
  delivery_location_id?: string | null;
  quantity_tolerance_pct?: number | null;
  printer_instructions?: string | null;
  printer_id?: string;
}) {
  return request<PurchaseOrder>(`/api/v1/purchase-orders/${id}`, { method: "PATCH", body: JSON.stringify(input) });
}

export type QcVerdict = "conform" | "with_reserves" | "non_conform";

export interface GoodsReceiptClaim {
  id: string;
  description: string;
  resolution?: string | null;
  createdAt: string;
}

export interface QcChecklistEntry {
  code: string;
  ok: boolean;
  note?: string;
}

export interface GoodsReceipt {
  id: string;
  quantityReceived: number;
  variance: number;
  receivedAt: string;
  qcVerdict?: QcVerdict | null;
  qcChecklist?: QcChecklistEntry[] | null;
  qcComment?: string | null;
  quantityConform?: number | null;
  stockEnteredAt?: string | null;
  authorHandoverAt?: string | null;
  claims?: GoodsReceiptClaim[];
}

export interface QcChecklistItem {
  code: string;
  label: string;
}

export interface PurchaseOrder {
  id: string;
  poNumber: string;
  status: string;
  amount: string;
  orderedQuantity: number;
  currency?: string;
  deliveryDue?: string | null;
  deliveryLocationId?: string | null;
  quantityTolerancePct?: string | null;
  printer?: { id?: string; partner: {
    firstName: string; lastName: string;
    city?: string | null; phone?: string | null; email?: string | null;
    niu?: string | null; rccm?: string | null; bankAccount?: string | null;
  } };
  // Fiche technique (productionSpecs) + références (ISBN, auteur) RÉCUPÉRÉES
  // automatiquement de la Maquette / de la fiche de l'ouvrage.
  quote?: { manuscript?: {
    title: string; manuscriptNumber: string; productionSpecs?: ProductionSpecs | null;
    isbns?: { isbn13: string }[];
    workContributors?: { partner: { firstName: string; lastName: string; penName: string | null } }[];
  } | null };
  deliveryLocation?: { label: string } | null;
  printerInstructions?: string | null;
  establishedByName?: string | null;
  establishedByFunction?: string | null;
  // Désignations détaillées reportées du devis (une ligne par prestation).
  // Vide → ligne unique « Impression — <ouvrage> » dans le rendu.
  lineItems?: DesignationLine[] | null;
  goodsReceipts?: GoodsReceipt[];
}

// Libellé lisible de la fonction qui a établi le bon.
export const BON_FUNCTION_LABELS: Record<string, string> = {
  impression: "Responsable Impression",
  stock: "Responsable Stock & magasin",
  daf: "DAF",
  direction: "Direction générale",
};

// Références + fiche technique + consignes d'un bon de commande, prêtes à être
// rendues (aperçu HTML comme PDF). Source UNIQUE pour éviter toute divergence.
export function purchaseOrderExtras(po: PurchaseOrder): { author: string | null; isbn: string | null; specRows: [string, string][]; instructions: string | null; establishedBy: string | null } {
  const ms = po.quote?.manuscript;
  const contrib = ms?.workContributors?.[0]?.partner;
  const author = contrib ? (contrib.penName?.trim() || `${contrib.firstName} ${contrib.lastName}`.trim() || null) : null;
  const isbn = ms?.isbns?.[0]?.isbn13 ?? null;
  const s = ms?.productionSpecs ?? null;
  const specRows: [string, string][] = [];
  const add = (l: string, v: string | number | null | undefined, suf = "") => { if (v !== null && v !== undefined && String(v).trim() !== "") specRows.push([l, `${v}${suf}`]); };
  if (s) {
    add("Format", s.trimFormat);
    add("Pages", s.finalPages);
    add("Papier intérieur", [s.paperInterior, s.paperInteriorGsm ? `${s.paperInteriorGsm} g/m²` : ""].filter(Boolean).join(" · ") || null);
    add("Papier couverture", s.paperCover);
    add("Reliure", s.binding);
    add("Finition / pelliculage", s.lamination);
    add("Dos", s.spineWidthMm ? `${s.spineWidthMm} mm` : null);
  }
  const fn = po.establishedByFunction ? (BON_FUNCTION_LABELS[po.establishedByFunction] ?? po.establishedByFunction) : null;
  const name = (po.establishedByName ?? "").trim() || null;
  const establishedBy = name ? (fn ? `${name} (${fn})` : name) : null;
  return { author, isbn, specRows, instructions: (po.printerInstructions ?? "").trim() || null, establishedBy };
}

export function createPurchaseOrder(quoteId: string, input: { delivery_due?: string; delivery_location_id?: string; quantity_tolerance_pct?: number; printer_instructions?: string; established_by_function?: string }) {
  return request<PurchaseOrder>(`/api/v1/print-quotes/${quoteId}/purchase-order`, { method: "POST", body: JSON.stringify(input) });
}

export function updatePurchaseOrderInstructions(poId: string, text: string) {
  return request<PurchaseOrder>(`/api/v1/purchase-orders/${poId}/instructions`, { method: "PATCH", body: JSON.stringify({ printer_instructions: text }) });
}

export function listPurchaseOrders(manuscriptId: string) {
  return request<PurchaseOrder[]>(`/api/v1/manuscripts/${manuscriptId}/purchase-orders`);
}

export function updatePurchaseOrderStatus(poId: string, status: string) {
  return request<PurchaseOrder>(`/api/v1/purchase-orders/${poId}/status`, { method: "PATCH", body: JSON.stringify({ status }) });
}

export function recordGoodsReceipt(poId: string, quantityReceived: number, allowRegularization?: boolean) {
  return request<{ id: string; variance: number; within_tolerance: boolean; cumulative_received: number; remaining_after: number }>(`/api/v1/purchase-orders/${poId}/goods-receipts`, {
    method: "POST",
    body: JSON.stringify({ quantity_received: quantityReceived, allow_regularization: allowRegularization }),
  });
}

// Réceptions DIRECTES (sans bon de commande, D-061) : pour un ouvrage déjà paru
// / importé sans passer par l'impression. Même suite réception → contrôle qualité
// → entrée en stock.
export function listDirectGoodsReceipts(manuscriptId: string) {
  return request<GoodsReceipt[]>(`/api/v1/manuscripts/${manuscriptId}/goods-receipts`);
}
export function recordDirectGoodsReceipt(manuscriptId: string, quantityReceived: number) {
  return request<{ id: string }>(`/api/v1/manuscripts/${manuscriptId}/goods-receipts`, {
    method: "POST",
    body: JSON.stringify({ quantity_received: quantityReceived }),
  });
}

// Contrôle qualité des exemplaires reçus (Ch. 14 §14.7).
export function listQcChecklistItems() {
  return request<{ items: QcChecklistItem[] }>(`/api/v1/qc-checklist-items`);
}

export function setGoodsReceiptQc(receiptId: string, input: { verdict: QcVerdict; checklist?: QcChecklistEntry[]; comment?: string; quantity_conform?: number }) {
  return request<GoodsReceipt>(`/api/v1/goods-receipts/${receiptId}/qc`, { method: "PATCH", body: JSON.stringify(input) });
}

// Entrée en stock des exemplaires CONFORMES d'une réception (D-056). Seul le
// conforme alimente le stock commercial ; le non-conforme reste isolé.
export function enterGoodsReceiptStock(receiptId: string, locationId?: string) {
  return request<{ id: string; quantity_entered: number }>(`/api/v1/goods-receipts/${receiptId}/stock-entry`, {
    method: "POST",
    body: JSON.stringify(locationId ? { location_id: locationId } : {}),
  });
}

// Remise des exemplaires conformes à l'auteur (compte d'auteur, D-064) :
// alternative à l'entrée en stock.
export function recordAuthorHandover(receiptId: string) {
  return request<{ id: string; author_handover_quantity: number }>(`/api/v1/goods-receipts/${receiptId}/author-handover`, {
    method: "POST",
    body: JSON.stringify({}),
  });
}

// Modèle économique effectif de l'ouvrage (D-064) — sélection à la réception.
export function setManuscriptEconomicModel(manuscriptId: string, economicModel: "compte_editeur" | "compte_auteur" | "compte_demi" | "autre") {
  return request<{ economic_model: string; changed?: boolean }>(`/api/v1/manuscripts/${manuscriptId}/economic-model`, {
    method: "PATCH",
    body: JSON.stringify({ economic_model: economicModel }),
  });
}

export function correctGoodsReceipt(receiptId: string, quantityReceived: number) {
  return request<GoodsReceipt>(`/api/v1/goods-receipts/${receiptId}`, {
    method: "PATCH",
    body: JSON.stringify({ quantity_received: quantityReceived }),
  });
}

export function createGoodsReceiptClaim(receiptId: string, description: string) {
  return request<GoodsReceiptClaim>(`/api/v1/goods-receipts/${receiptId}/claims`, {
    method: "POST",
    body: JSON.stringify({ description }),
  });
}

// --- Lot 4 : Stock et magasin (Ch. 16), Commercial (Ch. 17) ---

export interface IsbnRef {
  id: string;
  isbn13: string;
  format: IsbnFormat;
  manuscript: { title: string } | null;
  author?: string | null;
}

export function listIsbnRefs(format?: IsbnFormat) {
  const query = format ? `?format=${format}` : "";
  return request<IsbnRef[]>(`/api/v1/isbns${query}`);
}

// --- Pièces du pôle Stock & magasin (documents imprimables) ---

export interface BookReceiptLine {
  id?: string;
  isbn_id?: string | null;
  title: string;
  author?: string | null;
  qty_ordered?: number | null;
  qty_received?: number | null;
  qty_good?: number | null;
  qty_damaged?: number | null;
}
export interface BookReceiptVoucher {
  id: string;
  number: string;
  receivedAt: string;
  supplier: string | null;
  orderNumber: string | null;
  deliveryNote: string | null;
  carrier: string | null;
  receivedByName: string | null;
  receivedByRole: string | null;
  remarks: string | null;
  lines: {
    id: string;
    isbnId: string | null;
    title: string;
    author: string | null;
    qtyOrdered: number | null;
    qtyReceived: number | null;
    qtyGood: number | null;
    qtyDamaged: number | null;
  }[];
  createdAt: string;
}
export interface BookReceiptInput {
  received_at: string;
  supplier?: string | null;
  order_number?: string | null;
  delivery_note?: string | null;
  carrier?: string | null;
  received_by_name?: string | null;
  received_by_role?: string | null;
  remarks?: string | null;
  lines: BookReceiptLine[];
}
export function listBookReceipts() {
  return request<BookReceiptVoucher[]>(`/api/v1/book-receipts`);
}
export function createBookReceipt(input: BookReceiptInput) {
  return request<BookReceiptVoucher>(`/api/v1/book-receipts`, { method: "POST", body: JSON.stringify(input) });
}
export function updateBookReceipt(id: string, input: BookReceiptInput) {
  return request<BookReceiptVoucher>(`/api/v1/book-receipts/${id}`, { method: "PUT", body: JSON.stringify(input) });
}
export function deleteBookReceipt(id: string) {
  return request<{ ok: true }>(`/api/v1/book-receipts/${id}`, { method: "DELETE" });
}

// --- Bon de commande (fournisseur / imprimeur) — pièce du pôle Stock & magasin ---
export interface PurchaseOrderVoucherLineInput {
  isbn_id?: string | null;
  designation: string;
  specs?: string | null;
  quantity: number;
  unit_price_ht: number;
}
export interface PurchaseOrderVoucher {
  id: string;
  number: string;
  orderedAt: string;
  supplier: string;
  supplierAddress: string | null;
  supplierContact: string | null;
  supplierTaxId: string | null;
  supplierRegistration: string | null;
  supplierBankAccount: string | null;
  quoteRef: string | null;
  deliveryPlace: string | null;
  deliveryDue: string | null;
  paymentTerms: string | null;
  currency: string;
  taxRate: string;
  issuedByName: string | null;
  issuedByRole: string | null;
  notes: string | null;
  lines: {
    id: string; isbnId: string | null; designation: string; specs: string | null; quantity: number; unitPriceHt: string; position: number;
    // Fichier final « bon pour impression » (BAT signé) de l'ouvrage, s'il existe.
    print_master?: { ready: boolean; signed_at: string | null; has_interior: boolean; has_cover: boolean } | null;
  }[];
  createdAt: string;
}
// URL de téléchargement du fichier final (intérieur / couverture) d'une ligne.
export function poVoucherPrintFileUrl(voucherId: string, lineId: string, which: "interior" | "cover"): string {
  return `${API_BASE}/api/v1/purchase-order-vouchers/${voucherId}/lines/${lineId}/print-file/${which}`;
}
export interface PurchaseOrderVoucherInput {
  ordered_at: string;
  supplier: string;
  supplier_address?: string | null;
  supplier_contact?: string | null;
  supplier_tax_id?: string | null;
  supplier_registration?: string | null;
  supplier_bank_account?: string | null;
  quote_ref?: string | null;
  delivery_place?: string | null;
  delivery_due?: string | null;
  payment_terms?: string | null;
  currency?: string;
  tax_rate?: number;
  issued_by_name?: string | null;
  issued_by_role?: string | null;
  notes?: string | null;
  lines: PurchaseOrderVoucherLineInput[];
}
export function listPurchaseOrderVouchers() {
  return request<PurchaseOrderVoucher[]>(`/api/v1/purchase-order-vouchers`);
}
export function createPurchaseOrderVoucher(input: PurchaseOrderVoucherInput) {
  return request<PurchaseOrderVoucher>(`/api/v1/purchase-order-vouchers`, { method: "POST", body: JSON.stringify(input) });
}
export function updatePurchaseOrderVoucher(id: string, input: PurchaseOrderVoucherInput) {
  return request<PurchaseOrderVoucher>(`/api/v1/purchase-order-vouchers/${id}`, { method: "PUT", body: JSON.stringify(input) });
}
export function deletePurchaseOrderVoucher(id: string) {
  return request<{ ok: true }>(`/api/v1/purchase-order-vouchers/${id}`, { method: "DELETE" });
}

export type AuthorWithdrawalMotive = "contractuel" | "achat_remise" | "restitution_stock" | "autre";
export interface AuthorWithdrawalVoucher {
  id: string;
  number: string;
  issuedAt: string;
  place: string | null;
  authorName: string;
  authorAddress: string | null;
  authorPhone: string | null;
  authorEmail: string | null;
  workTitle: string;
  isbnId: string | null;
  quantity: number;
  motive: AuthorWithdrawalMotive;
  motiveOther: string | null;
  createdAt: string;
}
export interface AuthorWithdrawalInput {
  issued_at: string;
  place?: string | null;
  author_name: string;
  author_address?: string | null;
  author_phone?: string | null;
  author_email?: string | null;
  work_title: string;
  isbn_id?: string | null;
  quantity: number;
  motive: AuthorWithdrawalMotive;
  motive_other?: string | null;
}
export function listAuthorWithdrawals() {
  return request<AuthorWithdrawalVoucher[]>(`/api/v1/author-withdrawals`);
}
export function createAuthorWithdrawal(input: AuthorWithdrawalInput) {
  return request<AuthorWithdrawalVoucher>(`/api/v1/author-withdrawals`, { method: "POST", body: JSON.stringify(input) });
}
export function updateAuthorWithdrawal(id: string, input: AuthorWithdrawalInput) {
  return request<AuthorWithdrawalVoucher>(`/api/v1/author-withdrawals/${id}`, { method: "PUT", body: JSON.stringify(input) });
}
export function deleteAuthorWithdrawal(id: string) {
  return request<{ ok: true }>(`/api/v1/author-withdrawals/${id}`, { method: "DELETE" });
}

export type StockLocationType = "entrepot" | "depot" | "depot_vente" | "emplacement" | "stock_commercial";

export interface StockLocation {
  id: string;
  type: StockLocationType;
  label: string;
}

export function listStockLocations() {
  return request<StockLocation[]>("/api/v1/stock-locations");
}

// Réception directe du magasinier (entrée complémentaire) + demande de fiche (Cas B).
export type ReceptionProvenance = "fournisseur" | "don" | "regularisation" | "autre";
export function createStockReception(input: { isbn_id: string; location_id: string; quantity: number; provenance: ReceptionProvenance; received_at?: string; observations?: string }) {
  return request<{ id: string }>("/api/v1/stock/receptions", { method: "POST", body: JSON.stringify(input) });
}
export interface StockFicheRequest {
  id: string;
  status: "pending" | "fulfilled" | "rejected";
  title: string;
  author_name: string | null;
  isbn: string | null;
  collection: string | null;
  format: string | null;
  provenance: string | null;
  quantity: number;
  location: string | null;
  observations: string | null;
  requested_by: string | null;
  resolved_by: string | null;
  manuscript_id: string | null;
  reject_reason: string | null;
  created_at: string;
  resolved_at: string | null;
}
export function listStockFicheRequests(status?: "pending" | "fulfilled" | "rejected") {
  return request<{ requests: StockFicheRequest[] }>(`/api/v1/stock/fiche-requests${status ? `?status=${status}` : ""}`);
}
export function createStockFicheRequest(input: { title: string; author_name?: string; isbn?: string; collection?: string; format?: string; provenance?: string; quantity?: number; location_id?: string; observations?: string }) {
  return request<{ id: string }>("/api/v1/stock/fiche-requests", { method: "POST", body: JSON.stringify(input) });
}
export function fulfillStockFicheRequest(id: string, input: { isbn_id: string; location_id: string }) {
  return request<{ ok: true }>(`/api/v1/stock/fiche-requests/${id}/fulfill`, { method: "POST", body: JSON.stringify(input) });
}
export function rejectStockFicheRequest(id: string, reason: string) {
  return request<{ ok: true }>(`/api/v1/stock/fiche-requests/${id}/reject`, { method: "POST", body: JSON.stringify({ reason }) });
}

export function createStockLocation(input: { type: StockLocationType; label: string; parent_id?: string; customer_id?: string }) {
  return request<StockLocation>("/api/v1/stock-locations", { method: "POST", body: JSON.stringify(input) });
}

export type StockItemCondition = "vendable" | "declasse";

export interface StockItem {
  id: string;
  isbnId: string;
  locationId: string;
  printRun: number;
  condition: StockItemCondition;
  quantityPhysical: number;
  quantityReserved: number;
  quantityAvailable: number;
  alertThreshold: number | null;
  outOfStockThreshold: number;
  isbn: { isbn13: string };
  location: { label: string };
}

export function listStockItems(filters?: { isbn_id?: string; location_id?: string }) {
  const params = new URLSearchParams();
  if (filters?.isbn_id) params.set("isbn_id", filters.isbn_id);
  if (filters?.location_id) params.set("location_id", filters.location_id);
  const query = params.toString() ? `?${params.toString()}` : "";
  return request<StockItem[]>(`/api/v1/stock-items${query}`);
}

export function listStockAlerts() {
  return request<(StockItem & { severity: "alerte" | "rupture" })[]>("/api/v1/stock-alerts");
}

// Stock consolidé « toutes zones » — stock réel total par ouvrage (vendable vs
// déclassé), avec le détail par lieu.
export interface StockConsolidatedLocation {
  location_id: string;
  location_label: string;
  vendable: number;
  declasse: number;
  perdu: number;
  detruit: number;
}
export interface StockConsolidatedRow {
  isbn_id: string;
  isbn13: string;
  title: string | null;
  author: string | null;
  vendable: number;
  declasse: number;
  perdu: number;
  detruit: number;
  total: number;
  initial_loaded: number;
  by_location: StockConsolidatedLocation[];
}
export interface StockConsolidated {
  rows: StockConsolidatedRow[];
  totals: { vendable: number; declasse: number; perdu: number; detruit: number; total: number };
}
export function getStockConsolidated() {
  return request<StockConsolidated>("/api/v1/stock-consolidated");
}

// Stock d'un ouvrage (par manuscrit) — agrégé par ISBN et par lieu.
export interface ManuscriptStockIsbn {
  isbn_id: string;
  isbn13: string;
  format: string;
  vendable: number;
  declasse: number;
  total: number;
  by_location: { location_id: string; location_label: string; vendable: number; declasse: number }[];
}
export interface ManuscriptStock {
  has_isbn: boolean;
  isbns: ManuscriptStockIsbn[];
}
export function getManuscriptStock(manuscriptId: string) {
  return request<ManuscriptStock>(`/api/v1/manuscripts/${manuscriptId}/stock`);
}

// Rapprochement automatique « titre + quantité » ↔ ouvrages existants.
export interface StockMatchResult {
  label: string;
  quantity: number;
  damaged: number;
  isbn_id: string | null;
  isbn13: string | null;
  matched_title: string | null;
  score: number;
}
export function matchStockInitial(lines: { label: string; quantity: number; damaged?: number }[]) {
  return request<{ results: StockMatchResult[] }>("/api/v1/stock-initial/match", { method: "POST", body: JSON.stringify({ lines }) });
}

// ── Inventaire physique (Ch. 16 §16.8) — campagnes, comptage, écarts ──────────
export type InventoryType = "full" | "rotating";
export type InventoryStatus = "open" | "closed";
export interface InventorySummary {
  id: string;
  type: InventoryType;
  blind: boolean;
  status: InventoryStatus;
  location_label: string | null;
  opened_at: string;
  closed_at: string | null;
  total_lines: number;
  counted_lines: number;
  variance_lines: number;
  damaged_lines: number;
  recount_lines: number;
  pending_adjust: number;
}
export interface InventoryLine {
  id: string;
  isbnId: string;
  title: string | null;
  isbn13: string;
  theoreticalQty?: number; // masqué à l'aveugle tant que non compté
  countedQty: number | null;
  countedDamaged: number | null;
  variance: number | null;
  recountRequired: boolean;
  adjustmentMovementId: string | null;
}
export interface InventoryDetail {
  id: string;
  type: InventoryType;
  blind: boolean;
  status: InventoryStatus;
  location_label: string | null;
  opened_at: string;
  closed_at: string | null;
  lines: InventoryLine[];
}
export function listInventories() {
  return request<InventorySummary[]>("/api/v1/inventories");
}
export function getInventory(id: string) {
  return request<InventoryDetail>(`/api/v1/inventories/${id}`);
}
export function createInventory(input: { location_id: string; type: InventoryType; blind: boolean }) {
  return request<InventoryDetail>("/api/v1/inventories", { method: "POST", body: JSON.stringify(input) });
}
export function countInventoryLine(lineId: string, countedQty: number, countedDamaged = 0) {
  return request<InventoryLine>(`/api/v1/inventory-lines/${lineId}`, { method: "PATCH", body: JSON.stringify({ counted_qty: countedQty, counted_damaged: countedDamaged }) });
}
export function adjustInventoryLine(lineId: string) {
  return request<InventoryLine>(`/api/v1/inventory-lines/${lineId}/adjust`, { method: "POST" });
}
export function closeInventory(id: string) {
  return request<{ id: string; status: InventoryStatus; closed_at: string | null }>(`/api/v1/inventories/${id}/close`, { method: "PATCH" });
}

export type StockMovementType =
  | "production_in"
  | "supplier_in"
  | "sale_out"
  | "consignment_out"
  | "consignment_return"
  | "customer_return"
  | "commercial_return"
  | "transfer"
  | "press_copy"
  | "author_copy"
  | "promotional_out"
  | "institutional_out"
  | "event_out"
  | "free_out"
  | "event_return"
  | "promotional_return"
  | "other_return"
  | "loss"
  | "damage"
  | "destruction"
  | "pulping"
  | "inventory_adjustment";

export function createStockMovement(input: {
  type: StockMovementType;
  isbn_id: string;
  print_run?: number;
  from_location_id?: string;
  to_location_id?: string;
  quantity: number;
  reason: string;
  beneficiary?: string;
  condition?: "vendable" | "declasse";
}) {
  return request<{ id: string }>(`/api/v1/stock-movements`, { method: "POST", body: JSON.stringify(input) });
}

export type StockMovementStatus = "pending" | "in_transit" | "completed" | "cancelled";
export interface StockMovement {
  id: string;
  type: StockMovementType;
  isbnId: string;
  isbn13: string | null;
  printRun: number;
  quantity: number;
  reason: string | null;
  beneficiary: string | null;
  condition: "vendable" | "declasse";
  status: StockMovementStatus;
  from_location_label: string | null;
  to_location_label: string | null;
  referenceType: string | null;
  movedAt: string;
  moved_by_name: string | null;
  cancelledAt: string | null;
  cancelled_by_name: string | null;
  cancelReason: string | null;
  has_justification: boolean;
  editable: boolean;
}

export function listStockMovements(isbnId?: string) {
  const qs = isbnId ? `?isbn_id=${encodeURIComponent(isbnId)}` : "";
  return request<StockMovement[]>(`/api/v1/stock-movements${qs}`);
}

// Justificatif d'un mouvement (photo / PV / constat).
export async function uploadStockMovementJustification(movementId: string, file: File) {
  const form = new FormData();
  form.append("file", file);
  return request<{ id: string; version_id: string; has_justification: boolean }>(`/api/v1/stock-movements/${movementId}/justification`, { method: "POST", body: form });
}
export function stockMovementJustificationUrl(movementId: string) {
  return `/api/v1/stock-movements/${movementId}/justification`;
}

// Tableau de bord du stock.
export interface StockDashboard {
  stock_total: number;
  low_stock_count: number;
  replenishments_in_progress: number;
  entries_month: number;
  exits_month: number;
  destroyed_damaged_month: number;
  offered_month: number;
  inventory_variances_month: number;
  month: string;
}
export function getStockDashboard() {
  return request<StockDashboard>(`/api/v1/stock-dashboard`);
}

// Fluctuation par catégorie (entrées / sorties par type de mouvement).
export interface StockFluctuation {
  from: string | null;
  to: string | null;
  entries: { type: StockMovementType; quantity: number }[];
  exits: { type: StockMovementType; quantity: number }[];
  total_in: number;
  total_out: number;
}
export function getStockFluctuation(params?: { from?: string; to?: string; isbn_id?: string; location_id?: string }) {
  const qs = new URLSearchParams();
  if (params?.from) qs.set("from", params.from);
  if (params?.to) qs.set("to", params.to);
  if (params?.isbn_id) qs.set("isbn_id", params.isbn_id);
  if (params?.location_id) qs.set("location_id", params.location_id);
  const s = qs.toString();
  return request<StockFluctuation>(`/api/v1/stock-fluctuation${s ? `?${s}` : ""}`);
}

// Fluctuation par ouvrage : initial + entrées − sorties ± ajustements = disponible.
export interface StockBookFluctuation {
  isbn_id: string;
  isbn13: string;
  title: string | null;
  author: string | null;
  initial: number;
  entries: number;
  exits: number;
  adjustments: number;
  available: number;
  threshold: number;
  out_threshold: number;
  state: "rupture" | "faible" | "normal";
}
export function getStockFluctuationByBook() {
  return request<{ rows: StockBookFluctuation[] }>(`/api/v1/stock-fluctuation-by-book`);
}

// --- Réapprovisionnement (cycle demande → réception) ---
export type ReplenishmentStatus = "requested" | "approved" | "in_progress" | "partially_received" | "received" | "cancelled";
export interface Replenishment {
  id: string;
  isbnId: string;
  isbn13: string | null;
  title: string | null;
  locationId: string;
  location_label: string | null;
  quantityRequested: number;
  quantityReceived: number;
  remaining: number;
  status: ReplenishmentStatus;
  supplier: string | null;
  unit_cost: number | null;
  total_cost: number | null;
  orderRef: string | null;
  receiptRef: string | null;
  note: string | null;
  requested_by_name: string | null;
  requestedAt: string;
  validated_by_name: string | null;
  validatedAt: string | null;
  receivedAt: string | null;
  cancelled_by_name: string | null;
  cancelReason: string | null;
}
export function listReplenishments() {
  return request<Replenishment[]>(`/api/v1/replenishments`);
}
export function createReplenishment(input: { isbn_id: string; location_id: string; quantity_requested: number; supplier?: string; unit_cost?: number; order_ref?: string; note?: string }) {
  return request<Replenishment>(`/api/v1/replenishments`, { method: "POST", body: JSON.stringify(input) });
}
export function approveReplenishment(id: string) {
  return request<Replenishment>(`/api/v1/replenishments/${id}/approve`, { method: "PATCH", body: JSON.stringify({}) });
}
export function orderReplenishment(id: string, input: { order_ref?: string; supplier?: string }) {
  return request<Replenishment>(`/api/v1/replenishments/${id}/order`, { method: "PATCH", body: JSON.stringify(input) });
}
export function receiveReplenishment(id: string, input: { quantity: number; receipt_ref?: string }) {
  return request<Replenishment>(`/api/v1/replenishments/${id}/receive`, { method: "PATCH", body: JSON.stringify(input) });
}
export function cancelReplenishment(id: string, reason?: string) {
  return request<Replenishment>(`/api/v1/replenishments/${id}/cancel`, { method: "PATCH", body: JSON.stringify({ reason }) });
}

// Corriger une saisie de mouvement (quantité, motif, état) — le stock est
// recalculé automatiquement côté serveur.
export function updateStockMovement(id: string, input: { quantity?: number; reason?: string; condition?: "vendable" | "declasse" }) {
  return request<StockMovement>(`/api/v1/stock-movements/${id}`, { method: "PATCH", body: JSON.stringify(input) });
}

// Annuler un mouvement saisi par erreur (contre-passation : l'effet sur le stock
// est neutralisé, l'écriture reste tracée au statut « annulé »).
export function cancelStockMovement(id: string, reason?: string) {
  return request<StockMovement>(`/api/v1/stock-movements/${id}/cancel`, { method: "POST", body: JSON.stringify({ reason }) });
}

// Stock commercial individuel (§10).
export interface CommercialStockReport {
  recus: number;
  vendus: number;
  retournes: number;
  offerts: number;
  pertes: number;
  detenus: number;
  a_justifier: number;
}
export interface CommercialStockRow extends CommercialStockReport {
  user_id: string | null;
  commercial_name: string | null;
  location_id: string;
}
export interface CommercialPick { id: string; name: string; }

export function listStockCommercials() {
  return request<CommercialPick[]>("/api/v1/commercial-stock/commercials");
}
export function getCommercialStockAll() {
  return request<{ reps: CommercialStockRow[]; total: CommercialStockReport }>("/api/v1/commercial-stock");
}
export function getMyCommercialStock() {
  return request<CommercialStockReport & { location_id: string | null }>("/api/v1/commercial-stock/mine");
}
export function handoverToCommercial(userId: string, input: { isbn_id: string; quantity: number; location_id: string; print_run?: number; reason?: string; moved_at?: string }) {
  return request(`/api/v1/commercial-stock/${userId}/handover`, { method: "POST", body: JSON.stringify(input) });
}
export function returnFromCommercial(userId: string, input: { isbn_id: string; quantity: number; location_id: string; print_run?: number; reason?: string }) {
  return request(`/api/v1/commercial-stock/${userId}/return`, { method: "POST", body: JSON.stringify(input) });
}

// Détail des mouvements d'un commercial (pour tracer le « Reçus » / « À justifier »).
export interface CommercialMovement {
  id: string;
  moved_at: string;
  type: string;
  direction: "in" | "out";
  quantity: number;
  title: string | null;
  isbn13: string | null;
  counterpart: string | null;
  reason: string | null;
  by_name: string | null;
}
export function getCommercialMovements(userId: string) {
  return request<{ location_id: string | null; movements: CommercialMovement[] }>(`/api/v1/commercial-stock/${userId}/movements`);
}

// Ajout rapide d'un ouvrage/bien au catalogue central depuis la remise (D-042).
// Renvoie soit la fiche créée, soit — si un doublon (titre ou ISBN) existe déjà —
// la fiche existante pour que l'écran propose de la sélectionner.
export type QuickGoodOutcome =
  | { isbn: IsbnRef }
  | { duplicate: { code: string; message: string; existing: IsbnRef | null } };

// --- Tableau récapitulatif du stock par ouvrage (§4) + politique (§18) ---
export interface StockOverviewRow {
  isbn_id: string;
  isbn13: string;
  title: string | null;
  author: string | null;
  stock_initial: number;
  entrees: number;
  retours: number;
  sorties: number;
  ajustements: number;
  stock_physique: number;
  reserve: number;
  disponible: number;
  defectueux: number;
  en_depot: number;
  en_transit: number;
  seuil_alerte: number;
  seuil_reappro: number | null;
  stock_cible: number | null;
  qte_min_reimpression: number | null;
  qte_a_reapprovisionner: number | null;
  statut: "normal" | "alerte" | "reappro" | "rupture";
  ventes_1m: number;
  ventes_3m: number;
  ventes_6m: number;
  ventes_12m: number;
  ventes_par_mois: number;
  couverture_mois: number | null;
  reappro_conseille: number;
  reappro_explication: string;
}
export interface StockOverview {
  rows: StockOverviewRow[];
  totals: { stock_physique: number; disponible: number; reserve: number; en_depot: number; en_transit: number; defectueux: number };
  counts: { sous_seuil: number; a_reapprovisionner: number; rupture: number };
}
export function getStockOverview() {
  return request<StockOverview>(`/api/v1/stock/overview`);
}
export interface StockPolicy {
  isbn_id: string;
  alert_threshold: number | null;
  reorder_threshold: number | null;
  target_stock: number | null;
  min_reprint_qty: number | null;
  reprint_lead_days: number | null;
  default_alert_threshold: number;
}
export function getStockPolicy(isbnId: string) {
  return request<StockPolicy>(`/api/v1/stock/policy/${isbnId}`);
}
export function putStockPolicy(isbnId: string, body: { alert_threshold?: number | null; reorder_threshold?: number | null; target_stock?: number | null; min_reprint_qty?: number | null; reprint_lead_days?: number | null }) {
  return request<{ ok: true }>(`/api/v1/stock/policy/${isbnId}`, { method: "PUT", body: JSON.stringify(body) });
}

export async function createCommercialGood(input: { title: string; isbn13?: string; author_name?: string; price?: number }): Promise<QuickGoodOutcome> {
  const response = await fetch(`${API_BASE}/api/v1/commercial-stock/quick-good`, {
    method: "POST",
    credentials: "include",
    cache: "no-store",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (response.status === 409) {
    const body = (await response.json().catch(() => null)) as { code: string; message: string; existing: IsbnRef | null } | null;
    return { duplicate: body ?? { code: "conflict", message: "Ouvrage déjà présent au catalogue.", existing: null } };
  }
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { message?: string } | null;
    throw new Error(body?.message ?? `Erreur ${response.status}`);
  }
  return { isbn: (await response.json()) as IsbnRef };
}

export type CustomerCategory = "librairie" | "distributeur" | "institution" | "particulier" | "plateforme" | "auteur";

export interface Customer {
  id: string;
  category: CustomerCategory;
  name: string;
  creditLimit: string | null;
  // Coordonnées déjà renvoyées par l'API (fiche client) — optionnelles ici pour
  // ne pas casser les usages qui n'en ont pas besoin.
  contactName?: string | null;
  email?: string | null;
  phone?: string | null;
  address?: string | null;
  relationMode?: string | null;
  paymentTerms?: string | null;
  taxId?: string | null;
  shippingZone?: string | null;
}

export function listCustomers(category?: CustomerCategory) {
  const query = category ? `?category=${category}` : "";
  return request<Customer[]>(`/api/v1/customers${query}`);
}

export function createCustomer(input: { category: CustomerCategory; name: string; contact_name?: string; email?: string; phone?: string; address?: string; credit_limit?: number; shipping_zone?: string }) {
  return request<Customer>("/api/v1/customers", { method: "POST", body: JSON.stringify(input) });
}

export function getCustomer(id: string) {
  return request<Customer & { outstandingBalance: number }>(`/api/v1/customers/${id}`);
}

// Suppression logique d'un client (fiches de test / doublons). Bloquée côté
// serveur si le client a un historique comptable.
export function deleteCustomer(id: string) {
  return request<{ deleted: true }>(`/api/v1/customers/${id}`, { method: "DELETE" });
}

export interface SalesOrder {
  id: string;
  orderNumber: string;
  status: string;
  channel: string;
  blockReason: string | null;
  createdAt: string;
  customer: { name: string };
  lines: { isbnId: string; quantity: number; unitPrice: string; discountPct: string }[];
}

export function listSalesOrders(filters?: { customer_id?: string }) {
  const query = filters?.customer_id ? `?customer_id=${filters.customer_id}` : "";
  return request<SalesOrder[]>(`/api/v1/sales-orders${query}`);
}

export function createSalesOrder(input: {
  customer_id: string;
  channel: string;
  location_id: string;
  lines: { isbn_id: string; quantity: number; unit_price: number }[];
}) {
  return request<SalesOrder>("/api/v1/sales-orders", { method: "POST", body: JSON.stringify(input) });
}

export function approveSalesOrder(id: string) {
  return request<SalesOrder>(`/api/v1/sales-orders/${id}/approve`, { method: "POST", body: "{}" });
}

// ── Livraisons / bons de livraison (Ch. 17 §17.8) ───────────────────────────
// Rubrique partagée Stock + Commercial : suivi des livraisons, création depuis
// une commande livrable, et bon de livraison imprimable.
export interface DeliveryRow {
  id: string;
  delivery_number: string;
  order_number: string;
  customer_name: string;
  carrier: string | null;
  shipped_at: string | null;
  delivered_at: string | null;
  line_count: number;
  total_quantity: number;
  complete: boolean;
  has_proof: boolean;
  proof_version_id: string | null;
}

export interface EligibleOrderLine {
  isbn_id: string;
  isbn13: string;
  title: string;
  ordered: number;
  delivered: number;
  remaining: number;
}
export interface EligibleOrder {
  id: string;
  order_number: string;
  customer_name: string;
  status: string;
  created_at: string;
  lines: EligibleOrderLine[];
  remaining_total: number;
}

export interface DeliveryNote {
  delivery_number: string;
  order_number: string;
  invoice_number: string | null;
  carrier: string | null;
  shipped_at: string | null;
  delivered_at: string | null;
  complete: boolean;
  customer: { name: string; contact_name: string | null; phone: string | null; email: string | null; address: string | null };
  lines: { isbn13: string; title: string; ordered: number; delivered: number }[];
}

export function listDeliveries() {
  return request<DeliveryRow[]>("/api/v1/deliveries");
}

export function listEligibleOrdersForDelivery() {
  return request<EligibleOrder[]>("/api/v1/deliveries/eligible-orders");
}

export function getDeliveryNote(id: string) {
  return request<DeliveryNote>(`/api/v1/deliveries/${id}/note`);
}

export function createDelivery(orderId: string, input: { carrier?: string; lines: { isbn_id: string; quantity: number }[]; advance_amount?: number; advance_label?: string; advance_method?: string }) {
  return request<{ id: string; deliveryNumber: string }>(`/api/v1/sales-orders/${orderId}/deliveries`, {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function confirmDelivery(id: string) {
  return request(`/api/v1/deliveries/${id}/confirm`, { method: "PATCH", body: "{}" });
}

// Preuve de livraison signée (scan/photo du bon de livraison signé) rattachée à
// la livraison. Une seule preuve par livraison (un nouveau dépôt la remplace).
export async function uploadDeliveryProof(id: string, file: File) {
  const form = new FormData();
  form.append("file", file);
  const response = await fetch(`${API_BASE}/api/v1/deliveries/${id}/proof`, { method: "POST", credentials: "include", body: form });
  if (!response.ok) throw new Error((await response.json().catch(() => ({}))).message ?? "Dépôt de la preuve impossible.");
  return response.json() as Promise<{ id: string; version_id: string; has_proof: boolean }>;
}

// URL de consultation de la preuve signée (ouverte dans un nouvel onglet).
export function deliveryProofUrl(id: string) {
  return `${API_BASE}/api/v1/deliveries/${id}/proof`;
}

export function createPosSale(input: {
  isbn_id?: string;
  location_id?: string;
  off_catalogue_title?: string;
  off_catalogue_author?: string;
  off_catalogue_isbn?: string;
  quantity: number;
  unit_price: number;
  payment_method: "cash" | "card" | "mobile_money";
  event_label?: string;
  customer_id?: string;
  point_of_sale_id?: string;
}) {
  return request(`/api/v1/pos-sales`, { method: "POST", body: JSON.stringify(input) });
}

// Ligne de vente au comptoir enrichie (registre des ventes).
export interface PosSaleRow {
  id: string;
  sold_at: string;
  is_catalogue: boolean;
  isbn13: string | null;
  title: string | null;
  author: string | null;
  quantity: number;
  unit_price: number;
  total: number;
  payment_method: "cash" | "card" | "mobile_money";
  event_label: string | null;
  customer_name: string | null;
  point_of_sale: string | null;
  sold_by: string | null;
  // Annulation (suppression logique) : la vente reste affichée, barrée.
  cancelled: boolean;
  cancelled_at: string | null;
  cancellation_reason: string | null;
  cancelled_by: string | null;
}
// Ventes provisoires « hors catalogue » à rattacher à un ouvrage officiel.
export function listProvisionalPosSales() {
  return request<PosSaleRow[]>("/api/v1/pos-sales?provisional=true");
}
// Registre des ventes du commercial courant (visible dès l'enregistrement).
export function listMyPosSales() {
  return request<PosSaleRow[]>("/api/v1/pos-sales?mine=true");
}

// Récapitulatif annuel des ventes au comptoir, par ouvrage et par auteur.
export interface SalesAnnualRow { key: string; label: string; sublabel: string | null; quantity: number; revenue: number }
export interface SalesAnnual {
  year: number;
  by_book: SalesAnnualRow[];
  by_author: SalesAnnualRow[];
  totals: { quantity: number; revenue: number; sales_count: number };
}
export function getSalesAnnual(year: number) {
  return request<SalesAnnual>(`/api/v1/commercial/sales-annual?year=${year}`);
}

// Tableau de bord individuel de performance commerciale (« Mes performances »).
export interface MyPerformance {
  scope: "individual" | "consolidated";
  can_see_others: boolean;
  objective: { year: number; target_revenue: number; ytd_revenue: number; realization_pct: number } | null;
  revenue: number;
  sales_count: number;
  orders_count: number;
  avg_sale: number;
  transformation_rate: number;
  orders_delivered: number;
  orders_cancelled: number;
  orders_pending: number;
  new_customers: number;
  active_customers: number;
  top_customers: { name: string; revenue: number }[];
  top_books: { title: string; units: number }[];
  by_period: { today: number; week: number; month: number; year: number };
  series: { month: string; revenue: number }[];
  payments: { received: number; pending: number; overdue: number; unpaid_count: number };
}
export interface SalesTargetRow { user_id: string; username: string; year: number; target_revenue: number }
export function getSalesTargets(year?: number) {
  return request<{ year: number; can_manage: boolean; targets: SalesTargetRow[]; candidates: { id: string; username: string }[] }>(`/api/v1/commercial/targets${year ? `?year=${year}` : ""}`);
}
export function setSalesTarget(input: { user_id: string; year: number; target_revenue: number }) {
  return request<{ user_id: string; year: number; target_revenue: number }>("/api/v1/commercial/targets", { method: "PUT", body: JSON.stringify(input) });
}
export function getMyPerformance(params?: { from?: string; to?: string; rep?: string }) {
  const p = new URLSearchParams();
  if (params?.from) p.set("from", params.from);
  if (params?.to) p.set("to", params.to);
  if (params?.rep) p.set("rep", params.rep);
  const qs = p.toString();
  return request<MyPerformance>(`/api/v1/commercial/my-performance${qs ? "?" + qs : ""}`);
}

// Performance PAR commercial + total de l'équipe (responsable commercial / DG).
export interface TeamPerformanceRep {
  user_id: string | null;
  username: string;
  revenue: number;
  pos_count: number;
  orders_count: number;
}
export interface TeamPerformance {
  reps: TeamPerformanceRep[];
  total: { revenue: number; pos_count: number; orders_count: number };
}
export function getTeamPerformance(params?: { from?: string; to?: string }) {
  const p = new URLSearchParams();
  if (params?.from) p.set("from", params.from);
  if (params?.to) p.set("to", params.to);
  const qs = p.toString();
  return request<TeamPerformance>(`/api/v1/commercial/team-performance${qs ? "?" + qs : ""}`);
}
export function reconcilePosSale(id: string, isbnId: string) {
  return request<{ reconciled: true; invoice_id: string }>(`/api/v1/pos-sales/${id}/reconcile`, { method: "POST", body: JSON.stringify({ isbn_id: isbnId }) });
}
// Annuler une vente au comptoir saisie par erreur (motif obligatoire). La vente
// n'est jamais effacée : elle passe « annulée ». Une vente au catalogue déclenche
// un avoir + contre-passation des droits d'auteur + notification à la Finance.
export function cancelPosSale(id: string, reason: string) {
  return request<{ id: string; cancelled_at: string; cancellation_reason: string; credit_note_id: string | null }>(
    `/api/v1/pos-sales/${id}/cancel`,
    { method: "POST", body: JSON.stringify({ reason }) },
  );
}

// Points de vente (librairie, salon, boutique en ligne…) — dimension des rapports.
export type PointOfSaleType = "librairie" | "salon" | "en_ligne" | "autre";
export interface PointOfSale {
  id: string;
  name: string;
  type: PointOfSaleType;
  active: boolean;
}
export function listPointsOfSale() {
  return request<PointOfSale[]>(`/api/v1/points-of-sale`);
}
export function createPointOfSale(input: { name: string; type: PointOfSaleType }) {
  return request<PointOfSale>(`/api/v1/points-of-sale`, { method: "POST", body: JSON.stringify(input) });
}
export function updatePointOfSale(id: string, input: { name?: string; type?: PointOfSaleType; active?: boolean }) {
  return request<PointOfSale>(`/api/v1/points-of-sale/${id}`, { method: "PATCH", body: JSON.stringify(input) });
}

// Rapport d'encaissements (par mode, compte, point de vente), filtrable période.
export interface PaymentReport {
  from: string | null;
  to: string | null;
  total_in: number;
  by_method: { method: string; label: string; total: number; count: number }[];
  by_account: { account_id: string | null; label: string; total: number; count: number }[];
  by_point_of_sale: { point_of_sale_id: string | null; name: string; total: number; count: number }[];
}
export function getPaymentReport(params?: { from?: string; to?: string }) {
  const qs = new URLSearchParams(params as Record<string, string>).toString();
  return request<PaymentReport>(`/api/v1/finance/payment-report${qs ? `?${qs}` : ""}`);
}

// Échéancier de crédit d'une facture.
export interface InvoiceSchedule {
  invoice_id: string;
  total_ttc: number;
  settled: number;
  planned: number;
  installments: { id: string; due_date: string; amount: number; note: string | null; status: "paid" | "partial" | "pending" | "overdue" }[];
}
export function getInvoiceSchedule(id: string) {
  return request<InvoiceSchedule>(`/api/v1/invoices/${id}/schedule`);
}
export function setInvoiceSchedule(id: string, installments: { due_date: string; amount: number; note?: string }[]) {
  return request<InvoiceSchedule>(`/api/v1/invoices/${id}/schedule`, { method: "POST", body: JSON.stringify({ installments }) });
}

// Export comptable normalisé (Ch. 18 §18.10, Option B) : les écritures d'un mois
// (factures, encaissements, dépenses) avec comptes SYSCOHADA, pour le comptable
// externe. Le CSV est renvoyé prêt à enregistrer, avec un contrôle d'exhaustivité
// (nombre de lignes + empreinte). Les numéros de compte sont INDICATIFS.
export interface AccountingExport {
  id: string;
  periodKey: string;
  format: string;
  lineCount: number;
  checksum: string;
  createdBy: string | null;
  createdAt: string;
}
export interface AccountingExportResult extends AccountingExport {
  csv: string;
  chart_of_accounts_status: string;
}
export function listAccountingExports() {
  return request<AccountingExport[]>(`/api/v1/accounting/exports`);
}
export function createAccountingExport(periodKey: string) {
  return request<AccountingExportResult>(`/api/v1/accounting/exports`, { method: "POST", body: JSON.stringify({ period_key: periodKey }) });
}

// Ch. 18 : Finance et comptabilité (Lot 5).
export interface Invoice {
  id: string;
  invoiceNumber: string;
  type: "invoice" | "credit_note" | "proforma";
  status: string;
  totalHt: string;
  totalTax: string;
  // Remise commerciale globale (0–100 %) : totalTtc est le NET à payer après remise.
  discountPct?: string;
  totalTtc: string;
  // Retenue à la source I.R. (précompte) en % (0 = aucune) : N.A.P = totalTtc − retenue.
  withholdingRatePct?: string;
  dueDate: string | null;
  createdAt: string;
  // Date d'émission officielle (validation définitive) imprimée sur le document ;
  // repli sur createdAt si absente. Ajustable par la Finance tant que non tirée.
  issuedAt?: string | null;
  customer: { name: string };
  // Date de première impression : une fois « tirée », la facture n'est plus annulable.
  printedAt?: string | null;
  // Avance (acompte) versée et son libellé imprimé (« Avance » par défaut). Le
  // « solde à régler » imprimé = totalTtc − avance.
  advanceAmount?: string;
  advanceLabel?: string | null;
}
export function markInvoicePrinted(id: string) {
  return request<{ ok: true; printed_at: string | null }>(`/api/v1/invoices/${id}/mark-printed`, { method: "POST" });
}

// Ajuste la date d'émission imprimée sur la facture (tant qu'elle n'est pas tirée).
export function adjustInvoiceIssueDate(id: string, issuedAt: string) {
  return request<{ ok: true; issued_at: string | null }>(`/api/v1/invoices/${id}/issue-date`, { method: "PATCH", body: JSON.stringify({ issued_at: issuedAt }) });
}

// Correction avant impression : annule directement une facture non encore tirée
// (la Finance peut alors la réémettre depuis la source corrigée).
export function cancelInvoiceBeforePrint(id: string, reason: string) {
  return request<{ ok: true; status: string }>(`/api/v1/invoices/${id}/cancel-before-print`, { method: "POST", body: JSON.stringify({ reason }) });
}

export function listInvoices(filters?: { customer_id?: string; type?: string }) {
  const params = new URLSearchParams();
  if (filters?.customer_id) params.set("customer_id", filters.customer_id);
  if (filters?.type) params.set("type", filters.type);
  const query = params.toString() ? `?${params}` : "";
  return request<Invoice[]>(`/api/v1/invoices${query}`);
}

// Facture détaillée (pour l'impression / export PDF) : lignes, totaux et devise.
export interface InvoiceLine {
  id: string;
  description: string;
  quantity: number;
  unitPrice: string;
  taxRate: string;
  lineTotal: string;
}

export interface InvoiceDetail extends Invoice {
  currency: string;
  lines: InvoiceLine[];
  customer: { name: string; category?: CustomerCategory };
}

export function getInvoice(id: string) {
  return request<InvoiceDetail>(`/api/v1/invoices/${id}`);
}

// Envoi d'une facture par e-mail (le corps de l'e-mail est le document).
// `previewInvoiceEmail` renvoie l'aperçu sans envoyer ; `sendInvoiceEmail` envoie.
export function previewInvoiceEmail(id: string, message: string) {
  return request<{ subject: string; html: string; default_to: string | null }>(`/api/v1/invoices/${id}/email`, {
    method: "POST",
    body: JSON.stringify({ message, preview: true }),
  });
}

export function sendInvoiceEmail(id: string, to: string, message: string) {
  return request<{ sent: boolean; to: string }>(`/api/v1/invoices/${id}/email`, {
    method: "POST",
    body: JSON.stringify({ to, message }),
  });
}

// Taux de TVA paramétrables (Ch. 18 §18.9), par pays × type de produit.
export interface TaxRate {
  id: string;
  country: string;
  productType: string;
  rate: string;
}

export function listTaxRates() {
  return request<TaxRate[]>("/api/v1/tax-rates");
}

export function setTaxRate(input: { country: string; product_type: string; rate: number }) {
  return request<TaxRate>("/api/v1/tax-rates", { method: "POST", body: JSON.stringify(input) });
}

export interface AgingBalance {
  not_due: number;
  d30: number;
  d60: number;
  d90_plus: number;
}

export function getCustomerAging(customerId: string) {
  return request<AgingBalance>(`/api/v1/customers/${customerId}/aging`);
}

export function createPayment(input: {
  method: string;
  reference?: string;
  bank_account_id?: string;
  amount: number;
  received_at?: string;
  allocations: { invoice_id: string; amount: number }[];
}) {
  return request(`/api/v1/payments`, { method: "POST", body: JSON.stringify(input) });
}

// Modes de paiement configurables (paramétrables par l'administrateur).
export type PaymentMethodKind = "especes" | "virement" | "cheque" | "carte" | "mobile_money" | "autre";

export interface PaymentMethodDef {
  id: string;
  code: string;
  label: string;
  kind: PaymentMethodKind;
  active: boolean;
  sortOrder: number;
  defaultAccountId: string | null;
}

export function listPaymentMethods() {
  return request<PaymentMethodDef[]>(`/api/v1/payment-methods`);
}

export function createPaymentMethod(input: { code: string; label: string; kind: PaymentMethodKind; default_account_id?: string | null; sort_order?: number }) {
  return request<PaymentMethodDef>(`/api/v1/payment-methods`, { method: "POST", body: JSON.stringify(input) });
}

export function updatePaymentMethod(
  id: string,
  input: { label?: string; kind?: PaymentMethodKind; active?: boolean; default_account_id?: string | null; sort_order?: number },
) {
  return request<PaymentMethodDef>(`/api/v1/payment-methods/${id}`, { method: "PATCH", body: JSON.stringify(input) });
}

export interface Dunning {
  id: string;
  level: "rappel" | "mise_en_demeure";
  outstandingAmount: string;
  sentAt: string;
}

export function nextDunning(customerId: string) {
  return request<Dunning>(`/api/v1/dunning/${customerId}/next`, { method: "POST", body: "{}" });
}

export function listCustomerDunnings(customerId: string) {
  return request<Dunning[]>(`/api/v1/customers/${customerId}/dunning`);
}

export type ExpenseCategory = "loyer" | "salaire" | "prestation" | "transport" | "communication" | "abonnement" | "autre";

export interface Expense {
  id: string;
  category: ExpenseCategory;
  amount: string;
  status: "a_valider" | "en_attente_dg" | "validee" | "payee" | "rejetee";
  supplier: string | null;
  description: string | null;
  expenseDate: string;
  createdBy: string | null;
}

export function listExpenses(manuscriptId?: string) {
  const query = manuscriptId ? `?manuscript_id=${manuscriptId}` : "";
  return request<Expense[]>(`/api/v1/expenses${query}`);
}

export function createExpense(input: { category: ExpenseCategory; amount: number; supplier?: string; manuscript_id?: string; description?: string; expense_date?: string }) {
  return request<Expense>(`/api/v1/expenses`, { method: "POST", body: JSON.stringify(input) });
}

export function validateExpense(id: string) {
  return request<Expense>(`/api/v1/expenses/${id}/validate`, { method: "PATCH", body: "{}" });
}

export interface ManuscriptProfitability {
  total_cost: number;
  net_sales: number;
  margin: number;
  coverage_ratio: number | null;
  units_to_break_even: number | null;
}

export function getManuscriptProfitability(manuscriptId: string) {
  return request<ManuscriptProfitability>(`/api/v1/manuscripts/${manuscriptId}/profitability`);
}

export interface TreasuryForecastWindow {
  from: string;
  to: string;
  expected_inflow: number;
  expected_outflow: number;
  projected_balance: number;
}

export function getTreasuryForecast(horizonDays = 90) {
  return request<{ current_position: number; horizon_days: number; windows: TreasuryForecastWindow[]; alert: boolean }>(
    `/api/v1/treasury/forecast?horizon=${horizonDays}d`,
  );
}

// Bilan mensuel de trésorerie : pour chaque mois (1er→31), somme des entrées
// (encaissements) et des dépenses (module Dépenses, statuts validée + payée),
// solde = entrées − dépenses. Alimente le tableau d'évolution janvier→décembre
// du pôle Finance. Aucune re-saisie : tout provient des opérations enregistrées.
export interface MonthlyBalanceRow {
  month: number;
  entrees: number;
  depenses: number;
  solde: number;
  depensesParCategorie: Record<string, number>;
}

export function getMonthlyBalance(year?: number) {
  const query = year ? `?year=${year}` : "";
  return request<{
    year: number;
    months: MonthlyBalanceRow[];
    totals: { entrees: number; depenses: number; solde: number };
  }>(`/api/v1/finance/monthly-balance${query}`);
}

// Bilan entrées/sorties sur une PLAGE DE DATES libre (du … au …, inclus).
export interface BalanceRange {
  from: string;
  to: string;
  entrees: number;
  depenses: number;
  solde: number;
  depensesParCategorie: Record<string, number>;
  // Détail ligne par ligne : toutes les entrées et toutes les sorties nommées.
  lignes: { entrees: StatementEntry[]; sorties: StatementExit[] };
}
export function getBalanceRange(from: string, to: string) {
  return request<BalanceRange>(`/api/v1/finance/balance-range?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);
}

// Bilan mensuel DÉTAILLÉ (un mois AAAA-MM) : lignes entrées/sorties + synthèse.
export interface StatementEntry { date: string; reference: string; label: string; origin: string; amount: number; source_type: string; source_id: string }
export interface StatementExit { date: string; reference: string; label: string; category: string; amount: number; source_type: string; source_id: string }
export interface MonthlyStatement {
  month: string;
  solde_initial: number;
  entrees: StatementEntry[];
  sorties: StatementExit[];
  total_entrees: number;
  total_sorties: number;
  solde_net: number;
  solde_final: number;
  situation: "excedent" | "deficit" | "equilibre";
}
export function getMonthlyStatement(month: string) {
  return request<MonthlyStatement>(`/api/v1/finance/monthly-statement?month=${month}`);
}

// Ch. 9 §9.5, Ch. 18 §18.7 : moteur de droits d'auteur — exécution financière.
export interface RoyaltyStatement {
  id: string;
  periodStart: string;
  periodEnd: string;
  totalEarned: string;
  advanceRecouped: string;
  balanceDue: string;
  status: "draft" | "issued" | "paid";
  contract: { contractNumber: string; partner: { firstName: string; lastName: string } };
  remaining_balance?: number;
}

export function listRoyaltyStatements(contractId?: string) {
  const query = contractId ? `?contract_id=${contractId}` : "";
  return request<RoyaltyStatement[]>(`/api/v1/royalty-statements${query}`);
}

// État annuel des droits d'auteur PAR AUTEUR : tous les ouvrages d'un auteur sur
// une année, avec le taux par livre (droits acquis) + récapitulatif fiscal
// (versé brut, retenue à la source, net). Alimente l'impression de l'état annuel.
export interface AuthorRoyaltyBook {
  contract_id: string;
  contract_number: string;
  title: string;
  units: number;
  base: number;
  rate: number;
  earned: number;
}
export interface AuthorRoyaltyRow {
  partner_id: string;
  author_name: string;
  books: AuthorRoyaltyBook[];
  earned: number;
  paid_gross: number;
  tax_withheld: number;
  paid_net: number;
  remaining: number;
}
export interface AuthorRoyaltyResult {
  year: number;
  by_author: AuthorRoyaltyRow[];
  totals: { earned: number; paid_gross: number; tax_withheld: number; paid_net: number; remaining: number };
}
export function getAuthorRoyalties(params: { year?: number; partner_id?: string }) {
  const q = new URLSearchParams();
  if (params.year) q.set("year", String(params.year));
  if (params.partner_id) q.set("partner_id", params.partner_id);
  const query = q.toString() ? `?${q}` : "";
  return request<AuthorRoyaltyResult>(`/api/v1/royalties/by-author${query}`);
}

// Retenue à la source sur les droits d'auteur : option activable/désactivable
// (réglage DAF). Décochée, aucune retenue par défaut n'entre dans les documents.
export function getRoyaltyWithholdingEnabled() {
  return request<{ enabled: boolean }>(`/api/v1/royalties/withholding-enabled`);
}
export function setRoyaltyWithholdingEnabled(enabled: boolean) {
  return request<{ enabled: boolean }>(`/api/v1/royalties/withholding-enabled`, { method: "PUT", body: JSON.stringify({ enabled }) });
}

// Droits d'auteur du LIVRE SCOLAIRE : taux maison (12 % par défaut, modulable)
// et relevé segmenté par ouvrage (auteur, co-auteurs, ISBN, prix unitaire).
export function getSchoolRoyaltyRate() {
  return request<{ rate: number }>(`/api/v1/royalties/school-rate`);
}
export function setSchoolRoyaltyRate(rate: number) {
  return request<{ rate: number }>(`/api/v1/royalties/school-rate`, { method: "PUT", body: JSON.stringify({ rate }) });
}
export interface SchoolRoyaltyBook {
  manuscript_id: string | null;
  isbn_code: string | null;
  book_title: string;
  author_name: string | null;
  co_authors: string[];
  unit_price_ht: number;
  units: number;
  base: number;
  earned: number;
  rate: number | null;
}
export interface SchoolRoyaltyReport {
  total: { units: number; base: number; earned: number };
  by_book: SchoolRoyaltyBook[];
}
export function getSchoolRoyalties(params: { year?: number; manuscript_id?: string } = {}) {
  const q = new URLSearchParams();
  if (params.year) q.set("year", String(params.year));
  if (params.manuscript_id) q.set("manuscript_id", params.manuscript_id);
  const query = q.toString() ? `?${q}` : "";
  return request<SchoolRoyaltyReport>(`/api/v1/royalties/school${query}`);
}

// Génération de fin d'année des états de droits d'auteur : état d'avancement
// (échéance au dernier jour ouvrable, déjà généré ou non, récapitulatif) et
// déclenchement manuel d'une année.
export interface RoyaltyYearEndStatus {
  year: number;
  closure_date: string;
  days_until_closure: number;
  is_generated: boolean;
  generated_at: string | null;
  statements_created: number | null;
  authors: number;
  total_earned: number;
  total_paid_gross: number;
  total_remaining: number;
}
export function getRoyaltyYearEndStatus() {
  return request<RoyaltyYearEndStatus>(`/api/v1/royalties/year-end`);
}
export function generateRoyaltyYearEnd(year: number) {
  return request<{ year: number; statements_created: number }>(`/api/v1/royalties/year-end/generate`, { method: "POST", body: JSON.stringify({ year }) });
}

// Relevé détaillé (pour l'impression) : lignes de calcul des droits.
export interface RoyaltyEntry {
  id: string;
  sourceType: string;
  quantity: number;
  unitBaseAmount: string;
  rateApplied: string;
  amount: string;
}

export interface RoyaltyStatementDetail extends RoyaltyStatement {
  entries: RoyaltyEntry[];
}

export function getRoyaltyStatement(statementId: string) {
  return request<RoyaltyStatementDetail>(`/api/v1/royalty-statements/${statementId}`);
}

export function previewRoyaltyStatementEmail(id: string, message: string) {
  return request<{ subject: string; html: string; default_to: string | null }>(`/api/v1/royalty-statements/${id}/email`, {
    method: "POST",
    body: JSON.stringify({ message, preview: true }),
  });
}

export function sendRoyaltyStatementEmail(id: string, to: string, message: string) {
  return request<{ sent: boolean; to: string }>(`/api/v1/royalty-statements/${id}/email`, {
    method: "POST",
    body: JSON.stringify({ to, message }),
  });
}

export function generateRoyaltyStatement(contractId: string, input: { period_start: string; period_end: string }) {
  return request<RoyaltyStatement>(`/api/v1/contracts/${contractId}/royalty-statements`, { method: "POST", body: JSON.stringify(input) });
}

export function payRoyaltyStatement(
  statementId: string,
  input: { method: string; bank_account_id?: string; tax_withheld?: number; amount?: number },
) {
  return request(`/api/v1/royalty-statements/${statementId}/payments`, { method: "POST", body: JSON.stringify(input) });
}

// Répartition des droits entre plusieurs bénéficiaires d'un même contrat
// (revue opérateur du 04/07/2026 : auteur + illustrateur, coauteurs...).
export interface ContractBeneficiary {
  id: string;
  partnerId: string;
  sharePct: string;
  partner: { firstName: string; lastName: string };
}

export function listContractBeneficiaries(contractId: string) {
  return request<ContractBeneficiary[]>(`/api/v1/contracts/${contractId}/beneficiaries`);
}

export function setContractBeneficiaries(contractId: string, beneficiaries: { partner_id: string; share_pct: number }[]) {
  return request<ContractBeneficiary[]>(`/api/v1/contracts/${contractId}/beneficiaries`, {
    method: "POST",
    body: JSON.stringify({ beneficiaries }),
  });
}

// Frais de port (Ch. 17 §17.5, ajouté hors cahier des charges initial).
export type ShippingZone = "yaounde" | "douala" | "autres_villes_cameroun" | "international";

export interface ShippingRate {
  id: string;
  zone: ShippingZone;
  flatAmount: string | null;
  perKgAmount: string | null;
  freeAboveAmount: string | null;
}

export function listShippingRates() {
  return request<ShippingRate[]>(`/api/v1/shipping-rates`);
}

export function setShippingRate(input: { zone: ShippingZone; flat_amount?: number; per_kg_amount?: number; free_above_amount?: number }) {
  return request<ShippingRate>(`/api/v1/shipping-rates`, { method: "POST", body: JSON.stringify(input) });
}

// Trésorerie : comptes/caisses, virements internes, rapprochement bancaire (Ch. 18 §18.8).
export type BankAccountType = "banque" | "caisse" | "mobile_money";

export interface BankAccount {
  id: string;
  label: string;
  type: BankAccountType;
  currency: string;
}

export function listBankAccounts() {
  return request<BankAccount[]>(`/api/v1/bank-accounts`);
}

export function createBankAccount(input: { label: string; type: BankAccountType; currency?: string }) {
  return request<BankAccount>(`/api/v1/bank-accounts`, { method: "POST", body: JSON.stringify(input) });
}

export function getBankAccountBalance(id: string) {
  return request<{ account_id: string; balance: number }>(`/api/v1/bank-accounts/${id}/balance`);
}

export function createAccountTransfer(input: { from_account_id: string; to_account_id: string; amount: number; reason?: string }) {
  return request(`/api/v1/account-transfers`, { method: "POST", body: JSON.stringify(input) });
}

// --- Lot 6 : RH (Ch. 19), Direction générale (Ch. 5), Rapports (Ch. 20) ---

export type EmployeeStatus = "salarie" | "prestataire_externe" | "stagiaire" | "benevole";

export interface Employee {
  id: string;
  firstName: string;
  lastName: string;
  status: EmployeeStatus;
  position: string | null;
  hireDate: string | null;
  birthDate: string | null;
  maritalStatus: string | null;
  childrenCount: number | null;
  phone: string | null;
  email: string | null;
  emergencyContact: string | null;
  niu: string | null;
  leaveTakenDays: string | null;
  departureDate: string | null;
  leaveBalanceDays: string;
  department: { id: string; name: string } | null;
  manager: { id: string; firstName: string; lastName: string } | null;
  user?: { id: string; username: string; status: string } | null;
}

export function listEmployees(filters?: { department_id?: string; status?: string }) {
  const params = new URLSearchParams();
  if (filters?.department_id) params.set("department_id", filters.department_id);
  if (filters?.status) params.set("status", filters.status);
  const query = params.toString() ? `?${params}` : "";
  return request<Employee[]>(`/api/v1/employees${query}`);
}

// Alertes d'expiration des contrats de travail (refonte RH — Étape 3).
export interface ContractAlert {
  contract_id: string;
  employee: string;
  position: string | null;
  type: string;
  end_date: string;
  status: "expiring" | "expired";
  days_left: number | null;
}
export function getContractAlerts(days?: number) {
  return request<{ horizon_days: number; alerts: ContractAlert[] }>(`/api/v1/hr/contract-alerts${days ? `?days=${days}` : ""}`);
}

// Tableau de bord RH (remplace l'ancien tableau de présence) : effectif,
// contrats à échéance, congés, recrutement & formation.
export interface HrDashboard {
  effectif: {
    total: number;
    by_department: { name: string; count: number }[];
    by_contract_type: { type: string; count: number }[];
    by_status: { status: string; count: number }[];
  };
  contracts: {
    ending_soon: { employee: string; position: string | null; type: string; end_date: string; days_left: number | null }[];
  };
  leaves: {
    balance_total_days: number;
    pending_count: number;
    ongoing_count: number;
    upcoming_count: number;
    pending: { employee: string; from: string; to: string }[];
  };
  recruitment_training: {
    open_positions: number;
    applications_active: number;
    trainings_planned: number;
    training_requests_pending: number;
  };
}
export function getHrDashboard() {
  return request<HrDashboard>("/api/v1/hr/dashboard");
}

// Détection des doublons d'employés (même nom/prénom, insensible casse/accents).
export interface DuplicateRecord {
  employee_id: string;
  name: string;
  matricule: string | null;
  phone: string | null;
  hire_date: string | null;
  created_at: string;
  linked_total: number;
  linked: { contrats: number; absences: number; bulletins: number; variables_paie: number; evaluations: number; formations: number };
}
export interface DuplicateGroup { key: string; records: DuplicateRecord[] }
export function getDuplicateEmployees() {
  return request<{ groups: DuplicateGroup[]; total_groups: number }>("/api/v1/hr/duplicates");
}
export function deleteEmployee(id: string) {
  return request<{ deleted: true; name: string; payroll_months_cleaned: string[] }>(`/api/v1/employees/${id}`, { method: "DELETE" });
}
// Fusion d'un doublon (`loserId`) dans la fiche à conserver (`keeperId`) :
// déplace toutes les données rattachées puis supprime logiquement le doublon.
export function mergeEmployees(loserId: string, keeperId: string) {
  return request<{ merged: true; loser_name: string; keeper_name: string; moved: Record<string, number> }>(
    `/api/v1/employees/${loserId}/merge`,
    { method: "POST", body: JSON.stringify({ into: keeperId }) },
  );
}

// Corbeille RH : fiches supprimées (logiquement) + restauration.
export interface DeletedEmployee {
  employee_id: string;
  name: string;
  matricule: string | null;
  department: string | null;
  deleted_at: string;
  has_payslips: boolean;
}
export function getDeletedEmployees() {
  return request<{ deleted: DeletedEmployee[] }>("/api/v1/employees/deleted");
}
export function restoreEmployee(id: string) {
  return request<{ restored: true; name: string }>(`/api/v1/employees/${id}/restore`, { method: "POST" });
}

// Contrats de travail & avenants (refonte RH — Étape 3).
export interface HrContractAmendment {
  id: string;
  effectiveDate: string;
  subject: string;
  description: string | null;
  createdAt: string;
}
export interface HrContractRow {
  id: string;
  type: "cdi" | "cdd" | "stage" | "prestation" | "pre_emploi" | "essai";
  startDate: string;
  endDate: string | null;
  amendments: HrContractAmendment[];
}
export function getEmployeeContracts(employeeId: string) {
  return request<HrContractRow[]>(`/api/v1/employees/${employeeId}/contracts`);
}
export function createEmployeeContract(employeeId: string, input: { type: string; start_date: string; end_date?: string }) {
  return request<HrContractRow>(`/api/v1/employees/${employeeId}/contracts`, { method: "POST", body: JSON.stringify(input) });
}
export function addContractAmendment(employeeId: string, contractId: string, input: { effective_date: string; subject: string; description?: string }) {
  return request<HrContractAmendment>(`/api/v1/employees/${employeeId}/contracts/${contractId}/amendments`, { method: "POST", body: JSON.stringify(input) });
}

// Évaluation annuelle du collaborateur (note + objectifs individuels).
export interface EmployeeEvaluation {
  id: string;
  year: number;
  rating: number;
  strengths: string | null;
  areasToImprove: string | null;
  objectives: string | null;
  createdAt: string;
}
export function getEmployeeEvaluations(employeeId: string) {
  return request<EmployeeEvaluation[]>(`/api/v1/employees/${employeeId}/evaluations`);
}
export function saveEmployeeEvaluation(employeeId: string, input: { year: number; rating: number; strengths?: string; areas_to_improve?: string; objectives?: string }) {
  return request<EmployeeEvaluation>(`/api/v1/employees/${employeeId}/evaluations`, { method: "PUT", body: JSON.stringify(input) });
}

// Demandes Finance depuis la fiche manuscrit : devis / facture frais de dépôt.
export type FinanceRequestType = "devis" | "frais_depot";
export type FinanceRequestStatus = "requested" | "processed" | "rejected";
export interface ManuscriptFinanceRequest {
  id: string;
  type: FinanceRequestType;
  status: FinanceRequestStatus;
  note: string | null;
  requestedAt: string;
  processedAt: string | null;
  resolution: string | null;
}
export interface FinanceRequestQueueRow {
  id: string;
  type: FinanceRequestType;
  status: FinanceRequestStatus;
  note: string | null;
  requested_at: string;
  initiated_by: string | null;
  manuscript_id: string;
  manuscript_number: string;
  title: string;
  funding_mode: string;
  author: string | null;
}
export function getManuscriptFinanceRequests(manuscriptId: string) {
  return request<ManuscriptFinanceRequest[]>(`/api/v1/manuscripts/${manuscriptId}/finance-requests`);
}
export function createFinanceRequest(manuscriptId: string, type: FinanceRequestType, note?: string) {
  return request<ManuscriptFinanceRequest>(`/api/v1/manuscripts/${manuscriptId}/finance-requests`, { method: "POST", body: JSON.stringify({ type, note }) });
}
export function getFinanceRequests(status?: FinanceRequestStatus) {
  return request<FinanceRequestQueueRow[]>(`/api/v1/finance-requests${status ? `?status=${status}` : ""}`);
}
export function resolveFinanceRequest(id: string, status: "processed" | "rejected", resolution?: string) {
  return request<ManuscriptFinanceRequest>(`/api/v1/finance-requests/${id}`, { method: "PATCH", body: JSON.stringify({ status, resolution }) });
}

// Recrutement — postes à pourvoir & candidatures.
export type JobOpeningStatus = "ouvert" | "pourvu" | "annule";
export type JobApplicationStatus = "recue" | "entretien" | "retenue" | "refusee" | "en_attente";
export interface JobOpening {
  id: string;
  title: string;
  department: string | null;
  contract_type: string | null;
  description: string | null;
  status: JobOpeningStatus;
  opened_at: string;
  closed_at: string | null;
  applications_total: number;
  applications_by_status: Record<JobApplicationStatus, number>;
}
export interface JobApplication {
  id: string;
  jobOpeningId: string;
  firstName: string;
  lastName: string;
  email: string | null;
  phone: string | null;
  source: string | null;
  status: JobApplicationStatus;
  notes: string | null;
  appliedAt: string;
  decidedAt: string | null;
}
export function getJobOpenings(status?: JobOpeningStatus) {
  return request<JobOpening[]>(`/api/v1/job-openings${status ? `?status=${status}` : ""}`);
}
export function createJobOpening(input: { title: string; department_id?: string; contract_type?: string; description?: string }) {
  return request<JobOpening>(`/api/v1/job-openings`, { method: "POST", body: JSON.stringify(input) });
}
export function setJobOpeningStatus(id: string, status: JobOpeningStatus) {
  return request<JobOpening>(`/api/v1/job-openings/${id}/status`, { method: "PATCH", body: JSON.stringify({ status }) });
}
export function getJobApplications(openingId: string) {
  return request<JobApplication[]>(`/api/v1/job-openings/${openingId}/applications`);
}
// Toutes les candidatures, tous postes confondus (impression RH globale).
export interface JobApplicationGlobalRow {
  id: string;
  firstName: string;
  lastName: string;
  email: string | null;
  phone: string | null;
  source: string | null;
  status: JobApplicationStatus;
  appliedAt: string;
  openingTitle: string;
  department: string | null;
}
export function listAllJobApplications(status?: string) {
  const q = status ? `?status=${encodeURIComponent(status)}` : "";
  return request<JobApplicationGlobalRow[]>(`/api/v1/job-applications${q}`);
}
export function createJobApplication(openingId: string, input: { first_name: string; last_name: string; email?: string; phone?: string; source?: string; notes?: string }) {
  return request<JobApplication>(`/api/v1/job-openings/${openingId}/applications`, { method: "POST", body: JSON.stringify(input) });
}
export function setJobApplicationStatus(id: string, status: JobApplicationStatus, notes?: string) {
  return request<JobApplication>(`/api/v1/job-applications/${id}/status`, { method: "PATCH", body: JSON.stringify({ status, notes }) });
}

// Formation — demandes, sessions & suivi de participation.
export type TrainingRequestStatus = "demandee" | "approuvee" | "refusee" | "planifiee";
export type TrainingSessionStatus = "planifiee" | "realisee" | "annulee";
export type TrainingSessionMode = "presentiel" | "distanciel";
export type TrainingParticipationStatus = "inscrit" | "present" | "absent";
export interface TrainingRequest {
  id: string;
  employee_id: string;
  employee: string;
  topic: string;
  motivation: string | null;
  status: TrainingRequestStatus;
  decided_at: string | null;
  created_at: string;
}
export interface TrainingSession {
  id: string;
  title: string;
  provider: string | null;
  theme: string | null;
  mode: TrainingSessionMode;
  session_date: string | null;
  status: TrainingSessionStatus;
  cost: string | null;
  participants_total: number;
  participants_by_status: Record<TrainingParticipationStatus, number>;
}
export interface TrainingParticipant {
  id: string;
  employee_id: string;
  employee: string;
  status: TrainingParticipationStatus;
}
export function getTrainingRequests(status?: TrainingRequestStatus) {
  return request<TrainingRequest[]>(`/api/v1/training-requests${status ? `?status=${status}` : ""}`);
}
export function createTrainingRequest(input: { employee_id: string; topic: string; motivation?: string }) {
  return request<TrainingRequest>(`/api/v1/training-requests`, { method: "POST", body: JSON.stringify(input) });
}
export function setTrainingRequestStatus(id: string, status: TrainingRequestStatus) {
  return request<TrainingRequest>(`/api/v1/training-requests/${id}/status`, { method: "PATCH", body: JSON.stringify({ status }) });
}
export function getTrainingSessions(status?: TrainingSessionStatus) {
  return request<TrainingSession[]>(`/api/v1/training-sessions${status ? `?status=${status}` : ""}`);
}
export function createTrainingSession(input: { title: string; provider?: string; theme?: string; mode?: TrainingSessionMode; session_date?: string; cost?: number }) {
  return request<TrainingSession>(`/api/v1/training-sessions`, { method: "POST", body: JSON.stringify(input) });
}
export function setTrainingSessionStatus(id: string, status: TrainingSessionStatus) {
  return request<TrainingSession>(`/api/v1/training-sessions/${id}/status`, { method: "PATCH", body: JSON.stringify({ status }) });
}
export function getTrainingParticipants(sessionId: string) {
  return request<TrainingParticipant[]>(`/api/v1/training-sessions/${sessionId}/participants`);
}
export function enrollTrainingParticipant(sessionId: string, employeeId: string) {
  return request<TrainingParticipant>(`/api/v1/training-sessions/${sessionId}/participants`, { method: "POST", body: JSON.stringify({ employee_id: employeeId }) });
}
export function setTrainingParticipantStatus(id: string, status: TrainingParticipationStatus) {
  return request<TrainingParticipant>(`/api/v1/training-participations/${id}`, { method: "PATCH", body: JSON.stringify({ status }) });
}

export function getEmployee(id: string) {
  return request<Employee & { hrContracts: unknown[]; reports: Employee[]; employeeSkills: unknown[] }>(`/api/v1/employees/${id}`);
}

export function createEmployee(input: {
  first_name: string;
  last_name: string;
  department_id?: string;
  status?: EmployeeStatus;
  position?: string;
  manager_id?: string;
  hire_date?: string;
  birth_date?: string;
  marital_status?: string;
  children_count?: number;
  phone?: string;
  email?: string;
  emergency_contact?: string;
  niu?: string;
  leave_taken_days?: number;
  account?: { username: string; email: string; password: string; role_code: string };
  // Rattachement à un compte déjà ouvert par l'administrateur (exclusif avec account).
  link_user_id?: string;
}) {
  return request<Employee>("/api/v1/employees", { method: "POST", body: JSON.stringify(input) });
}

export function updateEmployee(id: string, input: Partial<{ first_name: string; last_name: string; hire_date: string | null; department_id: string | null; status: EmployeeStatus; position: string; manager_id: string | null; birth_date: string | null; marital_status: string | null; children_count: number | null; phone: string | null; email: string | null; emergency_contact: string | null; niu: string | null; leave_taken_days: number | null }>) {
  return request<Employee>(`/api/v1/employees/${id}`, { method: "PATCH", body: JSON.stringify(input) });
}

// Notification de décision d'absence au salarié : le navigateur envoie le PDF
// (base64) ; l'ERP l'expédie par e-mail à l'adresse de contact du salarié.
export function notifyAbsenceDecision(id: string, input: { pdf_base64: string; to?: string; subject?: string; message?: string; file_name?: string }) {
  return request<{ sent: true; to: string; employee: string }>(`/api/v1/absences/${id}/notify`, { method: "POST", body: JSON.stringify(input) });
}

export function setEmployeeDeparture(id: string, date: string) {
  return request<Employee>(`/api/v1/employees/${id}/departure`, { method: "PATCH", body: JSON.stringify({ date }) });
}

export function suspendEmployee(id: string) {
  return request(`/api/v1/employees/${id}/suspend`, { method: "PATCH", body: "{}" });
}

export function reinstateEmployee(id: string) {
  return request(`/api/v1/employees/${id}/reinstate`, { method: "PATCH", body: "{}" });
}

export function getEmployeeConfidential(id: string) {
  return request<{ baseSalary?: string; notes?: string }>(`/api/v1/employees/${id}/confidential`);
}

export function updateEmployeeConfidential(id: string, input: { base_salary?: number; notes?: string }) {
  return request(`/api/v1/employees/${id}/confidential`, { method: "PATCH", body: JSON.stringify(input) });
}

export function grantRole(userId: string, roleCode: string, justification: string) {
  return request(`/api/v1/users/${userId}/roles`, { method: "POST", body: JSON.stringify({ role_code: roleCode, justification }) });
}

export function revokeRole(userRoleId: string, justification: string) {
  return request(`/api/v1/user-roles/${userRoleId}/revoke`, { method: "PATCH", body: JSON.stringify({ justification }) });
}

// Réinitialisation du mot de passe d'un compte par un administrateur (spéc.
// fonctionnelle §1) — réservé au niveau « administration ».
export function resetUserPassword(userId: string, newPassword: string) {
  return request<{ ok: true }>(`/api/v1/users/${userId}/reset-password`, {
    method: "POST",
    body: JSON.stringify({ new_password: newPassword }),
  });
}

// Utilisateurs & rôles (Ch. 2) — écran dédié de gestion des habilitations.
export interface RoleSummary {
  id: string;
  code: string;
  label: string;
  department: string | null;
}

export interface UserWithRoles {
  id: string;
  username: string;
  email: string;
  status: string;
  roles: { userRoleId: string; code: string; label: string }[];
}

export function listRoles() {
  return request<RoleSummary[]>("/api/v1/roles");
}

export function listUsersWithRoles() {
  return request<UserWithRoles[]>("/api/v1/users-with-roles");
}

// Audit des accès : qui détient une permission sensible, et via quels rôles.
export interface AccessAuditHolder {
  id: string;
  username: string;
  email: string;
  via_roles: { code: string; label: string }[];
}
export function auditAccess(permission: string) {
  return request<{ permission: string; holders: AccessAuditHolder[] }>(
    `/api/v1/access-audit?permission=${encodeURIComponent(permission)}`,
  );
}

// Profil d'accès d'un compte : ses permissions effectives et le rôle qui donne
// chacune (pour comprendre « pourquoi ce compte a tel accès »).
export interface UserAccessPermission {
  key: string;
  via_roles: { code: string; label: string }[];
}
export function getUserAccess(userId: string) {
  return request<{ id: string; username: string; permissions: UserAccessPermission[] }>(
    `/api/v1/users/${userId}/access`,
  );
}

// --- Gouvernance : comptes, matrice des droits, pôles (spéc. fonctionnelle §2/§3) ---

export function createUser(input: { username: string; email: string; password: string; role_codes?: string[] }) {
  return request<{ id: string; username: string; email: string; status: string }>("/api/v1/users", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function updateUser(id: string, patch: { username?: string; email?: string; status?: "active" | "suspended" }) {
  return request<{ id: string; username: string; email: string; status: string }>(`/api/v1/users/${id}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  });
}

export function deleteUser(id: string) {
  return request<{ ok: true }>(`/api/v1/users/${id}`, { method: "DELETE" });
}

// Se connecter en tant qu'un utilisateur (usurpation d'identité, §4).
export function impersonateUser(id: string) {
  return request<{ ok: true; impersonating: string }>(`/api/v1/users/${id}/impersonate`, { method: "POST" });
}

export function stopImpersonation() {
  return request<{ ok: true }>("/api/v1/auth/stop-impersonation", { method: "POST" });
}

// Réglage d'un droit pour tout un pôle en une opération (§3).
export function setDepartmentPermission(departmentId: string, module: string, action: string, granted: boolean) {
  return request<{ ok: true; roles_affected: number }>(`/api/v1/departments/${departmentId}/permissions`, {
    method: "POST",
    body: JSON.stringify({ module, action, granted }),
  });
}

export interface PermissionRef {
  id: string;
  module: string;
  action: string;
}

export interface RolePermissions {
  role: { id: string; code: string; label: string };
  editable: boolean;
  permissions: string[];
}

export function listPermissions() {
  return request<PermissionRef[]>("/api/v1/permissions");
}

export function getRolePermissions(roleId: string) {
  return request<RolePermissions>(`/api/v1/roles/${roleId}/permissions`);
}

export function setRolePermission(roleId: string, module: string, action: string, granted: boolean) {
  return request<{ ok: true }>(`/api/v1/roles/${roleId}/permissions`, {
    method: "POST",
    body: JSON.stringify({ module, action, granted }),
  });
}

export interface Department {
  id: string;
  code: string;
  name: string;
  isActive: boolean;
}

export function listDepartments() {
  return request<Department[]>("/api/v1/departments");
}

export function createDepartment(name: string, code?: string) {
  return request<Department>("/api/v1/departments", { method: "POST", body: JSON.stringify({ name, ...(code ? { code } : {}) }) });
}

export function deleteDepartment(id: string) {
  return request<{ ok: true }>(`/api/v1/departments/${id}`, { method: "DELETE" });
}

// --- Archivage hiérarchique (spéc. fonctionnelle §7) ---

export interface ArchiveItem {
  id: string;
  manuscriptNumber: string;
  title: string;
  publicationDate: string | null;
  isBackCatalogue: boolean;
  genre: string | null;
  collection: string | null;
  author: string | null;
  status: { code: string; label: string };
}

export function listArchives() {
  return request<ArchiveItem[]>("/api/v1/archives");
}

export interface AccessAnomaly {
  type: string;
  user_id: string;
  username: string;
  detail: string;
}

export function listAccessAnomalies() {
  return request<AccessAnomaly[]>("/api/v1/access-anomalies");
}

export interface AccessReview {
  id: string;
  label: string;
  launchedAt: string;
}

export function createAccessReview(label: string) {
  return request<AccessReview>("/api/v1/access-reviews", { method: "POST", body: JSON.stringify({ label }) });
}

export function listAccessReviews() {
  return request<AccessReview[]>("/api/v1/access-reviews");
}

export type AccessReviewDecision = "confirme" | "anomalie_signalee";

export interface AccessReviewItem {
  id: string;
  decision: AccessReviewDecision | null;
  comment: string | null;
  employee: { firstName: string; lastName: string };
  reviewer: { firstName: string; lastName: string };
}

export function listAccessReviewItems(reviewId: string, reviewer?: "me") {
  const query = reviewer ? "?reviewer=me" : "";
  return request<AccessReviewItem[]>(`/api/v1/access-reviews/${reviewId}/items${query}`);
}

export function decideAccessReviewItem(itemId: string, decision: AccessReviewDecision, comment?: string) {
  return request<AccessReviewItem>(`/api/v1/access-review-items/${itemId}`, { method: "PATCH", body: JSON.stringify({ decision, comment }) });
}

export type AbsenceType = "conge" | "maladie" | "mission" | "teletravail" | "permission" | "suspension" | "injustifiee";
export type AbsenceStatus = "en_attente" | "validee" | "refusee";

// Motif d'absence (catalogue paramétrable) — porte les règles.
export interface AbsenceReason {
  code: string;
  label: string;
  category: AbsenceType;
  paid: boolean;
  requiresJustification: boolean;
  justificationDeadlineDays: number | null;
  indicativeDaysMin: number | null;
  indicativeDaysMax: number | null;
  decrementsLeave: boolean;
  payrollDeductible: boolean;
  isFault: boolean;
  sortOrder: number;
  active: boolean;
}

export interface Absence {
  id: string;
  employeeId: string;
  employee?: { id: string; firstName: string; lastName: string; position: string | null; email?: string | null } | null;
  type: AbsenceType;
  reasonCode: string | null;
  reasonRef?: AbsenceReason | null;
  fromDate: string;
  toDate: string;
  status: AbsenceStatus;
  reason: string | null;
  approvedBy?: string | null;
  approvedByName?: string | null;
  approvedAt?: string | null;
  createdAt?: string | null;
  reference?: string | null;
}

export function createAbsence(input: { employee_id: string; type: AbsenceType; reason_code?: string; from_date: string; to_date: string; reason?: string }) {
  return request<Absence>("/api/v1/absences", { method: "POST", body: JSON.stringify(input) });
}

export function listAbsenceReasons(all = false) {
  return request<AbsenceReason[]>(`/api/v1/absence-reasons${all ? "?all=1" : ""}`);
}

export function updateAbsenceReason(code: string, patch: Partial<{
  label: string; paid: boolean; requires_justification: boolean; justification_deadline_days: number | null;
  indicative_days_min: number | null; indicative_days_max: number | null; decrements_leave: boolean;
  payroll_deductible: boolean; is_fault: boolean; active: boolean;
}>) {
  return request<AbsenceReason>(`/api/v1/absence-reasons/${code}`, { method: "PATCH", body: JSON.stringify(patch) });
}

export function listAbsences(filters?: { employee_id?: string; status?: string }) {
  const params = new URLSearchParams();
  if (filters?.employee_id) params.set("employee_id", filters.employee_id);
  if (filters?.status) params.set("status", filters.status);
  const query = params.toString() ? `?${params}` : "";
  return request<Absence[]>(`/api/v1/absences${query}`);
}

export function decideAbsence(id: string, decision: "validee" | "refusee") {
  return request<Absence>(`/api/v1/absences/${id}/decide`, { method: "PATCH", body: JSON.stringify({ decision }) });
}

export interface Workload {
  employee_id: string;
  name: string;
  tasks_in_progress: number;
  tasks_done: number;
  tasks_late: number;
  tasks_upcoming: number;
}

export function getWorkload(filters?: { department_id?: string; person_id?: string }) {
  const params = new URLSearchParams();
  if (filters?.department_id) params.set("department_id", filters.department_id);
  if (filters?.person_id) params.set("person_id", filters.person_id);
  const query = params.toString() ? `?${params}` : "";
  return request<Workload[]>(`/api/v1/workload${query}`);
}

// Ch. 5 : Direction générale — tableau de bord, recherche, alertes.
export interface DirectionDashboard {
  editorial: {
    total: number;
    by_status: { code: string; label: string; step_order: number; count: number }[];
  };
  production: {
    projects_in_progress: number;
    tasks_done: number;
    tasks_late: number;
    on_time_rate_pct: number | null;
    open_tasks_by_step: number;
  };
  commercial: {
    units_sold: number;
    revenue_total: number;
    best_sellers: { title: string; units: number; revenue: number }[];
    stock_outs: number;
  };
  financial: {
    production_cost_total: number;
    expenses_engaged: number;
    royalties_due: number;
    invoices_pending: number;
    treasury_position: number;
  } | null;
}

export function getDirectionDashboard() {
  return request<DirectionDashboard>("/api/v1/dashboards/direction");
}

export function searchGlobal(q: string) {
  return request<Manuscript[]>(`/api/v1/search?q=${encodeURIComponent(q)}`);
}

export interface Alert {
  type: string;
  priority: "faible" | "moyenne" | "elevee" | "critique";
  message: string;
  entity_type: string;
  entity_id: string;
}

export function listAlerts() {
  return request<Alert[]>("/api/v1/alerts");
}

// Ch. 5 §5.9, Ch. 20 §20.6 : centre de pilotage intelligent.
export interface Recommendation {
  id: string;
  message: string;
  priority: "faible" | "moyenne" | "elevee" | "critique";
  status: "open" | "treated" | "ignored" | "postponed";
  rule: { label: string };
  createdAt: string;
}

export function generateRecommendations() {
  return request<{ created: number }>("/api/v1/recommendations/generate", { method: "POST", body: "{}" });
}

export function listRecommendations(filters?: { status?: string; priority?: string }) {
  const params = new URLSearchParams();
  if (filters?.status) params.set("status", filters.status);
  if (filters?.priority) params.set("priority", filters.priority);
  const query = params.toString() ? `?${params}` : "";
  return request<Recommendation[]>(`/api/v1/recommendations${query}`);
}

export function decideRecommendation(id: string, status: "treated" | "ignored" | "postponed", comment?: string) {
  return request<Recommendation>(`/api/v1/recommendations/${id}`, { method: "PATCH", body: JSON.stringify({ status, comment }) });
}

// Ch. 20 : Rapports, dictionnaire d'indicateurs, explorateur.
export interface KpiDefinition {
  code: string;
  label: string;
  definition: string;
  formula: string;
  value?: unknown;
}

export function listKpis() {
  return request<KpiDefinition[]>("/api/v1/kpi");
}

export function getKpi(code: string) {
  return request<KpiDefinition>(`/api/v1/kpi/${code}`);
}

export type ReportDomain = "editorial" | "production" | "commercial" | "financier" | "rh";

export interface Report {
  id: string;
  key: string;
  label: string;
  domain: ReportDomain;
  description: string | null;
}

export function listReports() {
  return request<Report[]>("/api/v1/reports");
}

export function runReport(id: string, input?: { period_start?: string; period_end?: string }) {
  return request<{ run: { id: string; rowCount: number }; rows: unknown[] }>(`/api/v1/reports/${id}/run`, {
    method: "POST",
    body: JSON.stringify(input ?? {}),
  });
}

export function listReportRuns(id: string) {
  return request<{ id: string; generatedAt: string; rowCount: number }[]>(`/api/v1/reports/${id}/runs`);
}

export interface SavedAnalysis {
  id: string;
  label: string;
  definition: { metric: string };
}

export function createAnalysis(input: { label: string; definition: { metric: string }; shared_with?: string[] }) {
  return request<SavedAnalysis>("/api/v1/analyses", { method: "POST", body: JSON.stringify(input) });
}

export function listAnalyses() {
  return request<SavedAnalysis[]>("/api/v1/analyses");
}

export function runAnalysis(id: string) {
  return request<{ metric: string; value: unknown }>(`/api/v1/analyses/${id}/run`, { method: "POST", body: "{}" });
}

export function promoteAnalysis(id: string, key: string, domain: ReportDomain) {
  return request<Report>(`/api/v1/analyses/${id}/promote`, { method: "POST", body: JSON.stringify({ key, domain }) });
}

export function simulatePrintRun(manuscriptId: string, quantities: number[]) {
  return request<{
    manuscript_id: string;
    daily_sale_rate: number;
    simulations: { quantity: number; total_cost: number | null; unit_cost: number | null; estimated_days_to_sell_out: number | null }[];
  }>("/api/v1/simulations/print-run", { method: "POST", body: JSON.stringify({ manuscript_id: manuscriptId, quantities }) });
}

// Paramètres (table settings) : seuils, pondérations et calendriers ajustables
// sans redéploiement (Ch. 21 §21.5).
export interface AppSetting {
  key: string;
  value: unknown;
  version: number;
  updatedAt: string;
  updatedBy: string | null;
}

export function listSettings() {
  return request<AppSetting[]>("/api/v1/settings");
}

// Diagnostic de persistance : confirme que la base est joignable, à jour et
// durable (nombre réel d'enregistrements). Sert à vérifier qu'une donnée est
// bien persistée, et à détecter une base non partagée (l'identifiant d'instance
// changerait d'un rafraîchissement à l'autre).
export interface SystemDiagnostic {
  instance_id: string;
  uptime_seconds: number;
  database: { connected: boolean; server_time: string | null; latency_ms: number };
  migrations: { applied: number | null; last: string | null };
  records: { users: number; employees: number; weekly_reports: number; invoices: number; billing_orders: number; manuscripts: number };
}
export function getSystemDiagnostic() {
  return request<SystemDiagnostic>("/api/v1/system/diagnostic");
}

// Journal d'activité inviolable (Ch. 5 §5.8) — lecture seule.
export interface AuditEntry {
  id: string;
  occurredAt: string;
  username: string | null;
  action: string;
  entityType: string;
  entityId: string;
  oldValues: unknown;
  newValues: unknown;
  ipAddress: string | null;
}

export function listAuditLog(filters?: { entity_type?: string; action?: string; limit?: number; offset?: number }) {
  const params = new URLSearchParams();
  if (filters?.entity_type) params.set("entity_type", filters.entity_type);
  if (filters?.action) params.set("action", filters.action);
  if (filters?.limit) params.set("limit", String(filters.limit));
  if (filters?.offset) params.set("offset", String(filters.offset));
  const query = params.toString() ? `?${params.toString()}` : "";
  return request<{ total: number; limit: number; offset: number; entries: AuditEntry[] }>(`/api/v1/audit-log${query}`);
}

export function updateSetting(key: string, value: unknown) {
  return request<AppSetting>(`/api/v1/settings/${encodeURIComponent(key)}`, {
    method: "PATCH",
    body: JSON.stringify({ value }),
  });
}

// Identité légale de l'éditeur (imprimée sur les contrats), modifiable dans les
// Paramètres. Lecture ouverte à tout utilisateur authentifié.
export interface PublisherIdentity {
  name: string;
  desc: string;
  rc: string;
  niu: string;
  siege: string;
  tel: string;
  email: string;
  web: string;
  rep: string;
  ville: string;
  dipe?: string;
  dipe_cle?: string;
  cnps_regime?: string;
}
export function getPublisherIdentity() {
  return request<PublisherIdentity>("/api/v1/publisher-identity");
}
export function updatePublisherIdentity(identity: PublisherIdentity) {
  return request<PublisherIdentity>("/api/v1/publisher-identity", { method: "PUT", body: JSON.stringify(identity) });
}

// Cachets & signature officiels (apposés sur les lettres de décision et les
// contrats d'auteur). Images en Data URL (PNG), remplaçables par l'administration.
export interface Branding {
  cachet_editoriale: string | null;
  cachet_generale: string | null;
  signature_dg: string | null;
  dg_name: string;
  dg_title: string;
  auto_sign_contracts: boolean;
}
export type BrandingStampKey = "cachet_editoriale" | "cachet_generale" | "signature_dg";

export function getBranding() {
  return request<Branding>("/api/v1/branding");
}
export function updateBranding(patch: Partial<Pick<Branding, "dg_name" | "dg_title" | "auto_sign_contracts">>) {
  return request<Branding>("/api/v1/branding", { method: "PATCH", body: JSON.stringify(patch) });
}
export async function uploadBrandingStamp(key: BrandingStampKey, file: File) {
  const form = new FormData();
  form.append("file", file);
  const response = await fetch(`${API_BASE}/api/v1/branding/${key}`, { method: "POST", credentials: "include", body: form });
  if (!response.ok) throw new Error((await response.json().catch(() => ({}))).message ?? "Téléversement impossible.");
  return response.json() as Promise<Branding>;
}
export function clearBrandingStamp(key: BrandingStampKey) {
  return request<Branding>(`/api/v1/branding/${key}?clear=1`, { method: "POST", body: "{}" });
}

// --- Planification du projet (étape PLANIFICATION) ---------------------------
export type ProjectActivityPriority = "basse" | "normale" | "haute";
export type ProjectActivityStatus = "a_faire" | "en_cours" | "termine";
export interface ProjectPlanActivity {
  id?: string;
  label: string;
  responsible: string | null;
  location: string | null;
  start_date: string | null;
  end_date: string | null;
  priority: ProjectActivityPriority;
  status: ProjectActivityStatus;
  dependencies: string | null;
  observations: string | null;
}
export interface ProjectPlan {
  id: string;
  manager_name: string | null;
  start_date: string | null;
  end_date: string | null;
  objectives: string | null;
  notes: string | null;
  version: number;
  updated_at: string;
  pdf_generated_at: string | null;
  activities: ProjectPlanActivity[];
}
export interface ProjectPlanInput {
  manager_name?: string | null;
  start_date?: string | null;
  end_date?: string | null;
  objectives?: string | null;
  notes?: string | null;
  activities: ProjectPlanActivity[];
}
export function getProjectPlan(manuscriptId: string) {
  return request<ProjectPlan | null>(`/api/v1/manuscripts/${manuscriptId}/project-plan`);
}
export function saveProjectPlan(manuscriptId: string, input: ProjectPlanInput) {
  return request<ProjectPlan>(`/api/v1/manuscripts/${manuscriptId}/project-plan`, { method: "PUT", body: JSON.stringify(input) });
}
// Document officiel du planning (PDF conservé) : métadonnées de la carte fichier,
// dépôt (le navigateur génère le PDF et le conserve), et URL de consultation /
// téléchargement.
export interface ProjectPlanDocument {
  has_file: boolean;
  version_id?: string;
  version_number?: number;
  file_size?: number;
  mime_type?: string;
  deposited_at?: string;
  deposited_by?: string | null;
}
export function getProjectPlanDocument(manuscriptId: string) {
  return request<ProjectPlanDocument>(`/api/v1/manuscripts/${manuscriptId}/project-plan/document`);
}
export async function uploadProjectPlanDocument(manuscriptId: string, bytes: Uint8Array, filename: string) {
  const form = new FormData();
  form.append("file", new Blob([bytes as unknown as BlobPart], { type: "application/pdf" }), filename);
  const response = await fetch(`${API_BASE}/api/v1/manuscripts/${manuscriptId}/project-plan/document`, { method: "POST", credentials: "include", body: form });
  if (!response.ok) throw new Error((await response.json().catch(() => ({}))).message ?? "Conservation du planning impossible.");
  return response.json() as Promise<{ has_file: boolean; version_number: number; deposited_at: string }>;
}
export function projectPlanDocumentUrl(manuscriptId: string, opts?: { download?: boolean }): string {
  return `${API_BASE}/api/v1/manuscripts/${manuscriptId}/project-plan/document/download${opts?.download ? "?download=1" : ""}`;
}

// --- Module « Présences & Temps de travail » (évolution, incrément 1) --------
export type WorkScheduleScope = "company" | "department" | "employee";

export interface WorkSchedule {
  id: string;
  scope: WorkScheduleScope;
  department_id: string | null;
  employee_id: string | null;
  day_start: string;
  lunch_start: string;
  lunch_end: string;
  day_end: string;
  working_days: string;
  effective_from: string;
  active: boolean;
  label: string | null;
}

export interface ResolvedSchedule {
  day_start: string;
  lunch_start: string;
  lunch_end: string;
  day_end: string;
  working_days: string;
  source: "employee" | "department" | "company" | "default";
}

export interface PublicHoliday {
  id: string;
  day: string;
  label: string;
}

export interface AttendanceEvent {
  id: string;
  kind: "in" | "out";
  source: string;
  occurred_at: string;
  ip_address: string | null;
  device: string | null;
}

export function getResolvedSchedule(employeeId?: string) {
  const qs = employeeId ? `?employee_id=${employeeId}` : "";
  return request<ResolvedSchedule>(`/api/v1/attendance/work-schedule${qs}`);
}

export function listWorkSchedules() {
  return request<WorkSchedule[]>(`/api/v1/attendance/work-schedules`);
}

export function createWorkSchedule(input: {
  scope: WorkScheduleScope;
  department_id?: string;
  employee_id?: string;
  day_start: string;
  lunch_start: string;
  lunch_end: string;
  day_end: string;
  working_days: string;
  label?: string;
}) {
  return request<WorkSchedule>(`/api/v1/attendance/work-schedules`, { method: "POST", body: JSON.stringify(input) });
}

export function updateWorkSchedule(
  id: string,
  input: Partial<{ day_start: string; lunch_start: string; lunch_end: string; day_end: string; working_days: string; active: boolean; label: string }>,
) {
  return request<WorkSchedule>(`/api/v1/attendance/work-schedules/${id}`, { method: "PATCH", body: JSON.stringify(input) });
}

export function listHolidays() {
  return request<PublicHoliday[]>(`/api/v1/attendance/holidays`);
}

export function createHoliday(input: { day: string; label: string }) {
  return request<PublicHoliday>(`/api/v1/attendance/holidays`, { method: "POST", body: JSON.stringify(input) });
}

export function listAttendanceEvents(params?: { employee_id?: string; from?: string; to?: string }) {
  const qs = new URLSearchParams(params as Record<string, string>).toString();
  return request<AttendanceEvent[]>(`/api/v1/attendance/events${qs ? `?${qs}` : ""}`);
}

// Calculs de présence (incrément 2) — journée et synthèse de période.
export interface DayResult {
  date: string;
  is_working_day: boolean;
  is_holiday: boolean;
  has_data: boolean;
  first_in_min: number | null;
  last_out_min: number | null;
  presence_minutes: number;
  worked_minutes: number;
  expected_minutes: number;
  late_minutes: number;
  early_leave_minutes: number;
  overtime_minutes: number;
  interruption_minutes: number;
  absent_full_day: boolean;
  justified: boolean;
  nature: string | null;
}

export interface AttendanceSummary {
  from: string;
  to: string;
  days: DayResult[];
  // Vrai si le compte connecté n'est rattaché à aucune fiche employé.
  no_employee?: boolean;
  totals: {
    worked_minutes: number;
    expected_minutes: number;
    late_minutes: number;
    early_leave_minutes: number;
    overtime_minutes: number;
    interruption_minutes: number;
    days_worked: number;
    days_absent_unjustified: number;
    days_absent_justified: number;
  };
}

export function getAttendanceDaily(params?: { employee_id?: string; date?: string }) {
  const qs = new URLSearchParams(params as Record<string, string>).toString();
  return request<DayResult | null>(`/api/v1/attendance/daily${qs ? `?${qs}` : ""}`);
}

export function getAttendanceSummary(params?: { employee_id?: string; from?: string; to?: string }) {
  const qs = new URLSearchParams(params as Record<string, string>).toString();
  return request<AttendanceSummary>(`/api/v1/attendance/summary${qs ? `?${qs}` : ""}`);
}

// Règles de retenues (incrément 3) — paramétrables et versionnées.
export type DeductionMethod = "prorata" | "round_half_hour" | "round_hour" | "custom";
export interface DeductionRule {
  id: string;
  per_minute: number | null;
  per_half_hour: number;
  per_hour: number;
  daily_cap: number | null;
  monthly_cap: number | null;
  method: DeductionMethod;
  effective_from: string;
  active: boolean;
  label: string | null;
}

export function listDeductionRules() {
  return request<DeductionRule[]>(`/api/v1/attendance/deduction-rules`);
}
export function createDeductionRule(input: {
  per_minute?: number;
  per_half_hour: number;
  per_hour: number;
  daily_cap?: number;
  monthly_cap?: number;
  method: DeductionMethod;
  label?: string;
}) {
  return request<DeductionRule>(`/api/v1/attendance/deduction-rules`, { method: "POST", body: JSON.stringify(input) });
}
export function updateDeductionRule(id: string, input: { active?: boolean; label?: string }) {
  return request<DeductionRule>(`/api/v1/attendance/deduction-rules/${id}`, { method: "PATCH", body: JSON.stringify(input) });
}

// Anomalies & workflow de validation (incrément 4).
export type AnomalyStatus = "en_attente" | "en_analyse" | "validee" | "rejetee" | "corrigee" | "annulee";
export type AnomalyType = "retard" | "depart_anticipe" | "absence" | "incoherence" | "absence_connexion" | "absence_deconnexion" | "duree_anormale";
export type AnomalyAction = "analyser" | "valider" | "rejeter" | "corriger" | "annuler" | "demander_correction";

export interface AttendanceAnomaly {
  id: string;
  employee_id: string;
  employee_name?: string;
  day: string;
  type: AnomalyType;
  minutes: number | null;
  detail: string | null;
  status: AnomalyStatus;
  justification_motif: string | null;
  justification_comment: string | null;
  resolved_at: string | null;
}

export interface ValidationLevel {
  code: string;
  label: string;
  position: number;
  mode: "obligatoire" | "facultatif" | "desactive";
}

export function listAnomalies(params?: { status?: string; employee_id?: string; from?: string; to?: string }) {
  const qs = new URLSearchParams(params as Record<string, string>).toString();
  return request<AttendanceAnomaly[]>(`/api/v1/attendance/anomalies${qs ? `?${qs}` : ""}`);
}
export function scanAnomalies(params: { employee_id: string; from?: string; to?: string }) {
  const qs = new URLSearchParams(params as Record<string, string>).toString();
  return request<{ from: string; to: string; detected: number; created: number }>(`/api/v1/attendance/anomalies/scan?${qs}`, { method: "POST" });
}
export function justifyAnomaly(id: string, input: { motif: string; comment?: string; document_id?: string }) {
  return request<AttendanceAnomaly>(`/api/v1/attendance/anomalies/${id}/justify`, { method: "POST", body: JSON.stringify(input) });
}
export function decideAnomaly(id: string, input: { action: AnomalyAction; comment?: string }) {
  return request<AttendanceAnomaly>(`/api/v1/attendance/anomalies/${id}/decision`, { method: "POST", body: JSON.stringify(input) });
}
export function listValidationLevels() {
  return request<ValidationLevel[]>(`/api/v1/attendance/validation-levels`);
}
export function updateValidationLevel(code: string, input: { mode?: string; position?: number; label?: string }) {
  return request<ValidationLevel>(`/api/v1/attendance/validation-levels/${code}`, { method: "PUT", body: JSON.stringify(input) });
}

// Rapports & tableau de bord de présence (incrément 5).
export interface AttendanceDashboard {
  date: string;
  headcount: number;
  present_today: number;
  absent_today: number;
  late_today: number;
  early_leave_today: number;
  overtime_minutes_today: number;
  presence_rate_pct: number | null;
  absenteeism_rate_pct: number | null;
  deduction_month_total: number;
  overtime_minutes_month: number;
}

export interface ReportRow {
  employee_id: string;
  employee_name: string;
  department: string | null;
  worked_minutes: number;
  expected_minutes: number;
  late_minutes: number;
  early_leave_minutes: number;
  overtime_minutes: number;
  days_worked: number;
  days_absent_unjustified: number;
  days_absent_justified: number;
  deduction_proposed: number;
}

export interface MonthlyReport {
  from: string;
  to: string;
  headcount: number;
  rows: ReportRow[];
  totals: {
    worked_minutes: number;
    late_minutes: number;
    early_leave_minutes: number;
    overtime_minutes: number;
    days_absent_unjustified: number;
    deduction_total: number;
  };
}

export function getAttendanceDashboard(date?: string) {
  return request<AttendanceDashboard>(`/api/v1/attendance/dashboard${date ? `?date=${date}` : ""}`);
}
export function getMonthlyReport(params?: { from?: string; to?: string; department_id?: string }) {
  const qs = new URLSearchParams(params as Record<string, string>).toString();
  return request<MonthlyReport>(`/api/v1/attendance/report/monthly${qs ? `?${qs}` : ""}`);
}

// Consolidation vers la paie (incrément 6).
export interface PayrollRubric { code: string; label: string; enabled: boolean }
export interface PayrollLine {
  employee_id: string;
  employee_name: string;
  worked_minutes: number;
  late_minutes: number;
  early_leave_minutes: number;
  overtime_minutes: number;
  days_worked: number;
  days_absent_unjustified: number;
  deduction_proposed: number;
}
export interface PayrollPeriod {
  period_key: string;
  from: string;
  to: string;
  status: "brouillon" | "valide" | "gele" | "transmis";
  mode: string;
  validated_at: string | null;
  frozen_at: string | null;
  transmitted_at: string | null;
  rubrics: PayrollRubric[];
  totals: { worked_minutes: number; overtime_minutes: number; days_absent_unjustified: number; deduction_total: number };
  lines: PayrollLine[];
}

export function getPayrollRubrics() {
  return request<PayrollRubric[]>(`/api/v1/attendance/payroll/rubrics`);
}
export function setPayrollRubric(code: string, enabled: boolean) {
  return request<PayrollRubric>(`/api/v1/attendance/payroll/rubrics/${code}`, { method: "PATCH", body: JSON.stringify({ enabled }) });
}
export function getPayrollMode() {
  return request<{ mode: string }>(`/api/v1/attendance/payroll/mode`);
}
export function setPayrollMode(mode: "auto" | "manuel") {
  return request<{ mode: string }>(`/api/v1/attendance/payroll/mode`, { method: "PUT", body: JSON.stringify({ mode }) });
}
// ── Primes du mois (module RH, intégré à la paie) ───────────────────────────
export type PrimeType = "rendement" | "transport" | "exceptionnelle" | "responsabilite" | "autre";
export type PrimeStatus = "a_valider" | "validee" | "annulee";
export interface Prime {
  id: string;
  employee_id: string;
  employee_name: string | null;
  period: string;
  type: PrimeType;
  amount: number;
  motif: string | null;
  date_awarded: string;
  observation: string | null;
  status: PrimeStatus;
  validated_at: string | null;
  created_at: string;
}

export function listPrimes(filters?: { period?: string; employee_id?: string }) {
  const params = new URLSearchParams();
  if (filters?.period) params.set("period", filters.period);
  if (filters?.employee_id) params.set("employee_id", filters.employee_id);
  const query = params.toString() ? `?${params}` : "";
  return request<Prime[]>(`/api/v1/primes${query}`);
}
export function createPrime(input: { employee_id: string; period: string; type: PrimeType; amount: number; motif?: string; date_awarded?: string; observation?: string }) {
  return request<Prime>("/api/v1/primes", { method: "POST", body: JSON.stringify(input) });
}
export function updatePrime(id: string, input: Partial<{ period: string; type: PrimeType; amount: number; motif: string | null; date_awarded: string; observation: string | null }>) {
  return request<Prime>(`/api/v1/primes/${id}`, { method: "PATCH", body: JSON.stringify(input) });
}
export function deletePrime(id: string) {
  return request<void>(`/api/v1/primes/${id}`, { method: "DELETE" });
}
export function validatePrime(id: string) {
  return request<Prime>(`/api/v1/primes/${id}/validate`, { method: "POST", body: "{}" });
}
export function cancelPrime(id: string) {
  return request<Prime>(`/api/v1/primes/${id}/cancel`, { method: "POST", body: "{}" });
}

export function preparePayroll(periodKey: string) {
  return request<{ period_key: string; status: string; lines: number }>(`/api/v1/attendance/payroll/${periodKey}/prepare`, { method: "POST" });
}
export function getPayrollPeriod(periodKey: string) {
  return request<PayrollPeriod>(`/api/v1/attendance/payroll/${periodKey}`);
}
export function validatePayroll(periodKey: string) {
  return request<{ status: string }>(`/api/v1/attendance/payroll/${periodKey}/validate`, { method: "POST" });
}
export function freezePayroll(periodKey: string) {
  return request<{ status: string }>(`/api/v1/attendance/payroll/${periodKey}/freeze`, { method: "POST" });
}
export function transmitPayroll(periodKey: string) {
  return request<{ status: string; transmitted: number }>(`/api/v1/attendance/payroll/${periodKey}/transmit`, { method: "POST" });
}

// Module Paie natif (D-007) — paramètres versionnés + interrupteur.
export interface PayrollRateSet {
  id: string;
  effective_from: string;
  label: string | null;
  active: boolean;
  change_reason?: string | null;
  created_at?: string | null;
  created_by?: string | null;
  cnps: { vid_sal_pct: number; vid_pat_pct: number; pf_pct: number; at_pct: number; ceiling: number };
  fiscal: { abat_pct: number; abat_fixe: number; cac_pct: number; cfc_sal_pct: number; cfc_pat_pct: number; fne_pct: number };
  misc: { coef_assiette: number; heures_mois: number; anc_def_pct: number };
  irpp: { t1_ceiling: number; t1_pct: number; t2_ceiling: number; t2_pct: number; t3_ceiling: number; t3_pct: number; t4_pct: number };
  tc_rav: { seuil1: number; tc1: number; rav1: number; seuil2: number; tc2: number; rav2: number; tc3: number; rav3: number };
  // Barème des avantages en nature (CGI art. 33), en fraction du brut taxable.
  avantages_nature?: { logement: number; electricite: number; eau: number; domestique: number; vehicule: number; nourriture: number };
}
export type PayrollRateSetInput = Omit<PayrollRateSet, "id" | "active" | "created_at" | "created_by">;

// Catalogue des éléments de salaire (traitement fiscal / CNPS) — guide + réglage.
export interface SalaryElement {
  code: string;
  label: string;
  category: string;
  category_label: string;
  fiscal_status: "taxable" | "non_taxable" | "partiel";
  fiscal_label: string;
  cnps_status: "cotisable" | "non_cotisable" | "partiel";
  cnps_label: string;
  legal_ref: string | null;
  active: boolean;
  in_force: boolean;
  effective_from: string | null;
}
export interface SalaryElementsConfig {
  elements: SalaryElement[];
  fiscal_statuses: { value: string; label: string }[];
  cnps_statuses: { value: string; label: string }[];
}
export function getSalaryElements(all = false) {
  return request<SalaryElementsConfig>(`/api/v1/payroll/salary-elements${all ? "?all=1" : ""}`);
}
export function updateSalaryElement(code: string, patch: Partial<{ label: string; fiscal_status: string; cnps_status: string; legal_ref: string | null; active: boolean; in_force: boolean; effective_from: string | null }>) {
  return request<{ code: string; fiscal_status: string; cnps_status: string; active: boolean; in_force: boolean; effective_from: string | null }>(`/api/v1/payroll/salary-elements/${code}`, { method: "PATCH", body: JSON.stringify(patch) });
}

export function getPayrollConfig() {
  return request<{ internal_enabled: boolean }>(`/api/v1/payroll/config`);
}
export function setPayrollConfig(internal_enabled: boolean) {
  return request<{ internal_enabled: boolean }>(`/api/v1/payroll/config`, { method: "PUT", body: JSON.stringify({ internal_enabled }) });
}
export function listPayrollRateSets() {
  return request<PayrollRateSet[]>(`/api/v1/payroll/rate-sets`);
}
export function getPayrollRateSet(date?: string) {
  return request<PayrollRateSet>(`/api/v1/payroll/rate-set${date ? `?date=${date}` : ""}`);
}
export function createPayrollRateSet(body: PayrollRateSetInput) {
  return request<PayrollRateSet>(`/api/v1/payroll/rate-sets`, { method: "POST", body: JSON.stringify(body) });
}

// Formules de calcul modifiables par le RH (D-007).
export interface PayrollFormula {
  code: string;
  label: string;
  description: string;
  variables: string[];
  expression: string;
  default_expression: string;
  custom: boolean;
  change_reason: string | null;
  updated_at: string | null;
  updated_by: string | null;
}
export function listPayrollFormulas() {
  return request<PayrollFormula[]>(`/api/v1/payroll/formulas`);
}
export function testPayrollFormula(code: string, expression: string) {
  return request<{ ok: boolean; sample: Record<string, number>; default_result: number; result?: number; error?: string }>(
    `/api/v1/payroll/formulas/${code}/test`,
    { method: "POST", body: JSON.stringify({ expression }) },
  );
}
export function updatePayrollFormula(code: string, body: { custom: boolean; expression?: string; change_reason: string }) {
  return request<PayrollFormula>(`/api/v1/payroll/formulas/${code}`, { method: "PUT", body: JSON.stringify(body) });
}

// Relevé des connexions ERP (outil indicatif d'arbitrage RH, sans impact paie).
export interface ErpConnectionDay {
  date: string;
  weekday: number;
  has_connection: boolean;
  first_login: string | null;
  last_logout: string | null;
  nb_logins: number;
  nb_logouts: number;
}
export interface ErpConnectionRecord {
  employee: { id: string; name: string; has_erp_account: boolean };
  month: string;
  days: ErpConnectionDay[];
  recap: { days_in_month: number; days_with_connection: number; total_logins: number; total_logouts: number };
  notice: string;
}
export function getErpConnections(employeeId: string, month: string) {
  return request<ErpConnectionRecord>(`/api/v1/hr/erp-connections?employee_id=${employeeId}&month=${month}`);
}

// i18n : langue d'interface mémorisée sur le profil (fr|en).
export function setMyLanguage(language: "fr" | "en") {
  return request<{ language: string }>(`/api/v1/me/language`, { method: "PATCH", body: JSON.stringify({ language }) });
}

// Fiche paie de l'employé (D-007, incrément 2).
export interface PayrollProfile {
  matricule: string | null;
  email: string | null;
  cnps_number: string | null;
  niu: string | null;
  category: string | null;
  payment_mode: string | null;
  account_number: string | null;
  gross_contractual: number;
  base_pct: number;
  base_salary: number;
  complements: number;
  fiscal_base: number | null;
  fiscal_parts: number;
  apply_fiscal_parts: boolean;
  seniority_years: number;
  seniority_rate: number | null;
  seniority_threshold: number | null;
  apply_seniority: boolean;
}
export type PayrollProfileInput = Omit<PayrollProfile, "base_salary" | "complements">;

export function getPayrollProfile(employeeId: string) {
  return request<{ employee: { id: string; name: string }; profile: PayrollProfile | null }>(`/api/v1/payroll/employees/${employeeId}/profile`);
}
export function savePayrollProfile(employeeId: string, input: PayrollProfileInput, modificationReason?: string) {
  return request<PayrollProfile>(`/api/v1/payroll/employees/${employeeId}/profile`, {
    method: "PUT",
    body: JSON.stringify({ ...input, modification_reason: modificationReason || undefined }),
  });
}

// Calcul du bulletin (D-007, incrément 3).
export interface Payslip {
  base: number; complements: number; prime_anciennete: number; retenue_absence: number;
  salaire_brut: number; assiette_fiscale: number; avantages_nature?: number; cnps_cotisable_total: number; assiette_cnps: number;
  pvid_salarie: number; pvid_patronal: number; prestations_familiales: number; accidents_travail: number;
  cfc_salarie: number; cfc_patronal: number; fne: number; taxe_communale: number; rav: number;
  base_irpp_annuelle: number; irpp: number; irpp_cac: number;
  total_retenues_internes: number; total_retenues_salariales: number; total_charges_patronales: number;
  net_a_payer: number; cout_employeur: number;
}
// Taux d'affichage du bulletin (colonne « Taux » du modèle moteur), en fractions.
export interface PayslipRates {
  vid_sal: number; vid_pat: number; pf: number; at: number;
  cfc_sal: number; cfc_pat: number; fne: number; cac: number;
  // Barème des avantages en nature (fractions du brut taxable) — présent sur la
  // réponse du mois, sert à l'évaluation automatique des lignes « avantage en nature ».
  avantages_nature?: { logement: number; electricite: number; eau: number; domestique: number; vehicule: number; nourriture: number };
}
export interface PayslipResult {
  employee: { id: string; name: string };
  period: string;
  rate_set_effective_from: string;
  rates: PayslipRates;
  payslip: Payslip;
  // Témoin indicatif du cahier de présence — n'est PAS appliqué au net.
  attendance_witness: number;
}
export function getPayslip(
  employeeId: string,
  period: string,
  deductions?: { retenue_absence?: number; avance?: number; pret?: number; retard?: number; autres?: number },
) {
  const qs = new URLSearchParams({ period });
  if (deductions) {
    for (const [k, v] of Object.entries(deductions)) {
      if (v != null && v > 0) qs.set(k, String(v));
    }
  }
  return request<PayslipResult>(`/api/v1/payroll/employees/${employeeId}/payslip?${qs.toString()}`);
}

// Retenues du mois mémorisées par employé et par mois (bulletin unitaire).
export interface MonthlyDeductions {
  period: string;
  primes: number; // gain imposable du mois
  heures_sup: number; // gain imposable du mois
  retenue_absence: number;
  avance: number;
  pret: number;
  retard: number;
  autres: number;
  sanction: number; // saisie uniquement dans la grille mensuelle (lecture seule ici)
  extra_lines: PayrollExtraLine[]; // lignes libres (gérées dans la grille)
  status: "brouillon" | "soumis_dg" | "valide" | null;
  locked: boolean; // true dès que le mois est soumis/validé
  saved: boolean;
  // Retenue automatique des absences non payées (temps 2) : interrupteur + suggestion.
  auto_absence_enabled: boolean;
  suggested_retenue_absence: number;
  unpaid_absence_days: number;
}

export function getMonthlyDeductions(employeeId: string, period: string) {
  return request<MonthlyDeductions>(`/api/v1/payroll/employees/${employeeId}/deductions?period=${period}`);
}

// Interrupteur RH « retenue automatique des absences non payées ».
export function getAbsenceAutoDeduction() {
  return request<{ enabled: boolean }>("/api/v1/payroll/absence-auto-deduction");
}
export function setAbsenceAutoDeduction(enabled: boolean) {
  return request<{ enabled: boolean }>("/api/v1/payroll/absence-auto-deduction", { method: "PUT", body: JSON.stringify({ enabled }) });
}

export function saveMonthlyDeductions(
  employeeId: string,
  period: string,
  amounts: { primes?: number; heures_sup: number; retenue_absence: number; avance: number; pret: number; retard: number; autres: number },
) {
  return request<MonthlyDeductions>(`/api/v1/payroll/employees/${employeeId}/deductions`, {
    method: "PUT",
    body: JSON.stringify({ period, ...amounts }),
  });
}

// Cycle mensuel de paie (grille éditable → validation DG). Étape 1 : préparer le
// mois, saisir les éléments variables par salarié, net recalculé automatiquement.
export interface PayrollMonthElements {
  primes: number; heures_sup: number; retenue_absence: number;
  retard: number; avance: number; pret: number; sanction: number; autres: number;
}
// Ligne libre ajoutée par le RH au bulletin (gain imposable ou retenue nette).
export interface PayrollExtraLine {
  label: string;
  kind: "gain" | "retenue";
  amount: number;
  // Rubrique du catalogue rattachée à cette ligne (Niveau 2, étape B). Quand elle
  // est « en vigueur », son traitement fiscal/CNPS est appliqué automatiquement ;
  // sinon la ligne reste un gain/retenue libre classique.
  element_code?: string;
  // Avantage en nature évalué au barème (logement 15 %, véhicule 10 %/véh…) :
  // le montant est calculé par le moteur (% du brut taxable), non saisi à la main.
  bareme_type?: "logement" | "electricite" | "eau" | "domestique" | "vehicule" | "nourriture";
  quantity?: number;
}
export interface PayrollMonthLine {
  employee_id: string;
  employee_name: string;
  matricule: string | null;
  cnps_number: string | null;
  niu: string | null;
  fiscal_parts: number;
  department: string | null;
  position: string | null;
  hire_date: string | null;
  birth_date: string | null;
  marital_status: string | null;
  children_count: number | null;
  phone: string | null;
  emergency_contact: string | null;
  leave_taken: number | null;
  contract_type: string | null;
  category: string | null;
  email: string | null;
  extra_lines?: PayrollExtraLine[];
  payment_mode: string | null;
  account_number: string | null;
  leave_balance: number;
  // Salaire de la PÉRIODE, figé sur la ligne du mois (indépendant des autres mois).
  period_base_salary?: number;
  period_gross_contractual?: number;
  elements: PayrollMonthElements;
  note: string | null;
  net_a_payer: number;
  salaire_brut: number;
  total_retenues_salariales: number;
  total_charges_patronales: number;
  cout_employeur: number;
  payslip: Payslip;
}
export type PayrollMonthStatus = "brouillon" | "soumis_dg" | "valide";
export interface PayrollMonth {
  exists: boolean;
  period: string;
  status?: PayrollMonthStatus;
  validated_at?: string | null;
  submitted_at?: string | null;
  return_reason?: string | null;
  returned_at?: string | null;
  rate_effective_from?: string;
  rates?: PayslipRates;
  lines?: PayrollMonthLine[];
  totals?: { brut: number; net: number; cout: number };
  // Employés sans fiche paie (exclus de la grille tant que leur fiche n'existe pas).
  missing_profiles?: { employee_id: string; name: string; department: string | null; has_fiche?: boolean }[];
}
export function preparePayrollMonth(period: string) {
  return request<{ period: string; status: PayrollMonthStatus }>(`/api/v1/payroll/monthly/${period}/prepare`, { method: "POST" });
}
// Soumission de la paie au Directeur général (RH) : brouillon → soumis_dg.
export function submitPayrollMonth(period: string) {
  return request<{ period: string; status: "soumis_dg" }>(`/api/v1/payroll/monthly/${period}/submit`, { method: "POST" });
}
// Retour de la paie au RH pour correction (DG), motif obligatoire.
export function returnPayrollMonth(period: string, reason: string) {
  return request<{ period: string; status: "brouillon"; return_reason: string }>(`/api/v1/payroll/monthly/${period}/return`, { method: "POST", body: JSON.stringify({ reason }) });
}
export function getPayrollMonth(period: string) {
  return request<PayrollMonth>(`/api/v1/payroll/monthly/${period}`);
}
// « Mois de travail » par défaut : le mois le plus récent encore ouvert
// (brouillon / soumis DG), sinon le mois calendaire — pour que la finalisation
// d'un mois faite le mois suivant ne s'impute pas au mauvais mois.
export interface PayrollWorkingPeriod { period: string; calendar_month: string; is_past: boolean; open_status: string | null }
export function getPayrollWorkingPeriod() {
  return request<PayrollWorkingPeriod>("/api/v1/payroll/working-period");
}

// DIPE mensuel CNPS : colonnes exactes du formulaire de télédéclaration.
export interface DipeRow {
  matricule_assure: string;
  nb_jours: number;
  salaire_brut: number;
  elements_exceptionnels: number;
  salaire_taxable: number;
  cotisable_total: number;
  cotisable_plafonne: number;
  irpp: number;
  matricule_interne: string;
  nom_prenom: string;
}
export type DipeIrppMode = "irpp_cac" | "irpp";
export interface DipeMonth {
  period: string;
  annee: number;
  mois: number;
  n_dipe: string;
  cle: string;
  regime: string;
  irpp_mode: DipeIrppMode;
  irpp_label: string;
  effectif: number;
  rows: DipeRow[];
  totals: { salaire_brut: number; salaire_taxable: number; cotisable_total: number; cotisable_plafonne: number; irpp: number };
  run_status?: "brouillon" | "soumis_dg" | "valide" | null;
  official?: boolean;
  official_label?: string;
  closed: boolean;
}
export function getPayrollDipe(period: string, irppMode: DipeIrppMode = "irpp_cac") {
  return request<DipeMonth>(`/api/v1/payroll/dipe?period=${encodeURIComponent(period)}&irpp_mode=${irppMode}`);
}

// Suivi de prise en charge de la paie par le DAF (Temps 2).
export interface PayrollHandoffItem { key: string; label: string; done: boolean; at: string | null; by: string | null; ref: string | null }
export interface PayrollTimelineStep { step: string; label: string; at: string; by: string | null; note: string | null }
export interface PayrollHandoff {
  period: string;
  run_status: "brouillon" | "soumis_dg" | "valide" | null;
  validated: boolean;
  closed: boolean;
  all_items_done: boolean;
  items: PayrollHandoffItem[];
  timeline: PayrollTimelineStep[];
}
export interface PayrollHandoffInput {
  salaries_paid?: boolean;
  cnps_declared?: boolean;
  cnps_ref?: string | null;
  tax_declared?: boolean;
  tax_ref?: string | null;
  archived?: boolean;
}
export function getPayrollHandoff(period: string) {
  return request<PayrollHandoff>(`/api/v1/payroll/monthly/${encodeURIComponent(period)}/handoff`);
}
export function updatePayrollHandoff(period: string, input: PayrollHandoffInput) {
  return request<{ period: string; closed: boolean }>(`/api/v1/payroll/monthly/${encodeURIComponent(period)}/handoff`, { method: "PUT", body: JSON.stringify(input) });
}
export function closePayrollHandoff(period: string) {
  return request<{ period: string; closed: boolean }>(`/api/v1/payroll/monthly/${encodeURIComponent(period)}/handoff/close`, { method: "POST" });
}
export function reopenPayrollHandoff(period: string) {
  return request<{ period: string; closed: boolean }>(`/api/v1/payroll/monthly/${encodeURIComponent(period)}/handoff/reopen`, { method: "POST" });
}
export function savePayrollMonthLine(period: string, employeeId: string, elements: PayrollMonthElements, note?: string | null, extraLines?: PayrollExtraLine[], periodBase?: { base_salary?: number; gross_contractual?: number }) {
  // Les primes sont gérées par le module « Primes du mois » (source unique) : on
  // ne renvoie jamais `primes` depuis la grille, pour ne pas écraser le total
  // des primes validées reporté sur la ligne.
  const { primes: _primes, ...rest } = elements;
  return request<{ ok: boolean }>(`/api/v1/payroll/monthly/${period}/lines/${employeeId}`, { method: "PATCH", body: JSON.stringify({ ...rest, note: note ?? null, extra_lines: extraLines ?? [], ...(periodBase ?? {}) }) });
}
// Retire la fiche de paie d'un salarié pour CE mois (période ouverte).
export function deletePayrollMonthLine(period: string, employeeId: string) {
  return request<{ ok: boolean }>(`/api/v1/payroll/monthly/${period}/lines/${employeeId}`, { method: "DELETE" });
}
// Validation définitive du mois par le Directeur général (obligatoire avant impression).
export function validatePayrollMonth(period: string) {
  return request<{ period: string; status: "valide" }>(`/api/v1/payroll/monthly/${period}/validate`, { method: "POST" });
}
export function reopenPayrollMonth(period: string, reason?: string) {
  return request<{ period: string; status: "brouillon"; return_reason: string | null }>(`/api/v1/payroll/monthly/${period}/reopen`, {
    method: "POST",
    body: JSON.stringify(reason ? { reason } : {}),
  });
}

// Réouverture EXCEPTIONNELLE d'une paie verrouillée (ch. 23) : demande RH → décision DG.
export interface ReopenRequest {
  id: string;
  status: "en_attente" | "autorisee" | "refusee";
  element: string;
  old_value: string | null;
  requested_correction: string;
  reason: string;
  employee_id: string | null;
  employee_name: string | null;
  requested_by: string | null;
  requested_at: string;
  decided_by: string | null;
  decided_at: string | null;
  decision_reason: string | null;
}
export function requestPayrollReopen(period: string, body: { employee_id?: string | null; element: string; old_value?: string | null; requested_correction: string; reason: string }) {
  return request<{ id: string; status: string }>(`/api/v1/payroll/monthly/${period}/reopen-request`, { method: "POST", body: JSON.stringify(body) });
}
export function listPayrollReopenRequests(period: string) {
  return request<ReopenRequest[]>(`/api/v1/payroll/monthly/${period}/reopen-requests`);
}
export function decidePayrollReopen(id: string, decision: "autorisee" | "refusee", decisionReason?: string) {
  return request<{ id: string; status: string }>(`/api/v1/payroll/reopen-requests/${id}/decide`, { method: "POST", body: JSON.stringify({ decision, decision_reason: decisionReason }) });
}
export function previewPayslipEmail(employeeId: string, period: string, message: string, retenueAbsence = 0) {
  return request<{ subject: string; html: string; default_to: string | null }>(`/api/v1/payroll/employees/${employeeId}/payslip/email`, { method: "POST", body: JSON.stringify({ period, message, preview: true, retenue_absence: retenueAbsence }) });
}
export function sendPayslipEmail(employeeId: string, period: string, message: string, to: string, pdfBase64?: string, retenueAbsence = 0) {
  return request<{ sent: boolean; to: string; dispatch_id?: string; status?: string }>(`/api/v1/payroll/employees/${employeeId}/payslip/email`, { method: "POST", body: JSON.stringify({ period, message, to, pdf_base64: pdfBase64, retenue_absence: retenueAbsence }) });
}
export interface PayslipDispatch {
  id: string;
  period: string;
  recipient: string;
  status: "pending" | "sent" | "failed";
  error: string | null;
  has_pdf: boolean;
  created_at: string;
}
export function getPayslipDispatches(employeeId: string, period?: string) {
  return request<PayslipDispatch[]>(`/api/v1/payroll/employees/${employeeId}/payslip/dispatches${period ? `?period=${period}` : ""}`);
}

// Livre de paie & clôture (D-007, incrément 5).
export interface RegisterLine {
  employee_id: string; employee_name: string; matricule: string | null; cnps_number: string | null; niu: string | null;
  salaire_brut: number; assiette_cnps: number; pvid_salarie: number; pvid_patronal: number;
  prestations_familiales: number; accidents_travail: number; cfc_salarie: number; cfc_patronal: number;
  fne: number; taxe_communale: number; rav: number; irpp_cac: number;
  total_retenues_salariales: number; total_charges_patronales: number; net_a_payer: number; cout_employeur: number;
}
export interface PayrollRegister {
  period: string; rate_effective_from: string; closed: boolean; closed_at: string | null;
  lines: RegisterLine[]; totals: { brut: number; net: number; charges_pat: number };
  // Source des montants : le mois préparé (grille) s'il existe, sinon les fiches.
  monthly_status: PayrollMonthStatus | null;
  // Contrôle de cohérence (§7) : écarts entre le net du bulletin (recalculé) et
  // le net figé à la clôture. Salariés à paie valide sans ligne ce mois (à
  // intégrer via « Préparer le mois ») : jamais ajoutés en silence.
  incoherences?: { employee_id: string; employee_name: string; net_bulletin: number; net_cloture: number }[];
  missing_profiles?: { employee_id: string; employee_name: string }[];
}
export function getPayrollRegister(period: string) {
  return request<PayrollRegister>(`/api/v1/payroll/register?period=${period}`);
}
export function closePayrollPeriod(period: string) {
  return request<{ period: string; employees: number; total_net: number; closed_at: string }>(`/api/v1/payroll/register/${period}/close`, { method: "POST" });
}

// Journal de paie archivé d'une période clôturée (instantané figé par salarié).
export interface JournalLine {
  employee_id: string; employee_name: string; matricule: string | null; cnps_number: string | null; niu: string | null;
  salaire_brut: number; assiette_cnps: number; pvid_salarie: number; pvid_patronal: number;
  prestations_familiales: number; accidents_travail: number; cfc_salarie: number; cfc_patronal: number;
  fne: number; taxe_communale: number; rav: number; irpp_cac: number;
  total_retenues_salariales: number; total_charges_patronales: number; net_a_payer: number; cout_employeur: number;
}
export interface PayrollJournal {
  period: string; closed_at: string; employees: number;
  totals: { brut: number; net: number; charges_pat: number };
  lines: JournalLine[];
}
export function getPayrollJournal(period: string) {
  return request<PayrollJournal>(`/api/v1/payroll/journal/${period}`);
}

// Contrôles & anomalies d'un mois de paie (§18).
export interface PayrollAnomaly { employee_id: string | null; employee_name: string; message: string; }
export interface PayrollAnomalies { period: string; blocking: PayrollAnomaly[]; warnings: PayrollAnomaly[]; can_submit: boolean; }
export function getMonthlyAnomalies(period: string) {
  return request<PayrollAnomalies>(`/api/v1/payroll/monthly/${period}/anomalies`);
}

// ── Centre de Communication Interne — Babillard d'annonces ────────────────────
export type AnnouncementPriority = "normale" | "importante" | "urgente" | "critique";
export type AnnouncementStatus = "brouillon" | "publiee" | "archivee";
export type AnnouncementTargetType = "tous" | "departement" | "role" | "utilisateur";

export interface AnnouncementCategory {
  code: string;
  label: string;
}

export interface AnnouncementFeedItem {
  id: string;
  title: string;
  body_html: string;
  preview: string;
  priority: AnnouncementPriority;
  status: AnnouncementStatus;
  require_ack: boolean;
  pinned: boolean;
  published_at: string | null;
  expires_at: string | null;
  created_at: string;
  category: AnnouncementCategory | null;
  author: { id: string; username: string } | null;
  read_at: string | null;
  acknowledged_at: string | null;
}

export interface AnnouncementManageItem extends Omit<AnnouncementFeedItem, "preview" | "read_at" | "acknowledged_at"> {
  recipients: number;
  read: number;
}

export interface AnnouncementTargetRef {
  type: AnnouncementTargetType;
  id: string | null;
}

export interface AnnouncementDetail extends AnnouncementFeedItem {
  targets?: AnnouncementTargetRef[];
}

export interface AnnouncementInput {
  title: string;
  body_html: string;
  category_code?: string | null;
  priority?: AnnouncementPriority;
  require_ack?: boolean;
  pinned?: boolean;
  expires_at?: string | null;
  targets: { type: AnnouncementTargetType; id?: string }[];
}

export interface AnnouncementReceiptsReport {
  total: number;
  read: number;
  acknowledged: number;
  require_ack: boolean;
  rows: { user_id: string; username: string; name: string; read_at: string | null; acknowledged_at: string | null }[];
}

export interface TargetOptions {
  departments: { id: string; name: string }[];
  roles: { id: string; label: string }[];
  users: { id: string; username: string; name: string }[];
}

export interface NotificationPreferences {
  sound_enabled: boolean;
  sound_volume: number;
  visual_enabled: boolean;
  email_enabled: boolean;
  categories: string[] | null;
}

export function listAnnouncementCategories() {
  return request<AnnouncementCategory[]>("/api/v1/announcement-categories");
}

export function listAnnouncementFeed(filters?: { unread?: boolean; category?: string; priority?: AnnouncementPriority; status?: "publiee" | "archivee" }) {
  const p = new URLSearchParams();
  if (filters?.unread) p.set("unread", "true");
  if (filters?.category) p.set("category", filters.category);
  if (filters?.priority) p.set("priority", filters.priority);
  if (filters?.status) p.set("status", filters.status);
  const q = p.toString();
  return request<AnnouncementFeedItem[]>(`/api/v1/announcements${q ? `?${q}` : ""}`);
}

export function getAnnouncementsUnreadCount() {
  return request<{ count: number }>("/api/v1/announcements/unread-count");
}

export interface AnnouncementBannerItem {
  id: string;
  title: string;
  priority: "urgente" | "critique";
  preview: string;
  acknowledged: boolean;
}

export function getAnnouncementBanner() {
  return request<AnnouncementBannerItem[]>("/api/v1/announcements/banner");
}

export function listAnnouncementsManage() {
  return request<AnnouncementManageItem[]>("/api/v1/announcements/manage");
}

export function getAnnouncement(id: string) {
  return request<AnnouncementDetail>(`/api/v1/announcements/${id}`);
}

export function createAnnouncement(input: AnnouncementInput) {
  return request<{ id: string }>("/api/v1/announcements", { method: "POST", body: JSON.stringify(input) });
}

export function updateAnnouncement(id: string, input: Partial<AnnouncementInput>) {
  return request<{ ok: true }>(`/api/v1/announcements/${id}`, { method: "PATCH", body: JSON.stringify(input) });
}

export function publishAnnouncement(id: string) {
  return request<{ ok: true; recipients: number }>(`/api/v1/announcements/${id}/publish`, { method: "POST" });
}

export function archiveAnnouncement(id: string) {
  return request<{ ok: true }>(`/api/v1/announcements/${id}/archive`, { method: "POST" });
}

export function deleteAnnouncement(id: string) {
  return request<{ ok: true }>(`/api/v1/announcements/${id}`, { method: "DELETE" });
}

export function markAnnouncementRead(id: string) {
  return request<{ ok: true }>(`/api/v1/announcements/${id}/read`, { method: "POST" });
}

export function ackAnnouncement(id: string) {
  return request<{ ok: true }>(`/api/v1/announcements/${id}/ack`, { method: "POST" });
}

export function getAnnouncementReceipts(id: string) {
  return request<AnnouncementReceiptsReport>(`/api/v1/announcements/${id}/receipts`);
}

export function remindAnnouncement(id: string) {
  return request<{ ok: true; reminded: number }>(`/api/v1/announcements/${id}/remind`, { method: "POST" });
}

export function getAnnouncementTargetOptions() {
  return request<TargetOptions>("/api/v1/announcement-targets/options");
}

export function getNotificationPreferences() {
  return request<NotificationPreferences>("/api/v1/me/notification-preferences");
}

export function setNotificationPreferences(input: Partial<NotificationPreferences>) {
  return request<{ ok: true }>("/api/v1/me/notification-preferences", { method: "PUT", body: JSON.stringify(input) });
}

// ── Notifications « push » sur l'appareil (téléphone) ────────────────────────
export interface PushPublicKey {
  configured: boolean;
  publicKey: string | null;
}

export function getPushPublicKey() {
  return request<PushPublicKey>("/api/v1/push/public-key");
}

export function subscribePush(sub: { endpoint: string; keys: { p256dh: string; auth: string } }) {
  return request<{ ok: true }>("/api/v1/push/subscribe", { method: "POST", body: JSON.stringify(sub) });
}

export function unsubscribePush(endpoint: string) {
  return request<{ ok: true }>("/api/v1/push/unsubscribe", { method: "POST", body: JSON.stringify({ endpoint }) });
}

// ── Calendrier partagé & événements ──────────────────────────────────────────
export type CalendarEventType = "reunion" | "echeance" | "formation" | "sortie" | "ceremonie" | "autre" | "dedicace" | "salon" | "lancement";

export interface CalendarEvent {
  id: string;
  title: string;
  description: string | null;
  type: CalendarEventType;
  starts_at: string;
  ends_at: string | null;
  all_day: boolean;
  location: string | null;
  author: { id: string; username: string } | null;
  can_manage: boolean;
  birthday?: boolean;
  person?: string | null;
}

export interface CalendarEventDetail extends CalendarEvent {
  targets?: AnnouncementTargetRef[];
}

export interface CalendarEventInput {
  title: string;
  description?: string | null;
  type: CalendarEventType;
  starts_at: string;
  ends_at?: string | null;
  all_day?: boolean;
  location?: string | null;
  targets: { type: AnnouncementTargetType; id?: string }[];
}

// Fil d'actualités : items agrégés (annonces + événements).
export interface NewsfeedItem {
  kind: "announcement" | "event";
  id: string;
  title: string;
  date: string | null;
  preview: string | null;
  author: string | null;
  // annonce
  priority?: AnnouncementPriority;
  category?: string | null;
  read?: boolean;
  // événement
  event_type?: CalendarEventType;
  all_day?: boolean;
}

export function getNewsfeed() {
  return request<NewsfeedItem[]>("/api/v1/newsfeed");
}

export function getTodayBirthdays() {
  return request<{ id: string; name: string }[]>("/api/v1/calendar/today-birthdays");
}

export function listCalendarEvents(from: string, to: string) {
  return request<CalendarEvent[]>(`/api/v1/calendar/events?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);
}

export function getCalendarEvent(id: string) {
  return request<CalendarEventDetail>(`/api/v1/calendar/events/${id}`);
}

// ── Bandeau « Programme à venir » du Hall (rappel discret) ───────────────────
export interface HallAgendaConfig {
  enabled: boolean;
  reappearMinutes: number;
  capsuleSeconds: number;
  horizonDays: number;
  urgentMinutes: number;
}

export interface AgendaBannerEvent {
  id: string;
  title: string;
  type: string;
  starts_at: string;
  all_day: boolean;
  location: string | null;
  birthday: boolean;
  person: string | null;
  minutes_until: number | null;
  priority: "urgent" | "today" | "month" | "later";
}

export function getAgendaBanner() {
  return request<{ config: HallAgendaConfig; events: AgendaBannerEvent[] }>("/api/v1/calendar/agenda-banner");
}

export function getBannerConfig() {
  return request<HallAgendaConfig>("/api/v1/calendar/banner-config");
}

export function setBannerConfig(input: HallAgendaConfig) {
  return request<HallAgendaConfig>("/api/v1/calendar/banner-config", { method: "PUT", body: JSON.stringify(input) });
}

export function createCalendarEvent(input: CalendarEventInput) {
  return request<{ id: string }>("/api/v1/calendar/events", { method: "POST", body: JSON.stringify(input) });
}

export function updateCalendarEvent(id: string, input: Partial<CalendarEventInput>) {
  return request<{ ok: true }>(`/api/v1/calendar/events/${id}`, { method: "PATCH", body: JSON.stringify(input) });
}

export function deleteCalendarEvent(id: string) {
  return request<{ ok: true }>(`/api/v1/calendar/events/${id}`, { method: "DELETE" });
}

export function remindCalendarEvent(id: string) {
  return request<{ ok: true; reminded: number }>(`/api/v1/calendar/events/${id}/remind`, { method: "POST" });
}

export function getUpcomingEvents(days = 7) {
  return request<CalendarEvent[]>(`/api/v1/calendar/upcoming?days=${days}`);
}

// ── Bulletin d'actualités (Newsletter) ───────────────────────────────────────
export type NewsletterStatus = "brouillon" | "envoyee";

export interface NewsletterSummary {
  id: string;
  title: string;
  status: NewsletterStatus;
  period_start: string;
  period_end: string;
  sent_at: string | null;
  recipients: number | null;
  author: string | null;
  created_at: string;
}

export interface NewsletterItem {
  kind: "announcement" | "event";
  id: string;
  title: string;
  date: string | null;
  preview: string | null;
}

export interface NewsletterDetail {
  id: string;
  title: string;
  intro: string | null;
  status: NewsletterStatus;
  period_start: string;
  period_end: string;
  sent_at: string | null;
  recipients: number | null;
  author: string | null;
  items: NewsletterItem[];
}

export interface NewsletterInput {
  title: string;
  intro?: string | null;
  period_start: string;
  period_end: string;
}

export function listNewsletters() {
  return request<NewsletterSummary[]>("/api/v1/newsletters");
}

export function previewNewsletter(periodStart: string, periodEnd: string) {
  const qs = `period_start=${encodeURIComponent(periodStart)}&period_end=${encodeURIComponent(periodEnd)}`;
  return request<{ items: NewsletterItem[] }>(`/api/v1/newsletters/preview?${qs}`);
}

export function getNewsletter(id: string) {
  return request<NewsletterDetail>(`/api/v1/newsletters/${id}`);
}

export function createNewsletter(input: NewsletterInput) {
  return request<{ id: string }>("/api/v1/newsletters", { method: "POST", body: JSON.stringify(input) });
}

export function updateNewsletter(id: string, input: Partial<NewsletterInput>) {
  return request<{ ok: true }>(`/api/v1/newsletters/${id}`, { method: "PATCH", body: JSON.stringify(input) });
}

export function sendNewsletter(id: string) {
  return request<{ ok: true; recipients: number; items: number }>(`/api/v1/newsletters/${id}/send`, { method: "POST" });
}

export function deleteNewsletter(id: string) {
  return request<{ ok: true }>(`/api/v1/newsletters/${id}`, { method: "DELETE" });
}

// ── Clôture d'activité mensuelle (RH) ────────────────────────────────────────
export interface ActivityClosureReminderSent {
  reminder_day: number;
  manual: boolean;
  sent_at: string;
  recipients: number;
}

export interface ActivityClosureStatus {
  closure_day: number;
  reminder_days: number[];
  period_key: string;
  period_label: string;
  closure_date: string;
  days_until_closure: number;
  is_closed: boolean;
  closed_at: string | null;
  reminders_sent: ActivityClosureReminderSent[];
}

export function getActivityClosure() {
  return request<ActivityClosureStatus>("/api/v1/hr/activity-closure");
}

export function remindActivityClosure() {
  return request<{ ok: true; period_label: string; recipients: number }>("/api/v1/hr/activity-closure/remind", {
    method: "POST",
  });
}

// ── Fiche « site vitrine » (prête à publier) ─────────────────────────────────
export interface SiteFichePayload {
  title: string;
  subtitle: string | null;
  author: string | null;
  genre: string | null;
  price: number | null;
  currency: string;
  summary: string | null;
  isbn: string | null;
}

export interface SiteFicheView {
  payload: SiteFichePayload;
  fiche: string; // texte prêt à copier
  cover: { available: boolean; version_id: string | null; mime_type: string | null; is_image: boolean };
  missing: string[];
  status: "non_publie" | "publie" | "erreur";
  external_url: string | null;
  published_at: string | null;
}

export function getSitePublication(manuscriptId: string) {
  return request<SiteFicheView>(`/api/v1/manuscripts/${manuscriptId}/site-publication`);
}

export function setSitePublished(manuscriptId: string, published: boolean, url?: string) {
  return request<{ ok: true; status: string; external_url: string | null; published_at: string | null }>(
    `/api/v1/manuscripts/${manuscriptId}/site-publication`,
    { method: "POST", body: JSON.stringify({ published, url: url ?? "" }) },
  );
}

// Compléter la fiche site (résumé + prix) — réservé à l'infographe.
export function setSiteFiche(manuscriptId: string, input: { summary?: string; price?: number }) {
  return request<SiteFicheView>(`/api/v1/manuscripts/${manuscriptId}/site-fiche`, { method: "PATCH", body: JSON.stringify(input) });
}

// File « À publier (site) » : ouvrages arrivés à l'infographie, non publiés.
export interface PendingSitePublication {
  id: string;
  manuscriptNumber: string;
  title: string;
  stepLabel: string;
  author: string | null;
  genre: string | null;
  price: number | null;
  summary: string | null;
  isbn: string | null;
  cover: { available: boolean; version_id: string | null; mime_type: string | null; is_image: boolean };
  missing: string[];
  status: "non_publie" | "publie" | "erreur";
}
export function listPendingSitePublications() {
  return request<PendingSitePublication[]>(`/api/v1/site-publications/pending`);
}

// ── Suivi des ventes par ouvrage (sorties vs ventes réelles + écart) ─────────
export interface SalesTrackingRow {
  key: string;
  label: string;
  units_out: number;
  units_sold: number;
  amount: number;
  gap: number;
}
export interface SalesTrackingResult {
  granularity: "week" | "month";
  from: string | null;
  to: string | null;
  by_book: SalesTrackingRow[];
  by_period: SalesTrackingRow[];
  totals: { units_out: number; units_sold: number; amount: number; gap: number };
}
export function getSalesByBook(params: { from?: string; to?: string; granularity: "week" | "month" }) {
  const q = new URLSearchParams();
  q.set("granularity", params.granularity);
  if (params.from) q.set("from", params.from);
  if (params.to) q.set("to", params.to);
  return request<SalesTrackingResult>(`/api/v1/commercial/sales-by-book?${q.toString()}`);
}

// ── Commissions commerciales ─────────────────────────────────────────────────
export type CommissionGranularity = "week" | "month" | "semester" | "year";
export interface CommissionBookRow { isbn_id: string; title: string; units: number; amount: number; commission: number; }
export interface CommissionAgentRow { agent_id: string | null; agent_name: string; units: number; amount: number; commission: number; books: CommissionBookRow[]; }
export interface CommissionPeriodRow { period: string; units: number; amount: number; commission: number; }
export interface CommissionResult {
  rate: number;
  granularity: CommissionGranularity;
  by_agent: CommissionAgentRow[];
  by_period: CommissionPeriodRow[];
  totals: { units: number; amount: number; commission: number };
}
export function getCommissions(params: { from?: string; to?: string; granularity: CommissionGranularity }) {
  const q = new URLSearchParams();
  q.set("granularity", params.granularity);
  if (params.from) q.set("from", params.from);
  if (params.to) q.set("to", params.to);
  return request<CommissionResult>(`/api/v1/commercial/commissions?${q.toString()}`);
}
export function getCommissionRate() {
  return request<{ rate: number }>("/api/v1/commercial/commission-rate");
}
export function setCommissionRate(rate: number) {
  return request<{ ok: true; rate: number }>("/api/v1/commercial/commission-rate", { method: "PUT", body: JSON.stringify({ rate }) });
}

// --- Messagerie interne 1-à-1 (Communication interne) --------------------------
export const CHAT_API_BASE = API_BASE;
export interface ChatDirectoryEntry {
  id: string;
  name: string;
}
export interface ChatConversation {
  id: string;
  other_id: string;
  other_name: string;
  last_message: string;
  last_at: string | null;
  unread: number;
}
export interface ChatReplyPreview {
  id: string;
  sender_name: string;
  excerpt: string;
}
export interface ChatMessage {
  id: string;
  conversation_id: string;
  sender_id: string;
  sender_name: string;
  mine: boolean;
  body: string;
  deleted: boolean;
  created_at: string;
  read: boolean;
  file: { name: string; mime: string | null; size: number | null } | null;
  // Options messagerie (Modifier / Transférer / Répondre)
  edited?: boolean;
  edited_at?: string | null;
  forwarded?: boolean;
  reply_to?: ChatReplyPreview | null;
}
export function getChatDirectory() {
  return request<ChatDirectoryEntry[]>("/api/v1/chat/directory");
}
export function getConversations() {
  return request<ChatConversation[]>("/api/v1/chat/conversations");
}
export function getChatUnread() {
  return request<{ unread: number }>("/api/v1/chat/unread");
}
export function startConversation(userId: string) {
  return request<{ id: string; other_id: string; other_name: string }>("/api/v1/chat/conversations", { method: "POST", body: JSON.stringify({ user_id: userId }) });
}
export function getMessages(conversationId: string) {
  return request<ChatMessage[]>(`/api/v1/chat/conversations/${conversationId}/messages`);
}
export function sendChatMessage(conversationId: string, body: string, replyToId?: string) {
  return request<ChatMessage>(`/api/v1/chat/conversations/${conversationId}/messages`, {
    method: "POST",
    body: JSON.stringify({ body, ...(replyToId ? { reply_to_id: replyToId } : {}) }),
  });
}
// Envoi avec pièce jointe : multipart (le navigateur pose le bon Content-Type).
export async function sendChatMessageWithFile(conversationId: string, body: string, file: File, replyToId?: string): Promise<ChatMessage> {
  const form = new FormData();
  if (body) form.append("body", body);
  if (replyToId) form.append("reply_to_id", replyToId);
  form.append("file", file);
  const res = await fetch(`${API_BASE}/api/v1/chat/conversations/${conversationId}/messages`, { method: "POST", credentials: "include", body: form });
  if (!res.ok) {
    const err = (await res.json().catch(() => null)) as { message?: string } | null;
    throw new Error(err?.message ?? `Erreur ${res.status}`);
  }
  return res.json() as Promise<ChatMessage>;
}
export function markConversationRead(conversationId: string) {
  return request<{ ok: true }>(`/api/v1/chat/conversations/${conversationId}/read`, { method: "POST" });
}
export function deleteChatMessage(messageId: string) {
  return request<{ ok: true }>(`/api/v1/chat/messages/${messageId}`, { method: "DELETE" });
}
// Supprimer une discussion entière : "me" = de mon côté seulement (réversible),
// "all" = pour les deux correspondants (suppression logique des messages).
export function deleteChatConversation(conversationId: string, scope: "me" | "all") {
  return request<{ ok: true; scope: "me" | "all" }>(`/api/v1/chat/conversations/${conversationId}`, {
    method: "DELETE",
    body: JSON.stringify({ scope }),
  });
}
// Modifier le texte d'un message déjà envoyé.
export function editChatMessage(messageId: string, body: string) {
  return request<ChatMessage>(`/api/v1/chat/messages/${messageId}`, { method: "PATCH", body: JSON.stringify({ body }) });
}
// Transférer un message vers un collègue (conversation créée au besoin).
export function forwardChatMessage(messageId: string, toUserId: string) {
  return request<ChatMessage & { other_id: string; other_name: string }>(`/api/v1/chat/messages/${messageId}/forward`, {
    method: "POST",
    body: JSON.stringify({ to_user_id: toUserId }),
  });
}
export function chatFileUrl(messageId: string): string {
  return `${API_BASE}/api/v1/chat/messages/${messageId}/file`;
}

// --- Espace Auteur (portail externe, inc. 1) -----------------------------------
export interface AuthorProfile {
  name: string;
  email: string;
  works_count: number;
}
export interface AuthorWork {
  id: string;
  title: string;
  subtitle: string | null;
  reference: string;
  stage_fr: string;
  stage_en: string;
  step_order: number;
  received_at: string;
  publication_date: string | null;
  published: boolean;
}
export interface AuthorWorkStep {
  stage_fr: string;
  stage_en: string;
  step_order: number;
  state: "done" | "current" | "upcoming";
  done_at: string | null;
}
export interface AuthorWorkDetail {
  id: string;
  title: string;
  subtitle: string | null;
  reference: string;
  stage_fr: string;
  stage_en: string;
  received_at: string;
  publication_date: string | null;
  timeline: AuthorWorkStep[];
}
export function getAuthorProfile() {
  return request<AuthorProfile>("/api/v1/author/me");
}
export function getAuthorWorks() {
  return request<AuthorWork[]>("/api/v1/author/works");
}
export function getAuthorWork(id: string) {
  return request<AuthorWorkDetail>(`/api/v1/author/works/${id}`);
}

// Espace Auteur : guide d'amélioration transmis par le comité (Phase 3).
export interface AuthorGuideObservation {
  id: string; code: string; title: string | null; priority: string;
  location: string | null; recommendation: string | null; proposal: string | null; status: string;
}
export interface AuthorImprovementGuide { available: boolean; observations: AuthorGuideObservation[] }
export function getAuthorImprovementGuide(workId: string) {
  return request<AuthorImprovementGuide>(`/api/v1/author/works/${workId}/improvement-guide`);
}
export function setAuthorObservationStatus(workId: string, obsId: string, status: "a_traiter" | "en_cours" | "traite") {
  return request<{ ok: true; status: string }>(`/api/v1/author/works/${workId}/improvement-guide/observations/${obsId}`, { method: "PATCH", body: JSON.stringify({ status }) });
}

// --- Espace Auteur : échange de fichiers (inc. 2a) -----------------------------
export interface AuthorFile {
  id: string;
  label: string;
  name: string;
  mime: string;
  size: number;
  direction: "from_author" | "to_author";
  from_house: boolean;
  created_at: string;
}
// Côté auteur
export function getAuthorWorkFiles(workId: string) {
  return request<AuthorFile[]>(`/api/v1/author/works/${workId}/files`);
}
export async function uploadAuthorWorkFile(workId: string, label: string, file: File): Promise<AuthorFile> {
  const form = new FormData();
  if (label) form.append("label", label);
  form.append("file", file);
  const res = await fetch(`${API_BASE}/api/v1/author/works/${workId}/files`, { method: "POST", credentials: "include", body: form });
  if (!res.ok) throw new Error(((await res.json().catch(() => null)) as { message?: string } | null)?.message ?? `Erreur ${res.status}`);
  return res.json() as Promise<AuthorFile>;
}
export function authorFileDownloadUrl(fileId: string): string {
  return `${API_BASE}/api/v1/author/files/${fileId}/download`;
}
export function deleteAuthorFile(fileId: string) {
  return request<{ ok: true }>(`/api/v1/author/files/${fileId}`, { method: "DELETE" });
}
// Côté personnel (fiche manuscrit)
export interface StaffAuthorFile extends AuthorFile {
  uploaded_by: string | null;
}
export function getManuscriptAuthorFiles(manuscriptId: string) {
  return request<StaffAuthorFile[]>(`/api/v1/manuscripts/${manuscriptId}/author-files`);
}
export async function shareFileToAuthor(manuscriptId: string, label: string, file: File): Promise<AuthorFile> {
  const form = new FormData();
  if (label) form.append("label", label);
  form.append("file", file);
  const res = await fetch(`${API_BASE}/api/v1/manuscripts/${manuscriptId}/author-files`, { method: "POST", credentials: "include", body: form });
  if (!res.ok) throw new Error(((await res.json().catch(() => null)) as { message?: string } | null)?.message ?? `Erreur ${res.status}`);
  return res.json() as Promise<AuthorFile>;
}
export function manuscriptAuthorFileDownloadUrl(manuscriptId: string, fileId: string): string {
  return `${API_BASE}/api/v1/manuscripts/${manuscriptId}/author-files/${fileId}/download`;
}

// --- Espace Auteur : messagerie vers les services (inc. 2b) ---------------------
export type ServiceDesk = "education" | "client";
export interface ServiceThreadSummary {
  id: string;
  service: ServiceDesk;
  service_label: string;
  subject: string;
  status: string;
  last_message: string;
  last_at: string | null;
  unread: number;
  author_name?: string;
}
export interface ServiceThreadMessage {
  id: string;
  body: string;
  created_at: string;
  mine?: boolean;
  from_service?: boolean;
  from_author?: boolean;
}
export interface ServiceThreadDetail {
  id: string;
  service: ServiceDesk;
  service_label: string;
  subject: string;
  status: string;
  author_name?: string;
  messages: ServiceThreadMessage[];
}
// Côté auteur
export function getAuthorServiceThreads() {
  return request<ServiceThreadSummary[]>("/api/v1/author/service-threads");
}
export function createAuthorServiceThread(service: ServiceDesk, subject: string, body: string) {
  return request<{ id: string }>("/api/v1/author/service-threads", { method: "POST", body: JSON.stringify({ service, subject, body }) });
}
export function getAuthorServiceThread(id: string) {
  return request<ServiceThreadDetail>(`/api/v1/author/service-threads/${id}`);
}
export function replyAuthorServiceThread(id: string, body: string) {
  return request<{ ok: true }>(`/api/v1/author/service-threads/${id}/messages`, { method: "POST", body: JSON.stringify({ body }) });
}
// Côté personnel
export function getServiceThreads(service?: ServiceDesk) {
  return request<ServiceThreadSummary[]>(`/api/v1/service-threads${service ? `?service=${service}` : ""}`);
}
export function getServiceThread(id: string) {
  return request<ServiceThreadDetail>(`/api/v1/service-threads/${id}`);
}
export function replyServiceThread(id: string, body: string) {
  return request<{ ok: true }>(`/api/v1/service-threads/${id}/messages`, { method: "POST", body: JSON.stringify({ body }) });
}

// --- Commandes à facturer + validation par seuil (Finance étape 3) --------------
export type BillingOrderCategory = "livre_scolaire" | "livre_general" | "autre";
export interface BillingOrder {
  id: string;
  reference: string;
  category: BillingOrderCategory;
  label: string;
  customer_name: string;
  amount_ht: number;
  tax_rate: number;
  amount_ttc: number;
  discount_pct: number;
  // Taux de retenue à la source I.R. mémorisé pour le client (pré-remplissage).
  customer_withholding_rate_pct?: number;
  status: "pending" | "invoiced" | "cancelled";
  created_at: string;
  customer_id?: string | null;
  note?: string | null;
  // Lignes saisies (ouvrages ou éléments « Autre ») : reprises telles quelles
  // sur la proforma pour que tous les libellés et leurs montants y figurent.
  lines: { id: string; description: string; quantity: number; unit_price_ht: number; line_total: number; isbn_id: string | null; royalty_rate?: number | null }[];
}
// Ligne d'ouvrage d'une commande « livre scolaire » : support du calcul des
// droits d'auteur (ISBN, quantité, prix unitaire HT, taux éventuel).
export interface BillingOrderLineInput {
  isbn_id?: string;
  description: string;
  quantity: number;
  unit_price_ht: number;
  royalty_rate?: number; // fraction (ex. 0,12) ; sinon taux maison
}
export function createBillingOrder(input: {
  customer_id: string;
  category: BillingOrderCategory;
  label: string;
  amount_ht?: number;
  tax_rate?: number;
  discount_pct?: number;
  note?: string;
  lines?: BillingOrderLineInput[];
}) {
  return request<BillingOrder>("/api/v1/billing-orders", { method: "POST", body: JSON.stringify(input) });
}
export function getBillingOrders(status: "pending" | "invoiced" | "cancelled" = "pending") {
  return request<BillingOrder[]>(`/api/v1/billing-orders?status=${status}`);
}
// Reprise / modification d'une commande « en cours d'établissement » (brouillon),
// tant qu'elle n'est pas facturée. Les lignes fournies remplacent les anciennes.
export function updateBillingOrder(id: string, input: {
  customer_id?: string;
  category?: BillingOrderCategory;
  label?: string;
  amount_ht?: number;
  tax_rate?: number;
  discount_pct?: number;
  note?: string;
  lines?: BillingOrderLineInput[];
}) {
  return request<BillingOrder>(`/api/v1/billing-orders/${id}`, { method: "PATCH", body: JSON.stringify(input) });
}
export function invoiceBillingOrder(id: string, discountPct = 0, advance?: { amount: number; label?: string; method?: string }, withholdingRatePct = 0, taxRatePct?: number) {
  const body: Record<string, unknown> = { discount_pct: discountPct };
  if (withholdingRatePct > 0) body.withholding_rate_pct = withholdingRatePct;
  // TVA réglée à l'établissement (remplace le taux du brouillon pour cette facture).
  if (taxRatePct !== undefined) body.tax_rate = taxRatePct;
  if (advance && advance.amount > 0) {
    body.advance_amount = advance.amount;
    if (advance.label) body.advance_label = advance.label;
    if (advance.method) body.advance_method = advance.method;
  }
  return request<{ id: string; invoice_number: string; status: string; total_ttc: number; needs_validation: boolean }>(`/api/v1/billing-orders/${id}/invoice`, { method: "POST", body: JSON.stringify(body) });
}
export function cancelBillingOrder(id: string, reason?: string) {
  return request<BillingOrder>(`/api/v1/billing-orders/${id}/cancel`, { method: "POST", body: JSON.stringify(reason ? { reason } : {}) });
}

// Caisse secondaire (régie d'avance) — suivi simple du solde (D-091).
export interface CashRegisterSummary {
  id: string;
  code: string;
  name: string;
  currency: string;
  balance: number;
  movements_count: number;
}
export interface CashMovement {
  id: string;
  type: "approvisionnement" | "depense";
  amount: number;
  label: string;
  source: string | null;
  occurred_at: string;
  cancelled_at: string | null;
  cancel_reason: string | null;
  created_by_name: string | null;
  balance_after: number | null;
}
export interface CashRegisterDetail {
  id: string;
  code: string;
  name: string;
  currency: string;
  balance: number;
  movements: CashMovement[];
}
export function listCashRegisters() {
  return request<CashRegisterSummary[]>(`/api/v1/cash-registers`);
}
export function getCashRegisterMovements(id: string) {
  return request<CashRegisterDetail>(`/api/v1/cash-registers/${id}/movements`);
}
export function recordCashMovement(id: string, payload: { type: "approvisionnement" | "depense"; amount: number; label: string; source?: string; occurred_at?: string }) {
  return request<{ id: string; balance: number }>(`/api/v1/cash-registers/${id}/movements`, { method: "POST", body: JSON.stringify(payload) });
}
export function cancelCashMovement(registerId: string, movementId: string, reason: string) {
  return request<{ ok: boolean }>(`/api/v1/cash-registers/${registerId}/movements/${movementId}/cancel`, { method: "POST", body: JSON.stringify({ reason }) });
}
export interface PendingValidationInvoice {
  id: string;
  invoice_number: string;
  customer_name: string;
  total_ttc: number;
  created_at: string;
}
export function getPendingValidationInvoices() {
  return request<PendingValidationInvoice[]>("/api/v1/invoices/pending-validation");
}
export function validateInvoice(id: string) {
  return request<{ ok: true; status: string }>(`/api/v1/invoices/${id}/validate`, { method: "POST" });
}
// Refus d'une facture en attente de validation (DG) : motif obligatoire ; la
// facture est annulée (hors CA) et la commande d'origine repasse « à facturer ».
export function rejectInvoiceValidation(id: string, reason: string) {
  return request<{ ok: true; status: string }>(`/api/v1/invoices/${id}/validate-reject`, { method: "POST", body: JSON.stringify({ reason }) });
}
// Annulation d'une facture soumise à validation du DG.
export function requestInvoiceCancellation(id: string, reason: string) {
  return request<{ ok: true; status: string }>(`/api/v1/invoices/${id}/request-cancellation`, { method: "POST", body: JSON.stringify({ reason }) });
}
export interface PendingCancellationInvoice {
  id: string;
  invoice_number: string;
  customer_name: string;
  total_ttc: number;
  reason: string | null;
  requested_at: string | null;
}
export function getPendingCancellationInvoices() {
  return request<PendingCancellationInvoice[]>("/api/v1/invoices/pending-cancellation");
}
export function approveInvoiceCancellation(id: string) {
  return request<{ ok: true; status: string }>(`/api/v1/invoices/${id}/cancel-approve`, { method: "POST" });
}
// Annulation directe par le DG / administrateur général — possible même sur une
// facture déjà imprimée (essai / erreur). Motif obligatoire.
export function forceCancelInvoice(id: string, reason: string) {
  return request<{ ok: true; status: string }>(`/api/v1/invoices/${id}/force-cancel`, { method: "POST", body: JSON.stringify({ reason }) });
}
export function rejectInvoiceCancellation(id: string) {
  return request<{ ok: true; status: string }>(`/api/v1/invoices/${id}/cancel-reject`, { method: "POST" });
}
// Avoir (note de crédit) neutralisant une facture — voie légale quand la facture
// ne peut plus être annulée (déjà tirée / réglée).
export function createInvoiceCreditNote(id: string, reason?: string) {
  return request<{ id: string; invoice_number: string; total_ttc: number }>(`/api/v1/invoices/${id}/credit-note`, { method: "POST", body: JSON.stringify(reason ? { reason } : {}) });
}
export function getValidationThreshold() {
  return request<{ threshold: number }>("/api/v1/finance/validation-threshold");
}
export function setValidationThreshold(threshold: number) {
  return request<{ threshold: number }>("/api/v1/finance/validation-threshold", { method: "PUT", body: JSON.stringify({ threshold }) });
}

// Catalogue des ouvrages (Pôle Marketing & Distribution). Alimenté
// automatiquement par les ouvrages publiés/archivés — aucune re-saisie.
export type CatalogueSort = "recent" | "oldest" | "az" | "za" | "author" | "collection" | "genre";
export interface CatalogueItem {
  id: string;
  reference: string;
  title: string;
  subtitle: string | null;
  authors: string[];
  authorDisplay: string | null;
  collection: { id: string; label: string } | null;
  genre: { id: string; label: string } | null;
  publicationDate: string | null;
  year: number | null;
  pricePublic: number | null;
  availability: string;
  availabilityCode: string | null;
  isBackCatalogue: boolean;
  summary: string | null;
  hasCover: boolean;
  // Vrai si une légende / informations conformes ont été installées sur la fiche.
  hasLegend: boolean;
  // Légende bilingue (fiche partageable) — demande opérateur 19/11/2026.
  summaryEn: string | null;
  isbn: string | null;
  pages: number | null;
  collectionLabel: string | null;
  collectionLabelEn: string | null;
  genreLabel: string | null;
  genreLabelEn: string | null;
}
export interface CatalogueResponse {
  items: CatalogueItem[];
  sort: CatalogueSort;
  defaultSort: CatalogueSort;
  sorts: CatalogueSort[];
  facets: {
    collections: { id: string; label: string }[];
    genres: { id: string; label: string }[];
    years: number[];
    availability: { code: string; label: string }[];
  };
}
export function getCatalogue(params: { q?: string; collection?: string; genre?: string; year?: string; availability?: string; sort?: CatalogueSort } = {}): Promise<CatalogueResponse> {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v) qs.set(k, String(v));
  const s = qs.toString();
  return request<CatalogueResponse>(`/api/v1/catalogue${s ? `?${s}` : ""}`);
}
export function catalogueCoverUrl(id: string): string {
  return `${API_BASE}/api/v1/catalogue/${id}/cover`;
}
// Résumé (« légende ») d'un ouvrage du catalogue — réservé au pôle Marketing
// (communication:administration). Alimente le résumé dépliable du catalogue.
export function setCatalogueSummary(id: string, body: { summary?: string; summaryEn?: string }) {
  return request<{ ok: true; summary: string | null; summaryEn: string | null }>(`/api/v1/catalogue/${id}/summary`, { method: "PATCH", body: JSON.stringify(body) });
}
export function setCatalogueGenre(id: string, genreId: string) {
  return request<{ ok: true; genre: { id: string; label: string } }>(`/api/v1/catalogue/${id}/genre`, { method: "PATCH", body: JSON.stringify({ genre_id: genreId }) });
}
export function getCatalogueConfig(): Promise<{ defaultSort: CatalogueSort; sorts: CatalogueSort[] }> {
  return request("/api/v1/catalogue/config");
}
export function setCatalogueDefaultSort(default_sort: CatalogueSort): Promise<{ defaultSort: CatalogueSort }> {
  return request("/api/v1/catalogue/config", { method: "PUT", body: JSON.stringify({ default_sort }) });
}

// ── Pôle Marketing, Communication & Distribution — Fiche marketing par ouvrage ──
export type MarketingCanal = "reseaux_sociaux" | "presse" | "newsletter" | "lancement" | "dedicace" | "salon" | "partenariat" | "influenceur" | "institutionnel" | "vente_directe" | "autre";
export type MarketingActionStatus = "a_faire" | "en_cours" | "fait" | "annule";
export type MarketingPriorite = "basse" | "normale" | "haute";
export interface MarketingActionRow {
  id: string;
  canal: MarketingCanal;
  action: string;
  responsable: string | null;
  date_debut: string | null;
  echeance: string | null;
  budget_prevu: number | null;
  budget_engage: number | null;
  statut: MarketingActionStatus;
  priorite: MarketingPriorite;
  lien: string | null;
  resultat: string | null;
  commentaire: string | null;
}
export interface MarketingPlanDetail {
  id: string;
  public_cible: string | null;
  public_secondaire: string | null;
  zone_geo: string | null;
  besoin: string | null;
  argumentaire: string | null;
  arguments_vente: string | null;
  positionnement: string | null;
  responsable_id: string | null;
  notes: string | null;
  actions: MarketingActionRow[];
}
export interface MarketingManuscriptIdentity {
  id: string;
  reference: string;
  title: string;
  subtitle: string | null;
  authors: string[];
  collection: string | null;
  genre: string | null;
  publication_date: string | null;
  price_public: number | null;
}
export interface MarketingPlanResponse {
  manuscript: MarketingManuscriptIdentity;
  plan: MarketingPlanDetail | null;
}
export interface MarketingPlanListItem {
  id: string;
  manuscript: { id: string; reference: string; title: string; authors: string[] };
  responsable: { id: string; name: string } | null;
  actions_total: number;
  actions_done: number;
  budget_prevu: number;
  budget_engage: number;
  updated_at: string;
}
export interface MarketingPlanInput {
  public_cible?: string;
  public_secondaire?: string;
  zone_geo?: string;
  besoin?: string;
  argumentaire?: string;
  arguments_vente?: string;
  positionnement?: string;
  responsable_id?: string | null;
  notes?: string;
}
export interface MarketingActionInput {
  canal: MarketingCanal;
  action: string;
  responsable?: string;
  date_debut?: string | null;
  echeance?: string | null;
  budget_prevu?: number | null;
  budget_engage?: number | null;
  statut?: MarketingActionStatus;
  priorite?: MarketingPriorite;
  lien?: string;
  resultat?: string;
  commentaire?: string;
}
export function listMarketingPlans() {
  return request<{ items: MarketingPlanListItem[] }>("/api/v1/marketing/plans");
}
export function searchMarketingManuscripts(q: string) {
  return request<{ items: { id: string; reference: string; title: string; authors: string[]; has_plan: boolean }[] }>(`/api/v1/marketing/manuscripts${q ? `?q=${encodeURIComponent(q)}` : ""}`);
}
export function getMarketingPlan(manuscriptId: string) {
  return request<MarketingPlanResponse>(`/api/v1/marketing/manuscripts/${manuscriptId}/plan`);
}
export function saveMarketingPlan(manuscriptId: string, input: MarketingPlanInput) {
  return request<{ id: string }>(`/api/v1/marketing/manuscripts/${manuscriptId}/plan`, { method: "PUT", body: JSON.stringify(input) });
}
export function addMarketingAction(planId: string, input: MarketingActionInput) {
  return request<MarketingActionRow>(`/api/v1/marketing/plans/${planId}/actions`, { method: "POST", body: JSON.stringify(input) });
}
export function updateMarketingAction(id: string, input: Partial<MarketingActionInput>) {
  return request<MarketingActionRow>(`/api/v1/marketing/actions/${id}`, { method: "PATCH", body: JSON.stringify(input) });
}
export function deleteMarketingAction(id: string) {
  return request<{ deleted: boolean }>(`/api/v1/marketing/actions/${id}`, { method: "DELETE" });
}

// Réseau de partenaires (annuaire de diffusion) — pôle Marketing.
export type MarketingPartnerType = "librairie" | "ecole" | "universite" | "bibliotheque" | "distributeur" | "grossiste" | "revendeur" | "association" | "institution" | "media" | "organisateur_evenement" | "autre";
export interface MarketingPartner {
  id: string;
  type: MarketingPartnerType;
  name: string;
  city: string | null;
  country: string | null;
  contact_name: string | null;
  phone: string | null;
  email: string | null;
  website: string | null;
  partnership_type: string | null;
  conditions: string | null;
  notes: string | null;
  active: boolean;
}
export interface MarketingPartnerInput {
  type: MarketingPartnerType;
  name: string;
  city?: string;
  country?: string;
  contact_name?: string;
  phone?: string;
  email?: string;
  website?: string;
  partnership_type?: string;
  conditions?: string;
  notes?: string;
  active?: boolean;
}
export function listMarketingPartners(params: { type?: string; q?: string } = {}) {
  const qs = new URLSearchParams();
  if (params.type) qs.set("type", params.type);
  if (params.q) qs.set("q", params.q);
  const s = qs.toString();
  return request<{ items: MarketingPartner[]; types: MarketingPartnerType[] }>(`/api/v1/marketing/partners${s ? `?${s}` : ""}`);
}
export function createMarketingPartner(input: MarketingPartnerInput) {
  return request<MarketingPartner>("/api/v1/marketing/partners", { method: "POST", body: JSON.stringify(input) });
}
export function updateMarketingPartner(id: string, input: Partial<MarketingPartnerInput>) {
  return request<MarketingPartner>(`/api/v1/marketing/partners/${id}`, { method: "PATCH", body: JSON.stringify(input) });
}
export function deleteMarketingPartner(id: string) {
  return request<{ deleted: boolean }>(`/api/v1/marketing/partners/${id}`, { method: "DELETE" });
}

// Campagnes marketing + tableau de bord — pôle Marketing.
export type MarketingCampaignStatus = "planifiee" | "en_cours" | "terminee" | "annulee";
export interface MarketingCampaign {
  id: string;
  name: string;
  objective: string | null;
  start_date: string | null;
  end_date: string | null;
  budget_prevu: number | null;
  budget_engage: number | null;
  statut: MarketingCampaignStatus;
  resultats: string | null;
  notes: string | null;
  book: { id: string; title: string } | null;
}
export interface MarketingCampaignInput {
  name: string;
  objective?: string;
  manuscript_id?: string | null;
  start_date?: string | null;
  end_date?: string | null;
  budget_prevu?: number | null;
  budget_engage?: number | null;
  statut?: MarketingCampaignStatus;
  resultats?: string;
  notes?: string;
}
export function listMarketingCampaigns(statut?: string) {
  return request<{ items: MarketingCampaign[] }>(`/api/v1/marketing/campaigns${statut ? `?statut=${statut}` : ""}`);
}
export function createMarketingCampaign(input: MarketingCampaignInput) {
  return request<MarketingCampaign>("/api/v1/marketing/campaigns", { method: "POST", body: JSON.stringify(input) });
}
export function updateMarketingCampaign(id: string, input: Partial<MarketingCampaignInput>) {
  return request<MarketingCampaign>(`/api/v1/marketing/campaigns/${id}`, { method: "PATCH", body: JSON.stringify(input) });
}
export function deleteMarketingCampaign(id: string) {
  return request<{ deleted: boolean }>(`/api/v1/marketing/campaigns/${id}`, { method: "DELETE" });
}
export interface MarketingDashboard {
  kpis: { catalogue: number; campaigns_active: number; actions_week: number; partners_active: number; launches_upcoming: number; budget_prevu: number; budget_engage: number };
  alerts: { actions_late: number; books_without_plan: number };
  upcoming_actions: { id: string; action: string; canal: MarketingCanal; echeance: string | null; statut: MarketingActionStatus; book: { id: string; title: string } | null }[];
  active_campaigns: { id: string; name: string; statut: MarketingCampaignStatus; end_date: string | null; budget_engage: number | null; book: { id: string; title: string } | null }[];
}
export function getMarketingDashboard() {
  return request<MarketingDashboard>("/api/v1/marketing/dashboard");
}

// — Paiements auteurs & Reçus (module éditorial ↔ finance) —
export type AuthorReceiptType = "frais_depot" | "prestation_editoriale";
export type AuthorReceiptStatus = "enregistre" | "a_controler" | "controle" | "comptabilise" | "annule";
export interface AuthorReceiptRow {
  id: string; receipt_number: string; type: AuthorReceiptType; status: AuthorReceiptStatus;
  author: string; manuscript: string | null; manuscript_number: string | null; service_label: string | null;
  amount: number; currency: string; method: string; method_label: string;
  paid_at: string; created_at: string; registered_by: string | null;
}
export interface ReceiptManuscriptOption {
  id: string; manuscript_number: string; title: string; collection: string | null;
  author: { id: string; name: string; phone: string | null } | null;
}
export interface AuthorReceiptActor { name: string | null; role: string | null; dept: string | null; at: string | null }
export interface AuthorReceiptDetail {
  id: string; receipt_number: string; type: AuthorReceiptType; status: AuthorReceiptStatus;
  service_label: string | null; amount: number; currency: string; method: string; method_label: string;
  paid_at: string; tx_reference: string | null; comment: string | null; accounting_ref: string | null;
  author: { id: string; name: string; phone: string | null; email: string | null; address: string | null; niu: string | null };
  manuscript: { id: string; number: string; title: string; collection: string | null } | null;
  traceability: { initiated: AuthorReceiptActor | null; generated: AuthorReceiptActor | null; controlled: AuthorReceiptActor | null; accounted: AuthorReceiptActor | null; cancelled: AuthorReceiptActor | null; cancel_reason: string | null };
  replaced_by: { id: string; receipt_number: string; status: AuthorReceiptStatus } | null;
  replaces: { id: string; receipt_number: string } | null;
  created_at: string;
}
export function getReceiptMethods() {
  return request<{ code: string; label: string }[]>("/api/v1/author-receipts/form/methods");
}
export function searchReceiptManuscripts(q: string) {
  return request<ReceiptManuscriptOption[]>(`/api/v1/author-receipts/form/manuscripts?q=${encodeURIComponent(q)}`);
}
export function listAuthorReceipts(filters: { from?: string; to?: string; partner_id?: string; manuscript_id?: string; type?: string; method?: string; status?: string; q?: string } = {}) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(filters)) if (v) p.set(k, v);
  const qs = p.toString();
  return request<AuthorReceiptRow[]>(`/api/v1/author-receipts${qs ? `?${qs}` : ""}`);
}
export function getAuthorReceipt(id: string) {
  return request<AuthorReceiptDetail>(`/api/v1/author-receipts/${id}`);
}
export function createAuthorReceipt(input: { manuscript_id: string; partner_id?: string; type: AuthorReceiptType; service_label?: string; amount: number; currency?: string; method: string; paid_at: string; tx_reference?: string; comment?: string }) {
  return request<{ id: string; receipt_number: string }>("/api/v1/author-receipts", { method: "POST", body: JSON.stringify(input) });
}

// — Circuit Finance des reçus (contrôle, intégration comptable, états) —
export function controlAuthorReceipt(id: string) {
  return request<{ id: string; status: string }>(`/api/v1/author-receipts/${id}/control`, { method: "POST" });
}
export function accountAuthorReceipt(id: string, accountingRef?: string) {
  return request<{ id: string; status: string }>(`/api/v1/author-receipts/${id}/account`, { method: "POST", body: JSON.stringify(accountingRef ? { accounting_ref: accountingRef } : {}) });
}
export interface AuthorReceiptStats {
  total_amount: number; count: number;
  by_type: { key: string; label: string; amount: number; count: number }[];
  by_method: { key: string; label: string; amount: number; count: number }[];
}
export function getAuthorReceiptStats(filters: { from?: string; to?: string; type?: string; method?: string } = {}) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(filters)) if (v) p.set(k, v);
  const qs = p.toString();
  return request<AuthorReceiptStats>(`/api/v1/author-receipts/stats${qs ? `?${qs}` : ""}`);
}

// — Annulation tracée + reçu de remplacement —
export function cancelAuthorReceipt(id: string, reason: string, issueReplacement: boolean, replacementAmount?: number) {
  return request<{ id: string; status: string; replacement: { id: string; receipt_number: string } | null }>(
    `/api/v1/author-receipts/${id}/cancel`,
    { method: "POST", body: JSON.stringify({ reason, issue_replacement: issueReplacement, ...(issueReplacement && replacementAmount && replacementAmount > 0 ? { replacement_amount: replacementAmount } : {}) }) },
  );
}

// — Contrôles de cohérence & alertes —
export interface AuthorReceiptAlert { code: string; severity: "warning" | "info"; message: string; receipt_ids: string[]; receipt_numbers: string[] }
export function getAuthorReceiptAlerts() {
  return request<{ count: number; alerts: AuthorReceiptAlert[] }>("/api/v1/author-receipts/alerts");
}

// ════════════════════════════════════════════════════════════════════════════
// MODULE COURRIER (Bureau d'ordre / Service de courrier) — Lot 1 (D-123).
// ════════════════════════════════════════════════════════════════════════════
export type CourrierSens = "arrivee" | "depart" | "interne";
export type CourrierConfidentialite = "normal" | "confidentiel" | "secret";
export type CourrierPriorite = "normale" | "haute" | "urgente";

export interface CourrierCorrespondant {
  partner_id?: string | null;
  nom?: string | null;
  structure?: string | null;
  type?: string | null;
  contact?: string | null;
}
export interface CourrierListItem {
  id: string;
  numero: string | null;
  ref_provisoire: string | null;
  sens: CourrierSens;
  priorite: CourrierPriorite;
  confidentialite: CourrierConfidentialite;
  statut: string;
  objet: string;
  content_visible: boolean;
  masque?: boolean;
  dossier: { id: string; numero: string; intitule: string } | null;
  service_emetteur_id: string | null;
  canal: string | null;
  recu_le: string | null;
  depose_le: string | null;
  envoye_le: string | null;
  cloture_le: string | null;
  archive_le?: string | null;
  created_at: string;
}
export interface CourrierDetail extends CourrierListItem {
  resultat_cloture?: string | null;
  motif?: string | null;
  corps?: string | null;
  categorie_interne?: string | null;
  date_effet?: string | null;
  date_limite?: string | null;
  correspondant?: CourrierCorrespondant | null;
  affectations?: {
    id: string;
    direction_id: string | null;
    user_id: string | null;
    user_nom: string | null;
    role: "principal" | "consulte" | "informe";
    consigne: string | null;
    echeance: string | null;
    contribution_statut: string;
    affecte_le: string;
    accuse_le?: string | null;
    accuse_type?: string | null;
  }[];
  mouvements?: {
    id: string;
    type: string;
    survenu_le: string;
    agent_nom: string | null;
    deposant_nom: string | null;
    deposant_qualite: string | null;
    deposant_structure: string | null;
    deposant_contact: string | null;
    destinataire: string | null;
    mode_remise: string | null;
    reference: string | null;
  }[];
  preuves?: { id: string; type: string; document_id: string | null; enregistree_sans_scan: boolean; recue_le: string | null; deposant_nom: string | null; reference: string | null }[];
  validations?: { id: string; etape: string; validateur_nom: string | null; decision: string; commentaire: string | null; decide_le: string; signataire_nom: string | null; invalidee_le: string | null; invalidee_motif: string | null }[];
  circuit_requis?: { etape: string; signataire: boolean; fait: boolean }[];
}
export interface CourrierFormContext {
  my_department_id: string | null;
  is_bureau: boolean;
  is_dg: boolean;
  can_validate: boolean;
  departments: { id: string; code: string; name: string }[];
  dossiers: { id: string; numero: string; intitule: string }[];
  partners: { id: string; nom: string; pen_name: string | null; category: string }[];
}
export interface CourrierDashboard {
  total: number;
  par_sens: { arrivee: number; depart: number; interne: number };
  en_cours: number;
  suspendus: number;
  clos: number;
  annules: number;
  urgents_ouverts: number;
  arrivees_a_ventiler: number;
  age_moyen_ouverts_jours: number;
}
export interface CourrierDossier { id: string; numero: string; intitule: string; affaire: string | null; statut_global: string; ouvert_le: string; clos_le: string | null; nb_courriers?: number }
export interface CourrierCorrespondantRow { id: string; nom: string; pen_name?: string | null; category: string; email?: string | null; phone?: string | null }
export interface CourrierDelegationRow { id: string; titulaire: string; suppleant: string; perimetre: string | null; debut: string; fin: string; motif: string | null; active: boolean; revoque_le: string | null }

export function getCourrierFormContext() { return request<CourrierFormContext>("/api/v1/courrier/form/context"); }
export function getCourrierDashboard() { return request<CourrierDashboard>("/api/v1/courrier/tableau-de-bord"); }
export function listCourriers(filters: { sens?: string; statut?: string; dossier_id?: string; rubrique?: string; recherche?: string } = {}) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(filters)) if (v) p.set(k, v);
  const qs = p.toString();
  return request<CourrierListItem[]>(`/api/v1/courrier${qs ? `?${qs}` : ""}`);
}
export function getCourrier(id: string) { return request<CourrierDetail>(`/api/v1/courrier/${id}`); }
export function createCourrier(body: Record<string, unknown>) { return request<CourrierDetail>("/api/v1/courrier", { method: "POST", body: JSON.stringify(body) }); }
export function createCourrierDemandeDG(body: Record<string, unknown>) { return request<CourrierDetail>("/api/v1/courrier/demande", { method: "POST", body: JSON.stringify(body) }); }
export function patchCourrier(id: string, body: Record<string, unknown>) { return request<CourrierDetail>(`/api/v1/courrier/${id}`, { method: "PATCH", body: JSON.stringify(body) }); }
export function enregistrerCourrier(id: string, body: Record<string, unknown> = {}) { return request<CourrierDetail>(`/api/v1/courrier/${id}/enregistrer`, { method: "POST", body: JSON.stringify(body) }); }
export function affecterCourrier(id: string, cibles: Record<string, unknown>[]) { return request<CourrierDetail>(`/api/v1/courrier/${id}/affectation`, { method: "POST", body: JSON.stringify({ cibles }) }); }
export function retirerAffectation(id: string, affId: string) { return request<CourrierDetail>(`/api/v1/courrier/${id}/affectation/${affId}`, { method: "DELETE" }); }
export function ajouterMouvement(id: string, body: Record<string, unknown>) { return request<CourrierDetail>(`/api/v1/courrier/${id}/mouvement`, { method: "POST", body: JSON.stringify(body) }); }
export function ajouterPreuve(id: string, body: Record<string, unknown>) { return request<CourrierDetail>(`/api/v1/courrier/${id}/preuve`, { method: "POST", body: JSON.stringify(body) }); }
export function ajouterValidation(id: string, body: Record<string, unknown>) { return request<CourrierDetail>(`/api/v1/courrier/${id}/validation`, { method: "POST", body: JSON.stringify(body) }); }
export function changerStatutCourrier(id: string, body: Record<string, unknown>) { return request<CourrierDetail>(`/api/v1/courrier/${id}/statut`, { method: "POST", body: JSON.stringify(body) }); }
export function getCourrierRegistre(filters: { sens?: string; du?: string; au?: string; export?: string } = {}) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(filters)) if (v) p.set(k, v);
  const qs = p.toString();
  return request<CourrierListItem[]>(`/api/v1/courrier/registre${qs ? `?${qs}` : ""}`);
}
export function listCourrierDossiers() { return request<CourrierDossier[]>("/api/v1/courrier/dossiers"); }
export function createCourrierDossier(body: { intitule: string; affaire?: string }) { return request<CourrierDossier>("/api/v1/courrier/dossiers", { method: "POST", body: JSON.stringify(body) }); }
export function listCourrierCorrespondants(q?: string) { return request<CourrierCorrespondantRow[]>(`/api/v1/courrier/correspondants${q ? `?q=${encodeURIComponent(q)}` : ""}`); }
export function createCourrierCorrespondant(body: Record<string, unknown>) { return request<CourrierCorrespondantRow>("/api/v1/courrier/correspondants", { method: "POST", body: JSON.stringify(body) }); }
export function listCourrierDelegations() { return request<CourrierDelegationRow[]>("/api/v1/courrier/delegations"); }
export function createCourrierDelegation(body: Record<string, unknown>) { return request<{ id: string; active: boolean }>("/api/v1/courrier/delegations", { method: "POST", body: JSON.stringify(body) }); }
export function revokeCourrierDelegation(id: string) { return request<{ ok: boolean }>(`/api/v1/courrier/delegations/${id}/revoke`, { method: "POST" }); }

// ─── Module Courrier — Lot 2 (pilotage & validation, D-124) ──────────────────
export interface CourrierStats {
  total: number;
  par_sens: { arrivee: number; depart: number; interne: number };
  par_confidentialite: { normal: number; confidentiel: number; secret: number };
  en_cours: number;
  suspendus: number;
  clos: number;
  annules: number;
  en_retard: number;
  delai_moyen_traitement_jours: number;
  taux_dans_les_delais_pct: number | null;
  decharges_attendues: number;
  decharges_en_retard: number;
  sans_responsable: number;
  sans_echeance: number;
  par_direction: Record<string, number>;
  top_correspondants: { nom: string; n: number }[];
}
export interface CourrierValidationStep { etape: string; signataire?: boolean }
export interface CourrierCircuitBySens { normal: CourrierValidationStep[]; confidentiel: CourrierValidationStep[]; secret: CourrierValidationStep[] }
export interface CourrierCircuits { depart: CourrierCircuitBySens; interne: CourrierCircuitBySens }
export interface CourrierGovernance {
  seuilsAlerteJours: number[];
  relanceRetardTousLesJours: number;
  escaladeApresJours: number;
  dechargeAttendueApresJours: number;
  dechargeRelanceTousLesJours: number;
  conservationJoursParSens: { arrivee: number; depart: number; interne: number };
}
export interface CourrierParametres { governance: CourrierGovernance; circuits: CourrierCircuits; defaults: { governance: CourrierGovernance; circuits: CourrierCircuits } }

export function getCourrierStats(filters: { du?: string; au?: string; export?: string } = {}) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(filters)) if (v) p.set(k, v);
  const qs = p.toString();
  return request<CourrierStats>(`/api/v1/courrier/statistiques${qs ? `?${qs}` : ""}`);
}
export function prolongerEcheance(id: string, affId: string, body: { nouvelle_echeance: string; motif: string }) {
  return request<CourrierDetail>(`/api/v1/courrier/${id}/affectation/${affId}/prolongation`, { method: "POST", body: JSON.stringify(body) });
}
export function getCourrierParametres() { return request<CourrierParametres>("/api/v1/courrier/parametres"); }
export function setCourrierGouvernance(body: Partial<CourrierGovernance>) { return request<CourrierGovernance>("/api/v1/courrier/parametres/gouvernance", { method: "PUT", body: JSON.stringify(body) }); }
export function setCourrierCircuits(body: CourrierCircuits) { return request<CourrierCircuits>("/api/v1/courrier/parametres/circuits", { method: "PUT", body: JSON.stringify(body) }); }

// ─── Module Courrier — Lot 3 (communication interne, D-125) ──────────────────
export interface CourrierTemplate { key: string; label: string; categorie: string; objetModele: string; corpsModele: string }
export function diffuserNoteInterne(body: Record<string, unknown>) { return request<CourrierDetail>("/api/v1/courrier/interne", { method: "POST", body: JSON.stringify(body) }); }
export function accuserCourrier(id: string, type: "consultation" | "reception") { return request<CourrierDetail>(`/api/v1/courrier/${id}/accuser`, { method: "POST", body: JSON.stringify({ type }) }); }
export function getCourrierModeles() { return request<CourrierTemplate[]>("/api/v1/courrier/modeles"); }
export function setCourrierModeles(modeles: CourrierTemplate[]) { return request<CourrierTemplate[]>("/api/v1/courrier/modeles", { method: "PUT", body: JSON.stringify({ modeles }) }); }

// ─── Module Courrier — Lot 4 (GED avancée, D-126) ───────────────────────────
export interface CourrierArchiveRow extends CourrierListItem {
  conservation_jours: number;
  epuration_eligible_le: string;
  epuration_eligible: boolean;
}
export function rechercheCourrier(q: string) { return request<CourrierListItem[]>(`/api/v1/courrier/recherche?q=${encodeURIComponent(q)}`); }
export function archiverCourrier(id: string) { return request<CourrierDetail>(`/api/v1/courrier/${id}/archiver`, { method: "POST" }); }
export function listCourrierArchives() { return request<CourrierArchiveRow[]>("/api/v1/courrier/archives"); }
export function indexerPieceTexte(id: string, documentId: string, body: { texte?: string; extraire?: boolean }) {
  return request<{ ok: boolean; source: string; length: number }>(`/api/v1/courrier/${id}/pieces/${documentId}/texte`, { method: "POST", body: JSON.stringify(body) });
}

// ─── Module Courrier — Pièces jointes scannées (D-127) ──────────────────────
export interface CourrierPiece {
  id: string;
  kind: string;
  kind_label: string;
  nom: string;
  mime: string | null;
  taille: number | null;
  version_id: string | null;
  depose_le: string;
  indexe: boolean;
}
export function listCourrierPieces(id: string) { return request<CourrierPiece[]>(`/api/v1/courrier/${id}/pieces`); }
export function courrierPieceDownloadUrl(id: string, documentId: string) { return `${API_BASE}/api/v1/courrier/${id}/pieces/${documentId}/download`; }
export async function uploadCourrierPiece(id: string, file: File, fields: Record<string, string>): Promise<{ id: string; kind: string }> {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  fd.append("file", file);
  const res = await fetch(`${API_BASE}/api/v1/courrier/${id}/pieces`, { method: "POST", credentials: "include", cache: "no-store", body: fd });
  if (!res.ok) {
    const err = (await res.json().catch(() => null)) as { message?: string } | null;
    throw new Error(err?.message ?? `Échec de l'envoi (${res.status}).`);
  }
  return res.json() as Promise<{ id: string; kind: string }>;
}

// ─── Courrier — DG « Écrire à la RH » (D-128) ────────────────────────────────
export interface MaDemandeRh { id: string; numero: string | null; objet: string; priorite: string; etat: "envoye" | "lu" | "traite"; envoye_le: string; lu_le: string | null; traite_le: string | null }
export function ecrireRh(body: { objet: string; message: string; priorite: string }) {
  return request<{ id: string; numero: string | null; etat: string }>("/api/v1/courrier/ecrire-rh", { method: "POST", body: JSON.stringify(body) });
}
export function getMesDemandesRh() { return request<MaDemandeRh[]>("/api/v1/courrier/mes-demandes-rh"); }

// ── Pôle Marketing — Ebooks Amazon KDP (D-141) ─────────────────────────────
// Amazon n'offre pas d'API de publication : l'écran prépare, contrôle et suit ;
// le dépôt sur kdp.amazon.com reste manuel. Aucun mot de passe n'est stocké.
export type EbookStatus = "a_preparer" | "pret" | "depose" | "en_ligne" | "retire";
export type KdpRoyalty = "r35" | "r70";
export interface KdpAccount {
  exists: boolean;
  account_email: string | null;
  responsable: { id: string; name: string } | null;
  amazon_created_at: string | null;
  step_account: boolean;
  step_company: boolean;
  step_bank: boolean;
  step_tax: boolean;
  withholding_rate: number | null;
  notes: string | null;
  complete: boolean;
  updated_at: string | null;
}
export interface KdpAccountInput {
  account_email?: string | null;
  responsable_id?: string | null;
  amazon_created_at?: string | null;
  step_account?: boolean;
  step_company?: boolean;
  step_bank?: boolean;
  step_tax?: boolean;
  withholding_rate?: number | null;
  notes?: string | null;
}
export interface EbookListItem {
  manuscript: { id: string; reference: string; title: string; authors: string[] };
  status: EbookStatus | null;
  digital_rights: boolean;
  asin: string | null;
  amazon_url: string | null;
  updated_at: string | null;
}
export interface EbookCheck { key: string; label: string; ok: boolean; message: string | null }
export interface EbookFileInfo { version_id: string; version: number; size: number; uploaded_at: string }
export interface EbookDetail {
  manuscript: { id: string; reference: string; title: string; subtitle: string | null; authors: string[]; isbn_epub: string | null };
  listing: {
    id: string | null;
    status: EbookStatus;
    description: string | null;
    keywords: string[];
    categories: string[];
    price_usd: number | null;
    price_eur: number | null;
    royalty_option: KdpRoyalty;
    kdp_select: boolean;
    drm: boolean;
    asin: string | null;
    amazon_url: string | null;
    submitted_at: string | null;
    live_at: string | null;
    notes: string | null;
    updated_at: string | null;
  };
  digital_rights: boolean;
  files: { epub: EbookFileInfo | null; cover: EbookFileInfo | null };
  checks: EbookCheck[];
  ready: boolean;
}
export interface EbookInput {
  description?: string | null;
  keywords?: string[];
  categories?: string[];
  price_usd?: number | null;
  price_eur?: number | null;
  royalty_option?: KdpRoyalty;
  kdp_select?: boolean;
  drm?: boolean;
  notes?: string | null;
}
export function getKdpAccount() {
  return request<KdpAccount>("/api/v1/marketing/kdp/account");
}
export function saveKdpAccount(input: KdpAccountInput) {
  return request<KdpAccount>("/api/v1/marketing/kdp/account", { method: "PATCH", body: JSON.stringify(input) });
}
export function listEbooks() {
  return request<{ items: EbookListItem[] }>("/api/v1/marketing/ebooks");
}
export function getEbook(manuscriptId: string) {
  return request<EbookDetail>(`/api/v1/marketing/ebooks/${manuscriptId}`);
}
export function saveEbook(manuscriptId: string, input: EbookInput) {
  return request<EbookDetail>(`/api/v1/marketing/ebooks/${manuscriptId}`, { method: "PATCH", body: JSON.stringify(input) });
}
export function setEbookStatus(manuscriptId: string, status: EbookStatus, extra?: { asin?: string; amazon_url?: string }) {
  return request<EbookDetail>(`/api/v1/marketing/ebooks/${manuscriptId}/status`, { method: "POST", body: JSON.stringify({ status, ...extra }) });
}
export async function uploadEbookFile(manuscriptId: string, kind: "epub" | "cover", file: File) {
  const form = new FormData();
  form.append("file", file);
  const response = await fetch(`${API_BASE}/api/v1/marketing/ebooks/${manuscriptId}/files/${kind}`, { method: "POST", credentials: "include", body: form });
  if (!response.ok) throw new Error((await response.json().catch(() => ({}))).message ?? "Dépôt impossible.");
  return response.json() as Promise<EbookDetail>;
}
export function ebookFileUrl(manuscriptId: string, kind: "epub" | "cover") {
  return `${API_BASE}/api/v1/marketing/ebooks/${manuscriptId}/files/${kind}`;
}
