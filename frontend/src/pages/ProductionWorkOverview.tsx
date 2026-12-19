import { useEffect, useState } from "react";
import { getProductionWorkOverview, type ProductionWorkOverviewPerson } from "../api/client";
import { MyProductionWork } from "./MyProductionWork";

// « Travaux de production — par infographe » (D-138, repliable D-139) : vue de
// SUPERVISION réservée à la Direction générale. Le DG voit la LISTE des infographes
// / maquettistes (repliée par défaut) ; il déplie un nom pour voir le détail de sa
// charge. Lecture seule. Pour agir, il passe par « Mes validations de production ».

const COURS = "var(--eclosion-dark, #9a7a12)", ATTENTE = "#B87400", LIVRE = "#2F7D4A";

export function ProductionWorkOverview() {
  const [people, setPeople] = useState<ProductionWorkOverviewPerson[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);

  useEffect(() => {
    getProductionWorkOverview()
      .then((r) => setPeople(r.people))
      .catch((e) => setError(e instanceof Error ? e.message : "Chargement impossible."));
  }, []);

  // Petit récapitulatif par personne (visible même replié) : à traiter / en cours / livrés.
  const summarize = (items: ProductionWorkOverviewPerson["items"]) => {
    let attente = 0, cours = 0, livre = 0;
    for (const it of items) {
      if (it.bucket === "termine") livre += 1;
      else if (it.bucket === "en_cours") cours += 1;
      else attente += 1;
    }
    return { attente, cours, livre, total: items.length };
  };

  return (
    <section>
      <h2 style={{ fontFamily: "var(--font-title)", fontSize: 22, margin: "0 0 6px" }}>Travaux de production — par infographe</h2>
      <p style={{ fontSize: 13.5, color: "var(--muted)", margin: "0 0 14px", lineHeight: 1.5 }}>
        Supervision (lecture seule) : touchez un nom pour voir sa charge de production, étape par étape.
        Pour valider un ouvrage (BAT Final, contractualisation…), utilisez « Mes validations de production » dans le pôle Pilotage.
      </p>
      {error && <div style={{ fontSize: 13, color: "var(--alert, #B23A2E)", marginBottom: 10 }}>{error}</div>}
      {!people && !error && <div style={{ fontSize: 13, color: "var(--muted)" }}>Chargement…</div>}
      {people && people.length === 0 && (
        <div style={{ fontSize: 13, color: "var(--muted)" }}>Aucun infographe / maquettiste actif pour l'instant.</div>
      )}

      <div style={{ display: "grid", gap: 10 }}>
        {people?.map((p) => {
          const open = openId === p.id;
          const s = summarize(p.items);
          return (
            <div key={p.id} style={{ border: "1px solid var(--line)", borderRadius: 10, background: "#fff", overflow: "hidden" }}>
              <button
                type="button"
                onClick={() => setOpenId(open ? null : p.id)}
                aria-expanded={open}
                style={{ width: "100%", textAlign: "left", background: open ? "var(--eclosion-soft)" : "#fff", border: "none", padding: "12px 14px", cursor: "pointer", display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}
              >
                <span aria-hidden style={{ color: "var(--muted)", display: "inline-block", transform: open ? "rotate(90deg)" : "none", transition: "transform .15s" }}>▸</span>
                <span aria-hidden>👤</span>
                <span style={{ fontWeight: 700, fontSize: 15 }}>{p.name}</span>
                <span style={{ marginLeft: "auto", display: "inline-flex", gap: 10, fontSize: 12, fontWeight: 700 }}>
                  {s.total === 0 ? (
                    <span style={{ color: "var(--muted)", fontWeight: 600 }}>aucun travail</span>
                  ) : (
                    <>
                      {s.attente > 0 && <span style={{ color: ATTENTE }}>{s.attente} en attente</span>}
                      {s.cours > 0 && <span style={{ color: COURS }}>{s.cours} en cours</span>}
                      {s.livre > 0 && <span style={{ color: LIVRE }}>{s.livre} livrés</span>}
                    </>
                  )}
                </span>
              </button>
              {open && (
                <div style={{ padding: "0 12px 12px" }}>
                  <MyProductionWork
                    hideHeader
                    emptyText={`Aucun travail de production en cours ou livré pour ${p.name}.`}
                    canOpen={false}
                    fetcher={async () => p.items}
                    onOpenManuscript={() => {}}
                    onOpenIntegration={() => {}}
                  />
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
