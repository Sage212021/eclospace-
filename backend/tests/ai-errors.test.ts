import { describe, expect, it } from "vitest";
import { friendlyAiError } from "../src/lib/aiErrors.js";

// Demande opérateur 12/12/2026 : plus jamais la réponse brute du fournisseur
// (JSON, codes) à l'écran — une phrase courte et sobre.
describe("messages d'erreur IA traduits", () => {
  it("crédit épuisé → « Crédit API insuffisant »", () => {
    const raw = '400 {"type":"error","error":{"type":"invalid_request_error","message":"Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits."},"request_id":"req_011"}';
    expect(friendlyAiError(raw)).toEqual({ kind: "credit", message: "Crédit API insuffisant — renouvelez le crédit, puis relancez." });
  });
  it("surcharge, limite, PDF trop long", () => {
    expect(friendlyAiError('529 {"type":"overloaded_error"}').kind).toBe("surcharge");
    expect(friendlyAiError("429 rate_limit_error").kind).toBe("limite");
    expect(friendlyAiError("A maximum of 100 PDF pages may be provided").kind).toBe("pdf");
  });
  it("JSON inconnu → phrase générique ; message français clair → conservé", () => {
    expect(friendlyAiError('500 {"x":1}').message).toBe("Le service n'a pas pu répondre — réessayez un peu plus tard.");
    expect(friendlyAiError("Lancement arrêté par l'opérateur.").message).toBe("Lancement arrêté par l'opérateur.");
  });
});
