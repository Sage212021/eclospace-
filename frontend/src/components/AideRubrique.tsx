import { useEffect, useState } from "react";
import { AIDE_RUBRIQUES } from "../lib/aideRubriques";

// Bouton « Aide » réutilisable (rouge, icône « ? »), présent dans l'en-tête
// d'une rubrique. Au clic, ouvre un panneau latéral sur ordinateur et une
// feuille plein écran sur mobile, avec le mode d'emploi de la rubrique. Le
// contenu vient de lib/aideRubriques.ts : pour l'ajouter ailleurs, il suffit
// de poser <AideRubrique module="..." /> et d'ajouter l'entrée correspondante.
const ROUGE = "#B23A2E";

export function AideRubrique({ module }: { module: string }) {
  const [open, setOpen] = useState(false);
  const contenu = AIDE_RUBRIQUES[module];

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  if (!contenu) return null;

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label="Aide"
        style={{ display: "inline-flex", alignItems: "center", gap: 6, background: ROUGE, color: "#fff", border: "none", borderRadius: 9, padding: "8px 14px", fontSize: 14, fontWeight: 700, cursor: "pointer" }}
      >
        <span aria-hidden="true" style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", width: 18, height: 18, borderRadius: "50%", border: "2px solid #fff", fontSize: 12, lineHeight: 1 }}>?</span>
        Aide
      </button>

      {open && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={contenu.titre}
          onClick={() => setOpen(false)}
          style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.45)", zIndex: 1000, display: "flex", justifyContent: "flex-end" }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{ background: "var(--card, #fff)", color: "var(--ink, #0B0B0C)", width: "min(440px, 100%)", height: "100%", overflowY: "auto", boxShadow: "-10px 0 40px rgba(0,0,0,.18)", display: "flex", flexDirection: "column" }}
          >
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, padding: "14px 18px", borderBottom: "1px solid var(--line, #E7E2D4)", position: "sticky", top: 0, background: "var(--card, #fff)" }}>
              <strong style={{ fontFamily: "var(--font-title, Georgia), serif", fontSize: 17 }}>{contenu.titre}</strong>
              <button type="button" onClick={() => setOpen(false)} style={{ border: "1px solid var(--line, #E7E2D4)", background: "var(--card, #fff)", color: "var(--ink, #0B0B0C)", borderRadius: 8, padding: "6px 12px", fontSize: 14, fontWeight: 600, cursor: "pointer" }}>Fermer</button>
            </div>
            <div style={{ padding: 18 }}>
              {contenu.intro && <p style={{ marginTop: 0, color: "var(--muted, #5F5A4E)", fontSize: 14 }}>{contenu.intro}</p>}
              {contenu.blocs.map((b, i) => (
                <div key={i} style={{ marginBottom: 16 }}>
                  <div style={{ fontWeight: 700, marginBottom: 6, paddingBottom: 4, borderBottom: "2px solid #D9B21A", display: "inline-block" }}>{b.titre}</div>
                  <ol style={{ margin: "6px 0 0", paddingLeft: 20, fontSize: 14, display: "grid", gap: 5 }}>
                    {b.etapes.map((e, j) => <li key={j}>{e}</li>)}
                  </ol>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
