import { friendlyAiError } from "./aiErrors.js";
import zlib from "node:zlib";
import { Document, Packer, Paragraph, TextRun, Table, TableRow, TableCell, WidthType, BorderStyle, AlignmentType, TableLayoutType, PageOrientation } from "docx";
import Anthropic from "@anthropic-ai/sdk";
import { prisma } from "./prisma.js";
import { storeFile } from "./storage.js";
import { writeAuditLog } from "./audit.js";
import { loadConfig, readApiKey, resolveModelId, type WorkType } from "./aiConfig.js";
import { buildCorrectionMethodText } from "./correctionProfile.js";
import { segmentForReview, runAnomalySweep, SEGMENT_CHARS } from "./correctionSweep.js";
import { withThinking } from "./aiThinking.js";
import { sanitizeEditorialReport } from "./reportSanitizer.js";
import { continueUntilComplete } from "./longAnswer.js";
import { parseAnomaliesJson, ANOMALY_EXTRACTION_SYSTEM, anomalyExtractionUser, splitReportForExtraction, mergeAnomalyLists, reportLooksLikeItHasAnomalies, type ParsedAnomaly } from "./correctionAnomalies.js";
import { verifyAnomalies, verifySweepReleve, buildPagesFromTexts, type SourcePage } from "./correctionVerify.js";

// Moteur de relecture assistée (Lot IA-1). Orchestration : préparer le manuscrit,
// appeler Claude AU NOM du relecteur d'Éclosion, générer le rapport .docx, le
// classer dans la GED et historiser le tout (AiReadingJob). L'IA ne décide rien.

// Tarifs API (USD / million de tokens) pour l'estimation de coût affichée.
const PRICES: Record<string, { in: number; out: number }> = {
  "claude-haiku-4-5": { in: 1, out: 5 },
  "claude-sonnet-5": { in: 2, out: 10 },
  "claude-opus-5": { in: 5, out: 25 },
};

export class AiRunError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

// Texte d'un .docx : on dézippe word/document.xml et on retire le balisage.
// ─────────────────────────────────────────────────────────────────────────
// FIABILISATION DE LA LECTURE (demande opérateur 15/11/2026) : le texte remis à
// l'IA ne doit JAMAIS être altéré par l'extraction. Trois nettoyages réutilisés
// par tous les extracteurs : décodage COMPLET des caractères spéciaux, retrait
// des résidus de balises, et normalisation des caractères invisibles/espaces.
// ─────────────────────────────────────────────────────────────────────────

// Décode TOUTES les entités XML/HTML (nommées + numériques décimales &#233; et
// hexadécimales &#xE9;), pas seulement une poignée — sinon des accents/guillemets
// arrivaient bruts (« &#233;tait ») et étaient pris pour des fautes.
const NAMED_ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "’", nbsp: " ",
  laquo: "«", raquo: "»", hellip: "…", mdash: "—", ndash: "–",
  lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", sbquo: "‚", bdquo: "„",
  oelig: "œ", OElig: "Œ", aelig: "æ", AElig: "Æ", eacute: "é", egrave: "è",
  agrave: "à", ccedil: "ç", ugrave: "ù", acirc: "â", ecirc: "ê", icirc: "î",
  ocirc: "ô", ucirc: "û", euml: "ë", iuml: "ï", uuml: "ü", ouml: "ö", auml: "ä",
  deg: "°", euro: "€", copy: "©", reg: "®", trade: "™", times: "×", divide: "÷",
  middot: "·", bull: "•", dagger: "†", Dagger: "‡", permil: "‰", prime: "′", Prime: "″",
};
export function decodeXmlEntities(s: string): string {
  return s
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, h) => safeCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_m, d) => safeCodePoint(parseInt(d, 10)))
    .replace(/&([a-zA-Z][a-zA-Z0-9]+);/g, (m, name) => (name in NAMED_ENTITIES ? NAMED_ENTITIES[name] : m))
    .replace(/&amp;/g, "&");
}
function safeCodePoint(cp: number): string {
  if (!Number.isFinite(cp) || cp <= 0 || cp > 0x10ffff) return "";
  try { return String.fromCodePoint(cp); } catch { return ""; }
}

// Retire tout résidu de balise « <…> » (RÉSERVÉ aux formats XML : .docx/.odt/.epub).
// On ne l'applique JAMAIS à un PDF/RTF/texte où « < » et « > » peuvent être de
// vrais caractères de l'auteur (ex. « si x < 3 »).
function stripXmlTags(s: string): string {
  return s.replace(/<[^>]*>/g, "");
}

// Normalise les caractères invisibles et les espaces, pour TOUS les formats :
// supprime les octets de contrôle, le trait d'union conditionnel et les espaces
// de largeur nulle (qui coupent un mot en silence), ramène les espaces spéciales
// (insécables, fines) à une espace simple, et compacte. Ne touche ni aux lettres
// ni à la ponctuation réelle.
export function normalizeText(s: string): string {
  return s
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]+/g, "")
    .replace(/[­​‌‍⁠﻿]/g, "")
    .replace(/[  -   　]/g, " ")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// Recolle les mots COUPÉS EN FIN DE LIGNE d'un PDF (demande opérateur 15/11/2026).
// La typographie d'un livre coupe un mot en bout de ligne avec un trait d'union
// (« his-[saut]toire ») ; à l'extraction, cela devient « his- toire », que le
// relecteur signalait à tort comme une « coupure de mot injustifiée » (fausse
// faute d'auteur). On ne recolle QUE le motif « minuscule + trait d'union +
// espace(s) + minuscule » : c'est la signature d'une césure. Un vrai mot composé
// (« politico-diplomatique », « Green-tree ») n'a PAS d'espace autour du trait
// d'union et n'est donc jamais touché. Cas rare accepté : un composé coupé
// justement sur son trait d'union (ex. « inter-[saut]armisation ») serait recollé.
export function dejoinHyphenation(s: string): string {
  return s.replace(/(\p{Ll})-\s+(\p{Ll})/gu, "$1$2");
}

function docxToText(buffer: Buffer): string {
  // Un .docx est un ZIP ; on lit l'entrée word/document.xml sans dépendance ZIP
  // en cherchant l'en-tête local — mais plus simple et robuste : on tente une
  // décompression des flux DEFLATE. Ici on s'appuie sur la présence du XML en
  // clair après inflation de chaque entrée.
  const xml = extractDocxXml(buffer);
  if (!xml) return "";
  return docxXmlToText(xml);
}

// Extrait le TEXTE d'un fragment de XML Word (paragraphe par paragraphe). Factorisé
// de docxToText pour être réutilisé par la reconstruction de pages (.docx).
function docxXmlToText(xml: string): string {
  const paras = xml.split(/<\/w:p>/).map((p) => {
    // Avant d'extraire le texte, on matérialise les séparateurs INTERNES au
    // paragraphe pour ne PAS coller deux mots : tabulation → espace, saut de
    // ligne / retour chariot (<w:br/>, <w:cr/>) → espace.
    const withSeps = p.replace(/<w:(?:tab|br|cr)\b[^>]*\/?>/gi, " ");
    // On ne garde QUE le VRAI élément de texte « <w:t> » : la frontière de nom
    // (?=[\s/>]) empêche de confondre <w:t> avec <w:tab>, <w:tabs>, <w:tbl…>
    // (cause de la fuite de balises Word dans le texte lu par l'IA).
    const runs = [...withSeps.matchAll(/<w:t(?=[\s/>])[^>]*>([\s\S]*?)<\/w:t>/g)].map((m) => m[1]);
    // Décodage APRÈS retrait des balises de run : on retire d'abord tout <...>
    // interne au run (rarissime), puis on décode les entités du vrai texte.
    return decodeXmlEntities(stripXmlTags(runs.join("")));
  });
  // Filet de sécurité : AUCUN résidu de balise ne doit subsister, puis
  // normalisation des caractères invisibles/espaces.
  return normalizeText(stripXmlTags(paras.filter((l) => l.trim()).join("\n")));
}

// Extraction de word/document.xml d'un ZIP .docx (entrées DEFLATE ou STORE).
export function extractDocxXml(buffer: Buffer): string | null {
  let offset = 0;
  while (offset + 30 <= buffer.length) {
    if (buffer.readUInt32LE(offset) !== 0x04034b50) break; // signature d'entrée locale
    const method = buffer.readUInt16LE(offset + 8);
    const compSize = buffer.readUInt32LE(offset + 18);
    const nameLen = buffer.readUInt16LE(offset + 26);
    const extraLen = buffer.readUInt16LE(offset + 28);
    const name = buffer.toString("utf8", offset + 30, offset + 30 + nameLen);
    const dataStart = offset + 30 + nameLen + extraLen;
    const data = buffer.subarray(dataStart, dataStart + compSize);
    if (name === "word/document.xml") {
      try {
        return method === 0 ? data.toString("utf8") : zlib.inflateRawSync(data).toString("utf8");
      } catch {
        return null;
      }
    }
    offset = dataStart + compSize;
  }
  return null;
}

// Reconstruit le TEXTE PAGE PAR PAGE d'un .docx à partir des repères de saut de
// page rendus par Word (« lastRenderedPageBreak ») — la pagination réelle du
// document. Renvoie un tableau (page 1, page 2, …) ou null si le document ne
// porte aucun repère de page fiable (on ne devine alors jamais de numéro). Sert
// au garde-fou anti-fabrication : donner la VRAIE page d'une citation.
export function extractDocxPageTexts(buffer: Buffer): string[] | null {
  const xml = extractDocxXml(buffer);
  if (!xml) return null;
  const bodyMatch = /<w:body\b[\s\S]*?<\/w:body>/.exec(xml);
  const body = bodyMatch ? bodyMatch[0] : xml;
  const chunks = body.split(/<w:lastRenderedPageBreak\b[^>]*\/?>/);
  if (chunks.length < 2) return null; // aucun repère de page → pagination non fiable
  const pages = chunks.map((c) => normalizeText(docxXmlToText(c)).trim());
  while (pages.length && !pages[pages.length - 1]) pages.pop();
  return pages.length ? pages : null;
}

// Parcourt les entrées d'un ZIP (en-têtes locaux) et renvoie leur contenu inflaté.
// Sert aux formats bureautiques fondés sur ZIP : ODT/ODS/ODP (content.xml) et
// EPUB (fichiers (x)html). Tolérant : une entrée illisible est simplement ignorée.
function readZipEntries(buffer: Buffer): { name: string; data: Buffer }[] {
  const out: { name: string; data: Buffer }[] = [];
  let offset = 0;
  while (offset + 30 <= buffer.length && buffer.readUInt32LE(offset) === 0x04034b50) {
    const method = buffer.readUInt16LE(offset + 8);
    const compSize = buffer.readUInt32LE(offset + 18);
    const nameLen = buffer.readUInt16LE(offset + 26);
    const extraLen = buffer.readUInt16LE(offset + 28);
    const name = buffer.toString("utf8", offset + 30, offset + 30 + nameLen);
    const dataStart = offset + 30 + nameLen + extraLen;
    if (compSize === 0 || dataStart + compSize > buffer.length) break; // taille en descripteur différé : on s'arrête (le repli « au mieux » prendra le relais)
    const raw = buffer.subarray(dataStart, dataStart + compSize);
    let data = Buffer.alloc(0);
    try { data = method === 0 ? Buffer.from(raw) : zlib.inflateRawSync(raw); } catch { /* entrée illisible : ignorée */ }
    out.push({ name, data });
    offset = dataStart + compSize;
  }
  return out;
}

// Texte d'un XML bureautique (ODF, (x)html) : les paragraphes/titres/sauts
// deviennent des retours à la ligne, le reste du balisage est retiré, les entités
// usuelles décodées.
function officeXmlToText(xml: string): string {
  const withBreaks = xml
    // Séparateurs de blocs → saut de ligne ; tabulations/sauts internes → espace
    // (pour ne pas coller deux mots quand une balise les séparait).
    .replace(/<(text:p|text:h|p|br|h[1-6]|li|div|tr)\b[^>]*>/gi, "\n")
    .replace(/<(text:tab|text:line-break|w:tab|w:br|w:cr)\b[^>]*\/?>/gi, " ");
  // Retrait de TOUTES les balises, décodage COMPLET des entités, normalisation.
  return normalizeText(decodeXmlEntities(stripXmlTags(withBreaks)));
}

// OpenDocument (.odt/.ods/.odp) : ZIP dont « content.xml » porte le texte.
function odfToText(buffer: Buffer): string {
  const content = readZipEntries(buffer).find((e) => e.name === "content.xml");
  return content ? officeXmlToText(content.data.toString("utf8")) : "";
}

// EPUB : ZIP de fichiers (x)html ; on concatène le texte de chacun.
function epubToText(buffer: Buffer): string {
  return readZipEntries(buffer)
    .filter((e) => /\.x?html?$/i.test(e.name))
    .map((e) => officeXmlToText(e.data.toString("utf8")))
    .filter(Boolean)
    .join("\n\n")
    .trim();
}

