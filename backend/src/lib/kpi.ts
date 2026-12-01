import { prisma } from "./prisma.js";
import { availableQuantity } from "./stock.js";
import { invoiceNetPayable } from "./invoicing.js";

// Ch. 5 §5.3, Ch. 20 §20.2-20.3 : le tableau de bord Direction générale et le
// module Rapports lisent tous deux ce registre — une seule source de
// vérité pour chaque indicateur diffusé. Portée volontairement limitée à un
// sous-ensemble représentatif de chaque famille (cf. docs/JOURNAL_TECHNIQUE.md)
// plutôt qu'un moteur de restitution générique : chaque fonction est un
// calcul explicite, documenté par la définition du dictionnaire KPI
// correspondant (voir seed des kpi_definitions).

export async function editorialIndicators() {
  const statuses = await prisma.workflowStatus.findMany({
    orderBy: { stepOrder: "asc" },
    include: { _count: { select: { manuscripts: { where: { deletedAt: null } } } } },
  });
  return {
    total: await prisma.manuscript.count({ where: { deletedAt: null } }),
    by_status: statuses.map((s) => ({ code: s.code, label: s.label, step_order: s.stepOrder, count: s._count.manuscripts })),
  };
}

export async function productionIndicators() {
  const [tasksLate, tasksDone, tasksOnTimeDone, allTasks] = await Promise.all([
    prisma.task.count({ where: { deletedAt: null, status: { notIn: ["terminee", "validee"] }, plannedEnd: { lt: new Date() } } }),
    prisma.task.count({ where: { deletedAt: null, status: { in: ["terminee", "validee"] } } }),
    prisma.task.count({
      where: { deletedAt: null, status: { in: ["terminee", "validee"] }, actualEnd: { not: null }, plannedEnd: { not: null } },
    }),
    prisma.task.findMany({
      where: { deletedAt: null, status: { in: ["terminee", "validee"] }, actualEnd: { not: null }, plannedEnd: { not: null } },
      select: { actualEnd: true, plannedEnd: true },
    }),
  ]);
  const onTimeCount = allTasks.filter((t) => t.actualEnd! <= t.plannedEnd!).length;
  const onTimeRate = tasksOnTimeDone > 0 ? Math.round((onTimeCount / tasksOnTimeDone) * 10000) / 100 : null;

  const workloadByDepartment = await prisma.task.groupBy({
    by: ["stepId"],
    where: { deletedAt: null, status: { in: ["en_cours", "non_commencee"] } },
    _count: true,
  });

  return {
    projects_in_progress: await prisma.manuscript.count({ where: { deletedAt: null, status: { code: { notIn: ["ARCHIVAGE"] } } } }),
    tasks_done: tasksDone,
    tasks_late: tasksLate,
    on_time_rate_pct: onTimeRate,
    open_tasks_by_step: workloadByDepartment.length,
  };
}

// Les prestations « compte d'auteur » (devis éditorial / impression /
// communication) sont facturées via la Finance mais NE SONT PAS des ventes
// commerciales de livres : on les exclut des indicateurs commerciaux (ventes,
// chiffre d'affaires, meilleures ventes) pour ne pas gonfler le tableau de bord
// avec des services. Elles restent bien comptées côté Finance (créances).
const PRESTATION_QUOTE_SOURCES = ["editorial_quote", "impression_quote", "communication_quote"];

