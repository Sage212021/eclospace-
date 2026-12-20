import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { EbookListingStatus, KdpRoyaltyOption, type DocumentCategory } from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { requirePermission } from "../lib/permissions.js";
import { writeAuditLog } from "../lib/audit.js";
import { storeFile, readStoredFile } from "../lib/storage.js";
import {
  blockingFailures,
  cleanList,
  computeEbookChecks,
  contractCoversDigital,
  isValidAsin,
  KDP_CATEGORIES_MAX,
  KDP_DESCRIPTION_MAX,
  KDP_KEYWORDS_REQUIRED,
} from "../lib/ebookKdp.js";

// Pôle Marketing, Communication & Distribution — Ebooks Amazon KDP (D-141).
// Lecture = marketing:consultation, écriture = marketing:saisie.
// Amazon n'offre pas d'API de publication : l'écran PRÉPARE, CONTRÔLE et SUIT ;
// le dépôt sur kdp.amazon.com reste manuel. Aucun mot de passe n'est stocké.
const READ = requirePermission("marketing", "consultation");
const WRITE = requirePermission("marketing", "saisie");

const LISTING_ENTITY = "ebook_listing";
const FILE_KINDS = {
  epub: { category: "livre_monte" as DocumentCategory, title: "Ebook — fichier EPUB" },
  cover: { category: "couverture" as DocumentCategory, title: "Ebook — couverture KDP" },
} as const;
type FileKind = keyof typeof FILE_KINDS;

const accountSchema = z.object({
  account_email: z.string().trim().email().nullable().optional().or(z.literal("")),
  responsable_id: z.string().uuid().nullable().optional(),
  amazon_created_at: z.string().nullable().optional(),
  step_account: z.boolean().optional(),
  step_company: z.boolean().optional(),
  step_bank: z.boolean().optional(),
  step_tax: z.boolean().optional(),
  withholding_rate: z.number().min(0).max(100).nullable().optional(),
  notes: z.string().nullable().optional(),
});

const listingSchema = z.object({
  description: z.string().max(KDP_DESCRIPTION_MAX * 2).nullable().optional(),
  keywords: z.array(z.string().max(200)).max(KDP_KEYWORDS_REQUIRED).optional(),
  categories: z.array(z.string().max(300)).max(KDP_CATEGORIES_MAX).optional(),
  price_usd: z.number().nonnegative().nullable().optional(),
  price_eur: z.number().nonnegative().nullable().optional(),
  royalty_option: z.nativeEnum(KdpRoyaltyOption).optional(),
  kdp_select: z.boolean().optional(),
  drm: z.boolean().optional(),
  notes: z.string().nullable().optional(),
});

const statusSchema = z.object({
  status: z.nativeEnum(EbookListingStatus),
  asin: z.string().trim().toUpperCase().optional(),
  amazon_url: z.string().trim().url().optional().or(z.literal("")),
});

