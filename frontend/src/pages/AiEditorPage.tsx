import AiSoftError from "../components/AiSoftError";
import { useEffect, useMemo, useRef, useState } from "react";
import { jsPDF } from "jspdf";
import { downloadSageAnswerPdf } from "../lib/sageAnswerPdf";
import {
  listManuscripts,
  listAiEditorConversations,
  getAiEditor,
  deleteAiEditorMessage,
  diagnoseAiEditor,
  sendAiEditorMessage,
  requestAiEditorCoherence,
  requestAiEditorImpact,
  requestAiEditorDocumentaire,
  requestAiEditorTranslation,
  requestAiEditorRewrite,
  decideAiEditorRewrite,
  aiEditorRewriteDocxUrl,
  requestAiEditorFicheLecture,
  requestAiEditorPresentation,
  requestAiEditorLettreAuteur,
  requestAiEditorTitrologie,
  requestAiEditorBibliographie,
  requestAiEditorTypographie,
  requestAiEditorCopyedit,
  getAiEditorJournal,
  type AiEditorJournalEvent,
  type Manuscript,
  type AiEditorDossier,
  type AiEditorMessage,
  type AiEditorRewrite,
  type RewriteMode,
  type AiEditorConversation,
} from "../api/client";

const REWRITE_MODE_LABELS: Record<RewriteMode, string> = {
  fidele: "Fidèle à l'auteur",
  renforce: "Littérairement renforcé",
  alternatif: "Proposition alternative",
};

