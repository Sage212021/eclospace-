import { prisma } from "./prisma.js";
import { notifyUsers } from "./notify.js";
import { daysBetween, reminderWindow } from "./editorialRelances.js";
import { getCourrierGovernance } from "./courrierSettings.js";

// ════════════════════════════════════════════════════════════════════════════
// RELANCES / ALERTES / ESCALADES DU MODULE COURRIER (Lot 2, docs/07 §7).
// Toutes les heures (cf. server.ts), indépendamment de toute connexion :
//   1. ÉCHÉANCES d'affectation non fournies : rappel préventif (J-3, J-1) puis
//      relance de retard tous les N jours au responsable nommé ;
//   2. ESCALADE : un retard dépassant le seuil est signalé à la Direction générale ;
//   3. DÉCHARGES attendues : un départ expédié sans preuve depuis N jours →
//      relance de l'initiateur + du bureau d'ordre (critère : décharge attendue/retard).
// Anti-doublon : table CourrierAlert (clé unique encodant la fenêtre). Ne lève JAMAIS
// (best-effort) : une panne de notification ne doit pas interrompre le serveur.
// ════════════════════════════════════════════════════════════════════════════

const DG_ROLES = ["ADMIN_GENERAL", "DIR_GENERAL"];
const BUREAU_ROLE = "RESP_RH"; // Guichet unique = RH (D-127)

const isoDay = (d: Date) => d.toISOString().slice(0, 10);
const frDay = (d: Date) => d.toLocaleDateString("fr-FR", { day: "2-digit", month: "long", year: "numeric", timeZone: "Africa/Douala" });

// Fermé = plus de relance (clos / annulé).
const OPEN_STATUTS_EXCLUDED = ["clos", "annule"] as const;

async function alreadySent(key: string): Promise<boolean> {
  const exists = await prisma.courrierAlert.findUnique({ where: { dedupeKey: key }, select: { id: true } });
  return Boolean(exists);
}
async function markSent(courrierId: string, kind: string, threshold: string, key: string): Promise<void> {
  await prisma.courrierAlert.create({ data: { courrierId, kind, threshold, dedupeKey: key } });
}
async function activeUserIds(ids: (string | null | undefined)[]): Promise<Set<string>> {
  const clean = [...new Set(ids.filter((v): v is string => Boolean(v)))];
  if (!clean.length) return new Set();
  const users = await prisma.user.findMany({ where: { id: { in: clean }, deletedAt: null, status: "active" }, select: { id: true } });
  return new Set(users.map((u) => u.id));
}
async function roleUserIds(roles: string[]): Promise<string[]> {
  const rows = await prisma.userRole.findMany({ where: { revokedAt: null, role: { code: { in: roles } }, user: { deletedAt: null, status: "active" } }, select: { userId: true } });
  return [...new Set(rows.map((r) => r.userId))];
}

