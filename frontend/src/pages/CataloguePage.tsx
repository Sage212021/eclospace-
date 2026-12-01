import { useEffect, useMemo, useState } from "react";
import {
  getCatalogue,
  getCatalogueConfig,
  setCatalogueDefaultSort,
  setCatalogueSummary,
  setCatalogueGenre,
  listGenres,
  catalogueCoverUrl,
  type CatalogueItem,
  type CatalogueResponse,
  type CatalogueSort,
  type Genre,
} from "../api/client";
import { BulkCoverUpload } from "../components/BulkCoverUpload";
import { MissingCoversWorklist } from "../components/MissingCoversWorklist";
import { MissingLegendsWorklist } from "../components/MissingLegendsWorklist";
import { ShareCatalogueDialog } from "../components/ShareCatalogueDialog";
import type { ShareLang } from "../lib/catalogueShareCard";

// Pôle Marketing & Distribution — CATALOGUE des ouvrages.
// Grille visuelle des couvertures, alimentée automatiquement par les ouvrages
// publiés/archivés (aucune re-saisie). Recherche, filtres et tri paramétrable ;
// l'administration fixe le tri par défaut de la maison, chacun peut ensuite
// choisir le sien sans le changer pour tous.

const SORT_LABELS: Record<CatalogueSort, string> = {
  recent: "Parution — plus récent d'abord",
  oldest: "Parution — plus ancien d'abord",
  az: "Titre — A → Z",
  za: "Titre — Z → A",
  author: "Par auteur",
  collection: "Par collection",
  genre: "Par genre",
};

const AVAIL_COLOR: Record<string, string> = {
  disponible: "#2F7D4A",
  a_paraitre: "#B87400",
  epuise: "#B23A2E",
  arret_commercialisation: "var(--muted)",
};

