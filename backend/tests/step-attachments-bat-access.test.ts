import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";
import { createUserWithRole, extractSessionCookie } from "./helpers.js";

const ADMIN_PASSWORD = process.env.ADMIN_INITIAL_PASSWORD ?? "TestAdmin123!";
const rnd = () => Math.random().toString(36).slice(2, 7);

// Dépôt de pièces d'étape au BAT Final (D-107) : l'infographe (bat:saisie) prépare
// le bon à tirer — il DOIT pouvoir déposer l'intérieur + la couverture dans
// « Documents de l'étape », même si le dossier est confié au validateur (le DG).
// Restriction : chaque opérateur ne dépose QUE sur l'étape de son métier.
function multipart(field: string, filename: string, content: string) {
  const boundary = "----ecl" + rnd();
  const body = `--${boundary}\r\nContent-Disposition: form-data; name="${field}"; filename="${filename}"\r\nContent-Type: application/pdf\r\n\r\n${content}\r\n--${boundary}--\r\n`;
  return { headers: { "content-type": `multipart/form-data; boundary=${boundary}` }, body };
}

describe("Dépôt de pièces d'étape — accès du préparateur BAT (D-107)", () => {
  let app: FastifyInstance;
  let adminId: string;
  let infoCookie: string;

  const login = async (u: string, p: string) => {
    const r = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { username: u, password: p } });
    return extractSessionCookie(r.cookies.map((c) => `${c.name}=${c.value}`));
  };

  async function manuscriptAt(code: string) {
    const status = await prisma.workflowStatus.findFirstOrThrow({ where: { code } });
    return prisma.manuscript.create({
      data: { manuscriptNumber: `MS-SA-${rnd()}`, title: `BAT ${rnd()}`, language: "fr", statusId: status.id, ownerId: adminId, origin: "soumission", receivedAt: new Date() },
    });
  }

  beforeAll(async () => {
    app = await buildApp();
    adminId = (await prisma.user.findUniqueOrThrow({ where: { username: "admin" } })).id;
    const info = await createUserWithRole(`info_${rnd()}`, "RESP_INFOGRAPHIE", "InfoGraph123!");
    infoCookie = await login(info.username, "InfoGraph123!");
  });
  afterAll(async () => { await app.close(); await prisma.$disconnect(); });

  it("l'infographe (bat:saisie) dépose une pièce d'étape au BAT Final (201)", async () => {
    const m = await manuscriptAt("VALIDATION_BAT");
    const mp = multipart("file", "interieur.pdf", "contenu interieur");
    const res = await app.inject({ method: "POST", url: `/api/v1/manuscripts/${m.id}/step-attachments`, headers: { cookie: infoCookie, ...mp.headers }, payload: mp.body });
    expect(res.statusCode).toBe(201);
    // La pièce est bien listée dans « Documents de l'étape ».
    const list = await app.inject({ method: "GET", url: `/api/v1/manuscripts/${m.id}/step-attachments`, headers: { cookie: infoCookie } });
    expect((list.json() as unknown[]).length).toBeGreaterThanOrEqual(1);
  });

  it("l'infographe NE dépose PAS sur une étape qui n'est pas la sienne (403)", async () => {
    const m = await manuscriptAt("CORRECTION");
    const mp = multipart("file", "x.pdf", "y");
    const res = await app.inject({ method: "POST", url: `/api/v1/manuscripts/${m.id}/step-attachments`, headers: { cookie: infoCookie, ...mp.headers }, payload: mp.body });
    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe("forbidden");
  });
});
