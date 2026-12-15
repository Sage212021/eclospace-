import { prisma } from "./prisma.js";
import { getOrCreateConversation } from "./chat.js";
import { sendWebPushToUsers } from "./pushWeb.js";
import { notifyUsers } from "./notify.js";
import { EDITORIAL_SENDER_USERNAME, SYSTEM_SENDER_USERNAME } from "./releaseNotes.js";
import { CORRECTION_PHASES, COVER_CORRECTION_PHASES, parseCorrectionPhaseKey } from "./correctionCycle.js";

// RELANCES AUTOMATIQUES DU CIRCUIT ÉDITORIAL PAR LA MESSAGERIE (12/12/2026,
// demande opérateur : « un système qui tourne, vérifie tout ce qui est en
// retard et rappelle aux concernés par la messagerie »).
//
// Toutes les heures (cf. server.ts), indépendamment de toute connexion, le
// compte système « Eclospace » écrit DANS LA MESSAGERIE INTERNE (+ notification
// et push téléphone) à la personne qui a la main :
//   1. ÉTAPES du circuit (ManuscriptStep) planifiées et non validées : échéance
//      à J-3, J-1, puis dépassée → relance tous les 2 jours tant que ce n'est
//      pas fait ;
//   2. TÂCHES (plannedEnd) en retard : relance tous les 2 jours (la veille
//      existante n'alertait qu'UNE seule fois, par notification) ;
//   3. RELAIS DE CORRECTION (« à qui la main ») : dès qu'un livrable est déposé
//      (ex. 1re correction), la personne suivante reçoit « c'est à vous : déposez
//      la version intégrée », puis une relance tous les 3 jours tant qu'elle ne
//      l'a pas fait. Idem pour la branche couverture (infographe).
//   4. DG : un POINT QUOTIDIEN des retards dans la messagerie (s'il y en a).
//
// Anti-doublon : registre EditorialDeadlineAlert (clé unique), aucune
// migration. La clé contient la « fenêtre » de relance : une relance ne part
// jamais deux fois dans la même fenêtre. Ne lève JAMAIS.

const DAY = 86_400_000;
const OVERDUE_EVERY_DAYS = 2; // retard : relance tous les 2 jours
const RELAY_EVERY_DAYS = 3; // relais de correction : relance tous les 3 jours
const ADMIN_ROLES = ["ADMIN_GENERAL", "DIR_GENERAL"];

const isoDay = (d: Date) => d.toISOString().slice(0, 10);
const frDay = (d: Date) => d.toLocaleDateString("fr-FR", { day: "2-digit", month: "long", year: "numeric", timeZone: "Africa/Douala" });
const dayUtc = (d: Date) => Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
export const daysBetween = (from: Date, to: Date) => Math.round((dayUtc(to) - dayUtc(from)) / DAY);

// Fenêtre de relance : 0 au premier jour, puis +1 tous les `every` jours.
export function reminderWindow(daysElapsed: number, every: number): number {
  return Math.max(0, Math.floor(daysElapsed / every));
}

// Décide quelle relance d'ÉCHÉANCE envoyer (ou aucune) pour une date due.
export function deadlineReminder(due: Date, now: Date): { slot: string; overdueDays: number; daysLeft: number } | null {
  const d = daysBetween(now, due); // > 0 : jours restants ; < 0 : retard
  if (d < 0) {
    const late = -d;
    return { slot: `retard-${reminderWindow(late - 1, OVERDUE_EVERY_DAYS)}`, overdueDays: late, daysLeft: d };
  }
  if (d <= 1) return { slot: "J-1", overdueDays: 0, daysLeft: d };
  if (d <= 3) return { slot: "J-3", overdueDays: 0, daysLeft: d };
  return null;
}

type Relance = {
  userId: string; manuscriptId: string; refId: string; kind: string; key: string;
  title: string; body: string; overdue: boolean;
  // Pour le POINT DU DG (regroupé par pôle) : libellé court de l'ouvrage et de ce
  // qui est attendu, afin d'une ligne claire et non vague.
  book: string; what: string;
};

