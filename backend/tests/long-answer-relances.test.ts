import { describe, expect, it } from "vitest";
import { continueUntilComplete, joinContinuation, stripOverlap } from "../src/lib/longAnswer.js";
import { deadlineReminder, reminderWindow } from "../src/lib/editorialRelances.js";

// Correctif du 12/12/2026 — documents longs (SAGE / SAGE Éditeur / rapports) :
// la poursuite d'une réponse coupée ne doit plus échouer en silence quand le
// modèle refuse le « préfixe assistant ».
describe("rédaction longue jusqu'au bout", () => {
  it("bascule sur la relance explicite si le préfixe est refusé, et va jusqu'à la fin", async () => {
    let n = 0;
    const client = {
      messages: {
        create: async (p: { messages: { role: string }[] }) => {
          n++;
          if (p.messages[p.messages.length - 1].role === "assistant") throw new Error("prefill unsupported");
          return n < 4 ? { content: [{ type: "text", text: ` partie ${n}.` }], stop_reason: "max_tokens" } : { content: [{ type: "text", text: " Conclusion." }], stop_reason: "end_turn" };
        },
      },
    };
    const progress: string[] = [];
    const r = await continueUntilComplete(client as never, { model: "m", messages: [{ role: "user", content: "exposé" }], text: "Introduction.", stop: "max_tokens", maxTokens: 100, limit: 8, onProgress: (t) => { progress.push(t); } });
    expect(r.text).toBe("Introduction. partie 2. partie 3. Conclusion.");
    expect(r.stop).toBe("end_turn");
    expect(progress.length).toBe(3);
  });
  it("ne relance rien quand la réponse est complète", async () => {
    const client = { messages: { create: async () => { throw new Error("ne doit pas être appelé"); } } };
    const r = await continueUntilComplete(client as never, { model: "m", messages: [], text: "Fini.", stop: "end_turn", maxTokens: 10, limit: 3 });
    expect(r.text).toBe("Fini.");
  });
  it("raccorde sans répétition", () => {
    expect(stripOverlap("Le chapitre se termine ici.", "se termine ici. Ensuite")).toBe(" Ensuite");
    expect(joinContinuation("Il marchait dans la ru", "e déserte.")).toBe("Il marchait dans la rue déserte.");
    expect(joinContinuation("Fin de partie.", "## II. Suite")).toBe("Fin de partie.\n\n## II. Suite");
  });
});

describe("relances automatiques — calendrier", () => {
  const now = new Date("2026-12-12T09:00:00Z");
  it("J-3, J-1, puis retard relancé tous les 2 jours", () => {
    expect(deadlineReminder(new Date("2026-12-20T00:00:00Z"), now)).toBeNull();
    expect(deadlineReminder(new Date("2026-12-15T00:00:00Z"), now)?.slot).toBe("J-3");
    expect(deadlineReminder(new Date("2026-12-13T00:00:00Z"), now)?.slot).toBe("J-1");
    expect(deadlineReminder(new Date("2026-12-11T00:00:00Z"), now)?.slot).toBe("retard-0");
    expect(deadlineReminder(new Date("2026-12-10T00:00:00Z"), now)?.slot).toBe("retard-0");
    expect(deadlineReminder(new Date("2026-12-09T00:00:00Z"), now)?.slot).toBe("retard-1");
  });
  it("fenêtres de relance du relais de correction (tous les 3 jours)", () => {
    expect([0, 1, 2, 3, 5, 6].map((d) => reminderWindow(d, 3))).toEqual([0, 0, 0, 1, 1, 2]);
  });
});
