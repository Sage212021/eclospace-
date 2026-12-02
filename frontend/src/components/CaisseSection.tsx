import { useEffect, useState } from "react";
import { Card } from "./Card";
import { IconFinance } from "./icons";
import { listCashRegisters, getCashRegisterMovements, recordCashMovement, cancelCashMovement, type CashMovement } from "../api/client";

// Caisse secondaire (régie d'avance) — suivi simple du solde (D-091).
// La DG approvisionne la caisse, des dépenses en sortent, le solde se met à jour.
// Saisie réservée à la Finance (canRecord) ; annulation d'un mouvement à
// l'administration Finance (canCancel). Pas de window.prompt (bloqué en PWA) :
// l'annulation se fait par un champ « motif » en page.

const fmt = new Intl.NumberFormat("fr-FR", { style: "currency", currency: "XAF", maximumFractionDigits: 0 });
const mono: React.CSSProperties = { fontFamily: "var(--font-mono)" };
const inp: React.CSSProperties = { padding: "8px 11px", border: "1px solid var(--line)", borderRadius: 8, fontSize: 13.5, boxSizing: "border-box" };

export function CaisseSection({ canRecord, canCancel }: { canRecord: boolean; canCancel: boolean }) {
  const [registerId, setRegisterId] = useState<string | null>(null);
  const [name, setName] = useState("Caisse secondaire");
  const [currency, setCurrency] = useState("XAF");
  const [balance, setBalance] = useState(0);
  const [movements, setMovements] = useState<CashMovement[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [form, setForm] = useState<{ type: "approvisionnement" | "depense"; amount: string; label: string; source: string }>({ type: "approvisionnement", amount: "", label: "", source: "" });
  const [busy, setBusy] = useState(false);
  const [cancelling, setCancelling] = useState<{ id: string; reason: string } | null>(null);

  async function load() {
    try {
      const regs = await listCashRegisters();
      const reg = regs[0];
      if (!reg) { setLoading(false); return; }
      setRegisterId(reg.id); setName(reg.name); setCurrency(reg.currency);
      const detail = await getCashRegisterMovements(reg.id);
      setBalance(detail.balance);
      setMovements(detail.movements);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Chargement de la caisse impossible.");
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => { load(); }, []);

  async function submit() {
    if (!registerId) return;
    const amount = Number(form.amount);
    if (!(amount > 0)) { setError("Le montant doit être supérieur à 0."); return; }
    if (!form.label.trim()) { setError("Un libellé est requis (ex. « Fournitures de bureau »)."); return; }
    setBusy(true); setError(null); setMsg(null);
    try {
      await recordCashMovement(registerId, { type: form.type, amount, label: form.label.trim(), source: form.source.trim() || undefined });
      setMsg(form.type === "approvisionnement" ? "Approvisionnement enregistré." : "Dépense enregistrée.");
      setForm({ type: form.type, amount: "", label: "", source: "" });
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Enregistrement impossible.");
    } finally {
      setBusy(false);
    }
  }

  async function confirmCancel() {
    if (!registerId || !cancelling) return;
    if (cancelling.reason.trim().length < 3) { setError("Indiquez un motif d'annulation (3 caractères minimum)."); return; }
    setBusy(true); setError(null); setMsg(null);
    try {
      await cancelCashMovement(registerId, cancelling.id, cancelling.reason.trim());
      setMsg("Mouvement annulé : il ne compte plus dans le solde.");
      setCancelling(null);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Annulation impossible.");
    } finally {
      setBusy(false);
    }
  }

  const isAppro = form.type === "approvisionnement";

  return (
    <Card title={name} icon={<IconFinance />} subtitle="Suivi simple du solde : la Direction générale approvisionne la caisse, les dépenses en sortent, le solde se met à jour tout seul.">
      {loading ? (
        <div style={{ color: "var(--muted)", fontSize: 13 }}>Chargement…</div>
      ) : !registerId ? (
        <div style={{ color: "var(--muted)", fontSize: 13 }}>Aucune caisse secondaire configurée.</div>
      ) : (
        <div style={{ display: "grid", gap: 14 }}>
          {/* Solde courant, bien visible. */}
          <div style={{ display: "flex", alignItems: "baseline", gap: 10, flexWrap: "wrap", background: "var(--ivoire, #FAF8F2)", border: "1px solid var(--line)", borderRadius: 10, padding: "12px 16px" }}>
            <span style={{ color: "var(--muted)", fontSize: 13 }}>Solde en caisse</span>
            <span style={{ ...mono, fontSize: 26, fontWeight: 800, color: balance < 0 ? "var(--alert)" : "var(--ink)" }}>{fmt.format(balance)}</span>
          </div>

          {error && <div style={{ color: "var(--alert)", fontSize: 13 }}>{error}</div>}
          {msg && <div style={{ color: "var(--positive, #2F7D4A)", fontSize: 13 }}>{msg}</div>}

          {/* Saisie d'un mouvement (Finance). */}
          {canRecord && (
            <div style={{ border: "1px solid var(--line)", borderRadius: 10, padding: 12, display: "grid", gap: 10 }}>
              <div style={{ display: "flex", gap: 8 }}>
                <button type="button" onClick={() => setForm((f) => ({ ...f, type: "approvisionnement" }))}
                  style={{ flex: 1, border: isAppro ? "1px solid var(--eclosion)" : "1px solid var(--line)", background: isAppro ? "var(--eclosion-soft, #f6efd8)" : "#fff", color: "var(--ink)", borderRadius: 8, padding: "8px 10px", fontWeight: 700, fontSize: 13, cursor: "pointer" }}>
                  + Approvisionnement
                </button>
                <button type="button" onClick={() => setForm((f) => ({ ...f, type: "depense" }))}
                  style={{ flex: 1, border: !isAppro ? "1px solid var(--alert)" : "1px solid var(--line)", background: !isAppro ? "#fbeeec" : "#fff", color: "var(--ink)", borderRadius: 8, padding: "8px 10px", fontWeight: 700, fontSize: 13, cursor: "pointer" }}>
                  − Dépense
                </button>
              </div>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <input value={form.amount} onChange={(e) => setForm((f) => ({ ...f, amount: e.target.value }))} placeholder="Montant (XAF)" inputMode="numeric" style={{ ...inp, ...mono, width: 150 }} />
                <input value={form.label} onChange={(e) => setForm((f) => ({ ...f, label: e.target.value }))} placeholder={isAppro ? "Motif (ex. Dotation mensuelle)" : "Motif de la dépense (ex. Fournitures)"} style={{ ...inp, flex: 1, minWidth: 180 }} />
                <input value={form.source} onChange={(e) => setForm((f) => ({ ...f, source: e.target.value }))} placeholder={isAppro ? "Source (défaut : Direction générale)" : "Bénéficiaire (facultatif)"} style={{ ...inp, flex: 1, minWidth: 160 }} />
              </div>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <span style={{ color: "var(--muted)", fontSize: 12 }}>
                  {isAppro ? "Augmente le solde de la caisse." : "Réduit le solde ; refusée si elle dépasse le solde disponible."}
                </span>
                <button onClick={submit} disabled={busy} style={{ border: "none", background: "var(--eclosion)", color: "#fff", borderRadius: 8, padding: "8px 16px", fontWeight: 700, fontSize: 13, cursor: busy ? "default" : "pointer", opacity: busy ? 0.6 : 1 }}>
                  Enregistrer
                </button>
              </div>
            </div>
          )}

          {/* Historique des mouvements (du plus récent au plus ancien). */}
          <div style={{ display: "grid", gap: 6 }}>
            <div style={{ fontSize: 12.5, color: "var(--muted)", fontWeight: 700 }}>Historique des mouvements</div>
            {movements.length === 0 ? (
              <div style={{ color: "var(--muted)", fontSize: 13 }}>Aucun mouvement pour l'instant.</div>
            ) : (
              movements.map((m) => {
                const appro = m.type === "approvisionnement";
                const cancelled = !!m.cancelled_at;
                return (
                  <div key={m.id} style={{ border: "1px solid var(--line)", borderRadius: 8, padding: "9px 12px", display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", opacity: cancelled ? 0.6 : 1, background: cancelled ? "var(--ivoire, #FAF8F2)" : "#fff" }}>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                        <span style={{ fontSize: 10.5, fontWeight: 700, textTransform: "uppercase", letterSpacing: 0.3, borderRadius: 999, padding: "1px 8px", color: appro ? "var(--positive, #2F7D4A)" : "var(--alert)", background: appro ? "#e9f3ec" : "#fbeeec", border: `1px solid ${appro ? "var(--positive, #2F7D4A)" : "var(--alert)"}` }}>
                          {appro ? "Approvisionnement" : "Dépense"}
                        </span>
                        <span style={{ fontWeight: 600, color: "var(--ink)", fontSize: 13.5, textDecoration: cancelled ? "line-through" : "none" }}>{m.label}</span>
                      </div>
                      <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 2 }}>
                        {new Date(m.occurred_at).toLocaleDateString("fr-FR")}
                        {m.source ? ` · ${m.source}` : ""}
                        {m.created_by_name ? ` · saisi par ${m.created_by_name}` : ""}
                        {cancelled && m.cancel_reason ? ` · Annulé : ${m.cancel_reason}` : ""}
                      </div>
                    </div>
                    <div style={{ textAlign: "right" }}>
                      <div style={{ ...mono, fontWeight: 700, color: cancelled ? "var(--muted)" : appro ? "var(--positive, #2F7D4A)" : "var(--alert)", textDecoration: cancelled ? "line-through" : "none" }}>
                        {appro ? "+" : "−"}{fmt.format(m.amount)}
                      </div>
                      {!cancelled && m.balance_after != null && (
                        <div style={{ ...mono, fontSize: 11.5, color: "var(--muted)" }}>solde {fmt.format(m.balance_after)}</div>
                      )}
                    </div>
                    {canCancel && !cancelled && (
                      <button onClick={() => { setCancelling({ id: m.id, reason: "" }); setError(null); setMsg(null); }} style={{ border: "1px solid var(--line)", background: "#fff", color: "var(--muted)", borderRadius: 7, padding: "5px 10px", fontSize: 12, cursor: "pointer" }} title="Annuler ce mouvement (correction) : il ne comptera plus dans le solde.">
                        Annuler
                      </button>
                    )}
                    {/* Champ « motif » d'annulation, en page (pas de fenêtre système). */}
                    {cancelling?.id === m.id && (
                      <div style={{ flexBasis: "100%", display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginTop: 4 }}>
                        <input value={cancelling.reason} onChange={(e) => setCancelling((c) => (c ? { ...c, reason: e.target.value } : c))} placeholder="Motif de l'annulation (ex. erreur de saisie)" autoFocus style={{ ...inp, flex: 1, minWidth: 200 }} />
                        <button onClick={confirmCancel} disabled={busy} style={{ border: "1px solid var(--alert)", background: "#fff", color: "var(--alert)", borderRadius: 8, padding: "7px 12px", fontSize: 13, cursor: "pointer", fontWeight: 700 }}>Confirmer l'annulation</button>
                        <button onClick={() => setCancelling(null)} style={{ border: "1px solid var(--line)", background: "#fff", color: "var(--muted)", borderRadius: 8, padding: "7px 12px", fontSize: 13, cursor: "pointer" }}>Renoncer</button>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}
    </Card>
  );
}
