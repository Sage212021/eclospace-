import type { Prisma } from "@prisma/client";
import { prisma } from "./prisma.js";
import { writeAuditLog } from "./audit.js";

// ════════════════════════════════════════════════════════════════════════════
// PARAMÈTRES DE GOUVERNANCE DU COURRIER (Lot 2, docs/07 §9).
// Délais, seuils d'alerte, règles d'escalade, durées de conservation, ET circuits
// de validation/signature configurables. Le code FOURNIT des valeurs par défaut
// RAISONNABLES mais ne les impose pas : la DG les ajuste (V2 §22). Stockés dans la
// table générique `Setting` (clé/valeur JSON), modifiables par courrier:administration.
// ════════════════════════════════════════════════════════════════════════════

const GOV_KEY = "courrier_governance";
const CIRCUITS_KEY = "courrier_validation_circuits";

export interface CourrierGovernance {
  // Jours avant échéance déclenchant un rappel préventif (ex. [3, 1] = J-3 et J-1).
  seuilsAlerteJours: number[];
  // Retard : on relance le responsable tous les N jours tant que ce n'est pas fourni.
  relanceRetardTousLesJours: number;
  // Retard dépassant ce nombre de jours → escalade à la Direction générale.
  escaladeApresJours: number;
  // Départ expédié sans preuve de décharge depuis N jours → relance « décharge attendue ».
  dechargeAttendueApresJours: number;
  // Relance « décharge » répétée tous les N jours.
  dechargeRelanceTousLesJours: number;
  // Durées de conservation INDICATIVES par sens (jours) — à confirmer par la DG.
  conservationJoursParSens: { arrivee: number; depart: number; interne: number };
}

export const DEFAULT_GOVERNANCE: CourrierGovernance = {
  seuilsAlerteJours: [3, 1],
  relanceRetardTousLesJours: 2,
  escaladeApresJours: 5,
  dechargeAttendueApresJours: 7,
  dechargeRelanceTousLesJours: 3,
  conservationJoursParSens: { arrivee: 1825, depart: 1825, interne: 1095 }, // 5 ans / 5 ans / 3 ans (indicatif)
};

export async function getCourrierGovernance(): Promise<CourrierGovernance> {
  const row = await prisma.setting.findUnique({ where: { key: GOV_KEY } });
  if (!row || typeof row.value !== "object" || row.value === null) return DEFAULT_GOVERNANCE;
  const v = row.value as Partial<CourrierGovernance>;
  return {
    seuilsAlerteJours: Array.isArray(v.seuilsAlerteJours) && v.seuilsAlerteJours.length ? v.seuilsAlerteJours.map(Number).filter((n) => n > 0) : DEFAULT_GOVERNANCE.seuilsAlerteJours,
    relanceRetardTousLesJours: posInt(v.relanceRetardTousLesJours, DEFAULT_GOVERNANCE.relanceRetardTousLesJours),
    escaladeApresJours: posInt(v.escaladeApresJours, DEFAULT_GOVERNANCE.escaladeApresJours),
    dechargeAttendueApresJours: posInt(v.dechargeAttendueApresJours, DEFAULT_GOVERNANCE.dechargeAttendueApresJours),
    dechargeRelanceTousLesJours: posInt(v.dechargeRelanceTousLesJours, DEFAULT_GOVERNANCE.dechargeRelanceTousLesJours),
    conservationJoursParSens: {
      arrivee: posInt(v.conservationJoursParSens?.arrivee, DEFAULT_GOVERNANCE.conservationJoursParSens.arrivee),
      depart: posInt(v.conservationJoursParSens?.depart, DEFAULT_GOVERNANCE.conservationJoursParSens.depart),
      interne: posInt(v.conservationJoursParSens?.interne, DEFAULT_GOVERNANCE.conservationJoursParSens.interne),
    },
  };
}

export type CourrierGovernancePatch = Partial<Omit<CourrierGovernance, "conservationJoursParSens">> & {
  conservationJoursParSens?: Partial<CourrierGovernance["conservationJoursParSens"]>;
};
export async function setCourrierGovernance(patch: CourrierGovernancePatch, actor: { id: string; ip?: string | null }): Promise<CourrierGovernance> {
  const current = await getCourrierGovernance();
  const next: CourrierGovernance = { ...current, ...patch, conservationJoursParSens: { ...current.conservationJoursParSens, ...(patch.conservationJoursParSens ?? {}) } };
  await prisma.setting.upsert({ where: { key: GOV_KEY }, update: { value: next as unknown as Prisma.InputJsonValue, updatedBy: actor.id }, create: { key: GOV_KEY, value: next as unknown as Prisma.InputJsonValue, updatedBy: actor.id } });
  await writeAuditLog({ userId: actor.id, action: "update", entityType: "courrier_governance", entityId: GOV_KEY, newValues: next as unknown as Prisma.InputJsonValue, ipAddress: actor.ip ?? null });
  return next;
}

