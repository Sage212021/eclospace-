import { aiErrorText, isCreditError } from "../lib/aiErrorText";

// Affichage SOBRE d'un échec de l'IA (demande opérateur 12/12/2026) : petite
// ligne discrète en ambre (statut « à reprendre », pas « critique »), sans
// rouge ni JSON. Le crédit épuisé a son pictogramme dédié.
export default function AiSoftError({ message, fallback, inline = false }: { message: string | null | undefined; fallback?: string; inline?: boolean }) {
  const text = aiErrorText(message, fallback);
  const icon = isCreditError(text) ? "💳" : "ⓘ";
  const style = { color: "#B87400", fontSize: 12, fontStyle: "italic" as const };
  return inline ? <span style={style}>{icon} {text}</span> : <div style={{ ...style, marginTop: 4 }}>{icon} {text}</div>;
}
