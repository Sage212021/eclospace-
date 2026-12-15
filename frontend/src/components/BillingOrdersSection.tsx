import { useEffect, useMemo, useState } from "react";
import {
  listCustomers,
  createCustomer,
  createBillingOrder,
  updateBillingOrder,
  getBillingOrders,
  invoiceBillingOrder,
  cancelBillingOrder,
  getInvoice,
  markInvoicePrinted,
  getPendingValidationInvoices,
  validateInvoice,
  rejectInvoiceValidation,
  getValidationThreshold,
  setValidationThreshold,
  listIsbnCatalogue,
  listPaymentMethods,
  type PaymentMethodDef,
  type Customer,
  type CustomerCategory,
  type BillingOrder,
  type BillingOrderCategory,
  type BillingOrderLineInput,
  type PendingValidationInvoice,
  type InvoiceDetail,
  type IsbnCatalogueItem,
} from "../api/client";
import { Card } from "./Card";
import { IconFinance } from "./icons";
import { IsbnCombobox } from "./IsbnCombobox";
import { printInvoice } from "../lib/print";
import { useConfirm } from "./ConfirmProvider";

// Commandes à facturer (Finance étape 3) : une commande (ex. livre scolaire),
// initiée par le DG / le commercial / la Finance, est reçue par la Finance qui
// établit la facture. Validation par seuil : au-dessus du seuil, le DG valide.

const fmt = new Intl.NumberFormat("fr-FR", { style: "currency", currency: "XAF", maximumFractionDigits: 0 });
const CATS: { key: BillingOrderCategory; label: string }[] = [
  { key: "livre_scolaire", label: "Livre scolaire" },
  { key: "livre_general", label: "Livre général / simple" },
  { key: "autre", label: "Autre" },
];
const CUSTOMER_CATS: { key: CustomerCategory; label: string }[] = [
  { key: "institution", label: "Institution (ministère, école…)" },
  { key: "librairie", label: "Librairie" },
  { key: "distributeur", label: "Distributeur" },
  { key: "particulier", label: "Particulier" },
  { key: "plateforme", label: "Plateforme" },
  { key: "auteur", label: "Auteur" },
];

// Ligne d'ouvrage (livre scolaire) en cours de saisie.
type BookLine = { isbn_id: string; description: string; quantity: string; unit_price_ht: string; royalty_rate: string };
const emptyLine = (): BookLine => ({ isbn_id: "", description: "", quantity: "", unit_price_ht: "", royalty_rate: "" });

// Ligne « Autre » (élément libre à facturer) : désignation, quantité, prix unit.
// Permet plusieurs éléments hors catégories prédéfinies sur une même commande.
type OtherLine = { description: string; quantity: string; unit_price_ht: string };
const emptyOther = (): OtherLine => ({ description: "", quantity: "1", unit_price_ht: "" });