// RTF : on retire le balisage de contrôle et on décode les caractères échappés
// (\'xx hexadécimal, \uN unicode), en conservant le texte.
function rtfToText(buffer: Buffer): string {
  let s = buffer.toString("latin1");
  s = s.replace(/\\'([0-9a-fA-F]{2})/g, (_m, h) => String.fromCharCode(parseInt(h, 16)));
  s = s.replace(/\\u(-?\d+)\??/g, (_m, n) => { let c = parseInt(n, 10); if (c < 0) c += 65536; return String.fromCharCode(c); });
  s = s.replace(/\\par[d]?\b/g, "\n").replace(/\\line\b/g, "\n").replace(/\\tab\b/g, "\t");
  s = s.replace(/\\[a-zA-Z]+-?\d* ?/g, ""); // autres mots de contrôle
  s = s.replace(/[{}]/g, "");
  return normalizeText(s);
}

// DERNIER RECOURS (« lire n'importe quel fichier ») : extraction au mieux du texte
// lisible contenu dans un fichier de format inconnu ou binaire (ancien .doc, etc.).
// On retire les octets de contrôle et on compacte, sans rien inventer.
function bestEffortText(buffer: Buffer): string {
  const s = buffer.toString("latin1");
  return normalizeText(s);
}

type PageImage = { base64: string; mediaType: "image/jpeg" | "image/webp" };
type ManuscriptInput = { kind: "text"; text: string } | { kind: "pdf"; base64: string } | { kind: "images"; images: PageImage[] };

function isPdfBuffer(mime: string, buffer: Buffer): boolean {
  return mime === "application/pdf" || buffer.subarray(0, 5).toString("latin1") === "%PDF-";
}

// Extraction du texte d'un PDF côté serveur (pdfjs-dist). Permet d'analyser des
// PDF de PLUS de 100 pages — que l'IA refuse en pièce jointe — en les envoyant
// comme TEXTE. Renvoie null si le PDF est illisible ou sans texte (PDF scanné/
// image) : on retombe alors sur l'envoi du PDF tel quel.
export async function extractPdfText(buffer: Buffer, charBudget: number): Promise<{ text: string; pages: number; pageTexts: string[] } | null> {
  try {
    const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const doc = await pdfjs.getDocument({ data: new Uint8Array(buffer), isEvalSupported: false, useSystemFonts: true, disableFontFace: true }).promise;
    const parts: string[] = [];
    let total = 0;
    const maxPages = Math.min(doc.numPages, 3000); // borne de sécurité
    for (let p = 1; p <= maxPages; p++) {
      const page = await doc.getPage(p);
      const content = await page.getTextContent();
      const line = content.items.map((it) => ("str" in it ? (it as { str: string }).str : "")).join(" ").replace(/[ \t]+/g, " ").trim();
      parts.push(line);
      total += line.length;
      // On arrête tôt si l'on a déjà bien plus que le budget (le texte sera de
      // toute façon ramené à un extrait représentatif ensuite).
      if (total > charBudget * 1.4) break;
    }
    await doc.cleanup?.();
    // Normalisation universelle (caractères invisibles/espaces) — sans retrait de
    // « <…> » : dans un PDF, « < » et « > » peuvent être de vrais caractères. Puis
    // recollage des mots coupés en fin de ligne (césures → fin des fausses
    // « coupures de mot »).
    const text = dejoinHyphenation(normalizeText(parts.join("\n\n")));
    // Texte PAGE PAR PAGE (même nettoyage) : donne la pagination réelle au
    // garde-fou anti-fabrication (vraie page d'une citation).
    const pageTexts = parts.map((p) => dejoinHyphenation(normalizeText(p)));
    return { text, pages: doc.numPages, pageTexts };
  } catch {
    return null;
  }
}

// Extraction des IMAGES d'un PDF « image » (scanné, couverture haute définition)
// pour les REDIMENSIONNER (jimp) et les envoyer à l'IA en VISION. Permet de faire
// LIRE par l'IA un PDF-image trop LOURD pour être transmis tel quel (au-delà de la
// limite d'API ≈ 32 Mo) : une couverture 300 dpi de 30 Mo devient un JPEG léger et
// lisible. Aucune dépendance nouvelle (pdfjs-dist + jimp déjà présents ; pas de
// rendu canvas : on lit directement les objets image du PDF). Renvoie null si rien
// d'exploitable (on retombe alors sur le refus explicite). Best-effort, jamais bloquant.
export async function extractPdfImages(buffer: Buffer, opts?: { maxPages?: number; maxDim?: number }): Promise<PageImage[] | null> {
  const maxPages = opts?.maxPages ?? 30;
  const maxDim = opts?.maxDim ?? 1600; // dimension max conseillée pour la vision
  try {
    const { Jimp } = await import("jimp");
    const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const doc = await pdfjs.getDocument({ data: new Uint8Array(buffer), isEvalSupported: false, useSystemFonts: true, disableFontFace: true }).promise;
    const pageCount = Math.min(doc.numPages, maxPages);
    const out: PageImage[] = [];
    for (let p = 1; p <= pageCount; p++) {
      const page = await doc.getPage(p);
      const ops = await page.getOperatorList();
      // Objet image le PLUS GRAND de la page (une couverture = une grande image).
      let best: { width: number; height: number; kind: number; data: Uint8ClampedArray | Uint8Array } | null = null;
      for (let i = 0; i < ops.fnArray.length; i++) {
        const fn = ops.fnArray[i];
        const isXObject = fn === pdfjs.OPS.paintImageXObject;
        const isInline = fn === pdfjs.OPS.paintInlineImageXObject;
        if (!isXObject && !isInline) continue;
        try {
          const arg = ops.argsArray[i][0];
          const img: unknown = isInline ? arg : await new Promise((res) => { try { page.objs.get(arg as string, res); } catch { res(null); } });
          const o = img as { width?: number; height?: number; kind?: number; data?: Uint8ClampedArray | Uint8Array } | null;
          if (o && o.width && o.height && o.data && (o.kind === 1 || o.kind === 2 || o.kind === 3)) {
            if (!best || o.width * o.height > best.width * best.height) best = { width: o.width, height: o.height, kind: o.kind, data: o.data };
          }
        } catch { /* image illisible : on ignore */ }
      }
      if (!best) continue;
      // Conversion vers RGBA (attendu par jimp). kind pdfjs : 1=gris 1 bit, 2=RGB, 3=RGBA.
      const { width, height, kind, data } = best;
      const rgba = Buffer.alloc(width * height * 4);
      if (kind === 3) {
        for (let k = 0; k < width * height * 4; k++) rgba[k] = data[k] ?? 0;
      } else if (kind === 2) {
        for (let s = 0, d = 0; d < rgba.length; s += 3, d += 4) { rgba[d] = data[s]; rgba[d + 1] = data[s + 1]; rgba[d + 2] = data[s + 2]; rgba[d + 3] = 255; }
      } else {
        // 1 bit par pixel (bitonal), lignes alignées à l'octet.
        const stride = Math.ceil(width / 8);
        for (let y = 0; y < height; y++) {
          for (let x = 0; x < width; x++) {
            const bit = (data[y * stride + (x >> 3)] >> (7 - (x & 7))) & 1;
            const v = bit ? 255 : 0;
            const d = (y * width + x) * 4;
            rgba[d] = rgba[d + 1] = rgba[d + 2] = v; rgba[d + 3] = 255;
          }
        }
      }
      const image = new Jimp({ width, height, data: rgba });
      if (Math.max(width, height) > maxDim) image.scaleToFit({ w: maxDim, h: maxDim });
      const jpeg = await image.getBuffer("image/jpeg");
      out.push({ base64: Buffer.from(jpeg).toString("base64"), mediaType: "image/jpeg" });
    }
    await doc.cleanup?.();
    return out.length > 0 ? out : null;
  } catch {
    return null;
  }
}

const mo = (buf: Buffer) => (buf.length / (1024 * 1024)).toFixed(1);

// Message d'erreur CLAIR et actionnable quand un fichier (couverture/manuscrit)
// n'est pas lisible : on dit la vraie cause et COMMENT fournir une version lisible.
function unreadableFileError(reason: string): AiRunError {
  return new AiRunError(
    "file_unreadable",
    `Le relecteur n'a pas pu lire ce fichier : ${reason}. `
      + "Formats lus directement : PDF (texte sélectionnable ou image), JPEG, PNG, GIF, BMP, TIFF, WEBP, DOCX, texte. "
      + "Pour un fichier de conception (PSD, AI, EPS, SVG, HEIC…) ou protégé par mot de passe, exportez une version APLATIE en JPEG ou PNG (ou un PDF non protégé), puis redéposez le fichier et relancez.",
  );
}

// Le fichier ressemble-t-il à du TEXTE (et non à un binaire illisible) ? On
// échantillonne le début : trop d'octets nuls / de contrôle = binaire.
export function looksTextual(buffer: Buffer): boolean {
  const n = Math.min(buffer.length, 4096);
  if (n === 0) return true;
  let bad = 0;
  for (let i = 0; i < n; i++) {
    const b = buffer[i];
    if (b === 0) return false; // octet nul = binaire certain
    // Autorise tab/LF/CR et tout ≥ 32 ; compte les autres caractères de contrôle.
    if (b < 9 || (b > 13 && b < 32)) bad++;
  }
  return bad / n < 0.1;
}

// Normalise un fichier VISUEL ou TEXTE vers un format que l'IA lit de façon
// FIABLE (demande opérateur : « les relecteurs doivent pouvoir lire tout type de
// fichier, convertir, etc. »). On détecte le VRAI format d'après les octets (le
// mime/extension déposés sont souvent faux), puis :
//   • DOCX → texte ; • image matricielle (JPEG/PNG/GIF/BMP/TIFF) → réduite ≤ 1600 px
//   et ré-encodée JPEG (CMYK→RGB) → vision ; • WEBP → tel quel (vision) ;
//   • texte lisible → texte ; • sinon (PSD/AI/EPS/SVG/HEIC/binaire inconnu) →
//   message clair. Le PDF est traité en amont (extraction texte / rastérisation).
// Extraction .docx FIABILISÉE : on utilise d'abord la bibliothèque éprouvée
// (mammoth, déjà présente et utilisée par l'assistant), qui lit proprement le
// texte sans laisser de balises Word ; en cas d'échec, on retombe sur le lecteur
// interne DURCI (docxToText). Dans les deux cas, normalisation finale.
async function docxToTextRobust(buffer: Buffer): Promise<string> {
  try {
    const mammoth = (await import("mammoth")).default;
    const res = await mammoth.extractRawText({ buffer });
    const t = normalizeText(res?.value ?? "");
    if (t.replace(/\s/g, "").length > 20) return t;
  } catch { /* bibliothèque indisponible ou document atypique : on bascule sur le lecteur interne */ }
  return docxToText(buffer);
}

export async function prepareVisualOrText(mime: string, buffer: Buffer): Promise<ManuscriptInput> {
  if (mime.includes("wordprocessingml")) {
    return { kind: "text", text: await docxToTextRobust(buffer) };
  }
  // Vrai format d'après la signature des octets (robuste aux mimes erronés).
  let realMime = mime || "";
  try {
    const { fileTypeFromBuffer } = await import("file-type");
    const ft = await fileTypeFromBuffer(buffer);
    if (ft?.mime) realMime = ft.mime;
  } catch { /* détection indisponible : on garde le mime déposé */ }

  if (realMime.includes("wordprocessingml")) return { kind: "text", text: await docxToTextRobust(buffer) };

  // WEBP : accepté tel quel par la vision (jimp ne le décode pas). Au-delà de la
  // limite d'image de l'API, on ne peut pas le réduire sans décodeur → message clair.
  if (realMime === "image/webp") {
    if (buffer.length <= 4_500_000) return { kind: "images", images: [{ base64: buffer.toString("base64"), mediaType: "image/webp" }] };
    throw unreadableFileError(`l'image WEBP est trop lourde (${mo(buffer)} Mo) pour être transmise`);
  }

  // Images matricielles : on NORMALISE systématiquement (réduction ≤ 1600 px,
  // ré-encodage JPEG qualité 85, conversion CMYK→RGB) pour qu'une couverture
  // haute définition impression passe toujours la vision de l'IA.
  if (realMime.startsWith("image/")) {
    try {
      const { optimizeImage } = await import("./imageOptimize.js");
      const opt = await optimizeImage(buffer, { maxLongSide: 1600, quality: 85, format: "jpeg" });
      return { kind: "images", images: [{ base64: opt.buffer.toString("base64"), mediaType: "image/jpeg" }] };
    } catch {
      throw unreadableFileError(`le format image « ${realMime} » n'est pas décodable directement`);
    }
  }

  // Documents bureautiques divers → texte (pour que le relecteur lise TOUT type
  // de fichier, pas seulement .docx) : OpenDocument, EPUB, RTF.
  if (realMime.includes("opendocument")) { const t = odfToText(buffer); if (t.trim()) return { kind: "text", text: t }; }
  if (realMime === "application/epub+zip") { const t = epubToText(buffer); if (t.trim()) return { kind: "text", text: t }; }
  if (realMime === "application/rtf" || realMime === "text/rtf" || buffer.subarray(0, 5).toString("latin1") === "{\\rtf") {
    const t = rtfToText(buffer);
    if (t.trim()) return { kind: "text", text: t };
  }

  // Texte lisible (txt, csv, md, html, ou fichier sans signature binaire).
  if (looksTextual(buffer)) return { kind: "text", text: normalizeText(buffer.toString("utf8")) };

  // DERNIER RECOURS (demande opérateur : « qu'il puisse lire n'importe quel
  // fichier ») : on extrait au mieux le texte lisible contenu dans le fichier
  // (anciens .doc, formats binaires inconnus…). Si rien d'exploitable, message clair.
  const be = bestEffortText(buffer);
  if (be.replace(/\s/g, "").length >= 60) return { kind: "text", text: be };

  throw unreadableFileError("le format du fichier n'est pas reconnu et aucun texte lisible n'a pu en être extrait");
}

// Un PDF est-il protégé par mot de passe (ouverture impossible sans clé) ?
// Utilisé UNIQUEMENT dans le chemin d'échec, pour un message précis.
async function pdfIsPasswordProtected(buffer: Buffer): Promise<boolean> {
  try {
    const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
    await pdfjs.getDocument({ data: new Uint8Array(buffer), isEvalSupported: false }).promise;
    return false;
  } catch (e) {
    return Boolean(e && typeof e === "object" && (e as { name?: string }).name === "PasswordException");
  }
}

// Grille d'évaluation OFFICIELLE de la maison (critères + coefficients, en base),
// ADAPTÉE au type de manuscrit (domaine) : grille propre au domaine si elle
// existe, sinon grille par défaut. Transmise à l'IA pour qu'elle s'y TIENNE.
async function evaluationGrilleText(genreId: string | null | undefined): Promise<string> {
  const { effectiveCriteria } = await import("./evaluationGrid.js");
  const crit = await effectiveCriteria(genreId);
  if (!crit.length) return "(grille non configurée)";
  const lines = crit.map((c) => `- ${c.label} (coefficient ${Number(c.coefficient)})`).join("\n");
  const sum = crit.reduce((s, c) => s + Number(c.coefficient), 0);
  return `${lines}\nSomme des coefficients = ${sum}. Score global = Σ(note × coefficient) / Σ(coefficients), chaque note sur 10.`;
}

// CHARTE par collection (périmètre éditorial : ce qu'elle publie / exclut). C'est
// la « ligne éditoriale » réelle — pas une simple liste de genres. Validée par la
// Direction (06/09/2026). L'IA juge l'adéquation UNIQUEMENT contre la charte de la
// collection DÉCLARÉE du manuscrit, sans comparer aux autres collections.
const COLLECTION_CHARTERS: Record<string, string> = {
  CANARIE:
    "Création littéraire (adulte). Inclut : roman, nouvelle, théâtre, poésie — œuvres de fiction et d'expression littéraire, lectorat adulte/grand public. Exclut : ouvrages de savoir ou pratiques (→ Sources), livres pour la jeunesse (→ Héritier).",
  HERITIER:
    "Jeunesse & patrimoine. Inclut : littérature jeunesse (albums, premières lectures, romans jeunesse), contes & légendes, ouvrages de transmission destinés aux enfants/adolescents. Exclut : ouvrages visant d'abord un lectorat adulte.",
  SOURCES:
    "Savoir, réflexion & pratique. Inclut : essai, sciences humaines & économie, développement personnel, document & actualité, témoignage & biographie, manuel scolaire ou guide pratique — toute la non-fiction (analyse, connaissance, expérience, méthode). Exclut : fiction littéraire (→ Canarie), ouvrages jeunesse (→ Héritier).",
};

// Règle TRANSVERSALE thème/doctrine (vaut pour toutes les collections) : un thème
// spirituel/religieux dans une œuvre est légitime et n'affecte PAS l'adéquation ;
// seule la posture doctrinale (endoctrinement, prosélytisme, fanatisme) est un
// motif de vigilance rédhibitoire.
const THEME_DOCTRINE_RULE =
  "Règle transversale (toutes collections) — spiritualité/religieux : ce n'est PAS un domaine publié en soi, mais l'aborder comme THÈME, décor ou ressort narratif (un roman où l'on prie, doute, vit une expérience spirituelle) est LÉGITIME et n'abaisse EN RIEN l'adéquation. En revanche, signale en « points de vigilance » — comme motif possiblement RÉDHIBITOIRE, indépendamment du score — tout manuscrit à visée d'endoctrinement, de prosélytisme, d'apologie religieuse, ou au discours fanatique/sectaire.";

export async function domainesCollectionsText(): Promise<string> {
  const [genres, collections] = await Promise.all([
    prisma.genre.findMany({ where: { deletedAt: null }, orderBy: { label: "asc" } }),
    prisma.collection.findMany({ where: { deletedAt: null, code: { in: Object.keys(COLLECTION_CHARTERS) } }, orderBy: { label: "asc" } }),
  ]);
  // Présentation par COLLECTION : sa CHARTE (périmètre) + les domaines qu'elle
  // couvre. L'IA ancre ainsi le critère « adéquation » sur la ligne réelle.
  const blocks = collections.map((c) => {
    const domaines = genres.filter((g) => g.collectionId === c.id).map((g) => g.label);
    const list = domaines.length ? domaines.join(", ") : "(aucun domaine rattaché)";
    const charter = COLLECTION_CHARTERS[c.code] ?? "";
    return `- ${c.label} — ${charter}\n  Domaines : ${list}`;
  });
  return [
    "Ligne éditoriale d'Éclosion Édition — trois collections, chacune avec son périmètre :",
    ...blocks,
    THEME_DOCTRINE_RULE,
  ].join("\n");
}

function fillTemplate(tpl: string, vars: Record<string, string>): string {
  return tpl.replace(/\{\{(\w+)\}\}/g, (_m, k) => vars[k] ?? "");
}

// Budget de sortie PAR APPEL. Volontairement SOUS la limite de sortie des
// modèles Claude (8192 pour Haiku) : au-delà, l'API rejette la requête (400) et
// tout le job échoue — l'utilisateur reste alors sur l'ancien rapport tronqué.
// La complétude A→M n'est PAS assurée par un gros budget (risqué), mais par la
// boucle de complétion ci-dessous, qui enchaîne plusieurs appels au besoin.
// Règle PRIORITAIRE, injectée au système pour TOUS les rapports : la consigne
// particulière de l'éditeur doit être suivie à la lettre, et la LANGUE du
// rapport suit cette consigne (Éclosion Édition publie en français ET en
// anglais, et dispose d'un service de traduction). Ajoutée en CODE pour
// s'appliquer toujours, même si le prompt éditable en base ne la mentionne pas.
const EDITOR_INSTRUCTION_RULES =
  "\n\n=== CONSIGNE DE L'ÉDITEUR & LANGUE DU RAPPORT (PRIORITAIRE) ===\n"
  + "La « Recommandation / consigne particulière de l'éditeur » transmise dans le message est une instruction que tu SUIS STRICTEMENT, à la lettre — tant qu'elle ne te conduit pas à écrire une contrevérité, à fabriquer un fait, ni à sauter une rubrique obligatoire de la structure imposée.\n"
  + "LANGUE DU RAPPORT : Éclosion Édition édite en FRANÇAIS ET en ANGLAIS et dispose d'un service de traduction ; les deux langues sont pleinement légitimes. Par défaut tu rédiges en FRANÇAIS. Mais si la consigne de l'éditeur demande une autre langue (par ex. « en anglais », « in English »), tu rédiges l'INTÉGRALITÉ du rapport dans cette langue — intitulés des rubriques (traduits), grille de notation, commentaires, verdict et pied de rapport compris —, en conservant exactement les mêmes clés et le même ordre de rubriques. Tu ne mélanges jamais deux langues dans un même rapport.\n"
  + "RIGUEUR IDENTIQUE QUELLE QUE SOIT LA LANGUE : changer la langue ne change QUE la langue de rédaction, JAMAIS le niveau d'exigence. Un rapport en anglais applique EXACTEMENT la même rigueur, la même profondeur d'analyse et le même sérieux qu'un rapport en français : même grille officielle (mêmes critères, mêmes coefficients, notation sur 10 et barème identiques), mêmes niveaux de sévérité, même lecture intégrale du texte, même complétude de TOUTES les rubriques (aucune abrégée), et pour la correction BAT1/BAT2 la même méthode et le même relevé exhaustif des anomalies (aucune omise). Tu ne produis JAMAIS une version allégée, raccourcie ou plus indulgente du seul fait qu'elle est dans une autre langue.";

// Règles appliquées à TOUS les rapports (évaluation, correction BAT1/BAT2,
// couverture), en plus de la structure et de la consigne de l'éditeur :
//  (B) ÉCRITURE NATURELLE — le rapport doit se lire comme écrit par un relecteur
//      humain, sans les tics d'une rédaction automatique.
//  (A) ANALYSE D'AUTHENTICITÉ — au fil de l'analyse, le relecteur reste attentif
//      aux signes d'une écriture standardisée / produite de façon automatique,
//      mais sous forme d'un constat ARGUMENTÉ, localisé et NUANCÉ (jamais une
//      accusation catégorique, jamais un motif de rejet à lui seul).
// IMPORTANT (charte, règle 9) : le rapport est un document LIVRÉ ; il n'emploie
// donc JAMAIS les mots « IA » / « intelligence artificielle » dans son contenu.
// Le constat d'authenticité y est formulé en termes d'écriture (standardisée,
// impersonnelle, uniforme), pas en désignant une machine.
const NATURAL_WRITING_AND_AUTHENTICITY_RULES =
  "\n\n=== ÉCRITURE NATURELLE — PAS DE TICS DE RÉDACTION (IMPÉRATIF) ===\n"
  + "Ton rapport doit être indiscernable de celui d'un relecteur humain d'Éclosion. Tu gardes les intitulés de rubriques imposés, mais à l'INTÉRIEUR tu écris naturellement et tu bannis les tics d'une rédaction automatique :\n"
  + "- Pas d'ouvertures creuses : « Il convient de souligner que », « Il est important de noter que », « Dans ce contexte », « À cet égard », « Force est de constater que », ni « En effet / Par ailleurs / De surcroît » en tête de paragraphe par réflexe.\n"
  + "- Pas de conclusions toutes faites : « En somme », « Pour conclure », « Il apparaît donc clairement que », « Plus que jamais », « Il ne fait aucun doute que ».\n"
  + "- Vocabulaire passe-partout à éviter quand il n'apporte rien de concret : essentiel, fondamental, crucial, incontournable, paradigme, synergie, écosystème, résilience, approche holistique, enjeux, dimension.\n"
  + "- Pas de construction systématique en trois points, pas de paragraphes tous de la même longueur, pas d'abus de deux-points, de tirets cadratins, de points-virgules ni de gras. Alterne phrases courtes et longues, enchaîne sans connecteur quand c'est plus net, va droit au fait, hiérarchise au lieu de tout traiter à plat. Préfère le concret (« le dialogue du chapitre 3 sonne faux ») au générique (« la qualité des échanges pourrait être optimisée »).\n"
  + "\n=== ANALYSE D'AUTHENTICITÉ ET D'ORIGINALITÉ DE L'ÉCRITURE ===\n"
  + "Au fil de ton analyse, reste attentif aux signes d'une écriture STANDARDISÉE, impersonnelle ou produite de façon automatique, selon cinq axes : (1) style et langue — uniformité, lissage, formules stéréotypées, absence de voix personnelle ; (2) syntaxe et structure — phrases et paragraphes trop réguliers, transitions mécaniques, plan répétitif ; (3) profondeur et originalité — idées convenues, exemples génériques, peu d'aspérités ou de parti pris ; (4) cohérence narrative ou argumentative — ruptures de ton ou de niveau entre chapitres, dialogues artificiels, incohérences de détail ; (5) régularité des habitudes rédactionnelles — récurrences suspectes, lissage émotionnel.\n"
  + "RÈGLE DE PRUDENCE (impérative) : tu ne déclares JAMAIS catégoriquement qu'un texte « a été produit par une machine ». Tu produis un constat ARGUMENTÉ, tu LOCALISES les passages concernés (chapitre / extrait), tu indiques un DEGRÉ D'INCERTITUDE, et tu distingues trois situations possibles : texte entièrement artificiel ; texte humain fortement remanié ou assisté ; texte authentiquement humain présentant par coïncidence quelques traits standardisés. Beaucoup de textes humains, scolaires ou appliqués, présentent ces traits sans aucune assistance : le doute profite à l'auteur. Ce constat n'est JAMAIS, à lui seul, un motif de rejet ou de refus — c'est un point de vigilance éditoriale. Formule-le dans les rubriques de style/voix, d'originalité et de cohérence, en parlant d'écriture (standardisée, impersonnelle, uniforme), SANS employer les mots « IA » ni « intelligence artificielle » dans le rapport.";

// HIÉRARCHIE & RÉDACTION DU RAPPORT (demande opérateur 27/12/2026, D-148) — pour
// rapprocher le rapport AUTOMATIQUE du rendu d'un éditeur humain (le « rendu chat »
// apprécié), SANS toucher à l'exhaustivité : la prose tranche et hiérarchise, mais
// le TABLEAU D'ANNOTATIONS reste COMPLET (aucune ligne retirée). C'est un gain de
// LISIBILITÉ, jamais une réduction du relevé.
export const REPORT_HIERARCHY_RULES =
  "\n\n=== HIÉRARCHIE & RÉDACTION (au plus près d'un rapport d'éditeur humain) ===\n"
  + "Tu écris comme un éditeur qui TRANCHE, pas comme une liste à plat :\n"
  + "- Ouvre l'évaluation globale par l'ESSENTIEL en quelques phrases : la valeur réelle du texte, puis LE point qui décide (ce qui empêche de publier en l'état). Pas de généralités creuses.\n"
  + "- METS EN AVANT les points BLOQUANTS d'abord : s'il existe des passages incompréhensibles, des mots manquants, des phrases inachevées ou des contresens, regroupe-les en tête (« À traiter en premier »), avec leur page, avant le détail.\n"
  + "- HIÉRARCHISE la gravité : ne traite pas une coquille et un contresens avec le même poids. Dis ce qui est bloquant, important, ou mineur.\n"
  + "- MOTIFS RÉCURRENTS : une même faute qui revient partout se présente UNE fois comme motif à corriger globalement (avec son nombre d'occurrences), au lieu d'être re-commentée une par une dans la prose.\n"
  + "- EXHAUSTIVITÉ PRÉSERVÉE (impératif) : le TABLEAU D'ANNOTATIONS reste COMPLET — CHAQUE anomalie relevée y figure, numérotée, avec sa citation et sa page ; tu n'en retires AUCUNE. La hiérarchie ne concerne QUE la prose de synthèse et le verdict, jamais le tableau.\n"
  + "- Verdict net, proportionné à la lecture réellement faite.";

// Rédaction du rapport (évaluation ET correction). La réponse VISIBLE reste
// bornée à 8192 (plafond universel de sécurité de l'API, cf. test), mais la
// RÉFLEXION APPROFONDIE est élargie le 16/11/2026 (demande opérateur : rapprocher
// la qualité de la lecture en conversation) — elle s'ajoute au max_tokens
// uniquement pour les modèles qui la gèrent (Sonnet/Opus).
const REPORT_MAX_TOKENS = 8000;
// Budget de « réflexion approfondie » pour la rédaction du rapport (1er appel)
// quand le modèle la gère (Sonnet/Opus). max_tokens est élargi en conséquence.
const REPORT_THINK_BUDGET = 8000;

// Rubriques du gabarit ABSENTES du texte produit. Une rubrique est « présente »
// si son intitulé de section apparaît (ex. « ## A. … », « **A.** », « A. … » en
// début de ligne). Sert à garantir qu'un rapport contient TOUTES ses rubriques.
export function missingSectionKeys(reportText: string, keys: string[]): string[] {
  return keys.filter((k) => {
    const esc = k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`(^|\\n)\\s*(#{1,6}\\s*)?\\*{0,2}\\s*${esc}\\s*[.)]`, "i");
    return !re.test(reportText);
  });
}

