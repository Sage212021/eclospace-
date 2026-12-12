import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";
import { extractSessionCookie } from "./helpers.js";
import { parseAnomaliesJson } from "../src/lib/correctionAnomalies.js";
import type { FastifyInstance } from "fastify";

const ADMIN_PASSWORD = process.env.ADMIN_INITIAL_PASSWORD ?? "TestAdmin123!";

// Lot 3 — validation humaine des anomalies : extraction robuste du rapport en
// fiches, puis décisions tracées (accepter / modifier / rejeter / à vérifier),
// sans écraser les relectures antérieures.

describe("parseAnomaliesJson — extraction robuste", () => {
  it("lit un JSON enrobé de ```json et normalise sévérité/face", () => {
    const raw = "Voici le résultat :\n```json\n{\"anomalies\":[" +
      "{\"severite\":\"c1\",\"emplacement\":\"p.12\",\"element\":\"des pomme\",\"observation\":\"accord\",\"correction\":\"une pomme\",\"justification\":\"nombre\"}," +
      "{\"severity\":\"X\",\"face\":\"4ème de couverture\",\"element\":\"\",\"observation\":\"\",\"proposal\":\"revoir le résumé\"}," +
      "{\"severity\":\"C3\"}" + // entrée vide → ignorée
      "]}\n```";
    const out = parseAnomaliesJson(raw);
    expect(out).toHaveLength(2);
    expect(out[0].severity).toBe("C1");
    expect(out[0].proposal).toBe("une pomme");
    expect(out[1].severity).toBe("C3"); // « X » invalide → défaut C3
    expect(out[1].face).toBe("4eme");
  });
  it("renvoie [] quand rien d'exploitable", () => {
    expect(parseAnomaliesJson("aucune anomalie ici")).toEqual([]);
    expect(parseAnomaliesJson("")).toEqual([]);
  });

  it("récupère les fiches COMPLÈTES même si le JSON est tronqué (rapport à beaucoup d'anomalies)", () => {
    // Sortie coupée à la limite de tokens : tableau non clôturé + dernier objet incomplet.
    const raw = '{"anomalies":[\n' +
      '{"severite":"c1","emplacement":"p.3","element":"des pomme","observation":"accord","correction":"une pomme"},\n' +
      '{"severity":"C2","page":"p.7","element":"il mange","observation":"temps","proposal":"il mangeait"},\n' +
      '{"severity":"C3","element":"texte coupé ici","observa';
    const out = parseAnomaliesJson(raw);
    // Les 2 objets complets sont récupérés ; le 3e (tronqué) est ignoré.
    expect(out).toHaveLength(2);
    expect(out[0].severity).toBe("C1");
    expect(out[0].proposal).toBe("une pomme");
    expect(out[1].proposal).toBe("il mangeait");
  });

  it("gère une citation contenant accolades/guillemets échappés sans fausser le découpage", () => {
    const raw = '[{"severity":"C2","element":"phrase « {x} » et \\"guillemets\\"","observation":"o","proposal":"p"}]';
    const out = parseAnomaliesJson(raw);
    expect(out).toHaveLength(1);
    expect(out[0].element).toContain("{x}");
  });
});

