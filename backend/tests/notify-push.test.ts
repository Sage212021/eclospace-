import { afterEach, describe, expect, it, vi } from "vitest";

// Régression (remontée opérateur 18/12/2026) : une tâche confiée / un dossier
// transmis doit TOUJOURS allumer l'écran (temps réel) ET le téléphone (web push),
// pas seulement la cloche in-app. `deliverRealtimeAndPush` est le point commun
// appelé par les notifications créées directement (hors notifyUsers/notifyRole,
// ex. dans une transaction). On vérifie qu'il déclenche bien les DEUX canaux.

const emitToUsers = vi.fn();
const sendWebPushToUsers = vi.fn(async () => {});

vi.mock("../src/lib/realtime.js", () => ({ emitToUsers }));
vi.mock("../src/lib/pushWeb.js", () => ({ sendWebPushToUsers, isPushConfigured: () => true, getVapidPublicKey: () => "k" }));

// Importé APRÈS les mocks pour qu'ils s'appliquent au graphe de modules.
const { deliverRealtimeAndPush } = await import("../src/lib/notify.js");

describe("deliverRealtimeAndPush — écran + téléphone", () => {
  afterEach(() => { emitToUsers.mockClear(); sendWebPushToUsers.mockClear(); });

  const input = { type: "affectation" as const, priority: "medium" as const, title: "Dossier confié", body: "…", entityType: "manuscript", entityId: "m1" };

  it("pousse en temps réel ET en web push aux destinataires", () => {
    deliverRealtimeAndPush(["u1", "u2"], input);
    // Temps réel (son/pop-up au poste)
    expect(emitToUsers).toHaveBeenCalledTimes(1);
    expect(emitToUsers.mock.calls[0][0]).toEqual(["u1", "u2"]);
    expect(emitToUsers.mock.calls[0][1]).toBe("notification:new");
    // Web push (téléphone, app fermée)
    expect(sendWebPushToUsers).toHaveBeenCalledTimes(1);
    expect(sendWebPushToUsers.mock.calls[0][0]).toEqual(["u1", "u2"]);
    expect(sendWebPushToUsers.mock.calls[0][1]).toMatchObject({ title: "Dossier confié", type: "affectation" });
  });

  it("déduplique les destinataires et ignore les ids vides", () => {
    deliverRealtimeAndPush(["u1", "u1", "", "u3"], input);
    expect(emitToUsers.mock.calls[0][0]).toEqual(["u1", "u3"]);
    expect(sendWebPushToUsers.mock.calls[0][0]).toEqual(["u1", "u3"]);
  });

  it("ne fait rien sans destinataire", () => {
    deliverRealtimeAndPush([], input);
    expect(emitToUsers).not.toHaveBeenCalled();
    expect(sendWebPushToUsers).not.toHaveBeenCalled();
  });
});