async function activeUserIds(ids: (string | null | undefined)[]): Promise<Set<string>> {
  const clean = [...new Set(ids.filter((v): v is string => Boolean(v)))];
  if (!clean.length) return new Set();
  const users = await prisma.user.findMany({ where: { id: { in: clean }, deletedAt: null, status: "active" }, select: { id: true } });
  return new Set(users.map((u) => u.id));
}

async function sendOnce(sysId: string, r: Relance): Promise<boolean> {
  const exists = await prisma.editorialDeadlineAlert.findUnique({ where: { dedupeKey: r.key }, select: { id: true } });
  if (exists) return false;
  await prisma.editorialDeadlineAlert.create({ data: { taskId: r.refId, manuscriptId: r.manuscriptId, kind: r.kind, threshold: r.key.split(":").slice(-1)[0].slice(0, 40), dedupeKey: r.key } });
  if (r.userId === sysId) return false;
  const conv = await getOrCreateConversation(sysId, r.userId);
  await prisma.chatMessage.create({ data: { conversationId: conv.id, senderId: sysId, body: `${r.title}\n\n${r.body}` } });
  await prisma.conversation.update({ where: { id: conv.id }, data: { lastMessageAt: new Date() } });
  await notifyUsers({ userIds: [r.userId], type: "echeance", priority: r.overdue ? "high" : "medium", title: r.title, body: r.body, entityType: "manuscript", entityId: r.manuscriptId }).catch(() => {});
  // Titre du push = marque « Eclospace » (logo + identité sur le téléphone, demande
  // opérateur du 15/12/2026) ; l'expéditeur DANS la messagerie reste « SAGE Éditeur ».
  void sendWebPushToUsers([r.userId], { type: "echeance", priority: r.overdue ? "high" : "medium", title: SYSTEM_SENDER_USERNAME, body: r.title, entityType: "manuscript", entityId: r.manuscriptId }).catch(() => {});
  return true;
}

// 1. Étapes du circuit planifiées, non validées.
async function stepRelances(now: Date): Promise<Relance[]> {
  const steps = await prisma.manuscriptStep.findMany({
    where: {
      plannedEnd: { not: null, lte: new Date(dayUtc(now) + 3 * DAY) },
      validatedAt: null,
      actualEnd: null,
      responsibleId: { not: null },
      manuscript: { deletedAt: null },
    },
    select: {
      id: true, plannedEnd: true, responsibleId: true, manuscriptId: true, statusId: true,
      status: { select: { label: true } },
      manuscript: { select: { title: true, manuscriptNumber: true, statusId: true } },
    },
  });
  const out: Relance[] = [];
  for (const s of steps) {
    // Seulement l'étape EN COURS de l'ouvrage (pas une étape future planifiée).
    if (s.manuscript.statusId !== s.statusId || !s.plannedEnd || !s.responsibleId) continue;
    const r = deadlineReminder(s.plannedEnd, now);
    if (!r) continue;
    const book = `« ${s.manuscript.title} » (${s.manuscript.manuscriptNumber})`;
    out.push({
      userId: s.responsibleId, manuscriptId: s.manuscriptId, refId: s.id, kind: "relance_etape",
      key: `relance:etape:${s.id}:${isoDay(s.plannedEnd)}:${r.slot}`,
      overdue: r.overdueDays > 0,
      book,
      what: r.overdueDays > 0
        ? `étape « ${s.status.label} » en retard de ${r.overdueDays} j (due le ${frDay(s.plannedEnd)}) — à finaliser et valider`
        : `étape « ${s.status.label} » à livrer ${r.daysLeft <= 0 ? "aujourd'hui" : r.daysLeft === 1 ? "demain" : `dans ${r.daysLeft} j`} (le ${frDay(s.plannedEnd)})`,
      title: r.overdueDays > 0 ? `⏰ Relance — ${book} est en retard` : `📅 Rappel — échéance proche pour ${book}`,
      body: r.overdueDays > 0
        ? `L'étape « ${s.status.label} » de l'ouvrage ${book} devait être terminée le ${frDay(s.plannedEnd)} : retard de ${r.overdueDays} jour${r.overdueDays > 1 ? "s" : ""}. Veuillez la finaliser et la valider dans Eclospace, ou faire replanifier l'échéance si un blocage vous en empêche.`
        : `L'étape « ${s.status.label} » de l'ouvrage ${book} arrive à échéance ${r.daysLeft <= 0 ? "aujourd'hui" : r.daysLeft === 1 ? "demain" : `dans ${r.daysLeft} jours`} (le ${frDay(s.plannedEnd)}). Veuillez prendre vos dispositions pour livrer à temps.`,
    });
  }
  return out;
}

