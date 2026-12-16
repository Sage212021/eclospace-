import type { Prisma } from "@prisma/client";
import { prisma } from "./prisma.js";
import type { EffectiveUser } from "./permissions.js";

// Contrôle de confidentialité du module Courrier — appliqué CÔTÉ SERVEUR sur
// chaque donnée, pièce et notification (jamais un simple masquage d'écran —
// critères de recette n°4, 5, 13). docs/07_Module_Courrier.md §3.
//
// Trois niveaux : normal / confidentiel / secret.
//   • normal       : visible dans le périmètre (créateur, service émetteur,
//                    affectés) + bureau d'ordre + DG.
//   • confidentiel : créateur, affectés (personne OU direction), bureau d'ordre, DG.
//   • secret       : créateur, personnes nommément affectées, DG uniquement
//                    (ni la direction entière, ni le bureau d'ordre, sauf DG).

// Direction générale : accès complet, y compris au contenu « Secret ». Dans cet
// ERP, ADMIN_GENERAL est le super-administrateur ; il partage ce niveau avec
// DIR_GENERAL (la nuance V2 « admin technique = métadonnées seules » est reportée).
export const COURRIER_DG_ROLES = ["DIR_GENERAL", "ADMIN_GENERAL"];
// Bureau d'ordre (GUICHET UNIQUE) : voit tous les courriers (métadonnées au
// minimum) et instruit tout le circuit. Décision opérateur (16/12/2026, D-127) :
// le guichet unique est tenu par la RH (Responsable RH), PLUS par le Secrétariat
// éditorial. La DG conserve l'accès complet.
export const COURRIER_BUREAU_ROLES = ["RESP_RH", "DIR_GENERAL", "ADMIN_GENERAL"];

export interface CourrierCtx {
  userId: string;
  roles: string[];
  departmentId: string | null;
  isDG: boolean;
  isBureau: boolean;
  canValidate: boolean; // courrier:validation (attribuer un numéro, affecter, valider)
  canAdmin: boolean; // courrier:administration (registre, exports)
}

// Construit le contexte d'accès d'un utilisateur : son département (fiche
// employé) + ses capacités déduites des rôles/permissions.
export async function buildCourrierCtx(user: EffectiveUser): Promise<CourrierCtx> {
  const row = await prisma.user.findUnique({
    where: { id: user.id },
    select: { employee: { select: { departmentId: true } } },
  });
  const roles = user.roles;
  return {
    userId: user.id,
    roles,
    departmentId: row?.employee?.departmentId ?? null,
    isDG: roles.some((r) => COURRIER_DG_ROLES.includes(r)),
    isBureau: roles.some((r) => COURRIER_BUREAU_ROLES.includes(r)),
    canValidate: user.permissions.has("courrier:validation"),
    canAdmin: user.permissions.has("courrier:administration"),
  };
}

// Vue minimale d'un courrier suffisante aux décisions d'accès (sans charger le
// contenu). On passe les affectations déjà chargées pour éviter des requêtes.
export interface CourrierAccessView {
  createdBy: string | null;
  serviceEmetteurId: string | null;
  confidentialite: "normal" | "confidentiel" | "secret";
  affectations: { userId: string | null; directionId: string | null }[];
}

// Le courrier entre-t-il dans le périmètre de l'utilisateur ? (créateur, service
// émetteur, destinataire nommé, direction destinataire — ou bureau/DG qui voient tout).
export function inScope(c: CourrierAccessView, ctx: CourrierCtx): boolean {
  if (ctx.isDG || ctx.isBureau) return true;
  if (c.createdBy && c.createdBy === ctx.userId) return true;
  if (c.serviceEmetteurId && c.serviceEmetteurId === ctx.departmentId) return true;
  if (c.affectations.some((a) => a.userId && a.userId === ctx.userId)) return true;
  if (ctx.departmentId && c.affectations.some((a) => a.directionId && a.directionId === ctx.departmentId)) return true;
  return false;
}

// L'utilisateur peut-il voir le CONTENU (objet, correspondant, pièces) du courrier ?
// (Au-delà des simples métadonnées de registre.)
export function canViewContent(c: CourrierAccessView, ctx: CourrierCtx): boolean {
  if (ctx.isDG) return true; // la DG voit tout, Secret compris
  if (c.confidentialite === "secret") {
    // Secret : créateur ou personne nommément affectée uniquement (ni la
    // direction entière, ni le bureau d'ordre non habilité).
    if (c.createdBy && c.createdBy === ctx.userId) return true;
    return c.affectations.some((a) => a.userId && a.userId === ctx.userId);
  }
  if (c.confidentialite === "confidentiel") {
    if (ctx.isBureau) return true;
    return inScope(c, ctx);
  }
  // normal
  return inScope(c, ctx);
}

// Filtre Prisma pour la LISTE des courriers visibles par l'utilisateur (le
// contenu « Secret » restera masqué à l'affichage par canViewContent ; ici on
// borne seulement QUELS courriers apparaissent). Soft-delete toujours exclu.
export function scopeWhere(ctx: CourrierCtx): Prisma.CourrierWhereInput {
  const base: Prisma.CourrierWhereInput = { deletedAt: null };
  if (ctx.isDG || ctx.isBureau) return base;
  const or: Prisma.CourrierWhereInput[] = [
    { createdBy: ctx.userId },
    { affectations: { some: { userId: ctx.userId, deletedAt: null } } },
  ];
  if (ctx.departmentId) {
    or.push({ serviceEmetteurId: ctx.departmentId });
    or.push({ affectations: { some: { directionId: ctx.departmentId, deletedAt: null } } });
  }
  return { ...base, OR: or };
}