export async function commercialIndicators() {
  const [invoiceLines, stockItems, revenueInvoices] = await Promise.all([
    prisma.invoiceLine.findMany({
      // Une facture ANNULÉE (annulation validée par le DG) sort du chiffre
      // d'affaires ; celle dont l'annulation est seulement DEMANDÉE compte encore.
      where: { invoice: { sourceType: { notIn: PRESTATION_QUOTE_SOURCES }, status: { not: "cancelled" } } },
      include: { invoice: true, isbn: { include: { manuscript: true } } },
    }),
    prisma.stockItem.findMany({ where: { condition: "vendable" } }),
    // Chiffre d'affaires = montant RÉELLEMENT facturé : le TTC NET (après remise)
    // porté par l'en-tête de facture, avoirs déduits — même base que le « Bilan
    // par année » et le « CA par famille », pour un seul chiffre cohérent partout
    // (les lignes conservent le brut avant remise : on ne s'en sert donc PAS ici).
    prisma.invoice.findMany({
      where: { type: "invoice", status: { not: "cancelled" }, sourceType: { notIn: PRESTATION_QUOTE_SOURCES } },
      include: { creditNotes: true },
    }),
  ]);

  let revenueTotal = 0;
  for (const inv of revenueInvoices) {
    const credited = inv.creditNotes.reduce((s, c) => s + Number(c.totalTtc), 0);
    revenueTotal += Math.max(Number(inv.totalTtc) - credited, 0);
  }

  let unitsSold = 0;
  const byTitle = new Map<string, { title: string; units: number; revenue: number }>();
  for (const line of invoiceLines) {
    const sign = line.invoice.type === "credit_note" ? -1 : 1;
    unitsSold += sign * line.quantity;
    const title = line.isbn?.manuscript?.title;
    if (title) {
      const entry = byTitle.get(title) ?? { title, units: 0, revenue: 0 };
      entry.units += sign * line.quantity;
      entry.revenue += sign * Number(line.lineTotal);
      byTitle.set(title, entry);
    }
  }
  const bestSellers = [...byTitle.values()].sort((a, b) => b.units - a.units).slice(0, 5);
  const stockOuts = stockItems.filter((item) => availableQuantity(item) <= item.outOfStockThreshold).length;

  return {
    units_sold: unitsSold,
    revenue_total: Math.round(revenueTotal * 100) / 100,
    best_sellers: bestSellers,
    stock_outs: stockOuts,
  };
}

// Ventilation du chiffre d'affaires par famille (décision opérateur du
// 31/07/2026) : livre scolaire & parascolaire, livre général & littérature,
// communication & marketing, prestations d'édition (compte d'auteur). Pour
// chaque famille on distingue le CA FACTURÉ, le CA ENCAISSÉ et les CRÉANCES
// (vente à crédit restant à encaisser). Montants TTC, pour que
// facturé = encaissé + créances. Les factures annulées sont exclues et les
// avoirs viennent en déduction du facturé.
export type RevenueFamilyKey = "livre_scolaire" | "livre_general" | "communication" | "prestations";

const FAMILY_LABELS: Record<RevenueFamilyKey, string> = {
  livre_scolaire: "Livre scolaire & parascolaire",
  livre_general: "Livre général & littérature",
  communication: "Communication & marketing",
  prestations: "Prestations d'édition (compte d'auteur)",
};

type InvoiceForFamily = {
  sourceType: string;
  billingOrder: { category: string } | null;
  lines: { isbn: { manuscript: { editorialSegment: string | null } | null } | null }[];
};

function classifyInvoiceFamily(inv: InvoiceForFamily): RevenueFamilyKey {
  if (inv.sourceType === "communication_quote") return "communication";
  if (inv.sourceType === "editorial_quote" || inv.sourceType === "impression_quote") return "prestations";
  // Vente de livre : une commande à facturer « livre scolaire » fait foi ;
  // sinon on lit le segment éditorial des ouvrages facturés ; défaut « général ».
  if (inv.billingOrder?.category === "livre_scolaire") return "livre_scolaire";
  if (inv.lines.some((l) => l.isbn?.manuscript?.editorialSegment === "scolaire")) return "livre_scolaire";
  return "livre_general";
}