// Journal éditorial : formatage de la date + libellés/couleurs de statut.
function fmtDate(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleString("fr-FR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
}
const STATUS_FR: Record<string, string> = {
  pending: "en cours", done: "terminé", erreur: "échec", accepted: "acceptée", rejected: "refusée",
};
const STATUS_COLOR: Record<string, string> = {
  pending: "#B87400", done: "#2F7D4A", erreur: "#B23A2E", accepted: "#2F7D4A", rejected: "var(--muted)",
};

// ÉCLOSION ÉDITORIAL IA — Lot A (lecture + diagnostic + dialogue). Réservé DG +
// admin. On choisit un ouvrage DÉJÀ enregistré dans Eclospace ; l'agent lit son
// manuscrit et son rapport d'évaluation déjà déposés, en fait un diagnostic, et
// on peut dialoguer avec lui. Tout est conservé et horodaté.

export function AiEditorPage() {
  const [manuscripts, setManuscripts] = useState<Manuscript[]>([]);
  const [conversations, setConversations] = useState<AiEditorConversation[]>([]);
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [dossier, setDossier] = useState<AiEditorDossier | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [input, setInput] = useState("");
  const [dlgFile, setDlgFile] = useState<File | null>(null);
  const dlgFileRef = useRef<HTMLInputElement | null>(null);
  const [busy, setBusy] = useState(false);
  const [rwMode, setRwMode] = useState<RewriteMode>("fidele");
  const [rwSource, setRwSource] = useState("");
  const [rwInstruction, setRwInstruction] = useState("");
  const [impactChange, setImpactChange] = useState("");
  const [trSource, setTrSource] = useState("");
  const [trLang, setTrLang] = useState<"fr" | "en">("en");
  // Préparation de copie : par chapitre indexé OU par passage collé.
  const [ceMode, setCeMode] = useState<"chapter" | "paste">("chapter");
  const [ceChapter, setCeChapter] = useState("");
  const [ceSource, setCeSource] = useState("");
  // Journal éditorial (chargé à la demande).
  const [journal, setJournal] = useState<AiEditorJournalEvent[] | null>(null);
  const [journalOpen, setJournalOpen] = useState(false);
  const [journalBusy, setJournalBusy] = useState(false);

  const loadConversations = () => listAiEditorConversations().then((r) => setConversations(r.conversations)).catch(() => setConversations([]));

  useEffect(() => {
    listManuscripts().then(setManuscripts).catch(() => setManuscripts([]));
    loadConversations();
  }, []);

  const loadDossier = (id: string) =>
    getAiEditor(id)
      .then((d) => { setDossier(d); loadConversations(); })
      .catch((e) => setError(e instanceof Error ? e.message : "Chargement impossible."));

  useEffect(() => {
    if (!selectedId) { setDossier(null); return; }
    setError(null);
    setDossier(null);
    setJournal(null); setJournalOpen(false);
    loadDossier(selectedId);
  }, [selectedId]);

  // Rafraîchissement tant qu'une réponse OU une réécriture est en cours en fond.
  const pending =
    (dossier?.messages.some((m) => m.status === "pending") ?? false) ||
    (dossier?.rewrites.some((r) => r.status === "pending") ?? false);
  useEffect(() => {
    if (!selectedId || !pending) return;
    const t = setTimeout(() => { loadDossier(selectedId); }, 5000);
    return () => clearTimeout(t);
    /* eslint-disable-next-line */
  }, [dossier, pending, selectedId]);

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    const base = q ? manuscripts.filter((m) => m.title.toLowerCase().includes(q) || m.manuscriptNumber.toLowerCase().includes(q)) : manuscripts;
    return base.slice(0, 25);
  }, [manuscripts, query]);

  async function diagnose() {
    if (!selectedId) return;
    setBusy(true); setError(null);
    try {
      await diagnoseAiEditor(selectedId);
      await loadDossier(selectedId);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Diagnostic impossible.");
    } finally { setBusy(false); }
  }

  async function send() {
    if (!selectedId || (!input.trim() && !dlgFile)) return;
    setBusy(true); setError(null);
    try {
      await sendAiEditorMessage(selectedId, input.trim(), dlgFile);
      setInput("");
      setDlgFile(null);
      if (dlgFileRef.current) dlgFileRef.current.value = "";
      await loadDossier(selectedId);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Envoi impossible.");
    } finally { setBusy(false); }
  }

  async function requestRewrite() {
    if (!selectedId || !rwSource.trim()) return;
    setBusy(true); setError(null);
    try {
      await requestAiEditorRewrite(selectedId, { mode: rwMode, source_text: rwSource.trim(), instruction: rwInstruction.trim() || undefined });
      setRwSource(""); setRwInstruction("");
      await loadDossier(selectedId);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Réécriture impossible.");
    } finally { setBusy(false); }
  }

  async function decide(rewriteId: string, decision: "accepted" | "rejected") {
    if (!selectedId) return;
    setBusy(true); setError(null);
    try {
      await decideAiEditorRewrite(rewriteId, decision);
      await loadDossier(selectedId);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Décision impossible.");
    } finally { setBusy(false); }
  }

  async function deleteMsg(messageId: string) {
    if (!selectedId) return;
    if (!window.confirm("Supprimer ce message ? Il sera retiré de l'historique et du contexte de SAGE.")) return;
    setBusy(true); setError(null);
    try {
      await deleteAiEditorMessage(messageId);
      await loadDossier(selectedId);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Suppression impossible.");
    } finally { setBusy(false); }
  }

  // Export d'une réponse de SAGE en PDF. Règle d'or (CLAUDE.md §9) : AUCUNE
  // mention « IA » dans le document livré — il est produit « au nom du Service
  // éditorial des Éditions Éclosion ».
  function downloadPdf(m: AiEditorMessage) {
    if (!dossier || m.status !== "done" || !m.content) return;
    const KIND_TITLE: Record<string, string> = {
      diagnostic: "Diagnostic éditorial",
      chat: "Note éditoriale",
      coherence: "Analyse de cohérence",
      impact: "Conséquences d'une modification",
      documentaire: "Vérification documentaire",
      traduction: "Traduction",
      fiche_lecture: "Fiche de lecture",
      presentation: "Textes de présentation",
      lettre_auteur: "Lettre à l'auteur",
      titrologie: "Titrologie — propositions de titres",
      copyedit: "Préparation de copie",
      bibliographie: "Contrôle bibliographique",
      typographie: "Contrôle typographique",
    };
    // Même document soigné que « Échanger avec SAGE » (un seul SAGE) : en-tête
    // Éclosion, mise en page markdown, signature du Service éditorial, sans
    // aucune mention d'IA (règle d'or §9).
    const safe = dossier.manuscript.number.replace(/[^\w.-]+/g, "-");
    void downloadSageAnswerPdf(m.content, {
      title: KIND_TITLE[m.kind] ?? "Note éditoriale",
      subtitle: `${dossier.manuscript.title} (${dossier.manuscript.number})`,
      fileStem: `note-editoriale-${safe}`,
    });
  }

  async function runCoherence() {
    if (!selectedId) return;
    setBusy(true); setError(null);
    try {
      await requestAiEditorCoherence(selectedId);
      await loadDossier(selectedId);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Analyse impossible.");
    } finally { setBusy(false); }
  }

  async function runImpact() {
    if (!selectedId || !impactChange.trim()) return;
    setBusy(true); setError(null);
    try {
      await requestAiEditorImpact(selectedId, impactChange.trim());
      setImpactChange("");
      await loadDossier(selectedId);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Analyse impossible.");
    } finally { setBusy(false); }
  }

  async function runDocumentaire() {
    if (!selectedId) return;
    setBusy(true); setError(null);
    try {
      await requestAiEditorDocumentaire(selectedId);
      await loadDossier(selectedId);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Analyse impossible.");
    } finally { setBusy(false); }
  }

  async function runTranslation() {
    if (!selectedId || !trSource.trim()) return;
    setBusy(true); setError(null);
    try {
      await requestAiEditorTranslation(selectedId, trSource.trim(), trLang);
      setTrSource("");
      await loadDossier(selectedId);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Traduction impossible.");
    } finally { setBusy(false); }
  }

  async function runDeliverable(fn: (id: string) => Promise<unknown>, label: string) {
    if (!selectedId) return;
    setBusy(true); setError(null);
    try {
      await fn(selectedId);
      await loadDossier(selectedId);
    } catch (e) {
      setError(e instanceof Error ? e.message : `${label} impossible.`);
    } finally { setBusy(false); }
  }

  async function runCopyedit() {
    if (!selectedId) return;
    const input = ceMode === "chapter" ? { chapter: ceChapter } : { source_text: ceSource.trim() };
    if (ceMode === "chapter" ? !ceChapter : !ceSource.trim()) return;
    setBusy(true); setError(null);
    try {
      await requestAiEditorCopyedit(selectedId, input);
      if (ceMode === "paste") setCeSource("");
      await loadDossier(selectedId);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Préparation impossible.");
    } finally { setBusy(false); }
  }

  async function toggleJournal() {
    if (journalOpen) { setJournalOpen(false); return; }
    setJournalOpen(true);
    if (journal || !selectedId) return;
    setJournalBusy(true);
    try {
      const r = await getAiEditorJournal(selectedId);
      setJournal(r.events);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Journal indisponible.");
    } finally { setJournalBusy(false); }
  }

  async function refreshJournal() {
    if (!selectedId) return;
    setJournalBusy(true);
    try {
      const r = await getAiEditorJournal(selectedId);
      setJournal(r.events);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Journal indisponible.");
    } finally { setJournalBusy(false); }
  }

  // Export PDF du journal éditorial complet (règle d'or §9 : aucune mention
  // de la manière dont les documents sont produits).
  function downloadJournalPdf() {
    if (!dossier || !journal || journal.length === 0) return;
    const doc = new jsPDF({ unit: "mm", format: "a4" });
    const pageW = doc.internal.pageSize.getWidth();
    const pageH = doc.internal.pageSize.getHeight();
    const margin = 18;
    const maxW = pageW - margin * 2;
    let y = margin;
    const ensure = (h: number) => { if (y + h > pageH - margin) { doc.addPage(); y = margin; } };

    doc.setFont("helvetica", "bold"); doc.setFontSize(15);
    doc.text("Journal éditorial", margin, y); y += 7;
    doc.setFont("helvetica", "normal"); doc.setFontSize(9.5); doc.setTextColor(110);
    doc.text(`Éditions Éclosion — Service éditorial · ${dossier.manuscript.title} (${dossier.manuscript.number})`, margin, y); y += 4;
    doc.text(new Date().toLocaleDateString("fr-FR", { day: "2-digit", month: "long", year: "numeric" }), margin, y); y += 4;
    doc.setDrawColor(217, 178, 26); doc.setLineWidth(0.5); doc.line(margin, y, pageW - margin, y); y += 7;

    doc.setTextColor(20);
    for (const e of journal) {
      ensure(10);
      doc.setFont("helvetica", "bold"); doc.setFontSize(9);
      doc.text(`${fmtDate(e.at)} — ${e.label}${e.status ? ` [${STATUS_FR[e.status] ?? e.status}]` : ""}`, margin, y); y += 4.6;
      doc.setFont("helvetica", "normal"); doc.setFontSize(9); doc.setTextColor(90);
      if (e.actor) { doc.text(`par ${e.actor}`, margin + 2, y); y += 4.4; }
      if (e.detail) {
        const lines = doc.splitTextToSize(e.detail, maxW - 2) as string[];
        for (const l of lines) { ensure(4.4); doc.text(l, margin + 2, y); y += 4.4; }
      }
      doc.setTextColor(20); y += 1.5;
    }
    const safe = dossier.manuscript.number.replace(/[^\w.-]+/g, "-");
    doc.save(`journal-editorial-${safe}.pdf`);
  }

  const diagnostic = dossier?.messages.find((m) => m.kind === "diagnostic");
  const chat = dossier?.messages.filter((m) => m.kind === "chat") ?? [];
  const coherence = [...(dossier?.messages ?? [])].reverse().find((m) => m.kind === "coherence");
  const impacts = dossier?.messages.filter((m) => m.kind === "impact") ?? [];
  const documentaire = [...(dossier?.messages ?? [])].reverse().find((m) => m.kind === "documentaire");
  const translations = dossier?.messages.filter((m) => m.kind === "traduction") ?? [];
  const ficheLecture = [...(dossier?.messages ?? [])].reverse().find((m) => m.kind === "fiche_lecture");
  const presentation = [...(dossier?.messages ?? [])].reverse().find((m) => m.kind === "presentation");
  const lettreAuteur = [...(dossier?.messages ?? [])].reverse().find((m) => m.kind === "lettre_auteur");
  const titrologie = [...(dossier?.messages ?? [])].reverse().find((m) => m.kind === "titrologie");
  const bibliographie = [...(dossier?.messages ?? [])].reverse().find((m) => m.kind === "bibliographie");
  const typographie = [...(dossier?.messages ?? [])].reverse().find((m) => m.kind === "typographie");
  const copyedits = dossier?.messages.filter((m) => m.kind === "copyedit") ?? [];
  const chapters = dossier?.chapters ?? [];
  const rewrites = dossier?.rewrites ?? [];

  return (
    <section style={{ maxWidth: 860 }}>
      <h1 style={{ fontSize: 21, margin: "0 0 4px", fontFamily: "var(--font-title, inherit)" }}>🖋️ SAGE — Éditeur professionnel</h1>
      <p style={{ color: "var(--muted)", fontSize: 13, margin: "0 0 14px", lineHeight: 1.5 }}>
        SAGE est l'éditeur professionnel des Éditions Éclosion. Choisissez un ouvrage <b>enregistré dans Eclospace</b> : il lit son manuscrit et son rapport d'évaluation déjà déposés,
        en établit un <b>diagnostic éditorial</b>, et vous pouvez <b>dialoguer</b> avec lui. Ses réponses se fondent sur le texte réel ; chaque échange est conservé.
        <br />Réservé à la Direction générale et à l'administrateur.
      </p>

      {error && <div style={{ background: "var(--alert-soft)", color: "var(--alert)", borderRadius: 8, padding: "9px 12px", fontSize: 13, marginBottom: 12 }}>{error}</div>}

      {/* MENU INTERNE : une conversation par manuscrit (pas de mélange) */}
      {!selectedId && (
        <>
          <div style={{ border: "1px solid var(--line)", borderRadius: 12, background: "var(--card)", padding: 12, marginBottom: 14 }}>
            <div style={{ fontSize: 12.5, fontWeight: 700, marginBottom: 8 }}>Mes conversations</div>
            {conversations.length === 0 ? (
              <p style={{ color: "var(--muted)", fontSize: 12.5, margin: 0 }}>Aucune conversation pour l'instant. Choisissez un ouvrage ci-dessous pour en démarrer une.</p>
            ) : (
              <div style={{ display: "grid", gap: 6 }}>
                {conversations.map((c) => (
                  <button key={c.manuscript_id} onClick={() => setSelectedId(c.manuscript_id)} style={rowBtnStyle}>
                    <span>📘 {c.title} <span style={{ fontFamily: "var(--font-mono, ui-monospace, monospace)", fontSize: 11.5, color: "var(--muted)" }}>{c.number}</span></span>
                    <span style={{ fontSize: 11, color: "var(--muted)" }}>{c.message_count} échange(s)</span>
                  </button>
                ))}
              </div>
            )}
          </div>

          <div style={{ border: "1px solid var(--line)", borderRadius: 12, background: "var(--card)", padding: 12, marginBottom: 14 }}>
            <div style={{ fontSize: 12.5, fontWeight: 700, marginBottom: 6 }}>Nouvelle conversation</div>
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Rechercher un ouvrage par titre ou référence…"
              style={{ width: "100%", padding: "8px 10px", border: "1px solid var(--line)", borderRadius: 8, fontSize: 13, marginBottom: 8 }}
            />
            <div style={{ display: "grid", gap: 4, maxHeight: 320, overflow: "auto" }}>
              {matches.length === 0 ? (
                <p style={{ color: "var(--muted)", fontSize: 12.5, margin: 0 }}>Aucun ouvrage trouvé.</p>
              ) : (
                matches.map((m) => (
                  <button key={m.id} onClick={() => setSelectedId(m.id)} style={rowBtnStyle}>
                    <span>{m.title} <span style={{ fontFamily: "var(--font-mono, ui-monospace, monospace)", fontSize: 11.5, color: "var(--muted)" }}>{m.manuscriptNumber}</span></span>
                  </button>
                ))
              )}
            </div>
          </div>
        </>
      )}

      {selectedId && (
        <div style={{ marginBottom: 12 }}>
          <button onClick={() => { setSelectedId(null); setQuery(""); loadConversations(); }} style={{ ...rowBtnStyle, display: "inline-flex", width: "auto", fontWeight: 700 }}>← Mes conversations</button>
        </div>
      )}

      {dossier && (
        <>
          {/* Sources disponibles */}
          <div style={{ border: "1px solid var(--line)", borderRadius: 12, background: "var(--ivory, #FAF8F2)", padding: 12, marginBottom: 14 }}>
            <div style={{ fontWeight: 700, fontSize: 14 }}>📘 {dossier.manuscript.title} <span style={{ fontFamily: "var(--font-mono, ui-monospace, monospace)", fontSize: 12, color: "var(--muted)" }}>{dossier.manuscript.number}</span></div>
            <div style={{ fontSize: 12.5, marginTop: 6, lineHeight: 1.7 }}>
              <div style={{ color: dossier.sources.has_manuscript_file ? "#2F7D4A" : "#B87400" }}>
                {dossier.sources.has_manuscript_file ? "✅ Manuscrit déposé" : "⚠ Aucun manuscrit déposé (le diagnostic nécessite le manuscrit)"}
              </div>
              <div style={{ color: dossier.sources.has_evaluation_report ? "#2F7D4A" : "var(--muted)" }}>
                {dossier.sources.has_evaluation_report ? "✅ Rapport d'évaluation disponible" : "ⓘ Aucun rapport d'évaluation (l'agent s'appuiera sur le manuscrit seul)"}
              </div>
              <div style={{ color: dossier.memory.passage_count > 0 ? "#2F7D4A" : "var(--muted)" }}>
                {dossier.memory.passage_count > 0
                  ? `✅ Mémoire prête : ${dossier.memory.passage_count} passages indexés (SAGE cite le chapitre/extrait)`
                  : "ⓘ Mémoire non constituée (lancez le diagnostic pour indexer le manuscrit)"}
              </div>
            </div>
            <div style={{ marginTop: 10 }}>
              <button
                onClick={diagnose}
                disabled={busy || pending || !dossier.sources.has_manuscript_file}
                title={!dossier.sources.has_manuscript_file ? "Déposez d'abord le manuscrit dans la fiche." : undefined}
                style={{ background: "var(--eclosion, #D9B21A)", color: "#0B0B0C", border: "none", borderRadius: 8, padding: "7px 15px", fontWeight: 700, fontSize: 12.5, cursor: busy || pending || !dossier.sources.has_manuscript_file ? "not-allowed" : "pointer", opacity: busy || pending || !dossier.sources.has_manuscript_file ? 0.55 : 1 }}
              >
                {diagnostic ? "Relancer le diagnostic" : "Lancer le diagnostic éditorial"}
              </button>
            </div>
          </div>

          {/* Diagnostic */}
          {diagnostic && (
            <div style={{ border: "1px solid var(--line)", borderRadius: 12, background: "var(--card)", padding: 14, marginBottom: 14 }}>
              <div style={{ fontWeight: 700, fontSize: 13.5, marginBottom: 6 }}>Diagnostic éditorial</div>
              <MessageBody m={diagnostic} />
              <MsgActions m={diagnostic} busy={busy} onPdf={downloadPdf} onDelete={deleteMsg} />
            </div>
          )}

          {/* Dialogue */}
          <div style={{ border: "1px solid var(--line)", borderRadius: 12, background: "var(--card)", padding: 14 }}>
            <div style={{ fontWeight: 700, fontSize: 13.5, marginBottom: 8 }}>Dialogue avec l'éditeur</div>
            {chat.length === 0 && <p style={{ color: "var(--muted)", fontSize: 13 }}>Posez une question sur l'ouvrage (ex. « Le dénouement est-il assez préparé ? », « Le personnage principal est-il crédible ? »).</p>}
            <div style={{ display: "grid", gap: 10, marginBottom: 10 }}>
              {chat.map((m) => (
                <div key={m.id} style={{ display: "flex", justifyContent: m.role === "user" ? "flex-end" : "flex-start" }}>
                  <div style={{ maxWidth: "85%", background: m.role === "user" ? "var(--eclosion-soft, #f6efd8)" : "var(--ivory, #FAF8F2)", border: "1px solid var(--line)", borderRadius: 10, padding: "8px 11px", fontSize: 13 }}>
                    <div style={{ fontSize: 10.5, fontWeight: 700, color: "var(--muted)", marginBottom: 3 }}>{m.role === "user" ? "Vous" : "SAGE"}</div>
                    {m.attachment && <div style={{ fontSize: 11.5, color: "var(--muted)", marginBottom: 3 }}>📎 {m.attachment.name}{m.attachment.lu ? "" : " (non lisible)"}</div>}
                    <MessageBody m={m} />
                    <MsgActions m={m} busy={busy} onPdf={downloadPdf} onDelete={deleteMsg} />
                  </div>
                </div>
              ))}
            </div>
            {dlgFile && (
              <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5, marginBottom: 6 }}>
                <span>📎 {dlgFile.name} <span style={{ color: "var(--muted)" }}>({Math.max(1, Math.round(dlgFile.size / 1024))} Ko)</span></span>
                <button onClick={() => { setDlgFile(null); if (dlgFileRef.current) dlgFileRef.current.value = ""; }} title="Retirer le document" style={{ background: "none", border: "none", cursor: "pointer", color: "var(--muted)", fontSize: 13 }}>✕</button>
              </div>
            )}
            <div style={{ display: "flex", gap: 8, alignItems: "flex-end" }}>
              <input ref={dlgFileRef} type="file" accept=".pdf,.docx,.txt,.md,.csv,.rtf,.jpg,.jpeg,.png,.gif,.webp,.bmp,.tif,.tiff,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain,image/*" style={{ display: "none" }} onChange={(e) => setDlgFile(e.target.files?.[0] ?? null)} />
              <button onClick={() => dlgFileRef.current?.click()} disabled={busy || pending} title="Joindre un document (PDF, Word, image, texte) que SAGE lira" style={{ background: "#fff", border: "1px solid var(--line)", borderRadius: 8, padding: "9px 12px", fontSize: 15, cursor: busy || pending ? "not-allowed" : "pointer", opacity: busy || pending ? 0.55 : 1 }}>📎</button>
              <textarea
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder="Votre question à l'éditeur…"
                rows={2}
                style={{ flex: 1, padding: "8px 10px", border: "1px solid var(--line)", borderRadius: 8, fontSize: 13, resize: "vertical" }}
              />
              <button
                onClick={send}
                disabled={busy || pending || (!input.trim() && !dlgFile)}
                style={{ background: "var(--eclosion, #D9B21A)", color: "#0B0B0C", border: "none", borderRadius: 8, padding: "9px 15px", fontWeight: 700, fontSize: 12.5, cursor: busy || pending || (!input.trim() && !dlgFile) ? "not-allowed" : "pointer", opacity: busy || pending || (!input.trim() && !dlgFile) ? 0.55 : 1, whiteSpace: "nowrap" }}
              >
                Envoyer
              </button>
            </div>
            {pending && <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 6 }}>L'éditeur réfléchit… (la réponse s'affichera ici, vous pouvez patienter ou revenir plus tard)</div>}
          </div>

          {/* Cohérence & conséquences d'une modification */}
          <div style={{ border: "1px solid var(--line)", borderRadius: 12, background: "var(--card)", padding: 14, marginTop: 14 }}>
            <div style={{ fontWeight: 700, fontSize: 13.5, marginBottom: 4 }}>Cohérence & conséquences</div>
            <p style={{ color: "var(--muted)", fontSize: 12, margin: "0 0 10px", lineHeight: 1.5 }}>
              SAGE recherche les contradictions (dates, âges, noms, lieux, faits), les répétitions et les ruptures ; et, si vous envisagez une modification, les passages qui deviendraient incohérents.
            </p>
            {(() => { const d = busy || pending || !dossier.sources.has_manuscript_file; return (
            <button onClick={runCoherence} disabled={d} title={!dossier.sources.has_manuscript_file ? "Déposez d'abord le manuscrit." : undefined} style={{ ...primaryBtnStyle, marginBottom: 8, cursor: d ? "not-allowed" : "pointer", opacity: d ? 0.55 : 1 }}>
              {coherence ? "Relancer l'analyse de cohérence" : "Analyser la cohérence"}
            </button>); })()}
            {coherence && (
              <div style={{ border: "1px solid var(--line)", borderRadius: 8, background: "var(--ivory, #FAF8F2)", padding: 10, marginBottom: 12 }}>
                <div style={{ fontSize: 11, fontWeight: 700, color: "var(--muted)", marginBottom: 3 }}>Analyse de cohérence</div>
                <MessageBody m={coherence} />
                <MsgActions m={coherence} busy={busy} onPdf={downloadPdf} onDelete={deleteMsg} />
              </div>
            )}

            <div style={{ fontSize: 12.5, fontWeight: 600, marginTop: 6, marginBottom: 4 }}>Conséquences d'une modification</div>
            <div style={{ display: "flex", gap: 8, alignItems: "flex-end", marginBottom: 8 }}>
              <textarea value={impactChange} onChange={(e) => setImpactChange(e.target.value)} placeholder="Décrivez la modification envisagée — ex. « Samir passe de 17 à 25 ans » ou « le dénouement devient… »" rows={2} style={{ flex: 1, padding: "8px 10px", border: "1px solid var(--line)", borderRadius: 8, fontSize: 13, resize: "vertical" }} />
              <button onClick={runImpact} disabled={busy || pending || !impactChange.trim()} style={{ ...primaryBtnStyle, whiteSpace: "nowrap", cursor: busy || pending || !impactChange.trim() ? "not-allowed" : "pointer", opacity: busy || pending || !impactChange.trim() ? 0.55 : 1 }}>Vérifier</button>
            </div>
            <div style={{ display: "grid", gap: 10 }}>
              {impacts.map((m) => (
                <div key={m.id} style={{ border: "1px solid var(--line)", borderRadius: 8, padding: 10, background: m.role === "user" ? "var(--eclosion-soft, #f6efd8)" : "var(--ivory, #FAF8F2)" }}>
                  <div style={{ fontSize: 10.5, fontWeight: 700, color: "var(--muted)", marginBottom: 3 }}>{m.role === "user" ? "Modification envisagée" : "SAGE — conséquences"}</div>
                  <MessageBody m={m} />
                  <MsgActions m={m} busy={busy} onPdf={downloadPdf} onDelete={deleteMsg} />
                </div>
              ))}
            </div>
          </div>

          {/* Documentation & traduction */}
          <div style={{ border: "1px solid var(--line)", borderRadius: 12, background: "var(--card)", padding: 14, marginTop: 14 }}>
            <div style={{ fontWeight: 700, fontSize: 13.5, marginBottom: 4 }}>Documentation & traduction</div>
            <p style={{ color: "var(--muted)", fontSize: 12, margin: "0 0 10px", lineHeight: 1.5 }}>
              SAGE repère les affirmations à sourcer (faits/opinions/hypothèses) et les références à vérifier — sans jamais inventer de source. Il peut aussi traduire un passage (français ↔ anglais) en préservant la voix.
            </p>
            {(() => { const d = busy || pending || !dossier.sources.has_manuscript_file; return (
              <button onClick={runDocumentaire} disabled={d} title={!dossier.sources.has_manuscript_file ? "Déposez d'abord le manuscrit." : undefined} style={{ ...primaryBtnStyle, marginBottom: 8, cursor: d ? "not-allowed" : "pointer", opacity: d ? 0.55 : 1 }}>
                {documentaire ? "Relancer la vérification documentaire" : "Vérification documentaire"}
              </button>); })()}
            {documentaire && (
              <div style={{ border: "1px solid var(--line)", borderRadius: 8, background: "var(--ivory, #FAF8F2)", padding: 10, marginBottom: 12 }}>
                <div style={{ fontSize: 11, fontWeight: 700, color: "var(--muted)", marginBottom: 3 }}>Vérification documentaire</div>
                <MessageBody m={documentaire} />
                <MsgActions m={documentaire} busy={busy} onPdf={downloadPdf} onDelete={deleteMsg} />
              </div>
            )}

            <div style={{ fontSize: 12.5, fontWeight: 600, marginTop: 6, marginBottom: 4 }}>Traduction d'un passage</div>
            <div style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 6 }}>
              <label style={{ fontSize: 12.5, display: "inline-flex", alignItems: "center", gap: 5 }}>Vers&nbsp;:
                <select value={trLang} onChange={(e) => setTrLang(e.target.value as "fr" | "en")} style={{ fontSize: 12.5, padding: "4px 6px" }}>
                  <option value="en">Anglais</option>
                  <option value="fr">Français</option>
                </select>
              </label>
            </div>
            <textarea value={trSource} onChange={(e) => setTrSource(e.target.value)} placeholder="Collez le passage à traduire…" rows={3} style={{ width: "100%", padding: "8px 10px", border: "1px solid var(--line)", borderRadius: 8, fontSize: 13, resize: "vertical", marginBottom: 8 }} />
            <button onClick={runTranslation} disabled={busy || pending || !trSource.trim()} style={{ ...primaryBtnStyle, cursor: busy || pending || !trSource.trim() ? "not-allowed" : "pointer", opacity: busy || pending || !trSource.trim() ? 0.55 : 1 }}>Traduire</button>
            <div style={{ display: "grid", gap: 10, marginTop: 10 }}>
              {translations.map((m) => (
                <div key={m.id} style={{ border: "1px solid var(--line)", borderRadius: 8, padding: 10, background: m.role === "user" ? "var(--eclosion-soft, #f6efd8)" : "var(--ivory, #FAF8F2)" }}>
                  <div style={{ fontSize: 10.5, fontWeight: 700, color: "var(--muted)", marginBottom: 3 }}>{m.role === "user" ? "À traduire" : "SAGE — traduction"}</div>
                  <MessageBody m={m} />
                  <MsgActions m={m} busy={busy} onPdf={downloadPdf} onDelete={deleteMsg} />
                </div>
              ))}
            </div>
          </div>

          {/* Livrables éditoriaux : ce que l'éditeur PRODUIT */}
          <div style={{ border: "1px solid var(--line)", borderRadius: 12, background: "var(--card)", padding: 14, marginTop: 14 }}>
            <div style={{ fontWeight: 700, fontSize: 13.5, marginBottom: 4 }}>Livrables éditoriaux</div>
            <p style={{ color: "var(--muted)", fontSize: 12, margin: "0 0 10px", lineHeight: 1.5 }}>
              SAGE rédige des documents prêts à l'emploi à partir de l'ouvrage. Chaque livrable se télécharge en PDF (en-tête « Éditions Éclosion — Service éditorial »).
            </p>
            {([
              { key: "fiche", title: "Fiche de lecture", desc: "Synthèse orientée décision : pitch, public, forces/faiblesses et recommandation (publier / retravailler / refuser).", msg: ficheLecture, fn: requestAiEditorFicheLecture, label: "Fiche de lecture" },
              { key: "presentation", title: "Textes de présentation & promotion", desc: "4e de couverture, résumé catalogue, synopsis, argumentaire libraires/presse, accroche, mots-clés.", msg: presentation, fn: requestAiEditorPresentation, label: "Textes de présentation" },
              { key: "lettre", title: "Lettre à l'auteur", desc: "Courrier éditorial diplomate (forces, axes de travail par priorité, points laissés libres), signé au nom du Service éditorial.", msg: lettreAuteur, fn: requestAiEditorLettreAuteur, label: "Lettre à l'auteur" },
              { key: "titrologie", title: "Titrologie — propositions de titres", desc: "À partir du contenu réel : 10 titres (et sous-titres), comparatif, recommandation + titre alternatif, et appréciation du potentiel commercial. Vérifications externes (titres déjà publiés, disponibilité) signalées, jamais inventées.", msg: titrologie, fn: requestAiEditorTitrologie, label: "Titrologie" },
            ] as const).map((d) => {
              const disabled = busy || pending || !dossier.sources.has_manuscript_file;
              return (
                <div key={d.key} style={{ marginBottom: 12 }}>
                  <div style={{ fontSize: 12.5, fontWeight: 700, marginBottom: 2 }}>{d.title}</div>
                  <p style={{ color: "var(--muted)", fontSize: 11.5, margin: "0 0 6px", lineHeight: 1.45 }}>{d.desc}</p>
                  <button onClick={() => runDeliverable(d.fn, d.label)} disabled={disabled} title={!dossier.sources.has_manuscript_file ? "Déposez d'abord le manuscrit." : undefined} style={{ ...primaryBtnStyle, cursor: disabled ? "not-allowed" : "pointer", opacity: disabled ? 0.55 : 1 }}>
                    {d.msg ? `Régénérer — ${d.title.toLowerCase()}` : `Générer — ${d.title.toLowerCase()}`}
                  </button>
                  {d.msg && (
                    <div style={{ border: "1px solid var(--line)", borderRadius: 8, background: "var(--ivory, #FAF8F2)", padding: 10, marginTop: 8 }}>
                      <MessageBody m={d.msg} />
                      <MsgActions m={d.msg} busy={busy} onPdf={downloadPdf} onDelete={deleteMsg} />
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {/* Préparation de copie & normes : ce que l'éditeur CORRIGE */}
          <div style={{ border: "1px solid var(--line)", borderRadius: 12, background: "var(--card)", padding: 14, marginTop: 14 }}>
            <div style={{ fontWeight: 700, fontSize: 13.5, marginBottom: 4 }}>Préparation de copie & normes</div>
            <p style={{ color: "var(--muted)", fontSize: 12, margin: "0 0 10px", lineHeight: 1.5 }}>
              SAGE prépare la copie d'un chapitre (texte corrigé + liste des corrections classées), contrôle et harmonise les références bibliographiques, et vérifie la typographie selon la langue. Il ne touche jamais au fond ni à la voix de l'auteur.
            </p>

            {/* Préparation de copie d'un chapitre (ou d'un passage collé) */}
            <div style={{ fontSize: 12.5, fontWeight: 700, marginBottom: 4 }}>Préparation de copie</div>
            <div style={{ display: "flex", gap: 14, flexWrap: "wrap", marginBottom: 8 }}>
              <label style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 12.5 }}>
                <input type="radio" name="cemode" checked={ceMode === "chapter"} onChange={() => setCeMode("chapter")} /> Un chapitre de l'ouvrage
              </label>
              <label style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 12.5 }}>
                <input type="radio" name="cemode" checked={ceMode === "paste"} onChange={() => setCeMode("paste")} /> Un texte que je colle
              </label>
            </div>
            {ceMode === "chapter" ? (
              chapters.length > 0 ? (
                <select value={ceChapter} onChange={(e) => setCeChapter(e.target.value)} style={{ width: "100%", padding: "8px 10px", border: "1px solid var(--line)", borderRadius: 8, fontSize: 13, marginBottom: 8 }}>
                  <option value="">— choisir un chapitre —</option>
                  {chapters.map((c) => (<option key={c} value={c}>{c}</option>))}
                </select>
              ) : (
                <p style={{ color: "var(--muted)", fontSize: 12, margin: "0 0 8px", lineHeight: 1.45 }}>Aucun chapitre indexé pour l'instant. Lancez d'abord le <b>diagnostic</b> (il découpe et indexe l'ouvrage), ou choisissez « Un texte que je colle ».</p>
              )
            ) : (
              <textarea value={ceSource} onChange={(e) => setCeSource(e.target.value)} placeholder="Collez le chapitre ou le passage à préparer…" rows={5} style={{ width: "100%", padding: "8px 10px", border: "1px solid var(--line)", borderRadius: 8, fontSize: 13, resize: "vertical", marginBottom: 8 }} />
            )}
            {(() => { const d = busy || pending || (ceMode === "chapter" ? !ceChapter : !ceSource.trim()); return (
              <button onClick={runCopyedit} disabled={d} style={{ ...primaryBtnStyle, cursor: d ? "not-allowed" : "pointer", opacity: d ? 0.55 : 1 }}>Préparer la copie</button>
            ); })()}
            <div style={{ display: "grid", gap: 10, marginTop: 10 }}>
              {copyedits.map((m) => (
                m.role === "user" ? (
                  <div key={m.id} style={{ fontSize: 11.5, color: "var(--muted)", fontWeight: 700 }}>✍ {m.content.split("\n")[0]}</div>
                ) : (
                  <div key={m.id} style={{ border: "1px solid var(--line)", borderRadius: 8, background: "var(--ivory, #FAF8F2)", padding: 10 }}>
                    <MessageBody m={m} />
                    <MsgActions m={m} busy={busy} onPdf={downloadPdf} onDelete={deleteMsg} />
                  </div>
                )
              ))}
            </div>

            {/* Contrôle bibliographique */}
            <div style={{ fontSize: 12.5, fontWeight: 700, marginTop: 14, marginBottom: 4 }}>Références bibliographiques</div>
            {(() => { const d = busy || pending || !dossier.sources.has_manuscript_file; return (
              <button onClick={() => runDeliverable(requestAiEditorBibliographie, "Contrôle bibliographique")} disabled={d} title={!dossier.sources.has_manuscript_file ? "Déposez d'abord le manuscrit." : undefined} style={{ ...primaryBtnStyle, cursor: d ? "not-allowed" : "pointer", opacity: d ? 0.55 : 1 }}>
                {bibliographie ? "Relancer le contrôle bibliographique" : "Contrôler & harmoniser la bibliographie"}
              </button>); })()}
            {bibliographie && (
              <div style={{ border: "1px solid var(--line)", borderRadius: 8, background: "var(--ivory, #FAF8F2)", padding: 10, marginTop: 8 }}>
                <MessageBody m={bibliographie} />
                <MsgActions m={bibliographie} busy={busy} onPdf={downloadPdf} onDelete={deleteMsg} />
              </div>
            )}

            {/* Contrôle typographique */}
            <div style={{ fontSize: 12.5, fontWeight: 700, marginTop: 14, marginBottom: 4 }}>Typographie</div>
            {(() => { const d = busy || pending || !dossier.sources.has_manuscript_file; return (
              <button onClick={() => runDeliverable(requestAiEditorTypographie, "Contrôle typographique")} disabled={d} title={!dossier.sources.has_manuscript_file ? "Déposez d'abord le manuscrit." : undefined} style={{ ...primaryBtnStyle, cursor: d ? "not-allowed" : "pointer", opacity: d ? 0.55 : 1 }}>
                {typographie ? "Relancer le contrôle typographique" : "Vérifier la typographie"}
              </button>); })()}
            {typographie && (
              <div style={{ border: "1px solid var(--line)", borderRadius: 8, background: "var(--ivory, #FAF8F2)", padding: 10, marginTop: 8 }}>
                <MessageBody m={typographie} />
                <MsgActions m={typographie} busy={busy} onPdf={downloadPdf} onDelete={deleteMsg} />
              </div>
            )}
          </div>

          {/* Atelier de réécriture */}
          <div style={{ border: "1px solid var(--line)", borderRadius: 12, background: "var(--card)", padding: 14, marginTop: 14 }}>
            <div style={{ fontWeight: 700, fontSize: 13.5, marginBottom: 4 }}>Atelier de réécriture</div>
            <p style={{ color: "var(--muted)", fontSize: 12, margin: "0 0 10px", lineHeight: 1.5 }}>
              Collez le passage à retravailler, choisissez un mode, et SAGE propose une réécriture + une explication. <b>L'original est conservé</b> ; rien n'est appliqué au manuscrit tant que vous n'avez pas accepté.
            </p>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 8 }}>
              {(Object.keys(REWRITE_MODE_LABELS) as RewriteMode[]).map((mode) => (
                <label key={mode} style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 12.5, border: "1px solid var(--line)", borderRadius: 8, padding: "5px 9px", background: rwMode === mode ? "var(--eclosion-soft, #f6efd8)" : "#fff", cursor: "pointer" }}>
                  <input type="radio" name="rwmode" checked={rwMode === mode} onChange={() => setRwMode(mode)} />
                  {REWRITE_MODE_LABELS[mode]}
                </label>
              ))}
            </div>
            <textarea value={rwSource} onChange={(e) => setRwSource(e.target.value)} placeholder="Collez ici le passage à réécrire…" rows={4} style={{ width: "100%", padding: "8px 10px", border: "1px solid var(--line)", borderRadius: 8, fontSize: 13, resize: "vertical", marginBottom: 8 }} />
            <input value={rwInstruction} onChange={(e) => setRwInstruction(e.target.value)} placeholder="Consigne particulière (facultatif) — ex. « rendre le dialogue plus vif »" style={{ width: "100%", padding: "7px 10px", border: "1px solid var(--line)", borderRadius: 8, fontSize: 12.5, marginBottom: 8 }} />
            <button onClick={requestRewrite} disabled={busy || pending || !rwSource.trim()} style={{ background: "var(--eclosion, #D9B21A)", color: "#0B0B0C", border: "none", borderRadius: 8, padding: "8px 15px", fontWeight: 700, fontSize: 12.5, cursor: busy || pending || !rwSource.trim() ? "not-allowed" : "pointer", opacity: busy || pending || !rwSource.trim() ? 0.55 : 1 }}>
              Proposer une réécriture
            </button>

            <div style={{ display: "grid", gap: 12, marginTop: 14 }}>
              {rewrites.map((r) => <RewriteCard key={r.id} r={r} busy={busy} onDecide={decide} manuscriptTitle={dossier?.manuscript.title ?? "Ouvrage"} />)}
            </div>
          </div>

          {/* Journal éditorial : historique lisible de tout mouvement de SAGE */}
          <div style={{ border: "1px solid var(--line)", borderRadius: 12, background: "var(--card)", padding: 14, marginTop: 14 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <div style={{ fontWeight: 700, fontSize: 13.5 }}>Journal éditorial</div>
              <button onClick={toggleJournal} style={{ ...rowBtnStyle, width: "auto", fontWeight: 700, padding: "6px 12px" }}>
                {journalOpen ? "Masquer le journal ▴" : "Afficher le journal ▾"}
              </button>
            </div>
            <p style={{ color: "var(--muted)", fontSize: 12, margin: "6px 0 0", lineHeight: 1.5 }}>
              L'historique daté de toutes les interventions de SAGE sur cet ouvrage (analyses, livrables, réécritures et leurs décisions, préparations de copie, suppressions). Consultable et téléchargeable en PDF.
            </p>
            {journalOpen && (
              <div style={{ marginTop: 10 }}>
                {journalBusy && !journal && <p style={{ color: "var(--muted)", fontSize: 12.5 }}>Chargement du journal…</p>}
                {journal && journal.length === 0 && <p style={{ color: "var(--muted)", fontSize: 12.5 }}>Aucune intervention enregistrée pour l'instant.</p>}
                {journal && journal.length > 0 && (
                  <>
                    <div style={{ display: "flex", gap: 8, marginBottom: 10, flexWrap: "wrap" }}>
                      <button onClick={downloadJournalPdf} style={{ ...primaryBtnStyle, padding: "6px 13px" }}>📄 Télécharger le journal (PDF)</button>
                      <button onClick={refreshJournal} disabled={journalBusy} style={{ ...rowBtnStyle, width: "auto", padding: "6px 12px", opacity: journalBusy ? 0.55 : 1 }}>Rafraîchir</button>
                    </div>
                    <div style={{ display: "grid", gap: 0 }}>
                      {journal.map((e, i) => (
                        <div key={i} style={{ display: "flex", gap: 10, padding: "8px 0", borderTop: i === 0 ? "none" : "1px solid var(--line)" }}>
                          <span style={{ fontFamily: "var(--font-mono, ui-monospace, monospace)", fontSize: 11, color: "var(--muted)", whiteSpace: "nowrap", flexShrink: 0 }}>{fmtDate(e.at)}</span>
                          <div style={{ minWidth: 0 }}>
                            <div style={{ fontSize: 12.5, fontWeight: 600 }}>
                              {e.label}
                              {e.status && <span style={{ marginLeft: 6, fontSize: 10.5, fontWeight: 700, color: STATUS_COLOR[e.status] ?? "var(--muted)" }}>· {STATUS_FR[e.status] ?? e.status}</span>}
                            </div>
                            {e.actor && <div style={{ fontSize: 11, color: "var(--muted)", marginTop: 1 }}>par {e.actor}</div>}
                            {e.detail && <div style={{ fontSize: 11.5, color: "var(--muted)", marginTop: 2, lineHeight: 1.4 }}>{e.detail}</div>}
                          </div>
                        </div>
                      ))}
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
        </>
      )}
    </section>
  );
}

const rowBtnStyle: React.CSSProperties = {
  display: "flex",
  justifyContent: "space-between",
  alignItems: "center",
  gap: 8,
  width: "100%",
  textAlign: "left",
  background: "#fff",
  border: "1px solid var(--line)",
  borderRadius: 8,
  padding: "9px 11px",
  fontSize: 13,
  cursor: "pointer",
};

const primaryBtnStyle: React.CSSProperties = {
  background: "var(--eclosion, #D9B21A)",
  color: "#0B0B0C",
  border: "none",
  borderRadius: 8,
  padding: "8px 15px",
  fontWeight: 700,
  fontSize: 12.5,
  cursor: "pointer",
};

function MessageBody({ m }: { m: AiEditorMessage }) {
  if (m.status === "pending") return <span style={{ color: "var(--muted)", fontStyle: "italic" }}>Analyse en cours…</span>;
  if (m.status === "erreur") return <AiSoftError inline message={m.error_message} fallback="L'analyse n'a pas abouti — réessayez." />;
  return <div style={{ whiteSpace: "pre-wrap", lineHeight: 1.55 }}>{m.content}</div>;
}

const linkBtnStyle: React.CSSProperties = {
  background: "none",
  border: "none",
  padding: 0,
  fontSize: 11.5,
  color: "var(--muted)",
  cursor: "pointer",
  textDecoration: "underline",
};

// Actions sur un message : télécharger la réponse de SAGE en PDF (réponses
// abouties uniquement) et/ou supprimer le message (suppression logique).
function MsgActions({ m, busy, onPdf, onDelete }: { m: AiEditorMessage; busy: boolean; onPdf: (m: AiEditorMessage) => void; onDelete: (id: string) => void }) {
  const canPdf = m.role === "assistant" && m.status === "done" && !!m.content;
  return (
    <div style={{ display: "flex", gap: 12, marginTop: 6 }}>
      {canPdf && <button onClick={() => onPdf(m)} disabled={busy} style={{ ...linkBtnStyle, cursor: busy ? "not-allowed" : "pointer" }}>📄 Télécharger en PDF</button>}
      <button onClick={() => onDelete(m.id)} disabled={busy} style={{ ...linkBtnStyle, cursor: busy ? "not-allowed" : "pointer" }}>🗑 Supprimer</button>
    </div>
  );
}

const REWRITE_CARD_MODE: Record<string, string> = { fidele: "Fidèle à l'auteur", renforce: "Littérairement renforcé", alternatif: "Proposition alternative" };
const STATUS_BADGE: Record<string, { label: string; color: string }> = {
  pending: { label: "En cours…", color: "#B87400" },
  done: { label: "Proposition prête", color: "var(--eclosion-dark, #9a7a12)" },
  erreur: { label: "Échec", color: "#B23A2E" },
  accepted: { label: "Acceptée", color: "#2F7D4A" },
  rejected: { label: "Refusée", color: "var(--muted)" },
};

// Compose le livrable markdown d'une réécriture (même structure que le .docx
// serveur) pour le PDF produit côté navigateur.
function rewriteDeliverableMarkdown(r: AiEditorRewrite, title: string): string {
  const parts: string[] = [`# Réécriture éditoriale — ${title}`, `Réécriture ${REWRITE_CARD_MODE[r.mode] ?? r.mode}.`];
  if (r.instruction) parts.push(`Consigne : ${r.instruction}`);
  parts.push("## Texte réécrit", r.proposed_text.trim());
  if (r.explanation && r.explanation.trim()) parts.push("## Observations éditoriales", r.explanation.trim());
  parts.push("## Texte initial", r.source_text.trim());
  return parts.join("\n\n");
}

function RewriteCard({ r, busy, onDecide, manuscriptTitle }: { r: AiEditorRewrite; busy: boolean; onDecide: (id: string, d: "accepted" | "rejected") => void; manuscriptTitle: string }) {
  const badge = STATUS_BADGE[r.status] ?? STATUS_BADGE.done;
  const finalized = r.status === "done" || r.status === "accepted" || r.status === "rejected";
  return (
    <div style={{ border: "1px solid var(--line)", borderRadius: 10, background: "var(--ivory, #FAF8F2)", padding: 12 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 6 }}>
        <span style={{ fontSize: 12, fontWeight: 700 }}>Mode : {REWRITE_CARD_MODE[r.mode] ?? r.mode}</span>
        <span style={{ fontSize: 11, fontWeight: 700, color: badge.color }}>{badge.label}</span>
      </div>
      {r.instruction && <div style={{ fontSize: 11.5, color: "var(--muted)", marginBottom: 6 }}>Consigne : {r.instruction}</div>}
      {r.status === "erreur" ? (
        <AiSoftError message={r.error_message} fallback="La réécriture n'a pas abouti — réessayez." />
      ) : r.status === "pending" ? (
        <div style={{ color: "var(--muted)", fontStyle: "italic", fontSize: 12.5 }}>SAGE réécrit le passage…</div>
      ) : (
        <>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
            <div>
              <div style={{ fontSize: 10.5, fontWeight: 700, color: "var(--muted)", marginBottom: 3 }}>ORIGINAL</div>
              <div style={{ fontSize: 12.5, whiteSpace: "pre-wrap", lineHeight: 1.5, background: "#fff", border: "1px solid var(--line)", borderRadius: 6, padding: 8, maxHeight: 220, overflow: "auto" }}>{r.source_text}</div>
            </div>
            <div>
              <div style={{ fontSize: 10.5, fontWeight: 700, color: "var(--eclosion-dark, #9a7a12)", marginBottom: 3 }}>PROPOSÉ PAR SAGE</div>
              <div style={{ fontSize: 12.5, whiteSpace: "pre-wrap", lineHeight: 1.5, background: "#fff", border: "1px solid var(--eclosion, #D9B21A)", borderRadius: 6, padding: 8, maxHeight: 220, overflow: "auto" }}>{r.proposed_text}</div>
            </div>
          </div>
          {r.explanation && (
            <div style={{ fontSize: 12, marginTop: 8, lineHeight: 1.5 }}>
              <span style={{ fontWeight: 700 }}>Explication : </span><span style={{ whiteSpace: "pre-wrap" }}>{r.explanation}</span>
            </div>
          )}
          {(r.status === "done") && (
            <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
              <button onClick={() => onDecide(r.id, "accepted")} disabled={busy} style={{ background: "#2F7D4A", color: "#fff", border: "none", borderRadius: 8, padding: "6px 13px", fontWeight: 700, fontSize: 12.5, cursor: busy ? "not-allowed" : "pointer" }}>Accepter</button>
              <button onClick={() => onDecide(r.id, "rejected")} disabled={busy} style={{ background: "#fff", color: "var(--ink)", border: "1px solid var(--line)", borderRadius: 8, padding: "6px 13px", fontWeight: 600, fontSize: 12.5, cursor: busy ? "not-allowed" : "pointer" }}>Refuser</button>
            </div>
          )}
          {finalized && r.proposed_text.trim() && (
            <div style={{ marginTop: 10, borderTop: "1px solid var(--line)", paddingTop: 8 }}>
              <div style={{ fontSize: 10.5, fontWeight: 700, color: "var(--muted)", marginBottom: 5 }}>LIVRABLES DE RÉÉCRITURE</div>
              <div style={{ display: "flex", gap: 14, flexWrap: "wrap" }}>
                <a href={aiEditorRewriteDocxUrl(r.id)} title="Télécharger la réécriture en Word modifiable (.docx)" style={{ fontSize: 11.5, color: "var(--eclosion-dark, #9a7a12)", textDecoration: "underline", cursor: "pointer" }}>⬇️ Télécharger en Word</a>
                <button onClick={() => { void downloadSageAnswerPdf(rewriteDeliverableMarkdown(r, manuscriptTitle), { dateIso: r.created_at, fileStem: `Reecriture-${new Date(r.created_at).toISOString().slice(0, 10).replace(/-/g, "")}` }); }} title="Télécharger la réécriture en PDF" style={{ background: "none", border: "none", padding: 0, fontSize: 11.5, color: "var(--eclosion-dark, #9a7a12)", textDecoration: "underline", cursor: "pointer" }}>⬇️ Télécharger en PDF</button>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
