import { useMutation, useQuery } from "convex/react";
import { useState } from "react";
import { api } from "../../../convex/_generated/api";
import { useApp } from "../ctx";
import { agoLong } from "../format";
import { Icon, Loading } from "../ui";
import "./signins.css";

interface Target {
  id: string;
  machine: string;
  ref: string;
}

export function SignInsPage() {
  const { session, viewer, org, toast } = useApp();
  const data = useQuery(api.machineSignIns.list, { session });
  const revoke = useMutation(api.machineSignIns.revoke);
  const [confirming, setConfirming] = useState<Target | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  if (data === undefined) return <Loading />;
  if (!data.ok) return <div className="loading">Sign in again to see your machines.</div>;

  const now = Date.now();
  const doRevoke = async () => {
    if (!confirming || busy) return;
    setBusy(true);
    setErr(null);
    const r = await revoke({ session, signInId: confirming.id, confirm: true }).catch(() => null);
    setBusy(false);
    if (!r) { setErr("Could not sign that machine out. Try again."); return; }
    if (!r.ok && r.error !== "not_found") { setErr("Could not sign that machine out. Try again."); return; }
    toast(r.ok ? `Signed out ${confirming.machine}` : "That machine was already signed out");
    setConfirming(null);
  };

  return (
    <main className="signins">
      <div className="sec-head">
        <h1>Your sign-ins</h1>
        <span className="sub">Machines signed in as <b>{data.account}</b> in {org}</span>
      </div>
      <p className="si-lede">
        Each machine keeps its own sign-in. Signing one out cuts it off right away and leaves your other machines alone.
      </p>
      {data.signIns.length === 0 ? (
        <p className="si-empty">No machines are signed in as {viewer}.</p>
      ) : (
        <ul className="si-list" aria-label="Machine sign-ins">
          {data.signIns.map((s) => {
            const open = confirming?.id === s.id;
            return (
              <li key={s.id} className="si-row" data-open={open || undefined}>
                <div className="si-main">
                  <span className="si-ic"><Icon name="login-3" /></span>
                  <div className="si-text">
                    <div className="si-name">
                      {s.machine}
                      <span className="si-ref mono" title="Tells machines with the same name apart">#{s.ref}</span>
                    </div>
                    <div className="si-meta">
                      Last active {agoLong(s.lastUsedAt, now)} · signed in {agoLong(s.createdAt, now)}
                    </div>
                  </div>
                  {!open && (
                    <button className="btn" onClick={() => { setErr(null); setConfirming({ id: s.id, machine: s.machine, ref: s.ref }); }}
                      aria-label={`Sign out ${s.machine} #${s.ref}`}>
                      Sign out
                    </button>
                  )}
                </div>
                {open && (
                  <div className="si-confirm" role="group" aria-label={`Confirm sign out of ${s.machine}`}>
                    <p>
                      Sign out <b>{s.machine}</b> <span className="mono">#{s.ref}</span> ({s.account})?
                      It stops working immediately and has to sign in again.
                    </p>
                    {err ? <p className="errline" role="alert">{err}</p> : null}
                    <div className="btnrow">
                      <button className="btn danger" disabled={busy} onClick={() => void doRevoke()} autoFocus>Sign out this machine</button>
                      <button className="btn ghost" disabled={busy} onClick={() => setConfirming(null)}>Keep signed in</button>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </main>
  );
}