describe("Anomalies de correction — décisions tracées (Lot 3)", () => {
  let app: FastifyInstance;
  let cookie: string;
  let adminId: string;
  let manuscriptId: string;
  let job1: string;
  let job2: string;
  const s = Math.random().toString(36).slice(2, 7);

  const mkJob = async (workType: "correction_1" | "correction_2") => {
    const j = await prisma.aiReadingJob.create({
      data: { manuscriptId, workType, promptKey: workType, promptVersion: 1, model: "claude-haiku-4-5", status: "termine", launchedBy: adminId, reportText: "rapport" },
    });
    return j.id;
  };

  beforeAll(async () => {
    app = await buildApp();
    const r = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { username: "admin", password: ADMIN_PASSWORD } });
    cookie = extractSessionCookie(r.cookies.map((c) => `${c.name}=${c.value}`));
    adminId = (await prisma.user.findUniqueOrThrow({ where: { username: "admin" } })).id;
    const st = await prisma.workflowStatus.findUniqueOrThrow({ where: { code: "CORRECTION" } });
    const m = await prisma.manuscript.create({ data: { manuscriptNumber: `MS-ANO-${s}`, title: `Anomalies ${s}`, language: "fr", statusId: st.id, ownerId: adminId, receivedAt: new Date(), createdBy: adminId, updatedBy: adminId } });
    manuscriptId = m.id;
    job1 = await mkJob("correction_1");
    job2 = await mkJob("correction_2");
    await prisma.correctionAnomaly.createMany({
      data: [
        { jobId: job1, manuscriptId, number: 1, severity: "C1", location: "p.12", element: "des pomme", observation: "accord", proposal: "une pomme" },
        { jobId: job1, manuscriptId, number: 2, severity: "C3", location: "p.40", observation: "répétition", proposal: "varier" },
        { jobId: job2, manuscriptId, number: 1, severity: "C2", location: "p.5", observation: "coquille", proposal: "corriger" },
      ],
    });
  });

  afterAll(async () => {
    await prisma.correctionAnomaly.deleteMany({ where: { manuscriptId } }).catch(() => {});
    await prisma.aiReadingJob.deleteMany({ where: { manuscriptId } }).catch(() => {});
    await prisma.manuscript.deleteMany({ where: { id: manuscriptId } }).catch(() => {});
    await app.close();
    await prisma.$disconnect();
  });

  it("liste les anomalies de toutes les relectures avec récapitulatif par statut", async () => {
    const r = await app.inject({ method: "GET", url: `/api/v1/manuscripts/${manuscriptId}/correction-anomalies`, headers: { cookie } });
    expect(r.statusCode).toBe(200);
    const body = r.json();
    expect(body.summary.total).toBe(3);
    expect(body.summary.a_traiter).toBe(3);
    // Les deux relectures sont représentées (aucune n'écrase l'autre).
    expect(new Set(body.anomalies.map((a: { job_id: string }) => a.job_id)).size).toBe(2);
  });

  it("accepter / modifier / rejeter met à jour le statut, la note et le décideur, et trace l'action", async () => {
    const list = (await app.inject({ method: "GET", url: `/api/v1/manuscripts/${manuscriptId}/correction-anomalies`, headers: { cookie } })).json().anomalies as { id: string; status: string }[];
    const a = list[0];
    const ok = await app.inject({ method: "PATCH", url: `/api/v1/correction-anomalies/${a.id}`, headers: { cookie }, payload: { status: "modifiee", resolution_note: "préférer « la » pomme" } });
    expect(ok.statusCode).toBe(200);
    const row = await prisma.correctionAnomaly.findUniqueOrThrow({ where: { id: a.id } });
    expect(row.status).toBe("modifiee");
    expect(row.resolutionNote).toBe("préférer « la » pomme");
    expect(row.decidedById).toBe(adminId);
    expect(row.decidedAt).not.toBeNull();
    const audit = await prisma.auditLog.count({ where: { entityType: "correction_anomaly", entityId: a.id } });
    expect(audit).toBeGreaterThanOrEqual(1);

    const summary = (await app.inject({ method: "GET", url: `/api/v1/manuscripts/${manuscriptId}/correction-anomalies`, headers: { cookie } })).json().summary;
    expect(summary.modifiee).toBe(1);
    expect(summary.a_traiter).toBe(2);
  });

  it("refuse un statut invalide", async () => {
    const list = (await app.inject({ method: "GET", url: `/api/v1/manuscripts/${manuscriptId}/correction-anomalies`, headers: { cookie } })).json().anomalies as { id: string }[];
    const bad = await app.inject({ method: "PATCH", url: `/api/v1/correction-anomalies/${list[0].id}`, headers: { cookie }, payload: { status: "n_importe_quoi" } });
    expect(bad.statusCode).toBe(400);
  });

  it("backfill : idempotent — les relectures qui ont déjà leurs anomalies ne sont PAS réextraites (aucune décision perdue, aucun doublon)", async () => {
    // Décision déjà posée au test précédent (une anomalie « modifiée ») : le
    // backfill ne doit ni l'écraser ni recréer de fiche.
    const before = await prisma.correctionAnomaly.findMany({ where: { manuscriptId }, select: { id: true, status: true, resolutionNote: true } });
    const r = await app.inject({ method: "POST", url: `/api/v1/manuscripts/${manuscriptId}/correction-anomalies/backfill`, headers: { cookie } });
    expect(r.statusCode).toBe(200);
    const body = r.json() as { jobs: number; repaired: number; created: number };
    // Les 2 relectures terminées (correction_1 + correction_2) sont examinées…
    expect(body.jobs).toBe(2);
    // …mais toutes deux ont déjà leurs anomalies → rien n'est réextrait.
    expect(body.repaired).toBe(0);
    expect(body.created).toBe(0);
    const after = await prisma.correctionAnomaly.findMany({ where: { manuscriptId }, select: { id: true, status: true, resolutionNote: true } });
    expect(after.length).toBe(before.length); // aucun doublon
    // La décision humaine antérieure est intacte.
    expect(after.find((a) => a.status === "modifiee")?.resolutionNote).toBe("préférer « la » pomme");
  });
});

// Correctif du 12/12/2026 : les anomalies du TEXTE (rapport long) n'étaient pas
// extraites — conversion en un seul bloc trop longue. Extraction par tranches.
import { splitReportForExtraction, mergeAnomalyLists, reportLooksLikeItHasAnomalies } from "../src/lib/correctionAnomalies.js";

describe("extraction par tranches d'un rapport long", () => {
  it("garde un rapport court en une seule tranche (couverture : inchangé)", () => {
    expect(splitReportForExtraction("Rapport court\nC2 : espace manquant", 1000)).toHaveLength(1);
    expect(splitReportForExtraction("", 1000)).toEqual([]);
  });
  it("découpe un rapport long sur les fins de ligne, sans rien perdre", () => {
    const lines = Array.from({ length: 300 }, (_, i) => `- [orthographe · C2] « phrase ${i} » → correction ${i} | Localisation : chapitre ${i}`);
    const text = lines.join("\n");
    const chunks = splitReportForExtraction(text, 2000);
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) expect(c.length).toBeLessThanOrEqual(2000);
    expect(chunks.join("\n")).toBe(text);
  });
  it("coupe franchement une ligne plus longue qu'une tranche", () => {
    const chunks = splitReportForExtraction("x".repeat(2500), 1000);
    expect(chunks.map((c) => c.length)).toEqual([1000, 1000, 500]);
  });
  it("fusionne les fiches de plusieurs tranches sans doublon, dans l'ordre", () => {
    const a = { severity: "C2", face: null, location: "p.3", element: "des pomme", observation: "accord", proposal: "des pommes", justification: null };
    const b = { ...a, location: "p.7", element: "il mange", proposal: "il mangeait" };
    const merged = mergeAnomalyLists([[a, b], [{ ...b, element: "  Il  mange " }, { ...a, location: "p.9" }]]);
    expect(merged.map((m) => m.location)).toEqual(["p.3", "p.7", "p.9"]);
  });
  it("reconnaît un rapport qui contient des anomalies", () => {
    expect(reportLooksLikeItHasAnomalies("| 1 | C2 | p.4 | accord |")).toBe(true);
    expect(reportLooksLikeItHasAnomalies("Rien à signaler.")).toBe(false);
  });
});
