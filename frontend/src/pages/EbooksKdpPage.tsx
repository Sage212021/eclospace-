import { useEffect, useRef, useState } from "react";
import {
  getKdpAccount,
  saveKdpAccount,
  listEbooks,
  getEbook,
  saveEbook,
  setEbookStatus,
  uploadEbookFile,
  ebookFileUrl,
  searchMarketingManuscripts,
  type KdpAccount,
  type EbookDetail,
  type EbookListItem,
  type EbookStatus,
  type KdpRoyalty,
} from "../api/client";

// Pôle Marketing, Communication & Distribution — Ebooks Amazon KDP (D-141).
// Amazon n'offre pas d'API de publication : cet écran PRÉPARE la fiche, la
// CONTRÔLE et SUIT le résultat ; le dépôt se fait sur kdp.amazon.com (bouton
// « Ouvrir KDP »). Aucun mot de passe Amazon n'est enregistré dans Eclospace.

const KDP_LINKS = {
  bookshelf: "https://kdp.amazon.com/bookshelf",
  reports: "https://kdpreports.amazon.com/",
  author: "https://author.amazon.com/",
  signup: "https://kdp.amazon.com/",
};

const STATUS: Record<EbookStatus, { label: string; bg: string; fg: string }> = {
  a_preparer: { label: "À préparer", bg: "#F1EFE8", fg: "var(--muted)" },
  pret: { label: "Prêt à déposer", bg: "var(--eclosion-soft)", fg: "var(--eclosion-dark, #9a7a12)" },
  depose: { label: "Déposé sur KDP", bg: "#0B0B0C", fg: "#FFFFFF" },
  en_ligne: { label: "En ligne", bg: "var(--success-soft, #e7f1ea)", fg: "var(--success, #2F7D4A)" },
  retire: { label: "Retiré de la vente", bg: "#F1EFE8", fg: "var(--muted)" },
};
const STEPS: EbookStatus[] = ["a_preparer", "pret", "depose", "en_ligne"];

const errMsg = (e: unknown) => (e instanceof Error ? e.message : "Action impossible.");

export function EbooksKdpPage({ canManage, userId }: { canManage: boolean; userId: string }) {
  const [selected, setSelected] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);

  if (selected) return <EbookEditor manuscriptId={selected} canManage={canManage} onBack={() => setSelected(null)} />;

  return (
    <div className="ecl-page" style={{ maxWidth: 1040 }}>
      <h1 className="ecl-page__title">Ebooks — Amazon KDP</h1>
      <p className="ecl-page__lead">
        Préparez ici la fiche de chaque ebook, contrôlez qu'elle est complète, puis déposez-la sur Amazon avec le bouton « Ouvrir KDP ».
        Amazon ne permet pas de publier automatiquement depuis un autre logiciel : le dépôt reste un geste manuel, Eclospace en garde la trace.
      </p>
      <AccountPanel canManage={canManage} userId={userId} />
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, margin: "22px 0 8px", flexWrap: "wrap" }}>
        <h2 style={{ ...h2, margin: 0 }}>Ouvrages et fiches ebook</h2>
        {canManage && <button onClick={() => setPicking(true)} style={primaryBtn}>+ Préparer l'ebook d'un ouvrage</button>}
      </div>
      <EbookList onOpen={setSelected} />
      {picking && <ManuscriptPicker onClose={() => setPicking(false)} onPick={(id) => { setPicking(false); setSelected(id); }} />}
    </div>
  );
}