// ─── Circuits de validation / signature configurables (docs/07 §4, §9) ────────
export interface ValidationStep {
  etape: string; // libellé exact attendu (doit matcher l'étape d'une validation)
  signataire?: boolean; // vraie signature requise (sinon simple validation)
}
// Par SENS (départ / interne) puis par niveau de confidentialité : la liste des
// étapes à approuver AVANT de pouvoir passer « prêt à expédier ».
export type CircuitBySens = { normal: ValidationStep[]; confidentiel: ValidationStep[]; secret: ValidationStep[] };
export interface CourrierCircuits {
  depart: CircuitBySens;
  interne: CircuitBySens;
}

// Valeurs par défaut PRUDENTES (pas de « DG obligatoire partout », V2 §4) : un
// départ normal = une validation ; confidentiel/secret = validation + signature DG.
export const DEFAULT_CIRCUITS: CourrierCircuits = {
  depart: {
    normal: [{ etape: "Validation" }],
    confidentiel: [{ etape: "Validation" }, { etape: "Signature DG", signataire: true }],
    secret: [{ etape: "Validation DG" }, { etape: "Signature DG", signataire: true }],
  },
  interne: {
    normal: [],
    confidentiel: [{ etape: "Validation" }],
    secret: [{ etape: "Validation DG" }],
  },
};

// Circuit ACTIF par défaut : AUCUNE validation imposée (V2 §9 « le code prépare,
// n'invente pas de valeur définitive »). Tant que la DG n'a pas configuré de
// circuit, rien ne bloque l'expédition — le comportement du socle (Lot 1) est
// préservé. DEFAULT_CIRCUITS reste un MODÈLE suggéré, proposé à l'écran.
export const EMPTY_CIRCUITS: CourrierCircuits = {
  depart: { normal: [], confidentiel: [], secret: [] },
  interne: { normal: [], confidentiel: [], secret: [] },
};

export async function getCourrierCircuits(): Promise<CourrierCircuits> {
  const row = await prisma.setting.findUnique({ where: { key: CIRCUITS_KEY } });
  if (!row || typeof row.value !== "object" || row.value === null) return EMPTY_CIRCUITS;
  const v = row.value as Partial<CourrierCircuits>;
  const sens = (c: Partial<CircuitBySens> | undefined, def: CircuitBySens): CircuitBySens => ({
    normal: steps(c?.normal, def.normal),
    confidentiel: steps(c?.confidentiel, def.confidentiel),
    secret: steps(c?.secret, def.secret),
  });
  return { depart: sens(v.depart, EMPTY_CIRCUITS.depart), interne: sens(v.interne, EMPTY_CIRCUITS.interne) };
}

export async function setCourrierCircuits(value: CourrierCircuits, actor: { id: string; ip?: string | null }): Promise<CourrierCircuits> {
  const clean: CourrierCircuits = {
    depart: { normal: steps(value.depart?.normal, []), confidentiel: steps(value.depart?.confidentiel, []), secret: steps(value.depart?.secret, []) },
    interne: { normal: steps(value.interne?.normal, []), confidentiel: steps(value.interne?.confidentiel, []), secret: steps(value.interne?.secret, []) },
  };
  await prisma.setting.upsert({ where: { key: CIRCUITS_KEY }, update: { value: clean as unknown as Prisma.InputJsonValue, updatedBy: actor.id }, create: { key: CIRCUITS_KEY, value: clean as unknown as Prisma.InputJsonValue, updatedBy: actor.id } });
  await writeAuditLog({ userId: actor.id, action: "update", entityType: "courrier_validation_circuits", entityId: CIRCUITS_KEY, newValues: clean as unknown as Prisma.InputJsonValue, ipAddress: actor.ip ?? null });
  return clean;
}

// Étapes de validation requises pour un courrier donné (selon sens + confidentialité).
export function requiredStepsFor(circuits: CourrierCircuits, sens: string, confidentialite: string): ValidationStep[] {
  if (sens !== "depart" && sens !== "interne") return [];
  const bySens = sens === "depart" ? circuits.depart : circuits.interne;
  const level = confidentialite === "secret" ? bySens.secret : confidentialite === "confidentiel" ? bySens.confidentiel : bySens.normal;
  return level;
}

function posInt(v: unknown, def: number): number {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : def;
}
function steps(v: unknown, def: ValidationStep[]): ValidationStep[] {
  if (!Array.isArray(v)) return def;
  return v
    .map((s): ValidationStep | null => (s && typeof s === "object" && typeof (s as ValidationStep).etape === "string" ? { etape: String((s as ValidationStep).etape).slice(0, 100), signataire: Boolean((s as ValidationStep).signataire) } : null))
    .filter((s): s is ValidationStep => s !== null);
}
