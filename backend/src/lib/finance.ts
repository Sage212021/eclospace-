import { prisma } from "./prisma.js";

// Solde dû par facture = montant NET à régler − allocations reçues ; encours
// client (Ch. 17 §17.3, §17.5) = somme des soldes dus, factures uniquement (les
// avoirs réduisent directement le solde de la facture d'origine s'ils y
// sont rattachés, sinon ils sont soustraits globalement). Le montant net à
// régler tient compte de la RETENUE À LA SOURCE (D-088) : avec retenue, le client
// ne doit que le N.A.P = HT − IR (il reverse l'IR directement à l'État).
export async function computeCustomerOutstandingBalance(customerId: string): Promise<number> {
  const invoices = await prisma.invoice.findMany({
    where: { customerId, type: "invoice", status: { not: "cancelled" } },
    include: { paymentAllocations: true, creditNotes: true },
  });
  return invoices.reduce((sum, invoice) => {
    const allocated = invoice.paymentAllocations.reduce((s, a) => s + Number(a.amount), 0);
    const credited = invoice.creditNotes.reduce((s, c) => s + Number(c.totalTtc), 0);
    const wr = Number(invoice.withholdingRatePct ?? 0);
    const netPayable = wr > 0
      ? Math.round((Number(invoice.totalHt) - Math.round(Number(invoice.totalHt) * wr) / 100) * 100) / 100
      : Number(invoice.totalTtc);
    const due = netPayable - allocated - credited;
    return sum + Math.max(due, 0);
  }, 0);
}