// ── Panneau « Compte Amazon KDP de la maison » ───────────────────────────────
function AccountPanel({ canManage, userId }: { canManage: boolean; userId: string }) {
  const [acc, setAcc] = useState<KdpAccount | null>(null);
  const [editing, setEditing] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { getKdpAccount().then(setAcc).catch((e) => setErr(errMsg(e))); }, []);

  if (err) return <div style={alertBox}>{err}</div>;
  if (!acc) return <p style={{ color: "var(--muted)", fontSize: 13 }}>Chargement…</p>;

  const steps: { key: keyof KdpAccount; label: string }[] = [
    { key: "step_account", label: "Compte créé (e-mail de la maison, vérification par SMS)" },
    { key: "step_company", label: "Informations de la société (type entreprise, nom légal, siège)" },
    { key: "step_bank", label: "Banque acceptée par Amazon et renseignée" },
    { key: "step_tax", label: "Questionnaire fiscal signé (W-8BEN-E)" },
  ];
  const done = steps.filter((s) => acc[s.key]).length;
  const toggle = async (key: keyof KdpAccount) => {
    try { setAcc(await saveKdpAccount({ [key]: !acc[key] })); } catch (e) { setErr(errMsg(e)); }
  };

  return (
    <section style={{ border: "1px solid var(--line)", borderRadius: 12, overflow: "hidden", background: "#fff" }}>
      <div style={{ background: "#0B0B0C", color: "#fff", padding: "14px 18px", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap", borderBottom: "3px solid var(--eclosion)" }}>
        <div>
          <div style={{ fontSize: 10.5, letterSpacing: ".14em", textTransform: "uppercase", color: "var(--eclosion)", fontWeight: 700 }}>Compte Amazon KDP de la maison</div>
          <div style={{ fontFamily: "var(--font-title)", fontSize: 17, marginTop: 2 }}>{acc.account_email ?? "Compte non encore renseigné"}</div>
        </div>
        <span style={{
          fontSize: 12, fontWeight: 700, borderRadius: 999, padding: "4px 11px",
          background: acc.complete ? "var(--success, #2F7D4A)" : "#2A2924", color: acc.complete ? "#fff" : "var(--eclosion)",
        }}>
          {acc.complete ? "Compte prêt à publier" : `Ouverture en cours · ${done}/4`}
        </span>
      </div>

      <div style={{ padding: "14px 18px" }}>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <a href={KDP_LINKS.bookshelf} target="_blank" rel="noopener noreferrer" style={{ ...primaryBtn, textDecoration: "none" }}>Ouvrir KDP (tableau de bord) ↗</a>
          <a href={KDP_LINKS.reports} target="_blank" rel="noopener noreferrer" style={{ ...ghostBtn, textDecoration: "none", color: "var(--ink)" }}>Rapports de ventes KDP ↗</a>
          <a href={KDP_LINKS.author} target="_blank" rel="noopener noreferrer" style={{ ...ghostBtn, textDecoration: "none", color: "var(--ink)" }}>Pages auteurs (Author Central) ↗</a>
          {!acc.step_account && (
            <a href={KDP_LINKS.signup} target="_blank" rel="noopener noreferrer" style={{ ...ghostBtn, textDecoration: "none", color: "var(--eclosion-dark, #9a7a12)", fontWeight: 700 }}>Créer le compte ↗</a>
          )}
        </div>
        <p style={{ fontSize: 12, color: "var(--muted)", margin: "8px 0 0" }}>
          Les pages Amazon s'ouvrent dans un nouvel onglet. Une fois connecté sur ce navigateur, les clics suivants vous mènent directement au compte.
          Aucun mot de passe n'est enregistré dans Eclospace : il reste dans le coffre-fort de la Direction générale.
        </p>

        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", gap: 16, marginTop: 14 }}>
          <div>
            <div style={subTitle}>Ouverture du compte</div>
            {steps.map((s) => (
              <label key={s.key} style={{ display: "flex", gap: 8, alignItems: "flex-start", fontSize: 13, padding: "5px 0", cursor: canManage ? "pointer" : "default" }}>
                <input type="checkbox" checked={Boolean(acc[s.key])} disabled={!canManage} onChange={() => toggle(s.key)} style={{ marginTop: 2, accentColor: "#D9B21A" }} />
                <span style={{ color: acc[s.key] ? "var(--ink)" : "var(--muted)" }}>{s.label}</span>
              </label>
            ))}
          </div>
          <div>
            <div style={subTitle}>Fiche du compte</div>
            <Info k="E-mail du compte" v={acc.account_email} />
            <Info k="Responsable" v={acc.responsable?.name ?? null} />
            <Info k="Créé sur Amazon le" v={acc.amazon_created_at ? new Date(acc.amazon_created_at).toLocaleDateString("fr-FR") : null} />
            <Info k="Retenue fiscale (ventes États-Unis)" v={acc.withholding_rate != null ? `${acc.withholding_rate} %` : null} mono />
            {acc.notes && <Info k="Notes" v={acc.notes} />}
            {canManage && <button onClick={() => setEditing(true)} style={{ ...ghostBtn, marginTop: 8 }}>Modifier la fiche du compte</button>}
          </div>
        </div>
      </div>
      {editing && <AccountForm acc={acc} userId={userId} onClose={() => setEditing(false)} onSaved={(a) => { setAcc(a); setEditing(false); }} />}
    </section>
  );
}

function AccountForm({ acc, userId, onClose, onSaved }: { acc: KdpAccount; userId: string; onClose: () => void; onSaved: (a: KdpAccount) => void }) {
  const [f, setF] = useState({
    account_email: acc.account_email ?? "",
    amazon_created_at: acc.amazon_created_at ? acc.amazon_created_at.slice(0, 10) : "",
    withholding_rate: acc.withholding_rate != null ? String(acc.withholding_rate) : "",
    notes: acc.notes ?? "",
    responsable_id: acc.responsable?.id ?? null as string | null,
  });
  const [err, setErr] = useState<string | null>(null);
  const save = async () => {
    try {
      onSaved(await saveKdpAccount({
        account_email: f.account_email.trim() || null,
        amazon_created_at: f.amazon_created_at || null,
        withholding_rate: f.withholding_rate === "" ? null : Number(f.withholding_rate.replace(",", ".")),
        notes: f.notes || null,
        responsable_id: f.responsable_id,
      }));
    } catch (e) { setErr(errMsg(e)); }
  };
  return (
    <div style={overlay} onClick={onClose}>
      <div style={modalBox} onClick={(e) => e.stopPropagation()}>
        <div style={{ fontFamily: "var(--font-title)", fontSize: 16, marginBottom: 10 }}>Fiche du compte KDP</div>
        <div style={{ display: "grid", gap: 8 }}>
          <Lbl t="E-mail du compte (adresse de la maison)"><input value={f.account_email} onChange={(e) => setF({ ...f, account_email: e.target.value })} placeholder="editions@…" style={inp} /></Lbl>
          <Lbl t="Date de création sur Amazon"><input type="date" value={f.amazon_created_at} onChange={(e) => setF({ ...f, amazon_created_at: e.target.value })} style={inp} /></Lbl>
          <Lbl t="Taux de retenue fiscale indiqué par Amazon (%)"><input value={f.withholding_rate} onChange={(e) => setF({ ...f, withholding_rate: e.target.value })} inputMode="decimal" placeholder="30" style={{ ...inp, fontFamily: "var(--font-mono)" }} /></Lbl>
          <div style={{ fontSize: 12.5 }}>
            Responsable du compte : <strong>{f.responsable_id === userId ? "vous" : f.responsable_id ? acc.responsable?.name ?? "—" : "aucun"}</strong>{" "}
            {f.responsable_id !== userId && <button onClick={() => setF({ ...f, responsable_id: userId })} style={{ ...ghostBtn, padding: "3px 9px", fontSize: 12 }}>Me désigner</button>}
          </div>
          <Lbl t="Notes (jamais de mot de passe)"><textarea value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} rows={3} style={inp} /></Lbl>
        </div>
        {err && <div style={alertBox}>{err}</div>}
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 12 }}>
          <button onClick={onClose} style={ghostBtn}>Annuler</button>
          <button onClick={save} style={primaryBtn}>Enregistrer</button>
        </div>
      </div>
    </div>
  );
}

