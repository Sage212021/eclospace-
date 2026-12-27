import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";
import { extractSessionCookie } from "./helpers.js";
import type { FastifyInstance } from "fastify";

// DÉPÔT D'UN RAPPORT DE RELECTURE FAIT HORS API (demande opérateur 27/12/2026).
// Le relecteur fait la relecture dans le chat Claude (qualité maximale, sans coût
// API) puis dépose le fichier obtenu : Eclospace en fait une relecture TERMINÉE
// (rapport enregistré → relu par le BAT2 ; anomalies extraites + garde-fou si l'IA
// est configurée). Ici l'IA est désactivée : on vérifie le socle (job + rapport +
// document), indépendant de tout appel API.

const ADMIN_PASSWORD = process.env.ADMIN_INITIAL_PASSWORD ?? "TestAdmin123!";
const rnd = () => Math.random().toString(36).slice(2, 7);

function multipartReport(workType: string, filename: string, content: string) {
  const b = "----ecl" + rnd();
  const body =
    `--${b}\r\nContent-Disposition: form-data; name="work_type"\r\n\r\n${workType}\r\n` +
    `--${b}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\n` +
    `Content-Type: text/plain\r\n\r\n${content}\r\n--${b}--\r\n`;
  return { headers: { "content-type": `multipart/form-data; boundary=${b}` }, body };
}

describe("Dépôt d'un rapport de relecture fait hors API", () => {
  let app: FastifyInstance;
  let adminCookie: string;
  let manuscriptId: string;

  beforeAll(async () => {
    app = await buildApp();
    const r = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { username: "admin", password: ADMIN_PASSWORD } });
    adminCookie = extractSessionCookie(r.cookies.map((c) => `${c.name}=${c.value}`));
    // IA désactivée : le dépôt crée le job + le rapport sans extraction d'anomalies.
    await prisma.setting.deleteMany({ where: { key: "ai_editorial_config" } });
    const status = await prisma.workflowStatus.findFirstOrThrow({ where: { code: "CORRECTION" } });
    const admin = await prisma.user.findFirstOrThrow({ where: { username: "admin" } });
    const m = await prisma.manuscript.create({
      data: { manuscriptNumber: `MS-DEP-${rnd()}`, title: `Dépôt ${rnd()}`, statusId: status.id, ownerId: admin.id, origin: "soumission", language: "fr", receivedAt: new Date() },
    });
    manuscriptId = m.id;
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  it("crée une relecture TERMINÉE à partir du fichier déposé (rapport enregistré + document)", async () => {
    const content = "RAPPORT DE RELECTURE — BAT1. La phrase citée « il referma la porte » contient une faute d'accord à corriger. Page 4.";
    const mp = multipartReport("correction_1", "Rapport_relecture.txt", content);
    const res = await app.inject({ method: "POST", url: `/api/v1/manuscripts/${manuscriptId}/deposit-relecture-report`, headers: { ...mp.headers, cookie: adminCookie }, payload: mp.body });
    expect(res.statusCode).toBe(201);
    const jobId = res.json().job_id as string;
    expect(jobId).toBeTruthy();

    const job = await prisma.aiReadingJob.findUniqueOrThrow({ where: { id: jobId } });
    expect(job.status).toBe("termine");
    expect(job.workType).toBe("correction_1");
    expect(job.model).toBe("depot-externe");
    expect(job.reportText ?? "").toContain("il referma la porte");
    const ids = (job.producedDocumentIds as string[] | null) ?? [];
    expect(ids.length).toBe(1);
    // Le fichier déposé est rangé comme pièce d'étape consultable.
    const doc = await prisma.document.findUniqueOrThrow({ where: { id: ids[0] } });
    expect(doc.category).toBe("piece_etape");
    expect(doc.title).toContain("Rapport de relecture (déposé)");

    // Il apparaît dans le journal des relectures, rapport téléchargeable.
    const jobs = await app.inject({ method: "GET", url: `/api/v1/ai-editorial/jobs?manuscript=${manuscriptId}`, headers: { cookie: adminCookie } });
    expect(jobs.statusCode).toBe(200);
    const row = (jobs.json().jobs as Array<Record<string, unknown>>).find((j) => j.id === jobId);
    expect(row).toBeTruthy();
    expect(row!.reportAvailable).toBe(true);
  });

  it("refuse un fichier sans texte exploitable (400)", async () => {
    const mp = multipartReport("correction_1", "vide.txt", "x");
    const res = await app.inject({ method: "POST", url: `/api/v1/manuscripts/${manuscriptId}/deposit-relecture-report`, headers: { ...mp.headers, cookie: adminCookie }, payload: mp.body });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe("report_unreadable");
  });

  it("refuse un type de relecture invalide (400)", async () => {
    const mp = multipartReport("evaluation", "r.txt", "Un rapport avec suffisamment de texte pour être lisible et accepté normalement.");
    const res = await app.inject({ method: "POST", url: `/api/v1/manuscripts/${manuscriptId}/deposit-relecture-report`, headers: { ...mp.headers, cookie: adminCookie }, payload: mp.body });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe("invalid_work_type");
  });
});
