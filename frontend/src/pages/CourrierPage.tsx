import { useCallback, useEffect, useMemo, useState } from "react";
import {
  getCourrierFormContext, getCourrierDashboard, listCourriers, getCourrier, createCourrier, createCourrierDemandeDG,
  enregistrerCourrier, affecterCourrier, ajouterMouvement, ajouterPreuve, ajouterValidation, changerStatutCourrier,
  getCourrierRegistre, listCourrierDossiers, createCourrierDossier, listCourrierCorrespondants, createCourrierCorrespondant,
  listCourrierDelegations, createCourrierDelegation, revokeCourrierDelegation,
  getCourrierStats, prolongerEcheance, getCourrierParametres, setCourrierGouvernance, setCourrierCircuits,
  diffuserNoteInterne, accuserCourrier, getCourrierModeles, setCourrierModeles,
  rechercheCourrier, archiverCourrier, listCourrierArchives,
  listCourrierPieces, uploadCourrierPiece, courrierPieceDownloadUrl, type CourrierPiece,
  type CourrierFormContext, type CourrierDashboard, type CourrierListItem, type CourrierDetail,
  type CourrierDossier, type CourrierCorrespondantRow, type CourrierDelegationRow,
  type CourrierStats, type CourrierParametres, type CourrierGovernance, type CourrierCircuits, type CourrierCircuitBySens,
  type CourrierTemplate, type CourrierArchiveRow,
} from "../api/client";
import { Button } from "../components/Button";
import { Modal, Field } from "../components/Modal";
import { TableScroll } from "../components/TableScroll";
import { GuidanceNote } from "../components/GuidanceNote";
import { AideRubrique } from "../components/AideRubrique";

// ════════════════════════════════════════════════════════════════════════════
// SERVICE DE COURRIER (Bureau d'ordre) — Lot 1 « Socle » (D-123, docs/07).
// Enregistrer, numéroter, ventiler (un seul responsable principal), tracer les
// remises horodatées avec l'identité du déposant, les décharges, valider, clore.
// Confidentialité contrôlée au serveur : un contenu protégé n'est jamais envoyé
// à un non-habilité (ici on affiche simplement « 🔒 Contenu protégé »).
// ════════════════════════════════════════════════════════════════════════════

const SENS_LABEL: Record<string, string> = { arrivee: "Arrivée", depart: "Départ", interne: "Interne" };
const CONF_LABEL: Record<string, string> = { normal: "Normal", confidentiel: "Confidentiel", secret: "Secret" };
const PRIO_LABEL: Record<string, string> = { normale: "Normale", haute: "Haute", urgente: "Urgente" };
const STATUT_LABEL: Record<string, string> = {
  recu: "Reçu", enregistre: "Enregistré", affecte: "Affecté", en_traitement: "En traitement",
  en_attente_contribution: "Attente contribution", reponse_a_preparer: "Réponse à préparer", traite: "Traité",
  brouillon: "Brouillon", soumis: "Soumis", a_corriger: "À corriger", en_validation: "En validation",
  a_signer: "À signer", pret_a_expedier: "Prêt à expédier", expedie: "Expédié", decharge: "Déchargé",
  clos: "Clos", suspendu: "Suspendu", annule: "Annulé",
};
const STATUT_COLOR: Record<string, string> = {
  clos: "var(--success)", decharge: "var(--success)", traite: "var(--success)",
  suspendu: "var(--amber)", a_corriger: "var(--amber)", annule: "var(--danger)",
};
const ROLE_LABEL: Record<string, string> = { principal: "Responsable principal", consulte: "Consulté", informe: "Informé" };

const fdate = (s: string | null) => (s ? new Date(s).toLocaleDateString("fr-FR") : "—");
const fdatetime = (s: string | null) => (s ? new Date(s).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" }) : "—");
const nowLocalInput = () => {
  const d = new Date();
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 16);
};

type Tab = "tableau" | "recherche" | "arrivees" | "recus" | "departs" | "demandes" | "interne" | "dossiers" | "registre" | "correspondants" | "archives" | "statistiques" | "delegations" | "parametres";

const CAT_INTERNE_LABEL: Record<string, string> = { note_service: "Note de service", circulaire: "Circulaire", transmission: "Transmission", information: "Information" };

// Panneau « carte » sans titre imposé (le composant Card partagé exige un titre).
function Panel({ children }: { children: React.ReactNode }) {
  return <div style={{ background: "var(--card)", border: "1px solid var(--line)", borderRadius: 14, padding: "clamp(14px, 2.5vw, 22px)", marginBottom: 14 }}>{children}</div>;
}

function Pill({ children, color }: { children: React.ReactNode; color?: string }) {
  return (
    <span style={{ display: "inline-block", padding: "2px 9px", borderRadius: 999, fontSize: 12, fontWeight: 600, background: "var(--paper)", border: "1px solid var(--line)", color: color ?? "var(--ink)" }}>{children}</span>
  );
}
function Num({ children }: { children: React.ReactNode }) {
  return <span style={{ fontFamily: "var(--font-mono)" }}>{children}</span>;
}

export function CourrierPage({ userId, canSaisie = false, canValidate = false, canAdmin = false, isDG = false }: { userId?: string; canSaisie?: boolean; canValidate?: boolean; canAdmin?: boolean; isDG?: boolean }) {
  const [tab, setTab] = useState<Tab>("tableau");
  const [ctx, setCtx] = useState<CourrierFormContext | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [creating, setCreating] = useState<null | "courrier" | "demande">(null);

  useEffect(() => { getCourrierFormContext().then(setCtx).catch((e) => setError(String(e))); }, []);

  const TABS: { key: Tab; label: string; show: boolean }[] = [
    { key: "tableau", label: "Tableau de bord", show: true },
    { key: "recherche", label: "Recherche", show: true },
    { key: "arrivees", label: "Arrivées à ventiler", show: true },
    { key: "recus", label: "Mes courriers reçus", show: true },
    { key: "departs", label: "Départs", show: true },
    { key: "demandes", label: "Demandes DG", show: true },
    { key: "interne", label: "Courrier interne", show: true },
    { key: "dossiers", label: "Dossiers", show: true },
    { key: "registre", label: "Registre", show: true },
    { key: "correspondants", label: "Correspondants", show: true },
    { key: "archives", label: "Archives", show: true },
    { key: "statistiques", label: "Statistiques", show: true },
    { key: "delegations", label: "Suppléances", show: canAdmin },
    { key: "parametres", label: "Paramètres", show: canAdmin },
  ];

  return (
    <div style={{ padding: "clamp(16px, 4vw, 32px)", maxWidth: 1180, margin: "0 auto" }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 16, flexWrap: "wrap", marginBottom: 12 }}>
        <div>
          <h1 style={{ margin: 0, fontFamily: "var(--font-title)" }}>Service de courrier</h1>
          <p style={{ margin: "4px 0 0", color: "var(--muted)" }}>Bureau d'ordre — enregistrement, ventilation et traçabilité du courrier.</p>
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          {canSaisie && <Button variant="add" onClick={() => setCreating("courrier")}>+ Nouveau courrier</Button>}
          {canSaisie && isDG && <Button variant="view" onClick={() => setCreating("demande")}>Demander un courrier (DG)</Button>}
          <AideRubrique module="courrier" />
        </div>
      </div>

      {error && <Panel><div style={{ color: "var(--danger)" }}>{error}</div></Panel>}

      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 16, borderBottom: "1px solid var(--line)", paddingBottom: 8 }}>
        {TABS.filter((t) => t.show).map((t) => (
          <button
            key={t.key}
            onClick={() => setTab(t.key)}
            style={{
              border: "none", cursor: "pointer", padding: "7px 13px", borderRadius: 9, fontSize: 14, fontWeight: 600,
              background: tab === t.key ? "var(--ink)" : "transparent", color: tab === t.key ? "#fff" : "var(--muted)",
            }}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === "tableau" && <DashboardTab />}
      {tab === "recherche" && <RechercheTab onOpen={setDetailId} />}
      {tab === "arrivees" && <ListTab rubrique="arrivees_a_ventiler" emptyLabel="Aucune arrivée à ventiler." onOpen={setDetailId} />}
      {tab === "recus" && <ListTab rubrique="mes_recus" emptyLabel="Aucun courrier ne vous est affecté." onOpen={setDetailId} />}
      {tab === "departs" && <ListTab sens="depart" emptyLabel="Aucun courrier au départ." onOpen={setDetailId} />}
      {tab === "demandes" && <ListTab rubrique="demandes_dg" emptyLabel="Aucune demande de la Direction générale." onOpen={setDetailId} />}
      {tab === "interne" && <InterneTab ctx={ctx} canSaisie={canSaisie} onOpen={setDetailId} />}
      {tab === "dossiers" && <DossiersTab canSaisie={canSaisie} />}
      {tab === "registre" && <RegistreTab onOpen={setDetailId} />}
      {tab === "correspondants" && <CorrespondantsTab canSaisie={canSaisie} />}
      {tab === "archives" && <ArchivesTab onOpen={setDetailId} />}
      {tab === "statistiques" && <StatistiquesTab />}
      {tab === "delegations" && <DelegationsTab canAdmin={canAdmin} partners={ctx?.partners ?? []} />}
      {tab === "parametres" && <ParametresTab canAdmin={canAdmin} />}

      {detailId && (
        <CourrierDetailModal
          id={detailId}
          ctx={ctx}
          userId={userId}
          canSaisie={canSaisie}
          canValidate={canValidate}
          canAdmin={canAdmin}
          onClose={() => setDetailId(null)}
        />
      )}
      {creating && (
        <CreateCourrierModal
          mode={creating}
          ctx={ctx}
          onClose={() => setCreating(null)}
          onCreated={(id) => { setCreating(null); setDetailId(id); }}
        />
      )}
    </div>
  );
}

