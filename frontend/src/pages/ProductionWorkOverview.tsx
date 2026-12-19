import { useEffect, useState } from "react";
import { getProductionWorkOverview, type ProductionWorkOverviewPerson } from "../api/client";
import { MyProductionWork } from "./MyProductionWork";

// « Travaux de production — par infographe » (D-138) : vue de SUPERVISION réservée
// à la Direction générale. Le DG n'exécute pas la production — son tableau
// personnel serait vide. Ici il voit la charge RÉELLE de chaque infographe /
// maquettiste (mêmes colonnes En attente / En cours / Livrés, détail par étape),
// en LECTURE SEULE. Pour agir, il passe par « Mes validations de production »
// (Pilotage). On réutilise le composant `MyProductionWork` une fois par personne.
export function ProductionWorkOverview() {
  const [people, setPeople] = useState<ProductionWorkOverviewPerson[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    getProductionWorkOverview()
      .then((r) => setPeople(r.people))
      .catch((e) => setError(e instanceof Error ? e.message : "Chargement impossible."));
  }, []);

  return (
    <section>
      <h2 style={{ fontFamily: "var(--font-title)", fontSize: 22, margin: "0 0 6px" }}>Travaux de production — par infographe</h2>
      <p style={{ fontSize: 13.5, color: "var(--muted)", margin: "0 0 14px", lineHeight: 1.5 }}>
        Supervision (lecture seule) : la charge de production de chaque infographe / maquettiste, étape par étape.
        Pour valider un ouvrage (BAT Final, contractualisation…), utilisez « Mes validations de production » dans le pôle Pilotage.
      </p>
      {error && <div style={{ fontSize: 13, color: "var(--alert, #B23A2E)", marginBottom: 10 }}>{error}</div>}
      {!people && !error && <div style={{ fontSize: 13, color: "var(--muted)" }}>Chargement…</div>}
      {people && people.length === 0 && (
        <div style={{ fontSize: 13, color: "var(--muted)" }}>Aucun infographe / maquettiste actif pour l'instant.</div>
      )}
      <div style={{ display: "grid", gap: 20 }}>
        {people?.map((p) => (
          <MyProductionWork
            key={p.id}
            title={`👤 ${p.name}`}
            intro={`Charge de production de ${p.name}, étape par étape.`}
            emptyText={`Aucun travail de production en cours ou livré pour ${p.name}.`}
            canOpen={false}
            fetcher={async () => p.items}
            onOpenManuscript={() => {}}
            onOpenIntegration={() => {}}
          />
        ))}
      </div>
    </section>
  );
}