// Index (dans `text`) du PREMIER intitulé de rubrique parmi `keys`. Sert à ne
// garder, dans une complétion, que le contenu À PARTIR de la rubrique demandée —
// et à jeter tout préambule/« méta » que l'IA aurait ajouté avant (ce qui
// trahirait une rédaction par IA). Renvoie -1 si aucune rubrique demandée.
export function firstSectionHeadingIndex(text: string, keys: string[]): number {
  let best = -1;
  for (const k of keys) {
    const esc = k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`(^|\\n)(\\s*(?:#{1,6}\\s*)?\\*{0,2}\\s*${esc}\\s*[.)])`, "i");
    const m = re.exec(text);
    if (m) {
      const idx = m.index + (m[1] ? m[1].length : 0);
      if (best < 0 || idx < best) best = idx;
    }
  }
  return best;
}

// Borne de sécurité du texte de manuscrit envoyé à l'IA : la fenêtre de contexte
// est limitée (≈ 200 000 tokens). Au-delà du budget, on envoie un EXTRAIT
// REPRÉSENTATIF (début + milieu + fin) plutôt que d'échouer — suffisant pour une
// évaluation d'ensemble ; le rapport le signale.
//
// ⚠️ Le français dense (mots accentués, technique) tokenise BEAUCOUP plus serré
// que l'estimation naïve « 4 caractères ≈ 1 token » : on a mesuré ~1,9 car./token
// (un manuscrit de 500 000 car. atteignait 258 705 tokens et était REFUSÉ). On
// prend donc un ratio prudent d'~2 car./token et une BONNE MARGE : 240 000 car.
// ≈ 120 000 tokens de manuscrit, + le prompt (grille, structure) ≈ 130 000 tokens
// au total, très en deçà des 200 000 — sans risque de « prompt too long ».
// Budget élargi pour lire le manuscrit le plus INTÉGRALEMENT possible avant toute
// troncature, tout en restant SOUS les 200 000 tokens de contexte : en français
// dense (~2 car./token, borne prudente), 300 000 caractères ≈ 150 000 tokens, ce
// qui laisse la place à la grille, aux consignes et à la rédaction. Au-delà, la
// relecture BAT1/BAT2 lit par segments ordonnés ; seule une évaluation d'un
// ouvrage hors-norme pourrait encore être écrêtée (traité côté technique).
// Capacité de lecture en UNE SEULE passe (évaluation et rédaction du rapport).
// Bornée à 300 000 caractères pour rester bien SOUS les 200 000 jetons de contexte
// (la moitié, soit ~150 000 car. de tête, doit tenir avec la réflexion et la
// réponse). La plupart des ouvrages (jusqu'à ~150 pages) sont donc lus EN ENTIER,
// d'un seul tenant — comme en conversation. Au-delà, extrait représentatif
// (tête/milieu/fin) ; pour la CORRECTION, la couverture intégrale reste assurée
// par la lecture en gros blocs (SEGMENT_CHARS) qui alimente le relevé.
export const MANUSCRIT_CHAR_BUDGET = 300_000;
export function capManuscriptText(text: string): { text: string; truncated: boolean } {
  if (text.length <= MANUSCRIT_CHAR_BUDGET) return { text, truncated: false };
  const head = Math.floor(MANUSCRIT_CHAR_BUDGET * 0.5);
  const mid = Math.floor(MANUSCRIT_CHAR_BUDGET * 0.25);
  const tail = MANUSCRIT_CHAR_BUDGET - head - mid;
  const midStart = Math.max(head, Math.floor(text.length / 2 - mid / 2));
  const parts = [
    text.slice(0, head),
    "\n\n[…] (extrait — passage central du manuscrit) [...]\n\n",
    text.slice(midStart, midStart + mid),
    "\n\n[…] (extrait — fin du manuscrit) [...]\n\n",
    text.slice(text.length - tail),
  ];
  return { text: parts.join(""), truncated: true };
}

// FIABILITÉ (demande opérateur) : une relecture par segments n'est « complète »
// que si TOUS les segments attendus ont été effectivement analysés. Sert de
// garde : on ne produit pas un rapport présenté comme intégral sur une lecture
// partielle (après les nouvelles tentatives par segment).
export function isReadingCoverageComplete(covered: number, total: number): boolean {
  return covered >= total;
}

// Récupère le texte du rapport de couverture du BAT PRÉCÉDENT (dernière relecture
// de couverture terminée sur cet ouvrage, autre que le job courant) — pour que le
// BAT2 puisse suivre les corrections effectivement demandées au passage précédent.
async function findPreviousCoverReportText(manuscriptId: string, currentJobId: string): Promise<string | null> {
  return findPreviousReportText(manuscriptId, "couverture", currentJobId);
}
// Rapport de la dernière relecture TERMINÉE d'un type donné sur cet ouvrage (hors
// job courant) — pour que la 2e relecture (BAT2) suive les corrections demandées
// au passage précédent (couverture BAT2 ; ou R2 du manuscrit relit le rapport R1).
async function findPreviousReportText(manuscriptId: string, workType: WorkType, currentJobId: string): Promise<string | null> {
  const prev = await prisma.aiReadingJob.findFirst({
    where: { manuscriptId, workType, status: "termine", id: { not: currentJobId } },
    orderBy: [{ finishedAt: "desc" }, { launchedAt: "desc" }],
  });
  if (!prev) return null;
  // Texte du rapport enregistré SUR le job en priorité : il couvre aussi les
  // rapports DÉPOSÉS (relecture faite hors API, fichier .docx/PDF) dont le
  // format ne se relit pas toujours comme un .docx. Repli : le document produit.
  if (prev.reportText && prev.reportText.trim()) return prev.reportText.slice(0, 12000);
  const ids = Array.isArray(prev.producedDocumentIds) ? (prev.producedDocumentIds as string[]) : [];
  if (!ids.length) return null;
  const version = await prisma.documentVersion.findFirst({ where: { document: { id: ids[0] } }, orderBy: { versionNumber: "desc" } });
  if (!version) return null;
  const { readStoredFile } = await import("./storage.js");
  const buffer = await readStoredFile(version.filePath);
  const text = docxToText(buffer);
  return text ? text.slice(0, 12000) : null; // borne de sécurité (tokens)
}

// Lit le TEXTE du manuscrit source d'un ouvrage (la matière réellement relue) +
// sa pagination, pour le GARDE-FOU anti-fabrication (vérifier qu'une citation
// existe, donner la vraie page). Réutilisé par le dépôt d'un rapport externe et
// par le rattrapage d'anomalies. Pagination .docx = approximative (±1).
export async function readManuscriptSourceForVerify(
  manuscriptId: string,
  workType: string,
  coverPass?: "BAT1" | "BAT2",
): Promise<{ fullText: string; pages: SourcePage[] | null; approx: boolean }> {
  try {
    const version = await resolveAiSourceVersion(manuscriptId, workType, coverPass);
    if (!version) return { fullText: "", pages: null, approx: false };
    const { readStoredFile } = await import("./storage.js");
    const buffer = await readStoredFile(version.filePath);
    if (isPdfBuffer(version.mimeType, buffer)) {
      const ex = await extractPdfText(buffer, MANUSCRIT_CHAR_BUDGET);
      if (ex && ex.text.replace(/\s/g, "").length > 200) {
        return { fullText: ex.text, pages: ex.pageTexts?.length ? buildPagesFromTexts(ex.pageTexts) : null, approx: false };
      }
      return { fullText: "", pages: null, approx: false };
    }
    const name = (version.filePath || "").toLowerCase();
    if ((version.mimeType || "").includes("wordprocessingml") || name.endsWith(".docx")) {
      const text = await docxToTextRobust(buffer);
      let pt: string[] | null = null;
      try { pt = extractDocxPageTexts(buffer); } catch { pt = null; }
      return { fullText: text, pages: pt?.length ? buildPagesFromTexts(pt) : null, approx: !!(pt && pt.length) };
    }
    const prepared = await prepareVisualOrText(version.mimeType, buffer).catch(() => null);
    return { fullText: prepared && prepared.kind === "text" ? prepared.text : "", pages: null, approx: false };
  } catch {
    return { fullText: "", pages: null, approx: false };
  }
}