export async function revenueByFamily(range?: { from?: Date; to?: Date }) {
  const invoices = await prisma.invoice.findMany({
    where: {
      type: "invoice",
      status: { not: "cancelled" },
      ...(range?.from || range?.to ? { createdAt: { ...(range.from ? { gte: range.from } : {}), ...(range.to ? { lte: range.to } : {}) } } : {}),
    },
    include: {
      paymentAllocations: true,
      creditNotes: true,
      billingOrder: true,
      lines: { include: { isbn: { include: { manuscript: true } } } },
    },
  });

  const blank = () => ({ factureHt: 0, facture: 0, encaisse: 0, creances: 0 });
  const acc: Record<RevenueFamilyKey, ReturnType<typeof blank>> = {
    livre_scolaire: blank(),
    livre_general: blank(),
    communication: blank(),
    prestations: blank(),
  };

  for (const inv of invoices) {
    const fam = classifyInvoiceFamily(inv);
    const creditedTtc = inv.creditNotes.reduce((s, c) => s + Number(c.totalTtc), 0);
    const creditedHt = inv.creditNotes.reduce((s, c) => s + Number(c.totalHt), 0);
    const facture = Math.max(Number(inv.totalTtc) - creditedTtc, 0);
    const factureHt = Math.max(Number(inv.totalHt) - creditedHt, 0);
    const allocated = inv.paymentAllocations.reduce((s, a) => s + Number(a.amount), 0);
    const encaisse = Math.min(allocated, facture);
    acc[fam].facture += facture;
    acc[fam].factureHt += factureHt;
    acc[fam].encaisse += encaisse;
    acc[fam].creances += Math.max(facture - encaisse, 0);
  }

  const round = (n: number) => Math.round(n * 100) / 100;
  const total = blank();
  const families = (Object.keys(acc) as RevenueFamilyKey[]).map((key) => {
    total.factureHt += acc[key].factureHt;
    total.facture += acc[key].facture;
    total.encaisse += acc[key].encaisse;
    total.creances += acc[key].creances;
    return { key, label: FAMILY_LABELS[key], factureHt: round(acc[key].factureHt), facture: round(acc[key].facture), encaisse: round(acc[key].encaisse), creances: round(acc[key].creances) };
  });
  return {
    families,
    total: { factureHt: round(total.factureHt), facture: round(total.facture), encaisse: round(total.encaisse), creances: round(total.creances) },
  };
}

// Réservé aux profils habilités (finance:consultation, Ch. 5 §5.2, §18).
export async function financialIndicators() {
  const [costEntries, purchaseOrders, expensesUnpaid, royaltyDue, invoices] = await Promise.all([
    prisma.costEntry.aggregate({ _sum: { amount: true } }),
    prisma.purchaseOrder.aggregate({ _sum: { amount: true } }),
    prisma.expense.aggregate({ where: { status: { in: ["a_valider", "en_attente_dg", "validee"] } }, _sum: { amount: true } }),
    prisma.royaltyStatement.aggregate({ where: { status: "issued" }, _sum: { balanceDue: true } }),
    prisma.invoice.findMany({ where: { type: "invoice", status: { not: "cancelled" } }, include: { paymentAllocations: true, creditNotes: true } }),
  ]);

  const invoicesPending = invoices.reduce((sum, invoice) => {
    const allocated = invoice.paymentAllocations.reduce((s, a) => s + Number(a.amount), 0);
    const credited = invoice.creditNotes.reduce((s, c) => s + Number(c.totalTtc), 0);
    const due = invoiceNetPayable(invoice) - allocated - credited;
    return sum + Math.max(due, 0);
  }, 0);

  const [incoming, outgoing] = await Promise.all([
    prisma.payment.aggregate({ where: { direction: "in" }, _sum: { amount: true } }),
    prisma.payment.aggregate({ where: { direction: "out" }, _sum: { amount: true } }),
  ]);

  return {
    production_cost_total: Math.round((Number(costEntries._sum.amount ?? 0) + Number(purchaseOrders._sum.amount ?? 0)) * 100) / 100,
    expenses_engaged: Math.round(Number(expensesUnpaid._sum.amount ?? 0) * 100) / 100,
    royalties_due: Math.round(Number(royaltyDue._sum.balanceDue ?? 0) * 100) / 100,
    invoices_pending: Math.round(invoicesPending * 100) / 100,
    treasury_position: Math.round((Number(incoming._sum.amount ?? 0) - Number(outgoing._sum.amount ?? 0)) * 100) / 100,
  };
}