// 1 & 2 — échéances d'affectation et escalades.
async function echeanceRelances(now: Date, gov: Awaited<ReturnType<typeof getCourrierGovernance>>): Promise<number> {
  const horizon = Math.max(...gov.seuilsAlerteJours, 1);
  const affectations = await prisma.courrierAffectation.findMany({
    where: {
      deletedAt: null,
      echeance: { not: null },
      contributionStatut: { not: "fournie" },
      userId: { not: null },
      courrier: { deletedAt: null, statut: { notIn: [...OPEN_STATUTS_EXCLUDED] } },
    },
    select: { id: true, userId: true, echeance: true, courrierId: true, courrier: { select: { numero: true, refProvisoire: true, objet: true, sens: true } } },
  });
  if (!affectations.length) return 0;
  const active = await activeUserIds(affectations.map((a) => a.userId));
  const dgIds = await roleUserIds(DG_ROLES);
  let sent = 0;

  for (const a of affectations) {
    if (!a.echeance || !a.userId) continue;
    const d = daysBetween(now, a.echeance); // >0 restant ; <0 retard
    const ref = a.courrier.numero ?? a.courrier.refProvisoire ?? "courrier";
    const label = `${ref} — « ${a.courrier.objet} »`;

    // Rappel préventif (J-seuil) : un envoi par seuil franchi.
    if (d >= 0 && gov.seuilsAlerteJours.includes(d)) {
      const key = `courrier:echeance:${a.id}:${isoDay(a.echeance)}:J-${d}`;
      if (active.has(a.userId) && !(await alreadySent(key))) {
        await markSent(a.courrierId, "echeance", `J-${d}`, key);
        await notifyUsers({ userIds: [a.userId], type: "echeance", priority: "medium", title: `📅 Courrier à traiter ${d === 0 ? "aujourd'hui" : `dans ${d} j`}`, body: `Le courrier ${label} vous est confié avec une échéance au ${frDay(a.echeance)}. Merci de le traiter à temps.`, entityType: "courrier", entityId: a.courrierId }).catch(() => {});
        sent += 1;
      }
    }

    // Retard : relance tous les N jours.
    if (d < 0) {
      const late = -d;
      const win = reminderWindow(late - 1, gov.relanceRetardTousLesJours);
      const key = `courrier:echeance:${a.id}:${isoDay(a.echeance)}:retard-${win}`;
      if (active.has(a.userId) && !(await alreadySent(key))) {
        await markSent(a.courrierId, "echeance", `retard-${win}`, key);
        await notifyUsers({ userIds: [a.userId], type: "echeance", priority: "high", title: `⏰ Courrier en retard (${late} j)`, body: `Le courrier ${label} devait être traité le ${frDay(a.echeance)} : retard de ${late} jour${late > 1 ? "s" : ""}. Merci de le traiter ou de demander une prolongation motivée.`, entityType: "courrier", entityId: a.courrierId }).catch(() => {});
        sent += 1;
      }
      // Escalade DG au-delà du seuil (une fois par fenêtre d'escalade).
      if (late >= gov.escaladeApresJours && dgIds.length) {
        const ewin = reminderWindow(late - gov.escaladeApresJours, Math.max(gov.relanceRetardTousLesJours, 1));
        const key2 = `courrier:escalade:${a.id}:${isoDay(a.echeance)}:esc-${ewin}`;
        if (!(await alreadySent(key2))) {
          await markSent(a.courrierId, "escalade", `escalade-${ewin}`, key2);
          await notifyUsers({ userIds: dgIds, type: "echeance", priority: "high", title: `🚨 Escalade — courrier en retard de ${late} j`, body: `Le courrier ${label} dépasse le seuil d'escalade (${gov.escaladeApresJours} j de retard). Une intervention de la Direction peut être nécessaire.`, entityType: "courrier", entityId: a.courrierId }).catch(() => {});
          sent += 1;
        }
      }
    }
  }
  return sent;
}

// 3 — décharges attendues : départ expédié sans aucune preuve depuis N jours.
async function dechargeRelances(now: Date, gov: Awaited<ReturnType<typeof getCourrierGovernance>>): Promise<number> {
  const departs = await prisma.courrier.findMany({
    where: { deletedAt: null, sens: "depart", statut: "expedie", envoyeLe: { not: null }, preuves: { none: {} } },
    select: { id: true, numero: true, refProvisoire: true, objet: true, envoyeLe: true, createdBy: true },
  });
  if (!departs.length) return 0;
  const bureauIds = await roleUserIds([BUREAU_ROLE]);
  let sent = 0;
  for (const c of departs) {
    if (!c.envoyeLe) continue;
    const elapsed = daysBetween(c.envoyeLe, now);
    if (elapsed < gov.dechargeAttendueApresJours) continue;
    const win = reminderWindow(elapsed - gov.dechargeAttendueApresJours, Math.max(gov.dechargeRelanceTousLesJours, 1));
    const key = `courrier:decharge:${c.id}:decharge-${win}`;
    if (await alreadySent(key)) continue;
    await markSent(c.id, "decharge", `decharge-${win}`, key);
    const ref = c.numero ?? c.refProvisoire ?? "courrier";
    const targets = [...new Set([c.createdBy, ...bureauIds].filter((x): x is string => Boolean(x)))];
    const active = await activeUserIds(targets);
    const recipients = targets.filter((t) => active.has(t));
    if (recipients.length) {
      await notifyUsers({ userIds: recipients, type: "echeance", priority: "high", title: `📬 Décharge attendue (${elapsed} j)`, body: `Le courrier ${ref} — « ${c.objet} » a été expédié le ${frDay(c.envoyeLe)} mais aucune preuve de décharge n'a encore été enregistrée (${elapsed} j). Merci d'enregistrer la décharge/récépissé.`, entityType: "courrier", entityId: c.id }).catch(() => {});
    }
    sent += 1;
  }
  return sent;
}

export async function runCourrierRelances(now: Date = new Date()): Promise<{ sent: number }> {
  const gov = await getCourrierGovernance();
  let sent = 0;
  for (const source of [echeanceRelances, dechargeRelances]) {
    try { sent += await source(now, gov); } catch (e) { console.error("[courrier-relances] source en échec :", e); }
  }
  return { sent };
}
