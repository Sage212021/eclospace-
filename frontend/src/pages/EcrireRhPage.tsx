import { useCallback, useEffect, useState } from "react";
import { ecrireRh, getMesDemandesRh, uploadCourrierPiece, type MaDemandeRh } from "../api/client";
import { Button } from "../components/Button";
import { Field } from "../components/Modal";
import { GuidanceNote } from "../components/GuidanceNote";

// Raccourci DG « Écrire à la RH » (pôle Pilotage). Le message part comme un
// courrier INTERNE dans le module Courrier (aucun circuit parallèle) et le DG
// suit son état : Envoyé → Lu → Traité.
const fdt = (s: string | null) => (s ? new Date(s).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" }) : "—");
const ETAT: Record<string, { label: string; color: string }> = {
  envoye: { label: "Envoyé", color: "var(--muted)" },
  lu: { label: "Lu", color: "var(--eclosion)" },
  traite: { label: "Traité", color: "var(--success)" },
};
const inputStyle: React.CSSProperties = { padding: "8px 10px", borderRadius: 8, border: "1px solid var(--line)", background: "var(--card)", color: "var(--ink)", fontSize: 14, width: "100%" };
const panel: React.CSSProperties = { background: "var(--card)", border: "1px solid var(--line)", borderRadius: 14, padding: "clamp(14px, 2.5vw, 22px)", marginBottom: 14 };

export function EcrireRhPage() {
  const [objet, setObjet] = useState("");
  const [message, setMessage] = useState("");
  const [priorite, setPriorite] = useState("normale");
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [rows, setRows] = useState<MaDemandeRh[] | null>(null);

  const load = useCallback(() => { getMesDemandesRh().then(setRows).catch((e) => setErr(String(e))); }, []);
  useEffect(() => { load(); }, [load]);

  const envoyer = async () => {
    setBusy(true); setErr(null); setOk(null);
    try {
      const res = await ecrireRh({ objet, message, priorite });
      if (file) { try { await uploadCourrierPiece(res.id, file, { kind: "piece_interne" }); } catch { /* la pièce est optionnelle : le message est déjà parti */ } }
      setOk("Message envoyé à la RH.");
      setObjet(""); setMessage(""); setPriorite("normale"); setFile(null);
      load();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Échec de l'envoi. Réessayez dans un instant.");
    } finally { setBusy(false); }
  };

  return (
    <div style={{ padding: "clamp(16px, 4vw, 32px)", maxWidth: 900, margin: "0 auto" }}>
      <h1 style={{ margin: 0, fontFamily: "var(--font-title)" }}>Écrire à la RH</h1>
      <p style={{ margin: "4px 0 14px", color: "var(--muted)" }}>Votre message part directement au service RH et apparaît dans son courrier. Vous en suivez l'état ci-dessous.</p>

      <div style={panel}>
        <GuidanceNote title="Message à la RH">Ce message est enregistré comme un courrier interne officiel (numéro INT), remis au guichet RH et notifié en temps réel. Vous verrez « Lu » dès que la RH l'ouvre, et « Traité » quand elle le clôture.</GuidanceNote>
        {err && <div style={{ color: "var(--danger)", margin: "10px 0" }}>{err}</div>}
        {ok && <div style={{ color: "var(--success)", margin: "10px 0" }}>{ok}</div>}
        <div style={{ display: "grid", gap: 10, marginTop: 10 }}>
          <Field label="Objet"><input value={objet} onChange={(e) => setObjet(e.target.value)} style={inputStyle} placeholder="Objet du message" /></Field>
          <Field label="Message"><textarea value={message} onChange={(e) => setMessage(e.target.value)} rows={6} style={{ ...inputStyle, fontFamily: "inherit", resize: "vertical" }} placeholder="Votre message à la RH" /></Field>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 2fr", gap: 10 }}>
            <Field label="Priorité"><select value={priorite} onChange={(e) => setPriorite(e.target.value)} style={inputStyle}><option value="normale">Normale</option><option value="urgente">Urgente</option></select></Field>
            <Field label="Pièce jointe (facultative)"><input type="file" onChange={(e) => setFile(e.target.files?.[0] ?? null)} style={{ ...inputStyle, padding: 6 }} /></Field>
          </div>
          <div><Button variant="add" disabled={busy || !objet.trim() || !message.trim()} onClick={envoyer}>{busy ? "Envoi…" : "Envoyer à la RH"}</Button></div>
        </div>
      </div>

      <div style={panel}>
        <h3 style={{ marginTop: 0 }}>Mes messages à la RH</h3>
        {!rows && <div>Chargement…</div>}
        {rows && rows.length === 0 && <div style={{ color: "var(--muted)" }}>Aucun message pour l'instant.</div>}
        {rows && rows.length > 0 && (
          <table className="ecl-table" style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead><tr>
              <th style={th}>N°</th><th style={th}>Objet</th><th style={th}>Priorité</th><th style={th}>État</th><th style={th}>Envoyé</th><th style={th}>Lu</th><th style={th}>Traité</th>
            </tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} style={{ borderTop: "1px solid var(--line)" }}>
                  <td style={td}><span style={{ fontFamily: "var(--font-mono)" }}>{r.numero ?? "—"}</span></td>
                  <td style={td}>{r.objet}</td>
                  <td style={td}>{r.priorite === "urgente" ? <span style={{ color: "var(--danger)", fontWeight: 600 }}>Urgente</span> : "Normale"}</td>
                  <td style={td}><span style={{ fontWeight: 700, color: ETAT[r.etat]?.color }}>{ETAT[r.etat]?.label ?? r.etat}</span></td>
                  <td style={td}>{fdt(r.envoye_le)}</td>
                  <td style={td}>{fdt(r.lu_le)}</td>
                  <td style={td}>{fdt(r.traite_le)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
const th: React.CSSProperties = { textAlign: "left", padding: "8px 10px", fontSize: 12, textTransform: "uppercase", letterSpacing: 0.4, color: "var(--muted)" };
const td: React.CSSProperties = { padding: "8px 10px", fontSize: 14, verticalAlign: "top" };