// Registre par code (Ch. 20 §20.2) : GET /kpi/:code s'appuie sur cette
// fonction unique par indicateur du dictionnaire (kpi_definitions), pour
// garantir une seule source de vérité et une seule formule par indicateur.
export const KPI_REGISTRY: Record<string, () => Promise<unknown>> = {
  manuscripts_by_status: async () => (await editorialIndicators()).by_status,
  on_time_rate_pct: async () => (await productionIndicators()).on_time_rate_pct,
  revenue_total: async () => (await commercialIndicators()).revenue_total,
  royalties_due: async () => (await financialIndicators()).royalties_due,
  treasury_position: async () => (await financialIndicators()).treasury_position,
};

// ── Bilan par année (Ch. 5) : chaque grand indicateur décliné par année, plus
// le mouvement global (tendance annuelle + cumul tout-temps). Les ventes de
// livre SCOLAIRE (canal « commande à facturer ») sont dissociées des ventes de
// livre SIMPLE/général (sorties de stock). Un seul chargement par source.
export async function annualSummary(requestedYear?: number) {
  const yearOf = (d: Date | null | undefined) => (d ? new Date(d).getUTCFullYear() : null);
  const blankFam = () => ({ factureHt: 0, facture: 0, encaisse: 0, creances: 0 });
  type Fam = { factureHt: number; facture: number; encaisse: number; creances: number };

  // 1) Chiffre d'affaires (factures) bucketé par année + famille.
  const invoices = await prisma.invoice.findMany({
    where: { type: "invoice", status: { not: "cancelled" } },
    include: { paymentAllocations: true, creditNotes: true, billingOrder: true, lines: { include: { isbn: { include: { manuscript: true } } } } },
  });
  const caByYear = new Map<number, Record<RevenueFamilyKey, Fam>>();
  const ensureYear = (y: number) => {
    let rec = caByYear.get(y);
    if (!rec) { rec = { livre_scolaire: blankFam(), livre_general: blankFam(), communication: blankFam(), prestations: blankFam() }; caByYear.set(y, rec); }
    return rec;
  };
  for (const inv of invoices) {
    const y = yearOf(inv.createdAt);
    if (!y) continue;
    const fam = classifyInvoiceFamily(inv);
    const creditedTtc = inv.creditNotes.reduce((s, c) => s + Number(c.totalTtc), 0);
    const creditedHt = inv.creditNotes.reduce((s, c) => s + Number(c.totalHt), 0);
    const facture = Math.max(Number(inv.totalTtc) - creditedTtc, 0);
    const factureHt = Math.max(Number(inv.totalHt) - creditedHt, 0);
    const allocated = inv.paymentAllocations.reduce((s, a) => s + Number(a.amount), 0);
    const encaisse = Math.min(allocated, facture);
    const b = ensureYear(y)[fam];
    b.facture += facture; b.factureHt += factureHt; b.encaisse += encaisse; b.creances += Math.max(facture - encaisse, 0);
  }

  // 2) Ouvrages parus (date de parution).
  const parus = await prisma.manuscript.findMany({ where: { deletedAt: null, publicationDate: { not: null } }, select: { publicationDate: true } });
  const parusByYear = new Map<number, number>();
  for (const m of parus) { const y = yearOf(m.publicationDate); if (y) parusByYear.set(y, (parusByYear.get(y) ?? 0) + 1); }

  // 3) Exemplaires — livre SCOLAIRE (canal commande à facturer).
  const schoolEntries = await prisma.schoolRoyaltyEntry.findMany({ select: { quantity: true, computedAt: true } });
  const scoUnitsByYear = new Map<number, number>();
  for (const e of schoolEntries) { const y = yearOf(e.computedAt); if (y) scoUnitsByYear.set(y, (scoUnitsByYear.get(y) ?? 0) + e.quantity); }

  // 4) Exemplaires — livre SIMPLE/général (sorties de stock : ventes).
  const outs = await prisma.stockMovement.findMany({ where: { type: "sale_out" }, select: { quantity: true, movedAt: true } });
  const genUnitsByYear = new Map<number, number>();
  for (const o of outs) { const y = yearOf(o.movedAt); if (y) genUnitsByYear.set(y, (genUnitsByYear.get(y) ?? 0) + o.quantity); }

  // 5) Droits versés aux auteurs (paiements de droits), brut, par année.
  const pays = await prisma.royaltyPayment.findMany({ select: { amount: true, taxWithheld: true, paidAt: true } });
  const droitsByYear = new Map<number, number>();
  for (const p of pays) { const y = yearOf(p.paidAt); if (y) droitsByYear.set(y, (droitsByYear.get(y) ?? 0) + Number(p.amount) + Number(p.taxWithheld)); }

  const allYears = new Set<number>([...caByYear.keys(), ...parusByYear.keys(), ...scoUnitsByYear.keys(), ...genUnitsByYear.keys(), ...droitsByYear.keys()]);
  allYears.add(new Date().getUTCFullYear());
  const years = [...allYears].sort((a, b) => b - a);
  const year = requestedYear && years.includes(requestedYear) ? requestedYear : years[0];

  const round = (n: number) => Math.round(n * 100) / 100;
  const famView = (rec?: Record<RevenueFamilyKey, Fam>) => {
    const acc = rec ?? { livre_scolaire: blankFam(), livre_general: blankFam(), communication: blankFam(), prestations: blankFam() };
    const total = blankFam();
    const families = (Object.keys(acc) as RevenueFamilyKey[]).map((key) => {
      total.factureHt += acc[key].factureHt; total.facture += acc[key].facture; total.encaisse += acc[key].encaisse; total.creances += acc[key].creances;
      return { key, label: FAMILY_LABELS[key], factureHt: round(acc[key].factureHt), facture: round(acc[key].facture), encaisse: round(acc[key].encaisse), creances: round(acc[key].creances) };
    });
    return { families, total: { factureHt: round(total.factureHt), facture: round(total.facture), encaisse: round(total.encaisse), creances: round(total.creances) } };
  };

  const perYear = years.slice().sort((a, b) => a - b).map((y) => {
    const fv = famView(caByYear.get(y));
    return { year: y, ca_facture: fv.total.facture, ca_encaisse: fv.total.encaisse, ouvrages_parus: parusByYear.get(y) ?? 0 };
  });
  const sum = (m: Map<number, number>) => [...m.values()].reduce((s, v) => s + v, 0);

  return {
    years,
    year,
    ca: famView(caByYear.get(year)),
    ouvrages_parus: parusByYear.get(year) ?? 0,
    exemplaires: { scolaire: scoUnitsByYear.get(year) ?? 0, simple: genUnitsByYear.get(year) ?? 0 },
    droits_verses: round(droitsByYear.get(year) ?? 0),
    global: {
      per_year: perYear,
      total: {
        ca_facture: round(perYear.reduce((s, p) => s + p.ca_facture, 0)),
        ca_encaisse: round(perYear.reduce((s, p) => s + p.ca_encaisse, 0)),
        ouvrages_parus: sum(parusByYear),
        exemplaires_scolaire: sum(scoUnitsByYear),
        exemplaires_simple: sum(genUnitsByYear),
        droits_verses: round(sum(droitsByYear)),
      },
    },
  };
}