// ── Liste des ouvrages ────────────────────────────────────────────────────────
function EbookList({ onOpen }: { onOpen: (id: string) => void }) {
  const [items, setItems] = useState<EbookListItem[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { listEbooks().then((r) => setItems(r.items)).catch((e) => setErr(errMsg(e))); }, []);
  if (err) return <div style={alertBox}>{err}</div>;
  if (!items) return <p style={{ color: "var(--muted)", fontSize: 13 }}>Chargement…</p>;
  if (items.length === 0) {
    return <p style={{ color: "var(--muted)", fontSize: 13 }}>Aucun ouvrage pour l'instant. La liste montre automatiquement les ouvrages dont le contrat actif autorise le numérique, et ceux qui ont déjà une fiche ebook.</p>;
  }
  return (
    <div style={{ overflowX: "auto" }}>
      <table className="ecl-table">
        <thead><tr><th>Ouvrage</th><th>Droits numériques</th><th>Statut</th><th>ASIN</th></tr></thead>
        <tbody>
          {items.map((i) => (
            <tr key={i.manuscript.id} onClick={() => onOpen(i.manuscript.id)} style={{ cursor: "pointer" }}>
              <td><div style={{ fontWeight: 600 }}>{i.manuscript.title}</div><div style={{ fontSize: 12, color: "var(--muted)" }}>{i.manuscript.authors.join(", ") || "—"} · <span className="mono">{i.manuscript.reference}</span></div></td>
              <td>{i.digital_rights ? <span style={{ color: "var(--success, #2F7D4A)", fontWeight: 600 }}>Oui</span> : <span style={{ color: "var(--alert, #B23A2E)", fontWeight: 600 }}>Non — avenant requis</span>}</td>
              <td><StatusBadge status={i.status ?? "a_preparer"} draft={!i.status} /></td>
              <td className="mono">{i.amazon_url && i.asin ? <a href={i.amazon_url} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()} style={{ color: "var(--eclosion-dark, #9a7a12)" }}>{i.asin} ↗</a> : i.asin ?? "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function StatusBadge({ status, draft }: { status: EbookStatus; draft?: boolean }) {
  const s = STATUS[status];
  return <span style={{ background: s.bg, color: s.fg, borderRadius: 999, padding: "3px 10px", fontSize: 11.5, fontWeight: 700, whiteSpace: "nowrap" }}>{draft ? "Pas encore de fiche" : s.label}</span>;
}

function ManuscriptPicker({ onClose, onPick }: { onClose: () => void; onPick: (id: string) => void }) {
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<{ id: string; reference: string; title: string; authors: string[] }[]>([]);
  useEffect(() => {
    const t = setTimeout(() => { searchMarketingManuscripts(q).then((r) => setRows(r.items)).catch(() => setRows([])); }, 250);
    return () => clearTimeout(t);
  }, [q]);
  return (
    <div style={overlay} onClick={onClose}>
      <div style={{ ...modalBox, maxWidth: 560 }} onClick={(e) => e.stopPropagation()}>
        <div style={{ fontFamily: "var(--font-title)", fontSize: 16, marginBottom: 8 }}>Choisir l'ouvrage</div>
        <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Rechercher un ouvrage (titre, référence)…" style={{ ...inp, marginBottom: 10 }} />
        <div style={{ maxHeight: 340, overflowY: "auto", display: "grid", gap: 6 }}>
          {rows.map((m) => (
            <button key={m.id} onClick={() => onPick(m.id)} style={{ textAlign: "left", background: "#fff", border: "1px solid var(--line)", borderRadius: 8, padding: "8px 11px", cursor: "pointer" }}>
              <div style={{ fontWeight: 600, fontSize: 13.5 }}>{m.title}</div>
              <div style={{ fontSize: 12, color: "var(--muted)" }}>{m.authors.join(", ") || "—"} · <span style={{ fontFamily: "var(--font-mono)" }}>{m.reference}</span></div>
            </button>
          ))}
          {rows.length === 0 && <p style={{ color: "var(--muted)", fontSize: 12.5 }}>Aucun ouvrage.</p>}
        </div>
        <div style={{ textAlign: "right", marginTop: 12 }}><button onClick={onClose} style={ghostBtn}>Fermer</button></div>
      </div>
    </div>
  );
}

// ── Fiche ebook d'un ouvrage ──────────────────────────────────────────────────
interface FormState {
  description: string;
  keywords: string[];
  categories: string[];
  price_usd: string;
  price_eur: string;
  royalty_option: KdpRoyalty;
  kdp_select: boolean;
  drm: boolean;
  notes: string;
}
const pad = (arr: string[], n: number) => [...arr, ...Array(Math.max(0, n - arr.length)).fill("")].slice(0, n);
const toForm = (d: EbookDetail): FormState => ({
  description: d.listing.description ?? "",
  keywords: pad(d.listing.keywords, 7),
  categories: pad(d.listing.categories, 3),
  price_usd: d.listing.price_usd != null ? d.listing.price_usd.toFixed(2).replace(".", ",") : "",
  price_eur: d.listing.price_eur != null ? d.listing.price_eur.toFixed(2).replace(".", ",") : "",
  royalty_option: d.listing.royalty_option,
  kdp_select: d.listing.kdp_select,
  drm: d.listing.drm,
  notes: d.listing.notes ?? "",
});
const fileSize = (b: number) => (b < 1024 * 1024 ? `${Math.max(1, Math.round(b / 1024)).toLocaleString("fr-FR")} Ko` : `${(b / 1024 / 1024).toLocaleString("fr-FR", { maximumFractionDigits: 1 })} Mo`);
const parsePrice = (v: string) => (v.trim() === "" ? null : Number(v.replace(",", ".")));

function EbookEditor({ manuscriptId, canManage, onBack }: { manuscriptId: string; canManage: boolean; onBack: () => void }) {
  const [d, setD] = useState<EbookDetail | null>(null);
  const [f, setF] = useState<FormState | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [asinModal, setAsinModal] = useState(false);

  const apply = (r: EbookDetail) => { setD(r); setF(toForm(r)); };
  useEffect(() => { getEbook(manuscriptId).then(apply).catch((e) => setErr(errMsg(e))); }, [manuscriptId]);

  const run = async (fn: () => Promise<EbookDetail>, ok: string) => {
    setBusy(true); setErr(null); setMsg(null);
    try { apply(await fn()); setMsg(ok); } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  };
  const save = () => f && run(() => saveEbook(manuscriptId, {
    description: f.description, keywords: f.keywords, categories: f.categories,
    price_usd: parsePrice(f.price_usd), price_eur: parsePrice(f.price_eur),
    royalty_option: f.royalty_option, kdp_select: f.kdp_select, drm: f.drm, notes: f.notes,
  }), "Fiche enregistrée.");
  const goStatus = (s: EbookStatus, extra?: { asin?: string; amazon_url?: string }) =>
    run(() => setEbookStatus(manuscriptId, s, extra), `Statut : ${STATUS[s].label}.`);

  if (err && !d) return <div className="ecl-page"><button onClick={onBack} style={ghostBtn}>← Retour</button><div style={alertBox}>{err}</div></div>;
  if (!d || !f) return <div className="ecl-page"><p style={{ color: "var(--muted)", fontSize: 13 }}>Chargement…</p></div>;

  const st = d.listing.status;
  const ro = !canManage;
  const failing = d.checks.filter((c) => !c.ok);

  return (
    <div className="ecl-page" style={{ maxWidth: 1040 }}>
      <button onClick={onBack} style={ghostBtn}>← Tous les ebooks</button>
      <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 12, flexWrap: "wrap", marginTop: 10 }}>
        <div>
          <h1 className="ecl-page__title" style={{ marginBottom: 2 }}>{d.manuscript.title}</h1>
          <div style={{ fontSize: 13, color: "var(--muted)" }}>
            {d.manuscript.authors.join(", ") || "—"} · <span className="mono">{d.manuscript.reference}</span>
            {" · "}ISBN ebook : <span className="mono">{d.manuscript.isbn_epub ?? "aucun (facultatif sur Amazon)"}</span>
          </div>
        </div>
        <StatusBadge status={st} draft={!d.listing.id} />
      </div>

      {/* Parcours */}
      <div style={{ display: "flex", gap: 0, margin: "14px 0 4px", flexWrap: "wrap" }}>
        {STEPS.map((s, idx) => {
          const reached = STEPS.indexOf(st === "retire" ? "en_ligne" : st) >= idx;
          return (
            <div key={s} style={{ flex: "1 1 150px", padding: "8px 10px", borderTop: `3px solid ${reached ? "#D9B21A" : "var(--line)"}`, fontSize: 12.5, color: reached ? "var(--ink)" : "var(--muted)", fontWeight: reached ? 700 : 400 }}>
              <span className="mono">{idx + 1}.</span> {STATUS[s].label}
            </div>
          );
        })}
      </div>

      {msg && <div style={okBox}>{msg}</div>}
      {err && <div style={alertBox}>{err}</div>}

      <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) 300px", gap: 18, alignItems: "start" }} className="ebook-grid">
        <div>
          {/* Détails KDP */}
          <section style={card}>
            <h2 style={h2}>Détails (onglet 1 de KDP)</h2>
            <CopyField label="Titre" value={d.manuscript.title} />
            {d.manuscript.subtitle && <CopyField label="Sous-titre" value={d.manuscript.subtitle} />}
            <CopyField label="Auteur(s)" value={d.manuscript.authors.join(", ")} />
            <CopyField label="Éditeur" value="Éclosion Édition" />

            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", marginTop: 10 }}>
              <span style={lblTxt}>Résumé de vente</span>
              <span className="mono" style={{ fontSize: 11.5, color: f.description.length > 4000 ? "var(--alert, #B23A2E)" : "var(--muted)" }}>{f.description.length.toLocaleString("fr-FR")} / 4 000</span>
            </div>
            <textarea value={f.description} disabled={ro} onChange={(e) => setF({ ...f, description: e.target.value })} rows={7} style={inp} />
            <CopyBtn value={f.description} />

            <div style={{ ...lblTxt, marginTop: 12 }}>7 mots-clés <span style={{ fontWeight: 400 }}>(expressions que les lecteurs tapent, ex. « roman africain contemporain »)</span></div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 6, marginTop: 4 }}>
              {f.keywords.map((k, i) => (
                <div key={i} style={{ display: "flex", gap: 4 }}>
                  <input value={k} disabled={ro} placeholder={`Mot-clé ${i + 1}`} onChange={(e) => { const kw = [...f.keywords]; kw[i] = e.target.value; setF({ ...f, keywords: kw }); }} style={inp} />
                  <CopyBtn value={k} small />
                </div>
              ))}
            </div>

            <div style={{ ...lblTxt, marginTop: 12 }}>Catégories (1 à 3)</div>
            <div style={{ display: "grid", gap: 6, marginTop: 4 }}>
              {f.categories.map((c, i) => (
                <div key={i} style={{ display: "flex", gap: 4 }}>
                  <input value={c} disabled={ro} placeholder={i === 0 ? "ex. Fiction > Littéraire" : `Catégorie ${i + 1} (facultative)`} onChange={(e) => { const cs = [...f.categories]; cs[i] = e.target.value; setF({ ...f, categories: cs }); }} style={inp} />
                  <CopyBtn value={c} small />
                </div>
              ))}
            </div>
          </section>

          {/* Contenu */}
          <section style={card}>
            <h2 style={h2}>Contenu (onglet 2 de KDP)</h2>
            <FileSlot label="Fichier EPUB" hint="Validé avec EPUBCheck et vérifié sur Kindle Previewer." accept=".epub" info={d.files.epub} url={ebookFileUrl(manuscriptId, "epub")} disabled={ro || busy}
              onUpload={(file) => run(() => uploadEbookFile(manuscriptId, "epub", file), "EPUB déposé (nouvelle version conservée).")} />
            <FileSlot label="Couverture" hint="JPG ou TIFF, idéalement 1600 × 2560 px, première de couverture seule." accept=".jpg,.jpeg,.tif,.tiff" info={d.files.cover} url={ebookFileUrl(manuscriptId, "cover")} disabled={ro || busy}
              onUpload={(file) => run(() => uploadEbookFile(manuscriptId, "cover", file), "Couverture déposée (nouvelle version conservée).")} />
            <label style={checkRow}>
              <input type="checkbox" checked={f.drm} disabled={ro} onChange={(e) => setF({ ...f, drm: e.target.checked })} style={{ accentColor: "#D9B21A" }} />
              <span>Activer la protection DRM <span style={{ color: "var(--amber, #B87400)" }}>— choix définitif sur Amazon</span></span>
            </label>
          </section>

          {/* Droits et prix */}
          <section style={card}>
            <h2 style={h2}>Droits et prix (onglet 3 de KDP)</h2>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", gap: 10 }}>
              <Lbl t="Taux de redevance">
                <select value={f.royalty_option} disabled={ro} onChange={(e) => setF({ ...f, royalty_option: e.target.value as KdpRoyalty })} style={inp}>
                  <option value="r70">70 % (prix 2,99 – 9,99 $)</option>
                  <option value="r35">35 % (prix 0,99 – 200 $)</option>
                </select>
              </Lbl>
              <Lbl t="Prix en dollars US ($)"><input value={f.price_usd} disabled={ro} inputMode="decimal" placeholder="4,99" onChange={(e) => setF({ ...f, price_usd: e.target.value })} style={{ ...inp, fontFamily: "var(--font-mono)" }} /></Lbl>
              <Lbl t="Prix en euros (€)"><input value={f.price_eur} disabled={ro} inputMode="decimal" placeholder="4,99" onChange={(e) => setF({ ...f, price_eur: e.target.value })} style={{ ...inp, fontFamily: "var(--font-mono)" }} /></Lbl>
            </div>
            <label style={checkRow}>
              <input type="checkbox" checked={f.kdp_select} disabled={ro} onChange={(e) => setF({ ...f, kdp_select: e.target.checked })} style={{ accentColor: "#D9B21A" }} />
              <span>Inscrire à KDP Select (Kindle Unlimited) <span style={{ color: "var(--muted)" }}>— exclusivité numérique de 90 jours : l'ebook ne peut être vendu nulle part ailleurs</span></span>
            </label>
            <Lbl t="Notes internes"><textarea value={f.notes} disabled={ro} onChange={(e) => setF({ ...f, notes: e.target.value })} rows={2} style={inp} /></Lbl>
          </section>

          {canManage && (
            <div style={{ display: "flex", gap: 8, margin: "4px 0 24px" }}>
              <button onClick={save} disabled={busy} style={primaryBtn}>{busy ? "Enregistrement…" : "Enregistrer la fiche"}</button>
            </div>
          )}
        </div>

        {/* Colonne de droite : contrôles + actions */}
        <aside style={{ position: "sticky", top: 12 }}>
          <section style={card}>
            <h2 style={h2}>Contrôles avant dépôt</h2>
            {d.checks.map((c) => (
              <div key={c.key} style={{ display: "flex", gap: 8, padding: "5px 0", borderBottom: "1px dashed var(--line)", fontSize: 12.5 }}>
                <span style={{ fontWeight: 700, color: c.ok ? "var(--success, #2F7D4A)" : "var(--alert, #B23A2E)", width: 14, flexShrink: 0 }}>{c.ok ? "✓" : "✗"}</span>
                <div>
                  <div style={{ color: "var(--ink)" }}>{c.label}</div>
                  {c.message && <div style={{ color: "var(--alert, #B23A2E)", fontSize: 11.5 }}>{c.message}</div>}
                </div>
              </div>
            ))}
            <div style={{ fontSize: 12, marginTop: 8, color: failing.length ? "var(--muted)" : "var(--success, #2F7D4A)", fontWeight: failing.length ? 400 : 700 }}>
              {failing.length ? `${failing.length} point(s) à régler — pensez à enregistrer après vos modifications.` : "Fiche complète."}
            </div>
          </section>

          <section style={card}>
            <h2 style={h2}>Étape suivante</h2>
            {!d.listing.id && <p style={hint}>Enregistrez d'abord la fiche.</p>}
            {d.listing.id && canManage && (
              <div style={{ display: "grid", gap: 8 }}>
                {st === "a_preparer" && <button disabled={busy || !d.ready} onClick={() => goStatus("pret")} style={d.ready ? primaryBtn : disabledBtn}>Marquer « prêt à déposer »</button>}
                {(st === "pret" || st === "a_preparer") && (
                  <>
                    <a href={KDP_LINKS.bookshelf} target="_blank" rel="noopener noreferrer" style={{ ...ghostBtn, textDecoration: "none", color: "var(--ink)", textAlign: "center" }}>Ouvrir KDP pour déposer ↗</a>
                    {st === "pret" && <button disabled={busy} onClick={() => goStatus("depose")} style={primaryBtn}>J'ai déposé le livre sur KDP</button>}
                  </>
                )}
                {st === "depose" && (
                  <>
                    <p style={hint}>Amazon met en ligne sous 72 heures au plus. Notez ensuite l'ASIN affiché sur la fiche KDP du livre.</p>
                    <button disabled={busy} onClick={() => setAsinModal(true)} style={primaryBtn}>Le livre est en ligne</button>
                  </>
                )}
                {st === "en_ligne" && (
                  <>
                    {d.listing.amazon_url && <a href={d.listing.amazon_url} target="_blank" rel="noopener noreferrer" style={{ ...primaryBtn, textDecoration: "none", textAlign: "center" }}>Voir sur Amazon ↗</a>}
                    <div style={{ fontSize: 12.5 }}>ASIN : <span className="mono">{d.listing.asin}</span></div>
                    <button disabled={busy} onClick={() => setAsinModal(true)} style={ghostBtn}>Corriger l'ASIN / le lien</button>
                    <button disabled={busy} onClick={() => { if (window.confirm("Marquer cet ebook comme retiré de la vente ? (À faire aussi sur KDP.)")) goStatus("retire"); }} style={ghostBtn}>Retiré de la vente</button>
                  </>
                )}
                {st === "retire" && <button disabled={busy} onClick={() => setAsinModal(true)} style={ghostBtn}>Remis en vente</button>}
                {st !== "a_preparer" && st !== "en_ligne" && (
                  <button disabled={busy} onClick={() => goStatus("a_preparer")} style={{ ...ghostBtn, fontSize: 12 }}>Revenir à « à préparer »</button>
                )}
              </div>
            )}
            {!canManage && <p style={hint}>Consultation seule.</p>}
            {d.listing.submitted_at && st !== "a_preparer" && st !== "pret" && <div style={dateLine}>Déposé le {new Date(d.listing.submitted_at).toLocaleDateString("fr-FR")}</div>}
            {d.listing.live_at && (st === "en_ligne" || st === "retire") && <div style={dateLine}>En ligne depuis le {new Date(d.listing.live_at).toLocaleDateString("fr-FR")}</div>}
          </section>
        </aside>
      </div>

      {asinModal && (
        <AsinModal initialAsin={d.listing.asin ?? ""} initialUrl={d.listing.amazon_url ?? ""} onClose={() => setAsinModal(false)}
          onConfirm={(asin, url) => { setAsinModal(false); goStatus("en_ligne", { asin, amazon_url: url }); }} />
      )}
      <style>{`@media (max-width: 820px) { .ebook-grid { grid-template-columns: 1fr !important; } .ebook-grid aside { position: static !important; } }`}</style>
    </div>
  );
}

function AsinModal({ initialAsin, initialUrl, onClose, onConfirm }: { initialAsin: string; initialUrl: string; onClose: () => void; onConfirm: (asin: string, url: string) => void }) {
  const [asin, setAsin] = useState(initialAsin);
  const [url, setUrl] = useState(initialUrl);
  return (
    <div style={overlay} onClick={onClose}>
      <div style={modalBox} onClick={(e) => e.stopPropagation()}>
        <div style={{ fontFamily: "var(--font-title)", fontSize: 16, marginBottom: 10 }}>Livre en ligne sur Amazon</div>
        <div style={{ display: "grid", gap: 8 }}>
          <Lbl t="ASIN (10 caractères, visible dans KDP)"><input value={asin} onChange={(e) => setAsin(e.target.value.toUpperCase())} placeholder="B0CXYZ1234" style={{ ...inp, fontFamily: "var(--font-mono)" }} /></Lbl>
          <Lbl t="Lien de la page Amazon (facultatif)"><input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://www.amazon.fr/dp/…" style={inp} /></Lbl>
        </div>
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 12 }}>
          <button onClick={onClose} style={ghostBtn}>Annuler</button>
          <button onClick={() => onConfirm(asin.trim(), url.trim())} style={primaryBtn}>Confirmer</button>
        </div>
      </div>
    </div>
  );
}