// 2. Tâches en retard (relance répétée ; les rappels J-7/J-3/J-1 restent assurés
//    par la veille des échéances existante).
async function taskRelances(now: Date): Promise<Relance[]> {
  const tasks = await prisma.task.findMany({
    where: {
      deletedAt: null, plannedEnd: { not: null, lt: new Date(dayUtc(now)) },
      status: { in: ["non_commencee", "en_cours", "suspendue"] },
      assigneeId: { not: null }, manuscript: { deletedAt: null },
    },
    select: { id: true, title: true, plannedEnd: true, assigneeId: true, manuscriptId: true, manuscript: { select: { title: true, manuscriptNumber: true } } },
  });
  const out: Relance[] = [];
  for (const t of tasks) {
    if (!t.plannedEnd || !t.assigneeId) continue;
    const r = deadlineReminder(t.plannedEnd, now);
    // La 1re alerte de retard est déjà envoyée par la veille existante : on ne
    // relance qu'à partir de la 2e fenêtre.
    if (!r || r.overdueDays <= OVERDUE_EVERY_DAYS) continue;
    const book = `« ${t.manuscript.title} » (${t.manuscript.manuscriptNumber})`;
    out.push({
      userId: t.assigneeId, manuscriptId: t.manuscriptId, refId: t.id, kind: "relance_tache",
      key: `relance:tache:${t.id}:${isoDay(t.plannedEnd)}:${r.slot}`, overdue: true,
      book,
      what: `tâche « ${t.title} » en retard de ${r.overdueDays} j (due le ${frDay(t.plannedEnd)}) — à terminer`,
      title: `⏰ Relance — tâche en retard sur ${book}`,
      body: `La tâche « ${t.title} » (ouvrage ${book}) était due le ${frDay(t.plannedEnd)} : retard de ${r.overdueDays} jours. Veuillez la terminer et la marquer comme faite, ou signaler le blocage pour la faire replanifier.`,
    });
  }
  return out;
}

// 3. Relais de correction : à qui la main, depuis quand.
const TEXT_NEXT_ACTION: Record<string, string> = {
  rapport_1: "déposer la 1re correction (rapport de correction)",
  integration_1: "intégrer les corrections et déposer la VERSION INTÉGRÉE",
  relecture_2: "faire la 2e correction (relecture de contrôle) et la déposer",
  integration_finale: "intégrer la 2e correction et déposer la VERSION CORRIGÉE FINALE (VCF)",
};
const COVER_NEXT_ACTION: Record<string, string> = {
  couverture_1: "déposer le rapport de correction de la COUVERTURE (1re relecture)",
  couverture_integration_1: "intégrer les corrections de la COUVERTURE et déposer la couverture intégrée (BAT2)",
  couverture_2: "faire la 2e relecture de la COUVERTURE et déposer le rapport",
  couverture_finale: "déposer la COUVERTURE CORRIGÉE FINALE",
};