// ─── Tableau de bord ──────────────────────────────────────────────────────────
function DashboardTab() {
  const [d, setD] = useState<CourrierDashboard | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { getCourrierDashboard().then(setD).catch((e) => setErr(String(e))); }, []);
  if (err) return <Panel><div style={{ color: "var(--danger)" }}>{err}</div></Panel>;
  if (!d) return <Panel>Chargement…</Panel>;
  const tiles: { label: string; value: number; color?: string }[] = [
    { label: "Total courriers", value: d.total },
    { label: "En cours", value: d.en_cours, color: "var(--eclosion)" },
    { label: "Arrivées à ventiler", value: d.arrivees_a_ventiler, color: "var(--amber)" },
    { label: "Urgents ouverts", value: d.urgents_ouverts, color: "var(--danger)" },
    { label: "Suspendus", value: d.suspendus, color: "var(--amber)" },
    { label: "Clos", value: d.clos, color: "var(--success)" },
    { label: "Annulés", value: d.annules },
    { label: "Âge moyen (j) ouverts", value: d.age_moyen_ouverts_jours },
  ];
  return (
    <div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(165px, 1fr))", gap: 12, marginBottom: 14 }}>
        {tiles.map((t) => (
          <Panel key={t.label}>
            <div style={{ color: "var(--muted)", fontSize: 13 }}>{t.label}</div>
            <div style={{ fontFamily: "var(--font-mono)", fontSize: 30, fontWeight: 700, color: t.color ?? "var(--ink)" }}>{t.value}</div>
          </Panel>
        ))}
      </div>
      <Panel>
        <h3 style={{ marginTop: 0 }}>Répartition par sens</h3>
        <div style={{ display: "flex", gap: 20, flexWrap: "wrap" }}>
          <div>Arrivées : <Num>{d.par_sens.arrivee}</Num></div>
          <div>Départs : <Num>{d.par_sens.depart}</Num></div>
          <div>Interne : <Num>{d.par_sens.interne}</Num></div>
        </div>
      </Panel>
    </div>
  );
}