// DÉPÔT D'UN RAPPORT DE RELECTURE FAIT HORS API (demande opérateur 27/12/2026) —
// « Relire avec Claude (abonnement) puis déposer le rapport ». Le relecteur fait
// la relecture dans le chat Claude (qualité maximale, sans coût API), puis dépose
// le .docx/PDF obtenu. On le transforme en relecture TERMINÉE d'Eclospace :
//   • le fichier est rangé comme pièce d'étape (consultable/téléchargeable) ;
//   • un AiReadingJob « termine » porte le TEXTE du rapport (reportText) → le BAT2
//     le relira (suivi des corrections), exactement comme un rapport produit par
//     l'API ;
//   • si l'IA est configurée, les anomalies sont extraites puis passées au
//     GARDE-FOU (citation vérifiée, vraie page) avant d'alimenter le panneau de
//     validation. Sans clé API, le job et le rapport existent quand même (le
//     rattrapage d'anomalies, lui aussi vérifié, prendra le relais plus tard).
export async function ingestDepositedReport(params: {
  manuscriptId: string;
  workType: WorkType;
  coverPass?: "BAT1" | "BAT2";
  fileBuffer: Buffer;
  fileName: string;
  mimeType: string;
  userId: string;
  ip?: string;
}): Promise<{ jobId: string; anomalies: number; verified: boolean }> {
  const manuscript = await prisma.manuscript.findFirst({ where: { id: params.manuscriptId, deletedAt: null }, select: { id: true, manuscriptNumber: true, title: true } });
  if (!manuscript) throw new AiRunError("not_found", "Manuscrit introuvable.");
  if (params.fileBuffer.length === 0) throw new AiRunError("empty_file", "Le fichier déposé est vide.");

  // Texte du rapport déposé (sert au BAT2 et à l'extraction d'anomalies).
  let reportText = "";
  const name = (params.fileName || "").toLowerCase();
  if (isPdfBuffer(params.mimeType, params.fileBuffer)) {
    const ex = await extractPdfText(params.fileBuffer, 400_000);
    reportText = ex?.text ?? "";
  } else if ((params.mimeType || "").includes("wordprocessingml") || name.endsWith(".docx")) {
    reportText = await docxToTextRobust(params.fileBuffer);
  } else {
    const prepared = await prepareVisualOrText(params.mimeType, params.fileBuffer).catch(() => null);
    reportText = prepared && prepared.kind === "text" ? prepared.text : "";
  }
  reportText = reportText.trim();
  if (reportText.replace(/\s/g, "").length < 50) {
    throw new AiRunError("report_unreadable", "Le rapport déposé n'a pas de texte exploitable (PDF scanné/image ?). Déposez un .docx ou un PDF dont le texte est sélectionnable.");
  }

  // Range le fichier déposé tel quel (pièce d'étape consultable).
  const stored = await storeFile(params.fileBuffer, `rapport-relecture-depose-${params.workType}-${manuscript.manuscriptNumber}-${params.fileName}`);
  const label = params.workType === "correction_2" ? "BAT2" : "BAT1";
  const doc = await prisma.document.create({
    data: {
      entityType: "manuscript", entityId: manuscript.id, category: "piece_etape", confidentiality: "interne",
      title: `Rapport de relecture (déposé) — ${label}`, createdBy: params.userId, updatedBy: params.userId,
      versions: { create: { versionNumber: 1, filePath: stored.filePath, fileSize: stored.fileSize, mimeType: params.mimeType || "application/octet-stream", sha256Hash: stored.sha256Hash, status: "draft", changeSummary: "Rapport de relecture déposé (relecture faite hors API).", uploadedBy: params.userId } },
    },
  });

  const prompt = await prisma.aiPrompt.findUnique({ where: { workType: params.workType } }).catch(() => null);
  const job = await prisma.aiReadingJob.create({
    data: {
      manuscriptId: manuscript.id, workType: params.workType,
      coverPass: params.workType === "couverture" ? (params.coverPass ?? "BAT1") : null,
      promptKey: params.workType, promptVersion: prompt?.version ?? 0, model: "depot-externe",
      editorRecommendation: "Rapport de relecture déposé (relecture faite hors API).",
      status: "termine", finishedAt: new Date(), reportVersion: 1, costEstimate: 0,
      reportText, producedDocumentIds: [doc.id], launchedBy: params.userId,
    },
  });
  await writeAuditLog({ userId: params.userId, action: "create", entityType: "ai_reading_job", entityId: job.id, newValues: { deposited: true, workType: params.workType, manuscriptId: manuscript.id, documentId: doc.id }, ipAddress: params.ip ?? null });

  // Anomalies (si l'IA est configurée) : extraction du rapport + GARDE-FOU.
  let anomalies = 0;
  let verified = false;
  try {
    const cfg = await loadConfig();
    const apiKey = readApiKey(cfg);
    if (cfg.enabled && apiKey && (params.workType === "correction_1" || params.workType === "correction_2" || params.workType === "couverture")) {
      const client = new Anthropic({ apiKey });
      const modelId = resolveModelId(cfg.models[params.workType]);
      const ex = await extractAnomaliesFromReport(client, modelId, reportText);
      let list = ex.anomalies;
      const src = await readManuscriptSourceForVerify(manuscript.id, params.workType, params.coverPass);
      if (src.fullText) { list = verifyAnomalies(list, { fullText: src.fullText, pages: src.pages, pagesApprox: src.approx }).kept; verified = true; }
      if (list.length) await saveAnomalies(job.id, manuscript.id, list);
      anomalies = list.length;
    }
  } catch (e) {
    console.error(`[depot-rapport] extraction des anomalies échouée job=${job.id} :`, e instanceof Error ? e.message : e);
  }
  return { jobId: job.id, anomalies, verified };
}

// Identité visuelle « Noir souverain » d'Éclosion (charte, D-022) appliquée au
// rapport : or = marque/accent, noir = titres/structure, ivoire = zébrures de
// tableau. Aucun bleu (l'ancien rendu utilisait le bleu par défaut de Word).
const ECL = { or: "D9B21A", orDark: "9A7A12", noir: "0B0B0C", ink: "222222", grey: "5B6472", ivoire: "FAF8F2", line: "E7E2D4", white: "FFFFFF" };
const FONT = "Calibri";

// Découpe un texte en fragments gras/normaux (**gras** Markdown) → TextRun[].
function inlineRuns(text: string, opts: { color?: string; size?: number; bold?: boolean } = {}): TextRun[] {
  const size = opts.size ?? 21;
  const color = opts.color ?? ECL.ink;
  const runs: TextRun[] = [];
  for (const part of text.split(/(\*\*[^*]+\*\*)/g)) {
    if (!part) continue;
    const m = /^\*\*([^*]+)\*\*$/.exec(part);
    const clean = (m ? m[1] : part).replace(/\*\*/g, "").replace(/\s+$/, (s) => s);
    runs.push(new TextRun({ text: clean, bold: opts.bold || Boolean(m), color, size, font: FONT }));
  }
  return runs.length ? runs : [new TextRun({ text: "", size, font: FONT })];
}

function splitCells(line: string): string[] {
  return line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
}

// Jauge visuelle d'un score (« 16/20 », « 8/10 ») : le chiffre + une barre en
// blocs (portion atteinte en or, reste en gris clair), à la manière des modèles
// maison. Renvoie null si la cellule n'est pas un score.
function scoreRuns(text: string): TextRun[] | null {
  const m = /^\s*(\d+(?:[.,]\d+)?)\s*\/\s*(10|20)\s*$/.exec(text);
  if (!m) return null;
  const val = parseFloat(m[1].replace(",", "."));
  const max = Number(m[2]);
  const units = 10;
  const filled = Math.max(0, Math.min(units, Math.round((val / max) * units)));
  return [
    new TextRun({ text: `${m[1]}/${m[2]}  `, bold: true, color: ECL.orDark, size: 19, font: FONT }),
    new TextRun({ text: "█".repeat(filled), color: ECL.or, size: 19, font: FONT }),
    new TextRun({ text: "█".repeat(units - filled), color: ECL.line, size: 19, font: FONT }),
  ];
}

// Un tableau « clé : valeur » (ex. Identification : Élément | Détail) — à
// rendre en TEXTE plutôt qu'en tableau à colonnes étroites (qui empile le texte
// sur de nombreuses lignes et gaspille du papier à l'impression).
function isKeyValueTable(rows: string[][]): boolean {
  if (rows.length < 2 || (rows[0]?.length ?? 0) !== 2) return false;
  const h0 = (rows[0][0] || "").toLowerCase();
  const h1 = (rows[0][1] || "").toLowerCase();
  return /d[ée]tail|valeur|information|renseignement/.test(h1) || /^(élément|information|champ|rubrique|document|donnée)/.test(h0);
}

// Rendu « clé : valeur » compact (une ligne par entrée), sans tableau.
function keyValueBlock(rows: string[][]): Paragraph[] {
  return rows.slice(1).map((r) => new Paragraph({
    spacing: { after: 60 },
    children: [
      new TextRun({ text: (r[0] || "").replace(/\*\*/g, "").trim() + " : ", bold: true, color: ECL.noir, size: 20, font: FONT }),
      ...inlineRuns((r[1] || "").trim(), { color: ECL.ink, size: 20 }),
    ],
  }));
}

// Largeur utile d'une page A4 portrait (marges 1440 twips de chaque côté).
const PAGE_W = 9026;
// Largeur utile en PAYSAGE (tableau d'annotations large) — calée pour tenir aussi
// bien en A4 qu'en Letter paysage, moins les marges. Sert à donner aux colonnes du
// tableau large de VRAIES largeurs (sans quoi certains lecteurs — mobiles, Google,
// LibreOffice — affichaient le tableau VIDE / masqué).
const PAGE_W_LANDSCAPE = 12800;

