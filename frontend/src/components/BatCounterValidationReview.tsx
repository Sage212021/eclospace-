import { useEffect, useState } from "react";
import {
  listBatRecords,
  listStepAttachments,
  batSignedScanUrl,
  stepAttachmentDownloadUrl,
  type BatRecord,
  type BatValidationState,
  type StepAttachment,
} from "../api/client";
import { ScanViewerModal } from "./ScanViewerModal";
import { batFileCoherenceAlerts, usefulFileName } from "../lib/batFileCoherence";

// Ce que la Direction générale a regardé + les alertes, remonté au panneau de
// décision pour la confirmation et la trace (observations de la validation).
export interface BatReviewSummary {
  alerts: string[];
  viewed: string[];
  total: number;
}

type ViewKey = "interieur" | "couverture" | "scan";
const VIEW_LABELS: Record<ViewKey, string> = { interieur: "fichier intérieur", couverture: "fichier de couverture", scan: "scan signé par l'auteur" };

// ÉCRAN DE CONTRE-VALIDATION DU BAT (Direction générale) — D-140, demande
// opérateur 20/12/2026 : « le DG n'a pas le temps de tout lire ; il doit voir en
// 1, 2, 3 coups d'œil ce qui a été fait et ce qu'il signe ». Ordre logique :
// alertes → ce qui a été fait (chronologie) → les 3 pièces à regarder →
// (décision, rendue par le panneau parent). Lecture seule.
export function BatCounterValidationReview({
  manuscriptId,
  manuscriptTitle,
  batState,
  onSummary,
}: {
  manuscriptId: string;
  manuscriptTitle?: string | null;
  batState: BatValidationState;
  onSummary: (s: BatReviewSummary) => void;
}) {
  const [bat, setBat] = useState<BatRecord | null>(null);
  const [attachments, setAttachments] = useState<StepAttachment[]>([]);
  const [viewer, setViewer] = useState<{ key: ViewKey; url: string; title: string } | null>(null);
  const [viewed, setViewed] = useState<Set<ViewKey>>(new Set());
  const [showAllChecks, setShowAllChecks] = useState(false);

  useEffect(() => {
    let alive = true;
    listBatRecords(manuscriptId).then((r) => { if (alive) setBat(r[0] ?? null); }).catch(() => { if (alive) setBat(null); });
    listStepAttachments(manuscriptId).then((a) => { if (alive) setAttachments(a); }).catch(() => { if (alive) setAttachments([]); });
    return () => { alive = false; };
  }, [manuscriptId]);

  const fileOf = (versionId?: string | null) => (versionId ? attachments.find((a) => a.version_id === versionId) ?? null : null);
  const interior = fileOf(bat?.interiorVersionId);
  const cover = fileOf(bat?.coverVersionId);
  const items = bat?.checklist?.items ?? [];
  const done = (i: { checkedAt: string | null; notApplicable: boolean }) => !!i.checkedAt || i.notApplicable;
  const blocking = items.filter((i) => i.isBlocking);
  const optional = items.filter((i) => !i.isBlocking);
  const blockingDone = blocking.filter(done).length;
  const optionalDone = optional.filter(done).length;
  const unchecked = items.filter((i) => !done(i));
  const openAnomalies = (bat?.anomalies ?? []).filter((a) => !a.resolvedAt);

  const alerts = (() => {
    const list = batFileCoherenceAlerts({ interior: interior?.title ?? null, cover: cover?.title ?? null, manuscriptTitle });
    if (bat && !bat.interiorVersionId) list.push("Aucun fichier intérieur n'est rattaché au bon à tirer.");
    if (bat && !bat.coverVersionId) list.push("Aucun fichier de couverture n'est rattaché au bon à tirer.");
    if (unchecked.length > 0) list.push(`${unchecked.length} point${unchecked.length > 1 ? "s" : ""} du contrôle qualité non coché${unchecked.length > 1 ? "s" : ""} : ${unchecked.map((i) => i.label.toLowerCase()).join(", ")}.`);
    if (openAnomalies.length > 0) list.push(`${openAnomalies.length} anomalie${openAnomalies.length > 1 ? "s" : ""} signalée${openAnomalies.length > 1 ? "s" : ""} non résolue${openAnomalies.length > 1 ? "s" : ""}.`);
    if (bat && !bat.signedScanVersionId) list.push("Le scan du BAT signé par l'auteur est absent.");
    return list;
  })();

  const hasScan = !!bat?.signedScanVersionId;
  const viewables: ViewKey[] = [interior?.version_id ? "interieur" : null, cover?.version_id ? "couverture" : null, hasScan ? "scan" : null].filter(Boolean) as ViewKey[];

  // Clés stables : on ne remonte le résumé que lorsqu'il CHANGE vraiment (un
  // tableau recalculé à chaque rendu relancerait l'effet en boucle).
  const alertsKey = alerts.join("|");
  const viewedKey = [...viewed].sort().join("|");
  useEffect(() => {
    onSummary({ alerts, viewed: [...viewed].map((k) => VIEW_LABELS[k]), total: viewables.length });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [alertsKey, viewedKey, viewables.length]);

  function open(key: ViewKey, url: string, title: string) {
    setViewer({ key, url, title });
    setViewed((prev) => new Set(prev).add(key));
  }

  const fmtDate = (d?: string | null) => (d ? new Date(d).toLocaleDateString("fr-FR") : null);
  const latestFileDate = [interior?.created_at, cover?.created_at].filter(Boolean).sort().pop() ?? null;

  const steps: { title: string; detail: string; ok: boolean }[] = [
    {
      title: "Fichiers du BAT déposés",
      detail: [interior && cover ? "intérieur + couverture" : interior ? "intérieur seul" : cover ? "couverture seule" : "aucun fichier", fmtDate(latestFileDate)].filter(Boolean).join(" · "),
      ok: !!interior && !!cover,
    },
    {
      title: "Contrôle qualité",
      detail: blocking.length > 0 ? `${blockingDone}/${blocking.length} points obligatoires${optional.length > 0 ? ` · ${optionalDone}/${optional.length} facultatifs` : ""}` : "liste non disponible",
      ok: blocking.length > 0 && blockingDone === blocking.length,
    },
    { title: "BAT signé par l'auteur", detail: hasScan ? "scan déposé" : "scan absent", ok: hasScan && bat?.status === "signed" },
    {
      title: "1re signature",
      detail: [batState.pre_validator?.username ?? "—", fmtDate(batState.pre_validated_at)].filter(Boolean).join(" · "),
      ok: batState.pre_validated,
    },
  ];

  const card: React.CSSProperties = { background: "#fff", border: "1px solid var(--line)", borderRadius: 10, padding: "12px 13px", display: "flex", flexDirection: "column", gap: 10 };
  const sectionTitle: React.CSSProperties = { fontSize: 11.5, fontWeight: 700, color: "var(--muted)", textTransform: "uppercase", letterSpacing: "0.05em", margin: "4px 0 6px" };
  const openBtn: React.CSSProperties = { background: "#fff", border: "1px solid var(--eclosion, #D9B21A)", color: "#0B0B0C", borderRadius: 6, padding: "8px 12px", minHeight: 40, fontSize: 13, fontWeight: 600, cursor: "pointer", whiteSpace: "nowrap" };
  const pill = (tone: "ok" | "todo"): React.CSSProperties => ({
    fontSize: 11, fontWeight: 600, borderRadius: 999, padding: "2px 9px", whiteSpace: "nowrap",
    background: tone === "ok" ? "#E8F3EC" : "#FBF0DC", color: tone === "ok" ? "#2F7D4A" : "#8A5600",
  });

  function fileRow(key: ViewKey, label: string, f: StepAttachment | null) {
    return (
      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 11.5, color: "var(--muted)" }}>{label}</div>
          <div style={{ fontSize: 13.5, fontWeight: 600, overflowWrap: "anywhere" }}>{f ? usefulFileName(f.title) : "non défini"}</div>
          {f?.file_size ? <div style={{ fontSize: 11.5, color: "var(--muted)" }}>{(f.file_size / 1_000_000).toFixed(1).replace(".", ",")} Mo{viewed.has(key) ? " · consulté ✓" : ""}</div> : null}
        </div>
        {f?.version_id && (
          <button type="button" style={openBtn} onClick={() => open(key, stepAttachmentDownloadUrl(manuscriptId, f.version_id!), `${label} — ${usefulFileName(f.title)}`)}>
            Ouvrir
          </button>
        )}
      </div>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12, marginBottom: 14 }}>
      {alerts.length > 0 && (
        <div role="alert" style={{ background: "var(--alert-soft)", border: "1px solid var(--alert)", borderRadius: 10, padding: "11px 13px", color: "var(--alert)" }}>
          <div style={{ fontWeight: 700, fontSize: 13.5, marginBottom: 6 }}>⚠ {alerts.length} point{alerts.length > 1 ? "s" : ""} à vérifier avant de signer</div>
          <ol style={{ margin: 0, paddingLeft: 18, fontSize: 12.5, lineHeight: 1.55, color: "#3B1410" }}>
            {alerts.map((a) => <li key={a} style={{ marginBottom: 3 }}>{a}</li>)}
          </ol>
        </div>
      )}

      <div>
        <div style={sectionTitle}>Ce qui a été fait</div>
        <ol style={{ ...card, listStyle: "none", margin: 0, gap: 0 }}>
          {steps.map((s) => (
            <li key={s.title} style={{ display: "flex", gap: 10 }}>
              <div style={{ display: "flex", flexDirection: "column", alignItems: "center", width: 22 }}>
                <span aria-hidden="true" style={{ width: 22, height: 22, borderRadius: 999, flexShrink: 0, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 12, fontWeight: 700, background: s.ok ? "#2F7D4A" : "#FBF0DC", color: s.ok ? "#fff" : "#8A5600" }}>{s.ok ? "✓" : "!"}</span>
                <span aria-hidden="true" style={{ width: 2, flexGrow: 1, minHeight: 10, background: "#D9E8DE" }} />
              </div>
              <div style={{ paddingBottom: 10 }}>
                <div style={{ fontSize: 13, fontWeight: 600 }}>{s.title}{s.ok ? "" : " — à vérifier"}</div>
                <div style={{ fontSize: 12, color: "var(--muted)" }}>{s.detail}</div>
              </div>
            </li>
          ))}
          <li style={{ display: "flex", gap: 10 }}>
            <span aria-hidden="true" style={{ width: 22, height: 22, borderRadius: 999, flexShrink: 0, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 12, fontWeight: 700, background: "var(--eclosion, #D9B21A)", color: "#0B0B0C" }}>5</span>
            <div>
              <div style={{ fontSize: 13, fontWeight: 700 }}>Contre-validation — vous</div>
              <div style={{ fontSize: 12, color: "var(--muted)" }}>Autorise le passage à la contractualisation puis à l'impression</div>
            </div>
          </li>
        </ol>
      </div>

      <div>
        <div style={sectionTitle}>À regarder avant de signer</div>
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={card}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
              <span style={{ fontSize: 14, fontWeight: 700 }}>1 · Fichiers du BAT</span>
              <span style={pill(viewed.has("interieur") && viewed.has("couverture") ? "ok" : "todo")}>{viewed.has("interieur") && viewed.has("couverture") ? "Consultés ✓" : "À ouvrir"}</span>
            </div>
            {fileRow("interieur", "Intérieur", interior)}
            <div style={{ height: 1, background: "var(--line)" }} />
            {fileRow("couverture", "Couverture", cover)}
          </div>

          <div style={card}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
              <span style={{ fontSize: 14, fontWeight: 700 }}>2 · Contrôle qualité</span>
              <span style={pill(unchecked.length === 0 ? "ok" : "todo")}>{unchecked.length === 0 ? "Complet" : `${unchecked.length} non coché${unchecked.length > 1 ? "s" : ""}`}</span>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 8 }}>
              <div style={{ background: blockingDone === blocking.length ? "#EEF6F0" : "var(--alert-soft)", borderRadius: 8, padding: "8px 10px" }}>
                <div style={{ fontSize: 20, fontWeight: 700, fontFamily: "var(--font-mono, ui-monospace, monospace)", color: blockingDone === blocking.length ? "#2F7D4A" : "var(--alert)" }}>{blockingDone}/{blocking.length}</div>
                <div style={{ fontSize: 12 }}>obligatoires</div>
              </div>
              <div style={{ background: optionalDone === optional.length ? "#EEF6F0" : "#FBF0DC", borderRadius: 8, padding: "8px 10px" }}>
                <div style={{ fontSize: 20, fontWeight: 700, fontFamily: "var(--font-mono, ui-monospace, monospace)", color: optionalDone === optional.length ? "#2F7D4A" : "#8A5600" }}>{optionalDone}/{optional.length}</div>
                <div style={{ fontSize: 12 }}>facultatifs</div>
              </div>
            </div>
            {unchecked.length > 0 && !showAllChecks && (
              <div style={{ fontSize: 12.5 }}>
                <div style={{ color: "var(--muted)", marginBottom: 3 }}>Non cochés :</div>
                {unchecked.map((i) => <div key={i.id}>☐ {i.label}{i.isBlocking ? " (obligatoire)" : ""}</div>)}
              </div>
            )}
            {showAllChecks && (
              <div style={{ fontSize: 12.5, display: "flex", flexDirection: "column", gap: 3 }}>
                {items.map((i) => (
                  <div key={i.id} style={{ display: "flex", gap: 6 }}>
                    <span aria-hidden="true">{done(i) ? "✅" : "☐"}</span>
                    <span style={{ flex: 1 }}>{i.label}</span>
                    <span style={{ color: "var(--muted)", fontSize: 11 }}>{i.isBlocking ? "obligatoire" : "facultatif"}</span>
                  </div>
                ))}
              </div>
            )}
            {items.length > 0 && (
              <button type="button" onClick={() => setShowAllChecks((v) => !v)} style={{ alignSelf: "flex-start", background: "none", border: "none", padding: "6px 0", minHeight: 36, fontSize: 12.5, fontWeight: 600, color: "#0B0B0C", textDecoration: "underline", cursor: "pointer" }}>
                {showAllChecks ? "Masquer le détail ▴" : `Voir les ${items.length} points ▾`}
              </button>
            )}
          </div>

          <div style={card}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
              <span style={{ fontSize: 14, fontWeight: 700 }}>3 · Scan signé par l'auteur</span>
              <span style={pill(viewed.has("scan") ? "ok" : "todo")}>{hasScan ? (viewed.has("scan") ? "Consulté ✓" : "À ouvrir") : "Absent"}</span>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <div style={{ flex: 1, fontSize: 13 }}>{hasScan ? "Bon à tirer signé de la main de l'auteur" : "Aucun scan déposé — le BAT ne devrait pas être signé sans lui."}</div>
              {hasScan && bat && (
                <button type="button" style={openBtn} onClick={() => open("scan", batSignedScanUrl(bat.id), "BAT signé par l'auteur (bon à tirer)")}>Ouvrir</button>
              )}
            </div>
          </div>
        </div>
      </div>

      {viewer && <ScanViewerModal url={viewer.url} title={viewer.title} onClose={() => setViewer(null)} />}
    </div>
  );
}