// ─── Liste générique (rubrique / sens) ───────────────────────────────────────
function ListTab({ rubrique, sens, emptyLabel, onOpen }: { rubrique?: string; sens?: string; emptyLabel: string; onOpen: (id: string) => void }) {
  const [rows, setRows] = useState<CourrierListItem[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const load = useCallback(() => {
    listCourriers({ rubrique, sens, recherche: q || undefined }).then(setRows).catch((e) => setErr(String(e)));
  }, [rubrique, sens, q]);
  useEffect(() => { load(); }, [load]);
  return (
    <Panel>
      <div style={{ display: "flex", gap: 8, marginBottom: 10, flexWrap: "wrap" }}>
        <input placeholder="Rechercher (numéro, objet, correspondant)…" value={q} onChange={(e) => setQ(e.target.value)} style={inputStyle} />
        <Button variant="view" size="sm" onClick={load}>Rechercher</Button>
      </div>
      {err && <div style={{ color: "var(--danger)" }}>{err}</div>}
      {rows && rows.length === 0 && <div style={{ color: "var(--muted)", padding: "12px 0" }}>{emptyLabel}</div>}
      {rows && rows.length > 0 && <CourrierTable rows={rows} onOpen={onOpen} />}
      {!rows && !err && <div>Chargement…</div>}
    </Panel>
  );
}

function CourrierTable({ rows, onOpen }: { rows: CourrierListItem[]; onOpen: (id: string) => void }) {
  return (
    <TableScroll>
      <table className="ecl-table" style={{ width: "100%", borderCollapse: "collapse" }}>
        <thead>
          <tr>
            <th style={th}>Numéro / Réf.</th>
            <th style={th}>Sens</th>
            <th style={th}>Objet</th>
            <th style={th}>Priorité</th>
            <th style={th}>Statut</th>
            <th style={th}>Créé le</th>
            <th style={th}></th>
          </tr>
        </thead>
        <tbody>
          {rows.map((c) => (
            <tr key={c.id} style={{ borderTop: "1px solid var(--line)" }}>
              <td style={td}><Num>{c.numero ?? c.ref_provisoire ?? "—"}</Num></td>
              <td style={td}>{SENS_LABEL[c.sens]}{c.confidentialite !== "normal" && <> <span title={CONF_LABEL[c.confidentialite]}>🔒</span></>}</td>
              <td style={td}>{c.objet}</td>
              <td style={td}>{c.priorite !== "normale" ? <Pill color={c.priorite === "urgente" ? "var(--danger)" : "var(--amber)"}>{PRIO_LABEL[c.priorite]}</Pill> : <span style={{ color: "var(--muted)" }}>—</span>}</td>
              <td style={td}><Pill color={STATUT_COLOR[c.statut]}>{STATUT_LABEL[c.statut] ?? c.statut}</Pill></td>
              <td style={td}>{fdate(c.created_at)}</td>
              <td style={td}><Button variant="view" size="sm" onClick={() => onOpen(c.id)}>Ouvrir</Button></td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableScroll>
  );
}

// ─── Détail + actions ─────────────────────────────────────────────────────────
function CourrierDetailModal({ id, ctx, userId, canSaisie, canValidate, canAdmin, onClose }: { id: string; ctx: CourrierFormContext | null; userId?: string; canSaisie: boolean; canValidate: boolean; canAdmin?: boolean; onClose: () => void }) {
  const [c, setC] = useState<CourrierDetail | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [panel, setPanel] = useState<null | "affecter" | "mouvement" | "preuve" | "validation" | "clore">(null);
  const [prolongAff, setProlongAff] = useState<string | null>(null);
  const reload = useCallback(() => { getCourrier(id).then(setC).catch((e) => setErr(String(e))); }, [id]);
  useEffect(() => { reload(); }, [reload]);

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true); setErr(null);
    try { await fn(); setPanel(null); reload(); }
    catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };

  const title = c ? `${c.numero ?? c.ref_provisoire ?? "Courrier"} — ${SENS_LABEL[c.sens] ?? ""}` : "Courrier";
  return (
    <Modal title={title} onClose={onClose} wide footer={<Button variant="subtle" onClick={onClose}>Fermer</Button>}>
      {err && <div style={{ color: "var(--danger)", marginBottom: 10 }}>{err}</div>}
      {!c && <div>Chargement…</div>}
      {c && (
        <div style={{ display: "grid", gap: 14 }}>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <Pill color={STATUT_COLOR[c.statut]}>{STATUT_LABEL[c.statut] ?? c.statut}</Pill>
            <Pill>{CONF_LABEL[c.confidentialite]}</Pill>
            {c.priorite !== "normale" && <Pill color={c.priorite === "urgente" ? "var(--danger)" : "var(--amber)"}>{PRIO_LABEL[c.priorite]}</Pill>}
            {c.dossier && <Pill>Dossier <Num>{c.dossier.numero}</Num></Pill>}
          </div>

          {!c.content_visible ? (
            <div style={{ background: "var(--paper)", border: "1px solid var(--line)", borderRadius: 10, padding: 16, color: "var(--muted)" }}>
              🔒 Contenu protégé. Vous voyez la ligne de registre (numéro, sens, statut, dates) mais pas le contenu de ce courrier {CONF_LABEL[c.confidentialite].toLowerCase()}.
            </div>
          ) : (
            <>
              <div><strong>Objet :</strong> {c.objet}{c.categorie_interne ? <> · <Pill>{CAT_INTERNE_LABEL[c.categorie_interne] ?? c.categorie_interne}</Pill></> : null}</div>
              {c.corps && (
                <div style={{ background: "var(--paper)", border: "1px solid var(--line)", borderRadius: 8, padding: 12, whiteSpace: "pre-wrap", fontSize: 14 }}>{c.corps}</div>
              )}
              {(c.date_effet || c.date_limite) && (
                <div style={{ display: "flex", gap: 18, flexWrap: "wrap", color: "var(--muted)", fontSize: 13 }}>
                  {c.date_effet && <span>Date d'effet : {fdate(c.date_effet)}</span>}
                  {c.date_limite && <span>Date limite : {fdate(c.date_limite)}</span>}
                </div>
              )}
              {c.correspondant && (c.correspondant.nom || c.correspondant.structure) && (
                <div style={{ color: "var(--muted)" }}>
                  <strong style={{ color: "var(--ink)" }}>Correspondant :</strong> {[c.correspondant.nom, c.correspondant.structure, c.correspondant.type].filter(Boolean).join(" · ")}{c.correspondant.contact ? ` — ${c.correspondant.contact}` : ""}
                </div>
              )}
              <div style={{ display: "flex", gap: 18, flexWrap: "wrap", color: "var(--muted)", fontSize: 13 }}>
                <span>Reçu : {fdatetime(c.recu_le)}</span>
                <span>Envoyé : {fdatetime(c.envoye_le)}</span>
                <span>Clos : {fdatetime(c.cloture_le)}</span>
              </div>
              {(c.resultat_cloture || c.motif) && (
                <div style={{ fontSize: 13 }}>{c.resultat_cloture && <>Résultat : {c.resultat_cloture}<br /></>}{c.motif && <>Motif : {c.motif}</>}</div>
              )}

              <SubList title="Affectations (embranchement)" empty="Aucune affectation.">
                {c.affectations?.map((a) => (
                  <li key={a.id}>
                    <strong>{ROLE_LABEL[a.role]}</strong> — {a.user_nom ?? (a.direction_id ? "Direction" : "—")}
                    {a.consigne ? ` · « ${a.consigne} »` : ""}{a.echeance ? ` · échéance ${fdate(a.echeance)}` : ""}
                    {a.accuse_le ? <span style={{ color: "var(--success)" }}> · ✓ {a.accuse_type === "reception" ? "reçu" : "lu"} le {fdate(a.accuse_le)}</span> : null}
                    {canValidate && a.echeance && (
                      <> <button type="button" onClick={() => setProlongAff(prolongAff === a.id ? null : a.id)} style={{ border: "none", background: "transparent", color: "var(--eclosion)", cursor: "pointer", fontSize: 12, fontWeight: 600, padding: 0 }}>Prolonger l'échéance</button></>
                    )}
                    {prolongAff === a.id && <ProlongerPanel busy={busy} onSubmit={(body) => { setProlongAff(null); void run(() => prolongerEcheance(id, a.id, body)); }} />}
                  </li>
                ))}
              </SubList>

              {Array.isArray(c.circuit_requis) && c.circuit_requis.length > 0 && (
                <div>
                  <div style={{ fontWeight: 600, marginBottom: 4 }}>Circuit de validation requis (avant expédition)</div>
                  <ul style={{ margin: 0, paddingLeft: 18, fontSize: 14, display: "grid", gap: 3 }}>
                    {c.circuit_requis.map((st, i) => (
                      <li key={i} style={{ color: st.fait ? "var(--success)" : "var(--amber)" }}>
                        {st.fait ? "✓" : "○"} {st.etape}{st.signataire ? " (signature)" : ""} — {st.fait ? "fait" : "à faire"}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              <SubList title="Mouvements & remises" empty="Aucun mouvement enregistré.">
                {c.mouvements?.map((m) => (
                  <li key={m.id}>
                    <Num>{fdatetime(m.survenu_le)}</Num> — {m.type}
                    {m.deposant_nom ? ` · déposé par ${m.deposant_nom}${m.deposant_qualite ? ` (${m.deposant_qualite})` : ""}` : ""}
                    {m.agent_nom ? ` · agent ${m.agent_nom}` : ""}{m.reference ? ` · réf. ${m.reference}` : ""}
                  </li>
                ))}
              </SubList>

              <SubList title="Preuves & décharges" empty="Aucune preuve.">
                {c.preuves?.map((p) => (
                  <li key={p.id}>{p.type} — {fdatetime(p.recue_le)}{p.deposant_nom ? ` · ${p.deposant_nom}` : ""}{p.reference ? ` · réf. ${p.reference}` : ""}{p.document_id ? " · 📎 scan" : p.enregistree_sans_scan ? " · (sans scan)" : ""}</li>
                ))}
              </SubList>

              <SubList title="Validations & signatures" empty="Aucune validation.">
                {c.validations?.map((v) => (
                  <li key={v.id} style={v.invalidee_le ? { textDecoration: "line-through", color: "var(--muted)" } : undefined}>
                    {v.etape} — {v.decision}{v.validateur_nom ? ` par ${v.validateur_nom}` : ""} · <Num>{fdatetime(v.decide_le)}</Num>
                    {v.invalidee_le ? ` · invalidée (${v.invalidee_motif ?? ""})` : ""}
                  </li>
                ))}
              </SubList>

              <PiecesSection courrierId={id} sens={c.sens} canSaisie={canSaisie} />
            </>
          )}

          {/* Actions */}
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", borderTop: "1px solid var(--line)", paddingTop: 12 }}>
            {canValidate && !c.numero && <Button variant="add" size="sm" disabled={busy} onClick={() => run(() => enregistrerCourrier(id))}>Enregistrer (attribuer le numéro)</Button>}
            {canValidate && c.content_visible && <Button variant="view" size="sm" onClick={() => setPanel(panel === "affecter" ? null : "affecter")}>Affecter / embrancher</Button>}
            {canSaisie && <Button variant="view" size="sm" onClick={() => setPanel(panel === "mouvement" ? null : "mouvement")}>Mouvement / remise</Button>}
            {canSaisie && <Button variant="view" size="sm" onClick={() => setPanel(panel === "preuve" ? null : "preuve")}>Preuve / décharge</Button>}
            {canValidate && c.content_visible && <Button variant="view" size="sm" onClick={() => setPanel(panel === "validation" ? null : "validation")}>Validation / signature</Button>}
            {canSaisie && <StatutButtons c={c} busy={busy} onSimple={(statut) => run(() => changerStatutCourrier(id, { statut }))} onClore={() => setPanel(panel === "clore" ? null : "clore")} />}
            {userId && c.affectations?.some((a) => a.user_id === userId && !a.accuse_le) && (
              <>
                <Button variant="add" size="sm" disabled={busy} onClick={() => run(() => accuserCourrier(id, "consultation"))}>Accuser consultation</Button>
                <Button variant="view" size="sm" disabled={busy} onClick={() => run(() => accuserCourrier(id, "reception"))}>Accuser réception</Button>
              </>
            )}
            {canAdmin && (["clos", "annule"].includes(c.statut)) && !c.archive_le && <Button variant="export" size="sm" disabled={busy} onClick={() => run(() => archiverCourrier(id))}>Archiver</Button>}
            {c.archive_le && <Pill color="var(--success)">Archivé le {fdate(c.archive_le)}</Pill>}
          </div>

          {panel === "affecter" && <AffecterPanel ctx={ctx} busy={busy} onSubmit={(cibles) => run(() => affecterCourrier(id, cibles))} />}
          {panel === "mouvement" && <MouvementPanel busy={busy} onSubmit={(body) => run(() => ajouterMouvement(id, body))} />}
          {panel === "preuve" && <PreuvePanel busy={busy} onSubmit={(body) => run(() => ajouterPreuve(id, body))} />}
          {panel === "validation" && <ValidationPanel busy={busy} onSubmit={(body) => run(() => ajouterValidation(id, body))} />}
          {panel === "clore" && <ClorePanel busy={busy} onSubmit={(body) => run(() => changerStatutCourrier(id, body))} />}
        </div>
      )}
    </Modal>
  );
}

function SubList({ title, empty, children }: { title: string; empty: string; children?: React.ReactNode }) {
  const arr = Array.isArray(children) ? children : children ? [children] : [];
  return (
    <div>
      <div style={{ fontWeight: 600, marginBottom: 4 }}>{title}</div>
      {arr.length === 0 ? <div style={{ color: "var(--muted)", fontSize: 13 }}>{empty}</div> : <ul style={{ margin: 0, paddingLeft: 18, fontSize: 14, display: "grid", gap: 3 }}>{children}</ul>}
    </div>
  );
}

// Transitions simples proposées selon le statut courant (hors clôture/suspension/annulation gérées à part).
function StatutButtons({ c, busy, onSimple, onClore }: { c: CourrierDetail; busy: boolean; onSimple: (s: string) => void; onClore: () => void }) {
  const simple: Record<string, { statut: string; label: string }[]> = {
    enregistre: [{ statut: "en_traitement", label: "Prendre en traitement" }, { statut: "traite", label: "Marquer traité" }],
    affecte: [{ statut: "en_traitement", label: "Prendre en traitement" }, { statut: "traite", label: "Marquer traité" }],
    en_traitement: [{ statut: "traite", label: "Marquer traité" }],
    reponse_a_preparer: [{ statut: "traite", label: "Marquer traité" }],
    brouillon: [{ statut: "soumis", label: "Soumettre au bureau d'ordre" }],
    soumis: [{ statut: "en_validation", label: "Mettre en validation" }],
    en_validation: [{ statut: "a_signer", label: "Prêt à signer" }],
    a_signer: [{ statut: "pret_a_expedier", label: "Prêt à expédier" }],
    pret_a_expedier: [{ statut: "expedie", label: "Marquer expédié" }],
    expedie: [{ statut: "decharge", label: "Marquer déchargé" }],
  };
  const canClose = (["traite", "expedie", "decharge", "suspendu"] as string[]).includes(c.statut);
  return (
    <>
      {(simple[c.statut] ?? []).map((s) => (
        <Button key={s.statut} variant="view" size="sm" disabled={busy} onClick={() => onSimple(s.statut)}>{s.label}</Button>
      ))}
      {canClose && <Button variant="export" size="sm" disabled={busy} onClick={onClore}>Clôturer…</Button>}
      {!(["clos", "annule"] as string[]).includes(c.statut) && <Button variant="danger" size="sm" disabled={busy} onClick={onClore}>Suspendre / annuler…</Button>}
    </>
  );
}

// ─── Panneaux d'action ───────────────────────────────────────────────────────
function AffecterPanel({ ctx, busy, onSubmit }: { ctx: CourrierFormContext | null; busy: boolean; onSubmit: (cibles: Record<string, unknown>[]) => void }) {
  const [userId, setUserId] = useState("");
  const [directionId, setDirectionId] = useState("");
  const [role, setRole] = useState("principal");
  const [consigne, setConsigne] = useState("");
  const [echeance, setEcheance] = useState("");
  return (
    <ActionBox title="Affecter / embrancher">
      <Field label="Direction destinataire"><select value={directionId} onChange={(e) => setDirectionId(e.target.value)} style={inputStyle}><option value="">—</option>{ctx?.departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></Field>
      <Field label="Personne (optionnel, identifiant)"><input value={userId} onChange={(e) => setUserId(e.target.value)} placeholder="UUID utilisateur" style={inputStyle} /></Field>
      <Field label="Rôle"><select value={role} onChange={(e) => setRole(e.target.value)} style={inputStyle}><option value="principal">Responsable principal</option><option value="consulte">Consulté</option><option value="informe">Informé</option></select></Field>
      <Field label="Consigne"><input value={consigne} onChange={(e) => setConsigne(e.target.value)} placeholder="Pour action / avis / information…" style={inputStyle} /></Field>
      <Field label="Échéance"><input type="date" value={echeance} onChange={(e) => setEcheance(e.target.value)} style={inputStyle} /></Field>
      <Button variant="add" size="sm" disabled={busy || (!userId && !directionId)} onClick={() => onSubmit([{ direction_id: directionId || undefined, user_id: userId || undefined, role, consigne: consigne || undefined, echeance: echeance || undefined }])}>Affecter</Button>
    </ActionBox>
  );
}
function MouvementPanel({ busy, onSubmit }: { busy: boolean; onSubmit: (b: Record<string, unknown>) => void }) {
  const [type, setType] = useState("reception");
  const [survenu, setSurvenu] = useState(nowLocalInput());
  const [nom, setNom] = useState("");
  const [qualite, setQualite] = useState("");
  const [structure, setStructure] = useState("");
  const [contact, setContact] = useState("");
  const [mode, setMode] = useState("");
  const [reference, setReference] = useState("");
  return (
    <ActionBox title="Enregistrer un mouvement / une remise">
      <Field label="Type"><select value={type} onChange={(e) => setType(e.target.value)} style={inputStyle}>{["reception", "depot", "envoi", "embranchement", "decharge_remise", "transfert_interne"].map((t) => <option key={t} value={t}>{t}</option>)}</select></Field>
      <Field label="Date et heure"><input type="datetime-local" value={survenu} onChange={(e) => setSurvenu(e.target.value)} style={inputStyle} /></Field>
      <Field label="Nom du déposant / porteur"><input value={nom} onChange={(e) => setNom(e.target.value)} style={inputStyle} /></Field>
      <Field label="Qualité (fonction)"><input value={qualite} onChange={(e) => setQualite(e.target.value)} placeholder="ex. coursier, agent du ministère…" style={inputStyle} /></Field>
      <Field label="Structure"><input value={structure} onChange={(e) => setStructure(e.target.value)} style={inputStyle} /></Field>
      <Field label="Contact"><input value={contact} onChange={(e) => setContact(e.target.value)} style={inputStyle} /></Field>
      <Field label="Mode de remise"><input value={mode} onChange={(e) => setMode(e.target.value)} placeholder="main propre, poste…" style={inputStyle} /></Field>
      <Field label="Référence"><input value={reference} onChange={(e) => setReference(e.target.value)} style={inputStyle} /></Field>
      <Button variant="add" size="sm" disabled={busy} onClick={() => onSubmit({ type, survenu_le: survenu ? new Date(survenu).toISOString() : undefined, deposant_nom: nom || undefined, deposant_qualite: qualite || undefined, deposant_structure: structure || undefined, deposant_contact: contact || undefined, mode_remise: mode || undefined, reference: reference || undefined })}>Enregistrer le mouvement</Button>
    </ActionBox>
  );
}
function PreuvePanel({ busy, onSubmit }: { busy: boolean; onSubmit: (b: Record<string, unknown>) => void }) {
  const [type, setType] = useState("accuse_arrivee");
  const [sansScan, setSansScan] = useState(true);
  const [reference, setReference] = useState("");
  const [nom, setNom] = useState("");
  return (
    <ActionBox title="Enregistrer une preuve / décharge">
      <Field label="Type"><select value={type} onChange={(e) => setType(e.target.value)} style={inputStyle}>{["accuse_arrivee", "decharge_depart", "recepisse", "suivi_transporteur", "confirmation_documentee", "transfert_interne"].map((t) => <option key={t} value={t}>{t}</option>)}</select></Field>
      <Field label="Nom du déposant / signataire"><input value={nom} onChange={(e) => setNom(e.target.value)} style={inputStyle} /></Field>
      <Field label="Référence (récépissé, n° suivi)"><input value={reference} onChange={(e) => setReference(e.target.value)} style={inputStyle} /></Field>
      <label style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 14 }}><input type="checkbox" checked={sansScan} onChange={(e) => setSansScan(e.target.checked)} /> Enregistrée sans scan (traçabilité seule)</label>
      <Button variant="add" size="sm" disabled={busy} onClick={() => onSubmit({ type, enregistree_sans_scan: sansScan, reference: reference || undefined, deposant_nom: nom || undefined })}>Enregistrer la preuve</Button>
    </ActionBox>
  );
}
function ValidationPanel({ busy, onSubmit }: { busy: boolean; onSubmit: (b: Record<string, unknown>) => void }) {
  const [etape, setEtape] = useState("Validation");
  const [decision, setDecision] = useState("approuve");
  const [commentaire, setCommentaire] = useState("");
  return (
    <ActionBox title="Validation / signature">
      <Field label="Étape"><input value={etape} onChange={(e) => setEtape(e.target.value)} style={inputStyle} /></Field>
      <Field label="Décision"><select value={decision} onChange={(e) => setDecision(e.target.value)} style={inputStyle}><option value="approuve">Approuvé</option><option value="retourne">Retourné (à corriger)</option><option value="refuse">Refusé</option></select></Field>
      <Field label="Commentaire"><input value={commentaire} onChange={(e) => setCommentaire(e.target.value)} style={inputStyle} /></Field>
      <Button variant="add" size="sm" disabled={busy} onClick={() => onSubmit({ etape, decision, commentaire: commentaire || undefined })}>Enregistrer la décision</Button>
    </ActionBox>
  );
}
function ClorePanel({ busy, onSubmit }: { busy: boolean; onSubmit: (b: Record<string, unknown>) => void }) {
  const [cible, setCible] = useState("clos");
  const [resultat, setResultat] = useState("");
  const [motif, setMotif] = useState("");
  return (
    <ActionBox title="Clôturer / suspendre / annuler">
      <Field label="Action"><select value={cible} onChange={(e) => setCible(e.target.value)} style={inputStyle}><option value="clos">Clôturer</option><option value="suspendu">Suspendre</option><option value="annule">Annuler</option></select></Field>
      {cible === "clos" && <Field label="Résultat du traitement"><input value={resultat} onChange={(e) => setResultat(e.target.value)} placeholder="ex. Réponse envoyée, dossier classé" style={inputStyle} /></Field>}
      <Field label={cible === "clos" ? "Motif (si pas de résultat)" : "Motif (obligatoire)"}><input value={motif} onChange={(e) => setMotif(e.target.value)} style={inputStyle} /></Field>
      <Button variant={cible === "clos" ? "export" : "danger"} size="sm" disabled={busy} onClick={() => onSubmit({ statut: cible, resultat_cloture: resultat || undefined, motif: motif || undefined })}>Confirmer</Button>
    </ActionBox>
  );
}
function ProlongerPanel({ busy, onSubmit }: { busy: boolean; onSubmit: (b: { nouvelle_echeance: string; motif: string }) => void }) {
  const [date, setDate] = useState("");
  const [motif, setMotif] = useState("");
  return (
    <div style={{ background: "var(--paper)", border: "1px solid var(--line)", borderRadius: 8, padding: 10, margin: "6px 0", display: "grid", gap: 6 }}>
      <Field label="Nouvelle échéance"><input type="date" value={date} onChange={(e) => setDate(e.target.value)} style={inputStyle} /></Field>
      <Field label="Motif (obligatoire)"><input value={motif} onChange={(e) => setMotif(e.target.value)} placeholder="ex. pièces complémentaires attendues" style={inputStyle} /></Field>
      <Button variant="add" size="sm" disabled={busy || !date || !motif.trim()} onClick={() => onSubmit({ nouvelle_echeance: new Date(date).toISOString(), motif })}>Prolonger</Button>
    </div>
  );
}
// Pièces jointes scannées (dépôt des documents : courrier arrivé/parti, décharge,
// note interne). C'EST ICI qu'on dépose les scans, à tout moment de la vie du courrier.
function PiecesSection({ courrierId, sens, canSaisie }: { courrierId: string; sens: string; canSaisie: boolean }) {
  const [pieces, setPieces] = useState<CourrierPiece[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const defaultKind = sens === "arrivee" ? "courrier_arrive" : sens === "depart" ? "courrier_depart" : "piece_interne";
  const [kind, setKind] = useState(defaultKind);
  const load = useCallback(() => { listCourrierPieces(courrierId).then(setPieces).catch((e) => setErr(String(e))); }, [courrierId]);
  useEffect(() => { load(); }, [load]);
  const onFile = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true); setErr(null);
    try { await uploadCourrierPiece(courrierId, file, { kind }); load(); }
    catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  return (
    <div>
      <div style={{ fontWeight: 600, marginBottom: 4 }}>Pièces jointes (scans)</div>
      {err && <div style={{ color: "var(--danger)", fontSize: 13 }}>{err}</div>}
      {pieces && pieces.length === 0 && <div style={{ color: "var(--muted)", fontSize: 13 }}>Aucune pièce déposée.</div>}
      {pieces && pieces.length > 0 && (
        <ul style={{ margin: "0 0 8px", paddingLeft: 18, fontSize: 14, display: "grid", gap: 3 }}>
          {pieces.map((p) => (
            <li key={p.id}>
              <Pill>{p.kind_label}</Pill> <a href={courrierPieceDownloadUrl(courrierId, p.id)} target="_blank" rel="noreferrer" style={{ color: "var(--ink)" }}>{p.nom}</a>
              {p.indexe ? <span style={{ color: "var(--success)", fontSize: 12 }}> · indexé</span> : null}
              <span style={{ color: "var(--muted)", fontSize: 12 }}> · {fdate(p.depose_le)}</span>
            </li>
          ))}
        </ul>
      )}
      {canSaisie && (
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", background: "var(--paper)", border: "1px solid var(--line)", borderRadius: 8, padding: 10 }}>
          <select value={kind} onChange={(e) => setKind(e.target.value)} style={{ ...inputStyle, width: 220 }}>
            <option value="courrier_arrive">Courrier arrivé (scan)</option>
            <option value="courrier_depart">Courrier au départ (scan)</option>
            <option value="decharge">Décharge / accusé (scan)</option>
            <option value="piece_interne">Note interne (scan)</option>
            <option value="autre">Autre pièce</option>
          </select>
          <label style={{ display: "inline-flex" }}>
            <input type="file" disabled={busy} onChange={(e) => onFile(e.target.files?.[0])} style={{ display: "none" }} />
            <span className="ecl-btn ecl-btn--add ecl-btn--sm" style={{ cursor: busy ? "default" : "pointer", opacity: busy ? 0.6 : 1 }}>{busy ? "Envoi…" : "Déposer un scan"}</span>
          </label>
          <span style={{ color: "var(--muted)", fontSize: 12 }}>PDF, image… — le texte d'un PDF est indexé automatiquement pour la recherche.</span>
        </div>
      )}
    </div>
  );
}
function ActionBox({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div style={{ background: "var(--paper)", border: "1px solid var(--line)", borderRadius: 10, padding: 14, display: "grid", gap: 8 }}>
      <div style={{ fontWeight: 600 }}>{title}</div>
      {children}
    </div>
  );
}

// ─── Création ─────────────────────────────────────────────────────────────────
function CreateCourrierModal({ mode, ctx, onClose, onCreated }: { mode: "courrier" | "demande"; ctx: CourrierFormContext | null; onClose: () => void; onCreated: (id: string) => void }) {
  const [sens, setSens] = useState("arrivee");
  const [objet, setObjet] = useState("");
  const [confidentialite, setConfidentialite] = useState("normal");
  const [priorite, setPriorite] = useState(mode === "demande" ? "haute" : "normale");
  const [nom, setNom] = useState("");
  const [structure, setStructure] = useState("");
  const [typeCorr, setTypeCorr] = useState("");
  const [contact, setContact] = useState("");
  const [canal, setCanal] = useState("");
  const [dossierId, setDossierId] = useState("");
  const [serviceEmetteurId, setServiceEmetteurId] = useState("");
  const [consigne, setConsigne] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const submit = async () => {
    setBusy(true); setErr(null);
    const correspondant = { nom: nom || undefined, structure: structure || undefined, type: typeCorr || undefined, contact: contact || undefined };
    try {
      const res = mode === "demande"
        ? await createCourrierDemandeDG({ objet, confidentialite, priorite, correspondant, consigne: consigne || undefined })
        : await createCourrier({ sens, objet, confidentialite, priorite, correspondant, canal: canal || undefined, dossier_id: dossierId || undefined, service_emetteur_id: serviceEmetteurId || undefined });
      onCreated(res.id);
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };

  return (
    <Modal
      title={mode === "demande" ? "Demander la préparation d'un courrier (DG)" : "Nouveau courrier"}
      onClose={onClose}
      footer={<><Button variant="subtle" onClick={onClose}>Annuler</Button><Button variant="add" disabled={busy || !objet.trim()} onClick={submit}>{mode === "demande" ? "Envoyer la demande" : "Créer le brouillon"}</Button></>}
    >
      {err && <div style={{ color: "var(--danger)", marginBottom: 10 }}>{err}</div>}
      <div style={{ display: "grid", gap: 10 }}>
        {mode === "courrier" && (
          <Field label="Sens"><select value={sens} onChange={(e) => setSens(e.target.value)} style={inputStyle}><option value="arrivee">Arrivée (reçu de l'extérieur)</option><option value="depart">Départ (à envoyer)</option><option value="interne">Interne</option></select></Field>
        )}
        <Field label="Objet"><input value={objet} onChange={(e) => setObjet(e.target.value)} style={inputStyle} /></Field>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
          <Field label="Confidentialité"><select value={confidentialite} onChange={(e) => setConfidentialite(e.target.value)} style={inputStyle}><option value="normal">Normal</option><option value="confidentiel">Confidentiel</option><option value="secret">Secret</option></select></Field>
          <Field label="Priorité"><select value={priorite} onChange={(e) => setPriorite(e.target.value)} style={inputStyle}><option value="normale">Normale</option><option value="haute">Haute</option><option value="urgente">Urgente</option></select></Field>
        </div>
        <div style={{ fontWeight: 600, marginTop: 4 }}>Correspondant</div>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
          <Field label="Nom"><input value={nom} onChange={(e) => setNom(e.target.value)} style={inputStyle} /></Field>
          <Field label="Structure"><input value={structure} onChange={(e) => setStructure(e.target.value)} placeholder="ministère, librairie…" style={inputStyle} /></Field>
          <Field label="Type"><input value={typeCorr} onChange={(e) => setTypeCorr(e.target.value)} placeholder="institution, particulier…" style={inputStyle} /></Field>
          <Field label="Contact"><input value={contact} onChange={(e) => setContact(e.target.value)} style={inputStyle} /></Field>
        </div>
        {mode === "demande" ? (
          <Field label="Consigne pour le secrétariat"><input value={consigne} onChange={(e) => setConsigne(e.target.value)} style={inputStyle} /></Field>
        ) : (
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
            <Field label="Service émetteur (départ interne)"><select value={serviceEmetteurId} onChange={(e) => setServiceEmetteurId(e.target.value)} style={inputStyle}><option value="">—</option>{ctx?.departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></Field>
            <Field label="Dossier de correspondance"><select value={dossierId} onChange={(e) => setDossierId(e.target.value)} style={inputStyle}><option value="">—</option>{ctx?.dossiers.map((d) => <option key={d.id} value={d.id}>{d.numero} — {d.intitule}</option>)}</select></Field>
            <Field label="Canal"><input value={canal} onChange={(e) => setCanal(e.target.value)} placeholder="porteur, poste, e-mail…" style={inputStyle} /></Field>
          </div>
        )}
      </div>
    </Modal>
  );
}

// ─── Dossiers ───────────────────────────────────────────────────────────────
function DossiersTab({ canSaisie }: { canSaisie: boolean }) {
  const [rows, setRows] = useState<CourrierDossier[] | null>(null);
  const [intitule, setIntitule] = useState("");
  const [affaire, setAffaire] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const load = useCallback(() => { listCourrierDossiers().then(setRows).catch((e) => setErr(String(e))); }, []);
  useEffect(() => { load(); }, [load]);
  const create = async () => { try { await createCourrierDossier({ intitule, affaire: affaire || undefined }); setIntitule(""); setAffaire(""); load(); } catch (e) { setErr(String(e)); } };
  return (
    <Panel>
      {canSaisie && (
        <div style={{ display: "flex", gap: 8, marginBottom: 12, flexWrap: "wrap" }}>
          <input placeholder="Intitulé du dossier" value={intitule} onChange={(e) => setIntitule(e.target.value)} style={inputStyle} />
          <input placeholder="Affaire (optionnel)" value={affaire} onChange={(e) => setAffaire(e.target.value)} style={inputStyle} />
          <Button variant="add" size="sm" disabled={!intitule.trim()} onClick={create}>Ouvrir un dossier</Button>
        </div>
      )}
      {err && <div style={{ color: "var(--danger)" }}>{err}</div>}
      <TableScroll>
        <table className="ecl-table" style={{ width: "100%", borderCollapse: "collapse" }}>
          <thead><tr><th style={th}>Numéro</th><th style={th}>Intitulé</th><th style={th}>Affaire</th><th style={th}>Statut</th><th style={th}>Courriers</th><th style={th}>Ouvert le</th></tr></thead>
          <tbody>
            {rows?.map((d) => (
              <tr key={d.id} style={{ borderTop: "1px solid var(--line)" }}>
                <td style={td}><Num>{d.numero}</Num></td><td style={td}>{d.intitule}</td><td style={td}>{d.affaire ?? "—"}</td>
                <td style={td}><Pill color={d.statut_global === "clos" ? "var(--success)" : undefined}>{d.statut_global}</Pill></td>
                <td style={td}><Num>{d.nb_courriers ?? 0}</Num></td><td style={td}>{fdate(d.ouvert_le)}</td>
              </tr>
            ))}
            {rows && rows.length === 0 && <tr><td style={td} colSpan={6}><span style={{ color: "var(--muted)" }}>Aucun dossier.</span></td></tr>}
          </tbody>
        </table>
      </TableScroll>
    </Panel>
  );
}

// ─── Registre ───────────────────────────────────────────────────────────────
function RegistreTab({ onOpen }: { onOpen: (id: string) => void }) {
  const [rows, setRows] = useState<CourrierListItem[] | null>(null);
  const [sens, setSens] = useState("");
  const [du, setDu] = useState("");
  const [au, setAu] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const load = useCallback(() => { getCourrierRegistre({ sens: sens || undefined, du: du || undefined, au: au || undefined }).then(setRows).catch((e) => setErr(String(e))); }, [sens, du, au]);
  useEffect(() => { load(); }, [load]);
  const exportCsv = async () => {
    const data = await getCourrierRegistre({ sens: sens || undefined, du: du || undefined, au: au || undefined, export: "1" });
    const header = ["Numero", "Sens", "Objet", "Statut", "Confidentialite", "CreeLe"];
    const lines = data.map((c) => [c.numero ?? c.ref_provisoire ?? "", SENS_LABEL[c.sens], c.content_visible ? c.objet : "(protégé)", STATUT_LABEL[c.statut] ?? c.statut, CONF_LABEL[c.confidentialite], fdate(c.created_at)].map((v) => `"${String(v).replace(/"/g, '""')}"`).join(";"));
    const blob = new Blob(["﻿" + [header.join(";"), ...lines].join("\n")], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a"); a.href = url; a.download = `registre-courrier-${new Date().toISOString().slice(0, 10)}.csv`; a.click();
    URL.revokeObjectURL(url);
  };
  return (
    <Panel>
      <div style={{ display: "flex", gap: 8, marginBottom: 12, flexWrap: "wrap", alignItems: "flex-end" }}>
        <Field label="Sens"><select value={sens} onChange={(e) => setSens(e.target.value)} style={inputStyle}><option value="">Tous</option><option value="arrivee">Arrivée</option><option value="depart">Départ</option><option value="interne">Interne</option></select></Field>
        <Field label="Du"><input type="date" value={du} onChange={(e) => setDu(e.target.value)} style={inputStyle} /></Field>
        <Field label="Au"><input type="date" value={au} onChange={(e) => setAu(e.target.value)} style={inputStyle} /></Field>
        <Button variant="export" size="sm" onClick={exportCsv}>Exporter (CSV)</Button>
      </div>
      {err && <div style={{ color: "var(--danger)" }}>{err}</div>}
      {rows && <CourrierTable rows={rows} onOpen={onOpen} />}
    </Panel>
  );
}

// ─── Correspondants ───────────────────────────────────────────────────────────
function CorrespondantsTab({ canSaisie }: { canSaisie: boolean }) {
  const [rows, setRows] = useState<CourrierCorrespondantRow[] | null>(null);
  const [q, setQ] = useState("");
  const [nom, setNom] = useState("");
  const [structure, setStructure] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const load = useCallback(() => { listCourrierCorrespondants(q || undefined).then(setRows).catch((e) => setErr(String(e))); }, [q]);
  useEffect(() => { load(); }, [load]);
  const create = async () => { try { await createCourrierCorrespondant({ nom, structure: structure || undefined, email: email || undefined, phone: phone || undefined }); setNom(""); setStructure(""); setEmail(""); setPhone(""); load(); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } };
  return (
    <Panel>
      <div style={{ display: "flex", gap: 8, marginBottom: 12, flexWrap: "wrap" }}>
        <input placeholder="Rechercher un correspondant…" value={q} onChange={(e) => setQ(e.target.value)} style={inputStyle} />
        <Button variant="view" size="sm" onClick={load}>Rechercher</Button>
      </div>
      {canSaisie && (
        <div style={{ display: "flex", gap: 8, marginBottom: 12, flexWrap: "wrap", borderTop: "1px solid var(--line)", paddingTop: 10 }}>
          <input placeholder="Nom / raison sociale" value={nom} onChange={(e) => setNom(e.target.value)} style={inputStyle} />
          <input placeholder="Structure" value={structure} onChange={(e) => setStructure(e.target.value)} style={inputStyle} />
          <input placeholder="E-mail" value={email} onChange={(e) => setEmail(e.target.value)} style={inputStyle} />
          <input placeholder="Téléphone" value={phone} onChange={(e) => setPhone(e.target.value)} style={inputStyle} />
          <Button variant="add" size="sm" disabled={!nom.trim()} onClick={create}>Ajouter</Button>
        </div>
      )}
      {err && <div style={{ color: "var(--danger)" }}>{err}</div>}
      <TableScroll>
        <table className="ecl-table" style={{ width: "100%", borderCollapse: "collapse" }}>
          <thead><tr><th style={th}>Nom</th><th style={th}>Catégorie</th><th style={th}>E-mail</th><th style={th}>Téléphone</th></tr></thead>
          <tbody>
            {rows?.map((p) => (<tr key={p.id} style={{ borderTop: "1px solid var(--line)" }}><td style={td}>{p.nom}</td><td style={td}>{p.category}</td><td style={td}>{p.email ?? "—"}</td><td style={td}>{p.phone ?? "—"}</td></tr>))}
            {rows && rows.length === 0 && <tr><td style={td} colSpan={4}><span style={{ color: "var(--muted)" }}>Aucun correspondant.</span></td></tr>}
          </tbody>
        </table>
      </TableScroll>
    </Panel>
  );
}

// ─── Suppléances / délégations ─────────────────────────────────────────────────
function DelegationsTab({ canAdmin, partners }: { canAdmin: boolean; partners: { id: string; nom: string }[] }) {
  const [rows, setRows] = useState<CourrierDelegationRow[] | null>(null);
  const [titulaire, setTitulaire] = useState("");
  const [suppleant, setSuppleant] = useState("");
  const [perimetre, setPerimetre] = useState("");
  const [debut, setDebut] = useState("");
  const [fin, setFin] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const load = useCallback(() => { listCourrierDelegations().then(setRows).catch((e) => setErr(String(e))); }, []);
  useEffect(() => { load(); }, [load]);
  const create = async () => {
    try { await createCourrierDelegation({ titulaire_user_id: titulaire, suppleant_user_id: suppleant, perimetre: perimetre || undefined, debut: new Date(debut).toISOString(), fin: new Date(fin).toISOString() }); setErr(null); load(); }
    catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
  };
  const revoke = async (id: string) => { try { await revokeCourrierDelegation(id); load(); } catch (e) { setErr(String(e)); } };
  return (
    <Panel>
      <GuidanceNote title="Suppléances datées">Une délégation couvre une période précise : elle devient inactive toute seule à sa date de fin (rien à désactiver). Seule la Direction générale peut déléguer son propre périmètre (« Direction générale »).</GuidanceNote>
      {canAdmin && (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", gap: 8, margin: "12px 0" }}>
          <Field label="Titulaire (identifiant)"><input value={titulaire} onChange={(e) => setTitulaire(e.target.value)} placeholder="UUID" style={inputStyle} /></Field>
          <Field label="Suppléant (identifiant)"><input value={suppleant} onChange={(e) => setSuppleant(e.target.value)} placeholder="UUID" style={inputStyle} /></Field>
          <Field label="Périmètre"><input value={perimetre} onChange={(e) => setPerimetre(e.target.value)} placeholder="Secrétariat, Direction générale…" style={inputStyle} /></Field>
          <Field label="Début"><input type="date" value={debut} onChange={(e) => setDebut(e.target.value)} style={inputStyle} /></Field>
          <Field label="Fin"><input type="date" value={fin} onChange={(e) => setFin(e.target.value)} style={inputStyle} /></Field>
          <div style={{ display: "flex", alignItems: "flex-end" }}><Button variant="add" size="sm" disabled={!titulaire || !suppleant || !debut || !fin} onClick={create}>Déléguer</Button></div>
        </div>
      )}
      {err && <div style={{ color: "var(--danger)" }}>{err}</div>}
      <TableScroll>
        <table className="ecl-table" style={{ width: "100%", borderCollapse: "collapse" }}>
          <thead><tr><th style={th}>Titulaire</th><th style={th}>Suppléant</th><th style={th}>Périmètre</th><th style={th}>Du</th><th style={th}>Au</th><th style={th}>État</th><th style={th}></th></tr></thead>
          <tbody>
            {rows?.map((r) => (
              <tr key={r.id} style={{ borderTop: "1px solid var(--line)" }}>
                <td style={td}>{r.titulaire}</td><td style={td}>{r.suppleant}</td><td style={td}>{r.perimetre ?? "—"}</td>
                <td style={td}>{fdate(r.debut)}</td><td style={td}>{fdate(r.fin)}</td>
                <td style={td}>{r.revoque_le ? <Pill color="var(--danger)">Révoquée</Pill> : r.active ? <Pill color="var(--success)">Active</Pill> : <Pill color="var(--muted)">Expirée</Pill>}</td>
                <td style={td}>{canAdmin && r.active && <Button variant="danger" size="sm" onClick={() => revoke(r.id)}>Révoquer</Button>}</td>
              </tr>
            ))}
            {rows && rows.length === 0 && <tr><td style={td} colSpan={7}><span style={{ color: "var(--muted)" }}>Aucune délégation.</span></td></tr>}
          </tbody>
        </table>
      </TableScroll>
    </Panel>
  );
}

// ─── Courrier interne (notes de service, circulaires…) ───────────────────────
function InterneTab({ ctx, canSaisie, onOpen }: { ctx: CourrierFormContext | null; canSaisie: boolean; onOpen: (id: string) => void }) {
  const [rows, setRows] = useState<CourrierListItem[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [diffuser, setDiffuser] = useState(false);
  const load = useCallback(() => { listCourriers({ sens: "interne" }).then(setRows).catch((e) => setErr(String(e))); }, []);
  useEffect(() => { load(); }, [load]);
  return (
    <Panel>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 8, marginBottom: 10, flexWrap: "wrap" }}>
        <div style={{ color: "var(--muted)" }}>Notes de service, circulaires, transmissions et informations diffusées entre directions.</div>
        {canSaisie && <Button variant="add" size="sm" onClick={() => setDiffuser(true)}>+ Diffuser une note</Button>}
      </div>
      {err && <div style={{ color: "var(--danger)" }}>{err}</div>}
      {rows && rows.length === 0 && <div style={{ color: "var(--muted)", padding: "12px 0" }}>Aucune note interne.</div>}
      {rows && rows.length > 0 && <CourrierTable rows={rows} onOpen={onOpen} />}
      {diffuser && <DiffuserNoteModal ctx={ctx} onClose={() => setDiffuser(false)} onDone={(id) => { setDiffuser(false); load(); onOpen(id); }} />}
    </Panel>
  );
}

function DiffuserNoteModal({ ctx, onClose, onDone }: { ctx: CourrierFormContext | null; onClose: () => void; onDone: (id: string) => void }) {
  const [modeles, setModeles] = useState<CourrierTemplate[]>([]);
  const [categorie, setCategorie] = useState("note_service");
  const [objet, setObjet] = useState("");
  const [corps, setCorps] = useState("");
  const [confidentialite, setConfidentialite] = useState("normal");
  const [priorite, setPriorite] = useState("normale");
  const [dateEffet, setDateEffet] = useState("");
  const [dateLimite, setDateLimite] = useState("");
  const [cibles, setCibles] = useState<{ direction_id?: string; user_id?: string; role: string }[]>([{ role: "informe" }]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { getCourrierModeles().then(setModeles).catch(() => {}); }, []);

  const applyTemplate = (key: string) => {
    const t = modeles.find((m) => m.key === key);
    if (!t) return;
    if (["note_service", "circulaire", "transmission", "information"].includes(t.categorie)) setCategorie(t.categorie);
    setObjet(t.objetModele);
    setCorps(t.corpsModele);
  };
  const submit = async () => {
    setBusy(true); setErr(null);
    const destinataires = cibles.filter((c) => c.direction_id || c.user_id).map((c) => ({ direction_id: c.direction_id || undefined, user_id: c.user_id || undefined, role: c.role }));
    try {
      const res = await diffuserNoteInterne({ categorie_interne: categorie, objet, corps: corps || undefined, confidentialite, priorite, date_effet: dateEffet ? new Date(dateEffet).toISOString() : undefined, date_limite: dateLimite ? new Date(dateLimite).toISOString() : undefined, destinataires });
      onDone(res.id);
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  return (
    <Modal title="Diffuser une note interne" onClose={onClose} wide footer={<><Button variant="subtle" onClick={onClose}>Annuler</Button><Button variant="add" disabled={busy || !objet.trim()} onClick={submit}>Diffuser</Button></>}>
      {err && <div style={{ color: "var(--danger)", marginBottom: 10 }}>{err}</div>}
      <div style={{ display: "grid", gap: 10 }}>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
          <Field label="Modèle (pré-remplit)"><select defaultValue="" onChange={(e) => applyTemplate(e.target.value)} style={inputStyle}><option value="">— choisir un modèle —</option>{modeles.map((m) => <option key={m.key} value={m.key}>{m.label}</option>)}</select></Field>
          <Field label="Catégorie"><select value={categorie} onChange={(e) => setCategorie(e.target.value)} style={inputStyle}>{Object.entries(CAT_INTERNE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
        </div>
        <Field label="Objet"><input value={objet} onChange={(e) => setObjet(e.target.value)} style={inputStyle} /></Field>
        <Field label="Corps de la note"><textarea value={corps} onChange={(e) => setCorps(e.target.value)} rows={8} style={{ ...inputStyle, fontFamily: "inherit", resize: "vertical" }} /></Field>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr 1fr", gap: 10 }}>
          <Field label="Confidentialité"><select value={confidentialite} onChange={(e) => setConfidentialite(e.target.value)} style={inputStyle}><option value="normal">Normal</option><option value="confidentiel">Confidentiel</option><option value="secret">Secret</option></select></Field>
          <Field label="Priorité"><select value={priorite} onChange={(e) => setPriorite(e.target.value)} style={inputStyle}><option value="normale">Normale</option><option value="haute">Haute</option><option value="urgente">Urgente</option></select></Field>
          <Field label="Date d'effet"><input type="date" value={dateEffet} onChange={(e) => setDateEffet(e.target.value)} style={inputStyle} /></Field>
          <Field label="Date limite"><input type="date" value={dateLimite} onChange={(e) => setDateLimite(e.target.value)} style={inputStyle} /></Field>
        </div>
        <div style={{ fontWeight: 600 }}>Destinataires</div>
        {cibles.map((c, i) => (
          <div key={i} style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr auto", gap: 8, alignItems: "center" }}>
            <select value={c.direction_id ?? ""} onChange={(e) => setCibles(cibles.map((x, j) => (j === i ? { ...x, direction_id: e.target.value || undefined } : x)))} style={inputStyle}><option value="">— direction —</option>{ctx?.departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select>
            <input placeholder="Personne (UUID, option.)" value={c.user_id ?? ""} onChange={(e) => setCibles(cibles.map((x, j) => (j === i ? { ...x, user_id: e.target.value || undefined } : x)))} style={inputStyle} />
            <select value={c.role} onChange={(e) => setCibles(cibles.map((x, j) => (j === i ? { ...x, role: e.target.value } : x)))} style={inputStyle}><option value="informe">Informé</option><option value="consulte">Consulté</option><option value="principal">Responsable principal</option></select>
            <Button variant="danger" size="sm" onClick={() => setCibles(cibles.filter((_, j) => j !== i))}>×</Button>
          </div>
        ))}
        <Button variant="view" size="sm" onClick={() => setCibles([...cibles, { role: "informe" }])}>+ Ajouter un destinataire</Button>
      </div>
    </Modal>
  );
}

// ─── Recherche plein texte ────────────────────────────────────────────────────
function RechercheTab({ onOpen }: { onOpen: (id: string) => void }) {
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<CourrierListItem[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    if (q.trim().length < 2) return;
    setBusy(true); setErr(null);
    try { setRows(await rechercheCourrier(q.trim())); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  return (
    <Panel>
      <GuidanceNote title="Recherche plein texte">Cherche dans le numéro, l'objet, le corps, le correspondant ET le texte indexé des pièces jointes. Seuls les courriers que vous êtes autorisé à consulter apparaissent.</GuidanceNote>
      <div style={{ display: "flex", gap: 8, margin: "12px 0", flexWrap: "wrap" }}>
        <input placeholder="Mot-clé, nom, référence…" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === "Enter" && run()} style={{ ...inputStyle, maxWidth: 420 }} />
        <Button variant="add" size="sm" disabled={busy || q.trim().length < 2} onClick={run}>Rechercher</Button>
      </div>
      {err && <div style={{ color: "var(--danger)" }}>{err}</div>}
      {rows && rows.length === 0 && <div style={{ color: "var(--muted)", padding: "8px 0" }}>Aucun résultat.</div>}
      {rows && rows.length > 0 && <CourrierTable rows={rows} onOpen={onOpen} />}
    </Panel>
  );
}

// ─── Archives + éligibilité à l'épuration ─────────────────────────────────────
function ArchivesTab({ onOpen }: { onOpen: (id: string) => void }) {
  const [rows, setRows] = useState<CourrierArchiveRow[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { listCourrierArchives().then(setRows).catch((e) => setErr(String(e))); }, []);
  return (
    <Panel>
      <GuidanceNote title="Archives">Courriers clos et archivés. La colonne « Épuration » indique si la durée de conservation (paramétrable) est dépassée — à titre d'information : aucun courrier n'est jamais supprimé automatiquement.</GuidanceNote>
      {err && <div style={{ color: "var(--danger)" }}>{err}</div>}
      {rows && rows.length === 0 && <div style={{ color: "var(--muted)", padding: "8px 0" }}>Aucun courrier archivé.</div>}
      {rows && rows.length > 0 && (
        <TableScroll>
          <table className="ecl-table" style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead><tr><th style={th}>Numéro</th><th style={th}>Sens</th><th style={th}>Objet</th><th style={th}>Archivé le</th><th style={th}>Conservation</th><th style={th}>Épuration</th><th style={th}></th></tr></thead>
            <tbody>
              {rows.map((c) => (
                <tr key={c.id} style={{ borderTop: "1px solid var(--line)" }}>
                  <td style={td}><Num>{c.numero ?? c.ref_provisoire ?? "—"}</Num></td>
                  <td style={td}>{SENS_LABEL[c.sens]}</td>
                  <td style={td}>{c.content_visible ? c.objet : "🔒 protégé"}</td>
                  <td style={td}>{fdate(c.archive_le ?? null)}</td>
                  <td style={td}><Num>{c.conservation_jours}</Num> j</td>
                  <td style={td}>{c.epuration_eligible ? <Pill color="var(--amber)">éligible</Pill> : <span style={{ color: "var(--muted)" }}>le {fdate(c.epuration_eligible_le)}</span>}</td>
                  <td style={td}><Button variant="view" size="sm" onClick={() => onOpen(c.id)}>Ouvrir</Button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroll>
      )}
    </Panel>
  );
}

// ─── Statistiques / tableau de bord DG ───────────────────────────────────────
function StatistiquesTab() {
  const [st, setSt] = useState<CourrierStats | null>(null);
  const [du, setDu] = useState("");
  const [au, setAu] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const load = useCallback(() => { getCourrierStats({ du: du || undefined, au: au || undefined }).then(setSt).catch((e) => setErr(String(e))); }, [du, au]);
  useEffect(() => { load(); }, [load]);
  const exportStats = () => { void getCourrierStats({ du: du || undefined, au: au || undefined, export: "1" }); };
  if (err) return <Panel><div style={{ color: "var(--danger)" }}>{err}</div></Panel>;
  if (!st) return <Panel>Chargement…</Panel>;
  const tiles: { label: string; value: string | number; color?: string }[] = [
    { label: "Total", value: st.total },
    { label: "En cours", value: st.en_cours, color: "var(--eclosion)" },
    { label: "En retard", value: st.en_retard, color: "var(--danger)" },
    { label: "Clos", value: st.clos, color: "var(--success)" },
    { label: "Délai moyen (j)", value: st.delai_moyen_traitement_jours },
    { label: "Dans les délais", value: st.taux_dans_les_delais_pct === null ? "—" : `${st.taux_dans_les_delais_pct} %`, color: "var(--success)" },
    { label: "Décharges attendues", value: st.decharges_attendues, color: "var(--amber)" },
    { label: "Décharges en retard", value: st.decharges_en_retard, color: "var(--danger)" },
    { label: "Sans responsable", value: st.sans_responsable, color: "var(--amber)" },
    { label: "Sans échéance", value: st.sans_echeance },
    { label: "Suspendus", value: st.suspendus, color: "var(--amber)" },
    { label: "Annulés", value: st.annules },
  ];
  return (
    <div>
      <Panel>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "flex-end" }}>
          <Field label="Du"><input type="date" value={du} onChange={(e) => setDu(e.target.value)} style={inputStyle} /></Field>
          <Field label="Au"><input type="date" value={au} onChange={(e) => setAu(e.target.value)} style={inputStyle} /></Field>
          <Button variant="export" size="sm" onClick={exportStats}>Exporter (journalisé)</Button>
        </div>
      </Panel>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(165px, 1fr))", gap: 12, marginBottom: 14 }}>
        {tiles.map((t) => (
          <Panel key={t.label}>
            <div style={{ color: "var(--muted)", fontSize: 13 }}>{t.label}</div>
            <div style={{ fontFamily: "var(--font-mono)", fontSize: 26, fontWeight: 700, color: t.color ?? "var(--ink)" }}>{t.value}</div>
          </Panel>
        ))}
      </div>
      <Panel>
        <h3 style={{ marginTop: 0 }}>Par sens / confidentialité</h3>
        <div style={{ display: "flex", gap: 20, flexWrap: "wrap", fontSize: 14 }}>
          <span>Arrivées : <Num>{st.par_sens.arrivee}</Num></span>
          <span>Départs : <Num>{st.par_sens.depart}</Num></span>
          <span>Interne : <Num>{st.par_sens.interne}</Num></span>
          <span style={{ color: "var(--muted)" }}>|</span>
          <span>Normal : <Num>{st.par_confidentialite.normal}</Num></span>
          <span>Confidentiel : <Num>{st.par_confidentialite.confidentiel}</Num></span>
          <span>Secret : <Num>{st.par_confidentialite.secret}</Num></span>
        </div>
      </Panel>
      {st.top_correspondants.length > 0 && (
        <Panel>
          <h3 style={{ marginTop: 0 }}>Principaux correspondants</h3>
          <ul style={{ margin: 0, paddingLeft: 18, fontSize: 14 }}>
            {st.top_correspondants.map((c) => <li key={c.nom}>{c.nom} — <Num>{c.n}</Num></li>)}
          </ul>
        </Panel>
      )}
    </div>
  );
}

// ─── Paramètres de gouvernance + circuits de validation ──────────────────────
function ParametresTab({ canAdmin }: { canAdmin: boolean }) {
  const [p, setP] = useState<CourrierParametres | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [gov, setGov] = useState<CourrierGovernance | null>(null);
  const [circuits, setCircuits] = useState<CourrierCircuits | null>(null);
  const load = useCallback(() => { getCourrierParametres().then((r) => { setP(r); setGov(r.governance); setCircuits(r.circuits); }).catch((e) => setErr(String(e))); }, []);
  useEffect(() => { load(); }, [load]);
  if (err) return <Panel><div style={{ color: "var(--danger)" }}>{err}</div></Panel>;
  if (!p || !gov || !circuits) return <Panel>Chargement…</Panel>;

  const saveGov = async () => { try { const n = await setCourrierGouvernance(gov); setGov(n); setMsg("Paramètres enregistrés."); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } };
  const saveCircuits = async () => { try { const n = await setCourrierCircuits(circuits); setCircuits(n); setMsg("Circuits enregistrés."); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } };
  const num = (v: number, set: (n: number) => void) => <input type="number" min={1} value={v} onChange={(e) => set(Math.max(1, Number(e.target.value) || 1))} style={{ ...inputStyle, width: 90 }} />;

  return (
    <div>
      <GuidanceNote title="Gouvernance du courrier">Ces réglages pilotent les rappels et escalades automatiques. Par défaut, AUCUN circuit de validation n'est imposé (rien ne bloque l'expédition) : la Direction générale active les circuits ici quand elle le souhaite.</GuidanceNote>
      {msg && <div style={{ color: "var(--success)", margin: "8px 0" }}>{msg}</div>}
      <Panel>
        <h3 style={{ marginTop: 0 }}>Délais, seuils & escalades</h3>
        <div style={{ display: "grid", gap: 10 }}>
          <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}><span style={{ minWidth: 260 }}>Relance de retard tous les (jours)</span>{num(gov.relanceRetardTousLesJours, (n) => setGov({ ...gov, relanceRetardTousLesJours: n }))}</div>
          <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}><span style={{ minWidth: 260 }}>Escalade à la DG après (jours de retard)</span>{num(gov.escaladeApresJours, (n) => setGov({ ...gov, escaladeApresJours: n }))}</div>
          <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}><span style={{ minWidth: 260 }}>Décharge attendue après (jours)</span>{num(gov.dechargeAttendueApresJours, (n) => setGov({ ...gov, dechargeAttendueApresJours: n }))}</div>
          <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}><span style={{ minWidth: 260 }}>Relance décharge tous les (jours)</span>{num(gov.dechargeRelanceTousLesJours, (n) => setGov({ ...gov, dechargeRelanceTousLesJours: n }))}</div>
          <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}><span style={{ minWidth: 260 }}>Seuils d'alerte préventive (jours, séparés par des virgules)</span>
            <input value={gov.seuilsAlerteJours.join(", ")} onChange={(e) => setGov({ ...gov, seuilsAlerteJours: e.target.value.split(",").map((x) => Number(x.trim())).filter((x) => x > 0) })} style={{ ...inputStyle, width: 140 }} />
          </div>
        </div>
        {canAdmin && <div style={{ marginTop: 12 }}><Button variant="add" size="sm" onClick={saveGov}>Enregistrer les délais</Button></div>}
      </Panel>
      <Panel>
        <h3 style={{ marginTop: 0 }}>Circuits de validation / signature</h3>
        <p style={{ color: "var(--muted)", fontSize: 13, marginTop: 0 }}>Par sens et niveau de confidentialité : les étapes de validation à approuver AVANT de pouvoir passer « prêt à expédier ». Vide = aucune validation imposée.</p>
        {(["depart", "interne"] as const).map((sens) => (
          <div key={sens} style={{ marginBottom: 12 }}>
            <div style={{ fontWeight: 600, textTransform: "capitalize" }}>{sens === "depart" ? "Départ" : "Interne"}</div>
            {(["normal", "confidentiel", "secret"] as const).map((lvl) => (
              <div key={lvl} style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", margin: "4px 0" }}>
                <span style={{ minWidth: 110, color: "var(--muted)" }}>{CONF_LABEL[lvl]}</span>
                <input
                  value={circuits[sens][lvl].map((s) => s.etape).join(", ")}
                  onChange={(e) => {
                    const etapes = e.target.value.split(",").map((x) => x.trim()).filter(Boolean).map((etape) => ({ etape }));
                    setCircuits({ ...circuits, [sens]: { ...circuits[sens], [lvl]: etapes } as CourrierCircuitBySens });
                  }}
                  placeholder="ex. Validation, Signature DG"
                  style={{ ...inputStyle, maxWidth: 380 }}
                />
              </div>
            ))}
          </div>
        ))}
        {canAdmin && <Button variant="add" size="sm" onClick={saveCircuits}>Enregistrer les circuits</Button>}
      </Panel>
      <ModelesEditor canAdmin={canAdmin} />
    </div>
  );
}

// Éditeur des modèles institutionnels (notes de service, circulaires, lettres…).
function ModelesEditor({ canAdmin }: { canAdmin: boolean }) {
  const [modeles, setModeles] = useState<CourrierTemplate[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => { getCourrierModeles().then(setModeles).catch((e) => setErr(String(e))); }, []);
  if (!modeles) return <Panel>Chargement des modèles…</Panel>;
  const upd = (i: number, patch: Partial<CourrierTemplate>) => setModeles(modeles.map((m, j) => (j === i ? { ...m, ...patch } : m)));
  const save = async () => { try { const n = await setCourrierModeles(modeles); setModeles(n); setMsg("Modèles enregistrés."); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } };
  return (
    <Panel>
      <h3 style={{ marginTop: 0 }}>Modèles institutionnels</h3>
      <p style={{ color: "var(--muted)", fontSize: 13, marginTop: 0 }}>Modèles pré-remplissant l'objet et le corps d'une note (champs à compléter entre crochets, ex. [destinataire]).</p>
      {err && <div style={{ color: "var(--danger)" }}>{err}</div>}
      {msg && <div style={{ color: "var(--success)" }}>{msg}</div>}
      <div style={{ display: "grid", gap: 12 }}>
        {modeles.map((m, i) => (
          <div key={i} style={{ border: "1px solid var(--line)", borderRadius: 8, padding: 10, display: "grid", gap: 6 }}>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr auto", gap: 8 }}>
              <input value={m.label} onChange={(e) => upd(i, { label: e.target.value })} placeholder="Libellé" style={inputStyle} disabled={!canAdmin} />
              <input value={m.key} onChange={(e) => upd(i, { key: e.target.value })} placeholder="clé" style={inputStyle} disabled={!canAdmin} />
              <input value={m.categorie} onChange={(e) => upd(i, { categorie: e.target.value })} placeholder="catégorie" style={inputStyle} disabled={!canAdmin} />
              {canAdmin && <Button variant="danger" size="sm" onClick={() => setModeles(modeles.filter((_, j) => j !== i))}>×</Button>}
            </div>
            <input value={m.objetModele} onChange={(e) => upd(i, { objetModele: e.target.value })} placeholder="Objet pré-rempli" style={inputStyle} disabled={!canAdmin} />
            <textarea value={m.corpsModele} onChange={(e) => upd(i, { corpsModele: e.target.value })} rows={4} placeholder="Corps pré-rempli" style={{ ...inputStyle, fontFamily: "inherit", resize: "vertical" }} disabled={!canAdmin} />
          </div>
        ))}
      </div>
      {canAdmin && (
        <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
          <Button variant="view" size="sm" onClick={() => setModeles([...modeles, { key: `modele_${modeles.length + 1}`, label: "Nouveau modèle", categorie: "autre", objetModele: "", corpsModele: "" }])}>+ Ajouter un modèle</Button>
          <Button variant="add" size="sm" onClick={save}>Enregistrer les modèles</Button>
        </div>
      )}
    </Panel>
  );
}

const inputStyle: React.CSSProperties = { padding: "7px 10px", borderRadius: 8, border: "1px solid var(--line)", background: "var(--card)", color: "var(--ink)", fontSize: 14, minWidth: 0, width: "100%" };
const th: React.CSSProperties = { textAlign: "left", padding: "8px 10px", fontSize: 12, textTransform: "uppercase", letterSpacing: 0.4, color: "var(--muted)" };
const td: React.CSSProperties = { padding: "8px 10px", fontSize: 14, verticalAlign: "top" };