// Largeurs de colonnes (DXA), calées sur le MODÈLE de rapport apprécié (BAT1) :
// N° et Sévérité très étroits ; colonnes de texte (Élément, Constat, Correction)
// et « Statut »/« Justification » GÉNÉREUSES pour que les mots ne soient pas
// coupés et que les cases restent lisibles. Chaque colonne a un minimum propre à
// son type. Si la somme dépasse la largeur de page (tableau d'annotations à 8
// colonnes), le tableau s'étend au-delà (comme le modèle BAT1), plutôt que de
// comprimer les cases à la largeur de la page.
function columnWidths(header: string[], pageW: number): number[] {
  const spec = header.map((h) => {
    const t = h.toLowerCase().trim();
    if (/^n°|^n$/.test(t)) return { min: 900, weight: 0.5 }; // numéro : doit tenir 3-4 chiffres (au-delà de 99 annotations) + marges de cellule
    if (/s[ée]v/.test(t)) return { min: 680, weight: 0.5 }; // « C1/C2/C3/S »
    if (/statut/.test(t)) return { min: 1450, weight: 1.2 }; // « À corriger » sur une ligne
    if (/page|emplacement/.test(t)) return { min: 1300, weight: 1.2 };
    if (/justif/.test(t)) return { min: 1900, weight: 1.9 };
    if (/commentaire|explication|observation|constat|recommandation|correction|texte original|[ée]l[ée]ment|d[ée]tail|améliorat|demand/.test(t)) return { min: 2200, weight: 2.6 };
    if (/coef|^note|^\/1|^\/2|note ?\//.test(t)) return { min: 1000, weight: 0.9 }; // colonnes de note
    return { min: 1500, weight: 1.5 };
  });
  const sumW = spec.reduce((a, b) => a + b.weight, 0) || 1;
  return spec.map((s) => Math.max(s.min, Math.round((pageW * s.weight) / sumW)));
}

// Tableau (ex. grille d'évaluation) : en-tête noir/texte blanc, zébrure ivoire,
// colonnes numériques centrées, filets discrets — rendu maison Éclosion.
// Mode AUTOFIT : Word élargit une colonne pour NE PAS couper les mots, tout en
// partant des largeurs préférées (présentation harmonisée). Marges de cellule
// généreuses (les cases « respirent ») et lignes non scindées entre deux pages.
const CELL_MARGINS = { top: 80, bottom: 80, left: 150, right: 150 };

// Pastille de SÉVÉRITÉ (C1/C2/C3/S) dans les annotations de correction : fond
// doux + texte coloré en gras, aux COULEURS SÉMANTIQUES DE LA CHARTE ÉCLOSION
// (jamais de bleu). On garde la structure de tableau soignée demandée par
// l'opérateur, mais on maintient l'identité visuelle de la maison.
// C1 bloquante = rouge critique #B23A2E · C2 importante = ambre retard #B87400 ·
// C3 mineure = gris neutre · S suggestion = or de la marque (ce n'est pas une erreur).
function severityBadge(value: string): { fill: string; color: string } | null {
  const t = (value || "").trim();
  if (t.length > 24) return null;
  if (/^C1\b/i.test(t)) return { fill: "F6E4E1", color: "B23A2E" }; // rouge critique
  if (/^C2\b/i.test(t)) return { fill: "FBEEDA", color: "B87400" }; // ambre important
  if (/^C3\b/i.test(t)) return { fill: "EFEDE6", color: ECL.grey }; // gris neutre mineur
  if (/^S\b/.test(t)) return { fill: "FAF8F2", color: ECL.orDark }; // or doux suggestion
  return null;
}

// Un tableau est « large » dès qu'il a 5 colonnes ou plus (annotations de
// correction, suivi des corrections) : il passe en PAYSAGE et surtout en
// AJUSTEMENT AUTOMATIQUE AU CONTENU (chaque colonne prend la largeur de son texte
// le plus long — rien n'est coupé, « Sévérité » a sa place). Un tableau étroit
// (≤ 4 colonnes, ex. grille de notation) garde des largeurs proportionnées et
// occupe la page.
function tableIsWide(rows: string[][]): boolean {
  return (rows[0]?.length ?? 0) >= 5;
}

function buildTable(rows: string[][]): Table {
  const b = { style: BorderStyle.SINGLE, size: 2, color: ECL.line };
  const borders = { top: b, bottom: b, left: b, right: b };
  const header = rows[0] ?? [];
  const wide = tableIsWide(rows);
  // FIABILITÉ D'AFFICHAGE (demande opérateur 18/11/2026) : CHAQUE tableau reçoit de
  // VRAIES largeurs de colonnes + une mise en page FIXE. Un tableau LARGE
  // (annotations) part en paysage et occupe la largeur paysage ; un tableau étroit
  // occupe la largeur portrait. Sans largeurs explicites, certains lecteurs
  // (mobiles, Google, LibreOffice) affichaient le tableau VIDE / masqué. Le texte
  // revient à la ligne dans chaque case (jamais coupé).
  const widths = columnWidths(header, wide ? PAGE_W_LANDSCAPE : PAGE_W);
  const cellWidth = (ci: number) => ({ size: widths[ci] ?? 1500, type: WidthType.DXA });
  const numericCol = (ci: number) => /coef|^note|^\/1|^\/2/.test((header[ci] || "").toLowerCase().trim());
  const headRow = new TableRow({
    tableHeader: true,
    cantSplit: true,
    children: header.map((h, ci) => new TableCell({
      width: cellWidth(ci),
      shading: { fill: ECL.noir, color: "auto", type: "clear" as never },
      margins: CELL_MARGINS,
      borders,
      children: [new Paragraph({ children: inlineRuns(h, { color: ECL.white, size: 19, bold: true }) })],
    })),
  });
  const dataRows = rows.slice(1).map((r, i) => new TableRow({
    cantSplit: true,
    children: r.map((c, ci) => {
      const gauge = scoreRuns(c); // jauge visuelle si la cellule est un score
      const sev = gauge ? null : severityBadge(c); // pastille de sévérité (C1/C2/C3/S)
      return new TableCell({
        width: cellWidth(ci),
        shading: { fill: sev ? sev.fill : i % 2 ? ECL.ivoire : ECL.white, color: "auto", type: "clear" as never },
        margins: CELL_MARGINS,
        borders,
        children: [new Paragraph({
          alignment: gauge || sev || numericCol(ci) ? AlignmentType.CENTER : AlignmentType.LEFT,
          children: gauge ?? (sev ? inlineRuns(c, { color: sev.color, size: 19, bold: true }) : inlineRuns(c, { color: numericCol(ci) ? ECL.orDark : ECL.ink, size: 19, bold: numericCol(ci) })),
        })],
      });
    }),
  }));
  // Largeur de table = somme des colonnes, en DXA (valeur numérique VALIDE, lue
  // par tous les lecteurs). On n'utilise JAMAIS une largeur en pourcentage « 100% »
  // (valeur non numérique que les lecteurs stricts interprètent comme 0 → tableau
  // vide). Mise en page FIXE : les largeurs de colonnes sont respectées partout.
  const total = widths.reduce((a, w) => a + w, 0);
  return new Table({ width: { size: total, type: WidthType.DXA }, columnWidths: widths, layout: TableLayoutType.FIXED, rows: [headRow, ...dataRows] });
}

// Rendu .docx du rapport, aux couleurs Éclosion. Interprète le Markdown produit
// par le relecteur : titres (#/##/###), gras (**…**), listes à puces (- …) et
// tableaux (| … |). En-tête et pied maison ; titres de section soulignés d'or.
export async function renderReportDocx(reportTitle: string, body: string, opts: { entete?: boolean } = {}): Promise<Buffer> {
  const entete = opts.entete ?? true;
  // En-tête maison « papier à en-tête » : présent par défaut ; omis (impression
  // « sans en-tête », ex. sur papier pré-imprimé) quand entete = false. Le titre
  // du rapport reste, lui, toujours affiché.
  const children: (Paragraph | Table)[] = entete
    ? [
        new Paragraph({ spacing: { after: 20 }, children: [new TextRun({ text: "ÉCLOSION ÉDITION", bold: true, size: 30, color: ECL.noir, font: FONT })] }),
        new Paragraph({ spacing: { after: 60 }, children: [new TextRun({ text: "Direction éditoriale — Service de relecture", size: 18, color: ECL.grey, font: FONT })] }),
        // Filet noir souligné d'or (rappel de la charte).
        new Paragraph({ border: { bottom: { style: BorderStyle.SINGLE, size: 18, color: ECL.noir, space: 1 } }, spacing: { after: 40 } }),
        new Paragraph({ border: { bottom: { style: BorderStyle.SINGLE, size: 10, color: ECL.or, space: 1 } }, spacing: { after: 200 } }),
        new Paragraph({ spacing: { after: 200 }, children: [new TextRun({ text: reportTitle, bold: true, size: 32, color: ECL.noir, font: FONT })] }),
      ]
    : [new Paragraph({ spacing: { after: 200 }, children: [new TextRun({ text: reportTitle, bold: true, size: 32, color: ECL.noir, font: FONT })] })];

  // Index des tableaux LARGES (à placer en paysage pour l'impression).
  const wideTableIdx = new Set<number>();

  const lines = body.split("\n");
  let i = 0;
  while (i < lines.length) {
    const line = lines[i].replace(/\s+$/, "");
    if (!line.trim()) { children.push(new Paragraph({ spacing: { after: 40 }, children: [] })); i++; continue; }

    // Tableau Markdown : ligne d'en-tête suivie d'une ligne de séparation ---.
    const isTableSep = i + 1 < lines.length && /^\s*\|?[\s:|-]+\|?\s*$/.test(lines[i + 1]) && lines[i + 1].includes("-");
    if (line.includes("|") && isTableSep) {
      const rows: string[][] = [splitCells(line)];
      i += 2;
      while (i < lines.length && lines[i].includes("|") && lines[i].trim()) { rows.push(splitCells(lines[i])); i++; }
      // Identification / infos document (clé : valeur) → texte compact ; sinon
      // vrai tableau à largeurs fixes.
      if (isKeyValueTable(rows)) { for (const p of keyValueBlock(rows)) children.push(p); }
      else { if (tableIsWide(rows)) wideTableIdx.add(children.length); children.push(buildTable(rows)); }
      children.push(new Paragraph({ spacing: { after: 120 }, children: [] }));
      continue;
    }

    const h = line.match(/^(#{1,3})\s+(.*)$/);
    if (h) {
      const level = h[1].length;
      const txt = h[2].replace(/\*\*/g, "");
      if (level === 1) {
        children.push(new Paragraph({ spacing: { before: 280, after: 90 }, border: { bottom: { style: BorderStyle.SINGLE, size: 8, color: ECL.or, space: 3 } }, children: [new TextRun({ text: txt, bold: true, size: 26, color: ECL.noir, font: FONT })] }));
      } else if (level === 2) {
        children.push(new Paragraph({ spacing: { before: 170, after: 50 }, children: [new TextRun({ text: txt, bold: true, size: 22, color: ECL.orDark, font: FONT })] }));
      } else {
        children.push(new Paragraph({ spacing: { before: 130, after: 40 }, children: [new TextRun({ text: txt, bold: true, size: 20, color: ECL.noir, font: FONT })] }));
      }
      i++;
      continue;
    }

    const bullet = line.match(/^\s*[-*•]\s+(.*)$/);
    if (bullet) {
      children.push(new Paragraph({ bullet: { level: 0 }, spacing: { after: 30 }, children: inlineRuns(bullet[1], { color: ECL.ink, size: 21 }) }));
      i++;
      continue;
    }

    children.push(new Paragraph({ alignment: AlignmentType.JUSTIFIED, spacing: { after: 70 }, children: inlineRuns(line, { color: ECL.ink, size: 21 }) }));
    i++;
  }

  // Pied de page maison.
  children.push(new Paragraph({ border: { top: { style: BorderStyle.SINGLE, size: 6, color: ECL.line, space: 6 } }, spacing: { before: 260 }, children: [new TextRun({ text: "Ce rapport est un avis argumenté du relecteur d'Éclosion Édition ; il ne constitue pas une décision éditoriale finale.", italics: true, size: 16, color: ECL.grey, font: FONT })] }));

  // Découpage en SECTIONS : la prose reste en PORTRAIT ; chaque tableau LARGE
  // (annotations BAT1/BAT2) part dans sa propre section en PAYSAGE, où il tient
  // entièrement et s'imprime sans cases serrées. Les rapports sans tableau large
  // (évaluation : grille à 2 colonnes) restent intégralement en portrait.
  const landscape = { page: { size: { orientation: PageOrientation.LANDSCAPE } } };
  const sections: { properties?: typeof landscape; children: (Paragraph | Table)[] }[] = [];
  let buf: (Paragraph | Table)[] = [];
  for (let k = 0; k < children.length; k++) {
    if (wideTableIdx.has(k)) {
      if (buf.length) { sections.push({ children: buf }); buf = []; }
      sections.push({ properties: landscape, children: [children[k]] });
    } else {
      buf.push(children[k]);
    }
  }
  if (buf.length) sections.push({ children: buf });
  if (sections.length === 0) sections.push({ children });

  const doc = new Document({
    styles: { default: { document: { run: { font: FONT, size: 21, color: ECL.ink } } } },
    sections,
  });
  return Packer.toBuffer(doc);
}

// Rendu .docx d'un manuscrit corrigé : titre + le texte tel quel, paragraphe
// par paragraphe (pas d'interprétation « markdown »).
async function renderManuscriptDocx(docTitle: string, body: string): Promise<Buffer> {
  const children: Paragraph[] = [new Paragraph({ children: [new TextRun({ text: docTitle, bold: true, size: 26 })] }), new Paragraph({ text: "" })];
  for (const line of body.split("\n")) {
    children.push(new Paragraph({ text: line }));
  }
  const doc = new Document({ sections: [{ children }] });
  return Packer.toBuffer(doc);
}

// Découpe un texte en tranches d'au plus maxChars, sur des frontières de
// paragraphe (pour ne pas couper une phrase au milieu). Permet de corriger un
// gros manuscrit chapitre par chapitre sans dépasser les limites de l'API.
function chunkText(text: string, maxChars: number): string[] {
  const paras = text.split(/\n/);
  const chunks: string[] = [];
  let cur = "";
  for (const p of paras) {
    if (cur.length + p.length + 1 > maxChars && cur) {
      chunks.push(cur);
      cur = "";
    }
    // Un paragraphe unique plus long que la tranche : on le coupe brutalement.
    if (p.length > maxChars) {
      for (let i = 0; i < p.length; i += maxChars) chunks.push(p.slice(i, i + maxChars));
      continue;
    }
    cur += (cur ? "\n" : "") + p;
  }
  if (cur) chunks.push(cur);
  return chunks;
}

export interface AiRunParams {
  manuscriptId: string;
  workType: WorkType;
  editorRecommendation?: string;
  stepCode?: string;
  // Passage BAT pour la relecture de couverture : "BAT1" (1ᵉʳ passage) ou
  // "BAT2" (2ᵉ passage, avec suivi des corrections du BAT précédent).
  coverPass?: "BAT1" | "BAT2";
  // Évaluation : type de manuscrit choisi par le relecteur pour adapter la
  // GRILLE transmise à l'IA. Sinon (absent), on retombe sur le domaine de
  // l'ouvrage. Doit rester cohérent avec le sélecteur de la remise manuelle.
  gridGenreId?: string | null;
  // Moteur de correction éditoriale : type d'ouvrage (pilote la grille de
  // contrôle) et support analysé. Le n° de relecture est porté par le workType
  // (correction_1 = R1, correction_2 = R2 ; couverture via coverPass).
  bookTypeCode?: string | null;
  support?: string | null;
  userId: string;
  ip?: string;
}

// Source de la relecture IA selon le PASSAGE du circuit de correction. Le
// circuit va du manuscrit à corriger à la version corrigée finale, en passant
// par la version INTÉGRÉE du 1er passage (rendu de l'intégrateur). On lit donc
// la bonne matière à chaque fois :
//   • BAT1 (correction_1) → « Manuscrit à corriger » (VC1), sinon le manuscrit ;
//   • BAT2 (correction_2) → la VERSION INTÉGRÉE du 1er passage (integration_1),
//     sinon le manuscrit à corriger, sinon le manuscrit — JAMAIS repartir de
//     l'original quand l'intégration du BAT1 existe ;
//   • Couverture          → « Couvertures à corriger » (VC1 : 1ère/dos/4ème),
//     sinon un fichier de couverture, sinon le manuscrit (textes de couverture).
// Les autres travaux (évaluation, expertise, réécriture) lisent le manuscrit.
type AiSourceSpec = { titlePrefix: string } | { category: string };
function aiSourceChain(workType: string, coverPass?: "BAT1" | "BAT2"): AiSourceSpec[] {
  switch (workType) {
    case "couverture":
      // 2ᵉ passage (BAT2) : on lit d'abord le RETOUR de l'infographe (couverture
      // intégrée), jamais les couvertures d'origine quand cette intégration
      // existe — symétrique du texte (correction_2 lit la version intégrée).
      return coverPass === "BAT2"
        ? [{ titlePrefix: "[correction:couverture_integration_1]" }, { titlePrefix: "[vc1:couvertures]" }, { category: "couverture" }, { category: "manuscrit" }]
        : [{ titlePrefix: "[vc1:couvertures]" }, { category: "couverture" }, { category: "manuscrit" }];
    case "correction_2":
      return [{ titlePrefix: "[correction:integration_1]" }, { titlePrefix: "[vc1:manuscrit]" }, { category: "manuscrit" }];
    case "correction_1":
      return [{ titlePrefix: "[vc1:manuscrit]" }, { category: "manuscrit" }];
    default:
      return [{ category: "manuscrit" }];
  }
}
function noSourceMessage(workType: string): string {
  if (workType === "couverture") return "Aucun fichier de couverture ni manuscrit n'a été déposé pour cet ouvrage.";
  if (workType === "correction_2") return "Aucune version à relire : déposez le manuscrit (ou la version intégrée du 1er passage) avant de lancer la relecture BAT2.";
  return "Aucun fichier manuscrit n'a été déposé pour cet ouvrage.";
}
export async function resolveAiSourceVersion(manuscriptId: string, workType: string, coverPass?: "BAT1" | "BAT2") {
  const chain = aiSourceChain(workType, coverPass);
  for (let i = 0; i < chain.length; i++) {
    const spec = chain[i];
    const where = "titlePrefix" in spec
      ? { entityType: "manuscript", entityId: manuscriptId, category: "piece_etape" as never, deletedAt: null, title: { startsWith: spec.titlePrefix } }
      : { entityType: "manuscript", entityId: manuscriptId, category: spec.category as never, deletedAt: null };
    const doc = await prisma.document.findFirst({
      where,
      orderBy: { createdAt: "desc" },
      select: { versions: { orderBy: { versionNumber: "desc" }, take: 1, select: { filePath: true, mimeType: true, versionNumber: true } } },
    });
    // isPreferredSource = la source PRIORITAIRE de la chaîne a été trouvée (index 0) :
    // pour un BAT2, c'est la VERSION INTÉGRÉE du 1er passage. Si on a dû se rabattre
    // (index > 0), le relecteur travaille sur une version non intégrée — à signaler
    // explicitement dans le rapport, jamais en silence (règle « erreurs explicites »).
    if (doc?.versions[0]) return { ...doc.versions[0], isPreferredSource: i === 0 };
  }
  return undefined;
}

// PRÉ-VOL (rapide, sans appel IA) : valide la configuration et crée le job
// « en cours ». Les erreurs (IA désactivée, pas de clé, manuscrit/fichier/prompt
// manquant) reviennent IMMÉDIATEMENT à l'utilisateur. L'analyse elle-même, qui
// peut être longue, est lancée séparément par executeAiReading — en arrière-plan
// — pour ne pas dépasser le délai de la requête web (cause des erreurs 504).
export async function startAiReading(params: AiRunParams): Promise<{ jobId: string }> {
  const cfg = await loadConfig();
  if (!cfg.enabled) throw new AiRunError("ai_disabled", "L'IA éditoriale est désactivée. Activez-la dans Paramètres.");
  if (!readApiKey(cfg)) throw new AiRunError("no_api_key", "Aucune clé API configurée.");

  const manuscript = await prisma.manuscript.findFirst({ where: { id: params.manuscriptId, deletedAt: null }, select: { id: true } });
  if (!manuscript) throw new AiRunError("not_found", "Manuscrit introuvable.");

  const prompt = await prisma.aiPrompt.findUnique({ where: { workType: params.workType } });
  if (!prompt) throw new AiRunError("no_prompt", "Aucun prompt configuré pour ce type de travail.");

  // Vérifie tout de suite qu'un fichier source existe (requête légère).
  const src = await resolveAiSourceVersion(manuscript.id, params.workType, params.coverPass);
  if (!src) throw new AiRunError("no_manuscript_file", noSourceMessage(params.workType));

  const modelId = resolveModelId(cfg.models[params.workType]);
  const job = await prisma.aiReadingJob.create({
    data: {
      manuscriptId: manuscript.id,
      workType: params.workType,
      coverPass: params.workType === "couverture" ? (params.coverPass ?? "BAT1") : null,
      stepCode: params.stepCode ?? null,
      promptKey: params.workType,
      promptVersion: prompt.version,
      model: modelId,
      editorRecommendation: params.editorRecommendation ?? null,
      status: "en_cours",
      launchedBy: params.userId,
    },
  });
  return { jobId: job.id };
}

// Annulation COOPÉRATIVE (demande opérateur 17/10 : « je clique Stopper mais
// "en cours" continue »). Le bouton « Stopper » met le job à un statut ≠
// « en_cours ». Le runner tourne en arrière-plan, sans signal d'arrêt partagé :
// on l'arrête donc en vérifiant ce statut aux POINTS D'ÉTAPE (entre deux appels
// coûteux). Dès que le job n'est plus « en cours » (arrêté par l'opérateur ou
// déclaré interrompu), on lève AiCancelledError pour cesser immédiatement les
// appels suivants — plus de crédit consommé après un arrêt.
class AiCancelledError extends Error {
  constructor() {
    super("Lancement arrêté.");
    this.name = "AiCancelledError";
  }
}
async function throwIfCancelled(jobId: string): Promise<void> {
  const j = await prisma.aiReadingJob.findUnique({ where: { id: jobId }, select: { status: true } }).catch(() => null);
  if (!j || j.status !== "en_cours") throw new AiCancelledError();
}

// EXÉCUTION (longue) — à lancer en arrière-plan après startAiReading. Ne relance
// JAMAIS d'exception : succès comme échec sont consignés sur le job (que le
// lanceur suit par rafraîchissement). Un PDF de plus de 100 pages (refusé par
// l'API) donne un message clair invitant à déposer un .docx.
export async function executeAiReading(jobId: string, params: AiRunParams): Promise<void> {
  try {
    const cfg = await loadConfig();
    const apiKey = readApiKey(cfg);
    if (!apiKey) throw new AiRunError("no_api_key", "Aucune clé API configurée.");

    const manuscript = await prisma.manuscript.findFirst({
      where: { id: params.manuscriptId, deletedAt: null },
      include: { genre: true, collection: true, workContributors: { include: { partner: true }, orderBy: { displayOrder: "asc" } } },
    });
    if (!manuscript) throw new AiRunError("not_found", "Manuscrit introuvable.");

    const prompt = await prisma.aiPrompt.findUnique({ where: { workType: params.workType } });
    if (!prompt) throw new AiRunError("no_prompt", "Aucun prompt configuré pour ce type de travail.");

    const modelId = resolveModelId(cfg.models[params.workType]);
    const job = { id: jobId };
    // Avancement — PHASE 1 (rapport) : on affiche un libellé dès le départ pour
    // que l'opérateur ne reste pas devant un « En cours… » muet. Le pourcentage
    // précis arrive à la PHASE 2 (manuscrit corrigé), découpée en tranches.
    await prisma.aiReadingJob.update({
      where: { id: jobId },
      data: { progressLabel: "Analyse du manuscrit et rédaction du rapport…", progressDone: null, progressTotal: null, progressAt: new Date() },
    }).catch(() => {});

    // Récupère le fichier source (dernière version déposée) en lisant la BONNE
    // matière selon le passage : BAT1 = manuscrit à corriger ; BAT2 = version
    // INTÉGRÉE du 1er passage ; couverture = couvertures à corriger (cf.
    // resolveAiSourceVersion / aiSourceChain).
    const version = await resolveAiSourceVersion(manuscript.id, params.workType, params.coverPass);
    if (!version) {
      throw new AiRunError("no_manuscript_file", noSourceMessage(params.workType));
    }
    const { readStoredFile } = await import("./storage.js");
    const buffer = await readStoredFile(version.filePath);
    // PDF : on tente d'abord d'en EXTRAIRE le texte (permet d'analyser les PDF
    // de plus de 100 pages, refusés par l'IA en pièce jointe). Si le PDF n'a pas
    // de texte exploitable (scanné/image), on retombe sur l'envoi du PDF tel quel.
    let prepared: ManuscriptInput;
    // Texte PAGE PAR PAGE de la source (pagination réelle) pour le garde-fou
    // anti-fabrication : il permet de donner la VRAIE page d'une citation.
    let sourcePageTexts: string[] | null = null;
    // Fiabilité de la pagination : EXACTE pour un PDF (page = page), APPROXIMATIVE
    // pour un .docx (reconstruite via les repères lastRenderedPageBreak de Word,
    // ±1 page) → on la présentera alors « page ≈ N (à confirmer) », jamais une
    // page exacte fausse.
    let sourcePagesApprox = false;
    if (isPdfBuffer(version.mimeType, buffer)) {
      const extracted = await extractPdfText(buffer, MANUSCRIT_CHAR_BUDGET);
      if (extracted && extracted.text.replace(/\s/g, "").length > 200) {
        // Le texte extrait est déjà plafonné par extractPdfText (budget) ; il
        // repasse par capManuscriptText plus bas pour la marge finale.
        prepared = { kind: "text", text: extracted.text };
        sourcePageTexts = extracted.pageTexts && extracted.pageTexts.length ? extracted.pageTexts : null;
      } else {
        // PDF SANS texte exploitable (scanné/image) : on l'envoie tel quel, mais
        // un PDF-image volumineux ferait exploser la fenêtre de contexte (chaque
        // page ≈ 1 500–2 000 tokens en vision). Au-delà d'un seuil prudent, on
        // refuse PROPREMENT avec un message clair plutôt qu'une erreur brute 400.
        const pages = extracted?.pages ?? Math.ceil(buffer.length / 120_000); // ~120 Ko/page à défaut
        const tooHeavy = buffer.length > 24 * 1024 * 1024; // au-delà, le PDF brut dépasse la limite d'API (base64 ≈ 32 Mo)
        const IMAGE_PAGE_CAP = 30; // au-delà, trop d'images pour la vision → on préfère demander du texte
        if (tooHeavy || pages > 80) {
          // Le PDF brut est trop lourd/long pour être transmis tel quel. Plutôt que
          // de refuser d'emblée, on tente de FAIRE LIRE le document par l'IA en le
          // convertissant en IMAGES redimensionnées (vision) — idéal pour une
          // couverture haute définition. On ne le fait que si le nombre de pages
          // reste raisonnable (sinon trop de jetons vision).
          const images = pages <= IMAGE_PAGE_CAP ? await extractPdfImages(buffer, { maxPages: IMAGE_PAGE_CAP, maxDim: 1600 }) : null;
          if (images && images.length > 0) {
            prepared = { kind: "images", images };
          } else if (await pdfIsPasswordProtected(buffer)) {
            // Vraie cause « crypté » : PDF protégé par mot de passe → illisible
            // sans la clé. Message précis plutôt qu'un vague « trop volumineux ».
            throw new AiRunError(
              "pdf_encrypted",
              "Ce PDF est protégé par mot de passe : le relecteur ne peut pas l'ouvrir. Fournissez une version NON protégée (ou exportez la couverture en JPEG/PNG), puis relancez.",
            );
          } else {
            // Impossible de convertir : message CLAIR selon la vraie cause (trop de
            // pages OU fichier trop lourd). On n'affiche plus « 1 pages … trop
            // volumineux » (contradictoire). « Fichier » vaut aussi pour une couverture.
            const sizeMo = (buffer.length / (1024 * 1024)).toFixed(1);
            const reason = pages > IMAGE_PAGE_CAP
              ? `il compte ${pages} pages, trop pour l'analyse directe par l'IA`
              : `il est trop lourd (${sizeMo} Mo) et n'a pas pu être converti pour l'IA`;
            throw new AiRunError(
              "manuscript_too_large",
              `Ce fichier est un PDF « image » (texte non sélectionnable) : ${reason}. Fournissez une version texte (.docx) ou un PDF dont le texte est sélectionnable (ou une image plus légère pour une couverture), puis relancez.`,
            );
          }
        } else {
          prepared = { kind: "pdf", base64: buffer.toString("base64") };
        }
      }
    } else {
      prepared = await prepareVisualOrText(version.mimeType, buffer);
      // .docx : on reconstruit la pagination (sauts de page rendus par Word). Elle
      // est APPROXIMATIVE (±1 page) → marquée comme telle (affichée « ≈ N »).
      if ((version.mimeType || "").includes("wordprocessingml") || (version.filePath || "").toLowerCase().endsWith(".docx")) {
        try { sourcePageTexts = extractDocxPageTexts(buffer); } catch { sourcePageTexts = null; }
        if (sourcePageTexts) sourcePagesApprox = true;
      }
    }

    // Référence pour le garde-fou anti-fabrication : le TEXTE réellement lu
    // (prepared.text, intégral) et la pagination réelle si disponible. Capturés
    // AVANT toute libération mémoire de prepared.text (phase manuscrit corrigé).
    const sourceFullText = prepared.kind === "text" ? prepared.text : "";
    const sourcePages: SourcePage[] | null = sourcePageTexts && sourcePageTexts.length ? buildPagesFromTexts(sourcePageTexts) : null;

    const author = manuscript.workContributors.find((c) => c.role === "author")?.partner;
    const authorName = author ? `${author.firstName} ${author.lastName}`.trim() : "—";
    const domaine = [manuscript.genre?.label, manuscript.collection?.label].filter(Boolean).join(" / ") || "(non renseigné)";

    const capped = prepared.kind === "text" ? capManuscriptText(prepared.text) : { text: "", truncated: false };
    // Correction (BAT1/BAT2) sur un manuscrit TEXTE volumineux : on ne se contente
    // PLUS d'un extrait (début/milieu/fin). On fera une LECTURE INTÉGRALE par
    // segments (plus bas) ; le relevé consolidé alimentera le rapport. On évite donc
    // la note « extrait représentatif » et on prépare les segments ordonnés.
    const willSweep = (params.workType === "correction_1" || params.workType === "correction_2")
      && prepared.kind === "text" && prepared.text.length > SEGMENT_CHARS;
    let correctionMethodText = "";
    let sweepInput = 0;
    let sweepOutput = 0;
    let userText = fillTemplate(prompt.userTemplate, {
      manuscrit: prepared.kind === "text" ? capped.text : prepared.kind === "images" ? "(le document est joint sous forme d'images ci-dessus — analyse-les visuellement)" : "(le manuscrit est joint en PDF ci-dessous)",
      domaines_collections: await domainesCollectionsText(),
      titre: manuscript.title,
      auteur: authorName,
      domaine,
      recommandation_editeur: params.editorRecommendation?.trim() || "(aucune)",
    });
    if (capped.truncated && !willSweep) {
      // Fichier très volumineux : on n'instruit PLUS le modèle d'ANNONCER un
      // « extrait » dans le rapport (formulation technique interdite). Il analyse
      // le texte fourni tel quel ; la complétude relève du suivi technique.
      userText += "\n\n(Consigne interne : analyse le texte fourni ci-dessus tel quel. N'évoque JAMAIS dans le rapport une limite de lecture, d'extraction ou la longueur du fichier, et n'écris pas que le manuscrit serait « coupé » ou « incomplet » pour cette raison. Ne signale une rupture (phrase inachevée, chapitre manquant) QUE si tu peux citer le passage exact concerné dans le texte.)";
    }

    // Éléments d'identification à reporter tels quels : la DATE du jour (date à
    // laquelle le rapport est rendu) et le RELECTEUR (Comité de lecture pour une
    // évaluation ; Service de relecture pour une relecture/correction).
    const reportDate = new Date().toLocaleDateString("fr-FR", { day: "2-digit", month: "long", year: "numeric" });
    const relecteur = params.workType === "evaluation" ? "Comité de lecture Éclosion Édition" : "Service de relecture Éclosion Édition";
    userText += `\n\nÀ reporter dans la rubrique d'identification, tels quels : Date du rapport : ${reportDate} ; Relecteur : ${relecteur}.`;

    // Évaluation : on transmet la GRILLE OFFICIELLE (critères + coefficients de la
    // maison) pour que la rubrique C s'y tienne exactement, au lieu que l'IA
    // invente ses propres critères.
    if (params.workType === "evaluation") {
      // Type retenu pour la grille : celui choisi par le relecteur (gridGenreId)
      // sinon le domaine de l'ouvrage. On récupère son libellé pour l'annoncer.
      const gridGenreId = params.gridGenreId ?? manuscript.genreId ?? null;
      let gridGenreLabel = manuscript.genre?.label ?? "—";
      if (params.gridGenreId && params.gridGenreId !== manuscript.genreId) {
        const chosen = await prisma.genre.findFirst({ where: { id: params.gridGenreId, deletedAt: null }, select: { label: true } });
        if (chosen) gridGenreLabel = chosen.label;
      }
      userText += `\n\nGRILLE D'ÉVALUATION OFFICIELLE D'ÉCLOSION (adaptée au type « ${gridGenreLabel} ») — utilise EXACTEMENT ces critères et ces coefficients dans la grille (rubrique C), sans en ajouter ni en retirer, chaque note sur 10 :\n${await evaluationGrilleText(gridGenreId)}`;
    }

    // Passage BAT de la relecture de couverture : on indique explicitement à l'IA
    // s'il s'agit du 1ᵉʳ passage (BAT1) ou du 2ᵉ (BAT2). Au BAT2, on lui JOINT le
    // rapport de couverture du passage précédent pour un suivi fiable des
    // corrections (intégrées / manquantes) et l'appréciation des améliorations.
    if (params.workType === "couverture") {
      const pass = params.coverPass ?? "BAT1";
      if (pass === "BAT1") {
        userText += "\n\n=== PASSAGE : BAT1 (premier passage) ===\nAucun BAT précédent : la rubrique « Suivi des corrections du BAT précédent » doit indiquer « Premier passage — pas de suivi ».";
      } else {
        const prevReport = await findPreviousCoverReportText(manuscript.id, job.id);
        userText += prevReport
          ? "\n\n=== PASSAGE : BAT2 (deuxième passage) ===\nCi-dessous le RAPPORT DE COUVERTURE DU BAT PRÉCÉDENT. Dans la rubrique « Suivi des corrections du BAT précédent », reprends CHAQUE correction qui y était demandée et indique si elle a été intégrée (✔), non intégrée (✘) ou partielle (~), ce qui manque encore, puis apprécie les améliorations apportées.\n\n--- DÉBUT RAPPORT DU BAT PRÉCÉDENT ---\n" + prevReport + "\n--- FIN RAPPORT DU BAT PRÉCÉDENT ---"
          : "\n\n=== PASSAGE : BAT2 (deuxième passage) ===\nLe rapport du BAT précédent est introuvable : signale-le dans la rubrique de suivi et déduis le suivi des corrections encore visibles sur la couverture.";
      }
    }

    // MOTEUR DE CORRECTION ÉDITORIALE — la grille se charge automatiquement selon
    // le type d'ouvrage, le support et le n° de relecture. On l'injecte pour la
    // correction (BAT1/BAT2) et la couverture ; l'évaluation garde sa grille de
    // notation propre.
    if (params.workType === "correction_1" || params.workType === "correction_2" || params.workType === "couverture") {
      const relecture = params.workType === "correction_2" || (params.workType === "couverture" && (params.coverPass ?? "BAT1") === "BAT2") ? 2 : 1;
      let bookTypeLabel: string | null = null;
      if (params.bookTypeCode) {
        const bt = await prisma.bookType.findUnique({ where: { code: params.bookTypeCode }, select: { label: true } });
        bookTypeLabel = bt?.label ?? params.bookTypeCode;
      }
      correctionMethodText = await buildCorrectionMethodText({ bookTypeCode: params.bookTypeCode, bookTypeLabel, support: params.support, relecture });
      userText += "\n\n" + correctionMethodText;
    }

    // Relecture 2 du manuscrit : contrôle APRÈS intégration. On joint le rapport de
    // la 1re relecture pour que l'IA pointe, correction par correction, ce qui a été
    // intégré, non intégré, partiellement intégré, modifié, et les nouvelles
    // anomalies — au lieu de refaire la 1re relecture à l'identique.
    if (params.workType === "correction_2") {
      // FILET DE SÉCURITÉ (demande opérateur) : si la VERSION INTÉGRÉE du 1er
      // passage est absente, on NE prétend PAS relire un BAT2 intégré en silence.
      // On signale explicitement au relecteur qu'il travaille sur la version NON
      // intégrée, pour qu'il le dise dans le rapport au lieu d'affirmer à tort que
      // des corrections « ont été intégrées ».
      if (version && (version as { isPreferredSource?: boolean }).isPreferredSource === false) {
        userText += "\n\n⚠ SOURCE NON INTÉGRÉE : la version intégrée du 1er passage (BAT1) est INTROUVABLE ; tu relis donc la version AVANT intégration. Tu NE dois PAS affirmer que des corrections du BAT1 ont été intégrées. Dans le tableau de suivi R2, indique pour chaque correction du BAT1 « NON CORRIGÉE » (ou « à vérifier — version intégrée non fournie »), et précise en tête de rubrique que le contrôle d'intégration n'a pas pu être fait faute de version intégrée déposée.";
      }
      const prevR1 = await findPreviousReportText(manuscript.id, "correction_1", job.id);
      userText += prevR1
        ? "\n\n=== CONTRÔLE APRÈS INTÉGRATION (RELECTURE 2) ===\nCi-dessous le RAPPORT DE LA 1re RELECTURE. Pour CHAQUE correction qui y était demandée, indique dans le tableau de suivi R2 son résultat : CORRIGÉE / NON CORRIGÉE / PARTIELLEMENT CORRIGÉE / CORRECTION MODIFIÉE / NOUVELLE ANOMALIE, avec sa localisation. Puis effectue une nouvelle passe de contrôle (nouvelles erreurs introduites, cohérence finale).\n\n--- DÉBUT RAPPORT RELECTURE 1 ---\n" + prevR1 + "\n--- FIN RAPPORT RELECTURE 1 ---"
        : "\n\n=== CONTRÔLE APRÈS INTÉGRATION (RELECTURE 2) ===\nLe rapport de la 1re relecture est introuvable : signale-le, et effectue un contrôle qualité complet de la version intégrée (corrections visibles, nouvelles anomalies, cohérence finale).";
    }

    // LECTURE INTÉGRALE PAR SEGMENTS (BAT1/BAT2, manuscrit texte volumineux).
    // On relève TOUTES les anomalies, segment par segment, sur l'ENSEMBLE du
    // texte — aucun échantillonnage — puis on consolide. Le relevé devient la
    // matière de la rubrique d'annotations, avec une couverture vérifiée (N/N).
    if (willSweep && prepared.kind === "text") {
      const segments = segmentForReview(prepared.text, SEGMENT_CHARS);
      const passLabel = params.workType === "correction_2" ? "BAT2 (deuxième relecture, sur la version intégrée)" : "BAT1 (première relecture)";
      await prisma.aiReadingJob.update({ where: { id: jobId }, data: { progressLabel: `Lecture intégrale par segments (0/${segments.length})…`, progressDone: 0, progressTotal: segments.length, progressAt: new Date() } }).catch(() => {});
      const sweepClient = new Anthropic({ apiKey });
      const sweep = await runAnomalySweep({
        client: sweepClient,
        model: modelId,
        segments,
        passLabel,
        methodBlock: correctionMethodText || "(grille de correction non configurée — applique une correction éditoriale générale, rigoureuse et complète)",
        onProgress: async (done, totalSeg) => {
          await prisma.aiReadingJob.update({ where: { id: jobId }, data: { progressLabel: `Lecture intégrale par segments (${done}/${totalSeg})…`, progressDone: done, progressTotal: totalSeg, progressAt: new Date() } }).catch(() => {});
        },
        beforeEach: () => throwIfCancelled(jobId),
      });
      sweepInput += sweep.inputTokens;
      sweepOutput += sweep.outputTokens;
      // FIABILITÉ : on ne présente JAMAIS une lecture partielle comme intégrale.
      // Si un segment n'a pas pu être analysé malgré la nouvelle tentative, on
      // BLOQUE le rapport, on journalise, et on invite à relancer (reprise).
      if (!isReadingCoverageComplete(sweep.coveredSegments, sweep.totalSegments)) {
        console.error(`[ai-reading] couverture incomplète job=${jobId} manuscrit=${manuscript.id} : ${sweep.coveredSegments}/${sweep.totalSegments} segments analysés.`);
        throw new AiRunError("coverage_incomplete", `Lecture incomplète : ${sweep.coveredSegments}/${sweep.totalSegments} segments analysés malgré une nouvelle tentative. Le rapport n'est pas produit — relancez la relecture.`);
      }
      // GARDE-FOU ANTI-FABRICATION (demande opérateur 26/12/2026) : on ne garde,
      // dans le relevé qui alimente le rapport, QUE les anomalies dont la phrase
      // citée se retrouve RÉELLEMENT dans le manuscrit ; les autres (inventées)
      // sont retirées. Et quand la pagination réelle est connue, la page citée est
      // corrigée en sa vraie valeur (sinon « page à confirmer » plutôt qu'une page
      // fausse). Le rapport est ainsi rédigé à partir d'un relevé fiable.
      const verifiedSweep = verifySweepReleve(sweep.releve, { fullText: sourceFullText, pages: sourcePages, pagesApprox: sourcePagesApprox });
      if (verifiedSweep.stats.dropped || verifiedSweep.stats.relocated) {
        console.info(`[ai-reading] garde-fou relevé job=${jobId} : ${verifiedSweep.stats.dropped} citation(s) introuvable(s) retirée(s), ${verifiedSweep.stats.relocated} page(s) corrigée(s) (sur ${verifiedSweep.stats.kept + verifiedSweep.stats.dropped} vérifiées).`);
      }
      userText +=
        `\n\n=== RELEVÉ D'ANOMALIES — LECTURE INTÉGRALE PAR SEGMENTS (${sweep.coveredSegments}/${sweep.totalSegments} segments) ===\n` +
        "Le manuscrit a été lu INTÉGRALEMENT, segment par segment (ci-dessous le relevé consolidé de TOUTES les anomalies trouvées sur l'ENSEMBLE du texte). Chaque citation de ce relevé a été VÉRIFIÉE mot pour mot dans le manuscrit. " +
        "Ta rubrique d'annotations DOIT reprendre ces anomalies (consolidées, sans doublon, classées par ordre d'apparition). " +
        "RÈGLE ABSOLUE DE FIDÉLITÉ : tu ne signales AUCUNE faute dont tu ne peux pas citer la phrase exacte telle qu'elle figure dans le manuscrit ; tu n'inventes jamais une faute ni un numéro de page ; tu reprends les localisations fournies (« page à confirmer » reste « page à confirmer », tu ne la remplaces pas par une page devinée). " +
        "Ton verdict et ta note doivent être proportionnés à cette lecture intégrale : ne conclus jamais que le manuscrit est « presque prêt » si des anomalies subsistent.\n" +
        verifiedSweep.releve;
      await prisma.aiReadingJob.update({ where: { id: jobId }, data: { progressLabel: "Rédaction du rapport de relecture…", progressDone: null, progressTotal: null, progressAt: new Date() } }).catch(() => {});
    }

    let content: Anthropic.MessageParam["content"] =
      prepared.kind === "pdf"
        ? [
            { type: "document", source: { type: "base64", media_type: "application/pdf", data: prepared.base64 } },
            { type: "text", text: userText },
          ]
        : prepared.kind === "images"
          ? [
              // PDF « image » lourd converti en pages redimensionnées (vision).
              ...prepared.images.map((im) => ({ type: "image" as const, source: { type: "base64" as const, media_type: im.mediaType, data: im.base64 } })),
              { type: "text", text: userText },
            ]
          : userText;

    // Structure imposée : on TRANSMET réellement à l'IA la liste des rubriques du
    // gabarit (reportTemplate.sections). Sans cela, la règle d'or « tu remplis
    // exactement la structure fournie » restait lettre morte — la structure
    // n'était jamais jointe au message, et l'IA improvisait ses titres.
    const tpl = prompt.reportTemplate as { title?: string; sections?: { key: string; title: string }[]; guidance?: string; footer?: string } | null;
    const sections = Array.isArray(tpl?.sections) ? tpl!.sections : [];
    // Consignes de forme PROPRES À CE GABARIT (guidance) : c'est ce qui distingue
    // un rapport d'ÉVALUATION (aucune annotation de correction) d'un rapport de
    // relecture pour correction. À défaut, une règle neutre (tableaux en Markdown).
    const guidance = typeof tpl?.guidance === "string" && tpl.guidance.trim()
      ? tpl.guidance.trim()
      : "Tu rends les grilles de notation en TABLEAUX Markdown (| … |) ; les notes et scores sont chiffrés.";
    const structureBlock = sections.length
      ? `\n\n=== STRUCTURE IMPOSÉE DU RAPPORT « ${String(tpl!.title ?? "RAPPORT")} » ===\n`
        + "Tu produis EXACTEMENT ces rubriques, dans cet ordre, sans en ajouter ni en retirer, en reprenant l'intitulé comme titre de section (niveau « ## » en Markdown, préfixé de sa clé) :\n"
        + sections.map((s) => `## ${s.key}. ${s.title}`).join("\n")
        + `\n\nOBLIGATION DE COMPLÉTUDE : le rapport va de la première à la DERNIÈRE rubrique (${sections[0]?.key ?? "A"} à ${sections[sections.length - 1]?.key ?? "M"}) et TOUTES doivent figurer, dans l'ordre — tu ne sautes JAMAIS une rubrique. Si une rubrique est sans objet, tu l'écris quand même avec la mention « Néant. ». Ne t'arrête pas avant d'avoir rédigé la dernière rubrique (${sections[sections.length - 1]?.key ?? "M"}).`
        + `\n\nRègles de forme : ${guidance} Tout tableau est rendu au format Markdown (| … |).`
        + (tpl!.footer ? `\n\nTermine par ce pied de rapport : ${tpl!.footer}` : "")
      : "";
    const systemPrompt = prompt.systemPrompt + structureBlock + EDITOR_INSTRUCTION_RULES + NATURAL_WRITING_AND_AUTHENTICITY_RULES + REPORT_HIERARCHY_RULES;

    const client = new Anthropic({ apiKey });
    const textOf = (blocks: { type: string }[]) =>
      blocks.filter((b) => b.type === "text").map((b) => (b as unknown as { text: string }).text).join("\n").trim();

    await throwIfCancelled(jobId); // arrêt coopératif avant le 1er appel (coûteux)
    // Réflexion approfondie sur la RÉDACTION DU RAPPORT (1er appel, sans préfixe
    // assistant → compatible). Les continuations ci-dessous préfixent la réponse
    // de l'assistant : la réflexion y est donc volontairement absente.
    const first = await client.messages.create({
      model: modelId,
      ...withThinking(modelId, REPORT_MAX_TOKENS, REPORT_THINK_BUDGET),
      system: systemPrompt,
      messages: [{ role: "user", content }],
    });
    let reportText = textOf(first.content);
    // Battement : le rapport est rédigé, on rafraîchit l'horodatage de progrès
    // (empêche un balayage « interrompu » si le rapport a été long).
    await prisma.aiReadingJob.update({ where: { id: jobId }, data: { progressAt: new Date() } }).catch(() => {});
    // Coût cumulé sur tous les appels (lecture par segments + rapport + complétions + éventuelle réécriture).
    let totalInput = first.usage.input_tokens + sweepInput;
    let totalOutput = first.usage.output_tokens + sweepOutput;

    // GARANTIE DE COMPLÉTUDE — le rapport doit aller entièrement de la première à
    // la dernière rubrique (ex. A → M), y compris la conclusion (M) rédigée en
    // ENTIER, sans jamais laisser paraître qu'il est généré par IA.
    //
    // (1) CONTINUATION PAR « PRÉFIXE ASSISTANT » : tant que la réponse est tronquée
    // par la limite de tokens, on rappelle l'IA en lui redonnant SON propre texte
    // partiel comme début de réponse — l'API le POURSUIT exactement là où il s'est
    // arrêté. Aucune phrase d'introduction, aucun « méta » (« je confirme que… »)
    // n'est donc possible : c'est la même rédaction qui continue. On finit ainsi
    // les rubriques coupées (dont M) proprement. Bornage à 4 relances.
    const sectionKeys = sections.map((s) => s.key);
    // Poursuite via le module commun (préfixe si le modèle l'accepte, sinon
    // relance explicite — les modèles récents refusent le préfixe, ce qui
    // coupait net les rapports longs). L'arrêt demandé reste prioritaire.
    const continued = await continueUntilComplete(client as never, {
      model: modelId, system: systemPrompt, messages: [{ role: "user", content }],
      text: reportText, stop: first.stop_reason, maxTokens: REPORT_MAX_TOKENS, limit: 4,
      beforeCall: () => throwIfCancelled(jobId),
      onUsage: (i, o) => { totalInput += i; totalOutput += o; },
    });
    reportText = continued.text;
    // MÉMOIRE : le message d'entrée (manuscrit complet, voire PDF/images en
    // base64) n'est plus utile après la rédaction du rapport — on le libère
    // avant la phase lourde (manuscrit corrigé) pour réduire le pic de RAM.
    content = "";

    // (2) FILET DE SÉCURITÉ : si une rubrique manque encore (le modèle a « terminé »
    // sans la rédiger), on la réclame explicitement — en ne conservant que le texte
    // À PARTIR de la 1ʳᵉ rubrique demandée (tout préambule/« méta » est écarté).
    for (let guard = 0; guard < 2 && sectionKeys.length > 0; guard++) {
      const missing = missingSectionKeys(reportText, sectionKeys);
      if (missing.length === 0) break;
      try {
        await throwIfCancelled(jobId); // arrêt coopératif avant une relance de rubrique
        const cont = await client.messages.create({
          model: modelId,
          max_tokens: REPORT_MAX_TOKENS,
          system: systemPrompt,
          messages: [
            { role: "user", content: "Tu rédiges le rapport ci-dessous, selon la structure imposée déjà transmise." },
            { role: "assistant", content: reportText },
            {
              role: "user",
              content:
                `Il manque la/les rubrique(s) ${missing.map((k) => `« ${k} »`).join(", ")}. `
                + "Réponds UNIQUEMENT avec le contenu de ces rubriques, en COMMENÇANT DIRECTEMENT par « ## clé. titre », dans l'ordre. "
                + "AUCUNE phrase d'introduction, AUCUN commentaire, ne confirme rien, n'évoque JAMAIS ce message, une vérification ou une intelligence artificielle. "
                + "Ne répète pas les rubriques déjà rédigées ; « Néant. » si une rubrique est sans objet.",
            },
          ],
        });
        totalInput += cont.usage.input_tokens;
        totalOutput += cont.usage.output_tokens;
        let contText = textOf(cont.content);
        const idx = firstSectionHeadingIndex(contText, missing);
        if (idx < 0) break;
        contText = contText.slice(idx).trim();
        if (!contText) break;
        reportText = `${reportText}\n\n${contText}`;
      } catch (e) {
        if (e instanceof AiCancelledError) throw e; // l'arrêt doit stopper tout le job
        break;
      }
    }
    if (!reportText) reportText = "Le relecteur n'a produit aucun texte.";
    // QUALITÉ ÉDITORIALE (demande opérateur) : on retire du rapport toute
    // formulation révélant une LIMITATION TECHNIQUE (« extrait représentatif »,
    // « je n'ai pas pu lire la totalité »…) — ces mentions ne sont pas des
    // constats éditoriaux. Les vraies anomalies du texte (localisées) sont
    // préservées.
    reportText = sanitizeEditorialReport(reportText).text;

    const price = PRICES[modelId] ?? PRICES["claude-haiku-4-5"];

    const reportTitle = String((prompt.reportTemplate as { title?: string })?.title ?? "RAPPORT");
    const title = `${prompt.label} — ${manuscript.title}`;
    // Classement dans la GED : le rapport d'évaluation est un « rapport de
    // lecture » ; les relectures de correction/couverture sont des pièces
    // rattachées à leur étape.
    const category = params.workType === "evaluation" ? "rapport_lecture" : "piece_etape";
    let docxBuffer = await renderReportDocx(reportTitle, reportText);
    const stored = await storeFile(docxBuffer, `${params.workType}_${manuscript.manuscriptNumber}.docx`);
    docxBuffer = Buffer.alloc(0); // libère le tampon du rapport après stockage

    const created = await prisma.document.create({
      data: {
        entityType: "manuscript",
        entityId: manuscript.id,
        category,
        title,
        createdBy: params.userId,
        versions: {
          create: {
            versionNumber: 1,
            filePath: stored.filePath,
            fileSize: stored.fileSize,
            mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            sha256Hash: stored.sha256Hash,
            status: "draft",
            changeSummary: "Généré par le service de relecture Éclosion.",
            uploadedBy: params.userId,
          },
        },
      },
    });

    const producedIds: string[] = [created.id];
    // Persiste le rapport livré SUR LE JOB tout de suite (même en cours) : si le
    // processus d'arrière-plan est recyclé avant la conclusion, le balayage saura
    // que le lancement a bien livré et le marquera « terminé » (et non bloqué).
    // Le TEXTE du rapport est lui aussi enregistré dès maintenant : sans lui, une
    // relecture conclue par le balayage (conteneur recyclé pendant la longue
    // génération du manuscrit corrigé) n'avait plus de rapport exploitable et
    // ses anomalies ne pouvaient jamais être récupérées (cas du texte BAT1).
    await prisma.aiReadingJob.update({ where: { id: jobId }, data: { producedDocumentIds: producedIds, progressAt: new Date(), reportText } }).catch(() => {});
    // Comparaison avant/après (réécriture) : on conserve le texte source analysé
    // et le texte réécrit proposé pour l'afficher côte à côte.
    let comparisonSource: string | null = null;
    let comparisonRewrite: string | null = null;

    // ANOMALIES STRUCTURÉES (Lot 3) — pour la correction ET la couverture, on
    // convertit le rapport rédigé en fiches d'anomalies (validation humaine :
    // accepter / modifier / rejeter / à vérifier). On le fait ICI, DÈS QUE LE
    // RAPPORT EST PRÊT et AVANT la longue régénération du manuscrit corrigé :
    // sinon, pour une correction de texte, un recyclage du conteneur pendant la
    // génération du manuscrit corrigé (phase lente) sautait l'extraction, et les
    // anomalies du texte n'apparaissaient jamais (contrairement à la couverture,
    // qui n'a pas de phase manuscrit). Best-effort : un échec d'extraction
    // n'invalide JAMAIS le job ni le rapport (le rapport reste le livrable).
    if (reportText && (params.workType === "correction_1" || params.workType === "correction_2" || params.workType === "couverture")) {
      try {
        // Extraction PAR TRANCHES (un rapport de texte peut lister des dizaines
        // d'anomalies : en un seul bloc, le JSON dépassait la limite de sortie).
        const ex = await extractAnomaliesFromReport(client, modelId, reportText);
        totalInput += ex.inputTokens;
        totalOutput += ex.outputTokens;
        // GARDE-FOU ANTI-FABRICATION : avant d'enregistrer les fiches d'anomalies
        // (panneau de validation), on rejette celles dont la citation est
        // introuvable dans le manuscrit et on corrige la page des autres (vraie
        // page si connue, sinon « page à confirmer »). Même méthode déterministe
        // que pour le relevé — aucune faute, aucune page inventée ne subsiste.
        let anomaliesToSave = ex.anomalies;
        if (sourceFullText) {
          const vr = verifyAnomalies(ex.anomalies, { fullText: sourceFullText, pages: sourcePages, pagesApprox: sourcePagesApprox });
          if (vr.stats.dropped || vr.stats.relocated) {
            console.info(`[anomalies] garde-fou fiches job=${jobId} : ${vr.stats.dropped} introuvable(s) rejetée(s), ${vr.stats.relocated} page(s) corrigée(s) (sur ${ex.anomalies.length}).`);
          }
          anomaliesToSave = vr.kept;
        }
        if (anomaliesToSave.length) await saveAnomalies(job.id, manuscript.id, anomaliesToSave);
        // Battement : l'extraction a pu prendre du temps, on rafraîchit le
        // horodatage d'avancement pour ne pas être déclaré « interrompu ».
        await prisma.aiReadingJob.update({ where: { id: jobId }, data: { progressAt: new Date() } }).catch(() => {});
      } catch (e) {
        // Best-effort : le rapport reste le livrable. L'échec est JOURNALISÉ, et
        // la réparation automatique (ouverture du panneau des anomalies) retentera.
        console.error(`[anomalies] extraction échouée pour le job ${jobId} :`, e instanceof Error ? e.message : e);
      }
    }

    // Régénération du manuscrit corrigé (Lot IA-3b) — uniquement 1ʳᵉ/2ᵉ
    // correction et si le texte est exploitable (pas un PDF image). Le livre est
    // corrigé PAR TRANCHES pour tenir sur les gros volumes. L'IA renvoie le texte
    // corrigé seul ; le correcteur reste maître de l'intégration.
    if ((params.workType === "correction_1" || params.workType === "correction_2" || params.workType === "reecriture") && prepared.kind === "text" && prepared.text.trim()) {
      const isReecriture = params.workType === "reecriture";
      const versionLabel = params.workType === "correction_1" ? "BAT1" : params.workType === "correction_2" ? "BAT2" : "REECRITURE";
      const rewriteSystem = isReecriture
        ? "Tu es le réécriveur du Service de relecture d'Éclosion Édition. On te confie un passage de manuscrit à RÉÉCRIRE : améliore la fluidité, la clarté, la précision et le vocabulaire, supprime les lourdeurs et les répétitions, soigne les transitions et la logique — TOUT EN PRÉSERVANT LA VOIX DE L'AUTEUR (son ton, son rythme, son vocabulaire caractéristique). Renvoie UNIQUEMENT le texte réécrit, sans aucun commentaire, sans balise, sans note. Conserve le sens, la mise en paragraphes et la structure. Tu ne mentionnes jamais que tu es une intelligence artificielle."
        : "Tu es le correcteur du Service de relecture d'Éclosion Édition. On te confie un passage de manuscrit. Renvoie UNIQUEMENT le texte corrigé (orthographe, grammaire, syntaxe, ponctuation, typographie, répétitions), sans aucun commentaire, sans balise, sans note. Conserve strictement le sens, le style de l'auteur, la mise en paragraphes et la structure. Tu ne mentionnes jamais que tu es une intelligence artificielle.";
      const recoPrefix = params.editorRecommendation?.trim() ? `Consigne particulière de l'éditeur : ${params.editorRecommendation.trim()}\n\n` : "";
      // Tranches assez petites pour que le texte corrigé tienne SOUS la limite de
      // sortie du modèle (8192 pour Haiku) : ~8000 caractères ≈ 2500 tokens, le
      // corrigé reste bien en deçà de max_tokens. Un max_tokens trop élevé serait
      // rejeté par l'API (400) et ferait échouer toute la correction.
      const chunks = chunkText(prepared.text, 8000);
      // MÉMOIRE : hors réécriture (qui a besoin du texte source pour le
      // comparatif), on libère le manuscrit source dès qu'il est découpé —
      // sinon on garde en RAM le texte complet EN PLUS des tranches.
      if (!isReecriture) prepared = { kind: "text", text: "" };
      // Concurrence modérée (2) : traite les tranches en parallèle pour la
      // vitesse, mais limite le nombre de réponses du modèle gardées en mémoire
      // en même temps (réduit le pic de RAM — cause des crashes « mémoire »).
      const CONCURRENCY = 2;
      const CHUNK_TIMEOUT_MS = 180000;
      const correctedParts: string[] = new Array(chunks.length).fill("");

      // Avancement affiché : le rapport est déjà déposé ; on signale la phase
      // « manuscrit corrigé » et on fait avancer un compteur tranche par tranche.
      await prisma.aiReadingJob.update({
        where: { id: job.id },
        data: {
          progressLabel: `Rapport prêt — génération du ${isReecriture ? "manuscrit réécrit" : "manuscrit corrigé"} (${versionLabel})`,
          progressDone: 0,
          progressTotal: chunks.length,
          progressAt: new Date(),
        },
      }).catch(() => {});

      // Correction d'une tranche : jusqu'à 2 tentatives (délai borné). Si l'IA
      // échoue durablement sur une tranche, on conserve le texte d'origine pour
      // cette tranche plutôt que de faire échouer toute la correction.
      const correctChunk = async (ch: string, index: number): Promise<void> => {
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            const cr = await client.messages.create(
              {
                model: modelId,
                max_tokens: REPORT_MAX_TOKENS,
                system: rewriteSystem,
                messages: [{ role: "user", content: recoPrefix + ch }],
              },
              { timeout: CHUNK_TIMEOUT_MS },
            );
            totalInput += cr.usage.input_tokens;
            totalOutput += cr.usage.output_tokens;
            correctedParts[index] = cr.content.filter((b) => b.type === "text").map((b) => (b as { text: string }).text).join("");
            chunks[index] = ""; // tranche source traitée → libérée
            return;
          } catch {
            if (attempt === 1) { correctedParts[index] = ch; chunks[index] = ""; } // repli : tranche non corrigée
          }
        }
      };

      // Traitement EN PARALLÈLE par lots (concurrence bornée) : bien plus rapide
      // qu'une tranche après l'autre, sans saturer l'API. L'avancement est mis à
      // jour à chaque lot terminé — ce qui sert aussi de « battement » pour que le
      // lancement ne soit pas déclaré « interrompu » tant qu'il travaille.
      for (let start = 0; start < chunks.length; start += CONCURRENCY) {
        await throwIfCancelled(job.id); // arrêt coopératif entre deux lots de tranches
        await Promise.all(chunks.slice(start, start + CONCURRENCY).map((ch, k) => correctChunk(ch, start + k)));
        const doneCount = Math.min(chunks.length, start + CONCURRENCY);
        await prisma.aiReadingJob.update({ where: { id: job.id }, data: { progressDone: doneCount, progressAt: new Date() } }).catch(() => {});
      }
      let correctedText = correctedParts.join("\n");
      correctedParts.length = 0; // tableau des tranches corrigées libéré
      chunks.length = 0;
      const docLabel = isReecriture ? "Version réécrite" : "Manuscrit corrigé";
      const fileStem = isReecriture ? "manuscrit_reecrit" : "manuscrit_corrige";
      let correctedDocx = await renderManuscriptDocx(`${docLabel} (${versionLabel}) — ${manuscript.title}`, correctedText);
      const storedC = await storeFile(correctedDocx, `${fileStem}_${versionLabel}_${manuscript.manuscriptNumber}.docx`);
      correctedDocx = Buffer.alloc(0); // tampon .docx libéré après stockage
      if (!isReecriture) correctedText = ""; // texte corrigé libéré (le comparatif ne sert qu'en réécriture)
      const correctedDoc = await prisma.document.create({
        data: {
          entityType: "manuscript",
          entityId: manuscript.id,
          category: "piece_etape",
          // Règle permanente : un document LIVRÉ ne mentionne jamais qu'il a été
          // produit par l'IA (pas de « (IA) » dans le titre). Le passage BAT
          // (BAT1/BAT2) suffit à l'identifier.
          title: `${docLabel} — ${versionLabel}`,
          createdBy: params.userId,
          versions: {
            create: {
              versionNumber: 1,
              filePath: storedC.filePath,
              fileSize: storedC.fileSize,
              mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
              sha256Hash: storedC.sha256Hash,
              status: "draft",
              changeSummary: isReecriture
                ? "Version réécrite générée par le service de relecture Éclosion (proposition à valider, la voix de l'auteur est préservée)."
                : `Manuscrit corrigé ${versionLabel} généré par le service de relecture Éclosion (à intégrer par le correcteur).`,
              uploadedBy: params.userId,
            },
          },
        },
      });
      producedIds.push(correctedDoc.id);
      // Persiste aussi le manuscrit corrigé livré (même avant la conclusion).
      await prisma.aiReadingJob.update({ where: { id: jobId }, data: { producedDocumentIds: producedIds, progressAt: new Date() } }).catch(() => {});
      if (isReecriture) {
        comparisonSource = prepared.text;
        comparisonRewrite = correctedText;
      }
    }

    // COLLABORATION DES DEUX IA (demande opérateur) : dès que le RAPPORT
    // D'ÉVALUATION est prêt, SAGE (éditeur virtuel) génère AUTOMATIQUEMENT, à
    // partir du rapport + du manuscrit intégral, un « Guide éditorial
    // d'amélioration » distinct, rangé en brouillon (à valider par le comité
    // avant transmission à l'auteur). Best-effort : n'échoue jamais le rapport.
    if (params.workType === "evaluation" && reportText) {
      try {
        const { generateImprovementGuide } = await import("./improvementGuide.js");
        const guideId = await generateImprovementGuide({ manuscriptId: manuscript.id, reportText, userId: params.userId });
        if (guideId) producedIds.push(guideId);
      } catch { /* le guide est best-effort : le rapport reste le livrable */ }
    }

    const costUsd = (totalInput * price.in + totalOutput * price.out) / 1_000_000;
    const costEstimate = Math.round(costUsd * 600 * 100) / 100; // ≈ FCFA (1 USD ≈ 600 XAF)

    // On ne conclut QUE si le job est toujours « en cours » : s'il a été ARRÊTÉ
    // par l'opérateur (annulé) ou marqué interrompu entre-temps, on ne le
    // ressuscite pas en « terminé ».
    await prisma.aiReadingJob.updateMany({
      where: { id: job.id, status: "en_cours" },
      data: { status: "termine", finishedAt: new Date(), producedDocumentIds: producedIds, reportVersion: 1, costEstimate, reportText, sourceText: comparisonSource, rewriteText: comparisonRewrite },
    });
    await writeAuditLog({
      userId: params.userId,
      action: "create",
      entityType: "ai_reading_job",
      entityId: job.id,
      newValues: { workType: params.workType, manuscriptId: manuscript.id, documentId: created.id, model: modelId, costEstimate },
      ipAddress: params.ip ?? null,
    });
  } catch (e) {
    // Arrêt coopératif : le job a déjà été mis « annulé » (ou « interrompu ») par
    // le bouton Stopper / le balayage — on ne touche à rien, le runner s'arrête
    // simplement (plus d'appels IA, plus de crédit consommé).
    if (e instanceof AiCancelledError) return;
    // Message court et sobre (crédit épuisé, surcharge, PDF > 100 pages…) au
    // lieu de la réponse brute du fournisseur (JSON, code HTTP).
    const message = friendlyAiError(e instanceof Error ? e.message : "Échec de la relecture.").message;
    // Idem : ne pas écraser un job déjà arrêté (annulé) par l'opérateur.
    await prisma.aiReadingJob.updateMany({ where: { id: jobId, status: "en_cours" }, data: { status: "erreur", finishedAt: new Date(), errorMessage: message } }).catch(() => {});
  }
}

// — Fiches d'anomalies : extraction, sauvegarde, rattrapage automatique —

type AnthropicClient = InstanceType<typeof Anthropic>;

// Convertit un rapport rédigé en fiches, TRANCHE PAR TRANCHE (chaque tranche
// a son propre appel, avec un nouvel essai en cas d'échec réseau), puis
// fusionne sans doublon. Lève une erreur explicite si AUCUNE tranche n'a pu
// être lue alors que le rapport contient manifestement des anomalies.
export async function extractAnomaliesFromReport(
  client: AnthropicClient,
  model: string,
  reportText: string,
): Promise<{ anomalies: ParsedAnomaly[]; inputTokens: number; outputTokens: number; failedChunks: number; chunks: number }> {
  const chunks = splitReportForExtraction(reportText);
  const lists: ParsedAnomaly[][] = [];
  let inputTokens = 0;
  let outputTokens = 0;
  let failedChunks = 0;
  let lastError: unknown = null;
  for (const chunk of chunks) {
    let done = false;
    for (let attempt = 1; attempt <= 2 && !done; attempt++) {
      try {
        const ex = await client.messages.create({
          model,
          max_tokens: REPORT_MAX_TOKENS,
          system: ANOMALY_EXTRACTION_SYSTEM,
          messages: [{ role: "user", content: anomalyExtractionUser(chunk) }],
        });
        inputTokens += ex.usage.input_tokens;
        outputTokens += ex.usage.output_tokens;
        const exText = ex.content.filter((b) => b.type === "text").map((b) => (b as { text: string }).text).join("");
        lists.push(parseAnomaliesJson(exText));
        done = true;
      } catch (e) {
        lastError = e;
        if (attempt === 1) await new Promise((r) => setTimeout(r, 3000));
      }
    }
    if (!done) failedChunks += 1;
  }
  const anomalies = mergeAnomalyLists(lists);
  if (!anomalies.length && failedChunks > 0 && reportLooksLikeItHasAnomalies(reportText)) {
    const why = lastError instanceof Error ? lastError.message : String(lastError ?? "inconnue");
    throw new AiRunError("extraction_failed", `Lecture des anomalies du rapport impossible (${failedChunks}/${chunks.length} partie(s) en échec) : ${why}`);
  }
  return { anomalies, inputTokens, outputTokens, failedChunks, chunks: chunks.length };
}

async function saveAnomalies(jobId: string, manuscriptId: string, anomalies: ParsedAnomaly[]): Promise<void> {
  await prisma.correctionAnomaly.createMany({
    data: anomalies.map((a, i) => ({
      jobId, manuscriptId, number: i + 1,
      severity: a.severity, face: a.face, location: a.location, element: a.element,
      observation: a.observation, proposal: a.proposal, justification: a.justification,
    })),
  });
}

// Retrouve le texte du rapport d'une relecture terminée : sur le job s'il a été
// enregistré, sinon dans le RAPPORT .docx livré (GED) — cas des relectures
// conclues par le balayage avant l'enregistrement du texte. Le texte retrouvé
// est remis sur le job pour les fois suivantes.
async function recoverReportText(job: { id: string; reportText: string | null; producedDocumentIds: unknown }): Promise<string | null> {
  if (job.reportText && job.reportText.trim()) return job.reportText;
  const ids = Array.isArray(job.producedDocumentIds) ? (job.producedDocumentIds as string[]) : [];
  if (!ids.length) return null;
  const version = await prisma.documentVersion.findFirst({ where: { documentId: ids[0] }, orderBy: { versionNumber: "desc" } });
  if (!version) return null;
  const { readStoredFileOrNull } = await import("./storage.js");
  const buffer = await readStoredFileOrNull(version.filePath);
  if (!buffer) return null;
  const text = (await docxToTextRobust(buffer)).trim();
  if (!text) return null;
  await prisma.aiReadingJob.update({ where: { id: job.id }, data: { reportText: text } }).catch(() => {});
  return text;
}

export type AnomalyRepairOutcome = { created: number; skipped: boolean; reason?: "deja_faites" | "type_non_concerne" | "rapport_introuvable" | "aucune_anomalie" };

// (Re)construit les fiches d'anomalies d'un job DÉJÀ terminé à partir de son
// rapport. Idempotent et NON destructif : si le job a déjà des anomalies, on ne
// réextrait pas (on ne perd jamais les décisions humaines déjà prises).
export async function extractAnomaliesForJob(jobId: string): Promise<AnomalyRepairOutcome> {
  const job = await prisma.aiReadingJob.findUnique({ where: { id: jobId } });
  if (!job) throw new AiRunError("not_found", "Relecture introuvable.");
  if (!(job.workType === "correction_1" || job.workType === "correction_2" || job.workType === "couverture")) {
    return { created: 0, skipped: true, reason: "type_non_concerne" };
  }
  const existing = await prisma.correctionAnomaly.count({ where: { jobId } });
  if (existing > 0) return { created: existing, skipped: true, reason: "deja_faites" };
  const reportText = await recoverReportText(job);
  if (!reportText) return { created: 0, skipped: true, reason: "rapport_introuvable" };

  const cfg = await loadConfig();
  const apiKey = readApiKey(cfg);
  if (!cfg.enabled || !apiKey) throw new AiRunError("ai_disabled", "L'IA éditoriale est désactivée ou sans clé.");
  const client = new Anthropic({ apiKey });
  const ex = await extractAnomaliesFromReport(client, job.model, reportText);
  // GARDE-FOU anti-fabrication AUSSI sur le rattrapage : on rejette les anomalies
  // dont la citation est introuvable dans le manuscrit et on corrige leur page.
  let list = ex.anomalies;
  const src = await readManuscriptSourceForVerify(job.manuscriptId, job.workType, (job.coverPass as "BAT1" | "BAT2" | null) ?? undefined);
  if (src.fullText) list = verifyAnomalies(list, { fullText: src.fullText, pages: src.pages, pagesApprox: src.approx }).kept;
  if (!list.length) return { created: 0, skipped: false, reason: "aucune_anomalie" };
  // Re-vérification juste avant l'écriture : un autre rattrapage a pu passer
  // pendant l'extraction (pas de doublons).
  if ((await prisma.correctionAnomaly.count({ where: { jobId } })) > 0) return { created: 0, skipped: true, reason: "deja_faites" };
  await saveAnomalies(jobId, job.manuscriptId, list);
  return { created: list.length, skipped: false };
}

// RATTRAPAGE AUTOMATIQUE : relance, en arrière-plan, l'extraction des
// relectures terminées (texte ET couverture) qui n'ont encore AUCUNE fiche.
// Appelé à l'ouverture du panneau des anomalies et après la conclusion d'une
// relecture par le balayage — l'opérateur n'a plus à cliquer. Un même job
// n'est pas retenté plus d'une fois toutes les 10 minutes (coût maîtrisé).
const REPAIR_COOLDOWN_MS = 10 * 60 * 1000;
const repairAttempts = new Map<string, number>();
const repairRunning = new Set<string>();

export function isAnomalyRepairRunning(jobId: string): boolean {
  return repairRunning.has(jobId);
}

export function queueAnomalyRepair(jobId: string): boolean {
  const now = Date.now();
  if (repairRunning.has(jobId)) return true;
  const last = repairAttempts.get(jobId);
  if (last && now - last < REPAIR_COOLDOWN_MS) return false;
  repairAttempts.set(jobId, now);
  repairRunning.add(jobId);
  void extractAnomaliesForJob(jobId)
    .then((r) => {
      // Rien à extraire (rapport sans anomalie) ou rapport introuvable : inutile
      // de retenter à chaque ouverture du panneau (coût), jusqu'au redémarrage.
      if (r.reason === "aucune_anomalie" || r.reason === "rapport_introuvable") repairAttempts.set(jobId, Number.POSITIVE_INFINITY);
    })
    .catch((e) => console.error(`[anomalies] rattrapage échoué pour le job ${jobId} :`, e instanceof Error ? e.message : e))
    .finally(() => repairRunning.delete(jobId));
  return true;
}

// Renvoie les jobs terminés SANS fiche d'un ouvrage et lance leur rattrapage.
// Résultat : nombre de relectures en cours de récupération.
export async function autoRepairMissingAnomalies(manuscriptId: string): Promise<number> {
  const jobs = await prisma.aiReadingJob.findMany({
    where: {
      manuscriptId,
      status: "termine",
      workType: { in: ["correction_1", "correction_2", "couverture"] },
      anomalies: { none: {} },
    },
    select: { id: true },
  });
  let running = 0;
  for (const j of jobs) if (queueAnomalyRepair(j.id)) running += 1;
  return running;
}