async function correctionRelayRelances(now: Date): Promise<Relance[]> {
  const steps = await prisma.manuscriptStep.findMany({
    where: { status: { code: "CORRECTION" }, validatedAt: null, manuscript: { deletedAt: null, status: { code: "CORRECTION" } } },
    select: {
      id: true, responsibleId: true, actualStart: true, plannedStart: true, createdAt: true, manuscriptId: true,
      manuscript: { select: { title: true, manuscriptNumber: true, correctionIntegratorId: true, coverIntegratorId: true } },
    },
  });
  if (!steps.length) return [];
  const ids = steps.map((s) => s.manuscriptId);
  const [docs, infogSteps] = await Promise.all([
    prisma.document.findMany({
      where: { entityType: "manuscript", entityId: { in: ids }, category: "piece_etape", deletedAt: null, title: { startsWith: "[correction:" } },
      select: { entityId: true, title: true, createdAt: true, versions: { take: 1, select: { id: true } } },
      orderBy: { createdAt: "desc" },
    }),
    prisma.manuscriptStep.findMany({ where: { manuscriptId: { in: ids }, status: { code: "INFOGRAPHIE" } }, orderBy: { createdAt: "desc" }, select: { manuscriptId: true, responsibleId: true } }),
  ]);
  const deposited = new Map<string, Map<string, Date>>(); // manuscrit → phase → date du dépôt
  for (const d of docs) {
    if (!d.versions.length) continue;
    const key = parseCorrectionPhaseKey(d.title);
    if (!key) continue;
    let m = deposited.get(d.entityId);
    if (!m) { m = new Map(); deposited.set(d.entityId, m); }
    if (!m.has(key)) m.set(key, d.createdAt);
  }
  const infographe = new Map<string, string>();
  for (const s of infogSteps) if (s.responsibleId && !infographe.has(s.manuscriptId)) infographe.set(s.manuscriptId, s.responsibleId);

  const out: Relance[] = [];
  for (const s of steps) {
    const phases = deposited.get(s.manuscriptId) ?? new Map<string, Date>();
    const book = `« ${s.manuscript.title} » (${s.manuscript.manuscriptNumber})`;
    const stepStart = s.actualStart ?? s.plannedStart ?? s.createdAt;
    const branch = (list: { key: string; label: string }[], actorOf: (key: string) => string | null, actions: Record<string, string>, branchLabel: string) => {
      const idx = list.findIndex((p) => !phases.has(p.key));
      if (idx < 0) return; // branche terminée
      const next = list[idx];
      const prev = idx > 0 ? list[idx - 1] : null;
      const since = prev ? phases.get(prev.key)! : stepStart;
      const userId = actorOf(next.key);
      if (!userId) return;
      const waited = Math.max(0, daysBetween(since, now));
      const win = reminderWindow(waited, RELAY_EVERY_DAYS);
      const first = win === 0;
      // Pour la toute 1re phase (personne n'a encore rien livré), on attend 3
      // jours avant de relancer : l'étape vient d'être confiée.
      if (!prev && first) return;
      const prevTxt = prev ? `« ${prev.label} » a été déposée le ${frDay(since)}. ` : `L'étape de correction est ouverte depuis le ${frDay(since)}. `;
      out.push({
        userId, manuscriptId: s.manuscriptId, refId: s.id, kind: "relance_circuit",
        key: `relance:circuit:${s.manuscriptId}:${next.key}:${isoDay(since)}:w${win}`,
        overdue: !first,
        book,
        what: `correction (${branchLabel}) — ${actions[next.key] ?? next.label}${first ? "" : ` · en attente depuis ${waited} j`}`,
        title: first ? `📌 À vous — ${book} (${branchLabel})` : `⏰ Relance — ${book} vous attend depuis ${waited} jours (${branchLabel})`,
        body: `${prevTxt}C'est maintenant à vous : veuillez ${actions[next.key] ?? `déposer « ${next.label} »`}, dans Eclospace (Mes corrections / Mes intégrations de correction).` +
          (first ? "" : ` En attente depuis ${waited} jours : le calendrier de l'ouvrage en dépend.`),
      });
    };
    const corrector = s.responsibleId;
    branch(CORRECTION_PHASES, (k) => (k.startsWith("integration") ? s.manuscript.correctionIntegratorId : corrector), TEXT_NEXT_ACTION, "texte");
    branch(COVER_CORRECTION_PHASES, (k) => (k === "couverture_integration_1" || k === "couverture_finale" ? s.manuscript.coverIntegratorId ?? infographe.get(s.manuscriptId) ?? null : corrector), COVER_NEXT_ACTION, "couverture");
  }
  return out;
}

