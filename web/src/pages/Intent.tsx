import { useMutation, useQuery } from "convex/react";
import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api } from "../../../convex/_generated/api";
import { ProjectGuide } from "../ProjectGuide";
import { useApp } from "../ctx";
import { age, clock, copyText, when } from "../format";
import { Crumbs, Icon, Kbd, Loading, Node } from "../ui";

export function IntentPage() {
  const { id = "" } = useParams();
  const { session, viewer, toast } = useApp();
  const data = useQuery(api.web.intent, { session, intentId: id });
  const refine = useMutation(api.web.postIntent);
  const drop = useMutation(api.web.dropIntent);
  const ack = useMutation(api.web.ackOverlap);
  const nav = useNavigate();
  const [what, setWhat] = useState("");
  const [size, setSize] = useState<"S" | "M" | "L">("M");
  const [dropping, setDropping] = useState(false);

  const loaded = data && data.ok ? data.intent : null;
  useEffect(() => {
    if (loaded) { setWhat(loaded.what); setSize(loaded.size); }
    // reset only when navigating to another intent
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded?.intentId]);

  if (!data) return <Loading />;
  if (!data.ok) {
    return (
      <main>
        <Crumbs items={[{ to: "/", label: "Now" }, { label: id }]} />
        <div className="empty"><h3>No intent {id}</h3><p>It may have expired and been cleared, or the id is mistyped.</p><Link className="btn sm" to="/">Back to Now</Link></div>
      </main>
    );
  }
  const { intent: i, landedSince, history, landing } = data;
  const now = data.at;
  const mine = i.login === viewer;
  const active = i.state === "live" || i.state === "quiet";
  const open = i.overlaps.filter((o) => !o.acked);
  const done = i.overlaps.filter((o) => o.acked);
  const agentText = [
    `${i.intentId} ${i.agent}  ${i.repo}`,
    `  ${i.what.charAt(0).toLowerCase()}${i.what.slice(1)}`,
    `  (${i.size}, ${age(i.createdAt, now)})`,
    ...i.overlaps.map((o) => `  !overlap ${o.otherIntentId}:\n    ${o.detail}`),
  ].join("\n");

  return (
    <main>
      <Crumbs items={[{ to: "/", label: "Now" }, { to: `/people/${i.login}`, label: i.login }, { label: <span className="mono">{i.intentId}</span> }]} />
      <div className="page-h">
        <Node kind={i.state === "live" ? "live" : i.state === "quiet" ? "quiet" : "landed"} />
        <div style={{ minWidth: 0, flex: 1 }}>
          <h1>{i.what}</h1>
          <div className="meta-line">
            <span>{i.login}/{i.agent}</span>
            <Link className="mono" to={`/repos/${i.repo}`}>{i.repo}</Link>
            {i.branch ? <span className="mono">{i.branch}</span> : null}
            <span>{i.state === "live" ? `live for ${age(i.createdAt, now)}` : i.state}</span>
            <span>size {i.size}</span>
          </div>
        </div>
        <div className="acts">
          <button className="btn" onClick={async () => toast((await copyText(i.intentId)) ? `Copied ${i.intentId}` : "Copy failed")}>Copy id</button>
          {mine && active ? (
            dropping ? (
              <button className="btn" onClick={async () => { await drop({ session, intentId: i.intentId }); toast(`Dropped ${i.intentId}`); nav("/"); }}>Confirm drop</button>
            ) : <button className="btn" onClick={() => setDropping(true)}>Drop<Kbd k="D" /></button>
          ) : null}
        </div>
      </div>

      <ProjectGuide repo={i.repo} />
      <div className="grid2">
        <div className="stack">
          {open.map((o) => (
            <section className="callout" key={o.key} aria-labelledby={`ov-${o.otherIntentId}`}>
              <div className="h" id={`ov-${o.otherIntentId}`}>{o.otherLogin === viewer ? "You are" : `${o.otherLogin}'s ${o.otherAgent} is`} in the same {o.reason === "file" ? "file" : o.reason}</div>
              <p>Both intents touch <span className="mono">{o.detail}</span>. Nothing is locked: read their line, then talk or carry on. Each side is told once.</p>
              <Link className="mini" to={`/i/${o.otherIntentId}`} style={{ marginBottom: 16 }}>
                <Node kind="live" />
                <span><span className="w">{o.otherWhat}</span><br /><span className="m">{o.otherLogin}/{o.otherAgent} · <span className="mono">{o.otherIntentId}</span></span></span>
                <Icon name="alt-arrow-right" />
              </Link>
              <div className="btnrow">
                <button className="btn" onClick={async () => { await ack({ session, overlapKey: o.key }); toast("Marked as talked"); }}>We talked, carry on<Kbd k="T" /></button>
                {o.otherLogin !== viewer ? <Link className="btn" to={`/asks?new=1&to=${o.otherLogin}`}>Ask {o.otherLogin}<Kbd k="A" /></Link> : null}
                <span className="note">Seen {clock(o.firstSeenAt)} · {o.otherLogin} was told at the same time</span>
              </div>
            </section>
          ))}
          {done.map((o) => (
            <section className="card" key={o.key}>
              <p className="note" style={{ margin: 0 }}><span className="ack"><Icon name="check-circle" size="sm" />Talked it through</span> · overlap with <Link className="mono" to={`/i/${o.otherIntentId}`}>{o.otherIntentId}</Link> on <span className="mono">{o.detail}</span> is acknowledged. A new shared file would reopen it.</p>
            </section>
          ))}

          {landedSince.length > 0 ? (
            <section className="card">
              <h3><Icon name="git-merge" />Landed in this repo since this started</h3>
              {landedSince.map((l) => (
                <div className="mini" key={l.landingId}>
                  <Node kind="landed" />
                  <span><span className="w">{l.whatExists}</span><br /><span className="m">{l.login}/{l.agent} · <span className="mono">{l.prRef}</span> · merged {when(l.landedAt, now)}</span></span>
                  {mine ? <button className="btn sm" onClick={async () => toast((await copyText("git pull --rebase origin main")) ? "Copied git pull --rebase origin main" : "Copy failed")}>Pull it in<Kbd k="L" /></button> : <span />}
                </div>
              ))}
              <p className="caption">"Pull it in" copies <span className="mono">git pull --rebase origin main</span> to your clipboard; Lattice never runs git for you.</p>
            </section>
          ) : null}

          <section className="card">
            <h3><Icon name="document-text" />Touched files <span className="sub">from commits and pushes on this branch</span></h3>
            {i.files.length === 0 ? <p className="note" style={{ margin: 0 }}>No files reported yet. Commits and pushes add them.</p> : (
              <ul className="files">
                {i.files.map((f) => {
                  const hit = i.overlaps.find((o) => o.detail === f);
                  return (
                    <li key={f} className={hit ? "hit" : undefined}>
                      <Icon name={hit ? "link-round-angle" : "document"} size="sm" />{f}
                      {hit ? <Link className="also" to={`/i/${hit.otherIntentId}`}>also {hit.otherIntentId}</Link> : null}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          <section className="card">
            <h3><Icon name="history" />History</h3>
            <ol className="timeline">
              {history.map((h, n) => (
                <li key={n} className={h.kind === "posted" ? "live" : h.kind === "overlap" ? "warn" : undefined}><time>{when(h.at, now)}</time>{h.text}</li>
              ))}
              {landing ? <li><time>{when(landing.landedAt, now)}</time>Landed as <span className="mono">{landing.prRef}</span></li> : null}
            </ol>
          </section>
        </div>

        <aside className="stack">
          <section className="card">
            <h3>Details</h3>
            <dl className="kv">
              <dt>Intent</dt><dd className="mono">{i.intentId}</dd>
              <dt>Actor</dt><dd className="mono">{i.actor}</dd>
              <dt>Repo</dt><dd className="mono">{i.repo}</dd>
              {i.branch ? <><dt>Branch</dt><dd className="mono">{i.branch}</dd></> : null}
              <dt>Areas</dt><dd>{i.areas.length ? i.areas.join(", ") : "none"}</dd>
              <dt>Pull request</dt><dd>{i.prUrl ? <a className="lnk" href={i.prUrl} target="_blank" rel="noreferrer">{i.prUrl.replace("https://github.com/", "")}</a> : "none yet; links when one opens on this branch"}</dd>
              <dt>Source</dt><dd>{i.source}</dd>
              {active ? <><dt>{i.state === "quiet" ? "Expires" : "Quiet from"}</dt><dd>{new Date(i.state === "quiet" ? i.expiresAt : i.quietAt).toLocaleString("en-GB", { weekday: "short", hour: "2-digit", minute: "2-digit" })} {i.state === "quiet" ? "unless touched" : "if untouched; expires a day later"}</dd></> : null}
            </dl>
          </section>
          {mine && active ? (
            <section className="card" id="refine">
              <h3><Icon name="pen" />Refine</h3>
              <label className="label" htmlFor="w">One line: what you're doing</label>
              <input className="field" id="w" maxLength={120} value={what} onChange={(e) => setWhat(e.target.value)} />
              <div className="counter-n">{what.length} / 120</div>
              <span className="label" style={{ marginTop: 12 }}>Size: S hours · M a day or two · L longer</span>
              <div className="sizepick" role="group" aria-label="Size">
                {(["S", "M", "L"] as const).map((s) => <button key={s} aria-pressed={size === s} onClick={() => setSize(s)}>{s}</button>)}
              </div>
              <div className="btnrow" style={{ marginTop: 18 }}>
                <button className="btn primary" disabled={!what.trim()} onClick={async () => {
                  const r = await refine({ session, repo: i.repo, what, size, intentId: i.intentId });
                  toast(r.ok ? "Saved" : "Could not save");
                }}>Save<Kbd k="⌘↵" /></button>
                <span className="note">or <span className="mono">lattice post</span></span>
              </div>
            </section>
          ) : null}
          <section className="card">
            <h3><Icon name="code-square" />What agents see</h3>
            <div className="textview scroll" tabIndex={0} style={{ fontSize: 12 }}>{agentText}</div>
            <p className="caption">Wrapped here for the panel; agents get it as one plain-text line.</p>
          </section>
        </aside>
      </div>
    </main>
  );
}