function FileSlot({ label, hint: h, accept, info, url, disabled, onUpload }: {
  label: string; hint: string; accept: string; info: EbookDetail["files"]["epub"]; url: string; disabled: boolean; onUpload: (f: File) => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, padding: "8px 0", borderBottom: "1px solid var(--line)", flexWrap: "wrap" }}>
      <div>
        <div style={{ fontWeight: 600, fontSize: 13 }}>{label}</div>
        <div style={{ fontSize: 11.5, color: "var(--muted)" }}>{h}</div>
        {info
          ? <div style={{ fontSize: 12, marginTop: 2 }}>Version <span className="mono">{info.version}</span> · <span className="mono">{fileSize(info.size)}</span> · {new Date(info.uploaded_at).toLocaleDateString("fr-FR")} · <a href={url} style={{ color: "var(--eclosion-dark, #9a7a12)" }}>Télécharger</a></div>
          : <div style={{ fontSize: 12, marginTop: 2, color: "var(--alert, #B23A2E)" }}>Aucun fichier déposé.</div>}
      </div>
      {!disabled && (
        <>
          <input ref={ref} type="file" accept={accept} style={{ display: "none" }} onChange={(e) => { const file = e.target.files?.[0]; if (file) onUpload(file); e.target.value = ""; }} />
          <button onClick={() => ref.current?.click()} style={ghostBtn}>{info ? "Déposer une nouvelle version" : "Déposer"}</button>
        </>
      )}
    </div>
  );
}

