import { useEffect, useMemo, useState } from "react";
import { getCatalogue, type CatalogueItem } from "../api/client";
import { printCatalogueCollectionForm } from "../lib/print";

// Éléments à FOURNIR pour compléter la légende / les informations conformes d'un
// ouvrage (ordre identique dans le CSV et le formulaire imprimé).
const LEGEND_FIELDS = [
  "Résumé (français)",
  "Résumé (anglais)",
  "Collection",
  "Genre / catégorie",
  "Nombre de pages",
  "ISBN officiel",
  "Nom d'auteur en couverture (si pseudonyme)",
  "Prix public (FCFA)",
  "Observations",
];

// Liste de travail « légendes / informations manquantes » (demande opérateur) :
// recense les ouvrages du catalogue qui ONT une couverture mais n'ont PAS encore
// de légende / informations conformes installées (comme la dernière mise à jour :
// résumé bilingue, collection, genre, pages, ISBN, auteur d'affichage). Groupés par
// catégorie, exportables en CSV. Lecture seule : ne modifie rien.

function toCsv(rows: string[][]): string {
  const esc = (v: string) => `"${(v ?? "").replace(/"/g, '""')}"`;
  const body = rows.map((r) => r.map(esc).join(";")).join("\r\n");
  return `﻿${body}`; // BOM : les accents s'affichent correctement dans Excel.
}

function download(name: string, content: string) {
  const blob = new Blob([content], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

export function MissingLegendsWorklist({ reloadToken }: { reloadToken?: number }) {
  const [items, setItems] = useState<CatalogueItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    getCatalogue({})
      .then((r) => { if (alive) setItems(r.items); })
      .catch(() => { if (alive) setItems([]); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [reloadToken]);

  // Ont une couverture MAIS pas encore de légende / informations conformes.
  const missing = useMemo(() => items.filter((i) => i.hasCover && !i.hasLegend), [items]);

  // Regroupe par catégorie (genre), « Sans catégorie » en dernier.
  const byCategory = useMemo(() => {
    const map = new Map<string, CatalogueItem[]>();
    for (const it of missing) {
      const key = it.genre?.label ?? "Sans catégorie";
      const arr = map.get(key) ?? [];
      arr.push(it);
      map.set(key, arr);
    }
    return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [missing]);

  // CSV « à compléter » : identité pré-remplie + une colonne VIDE par élément à
  // fournir. À envoyer à un tiers (Excel) qui remplit puis renvoie le fichier.
  function exportCsv() {
    const rows: string[][] = [["Titre", "Auteur(s)", "Catégorie", "Référence", "ISBN actuel", ...LEGEND_FIELDS.map((f) => `${f} (à remplir)`)]];
    for (const [cat, list] of byCategory) {
      for (const it of list) rows.push([it.title, it.authors.join(", "), cat, it.reference, it.isbn ?? "", ...LEGEND_FIELDS.map(() => "")]);
    }
    download(`legendes-a-completer-${new Date().toISOString().slice(0, 10)}.csv`, toCsv(rows));
  }

  function printForm() {
    printCatalogueCollectionForm(
      "Catalogue — informations à compléter (légendes)",
      "Pour chaque ouvrage ci-dessous (couverture déjà disponible), merci de fournir les éléments manquants, puis de retourner ce document.",
      byCategory.map(([category, list]) => ({
        category,
        items: list.map((it) => ({ title: it.title, authors: it.authors.join(", "), reference: it.reference, isbn: it.isbn, year: it.year })),
      })),
      LEGEND_FIELDS,
    );
  }

  if (loading) return null;

  return (
    <div style={{ border: "1px solid var(--line)", borderRadius: 10, background: "var(--card)", padding: 12, marginBottom: 12 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <div style={{ fontSize: 13.5, fontWeight: 700 }}>
          📝 Couverture OK, légende manquante <span style={{ color: missing.length ? "var(--eclosion-retard, #C4661F)" : "var(--positive, #2F7D4A)", fontWeight: 700 }}>({missing.length})</span>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          {missing.length > 0 && <button onClick={printForm} style={{ background: "#fff", border: "1px solid var(--line)", borderRadius: 8, padding: "6px 12px", fontSize: 12.5, cursor: "pointer" }}>📋 Fiche à compléter (impression / PDF)</button>}
          {missing.length > 0 && <button onClick={exportCsv} style={{ background: "var(--eclosion, #D9B21A)", color: "#0B0B0C", border: "none", borderRadius: 8, padding: "6px 13px", fontWeight: 700, fontSize: 12.5, cursor: "pointer" }}>⬇ Télécharger à compléter (Excel/CSV)</button>}
          <button onClick={() => setOpen((v) => !v)} style={{ background: "#fff", border: "1px solid var(--line)", borderRadius: 8, padding: "6px 12px", fontSize: 12.5, cursor: "pointer" }}>{open ? "Masquer ▴" : "Voir la liste ▾"}</button>
        </div>
      </div>
      <p style={{ color: "var(--muted)", fontSize: 11.5, margin: "6px 0 0", lineHeight: 1.45 }}>
        Ouvrages qui ont déjà une couverture mais pour lesquels la légende / les informations conformes (résumé bilingue, collection, genre, pages, ISBN, auteur d'affichage) ne sont pas encore renseignées. À compléter sur la fiche de chaque ouvrage.
      </p>
      {missing.length === 0 && <p style={{ color: "var(--positive, #2F7D4A)", fontSize: 12.5, margin: "8px 0 0" }}>Toutes les fiches avec couverture ont leur légende. 🎉</p>}
      {open && missing.length > 0 && (
        <div style={{ marginTop: 10, display: "grid", gap: 10 }}>
          {byCategory.map(([cat, list]) => (
            <div key={cat}>
              <div style={{ fontSize: 12.5, fontWeight: 700, marginBottom: 4 }}>{cat} <span style={{ color: "var(--muted)", fontWeight: 600 }}>({list.length})</span></div>
              <div style={{ display: "grid", gap: 3 }}>
                {list.map((it) => (
                  <div key={it.id} style={{ fontSize: 12.5, display: "flex", gap: 8, justifyContent: "space-between", borderBottom: "1px solid var(--line)", padding: "3px 0" }}>
                    <span>{it.title}{it.authors.length ? <span style={{ color: "var(--muted)" }}> — {it.authors.join(", ")}</span> : null}</span>
                    <span style={{ color: "var(--muted)", fontFamily: "var(--font-mono)", fontSize: 11, flexShrink: 0 }}>{it.reference}</span>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
