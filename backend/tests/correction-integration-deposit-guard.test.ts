import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";
import { extractSessionCookie } from "./helpers.js";

const ADMIN_PASSWORD = process.env.ADMIN_INITIAL_PASSWORD ?? "TestAdmin123!";
const rnd = () => Math.random().toString(36).slice(2, 7);

// Garde-fou d'intégration (D-113) : on ne peut pas déposer son RETOUR d'intégration
// tant que les corrections du rapport correspondant ne sont pas soldées (cochées
// « intégrée » ou « non applicable »). Scénario couverture : 1re correction (BAT1)
// → retour intégration infographie (couverture_integration_1).
function multipart(field: string, filename: string, content: string) {
  const boundary = "----ecl" + rnd();
  const body = `--${boundary}\r\nContent-Disposition: form-data; name="${field}"; filename="${filename}"\r\nContent-Type: application/pdf\r\n\r\n${content}\r\n--${boundary}--\r\n`;
  return { headers: { "content-type": `multipart/form-data; boundary=${boundary}` }, body };
}

describe("Dépôt du retour d'intégration bloqué tant que les corrections ne sont pas cochées (D-113)", () => {
  let app: FastifyInstance;
  let adminCookie: string;
  let adminId: string;

  const login = async (u: string, p: string) => {
    const r = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { username: u, password: p } });
    return extractSessionCookie(r.cookies.map((c) => `${c.name}=${c.value}`));
  };
  const deposit = (id: string, phase: string, filename: string) => {
    const mp = multipart("file", filename, `contenu ${filename}`);
    return app.inject({ method: "POST", url: `/api/v1/manuscripts/${id}/correction-cycle/${phase}`, headers: { cookie: adminCookie, ...mp.headers }, payload: mp.body });
  };

  beforeAll(async () => {
    app = await buildApp();
    adminCookie = await login("admin", ADMIN_PASSWORD);
    adminId = (await prisma.user.findUniqueOrThrow({ where: { username: "admin" } })).id;
  });
  afterAll(async () => { await app.close(); await prisma.$disconnect(); });

  async function coverAnomaly(manuscriptId: string, pass: "BAT1" | "BAT2") {
    const job = await prisma.aiReadingJob.create({
      data: { manuscriptId, workType: "couverture", coverPass: pass, promptKey: "test", promptVersion: 1, model: "test", status: "termine" },
    });
    return prisma.correctionAnomaly.create({
      data: { jobId: job.id, manuscriptId, number: 1, severity: "C1", status: "acceptee", integrationStatus: "a_integrer", observation: "x", proposal: "y" },
    });
  }

  it("couverture : refuse le retour d'intégration (BAT2) tant que la 1re correction (BAT1) n'est pas cochée, puis l'accepte", async () => {
    const status = await prisma.workflowStatus.findFirstOrThrow({ where: { code: "INFOGRAPHIE" } });
    const m = await prisma.manuscript.create({
      data: { manuscriptNumber: `MS-INTG-${rnd()}`, title: `Intg ${rnd()}`, language: "fr", statusId: status.id, ownerId: adminId, origin: "soumission", receivedAt: new Date(), coverIntegratorId: adminId },
    });
    // 1) Le rapport de correction de couverture (1re, BAT1) est déposé.
    expect((await deposit(m.id, "couverture_1", "rapport-couv-1.pdf")).statusCode).toBeLessThan(300);
    // 2) Une correction de couverture BAT1 est RETENUE mais PAS encore intégrée.
    const anomaly = await coverAnomaly(m.id, "BAT1");

    // 3) L'infographe tente de déposer son retour d'intégration → REFUSÉ.
    const blocked = await deposit(m.id, "couverture_integration_1", "retour-bat2.pdf");
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json().code).toBe("integration_incomplete");

    // 4) Il coche la correction « intégrée »…
    await prisma.correctionAnomaly.update({ where: { id: anomaly.id }, data: { integrationStatus: "integree" } });
    // 5) … le dépôt du retour passe.
    const ok = await deposit(m.id, "couverture_integration_1", "retour-bat2.pdf");
    expect(ok.statusCode, `attendu succès, reçu ${ok.statusCode} : ${ok.body}`).toBeLessThan(300);
  });

  it("une correction « non applicable » solde aussi le tour (ne bloque pas le retour)", async () => {
    const status = await prisma.workflowStatus.findFirstOrThrow({ where: { code: "INFOGRAPHIE" } });
    const m = await prisma.manuscript.create({
      data: { manuscriptNumber: `MS-INTG-${rnd()}`, title: `Intg ${rnd()}`, language: "fr", statusId: status.id, ownerId: adminId, origin: "soumission", receivedAt: new Date(), coverIntegratorId: adminId },
    });
    expect((await deposit(m.id, "couverture_1", "rapport-couv-1.pdf")).statusCode).toBeLessThan(300);
    const anomaly = await coverAnomaly(m.id, "BAT1");
    await prisma.correctionAnomaly.update({ where: { id: anomaly.id }, data: { integrationStatus: "non_applicable", integrationNote: "sans objet" } });
    const ok = await deposit(m.id, "couverture_integration_1", "retour-bat2.pdf");
    expect(ok.statusCode).toBeLessThan(300);
  });
});