function CopyField({ label, value }: { label: string; value: string }) {
  return (
    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, padding: "5px 0", borderBottom: "1px dashed var(--line)" }}>
      <div style={{ minWidth: 0 }}>
        <div style={lblTxt}>{label}</div>
        <div style={{ fontSize: 13.5, overflow: "hidden", textOverflow: "ellipsis" }}>{value || "—"}</div>
      </div>
      <CopyBtn value={value} small />
    </div>
  );
}

function CopyBtn({ value, small }: { value: string; small?: boolean }) {
  const [done, setDone] = useState(false);
  const copy = async () => {
    try { await navigator.clipboard.writeText(value); setDone(true); setTimeout(() => setDone(false), 1500); } catch { /* presse-papiers indisponible */ }
  };
  return (
    <button type="button" onClick={copy} disabled={!value} title="Copier pour coller dans KDP"
      style={{ ...ghostBtn, padding: small ? "4px 9px" : "5px 11px", fontSize: 11.5, marginTop: small ? 0 : 4, whiteSpace: "nowrap", color: done ? "var(--success, #2F7D4A)" : "var(--ink)", opacity: value ? 1 : 0.5 }}>
      {done ? "Copié ✓" : "Copier"}
    </button>
  );
}

function Info({ k, v, mono }: { k: string; v: string | null; mono?: boolean }) {
  return (
    <div style={{ display: "flex", justifyContent: "space-between", gap: 10, fontSize: 13, padding: "4px 0", borderBottom: "1px dashed var(--line)" }}>
      <span style={{ color: "var(--muted)" }}>{k}</span>
      <span style={{ fontFamily: mono ? "var(--font-mono)" : undefined, textAlign: "right" }}>{v ?? "—"}</span>
    </div>
  );
}

