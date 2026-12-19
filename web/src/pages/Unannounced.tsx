import { useMutation, useQuery } from "convex/react";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../../../convex/_generated/api";
import { ParticipationPanel } from "../ParticipationPanel";
import { useApp } from "../ctx";
import { dayHeading } from "../format";
import { Avatar, Icon, Loading, UnannRow } from "../ui";
import "./projects.css";

export function UnannouncedPage() {
  const { session, viewer, toast } = useApp();
  const data = useQuery(api.web.unannounced, { session });
  const ignore = useMutation(api.web.ignoreActivity);
  const post = useMutation(api.web.postIntent);
  const [selId, setSelId] = useState<string | null>(null);
  const [what, setWhat] = useState("");
  const [size, setSize] = useState<"S" | "M" | "L">("S");
  const [err, setErr] = useState<string | null>(null);

  const rows = data && data.ok ? data.rows : [];
  const sel = rows.find((r) => r.id === selId) ?? rows.find((r) => r.mine) ?? null;
  useEffect(() => {
    if (sel) setWhat((w) => (selId === sel.id && w ? w : sel.branch?.replace(/^[^/]+\//, "").replace(/[-_]/g, " ") ?? ""));
    // prefill once per selected branch
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sel?.id]);

  if (!data || !data.ok) return <Loading />;
  const now = data.at;
  const byAuthor = new Map<string, typeof rows>();
  for (const r of rows) {
    const k = r.owner;
    byAuthor.set(k, [...(byAuthor.get(k) ?? []), r]);
  }
  const mineCount = rows.filter((r) => r.mine).length;

  return (
    <main>
      <div className="sec-head"><h1>Coverage</h1><span className="sub">{dayHeading(now)} · Unmatched GitHub activity at least 15 minutes old, grouped by author</span></div>
      <p className="note">These are activity records, separate from landings. Work without a reported intent or GitHub event may be missing.</p>
      <p className="status">
        <span><b>{rows.length}</b> open</span>
        <span><b>{mineCount}</b> of yours</span>
        <span><b>{data.ignoredThisWeek}</b> ignored this week</span>
      </p>

      {rows.length === 0 ? (
        <div className="empty">
          <h3>No unmatched activity reported</h3>
          <p>Ignored records and recent pushes may be absent. Lattice cannot verify that every branch has been reported.</p>
        </div>
      ) : (
        <div className="lat">
          {[...byAuthor.entries()].map(([author, list]) => {
            const display = data.names[author] ?? author;
            return (
              <div className="person" key={author}>
                <div className="p-head">
                  <Avatar login={author} name={display} />
                  <span><span className="name">{display}</span> <span className="login">{author}{author === viewer ? " · you" : ""}</span></span>
                  <span className="tally">{list.length} {list.length === 1 ? "item" : "items"}</span>
                </div>
                <div className="rows">
                  {list.map((u) => (
                    <UnannRow key={u.id} u={u} now={now} name={display} selected={sel?.id === u.id} onSelect={() => u.mine && setSelId(u.id)}>
                      {u.mine ? <button className="btn sm" onClick={() => setSelId(u.id)}>Post an intent for this</button>
                        : <Link className="btn sm" to={`/asks?new=1&to=${author}`}>Ask {display}</Link>}
                      <button className="btn sm ghost" onClick={async () => { await ignore({ session, id: u.id }); toast("Ignored until its next push"); }}>Ignore</button>
                    </UnannRow>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      )}

      <div className="cols2 section" style={{ marginTop: 40 }}>
        {sel ? (
          <section className="card">
            <h3><Icon name="add-circle" />Post an intent for <span className="mono">{sel.branch}</span></h3>
            <label className="label" htmlFor="w">One line: what this branch is</label>
            <textarea className="field" id="w" style={{ minHeight: 64 }} maxLength={120} value={what} onChange={(e) => setWhat(e.target.value)} />
            <div className="counter-n">{what.length} / 120</div>
            <span className="label" style={{ marginTop: 8 }}>Size</span>
            <div className="sizepick" role="group" aria-label="Size">
              {(["S", "M", "L"] as const).map((s) => <button key={s} aria-pressed={size === s} onClick={() => setSize(s)}>{s}</button>)}
            </div>
            {err ? <p className="errline" role="alert">{err}</p> : null}
            <div className="btnrow" style={{ marginTop: 18 }}>
              <button className="btn primary" disabled={!what.trim()} onClick={async () => {
                setErr(null);
                const r = await post({ session, repo: sel.repo, what, size, branch: sel.branch, activityId: sel.id });
                if (!r.ok) setErr("Could not post that intent.");
                else toast(`Posted ${r.intentId ?? "intent"}`);
              }}>Post intent</button>
              <span className="note">links the branch; it leaves this list</span>
            </div>
          </section>
        ) : null}
        <section className="card">
          <h3><Icon name="eye-closed" />What "Ignore" does</h3>
          <p className="note" style={{ margin: "0 0 12px" }}>Hides this branch for everyone until it gets a new push. Use it for experiments and throwaway branches.</p>
          <p className="note" style={{ margin: 0 }}>From a terminal, posting an intent on the branch clears it the same way: <span className="mono nowrap">lattice post "…" --branch &lt;name&gt;</span></p>
        </section>
      </div>

      {data.participation && (
        <div className="section">
          <ParticipationPanel data={data.participation} />
        </div>
      )}
    </main>
  );
}
