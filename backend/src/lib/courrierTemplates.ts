import type { Prisma } from "@prisma/client";
import { prisma } from "./prisma.js";
import { writeAuditLog } from "./audit.js";

// ════════════════════════════════════════════════════════════════════════════
// MODÈLES INSTITUTIONNELS DU COURRIER (Lot 3, docs/07 §8).
// Modèles de rédaction (note de service, circulaire, transmission, lettre
// administrative, invitation, réponse…) : titre + corps avec champs à compléter.
// Servent à PRÉ-REMPLIR l'objet et le corps d'un courrier. Configurables par la
// DG (courrier:administration), stockés dans `Setting`. Valeurs par défaut
// RAISONNABLES, non imposées (V2 §9). Les placeholders sont des repères libres
// entre crochets (ex. [destinataire], [date], [objet]) laissés à compléter.
// ════════════════════════════════════════════════════════════════════════════

const KEY = "courrier_templates";

export interface CourrierTemplate {
  key: string; // identifiant stable
  label: string; // libellé affiché
  categorie: string; // note_service | circulaire | transmission | information | lettre | invitation | reponse | autre
  objetModele: string; // objet pré-rempli
  corpsModele: string; // corps pré-rempli
}

export const DEFAULT_TEMPLATES: CourrierTemplate[] = [
  {
    key: "note_service",
    label: "Note de service",
    categorie: "note_service",
    objetModele: "Note de service — [objet]",
    corpsModele:
      "NOTE DE SERVICE\n\nÀ l'attention de : [destinataires]\nObjet : [objet]\nDate d'effet : [date]\n\n[Corps de la note : décision, consigne, organisation…]\n\nLa Direction",
  },
  {
    key: "circulaire",
    label: "Circulaire",
    categorie: "circulaire",
    objetModele: "Circulaire n° [numéro] — [objet]",
    corpsModele:
      "CIRCULAIRE\n\nÀ : l'ensemble des services\nObjet : [objet]\n\n[Instructions d'application générale.]\n\nPrise d'effet : [date]. Merci d'en accuser réception.\n\nLa Direction",
  },
  {
    key: "transmission",
    label: "Bordereau de transmission",
    categorie: "transmission",
    objetModele: "Transmission — [objet]",
    corpsModele:
      "BORDEREAU DE TRANSMISSION\n\nDe : [service émetteur]\nÀ : [service destinataire]\nObjet : [objet]\n\nPièces transmises :\n- [pièce 1]\n- [pièce 2]\n\nSuite souhaitée : [pour information / pour action / pour avis].",
  },
  {
    key: "information",
    label: "Note d'information",
    categorie: "information",
    objetModele: "Information — [objet]",
    corpsModele: "NOTE D'INFORMATION\n\nObjet : [objet]\n\n[Information portée à la connaissance des services, sans action requise.]",
  },
  {
    key: "lettre_administrative",
    label: "Lettre administrative",
    categorie: "lettre",
    objetModele: "[objet]",
    corpsModele:
      "[Lieu], le [date]\n\nÀ l'attention de [destinataire]\n[structure]\n\nObjet : [objet]\n\nMadame, Monsieur,\n\n[Corps de la lettre.]\n\nVeuillez agréer, Madame, Monsieur, l'expression de nos salutations distinguées.\n\nLes Éditions Éclosion",
  },
  {
    key: "invitation",
    label: "Invitation / convocation",
    categorie: "invitation",
    objetModele: "Invitation — [événement]",
    corpsModele:
      "Objet : Invitation à [événement]\n\nNous avons le plaisir de vous convier à [événement], qui se tiendra le [date] à [heure], à [lieu].\n\nOrdre du jour : [points].\n\nVotre présence est souhaitée. Merci de confirmer.",
  },
  {
    key: "reponse",
    label: "Lettre de réponse",
    categorie: "reponse",
    objetModele: "Réponse à votre courrier [référence]",
    corpsModele:
      "Objet : Réponse à votre courrier du [date] (réf. [référence])\n\nMadame, Monsieur,\n\nEn réponse à votre courrier cité en objet, [réponse].\n\nNous restons à votre disposition.\n\nLes Éditions Éclosion",
  },
];

export async function getCourrierTemplates(): Promise<CourrierTemplate[]> {
  const row = await prisma.setting.findUnique({ where: { key: KEY } });
  if (!row || !Array.isArray(row.value)) return DEFAULT_TEMPLATES;
  const list = (row.value as unknown[])
    .map((t): CourrierTemplate | null => {
      if (!t || typeof t !== "object") return null;
      const o = t as Partial<CourrierTemplate>;
      if (typeof o.key !== "string" || typeof o.label !== "string") return null;
      return {
        key: o.key.slice(0, 60),
        label: o.label.slice(0, 120),
        categorie: typeof o.categorie === "string" ? o.categorie.slice(0, 60) : "autre",
        objetModele: typeof o.objetModele === "string" ? o.objetModele.slice(0, 500) : "",
        corpsModele: typeof o.corpsModele === "string" ? o.corpsModele.slice(0, 8000) : "",
      };
    })
    .filter((t): t is CourrierTemplate => t !== null);
  return list.length ? list : DEFAULT_TEMPLATES;
}

export async function setCourrierTemplates(list: CourrierTemplate[], actor: { id: string; ip?: string | null }): Promise<CourrierTemplate[]> {
  const clean = list.slice(0, 50).map((t) => ({
    key: String(t.key).slice(0, 60),
    label: String(t.label).slice(0, 120),
    categorie: String(t.categorie || "autre").slice(0, 60),
    objetModele: String(t.objetModele ?? "").slice(0, 500),
    corpsModele: String(t.corpsModele ?? "").slice(0, 8000),
  }));
  await prisma.setting.upsert({ where: { key: KEY }, update: { value: clean as unknown as Prisma.InputJsonValue, updatedBy: actor.id }, create: { key: KEY, value: clean as unknown as Prisma.InputJsonValue, updatedBy: actor.id } });
  await writeAuditLog({ userId: actor.id, action: "update", entityType: "courrier_templates", entityId: KEY, newValues: { count: clean.length }, ipAddress: actor.ip ?? null });
  return clean;
}