function Lbl({ t, children }: { t: string; children: React.ReactNode }) {
  return <label style={{ display: "flex", flexDirection: "column", gap: 3, fontSize: 11.5, color: "var(--muted)", marginTop: 6 }}>{t}{children}</label>;
}

const inp: React.CSSProperties = { padding: "7px 9px", border: "1px solid var(--line)", borderRadius: 6, fontSize: 13, fontFamily: "inherit", background: "#fff", width: "100%", boxSizing: "border-box" };
const primaryBtn: React.CSSProperties = { background: "var(--eclosion)", color: "#0B0B0C", border: "none", borderRadius: 7, padding: "8px 15px", fontSize: 13, fontWeight: 700, cursor: "pointer", display: "inline-block" };
const disabledBtn: React.CSSProperties = { ...primaryBtn, background: "#E9E6DC", color: "var(--muted)", cursor: "not-allowed" };
const ghostBtn: React.CSSProperties = { background: "#fff", border: "1px solid var(--line)", borderRadius: 7, padding: "6px 12px", fontSize: 12.5, cursor: "pointer", display: "inline-block" };
const h2: React.CSSProperties = { fontSize: 14.5, margin: "0 0 8px", color: "var(--ink)" };
const subTitle: React.CSSProperties = { fontSize: 11, letterSpacing: ".08em", textTransform: "uppercase", color: "var(--muted)", fontWeight: 700, marginBottom: 4 };
const lblTxt: React.CSSProperties = { fontSize: 11.5, color: "var(--muted)", fontWeight: 600 };
const card: React.CSSProperties = { background: "#fff", border: "1px solid var(--line)", borderRadius: 10, padding: "14px 16px", marginBottom: 14 };
const checkRow: React.CSSProperties = { display: "flex", gap: 8, alignItems: "flex-start", fontSize: 13, marginTop: 10 };
const hint: React.CSSProperties = { fontSize: 12, color: "var(--muted)", margin: 0 };
const dateLine: React.CSSProperties = { fontSize: 11.5, color: "var(--muted)", marginTop: 8 };
const overlay: React.CSSProperties = { position: "fixed", inset: 0, background: "rgba(11,11,12,.4)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 60, padding: 16 };
const modalBox: React.CSSProperties = { background: "#fff", borderRadius: 12, padding: 18, maxWidth: 520, width: "100%", maxHeight: "90vh", overflow: "auto" };
const alertBox: React.CSSProperties = { background: "var(--alert-soft, #F6E2DE)", color: "var(--alert, #B23A2E)", borderRadius: 8, padding: "9px 13px", fontSize: 13, margin: "8px 0" };
const okBox: React.CSSProperties = { background: "var(--eclosion-soft)", color: "var(--eclosion-dark, #9a7a12)", borderRadius: 8, padding: "9px 13px", fontSize: 13, margin: "8px 0" };
