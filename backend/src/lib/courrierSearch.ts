import { prisma } from "./prisma.js";
import { readStoredFileOrNull } from "./storage.js";
import { extractPdfText } from "./aiRunner.js";

// ════════════════════════════════════════════════════════════════════════════
// GED AVANCÉE DU COURRIER (Lot 4, docs/07 §10/§8) — indexation plein texte.
// La recherche s'appuie sur la recherche plein texte NATIVE de PostgreSQL
// (tsvector français + index GIN), sans dépendance exotique. L'application
// maintient `search_text` (métadonnées + corps + texte extrait des pièces) ; la
// colonne générée `search_tsv` et son index GIN sont créés par la migration.
//
// Extraction du texte des pièces :
//   • PDF avec couche texte → pdfjs-dist (déjà présent, aucune dépendance nouvelle) ;
//   • fichier texte → lecture directe ;
//   • scan image → OCR NON embarqué (règle « économe, pas de dépendance exotique ») :
//     le texte peut être fourni manuellement (résultat d'un OCR externe) via la route
//     dédiée, et reste alors indexé comme les autres. L'extracteur est « pluggable ».
// ════════════════════════════════════════════════════════════════════════════

const EXTRACT_BUDGET = 200_000; // caractères max indexés par pièce

function clean(s: string | null | undefined): string {
  return (s ?? "").replace(/\s+/g, " ").trim();
}

// Construit le texte indexable d'un courrier à partir de ses métadonnées et du
// texte de ses pièces. (Le corps est inclus : la recherche est bornée, côté
// route, aux courriers dont l'utilisateur peut voir le contenu — pas de fuite.)
export function buildSearchText(
  c: {
    numero: string | null; refProvisoire: string | null; objet: string; corps: string | null;
    categorieInterne: string | null; canal: string | null;
    correspondantNom: string | null; correspondantStructure: string | null; correspondantType: string | null;
  },
  piecesText: string[],
): string {
  const parts = [
    c.numero, c.refProvisoire, c.objet, c.corps, c.categorieInterne, c.canal,
    c.correspondantNom, c.correspondantStructure, c.correspondantType,
    ...piecesText,
  ];
  return clean(parts.filter(Boolean).join(" \n ")).slice(0, 1_000_000);
}

// Recalcule et enregistre `search_text` d'un courrier (métadonnées + pièces indexées).
export async function reindexCourrier(id: string): Promise<void> {
  const c = await prisma.courrier.findUnique({
    where: { id },
    select: {
      numero: true, refProvisoire: true, objet: true, corps: true, categorieInterne: true, canal: true,
      correspondantNom: true, correspondantStructure: true, correspondantType: true,
      pieceTexts: { select: { extrait: true } },
    },
  });
  if (!c) return;
  const searchText = buildSearchText(c, c.pieceTexts.map((p) => p.extrait));
  await prisma.courrier.update({ where: { id }, data: { searchText } });
}

// Extrait (au mieux) le texte d'une pièce jointe (Document) : PDF à couche texte
// ou fichier texte. Renvoie null si illisible (scan image : OCR non embarqué).
export async function extractDocumentText(documentId: string): Promise<{ text: string; source: "pdf_text" | "plain" } | null> {
  const doc = await prisma.document.findFirst({
    where: { id: documentId, deletedAt: null },
    select: { versions: { orderBy: { versionNumber: "desc" }, take: 1, select: { filePath: true, mimeType: true } } },
  });
  const v = doc?.versions[0];
  if (!v) return null;
  const buffer = await readStoredFileOrNull(v.filePath);
  if (!buffer) return null;
  const mime = (v.mimeType || "").toLowerCase();
  if (mime.startsWith("text/") || mime === "application/json") {
    const text = clean(buffer.toString("utf8")).slice(0, EXTRACT_BUDGET);
    return text ? { text, source: "plain" } : null;
  }
  if (mime === "application/pdf" || mime.endsWith("/pdf")) {
    const res = await extractPdfText(buffer, EXTRACT_BUDGET);
    const text = clean(res?.text).slice(0, EXTRACT_BUDGET);
    return text ? { text, source: "pdf_text" } : null; // PDF scanné sans couche texte → null
  }
  return null; // image / format non géré : OCR externe à fournir
}