const num = (v: unknown) => (v == null ? null : Number(v));
function toDate(v?: string | null): Date | null {
  if (!v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

const authorInclude = {
  workContributors: { where: { role: "author" as const }, orderBy: { displayOrder: "asc" as const }, select: { partner: { select: { firstName: true, lastName: true } } } },
} as const;
function authorsOf(w: { workContributors: { partner: { firstName: string; lastName: string } }[] }): string[] {
  return w.workContributors.map((c) => `${c.partner.firstName} ${c.partner.lastName}`.trim()).filter(Boolean);
}

async function digitalRightsByManuscript(ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const contracts = await prisma.contract.findMany({
    where: { manuscriptId: { in: ids }, deletedAt: null, status: "active" },
    select: { manuscriptId: true, type: true, status: true, formats: true },
  });
  return new Set(contracts.filter(contractCoversDigital).map((c) => c.manuscriptId!).filter(Boolean));
}

// Dernière version de chaque fichier (EPUB / couverture) d'une fiche.
async function latestFiles(listingId: string | null) {
  const out: Record<FileKind, { version_id: string; version: number; size: number; uploaded_at: Date } | null> = { epub: null, cover: null };
  if (!listingId) return out;
  const docs = await prisma.document.findMany({
    where: { entityType: LISTING_ENTITY, entityId: listingId, deletedAt: null },
    include: { versions: { orderBy: { versionNumber: "desc" }, take: 1 } },
  });
  for (const kind of Object.keys(FILE_KINDS) as FileKind[]) {
    const doc = docs.find((d) => d.category === FILE_KINDS[kind].category && d.title === FILE_KINDS[kind].title);
    const v = doc?.versions[0];
    if (v) out[kind] = { version_id: v.id, version: v.versionNumber, size: v.fileSize, uploaded_at: v.uploadedAt };
  }
  return out;
}

async function loadDetail(manuscriptId: string) {
  const manuscript = await prisma.manuscript.findFirst({
    where: { id: manuscriptId, deletedAt: null },
    select: {
      id: true, manuscriptNumber: true, title: true, subtitle: true, ...authorInclude,
      workMetadata: { select: { summary: true } },
      isbns: { where: { format: "epub" }, select: { isbn13: true, status: true } },
    },
  });
  if (!manuscript) return null;
  const listing = await prisma.ebookListing.findFirst({ where: { manuscriptId, deletedAt: null } });
  const digital = (await digitalRightsByManuscript([manuscriptId])).has(manuscriptId);
  const files = await latestFiles(listing?.id ?? null);

  // Préremplissage depuis la fiche ouvrage tant qu'aucune fiche KDP n'existe.
  const description = listing ? listing.description : manuscript.workMetadata?.summary ?? null;
  const keywords = listing?.keywords ?? [];
  const categories = listing?.categories ?? [];
  const priceUsd = num(listing?.priceUsd);
  const royaltyOption = listing?.royaltyOption ?? "r70";
  const checks = computeEbookChecks({
    digitalRights: digital, description, keywords, categories, priceUsd, royaltyOption,
    hasEpub: Boolean(files.epub), hasCover: Boolean(files.cover),
  });

  return {
    manuscript: {
      id: manuscript.id, reference: manuscript.manuscriptNumber, title: manuscript.title, subtitle: manuscript.subtitle,
      authors: authorsOf(manuscript), isbn_epub: manuscript.isbns[0]?.isbn13 ?? null,
    },
    listing: {
      id: listing?.id ?? null,
      status: listing?.status ?? "a_preparer",
      description, keywords, categories,
      price_usd: priceUsd, price_eur: num(listing?.priceEur),
      royalty_option: royaltyOption,
      kdp_select: listing?.kdpSelect ?? false, drm: listing?.drm ?? false,
      asin: listing?.asin ?? null, amazon_url: listing?.amazonUrl ?? null,
      submitted_at: listing?.submittedAt ?? null, live_at: listing?.liveAt ?? null,
      notes: listing?.notes ?? null, updated_at: listing?.updatedAt ?? null,
    },
    digital_rights: digital,
    files,
    checks,
    ready: blockingFailures(checks).length === 0,
  };
}

async function ensureListing(manuscriptId: string, userId: string, summary: string | null) {
  const existing = await prisma.ebookListing.findUnique({ where: { manuscriptId } });
  if (existing && !existing.deletedAt) return existing;
  if (existing) return prisma.ebookListing.update({ where: { id: existing.id }, data: { deletedAt: null, updatedBy: userId } });
  return prisma.ebookListing.create({ data: { manuscriptId, description: summary, createdBy: userId, updatedBy: userId } });
}

function accountView(a: Awaited<ReturnType<typeof prisma.kdpAccount.findUnique>>, responsableName: string | null) {
  const steps = {
    step_account: a?.stepAccount ?? false,
    step_company: a?.stepCompany ?? false,
    step_bank: a?.stepBank ?? false,
    step_tax: a?.stepTax ?? false,
  };
  return {
    exists: Boolean(a),
    account_email: a?.accountEmail ?? null,
    responsable: a?.responsableId ? { id: a.responsableId, name: responsableName ?? "—" } : null,
    amazon_created_at: a?.amazonCreatedAt ?? null,
    ...steps,
    withholding_rate: num(a?.withholdingRate),
    notes: a?.notes ?? null,
    complete: Object.values(steps).every(Boolean),
    updated_at: a?.updatedAt ?? null,
  };
}

export default async function ebooksKdpRoutes(fastify: FastifyInstance) {
  // ── Compte KDP de la maison ──────────────────────────────────────────────
  fastify.get("/api/v1/marketing/kdp/account", { preHandler: READ }, async (_request, reply) => {
    const a = await prisma.kdpAccount.findUnique({ where: { singleton: "eclosion" } });
    const u = a?.responsableId ? await prisma.user.findUnique({ where: { id: a.responsableId }, select: { username: true } }) : null;
    return reply.send(accountView(a, u?.username ?? null));
  });

  fastify.patch("/api/v1/marketing/kdp/account", { preHandler: WRITE }, async (request, reply) => {
    const parsed = accountSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ code: "validation_error", message: "Champs invalides (adresse e-mail ou taux de retenue)." });
    const d = parsed.data;
    const data = {
      ...(d.account_email !== undefined ? { accountEmail: d.account_email || null } : {}),
      ...(d.responsable_id !== undefined ? { responsableId: d.responsable_id } : {}),
      ...(d.amazon_created_at !== undefined ? { amazonCreatedAt: toDate(d.amazon_created_at) } : {}),
      ...(d.step_account !== undefined ? { stepAccount: d.step_account } : {}),
      ...(d.step_company !== undefined ? { stepCompany: d.step_company } : {}),
      ...(d.step_bank !== undefined ? { stepBank: d.step_bank } : {}),
      ...(d.step_tax !== undefined ? { stepTax: d.step_tax } : {}),
      ...(d.withholding_rate !== undefined ? { withholdingRate: d.withholding_rate } : {}),
      ...(d.notes !== undefined ? { notes: d.notes || null } : {}),
      updatedBy: request.user!.id,
    };
    const a = await prisma.kdpAccount.upsert({
      where: { singleton: "eclosion" },
      update: data,
      create: { singleton: "eclosion", ...data, createdBy: request.user!.id },
    });
    await writeAuditLog({ userId: request.user!.id, action: "update", entityType: "kdp_account", entityId: a.id, newValues: d, ipAddress: request.ip });
    const u = a.responsableId ? await prisma.user.findUnique({ where: { id: a.responsableId }, select: { username: true } }) : null;
    return reply.send(accountView(a, u?.username ?? null));
  });

  // ── Liste : fiches existantes + ouvrages ayant les droits numériques ──────
  fastify.get("/api/v1/marketing/ebooks", { preHandler: READ }, async (_request, reply) => {
    const listings = await prisma.ebookListing.findMany({
      where: { deletedAt: null },
      select: { id: true, manuscriptId: true, status: true, asin: true, amazonUrl: true, updatedAt: true },
    });
    const activeContracts = await prisma.contract.findMany({
      where: { deletedAt: null, status: "active", manuscriptId: { not: null } },
      select: { manuscriptId: true, type: true, status: true, formats: true },
    });
    const digital = new Set(activeContracts.filter(contractCoversDigital).map((c) => c.manuscriptId!));
    const ids = Array.from(new Set([...listings.map((l) => l.manuscriptId), ...digital]));
    const manuscripts = await prisma.manuscript.findMany({
      where: { id: { in: ids }, deletedAt: null },
      select: { id: true, manuscriptNumber: true, title: true, ...authorInclude },
      orderBy: { title: "asc" },
    });
    const byMs = new Map(listings.map((l) => [l.manuscriptId, l]));
    const items = manuscripts.map((m) => {
      const l = byMs.get(m.id);
      return {
        manuscript: { id: m.id, reference: m.manuscriptNumber, title: m.title, authors: authorsOf(m) },
        status: l?.status ?? null,
        digital_rights: digital.has(m.id),
        asin: l?.asin ?? null,
        amazon_url: l?.amazonUrl ?? null,
        updated_at: l?.updatedAt ?? null,
      };
    });
    return reply.send({ items });
  });

  // ── Fiche ebook d'un ouvrage ──────────────────────────────────────────────
  fastify.get("/api/v1/marketing/ebooks/:manuscriptId", { preHandler: READ }, async (request, reply) => {
    const { manuscriptId } = request.params as { manuscriptId: string };
    const detail = await loadDetail(manuscriptId);
    if (!detail) return reply.code(404).send({ code: "not_found", message: "Ouvrage introuvable." });
    return reply.send(detail);
  });

  fastify.patch("/api/v1/marketing/ebooks/:manuscriptId", { preHandler: WRITE }, async (request, reply) => {
    const { manuscriptId } = request.params as { manuscriptId: string };
    const parsed = listingSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ code: "validation_error", message: `Champs invalides : ${KDP_KEYWORDS_REQUIRED} mots-clés et ${KDP_CATEGORIES_MAX} catégories au maximum, prix positifs.` });
    }
    const ms = await prisma.manuscript.findFirst({ where: { id: manuscriptId, deletedAt: null }, select: { id: true, workMetadata: { select: { summary: true } } } });
    if (!ms) return reply.code(404).send({ code: "not_found", message: "Ouvrage introuvable." });
    const d = parsed.data;
    const listing = await ensureListing(manuscriptId, request.user!.id, ms.workMetadata?.summary ?? null);
    await prisma.ebookListing.update({
      where: { id: listing.id },
      data: {
        ...(d.description !== undefined ? { description: d.description?.trim() || null } : {}),
        ...(d.keywords !== undefined ? { keywords: cleanList(d.keywords) } : {}),
        ...(d.categories !== undefined ? { categories: cleanList(d.categories) } : {}),
        ...(d.price_usd !== undefined ? { priceUsd: d.price_usd } : {}),
        ...(d.price_eur !== undefined ? { priceEur: d.price_eur } : {}),
        ...(d.royalty_option !== undefined ? { royaltyOption: d.royalty_option } : {}),
        ...(d.kdp_select !== undefined ? { kdpSelect: d.kdp_select } : {}),
        ...(d.drm !== undefined ? { drm: d.drm } : {}),
        ...(d.notes !== undefined ? { notes: d.notes || null } : {}),
        updatedBy: request.user!.id,
      },
    });
    let detail = (await loadDetail(manuscriptId))!;
    // Une fiche « prête » qui ne passe plus les contrôles redevient « à préparer ».
    if (detail.listing.status === "pret" && !detail.ready) {
      await prisma.ebookListing.update({ where: { id: listing.id }, data: { status: "a_preparer", updatedBy: request.user!.id } });
      detail = (await loadDetail(manuscriptId))!;
    }
    await writeAuditLog({ userId: request.user!.id, action: "update", entityType: "ebook_listing", entityId: listing.id, newValues: { manuscript: manuscriptId, ...d }, ipAddress: request.ip });
    return reply.send(detail);
  });

  // Changement de statut : à préparer → prêt → déposé sur KDP → en ligne (→ retiré).
  fastify.post("/api/v1/marketing/ebooks/:manuscriptId/status", { preHandler: WRITE }, async (request, reply) => {
    const { manuscriptId } = request.params as { manuscriptId: string };
    const parsed = statusSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ code: "validation_error", message: "Statut ou lien Amazon invalide." });
    const detail = await loadDetail(manuscriptId);
    if (!detail) return reply.code(404).send({ code: "not_found", message: "Ouvrage introuvable." });
    if (!detail.listing.id) return reply.code(409).send({ code: "conflict", message: "Enregistrez d'abord la fiche ebook de cet ouvrage." });
    const { status, asin, amazon_url } = parsed.data;
    const current = detail.listing.status;
    const failures = blockingFailures(detail.checks);
    const data: Record<string, unknown> = { status, updatedBy: request.user!.id };

    if (status === "pret" || status === "depose") {
      if (failures.length > 0) {
        return reply.code(409).send({
          code: "conflict",
          message: `Fiche incomplète (${failures.length} point(s)) : ${failures.map((f) => f.message).join(" ")}`,
          details: failures,
        });
      }
      if (status === "depose") data.submittedAt = new Date();
    }
    if (status === "en_ligne") {
      const finalAsin = asin || detail.listing.asin || "";
      if (!isValidAsin(finalAsin)) {
        return reply.code(409).send({ code: "conflict", message: `ASIN invalide ou manquant (« ${finalAsin || "vide"} ») : 10 lettres majuscules ou chiffres, par exemple B0CXYZ1234, visible sur la fiche KDP du livre.` });
      }
      if (current !== "depose" && current !== "en_ligne" && current !== "retire") {
        return reply.code(409).send({ code: "conflict", message: "Le livre doit d'abord être marqué « déposé sur KDP » avant d'être déclaré en ligne." });
      }
      data.asin = finalAsin;
      if (amazon_url !== undefined) data.amazonUrl = amazon_url || null;
      data.liveAt = new Date();
    }
    if (status === "retire" && current !== "en_ligne") {
      return reply.code(409).send({ code: "conflict", message: "Seul un ebook en ligne peut être marqué retiré de la vente." });
    }

    await prisma.ebookListing.update({ where: { id: detail.listing.id }, data });
    await writeAuditLog({
      userId: request.user!.id, action: "status_change", entityType: "ebook_listing", entityId: detail.listing.id,
      oldValues: { status: current }, newValues: { status, asin: data.asin ?? undefined }, ipAddress: request.ip,
    });
    return reply.send(await loadDetail(manuscriptId));
  });

  // ── Fichiers (GED versionnée : un nouveau dépôt n'écrase jamais l'ancien) ──
  fastify.post("/api/v1/marketing/ebooks/:manuscriptId/files/:kind", { preHandler: WRITE }, async (request, reply) => {
    const { manuscriptId, kind } = request.params as { manuscriptId: string; kind: string };
    if (!(kind in FILE_KINDS)) return reply.code(400).send({ code: "validation_error", message: "Type de fichier inconnu (epub ou cover)." });
    const k = kind as FileKind;
    const ms = await prisma.manuscript.findFirst({ where: { id: manuscriptId, deletedAt: null }, select: { id: true, workMetadata: { select: { summary: true } } } });
    if (!ms) return reply.code(404).send({ code: "not_found", message: "Ouvrage introuvable." });
    const file = await request.file();
    if (!file) return reply.code(400).send({ code: "validation_error", message: "Fichier requis." });
    const name = file.filename.toLowerCase();
    if (k === "epub" && !name.endsWith(".epub")) {
      return reply.code(400).send({ code: "validation_error", message: `Le fichier « ${file.filename} » n'est pas un EPUB (extension .epub attendue).` });
    }
    if (k === "cover" && !/\.(jpe?g|tiff?)$/.test(name)) {
      return reply.code(400).send({ code: "validation_error", message: `La couverture « ${file.filename} » doit être au format JPG ou TIFF, comme l'exige Amazon.` });
    }
    const buffer = await file.toBuffer();
    const listing = await ensureListing(manuscriptId, request.user!.id, ms.workMetadata?.summary ?? null);
    const spec = FILE_KINDS[k];
    let doc = await prisma.document.findFirst({ where: { entityType: LISTING_ENTITY, entityId: listing.id, category: spec.category, title: spec.title, deletedAt: null } });
    if (!doc) {
      doc = await prisma.document.create({
        data: { entityType: LISTING_ENTITY, entityId: listing.id, category: spec.category, title: spec.title, createdBy: request.user!.id, updatedBy: request.user!.id },
      });
    }
    const stored = await storeFile(buffer, file.filename);
    const last = await prisma.documentVersion.findFirst({ where: { documentId: doc.id }, orderBy: { versionNumber: "desc" } });
    const mime = k === "epub" ? "application/epub+zip" : file.mimetype;
    const version = await prisma.documentVersion.create({
      data: {
        documentId: doc.id, versionNumber: (last?.versionNumber ?? 0) + 1,
        filePath: stored.filePath, fileSize: stored.fileSize, mimeType: mime, sha256Hash: stored.sha256Hash,
        changeSummary: file.filename, uploadedBy: request.user!.id,
      },
    });
    await writeAuditLog({ userId: request.user!.id, action: "create", entityType: "document_version", entityId: version.id, newValues: { ebook_listing: listing.id, kind: k, sha256Hash: stored.sha256Hash }, ipAddress: request.ip });
    return reply.code(201).send(await loadDetail(manuscriptId));
  });

  fastify.get("/api/v1/marketing/ebooks/:manuscriptId/files/:kind", { preHandler: READ }, async (request, reply) => {
    const { manuscriptId, kind } = request.params as { manuscriptId: string; kind: string };
    if (!(kind in FILE_KINDS)) return reply.code(400).send({ code: "validation_error", message: "Type de fichier inconnu (epub ou cover)." });
    const listing = await prisma.ebookListing.findFirst({ where: { manuscriptId, deletedAt: null }, select: { id: true } });
    const files = await latestFiles(listing?.id ?? null);
    const f = files[kind as FileKind];
    if (!f) return reply.code(404).send({ code: "not_found", message: "Aucun fichier déposé." });
    const v = await prisma.documentVersion.findUniqueOrThrow({ where: { id: f.version_id } });
    const buffer = await readStoredFile(v.filePath);
    const ext = kind === "epub" ? "epub" : (v.changeSummary?.split(".").pop() ?? "jpg");
    reply.header("content-type", v.mimeType);
    reply.header("content-disposition", `attachment; filename="ebook-${kind}-v${v.versionNumber}.${ext}"`);
    return reply.send(buffer);
  });
}
