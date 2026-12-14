import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";
import { runEditorialRelances } from "../src/lib/editorialRelances.js";
import { EDITORIAL_SENDER_USERNAME } from "../src/lib/releaseNotes.js";

// Demande opérateur (14/12/2026) : les relances/rapports du circuit éditorial
// sont expédiés par « SAGE Éditeur » (et non « Eclospace », réservé aux
// nouveautés), et le POINT DES RETARDS du DG est regroupé PAR PÔLE.

const rnd = () => Math.random().toString(36).slice(2, 7);
const NOW = new Date("2026-06-15T10:00:00Z");
const convBetween = (a: string, b: string) =>
  prisma.conversation.findFirst({ where: { OR: [{ userAId: a, userBId: b }, { userAId: b, userBId: a }] } });

describe("Relances éditoriales — expéditeur SAGE Éditeur + point DG par pôle", () => {
  let adminId: string;
  let sageId: string;
  let respId: string;
  const poleName = `Pôle Correction ${rnd()}`;

  beforeAll(async () => {
    await buildApp();
    adminId = (await prisma.user.findUniqueOrThrow({ where: { username: "admin" } })).id;
    // Le compte expéditeur « SAGE Éditeur » doit être créé par le seed.
    sageId = (await prisma.user.findUniqueOrThrow({ where: { username: EDITORIAL_SENDER_USERNAME } })).id;

    const dept = await prisma.department.create({ data: { code: `DPT-${rnd()}`, name: poleName } });
    const emp = await prisma.employee.create({ data: { firstName: "Resp", lastName: rnd().toUpperCase(), departmentId: dept.id } });
    const resp = await prisma.user.create({ data: { username: `resp_${rnd()}`, email: `${rnd()}@test.local`, passwordHash: "x", status: "active", employeeId: emp.id } });
    respId = resp.id;

    const status = await prisma.workflowStatus.findFirstOrThrow({ where: { code: "CORRECTION" } });
    const m = await prisma.manuscript.create({
      data: { manuscriptNumber: `MS-REL-${rnd()}`, title: `Relance ${rnd()}`, statusId: status.id, ownerId: adminId, origin: "soumission", language: "fr", receivedAt: new Date() },
    });
    // Étape EN COURS (statusId == celui du manuscrit), en retard de 5 jours, non validée.
    await prisma.manuscriptStep.create({
      data: { manuscriptId: m.id, statusId: status.id, responsibleId: respId, plannedEnd: new Date(NOW.getTime() - 5 * 86_400_000) },
    });

    await runEditorialRelances(NOW);
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it("la relance au responsable part de « SAGE Éditeur » (pas d'Eclospace)", async () => {
    const conv = await convBetween(sageId, respId);
    expect(conv, "une conversation SAGE Éditeur ↔ responsable doit exister").toBeTruthy();
    const msg = await prisma.chatMessage.findFirst({ where: { conversationId: conv!.id, senderId: sageId }, orderBy: { createdAt: "desc" } });
    expect(msg, "un message de relance doit avoir été envoyé par SAGE Éditeur").toBeTruthy();
    expect(msg!.body).toMatch(/en retard/i);
    // Et surtout : pas via le compte « Eclospace ».
    const eclospace = await prisma.user.findUnique({ where: { username: "Eclospace" }, select: { id: true } });
    const fromEclospace = await convBetween(eclospace!.id, respId);
    const ecloMsg = fromEclospace ? await prisma.chatMessage.count({ where: { conversationId: fromEclospace.id, senderId: eclospace!.id } }) : 0;
    expect(ecloMsg).toBe(0);
  });

  it("le point des retards du DG est regroupé PAR PÔLE (nom du pôle présent)", async () => {
    const conv = await convBetween(sageId, adminId);
    expect(conv, "une conversation SAGE Éditeur ↔ DG doit exister").toBeTruthy();
    const digest = await prisma.chatMessage.findFirst({
      where: { conversationId: conv!.id, senderId: sageId, body: { contains: "Point des retards" } },
      orderBy: { createdAt: "desc" },
    });
    expect(digest, "le DG doit recevoir un point des retards").toBeTruthy();
    expect(digest!.body).toContain("par pôle");
    expect(digest!.body).toContain(poleName);
    // Ligne non vague : porte l'ouvrage et ce qui est attendu.
    expect(digest!.body).toMatch(/étape .* en retard de 5 j/);
  });
});
