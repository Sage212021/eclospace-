import { Prisma } from "@prisma/client";
import { prisma } from "./prisma.js";

// Numérotation officielle du module Courrier (docs/07_Module_Courrier.md).
// Même mécanisme atomique que les factures/reçus : un compteur par (série, année),
// incrémenté par un seul INSERT … ON CONFLICT … +1. Deux dépôts simultanés ne
// peuvent JAMAIS produire le même numéro (critère de recette n°6), et un numéro
// n'est jamais réattribué. Nouvelle séquence à chaque exercice.
//
// Séries :
//   ARR  → courrier arrivé    : ARR-AAAA-XXXX
//   DEP  → courrier départ    : DEP-AAAA-XXXX
//   INT  → courrier interne   : INT-AAAA-XXXX
//   DOS  → dossier de corresp. : DOS-AAAA-XXXX
export type CourrierSerie = "ARR" | "DEP" | "INT" | "DOS";

type SqlClient = Pick<typeof prisma, "$queryRaw"> | Prisma.TransactionClient;

// Longueur de la partie séquentielle. Les courriers restent sur 4 chiffres
// (ARR-2026-0001), les dossiers aussi. Débordement géré naturellement (le padStart
// n'ampute jamais : au-delà de 9999, le numéro s'allonge sans collision).
const PAD = 4;

export async function nextCourrierNumber(serie: CourrierSerie, client: SqlClient = prisma): Promise<string> {
  const annee = new Date().getFullYear();
  const rows = await client.$queryRaw<{ last_value: number }[]>`
    INSERT INTO courrier_number_counters (serie, annee, last_value)
    VALUES (${serie}, ${annee}, 1)
    ON CONFLICT (serie, annee) DO UPDATE SET last_value = courrier_number_counters.last_value + 1
    RETURNING last_value
  `;
  const sequence = rows[0].last_value;
  return `${serie}-${annee}-${String(sequence).padStart(PAD, "0")}`;
}

// Série attendue selon le sens du courrier (arrivée/départ/interne).
export function serieForSens(sens: "arrivee" | "depart" | "interne"): CourrierSerie {
  return sens === "arrivee" ? "ARR" : sens === "depart" ? "DEP" : "INT";
}