function price(n: number | null): string {
  if (n == null) return "—";
  // FCFA à parité fixe avec l'euro (655,957 FCFA = 1 €).
  const eur = (n / 655.957).toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${n.toLocaleString("fr-FR")} FCFA · ${eur} €`;
}

export function CataloguePage({ onOpenManuscript, canAdmin, canUploadCovers }: { onOpenManuscript?: (id: string) => void; canAdmin?: boolean; canUploadCovers?: boolean }) {
  const [data, setData] = useState<CatalogueResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);

  // Filtres / tri (état local ; le tri initialise sur le défaut de la maison).
  const [q, setQ] = useState("");
  const [collection, setCollection] = useState("");
  const [genre, setGenre] = useState("");
  const [year, setYear] = useState("");
  const [availability, setAvailability] = useState("");
  const [sort, setSort] = useState<CatalogueSort | "">("");
  const [selected, setSelected] = useState<CatalogueItem | null>(null);
  const [defaultSort, setDefault] = useState<CatalogueSort>("recent");
  const [savingDefault, setSavingDefault] = useState(false);
  // Incrémenté après un ajout groupé de couvertures pour relancer le chargement
  // (les vignettes nouvellement déposées apparaissent alors sans recharger la page).
  const [reloadTick, setReloadTick] = useState(0);

  // Débounce léger de la recherche pour ne pas requêter à chaque frappe.
  const [qDebounced, setQDebounced] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setQDebounced(q), 300);
    return () => clearTimeout(t);
  }, [q]);

  useEffect(() => {
    getCatalogueConfig().then((c) => setDefault(c.defaultSort)).catch(() => {});
  }, []);

  useEffect(() => {
    setLoading(true);
    getCatalogue({ q: qDebounced || undefined, collection: collection || undefined, genre: genre || undefined, year: year || undefined, availability: availability || undefined, sort: sort || undefined })
      .then((r) => {
        setData(r);
        setErr(null);
        if (!sort) setSort(r.sort);
      })
      .catch((e) => setErr(e instanceof Error ? e.message : "Chargement impossible."))
      .finally(() => setLoading(false));
  }, [qDebounced, collection, genre, year, availability, sort, reloadTick]);

  const items = data?.items ?? [];
  const facets = data?.facets;

  const totalLabel = useMemo(() => {
    const n = items.length;
    return `${n} ouvrage${n > 1 ? "s" : ""}`;
  }, [items.length]);

  async function saveDefault(next: CatalogueSort) {
    setSavingDefault(true);
    try {
      await setCatalogueDefaultSort(next);
      setDefault(next);
    } catch {
      /* ignore : le backend refuse si non-admin */
    } finally {
      setSavingDefault(false);
    }
  }

  return (
    <div className="ecl-page" style={{ maxWidth: 1180 }}>
      <h1 className="ecl-page__title">Catalogue des ouvrages</h1>
      <p className="ecl-page__lead">
        Tous les ouvrages <strong>publiés et archivés</strong> de la maison, avec leur couverture. La liste s'alimente
        automatiquement : dès qu'un ouvrage est mis en commercialisation, il paraît ici — aucune ressaisie.
      </p>

      {/* Barre d'outils : recherche + filtres + tri. */}
      <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "flex-end", margin: "14px 0 6px" }}>
        <label style={lbl}>
          Rechercher
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Titre, auteur, référence…" style={{ ...inp, minWidth: 220 }} />
        </label>
        <label style={lbl}>
          Collection
          <select value={collection} onChange={(e) => setCollection(e.target.value)} style={inp}>
            <option value="">Toutes</option>
            {facets?.collections.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
          </select>
        </label>
        <label style={lbl}>
          Genre
          <select value={genre} onChange={(e) => setGenre(e.target.value)} style={inp}>
            <option value="">Tous</option>
            {facets?.genres.map((g) => <option key={g.id} value={g.id}>{g.label}</option>)}
          </select>
        </label>
        <label style={lbl}>
          Année
          <select value={year} onChange={(e) => setYear(e.target.value)} style={inp}>
            <option value="">Toutes</option>
            {facets?.years.map((y) => <option key={y} value={String(y)}>{y}</option>)}
          </select>
        </label>
        <label style={lbl}>
          Disponibilité
          <select value={availability} onChange={(e) => setAvailability(e.target.value)} style={inp}>
            <option value="">Toutes</option>
            {facets?.availability.map((a) => <option key={a.code} value={a.code}>{a.label}</option>)}
          </select>
        </label>
        <label style={lbl}>
          Trier par
          <select value={sort} onChange={(e) => setSort(e.target.value as CatalogueSort)} style={inp}>
            {(Object.keys(SORT_LABELS) as CatalogueSort[]).map((s) => <option key={s} value={s}>{SORT_LABELS[s]}</option>)}
          </select>
        </label>
      </div>

      {canUploadCovers && <MissingCoversWorklist reloadToken={reloadTick} />}
      {canUploadCovers && <MissingLegendsWorklist reloadToken={reloadTick} />}
      {canUploadCovers && <BulkCoverUpload onDone={() => setReloadTick((t) => t + 1)} />}

      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8, marginBottom: 10 }}>
        <span style={{ fontSize: 12.5, color: "var(--muted)" }}>{loading ? "Chargement…" : totalLabel}</span>
        {canAdmin && (
          <label style={{ fontSize: 11.5, color: "var(--muted)", display: "inline-flex", alignItems: "center", gap: 6 }}>
            ⚙️ Tri par défaut de la maison
            <select value={defaultSort} disabled={savingDefault} onChange={(e) => saveDefault(e.target.value as CatalogueSort)} style={{ ...inp, minWidth: 210 }}>
              {(Object.keys(SORT_LABELS) as CatalogueSort[]).map((s) => <option key={s} value={s}>{SORT_LABELS[s]}</option>)}
            </select>
          </label>
        )}
      </div>

      {err && <div style={{ background: "var(--alert-soft, #F6E2DE)", color: "var(--alert, #B23A2E)", borderRadius: 8, padding: "9px 13px", fontSize: 13 }}>{err}</div>}

      {!loading && items.length === 0 && !err && (
        <p style={{ fontSize: 13, color: "var(--muted)" }}>Aucun ouvrage ne correspond. Le catalogue se remplit à mesure que les ouvrages passent en commercialisation.</p>
      )}

      {/* Grille de couvertures — présentation « vitrine » (couverture en avant,
          titre, auteur en italique, badge de genre), à la manière d'un catalogue. */}
      <style>{`.ecl-cat-card{transition:transform .12s ease, box-shadow .12s ease}.ecl-cat-card:hover{transform:translateY(-3px);box-shadow:0 6px 18px rgba(11,11,12,.14)}`}</style>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(185px, 1fr))", gap: 20 }}>
        {items.map((it) => (
          <button key={it.id} className="ecl-cat-card" onClick={() => setSelected(it)} style={cardStyle} title={it.title}>
            <Cover item={it} version={reloadTick} />
            <div style={{ padding: "10px 11px 12px", textAlign: "left" }}>
              <div style={{ fontWeight: 700, fontSize: 13.5, lineHeight: 1.28, color: "var(--ink)", display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden" }}>{it.title}</div>
              <div style={{ fontFamily: "var(--font-title, Georgia, serif)", fontStyle: "italic", fontSize: 12.5, color: "var(--muted)", marginTop: 3, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{it.authorDisplay ?? (it.authors.join(", ") || "—")}</div>
              {/* Genre (ou collection) en chip OR, SOUS la vignette : visible mais
                  ne recouvre plus jamais la couverture ni le logo Éclosion. */}
              {(it.genre?.label || it.collection?.label) && (
                <div style={{ marginTop: 6 }}>
                  <span style={{ display: "inline-block", background: "var(--eclosion, #D9B21A)", color: "#0B0B0C", fontSize: 9.5, fontWeight: 800, letterSpacing: 0.5, textTransform: "uppercase", padding: "2px 8px", borderRadius: 999, maxWidth: "100%", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {it.genre?.label ?? it.collection?.label}
                  </span>
                </div>
              )}
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 7, gap: 6 }}>
                <span style={{ fontSize: 11, fontFamily: "var(--font-mono)", color: "var(--eclosion-dark, #9a7a12)" }}>{it.year ?? ""}</span>
                <span style={{ fontSize: 10, fontWeight: 700, color: AVAIL_COLOR[it.availabilityCode ?? ""] ?? "var(--muted)" }}>{it.availability}</span>
              </div>
            </div>
          </button>
        ))}
      </div>

      {selected && <DetailModal item={selected} onClose={() => setSelected(null)} onOpenManuscript={onOpenManuscript} canAdmin={canAdmin} onSaved={() => setReloadTick((t) => t + 1)} />}
    </div>
  );
}

// Couverture (image de la fiche ouvrage) ou vignette de repli élégante (ivoire
// + titre) si l'ouvrage n'a pas encore de fichier de couverture image.
function Cover({ item, version = 0 }: { item: CatalogueItem; version?: number }) {
  const [failed, setFailed] = useState(false);
  const showImg = item.hasCover && !failed;
  return (
    // La couverture est affichée ENTIÈREMENT (objectFit: contain) : plus de
    // rognage du haut/bas, donc le logo Éclosion en pied de couverture reste
    // visible. Le badge genre/collection n'est PLUS posé sur l'image (il est
    // affiché sous la vignette) pour ne jamais recouvrir le logo (charte §5).
    <div style={{ aspectRatio: "3 / 4", background: "var(--paper, #FAF8F2)", borderTopLeftRadius: 10, borderTopRightRadius: 10, overflow: "hidden", display: "flex", alignItems: "center", justifyContent: "center", position: "relative" }}>
      {showImg ? (
        <img src={`${catalogueCoverUrl(item.id)}${version ? `?v=${version}` : ""}`} alt={`Couverture — ${item.title}`} onError={() => setFailed(true)} style={{ width: "100%", height: "100%", objectFit: "contain" }} />
      ) : (
        <div style={{ padding: 12, textAlign: "center" }}>
          <div style={{ fontSize: 22 }}>📖</div>
          <div style={{ fontFamily: "var(--font-title, Georgia, serif)", fontSize: 12.5, color: "var(--ink)", marginTop: 6, lineHeight: 1.3 }}>{item.title}</div>
          <div style={{ fontSize: 10.5, color: "var(--muted)", marginTop: 4 }}>{item.authors[0] ?? ""}</div>
        </div>
      )}
    </div>
  );
}

function DetailModal({ item, onClose, onOpenManuscript, canAdmin, onSaved }: { item: CatalogueItem; onClose: () => void; onOpenManuscript?: (id: string) => void; canAdmin?: boolean; onSaved?: () => void }) {
  // Langue de la LÉGENDE (fiche partageable) : français / anglais. Pilote le
  // résumé affiché, les libellés collection/genre et la fiche partagée (D-068).
  const [lang, setLang] = useState<ShareLang>("fr");
  const [sharing, setSharing] = useState(false);
  // Résumé masqué par défaut : on le déroule au clic sur l'en-tête (demande 10/10).
  const [showSummary, setShowSummary] = useState(false);
  // Résumés locaux FR + EN (se mettent à jour après enregistrement, sans recharger).
  const [summaryFr, setSummaryFr] = useState<string | null>(item.summary);
  const [summaryEn, setSummaryEn] = useState<string | null>(item.summaryEn);
  const summary = lang === "fr" ? summaryFr : summaryEn;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveErr, setSaveErr] = useState<string | null>(null);
  // Libellés d'affichage selon la langue (repli sur le référentiel interne).
  const collectionLabel = (lang === "fr" ? item.collectionLabel : item.collectionLabelEn) ?? item.collection?.label ?? undefined;
  // Genre (domaine) corrigeable par l'administration — utile après un import de
  // fonds où le genre était approximatif.
  const [genreLabel, setGenreLabel] = useState<string | null>(item.genre?.label ?? null);
  const [genreId, setGenreId] = useState<string>(item.genre?.id ?? "");
  const [editingGenre, setEditingGenre] = useState(false);
  const [genres, setGenres] = useState<Genre[]>([]);
  const [savingGenre, setSavingGenre] = useState(false);
  const [genreErr, setGenreErr] = useState<string | null>(null);
  useEffect(() => { if (editingGenre && genres.length === 0) listGenres().then(setGenres).catch(() => {}); }, [editingGenre, genres.length]);
  async function saveGenre(newId: string) {
    if (!newId || newId === genreId) { setEditingGenre(false); return; }
    setSavingGenre(true);
    setGenreErr(null);
    try {
      const r = await setCatalogueGenre(item.id, newId);
      setGenreId(r.genre.id);
      setGenreLabel(r.genre.label);
      setEditingGenre(false);
      onSaved?.();
    } catch (e) {
      setGenreErr(e instanceof Error ? e.message : "Enregistrement impossible.");
    } finally {
      setSavingGenre(false);
    }
  }
  async function saveSummary() {
    setSaving(true);
    setSaveErr(null);
    try {
      // On enregistre UNIQUEMENT la langue en cours (l'autre reste intacte).
      const r = await setCatalogueSummary(item.id, lang === "fr" ? { summary: draft } : { summaryEn: draft });
      setSummaryFr(r.summary);
      setSummaryEn(r.summaryEn);
      setEditing(false);
      setShowSummary(true);
      onSaved?.();
    } catch (e) {
      setSaveErr(e instanceof Error ? e.message : "Enregistrement impossible.");
    } finally {
      setSaving(false);
    }
  }
  return (
    <div style={{ position: "fixed", inset: 0, background: "rgba(11,11,12,.4)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 60, padding: 16 }} onClick={onClose}>
      <div style={{ background: "#fff", borderRadius: 12, padding: 18, maxWidth: 620, width: "100%", maxHeight: "90vh", overflow: "auto" }} onClick={(e) => e.stopPropagation()}>
        <div style={{ display: "flex", gap: 16, flexWrap: "wrap" }}>
          <div style={{ width: 180, flexShrink: 0 }}>
            <Cover item={item} />
          </div>
          <div style={{ flex: 1, minWidth: 220 }}>
            <div style={{ fontFamily: "var(--font-title, Georgia, serif)", fontSize: 20, color: "var(--ink)" }}>{item.title}</div>
            {item.subtitle && <div style={{ fontSize: 13.5, color: "var(--muted)", marginTop: 2 }}>{item.subtitle}</div>}
            <div style={{ fontSize: 13, marginTop: 8 }}>{item.authorDisplay ?? (item.authors.join(", ") || "Auteur non renseigné")}</div>
            {/* Sélecteur de langue de la LÉGENDE (fiche partageable). */}
            <div style={{ display: "inline-flex", alignItems: "center", gap: 8, marginTop: 10 }}>
              <span style={{ fontSize: 11, color: "var(--muted)", fontWeight: 600 }}>Légende</span>
              <span style={{ display: "inline-flex", border: "1px solid var(--line)", borderRadius: 999, overflow: "hidden" }}>
                {(["fr", "en"] as ShareLang[]).map((l) => (
                  <button key={l} type="button" onClick={() => { setLang(l); setEditing(false); setSaveErr(null); }}
                    style={{ border: "none", padding: "4px 12px", fontSize: 11.5, fontWeight: 700, cursor: "pointer", background: lang === l ? "var(--eclosion, #D9B21A)" : "#fff", color: lang === l ? "#0B0B0C" : "var(--muted)" }}>
                    {l === "fr" ? "Français" : "English"}
                  </button>
                ))}
              </span>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "auto 1fr", gap: "4px 12px", fontSize: 12.5, marginTop: 12 }}>
              <Meta k="Collection" v={collectionLabel} />
              {canAdmin ? (
                <>
                  <span style={{ color: "var(--muted)" }}>Genre</span>
                  <span>
                    {editingGenre ? (
                      <span style={{ display: "inline-flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                        <select value={genreId} onChange={(e) => saveGenre(e.target.value)} disabled={savingGenre}
                          style={{ padding: "4px 8px", border: "1px solid var(--line)", borderRadius: 6, fontSize: 12.5, fontFamily: "inherit", background: "#fff" }}>
                          <option value="">— choisir —</option>
                          {genres.map((g) => <option key={g.id} value={g.id}>{g.label}</option>)}
                        </select>
                        <button type="button" onClick={() => { setEditingGenre(false); setGenreErr(null); }} disabled={savingGenre}
                          style={{ border: "1px solid var(--line)", background: "#fff", borderRadius: 6, padding: "3px 8px", fontSize: 11.5, cursor: "pointer" }}>Annuler</button>
                        {savingGenre && <span style={{ fontSize: 11.5, color: "var(--muted)" }}>Enregistrement…</span>}
                      </span>
                    ) : (
                      <span style={{ display: "inline-flex", gap: 7, alignItems: "center" }}>
                        <span style={{ fontWeight: 600, color: "var(--ink)" }}>{(lang === "fr" ? item.genreLabel : item.genreLabelEn) ?? genreLabel ?? "—"}</span>
                        <button type="button" onClick={() => setEditingGenre(true)} title="Corriger le genre (domaine)"
                          style={{ border: "1px solid var(--line)", background: "#fff", borderRadius: 6, padding: "2px 7px", fontSize: 11, cursor: "pointer" }}>✏️</button>
                      </span>
                    )}
                    {genreErr && <span style={{ display: "block", fontSize: 11.5, color: "var(--alert, #B23A2E)", marginTop: 3 }}>{genreErr}</span>}
                  </span>
                </>
              ) : (
                <Meta k="Genre" v={(lang === "fr" ? item.genreLabel : item.genreLabelEn) ?? item.genre?.label ?? undefined} />
              )}
              <Meta k="Pages" v={item.pages != null ? String(item.pages) : undefined} mono />
              <Meta k="ISBN" v={item.isbn ?? undefined} mono />
              <Meta k="Parution" v={item.year ? String(item.year) : undefined} />
              <Meta k="Prix public" v={price(item.pricePublic)} />
              <Meta k="Disponibilité" v={item.availability} color={AVAIL_COLOR[item.availabilityCode ?? ""]} />
              <Meta k="Référence" v={item.reference} mono />
              {item.isBackCatalogue && <Meta k="Fonds" v="Ouvrage du fonds (antérieur)" />}
            </div>
          </div>
        </div>
        {(summary || canAdmin) && (
          <div style={{ marginTop: 14, borderTop: "1px solid var(--line)", paddingTop: 10 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              {summary ? (
                <button type="button" onClick={() => setShowSummary((v) => !v)} aria-expanded={showSummary}
                  style={{ display: "flex", alignItems: "center", gap: 7, flex: 1, background: "none", border: "none", padding: 0, cursor: "pointer", textAlign: "left" }}>
                  <span aria-hidden style={{ color: "var(--eclosion-dark, #9a7a12)", fontSize: 12 }}>{showSummary ? "▾" : "▸"}</span>
                  <span style={{ fontSize: 11, fontWeight: 700, textTransform: "uppercase", letterSpacing: 0.4, color: "var(--muted)" }}>{lang === "fr" ? "Résumé" : "Synopsis (EN)"}</span>
                  {!showSummary && <span style={{ fontSize: 11.5, color: "var(--muted)", fontStyle: "italic", marginLeft: "auto" }}>cliquer pour afficher</span>}
                </button>
              ) : (
                <span style={{ fontSize: 11, fontWeight: 700, textTransform: "uppercase", letterSpacing: 0.4, color: "var(--muted)", flex: 1 }}>{lang === "fr" ? "Résumé" : "Synopsis (EN)"} {canAdmin && <em style={{ fontWeight: 400, textTransform: "none", letterSpacing: 0 }}>— {lang === "fr" ? "aucun pour l'instant" : "pas encore traduit"}</em>}</span>
              )}
              {canAdmin && !editing && (
                <button type="button" onClick={() => { setDraft(summary ?? ""); setEditing(true); }}
                  style={{ border: "1px solid var(--line)", background: "#fff", borderRadius: 7, padding: "4px 10px", fontSize: 12, cursor: "pointer", whiteSpace: "nowrap" }}>
                  {summary ? "✏️ Modifier" : "✏️ Ajouter un résumé"}
                </button>
              )}
            </div>
            {showSummary && summary && !editing && <p style={{ fontSize: 13, lineHeight: 1.6, margin: "8px 0 0", whiteSpace: "pre-wrap" }}>{summary}</p>}
            {editing && (
              <div style={{ marginTop: 8, display: "grid", gap: 8 }}>
                <textarea value={draft} onChange={(e) => setDraft(e.target.value)} rows={8} placeholder={lang === "fr" ? "Collez ici le résumé (la « légende ») de l'ouvrage…" : "Paste the English synopsis here…"}
                  style={{ width: "100%", boxSizing: "border-box", padding: 10, border: "1px solid var(--line)", borderRadius: 8, fontSize: 13, lineHeight: 1.5, fontFamily: "inherit", resize: "vertical" }} />
                {saveErr && <div style={{ fontSize: 12.5, color: "var(--alert, #B23A2E)" }}>{saveErr}</div>}
                <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
                  <button type="button" onClick={() => { setEditing(false); setSaveErr(null); }} disabled={saving} style={{ border: "1px solid var(--line)", background: "#fff", borderRadius: 8, padding: "7px 12px", fontSize: 13, cursor: "pointer" }}>Annuler</button>
                  <button type="button" onClick={saveSummary} disabled={saving} style={{ border: "none", background: "var(--eclosion, #D9B21A)", color: "#0B0B0C", borderRadius: 8, padding: "7px 14px", fontSize: 13, fontWeight: 700, cursor: "pointer" }}>{saving ? "Enregistrement…" : "Enregistrer le résumé"}</button>
                </div>
              </div>
            )}
          </div>
        )}
        <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 16, flexWrap: "wrap" }}>
          <button onClick={() => setSharing(true)} style={{ background: "var(--eclosion, #D9B21A)", color: "#0B0B0C", border: "none", borderRadius: 8, padding: "8px 15px", fontSize: 13, fontWeight: 700, cursor: "pointer" }}>
            📤 Partager
          </button>
          {onOpenManuscript && (
            <button onClick={() => { onOpenManuscript(item.id); onClose(); }} style={{ background: "#fff", border: "1px solid var(--line)", borderRadius: 8, padding: "8px 15px", fontSize: 13, fontWeight: 600, cursor: "pointer" }}>
              Ouvrir la fiche complète
            </button>
          )}
          <button onClick={onClose} style={{ background: "#fff", border: "1px solid var(--line)", borderRadius: 8, padding: "8px 14px", fontSize: 13, cursor: "pointer" }}>Fermer</button>
        </div>
      </div>
      {sharing && <ShareCatalogueDialog item={item} lang={lang} onClose={() => setSharing(false)} />}
    </div>
  );
}

function Meta({ k, v, mono, color }: { k: string; v?: string; mono?: boolean; color?: string }) {
  if (!v) return null;
  return (
    <>
      <span style={{ color: "var(--muted)" }}>{k}</span>
      <span style={{ fontFamily: mono ? "var(--font-mono)" : undefined, fontWeight: 600, color: color ?? "var(--ink)" }}>{v}</span>
    </>
  );
}

const lbl: React.CSSProperties = { display: "flex", flexDirection: "column", gap: 3, fontSize: 11.5, color: "var(--muted)" };
const inp: React.CSSProperties = { padding: "6px 9px", border: "1px solid var(--line)", borderRadius: 6, fontSize: 13, fontFamily: "inherit", background: "#fff" };
const cardStyle: React.CSSProperties = { display: "block", textAlign: "left", padding: 0, background: "#fff", border: "1px solid var(--line)", borderRadius: 10, overflow: "hidden", cursor: "pointer", boxShadow: "0 1px 3px rgba(11,11,12,.06)" };