// 4. Point quotidien des retards pour la Direction générale.
async function directionDigest(sysId: string, overdue: Relance[], now: Date): Promise<number> {
  if (!overdue.length) return 0;
  const admins = await prisma.userRole.findMany({
    where: { revokedAt: null, role: { code: { in: ADMIN_ROLES } }, user: { deletedAt: null, status: "active" } },
    select: { userId: true },
  });
  // Responsables → nom + PÔLE (via la fiche employé). Le point du DG est regroupé
  // PAR PÔLE (demande opérateur du 14/12/2026) : correction, infographie, maquette,
  // finances… Les responsables sans pôle rattaché sont réunis sous « Autre ».
  const names = await prisma.user.findMany({
    where: { id: { in: [...new Set(overdue.map((o) => o.userId))] } },
    select: { id: true, username: true, employee: { select: { firstName: true, lastName: true, department: { select: { name: true } } } } },
  }).catch(() => [] as { id: string; username: string; employee: { firstName: string; lastName: string; department: { name: string } | null } | null }[]);
  const nameOf = new Map(names.map((u) => [u.id, u.employee ? `${u.employee.firstName} ${u.employee.lastName}`.trim() : u.username]));
  const poleOf = new Map(names.map((u) => [u.id, u.employee?.department?.name ?? "Autre pôle / non rattaché"]));
  const byPole = new Map<string, string[]>();
  for (const o of overdue) {
    const pole = poleOf.get(o.userId) ?? "Autre pôle / non rattaché";
    const line = `• ${o.book} — ${o.what} → ${nameOf.get(o.userId) ?? "responsable"}`;
    const list = byPole.get(pole) ?? [];
    list.push(line);
    byPole.set(pole, list);
  }
  const poles = [...byPole.entries()].sort((a, b) => b[1].length - a[1].length);
  const MAX = 60;
  let shown = 0;
  const blocks: string[] = [];
  for (const [pole, lines] of poles) {
    if (shown >= MAX) break;
    const take = lines.slice(0, MAX - shown);
    shown += take.length;
    blocks.push(`━━ ${pole} (${lines.length}) ━━\n${take.join("\n")}`);
  }
  const extra = overdue.length - shown;
  const body = `🗓️ Point des retards du ${frDay(now)} — ${overdue.length} dossier${overdue.length > 1 ? "s" : ""} en retard ou en attente, par pôle.\nLes responsables sont relancés automatiquement dans la messagerie (SAGE Éditeur).\n\n${blocks.join("\n\n")}` + (extra > 0 ? `\n\n… et ${extra} autre(s) non détaillé(s).` : "");
  let sent = 0;
  for (const a of new Set(admins.map((x) => x.userId))) {
    const key = `relance:digest:${a}:${isoDay(now)}`;
    if (await prisma.editorialDeadlineAlert.findUnique({ where: { dedupeKey: key }, select: { id: true } })) continue;
    await prisma.editorialDeadlineAlert.create({ data: { taskId: a, manuscriptId: a, kind: "relance_digest", threshold: "digest", dedupeKey: key } });
    if (a === sysId) continue;
    const conv = await getOrCreateConversation(sysId, a);
    await prisma.chatMessage.create({ data: { conversationId: conv.id, senderId: sysId, body } });
    await prisma.conversation.update({ where: { id: conv.id }, data: { lastMessageAt: new Date() } });
    sent += 1;
  }
  return sent;
}

export async function runEditorialRelances(now: Date = new Date()): Promise<{ sent: number; digest: number }> {
  const sys = await prisma.user.findUnique({ where: { username: EDITORIAL_SENDER_USERNAME }, select: { id: true } });
  if (!sys) return { sent: 0, digest: 0 };
  const all: Relance[] = [];
  for (const source of [stepRelances, taskRelances, correctionRelayRelances]) {
    try { all.push(...(await source(now))); } catch (e) { console.error("[editorial-relances] source en échec :", e); }
  }
  const active = await activeUserIds(all.map((r) => r.userId));
  let sent = 0;
  for (const r of all) {
    if (!active.has(r.userId)) continue;
    try {
      if (await sendOnce(sys.id, r)) sent += 1;
    } catch (e) {
      console.error(`[editorial-relances] échec d'envoi (${r.key}) :`, e);
    }
  }
  let digest = 0;
  try { digest = await directionDigest(sys.id, all.filter((r) => r.overdue && active.has(r.userId)), now); } catch (e) { console.error("[editorial-relances] point DG en échec :", e); }
  return { sent, digest };
}