// canValidateThreshold : validation des factures au-dessus du seuil — décision
// de GOUVERNANCE (DG / administrateur général, pilotage:administration), pas la
// Finance. Sert aussi le réglage du seuil (que seuls ces décideurs pilotent ici).
export function BillingOrdersSection({ canCreate, canInvoice, canValidateThreshold }: { canCreate: boolean; canInvoice: boolean; canValidateThreshold: boolean }) {
  const confirm = useConfirm();
  const [orders, setOrders] = useState<BillingOrder[]>([]);
  const [pending, setPending] = useState<PendingValidationInvoice[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [threshold, setThreshold] = useState<number | null>(null);
  const [showForm, setShowForm] = useState(false);
  // Reprise d'une commande « en cours d'établissement » (brouillon) : id en cours
  // de modification, ou null pour une création.
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState({ customer_id: "", category: "livre_scolaire" as BillingOrderCategory, label: "", amount_ht: "", tax_rate: "0", discount_pct: 0 });
  const [bookLines, setBookLines] = useState<BookLine[]>([emptyLine()]);
  const [otherLines, setOtherLines] = useState<OtherLine[]>([emptyOther()]);
  const [isbns, setIsbns] = useState<IsbnCatalogueItem[]>([]);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Création rapide d'un client, sans quitter le formulaire de commande.
  const [showNewCustomer, setShowNewCustomer] = useState(false);
  const [newCustomer, setNewCustomer] = useState({ name: "", category: "institution" as CustomerCategory });
  // Remise (%) choisie par commande, appliquée à l'établissement de la facture.
  const [remises, setRemises] = useState<Record<string, number>>({});
  const getRemise = (id: string) => remises[id] ?? 0;
  // Retenue à la source I.R. (précompte) par commande : % appliqué au Total TTC quand
  // le client est collecteur (0 = aucune ; usuels 2,2 / 5,5 / 11). N.A.P = TTC − retenue.
  const [withholdings, setWithholdings] = useState<Record<string, number>>({});
  const getWithholding = (id: string) => withholdings[id] ?? 0;
  const WITHHOLDING_RATES = [0, 2.2, 5.5, 11];
  // TVA réglable à l'établissement (demande DAF) : par défaut le taux du brouillon,
  // modifiable au moment d'« Établir la facture » sans rouvrir le brouillon. 19,25 %
  // = taux standard Cameroun. getTax prend le taux saisi, sinon celui du brouillon.
  const [taxOverrides, setTaxOverrides] = useState<Record<string, number>>({});
  const getTax = (o: BillingOrder) => taxOverrides[o.id] ?? Number(o.tax_rate ?? 0);
  const TVA_RATES = [0, 19.25];
  // Avance (acompte) par commande : montant versé + libellé imprimé + mode de
  // paiement. Saisie à l'établissement ; enregistrée comme encaissement réel.
  const [methods, setMethods] = useState<PaymentMethodDef[]>([]);
  const [advances, setAdvances] = useState<Record<string, { amount: string; label: string; method: string }>>({});
  const getAdvance = (id: string) => advances[id] ?? { amount: "", label: "Avance", method: "" };
  const setAdvance = (id: string, patch: Partial<{ amount: string; label: string; method: string }>) =>
    setAdvances((m) => ({ ...m, [id]: { ...getAdvance(id), ...patch } }));

  const reload = () => {
    getBillingOrders("pending").then((os) => {
      setOrders(os);
      // Pré-remplit le déroulé de remise de chaque ligne avec la remise prévue sur la commande.
      setRemises((prev) => { const next = { ...prev }; for (const o of os) if (next[o.id] == null) next[o.id] = o.discount_pct ?? 0; return next; });
      // Pré-remplit la retenue I.R. avec le taux MÉMORISÉ pour le client.
      setWithholdings((prev) => { const next = { ...prev }; for (const o of os) if (next[o.id] == null) next[o.id] = o.customer_withholding_rate_pct ?? 0; return next; });
    }).catch(() => {});
    getPendingValidationInvoices().then(setPending).catch(() => {});
    getValidationThreshold().then((t) => setThreshold(t.threshold)).catch(() => {});
  };
  useEffect(() => {
    reload();
    listCustomers().then(setCustomers).catch(() => {});
    // Catalogue des ISBN imprimés (livre papier) pour le sélecteur d'ouvrage.
    listIsbnCatalogue("print").then(setIsbns).catch(() => {});
    // Modes de paiement actifs (pour enregistrer l'encaissement de l'avance).
    listPaymentMethods().then((ms) => setMethods(ms.filter((m) => m.active))).catch(() => {});
  }, []);

  // Le livre (scolaire ou général) se saisit par ouvrage → droits d'auteur par livre.
  const detailed = form.category === "livre_scolaire" || form.category === "livre_general";
  const isAutre = form.category === "autre";
  // Segment attendu du catalogue selon la catégorie (scolaire ↔ manuels ;
  // général ↔ ouvrages simples). Le sélecteur d'ouvrage ne montre que le bon segment.
  const wantSegment: "scolaire" | "general" | null =
    form.category === "livre_scolaire" ? "scolaire" : form.category === "livre_general" ? "general" : null;
  const linesTotalHt = bookLines.reduce((s, l) => s + (Number(l.quantity) || 0) * (Number(l.unit_price_ht) || 0), 0);
  const otherTotalHt = otherLines.reduce((s, l) => s + (Number(l.quantity) || 0) * (Number(l.unit_price_ht) || 0), 0);
  // Montant HT de base selon le mode (ouvrages / lignes « Autre »).
  const baseHt = detailed ? linesTotalHt : otherTotalHt;
  // Brut TTC du formulaire (selon le mode) et net à payer après remise saisie.
  const formGrossTtc = baseHt * (1 + (Number(form.tax_rate) || 0) / 100);
  const formNet = Math.round(formGrossTtc * (1 - form.discount_pct / 100) * 100) / 100;

  // Ouvrages du bon segment (scolaire ↔ général) pour la BARRE DE RECHERCHE
  // (titre / initiales / ISBN) — remplace l'ancien menu déroulant.
  const segmentIsbns = useMemo(
    () => isbns.filter((x) => !wantSegment || (x.manuscript?.editorialSegment ?? "general") === wantSegment),
    [isbns, wantSegment],
  );

  function setLine(i: number, patch: Partial<BookLine>) {
    setBookLines((ls) => ls.map((l, idx) => (idx === i ? { ...l, ...patch } : l)));
  }
  function pickIsbn(i: number, isbnId: string) {
    const item = isbns.find((x) => x.id === isbnId);
    setBookLines((ls) =>
      ls.map((l, idx) =>
        idx === i
          ? {
              ...l,
              isbn_id: isbnId,
              // On pré-remplit le titre et le prix depuis le catalogue (modifiables).
              description: l.description || item?.manuscript?.title || "",
              unit_price_ht: l.unit_price_ht || (item?.price_ht != null ? String(item.price_ht) : ""),
            }
          : l,
      ),
    );
  }
  function resetForm() {
    setForm({ customer_id: "", category: "livre_scolaire", label: "", amount_ht: "", tax_rate: "0", discount_pct: 0 });
    setBookLines([emptyLine()]);
    setOtherLines([emptyOther()]);
    setEditingId(null);
  }

  // Reprendre / modifier une commande « en cours d'établissement » (brouillon) :
  // on recharge ses valeurs dans le formulaire, sans créer de nouveau document.
  function startEdit(o: BillingOrder) {
    setEditingId(o.id);
    setForm({
      customer_id: o.customer_id ?? "",
      category: o.category,
      label: o.label,
      amount_ht: o.lines.length === 0 ? String(o.amount_ht) : "",
      tax_rate: String(o.tax_rate ?? 0),
      discount_pct: o.discount_pct ?? 0,
    });
    const detailedCat = o.category === "livre_scolaire" || o.category === "livre_general";
    if (detailedCat) {
      setBookLines(
        o.lines.length
          ? o.lines.map((l) => ({
              isbn_id: l.isbn_id ?? "",
              description: l.description,
              quantity: String(l.quantity),
              unit_price_ht: String(l.unit_price_ht),
              royalty_rate: l.royalty_rate != null ? String(Math.round(l.royalty_rate * 100)) : "",
            }))
          : [emptyLine()],
      );
      setOtherLines([emptyOther()]);
    } else {
      setOtherLines(
        o.lines.length
          ? o.lines.map((l) => ({ description: l.description, quantity: String(l.quantity), unit_price_ht: String(l.unit_price_ht) }))
          : [emptyOther()],
      );
      setBookLines([emptyLine()]);
    }
    setShowForm(true);
    setError(null);
    setMsg(null);
    if (typeof window !== "undefined") window.scrollTo({ top: 0, behavior: "smooth" });
  }

  async function submitNewCustomer() {
    if (busy) return;
    const name = newCustomer.name.trim();
    if (!name) {
      setError("Le nom du client est requis.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const created = await createCustomer({ name, category: newCustomer.category });
      // Recharge la liste et sélectionne d'emblée le client créé.
      const list = await listCustomers();
      setCustomers(list);
      setForm((f) => ({ ...f, customer_id: created.id }));
      setShowNewCustomer(false);
      setNewCustomer({ name: "", category: "institution" });
      setMsg(`Client « ${created.name} » créé et sélectionné.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Création du client impossible.");
    } finally {
      setBusy(false);
    }
  }

  async function submitOrder() {
    if (busy) return;
    if (!form.customer_id || !form.label.trim()) {
      setError("Client et intitulé sont requis.");
      return;
    }
    let payloadLines: BillingOrderLineInput[] | undefined;
    if (detailed) {
      const filled = bookLines.filter((l) => l.description.trim() || l.quantity || l.unit_price_ht);
      if (filled.length === 0) {
        setError("Ajoutez au moins un ouvrage (titre, quantité, prix unitaire).");
        return;
      }
      for (const l of filled) {
        if (!l.description.trim() || !(Number(l.quantity) > 0) || !(Number(l.unit_price_ht) > 0)) {
          setError("Chaque ouvrage doit avoir un titre, une quantité et un prix unitaire (> 0).");
          return;
        }
        const r = l.royalty_rate.trim();
        if (r && !(Number(r) > 0 && Number(r) <= 100)) {
          setError("Le taux de droits par ouvrage doit être un pourcentage entre 0 et 100.");
          return;
        }
      }
      payloadLines = filled.map((l) => ({
        isbn_id: l.isbn_id || undefined,
        description: l.description.trim(),
        quantity: Number(l.quantity),
        unit_price_ht: Number(l.unit_price_ht),
        royalty_rate: l.royalty_rate.trim() ? Number(l.royalty_rate) / 100 : undefined,
      }));
    } else if (isAutre) {
      // « Autre » : une ou plusieurs lignes libres (désignation, quantité, prix).
      const filled = otherLines.filter((l) => l.description.trim() || l.quantity || l.unit_price_ht);
      if (filled.length === 0) {
        setError("Ajoutez au moins une ligne (désignation, quantité, prix unitaire).");
        return;
      }
      for (const l of filled) {
        if (!l.description.trim() || !(Number(l.quantity) > 0) || !(Number(l.unit_price_ht) > 0)) {
          setError("Chaque ligne doit avoir une désignation, une quantité et un prix unitaire (> 0).");
          return;
        }
      }
      payloadLines = filled.map((l) => ({
        description: l.description.trim(),
        quantity: Number(l.quantity),
        unit_price_ht: Number(l.unit_price_ht),
      }));
    } else if (!(Number(form.amount_ht) > 0)) {
      setError("Le montant HT (> 0) est requis.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const payload = {
        customer_id: form.customer_id,
        category: form.category,
        label: form.label.trim(),
        tax_rate: Number(form.tax_rate) || 0,
        discount_pct: form.discount_pct || 0,
        ...(detailed || isAutre ? { lines: payloadLines } : { amount_ht: Number(form.amount_ht) }),
      };
      if (editingId) {
        await updateBillingOrder(editingId, payload);
        setMsg("Brouillon mis à jour. Vous pourrez le reprendre ou établir la facture quand il sera complet.");
      } else {
        await createBillingOrder(payload);
        setMsg(detailed ? "Brouillon enregistré. Les droits d'auteur seront calculés à l'établissement de la facture." : "Brouillon enregistré.");
      }
      setShowForm(false);
      resetForm();
      reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Enregistrement impossible.");
    } finally {
      setBusy(false);
    }
  }

  // Proforma : document préparatoire NON fiscal, imprimé à la volée depuis la
  // commande (ne consomme pas la numérotation légale des factures).
  function proforma(o: BillingOrder) {
    // TVA : on reprend le taux CHOISI à l'écran (sélecteur TVA / override DAF) et
    // non le seul taux du brouillon — sinon la proforma afficherait « TVA 0 % »
    // alors que l'utilisateur vient de régler 19,25 %. Même logique que l'aperçu
    // et que « Établir la facture » (getTax). Le TTC se recalcule sur le HT.
    const tv = getTax(o);
    const tax = Math.round((o.amount_ht * tv) / 100 * 100) / 100;
    const grossTtc = Math.round(o.amount_ht * (1 + tv / 100) * 100) / 100;
    const d = getRemise(o.id);
    const factor = 1 - d / 100;
    // Reprend TOUTES les lignes saisies (ouvrages / éléments « Autre ») pour que
    // la proforma affiche chaque libellé et son montant — exactement comme la
    // facture définitive. Repli sur une ligne globale (intitulé) uniquement pour
    // une commande sans détail (cas ancien).
    const lines =
      o.lines && o.lines.length > 0
        ? o.lines.map((l, i) => ({
            id: String(i + 1),
            description: l.description,
            quantity: l.quantity,
            unitPrice: String(l.unit_price_ht),
            taxRate: String(tv),
            lineTotal: String(l.line_total),
          }))
        : [{ id: "1", description: o.label, quantity: 1, unitPrice: String(o.amount_ht), taxRate: String(tv), lineTotal: String(o.amount_ht) }];
    const doc: InvoiceDetail = {
      id: "proforma",
      invoiceNumber: `PRO-${o.reference}`,
      type: "proforma",
      status: "proforma",
      // Totaux NETS (après remise) ; la remise se lit à l'impression.
      totalHt: String(Math.round(o.amount_ht * factor * 100) / 100),
      totalTax: String(Math.round(tax * factor * 100) / 100),
      discountPct: String(d),
      totalTtc: String(Math.round(grossTtc * factor * 100) / 100),
      withholdingRatePct: String(getWithholding(o.id)),
      dueDate: null,
      createdAt: new Date().toISOString(),
      currency: "XAF",
      customer: { name: o.customer_name },
      lines,
    };
    printInvoice(doc);
  }

  async function establish(o: BillingOrder) {
    const d = getRemise(o.id);
    // TVA réglée à l'établissement : le Total TTC se recalcule sur le HT (le HT et les
    // droits d'auteur, calculés sur le HT, ne changent pas).
    const tv = getTax(o);
    const grossTtc = Math.round(o.amount_ht * (1 + tv / 100) * 100) / 100;
    const nap = Math.round(grossTtc * (1 - d / 100) * 100) / 100;
    const tvaLine = tv > 0 ? ` TVA ${String(tv).replace(".", ",")} % sur HT ${fmt.format(o.amount_ht)} : ${fmt.format(Math.round(o.amount_ht * tv) / 100)}.` : "";
    const remiseLine = d > 0 ? ` Remise ${d} % : −${fmt.format(grossTtc - nap)} → Total TTC ${fmt.format(nap)}.` : "";

    // Retenue à la source I.R. (précompte) éventuelle : calculée sur le HT (règle
    // DAF) ; N.A.P = Montant T.T.C − retenue (ligne finale de la facture, D-097).
    const wr = getWithholding(o.id);
    const htNet = Math.round(o.amount_ht * (1 - d / 100) * 100) / 100;
    const retenue = wr > 0 ? Math.round(htNet * wr) / 100 : 0;
    const napFinal = wr > 0 ? Math.round((htNet - retenue) * 100) / 100 : nap;
    const withholdingLine = wr > 0 ? ` Retenue à la source I.R. ${wr} % sur HT ${fmt.format(htNet)} : −${fmt.format(retenue)} → N.A.P ${fmt.format(napFinal)}.` : "";

    // Avance (acompte) éventuelle : montant versé, bornée au NET À PAYER (N.A.P).
    const adv = getAdvance(o.id);
    const advAmount = Math.min(napFinal, Math.max(0, Number(adv.amount) || 0));
    let advanceLine = "";
    let advancePayload: { amount: number; label?: string; method?: string } | undefined;
    if (advAmount > 0) {
      const method = adv.method || methods[0]?.code;
      if (!method) {
        setError("Aucun mode de paiement disponible pour enregistrer l'avance.");
        return;
      }
      const solde = Math.round((napFinal - advAmount) * 100) / 100;
      advanceLine = ` ${adv.label || "Avance"} : ${fmt.format(advAmount)} → Solde à régler ${fmt.format(solde)}.`;
      advancePayload = { amount: advAmount, label: adv.label || "Avance", method };
    }

    const ok = await confirm({
      title: "Établir la facture",
      message: `Établir la facture officielle pour « ${o.label} » ?`,
      detail: `Client : ${o.customer_name} · Montant HT : ${fmt.format(o.amount_ht)}.${tvaLine} Total TTC : ${fmt.format(grossTtc)}.${remiseLine}${withholdingLine}${advanceLine} Une facture émise ne peut plus être supprimée (numérotation légale).`,
      confirmLabel: "Établir la facture",
    });
    if (!ok) return;
    setError(null);
    setMsg(null);
    try {
      const r = await invoiceBillingOrder(o.id, d, advancePayload, wr, tv);
      if (r.needs_validation) {
        setMsg(`Facture ${r.invoice_number} créée — en attente de validation du DG (montant ≥ seuil). Impression possible une fois validée.`);
      } else {
        setMsg(`Facture ${r.invoice_number} émise — ouverture de l'impression…`);
        // La facture est émise : on ouvre directement le document imprimable/PDF.
        try {
          const detail = await getInvoice(r.id);
          printInvoice(detail);
          // Ce tout premier tirage est l'original : on l'enregistre pour que
          // toute réimpression ultérieure porte la mention « DUPLICATA ».
          markInvoicePrinted(r.id).catch(() => {});
        } catch {
          setMsg(`Facture ${r.invoice_number} émise. Retrouvez-la dans « Factures » pour l'imprimer.`);
        }
      }
      reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Facturation impossible.");
    }
  }

  // Annulation d'une commande (client désisté) — ouverte au commercial, au DG et
  // au comptable. Impossible une fois la commande facturée (→ avoir). On demande
  // le motif (facultatif) : « Annuler » du prompt = abandon, sinon on annule.
  async function cancelOrder(o: BillingOrder) {
    const reason = window.prompt(
      `Annuler la commande « ${o.label} » (${o.customer_name}) ?\n\nMotif de l'annulation (facultatif — ex. client désisté) :`,
      "",
    );
    if (reason === null) return; // abandon
    setError(null);
    setMsg(null);
    try {
      await cancelBillingOrder(o.id, reason.trim() || undefined);
      setMsg(`Commande « ${o.label} » annulée.`);
      reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Annulation impossible.");
    }
  }

  async function approve(inv: PendingValidationInvoice) {
    const ok = await confirm({
      title: "Valider la facture",
      message: `Valider et émettre la facture ${inv.invoice_number} ?`,
      detail: `Client : ${inv.customer_name} · Montant : ${fmt.format(inv.total_ttc)}. Cette validation (DG) émet définitivement la facture.`,
      confirmLabel: "Valider",
    });
    if (!ok) return;
    setError(null);
    try {
      await validateInvoice(inv.id);
      setMsg(`Facture ${inv.invoice_number} validée et émise.`);
      reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Validation impossible.");
    }
  }

  // Refus (DG) d'une facture au-dessus du seuil : motif obligatoire. La facture
  // est annulée (hors CA) et la commande d'origine repasse « à facturer ».
  async function reject(inv: PendingValidationInvoice) {
    const reason = window.prompt(`Refuser la facture ${inv.invoice_number} (${inv.customer_name} · ${fmt.format(inv.total_ttc)}) ?\n\nMotif du refus (obligatoire) :`, "");
    if (reason === null) return; // abandon
    if (!reason.trim()) {
      setError("Un motif de refus est requis.");
      return;
    }
    setError(null);
    setMsg(null);
    try {
      await rejectInvoiceValidation(inv.id, reason.trim());
      setMsg(`Facture ${inv.invoice_number} refusée — la commande repasse « à facturer ».`);
      reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Refus impossible.");
    }
  }

  async function editThreshold() {
    const cur = threshold ?? 0;
    const input = window.prompt("Seuil de validation du DG (XAF). Au-dessus de ce montant, une facture doit être validée par le DG. Mettre 0 pour désactiver.", String(cur));
    if (input === null) return;
    const val = Number(input);
    if (!(val >= 0)) {
      setError("Seuil invalide.");
      return;
    }
    try {
      const r = await setValidationThreshold(val);
      setThreshold(r.threshold);
      setMsg("Seuil mis à jour.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Mise à jour impossible.");
    }
  }

  return (
    <>
      <Card title="Factures en cours d'établissement" icon={<IconFinance />} subtitle="Brouillons de facture (commandes initiées par la direction, le commercial ou la Finance). Enregistrez un brouillon, reprenez-le autant de fois que nécessaire, puis établissez la facture définitive quand elle est complète.">
        {error && <div style={{ background: "var(--alert-soft)", color: "var(--alert)", borderRadius: 8, padding: "8px 12px", fontSize: 13, marginBottom: 10 }}>{error}</div>}
        {msg && <div style={{ background: "var(--eclosion-soft)", color: "var(--eclosion)", borderRadius: 8, padding: "8px 12px", fontSize: 13, marginBottom: 10 }}>{msg}</div>}

        {canCreate && !showForm && (
          <button onClick={() => { resetForm(); setShowForm(true); setError(null); }} style={{ border: "1px solid var(--eclosion)", background: "var(--eclosion)", color: "#fff", borderRadius: 8, padding: "7px 14px", fontWeight: 700, fontSize: 13, cursor: "pointer", marginBottom: 12 }}>+ Nouvelle facture (brouillon)</button>
        )}
        {showForm && (
          <div style={{ border: "1px dashed var(--line)", borderRadius: 10, padding: 12, marginBottom: 12, display: "grid", gap: 8 }}>
            <div style={{ fontSize: 13, fontWeight: 700, color: "var(--eclosion-dark, #9A7A12)" }}>
              {editingId ? "Reprise d'un brouillon en cours d'établissement" : "Nouveau brouillon de facture"}
            </div>
            <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
              <select value={form.customer_id} onChange={(e) => setForm((f) => ({ ...f, customer_id: e.target.value }))} style={{ ...inp, flex: 1 }}>
                <option value="">— Choisir un client —</option>
                {customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
              <button type="button" onClick={() => { setShowNewCustomer((v) => !v); setError(null); }} style={btnGhost} title="Créer un nouveau client sans quitter le formulaire">
                {showNewCustomer ? "Fermer" : "+ Nouveau client"}
              </button>
            </div>
            {showNewCustomer && (
              <div style={{ border: "1px solid var(--line)", borderRadius: 8, padding: 10, display: "grid", gap: 8, background: "var(--eclosion-soft, #f6efd8)" }}>
                <div style={{ fontSize: 12.5, fontWeight: 700, color: "var(--eclosion-dark)" }}>Nouveau client</div>
                <input value={newCustomer.name} onChange={(e) => setNewCustomer((c) => ({ ...c, name: e.target.value }))} placeholder="Nom du client (ex. Ministère de l'Éducation)" style={inp} />
                <select value={newCustomer.category} onChange={(e) => setNewCustomer((c) => ({ ...c, category: e.target.value as CustomerCategory }))} style={inp}>
                  {CUSTOMER_CATS.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
                </select>
                <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
                  <button type="button" onClick={() => { setShowNewCustomer(false); setNewCustomer({ name: "", category: "institution" }); }} style={btnGhost}>Annuler</button>
                  <button type="button" onClick={submitNewCustomer} disabled={busy} style={btnPrimary}>Créer le client</button>
                </div>
              </div>
            )}
            <div style={{ display: "flex", gap: 8 }}>
              <select
                value={form.category}
                onChange={(e) => {
                  // Changer de catégorie repart d'une ligne vierge : le catalogue
                  // proposé change de segment (scolaire ↔ général).
                  setForm((f) => ({ ...f, category: e.target.value as BillingOrderCategory }));
                  setBookLines([emptyLine()]);
                  setOtherLines([emptyOther()]);
                }}
                style={{ ...inp, flex: 1 }}
              >
                {CATS.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
              </select>
            </div>
            <input value={form.label} onChange={(e) => setForm((f) => ({ ...f, label: e.target.value }))} placeholder="Intitulé (ex. Manuels 6e — lot de 200)" style={inp} />

            {detailed ? (
              <div style={{ display: "grid", gap: 8 }}>
                <div style={{ fontSize: 12.5, color: "var(--muted)" }}>
                  Détail par ouvrage — sert au calcul des droits d'auteur (12&nbsp;% par défaut, sauf taux précisé).
                </div>
                {bookLines.map((l, i) => (
                  <div key={i} style={{ display: "grid", gap: 6, border: "1px solid var(--line)", borderRadius: 8, padding: 10 }}>
                    <div style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
                      {/* Barre de recherche d'ouvrage : titre, initiales ou ISBN. */}
                      <div style={{ flex: 1 }}>
                        <IsbnCombobox
                          isbns={segmentIsbns}
                          value={l.isbn_id}
                          onChange={(id) => pickIsbn(i, id)}
                          placeholder="Rechercher un ouvrage (titre, initiales ou ISBN)…"
                        />
                      </div>
                      {bookLines.length > 1 && (
                        <button type="button" onClick={() => setBookLines((ls) => ls.filter((_, idx) => idx !== i))} style={btnDanger} title="Retirer cet ouvrage">✕</button>
                      )}
                    </div>
                    <input value={l.description} onChange={(e) => setLine(i, { description: e.target.value })} placeholder="Titre de l'ouvrage" style={inp} />
                    <div style={{ display: "flex", gap: 8 }}>
                      <input value={l.quantity} onChange={(e) => setLine(i, { quantity: e.target.value })} placeholder="Quantité" inputMode="numeric" style={{ ...inp, flex: 1 }} />
                      <input value={l.unit_price_ht} onChange={(e) => setLine(i, { unit_price_ht: e.target.value })} placeholder="Prix unit. HT" inputMode="numeric" style={{ ...inp, flex: 1 }} />
                      <input value={l.royalty_rate} onChange={(e) => setLine(i, { royalty_rate: e.target.value })} placeholder="Taux % (déf. 12)" inputMode="numeric" style={{ ...inp, width: 120 }} title="Taux de droits d'auteur pour cet ouvrage. Laisser vide = taux maison (12 % par défaut)." />
                    </div>
                  </div>
                ))}
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <button type="button" onClick={() => setBookLines((ls) => [...ls, emptyLine()])} style={btnGhost}>+ Ajouter un ouvrage</button>
                  <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
                    <span style={{ fontSize: 12.5, color: "var(--muted)" }}>Total HT :</span>
                    <span style={{ fontFamily: "var(--font-mono)", fontWeight: 700 }}>{fmt.format(linesTotalHt)}</span>
                    <input value={form.tax_rate} onChange={(e) => setForm((f) => ({ ...f, tax_rate: e.target.value }))} placeholder="TVA %" inputMode="numeric" style={{ ...inp, width: 84 }} />
                    <button type="button" onClick={() => setForm((f) => ({ ...f, tax_rate: "0" }))} title="Aucune TVA (exonéré) — ex. livres" style={{ border: "1px solid var(--line)", background: (Number(form.tax_rate) || 0) === 0 ? "var(--eclosion-soft, #f6efd8)" : "#fff", borderRadius: 6, padding: "6px 9px", fontSize: 11.5, cursor: "pointer", whiteSpace: "nowrap" }}>TVA 0 %</button>
                    <button type="button" onClick={() => setForm((f) => ({ ...f, tax_rate: "19.25" }))} title="Appliquer la TVA standard du Cameroun (19,25 %)" style={{ border: "1px solid var(--line)", background: form.tax_rate === "19.25" ? "var(--eclosion-soft, #f6efd8)" : "#fff", borderRadius: 6, padding: "6px 9px", fontSize: 11.5, cursor: "pointer", whiteSpace: "nowrap" }}>TVA 19,25 %</button>
                  </div>
                </div>
              </div>
            ) : (
              <div style={{ display: "grid", gap: 8 }}>
                <div style={{ fontSize: 12.5, color: "var(--muted)" }}>
                  Détail des éléments à facturer. Ajoutez autant de lignes que nécessaire — le total se calcule automatiquement.
                </div>
                {otherLines.map((l, i) => {
                  const lineTotal = (Number(l.quantity) || 0) * (Number(l.unit_price_ht) || 0);
                  return (
                    <div key={i} style={{ display: "grid", gap: 6, border: "1px solid var(--line)", borderRadius: 8, padding: 10 }}>
                      <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                        <input value={l.description} onChange={(e) => setOtherLines((ls) => ls.map((x, idx) => idx === i ? { ...x, description: e.target.value } : x))} placeholder="Désignation (ex. Prestation, frais…)" style={{ ...inp, flex: 1 }} />
                        {otherLines.length > 1 && (
                          <button type="button" onClick={() => setOtherLines((ls) => ls.filter((_, idx) => idx !== i))} style={btnDanger} title="Retirer cette ligne">✕</button>
                        )}
                      </div>
                      <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                        <input value={l.quantity} onChange={(e) => setOtherLines((ls) => ls.map((x, idx) => idx === i ? { ...x, quantity: e.target.value } : x))} placeholder="Quantité" inputMode="numeric" style={{ ...inp, flex: 1 }} />
                        <input value={l.unit_price_ht} onChange={(e) => setOtherLines((ls) => ls.map((x, idx) => idx === i ? { ...x, unit_price_ht: e.target.value } : x))} placeholder="Prix unit. HT" inputMode="numeric" style={{ ...inp, flex: 1 }} />
                        <span style={{ fontSize: 12.5, color: "var(--muted)", minWidth: 120, textAlign: "right" }}>Montant : <span style={{ fontFamily: "var(--font-mono)", color: "var(--ink)" }}>{fmt.format(lineTotal)}</span></span>
                      </div>
                    </div>
                  );
                })}
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <button type="button" onClick={() => setOtherLines((ls) => [...ls, emptyOther()])} style={btnGhost}>+ Ajouter une ligne</button>
                  <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
                    <span style={{ fontSize: 12.5, color: "var(--muted)" }}>Total HT :</span>
                    <span style={{ fontFamily: "var(--font-mono)", fontWeight: 700 }}>{fmt.format(otherTotalHt)}</span>
                    <input value={form.tax_rate} onChange={(e) => setForm((f) => ({ ...f, tax_rate: e.target.value }))} placeholder="TVA %" inputMode="numeric" style={{ ...inp, width: 84 }} />
                    <button type="button" onClick={() => setForm((f) => ({ ...f, tax_rate: "0" }))} title="Aucune TVA (exonéré) — ex. livres" style={{ border: "1px solid var(--line)", background: (Number(form.tax_rate) || 0) === 0 ? "var(--eclosion-soft, #f6efd8)" : "#fff", borderRadius: 6, padding: "6px 9px", fontSize: 11.5, cursor: "pointer", whiteSpace: "nowrap" }}>TVA 0 %</button>
                    <button type="button" onClick={() => setForm((f) => ({ ...f, tax_rate: "19.25" }))} title="Appliquer la TVA standard du Cameroun (19,25 %)" style={{ border: "1px solid var(--line)", background: form.tax_rate === "19.25" ? "var(--eclosion-soft, #f6efd8)" : "#fff", borderRadius: 6, padding: "6px 9px", fontSize: 11.5, cursor: "pointer", whiteSpace: "nowrap" }}>TVA 19,25 %</button>
                  </div>
                </div>
              </div>
            )}

            {/* Remise commerciale (0 à 100 %) : calcul immédiat du net à payer.
                Enregistrée sur la commande et reprise à l'établissement de la facture. */}
            <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", background: "var(--eclosion-soft, #f6efd8)", border: "1px solid var(--line)", borderRadius: 8, padding: "8px 10px" }}>
              <label style={{ fontSize: 12.5, color: "var(--eclosion-dark)", fontWeight: 600 }}>Remise</label>
              <select value={form.discount_pct} onChange={(e) => setForm((f) => ({ ...f, discount_pct: Number(e.target.value) }))} style={{ ...inp, width: 84 }}>
                {Array.from({ length: 101 }, (_, i) => i).map((p) => <option key={p} value={p}>{p} %</option>)}
              </select>
              <span style={{ fontSize: 12.5, color: "var(--muted)", marginLeft: "auto" }}>
                {form.discount_pct > 0 && <>Remise −<span style={{ fontFamily: "var(--font-mono)", color: "var(--alert)" }}>{fmt.format(formGrossTtc - formNet)}</span> · </>}
                Net à payer <span style={{ fontFamily: "var(--font-mono)", fontWeight: 700, color: "var(--ink)" }}>{fmt.format(formNet)}</span>
              </span>
            </div>

            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", alignItems: "center" }}>
              <span style={{ fontSize: 11.5, color: "var(--muted)", marginRight: "auto" }}>
                Enregistrer ≠ valider : le brouillon est conservé, la facture n'est émise qu'avec « Établir la facture ».
              </span>
              <button onClick={() => { setShowForm(false); resetForm(); }} style={btnGhost}>Annuler</button>
              <button onClick={submitOrder} disabled={busy} style={btnPrimary}>{editingId ? "Enregistrer les modifications" : "Enregistrer le brouillon"}</button>
            </div>
          </div>
        )}

        {orders.length === 0 ? (
          <p style={{ fontSize: 13.5, color: "var(--muted)", margin: 0 }}>Aucune facture en cours d'établissement.</p>
        ) : (
          <div style={{ display: "grid", gap: 8 }}>
            {orders.map((o) => {
              const d = getRemise(o.id);
              const tv = getTax(o);
              // Total TTC recalculé sur le HT avec la TVA choisie à l'établissement.
              const grossTtc = Math.round(o.amount_ht * (1 + tv / 100) * 100) / 100;
              const nap = Math.round(grossTtc * (1 - d / 100) * 100) / 100;
              const htNet = Math.round(o.amount_ht * (1 - d / 100) * 100) / 100;
              const wr = getWithholding(o.id);
              const retenue = wr > 0 ? Math.round(htNet * wr) / 100 : 0;
              const napFinal = wr > 0 ? Math.round((htNet - retenue) * 100) / 100 : nap;
              return (
                <div key={o.id} style={{ ...row, flexDirection: "column", alignItems: "stretch", gap: 8 }}>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                      <span style={{ fontWeight: 600, color: "var(--ink)", fontSize: 14 }}>{o.label}</span>
                      <span style={{ fontSize: 10.5, fontWeight: 700, textTransform: "uppercase", letterSpacing: 0.3, color: "var(--eclosion-dark, #9A7A12)", background: "var(--eclosion-soft, #f6efd8)", border: "1px solid var(--eclosion, #D9B21A)", borderRadius: 999, padding: "1px 8px" }}>Brouillon</span>
                    </div>
                    <div style={{ fontSize: 12.5, color: "var(--muted)", marginTop: 2 }}>
                      <span style={{ fontFamily: "var(--font-mono)" }}>{o.reference}</span> · {o.customer_name} · créée le {new Date(o.created_at).toLocaleDateString("fr-FR")} · <span style={{ fontFamily: "var(--font-mono)" }}>{fmt.format(o.amount_ttc)}</span>
                      {o.lines.length > 0 && <> · {o.lines.length} ligne{o.lines.length > 1 ? "s" : ""}</>}
                    </div>
                  </div>
                  {(canCreate || canInvoice) && (
                    <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", justifyContent: "space-between" }}>
                      {/* Remise commerciale : déroulé 0 à 100 %, calcul immédiat du
                          net à payer (comme sur une facture proforma classique). */}
                      <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12.5 }}>
                        <label style={{ color: "var(--muted)" }}>Remise</label>
                        <select value={d} onChange={(e) => setRemises((m) => ({ ...m, [o.id]: Number(e.target.value) }))} style={{ ...inp, width: 78, padding: "6px 8px" }}>
                          {Array.from({ length: 101 }, (_, i) => i).map((p) => <option key={p} value={p}>{p} %</option>)}
                        </select>
                        {d > 0 && (
                          <span style={{ color: "var(--muted)" }}>
                            −<span style={{ fontFamily: "var(--font-mono)", color: "var(--alert)" }}>{fmt.format(grossTtc - nap)}</span> · Total TTC <span style={{ fontFamily: "var(--font-mono)", fontWeight: 700, color: "var(--ink)" }}>{fmt.format(nap)}</span>
                          </span>
                        )}
                      </div>
                      {/* TVA : réglable à l'établissement (le DAF applique 19,25 % sans
                          rouvrir le brouillon). Par défaut, le taux du brouillon. */}
                      <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12.5 }}>
                        <label style={{ color: "var(--muted)" }}>TVA</label>
                        <input type="number" min={0} max={100} step={0.01} inputMode="decimal" value={tv || ""} placeholder="0"
                          onChange={(e) => setTaxOverrides((m) => ({ ...m, [o.id]: Math.max(0, Math.min(100, Number(e.target.value) || 0)) }))}
                          style={{ ...inp, width: 68, padding: "6px 8px", fontFamily: "var(--font-mono)" }} />
                        <span style={{ color: "var(--muted)" }}>%</span>
                        {TVA_RATES.map((p) => (
                          <button key={p} type="button" onClick={() => setTaxOverrides((m) => ({ ...m, [o.id]: p }))}
                            style={{ border: "1px solid var(--line)", background: tv === p ? "var(--eclosion-soft, #f6efd8)" : "#fff", borderRadius: 6, padding: "2px 7px", fontSize: 11, cursor: "pointer" }}>
                            {`${p} %`.replace(".", ",")}
                          </button>
                        ))}
                        {tv > 0 && (
                          <span style={{ color: "var(--muted)" }}>
                            TVA <span style={{ fontFamily: "var(--font-mono)", color: "var(--ink)" }}>{fmt.format(Math.round(htNet * tv) / 100)}</span> · TTC <span style={{ fontFamily: "var(--font-mono)", fontWeight: 700, color: "var(--ink)" }}>{fmt.format(Math.round(htNet * (1 + tv / 100) * 100) / 100)}</span>
                          </span>
                        )}
                      </div>
                      {/* Retenue à la source I.R. (précompte) : client collecteur. */}
                      <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12.5 }}>
                        <label style={{ color: "var(--muted)" }}>Retenue I.R.</label>
                        {/* Taux LIBRE (demande DAF) : saisie directe + raccourcis usuels. */}
                        <input type="number" min={0} max={100} step={0.01} inputMode="decimal" value={wr || ""} placeholder="0"
                          onChange={(e) => setWithholdings((m) => ({ ...m, [o.id]: Math.max(0, Math.min(100, Number(e.target.value) || 0)) }))}
                          style={{ ...inp, width: 64, padding: "6px 8px", fontFamily: "var(--font-mono)" }} />
                        <span style={{ color: "var(--muted)" }}>%</span>
                        {/* Raccourcis, y compris « 0 % » (aucune retenue) — demande opérateur 15/12/2026. */}
                        {WITHHOLDING_RATES.map((p) => (
                          <button key={p} type="button" title={p === 0 ? "Aucune retenue (taux zéro)" : `Retenue à la source ${`${p} %`.replace(".", ",")}`} onClick={() => setWithholdings((m) => ({ ...m, [o.id]: p }))}
                            style={{ border: "1px solid var(--line)", background: wr === p ? "var(--eclosion-soft, #f6efd8)" : "#fff", borderRadius: 6, padding: "2px 7px", fontSize: 11, cursor: "pointer" }}>
                            {`${p} %`.replace(".", ",")}
                          </button>
                        ))}
                        {wr > 0 && (
                          <span style={{ color: "var(--muted)" }}>
                            −<span style={{ fontFamily: "var(--font-mono)", color: "var(--alert)" }}>{fmt.format(retenue)}</span> · N.A.P <span style={{ fontFamily: "var(--font-mono)", fontWeight: 700, color: "var(--ink)" }}>{fmt.format(napFinal)}</span>
                          </span>
                        )}
                        {wr === (o.customer_withholding_rate_pct ?? 0) && (o.customer_withholding_rate_pct ?? 0) > 0 && (
                          <span style={{ fontSize: 11, color: "var(--positive, #2F7D4A)" }} title="Taux mémorisé pour ce client ; modifiable ici.">✓ mémorisé pour ce client</span>
                        )}
                      </div>
                      <div style={{ display: "flex", gap: 6, flexShrink: 0, flexWrap: "wrap" }}>
                        {(canCreate || canInvoice) && <button onClick={() => startEdit(o)} style={btnGhost} title="Reprendre ce brouillon pour le compléter (ajouter des ouvrages, modifier les quantités, la TVA…)">Reprendre / Modifier</button>}
                        <button onClick={() => proforma(o)} style={btnGhost} title="Imprimer une facture proforma (document préparatoire, non fiscal)">Proforma (PDF)</button>
                        <button onClick={() => cancelOrder(o)} style={btnDanger} title="Annuler le brouillon (client désisté)">Annuler</button>
                        {canInvoice && <button onClick={() => establish(o)} style={btnPrimary} title="Validation définitive : émet la facture officielle (numérotée, non modifiable).">Établir la facture</button>}
                      </div>
                    </div>
                  )}
                  {/* Avance (acompte) : montant déjà versé, libellé imprimé et mode de
                      paiement. Enregistré comme encaissement réel à l'établissement ;
                      la facture affiche « Avance » et « Solde à régler ». */}
                  {canInvoice && (() => {
                    const adv = getAdvance(o.id);
                    const advAmount = Math.min(nap, Math.max(0, Number(adv.amount) || 0));
                    const solde = Math.round((nap - advAmount) * 100) / 100;
                    return (
                      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", background: "var(--ivory, #FAF8F2)", border: "1px dashed var(--line)", borderRadius: 8, padding: "8px 10px", fontSize: 12.5 }}>
                        <label style={{ color: "var(--eclosion-dark, #9A7A12)", fontWeight: 600 }}>Avance (facultatif)</label>
                        <input value={adv.amount} onChange={(e) => setAdvance(o.id, { amount: e.target.value })} placeholder="Montant versé (FCFA)" inputMode="numeric" style={{ ...inp, width: 150, padding: "6px 8px" }} />
                        <input value={adv.label} onChange={(e) => setAdvance(o.id, { label: e.target.value })} placeholder="Libellé (ex. Avance sur impression)" style={{ ...inp, width: 210, padding: "6px 8px" }} />
                        {methods.length > 0 && (
                          <select value={adv.method || methods[0]?.code} onChange={(e) => setAdvance(o.id, { method: e.target.value })} style={{ ...inp, width: 150, padding: "6px 8px" }} title="Mode de paiement de l'avance">
                            {methods.map((m) => <option key={m.code} value={m.code}>{m.label}</option>)}
                          </select>
                        )}
                        {advAmount > 0 && (
                          <span style={{ marginLeft: "auto", color: "var(--muted)" }}>Solde à régler <span style={{ fontFamily: "var(--font-mono)", fontWeight: 700, color: "var(--ink)" }}>{fmt.format(solde)}</span></span>
                        )}
                      </div>
                    );
                  })()}
                </div>
              );
            })}
          </div>
        )}
      </Card>

      {canValidateThreshold && (
        <Card title="Factures à valider (au-dessus du seuil)" icon={<IconFinance />} subtitle={`Décision du DG : valider (émettre la facture) ou refuser. Seuil actuel : ${threshold != null ? fmt.format(threshold) : "…"}.`}>
          <button onClick={editThreshold} style={{ ...btnGhost, marginBottom: 10 }}>Modifier le seuil</button>
          {pending.length === 0 ? (
            <p style={{ fontSize: 13.5, color: "var(--muted)", margin: 0 }}>Aucune facture en attente de validation.</p>
          ) : (
            <div style={{ display: "grid", gap: 8 }}>
              {pending.map((i) => (
                <div key={i.id} style={row}>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontWeight: 600, color: "var(--ink)", fontSize: 14, fontFamily: "var(--font-mono)" }}>{i.invoice_number}</div>
                    <div style={{ fontSize: 12.5, color: "var(--muted)", marginTop: 2 }}>{i.customer_name} · <span style={{ fontFamily: "var(--font-mono)" }}>{fmt.format(i.total_ttc)}</span></div>
                  </div>
                  <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
                    <button onClick={() => reject(i)} style={btnDanger} title="Refuser : la facture est annulée et la commande repasse « à facturer »">Refuser</button>
                    <button onClick={() => approve(i)} style={btnPrimary}>Valider</button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>
      )}
    </>
  );
}

const inp: React.CSSProperties = { padding: "8px 11px", border: "1px solid var(--line)", borderRadius: 8, fontSize: 13.5, boxSizing: "border-box", width: "100%" };
const row: React.CSSProperties = { display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, border: "1px solid var(--line)", borderRadius: 8, padding: "9px 13px" };
const btnPrimary: React.CSSProperties = { border: "none", background: "var(--eclosion)", color: "#fff", borderRadius: 8, padding: "8px 14px", fontWeight: 700, fontSize: 13, cursor: "pointer", flexShrink: 0 };
const btnGhost: React.CSSProperties = { border: "1px solid var(--line)", background: "#fff", color: "var(--ink)", borderRadius: 8, padding: "7px 12px", fontSize: 13, cursor: "pointer" };
const btnDanger: React.CSSProperties = { border: "1px solid var(--alert)", background: "#fff", color: "var(--alert)", borderRadius: 8, padding: "7px 12px", fontSize: 13, cursor: "pointer", flexShrink: 0 };
