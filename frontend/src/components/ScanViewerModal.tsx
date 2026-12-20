import { useEffect, useRef, useState } from "react";
import { Modal } from "./Modal";

// Visualiseur de document INTÉGRÉ (lightbox) — ouvre un scan / PDF DANS l'app,
// sans quitter la page. Remplace le lien `target="_blank"` qui, sur téléphone
// (application installée), remplaçait l'affichage de l'app par le fichier brut et
// rechargeait tout au retour. Ici : voile + panneau de l'app, image zoomable
// (boutons + / − / Ajuster), PDF en aperçu intégré, et « Télécharger » / « Fermer ».
// Le fichier est chargé avec la session (cookies) puis affiché localement (blob).
export function ScanViewerModal({ url, title, onClose }: { url: string; title: string; onClose: () => void }) {
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [kind, setKind] = useState<"image" | "pdf" | "other" | null>(null);
  const [fileName, setFileName] = useState("document");
  const [error, setError] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const createdUrl = useRef<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(url, { credentials: "include", cache: "no-store" });
        if (!res.ok) throw new Error(`Chargement impossible (${res.status}).`);
        const blob = await res.blob();
        if (cancelled) return;
        const type = blob.type || "";
        const cd = res.headers.get("content-disposition") || "";
        const m = /filename\*?=(?:UTF-8''|")?([^";]+)/i.exec(cd);
        if (m) { try { setFileName(decodeURIComponent(m[1])); } catch { setFileName(m[1]); } }
        const objUrl = URL.createObjectURL(blob);
        createdUrl.current = objUrl;
        setBlobUrl(objUrl);
        setKind(type.startsWith("image/") ? "image" : type.includes("pdf") ? "pdf" : "other");
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : "Chargement impossible.");
      }
    })();
    return () => { cancelled = true; if (createdUrl.current) URL.revokeObjectURL(createdUrl.current); };
  }, [url]);

  const footer = (
    <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", width: "100%" }}>
      {kind === "image" && blobUrl && (
        <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
          <button type="button" onClick={() => setZoom((z) => Math.max(0.25, +(z - 0.25).toFixed(2)))} style={btn} aria-label="Dézoomer">−</button>
          <span style={{ fontSize: 12, minWidth: 46, textAlign: "center", fontFamily: "var(--font-mono, monospace)" }}>{Math.round(zoom * 100)}%</span>
          <button type="button" onClick={() => setZoom((z) => Math.min(5, +(z + 0.25).toFixed(2)))} style={btn} aria-label="Zoomer">+</button>
          <button type="button" onClick={() => setZoom(1)} style={btn}>Ajuster</button>
        </div>
      )}
      {blobUrl && <a href={blobUrl} download={fileName} style={{ ...btn, textDecoration: "none", color: "var(--eclosion-dark, #9a7a12)", fontWeight: 600 }}>⬇️ Télécharger</a>}
      <button type="button" onClick={onClose} style={{ ...btn, marginLeft: "auto", background: "var(--eclosion)", color: "#0B0B0C", border: "none", fontWeight: 700 }}>Fermer</button>
    </div>
  );

  return (
    <Modal title={title} onClose={onClose} wide footer={footer}>
      {error && <div style={{ color: "var(--alert, #B23A2E)", fontSize: 13 }}>{error}</div>}
      {!error && !blobUrl && <div style={{ fontSize: 13, color: "var(--muted)" }}>Chargement du document…</div>}
      {blobUrl && kind === "image" && (
        <div style={{ overflow: "auto", maxHeight: "72vh", textAlign: "center", background: "#111", borderRadius: 8, padding: 6 }}>
          <img src={blobUrl} alt={title} style={{ width: `${zoom * 100}%`, maxWidth: zoom <= 1 ? "100%" : "none", display: "inline-block", verticalAlign: "middle" }} />
        </div>
      )}
      {blobUrl && kind === "pdf" && (
        <div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center", marginBottom: 8 }}>
            <button type="button" onClick={() => blobUrl && window.open(blobUrl, "_blank", "noopener")} style={{ ...btn, background: "var(--or, #D9B21A)", borderColor: "var(--or, #D9B21A)", color: "#0B0B0C", fontWeight: 600 }}>
              Ouvrir le document en plein écran
            </button>
            <span style={{ fontSize: 12, color: "var(--muted)" }}>Si l'aperçu ci-dessous ne s'affiche pas (surtout sur téléphone), touchez ce bouton.</span>
          </div>
          <iframe title={title} src={blobUrl} style={{ width: "100%", height: "66vh", border: "1px solid var(--line)", borderRadius: 8, background: "#fff" }} />
        </div>
      )}
      {blobUrl && kind === "other" && (
        <div style={{ textAlign: "center", padding: "24px 12px" }}>
          <div style={{ fontSize: 13, color: "var(--muted)", marginBottom: 12 }}>Ce type de fichier ne s'affiche pas en aperçu intégré.</div>
          <button type="button" onClick={() => blobUrl && window.open(blobUrl, "_blank", "noopener")} style={{ ...btn, background: "var(--or, #D9B21A)", borderColor: "var(--or, #D9B21A)", color: "#0B0B0C", fontWeight: 600 }}>
            Ouvrir le document en plein écran
          </button>
          <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 10 }}>ou utilisez « Télécharger » ci-dessous.</div>
        </div>
      )}
    </Modal>
  );
}

const btn: React.CSSProperties = { background: "#fff", border: "1px solid var(--line)", borderRadius: 6, padding: "5px 11px", fontSize: 12.5, cursor: "pointer" };
