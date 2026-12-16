import { useMutation, useQuery } from "convex/react";
import { useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api } from "../../../convex/_generated/api";
import { useApp } from "../ctx";
import { clock, plural } from "../format";
import { Avatar, Crumbs, Icon, IntentRow, LandingRow, Loading, SectionHead } from "../ui";

export function PersonPage() {
  const { login = "" } = useParams();
  const { session, viewer, toast } = useApp();
  const data = useQuery(api.web.person, { session, login });
  const write = useMutation(api.web.writeLanding);
  const [editing, setEditing] = useState<string | null>(null);
  const [line, setLine] = useState("");
  const names = useMemo(() => ({} as Record<string, string>), []);

  if (!data) return <Loading />;
  if (!data.ok) {
    return (
      <main>
        <Crumbs items={[{ label: "People" }, { label: login }]} />
        <div className="empty"><h3>Nobody called {login}</h3><p>People appear here after their first post, ask or sign-in.</p><Link className="btn sm" to="/">Back to Now</Link></div>
      </main>
    );
  }
  const now = data.at;
  const p = data.person;
  const startOfToday = new Date(new Date(now).setHours(0, 0, 0, 0)).getTime();
  const today = data.landed.filter((l) => l.landedAt >= startOfToday);
  const earlier = data.landed.filter((l) => l.landedAt < startOfToday);
  const autoCount = data.landed.filter((l) => l.auto).length;
  const landRow = (l: (typeof data.landed)[number]) => (
    <div key={l.landingId} style={{ display: "contents" }}>
      <LandingRow l={l} now={now} action={l.auto && p.isYou ? <button className="btn sm" onClick={() => { setEditing(l.landingId); setLine(l.whatExists); }}>Write the line</button> : undefined} />
      {editing === l.landingId ? (
        <div className="pull"><div className="box" style={{ flexWrap: "wrap" }}>
          <input className="field" style={{ maxWidth: 420 }} aria-label="What now exists" maxLength={120} value={line} autoFocus onChange={(e) => setLine(e.target.value)} />
          <button className="btn sm primary" disabled={!line.trim()} onClick={async () => { const r = await write({ session, landingId: l.landingId, whatExists: line }); toast(r.ok ? "Saved" : "Could not save"); setEditing(null); }}>Save</button>
          <button className="btn sm ghost" onClick={() => setEditing(null)}>Cancel</button>
        </div></div>
      ) : null}
    </div>
  );

  return (
    <main>
      <Crumbs items={[{ label: "People" }, { label: p.name }]} />
      <div className="page-h">
        <Avatar login={p.login} name={p.name} lg />
        <div style={{ flex: 1, minWidth: 0 }}>
          <h1>{p.name}</h1>
          <div className="meta-line">
            <span>{p.login}{p.isYou ? " · you" : ""}</span>
            <span>{plural(data.agents.length, "agent")} · {plural(data.repoCount, "repo")} this week</span>
          </div>
        </div>
        {!p.isYou ? <div className="acts"><Link className="btn" to={`/asks?new=1&to=${p.login}`}><Icon name="chat-round-dots" size="sm" />Ask {p.name}</Link></div> : null}
      </div>

      <section className="section" aria-labelledby="h-agents">
        <SectionHead><span id="h-agents">Agents</span></SectionHead>
        {data.agents.length === 0 ? <p className="note">No agent has reported in yet.</p> : (
          <div className="cols3" style={{ alignItems: "stretch" }}>
            {data.agents.map((a) => (
              <div className="card" key={a.agent}>
                <h3><span className={`chip agent${a.running ? " on" : ""}`}>{a.agent}</span><span className="sub">{a.running ? "running" : "idle"}</span></h3>
                <p className="note" style={{ margin: 0 }}>
                  {a.live ? plural(a.live, "live intent") : "No live intent"}{a.quiet ? `, ${a.quiet} quiet` : ""} · last event {clock(a.lastSeenAt)}
                </p>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="section" aria-labelledby="h-live">
        <SectionHead><span id="h-live">Live now</span></SectionHead>
        {data.live.length + data.quiet.length === 0 ? <div className="empty"><h3>Nothing live</h3><p>{p.isYou ? "Press P to post an intent." : `${p.name} has no live intent right now.`}</p></div> : (
          <div className="lat"><div className="person" style={{ paddingTop: 8 }}><div className="rows">
            {[...data.live, ...data.quiet].map((i) => <IntentRow key={i.intentId} i={i} now={now} viewer={viewer} names={names} />)}
          </div></div></div>
        )}
      </section>

      <section className="section" aria-labelledby="h-landed">
        <SectionHead sub={`${plural(data.landed.length, "landing")}${autoCount ? ` · ${autoCount} made automatically from merged PRs${p.isYou ? " and still need a line" : ""}` : ""}`}>
          <span id="h-landed">Landed, last 7 days</span>
        </SectionHead>
        {data.landed.length === 0 ? <div className="empty"><h3>No landings this week</h3><p>Landings appear when a PR merges or someone runs <span className="mono">lattice land</span>.</p></div> : (
          <div className="lat"><div className="person" style={{ paddingTop: 8 }}><div className="rows">
            {today.length ? <div className="grp"><span>Today</span></div> : null}
            {today.map(landRow)}
            {earlier.length ? <div className="grp"><span>Earlier</span></div> : null}
            {earlier.map(landRow)}
          </div></div></div>
        )}
      </section>
    </main>
  );
}
