import { useQuery } from "convex/react";
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../../../convex/_generated/api";
import { AnswerBar, AskRefs, whoLine } from "../AskParts";
import { useApp } from "../ctx";
import { age, agoLong, copyText, dayHeading, plural, quietCopy } from "../format";
import { ignoreShortcut } from "../keyboard";
import { Avatar, CmdCopy, Icon, Loading, Node, type IntentV, type LandingV, type NowData } from "../ui";
import { groupLandings } from "../workspace";
import "./now.css";

type Names = Record<string, string>;

function Requests({ data, names }: { data: NowData; names: Names }) {
  const { viewer } = useApp();
  const { asksForYou, asksWaiting, at } = data;
  const intents = new Map(data.people.flatMap(p => [...p.live, ...p.quiet]).map(i => [i.intentId, i]));
  const requests = [...asksForYou].sort((a, b) =>
    Number(a.to === "@all" && a.viewerCan === "answer") - Number(b.to === "@all" && b.viewerCan === "answer")
  );
  return (
    <aside className="requests" aria-labelledby="h-requests">
      <div className="work-heading">
        <h2 id="h-requests">For you</h2><span>{asksForYou.length}</span>
        <Link className="work-action" to="/asks">All asks <Icon name="alt-arrow-right" size="sm" /></Link>
      </div>
      {asksForYou.length === 0 && <p className="work-note">No asks waiting for your reply.</p>}
      {requests.slice(0, 3).map(a => {
        const counter = a.viewerCan === "settle";
        const login = counter ? a.repliedBy?.split("/")[0] : a.fromLogin;
        const related = a.ref && intents.get(a.ref);
        return (
          <article className="request" key={a.askId} aria-label={`Ask ${a.askId}`}>
            <div className="request-from">
              {login && <Avatar login={login} name={names[login]} />}
              <span><strong>{login ? names[login] ?? login : "Someone"}</strong>
                {counter ? " countered" : ` · ${a.fromAgent}${a.to === "@all" ? " to @all" : ""}`}
              </span>
              <time title={dayHeading(a.updatedAt)}>{age(a.updatedAt, at)}</time>
            </div>
            <p>{a.text}</p>
            {counter && <blockquote>{a.counterText}</blockquote>}
            {related ? (
              <Link className="request-ref" to={`/i/${related.intentId}`}>
                <Icon name="link-round-angle" size="sm" />{related.repo} · {related.what}
              </Link>
            ) : <AskRefs a={a} />}
            <AnswerBar a={a} />
          </article>
        );
      })}
      {asksForYou.length > 3 && <Link className="work-note lnk" to="/asks?filter=you">View all {asksForYou.length} asks for you</Link>}
      <div className="request-tools">
        <Link to="/asks?new=1"><Icon name="chat-round-dots" size="sm" /> New ask <kbd>A</kbd></Link>
        {asksForYou.length > 0 && <span>Replies never approve merges.</span>}
      </div>
      {asksWaiting.length > 0 && (
        <details className="waiting">
          <summary>Waiting on others · {asksWaiting.length}</summary>
          {asksWaiting.map(a => (
            <Link key={a.askId} className="work-note" to={`/asks?id=${a.askId}`}>
              {a.text}<small>{whoLine(a, viewer, names)} · {agoLong(a.updatedAt, at)}</small>
            </Link>
          ))}
        </details>
      )}
    </aside>
  );
}

function WorkItem({ i, now, names, pull }: { i: IntentV; now: number; names: Names; pull?: LandingV }) {
  const { toast } = useApp();
  return (
    <>
      <Link className="work-row" to={`/i/${i.intentId}`} data-row>
        <Node kind={i.state === "quiet" ? "quiet" : "live"} />
        <span className="work-title">{i.what}
          <small>{i.repo} · {i.agent}
            {i.overlaps.length > 0 && <span className="work-conflict"> · {plural(i.overlaps.length, "overlap")}</span>}
            {i.state === "quiet" && ` · ${quietCopy(i.touchedAt, i.expiresAt, now)}`}
          </small>
        </span>
        <Owner login={i.login} names={names} />
        <time title={`Last touched ${dayHeading(i.touchedAt)}`}>{age(i.touchedAt, now)}</time>
      </Link>
      {pull && (
        <div className="work-pull">
          <a href={pull.prUrl} target="_blank" rel="noreferrer">{pull.login} landed {pull.prRef} · {pull.whatExists}</a>
          <button className="btn sm" onClick={async () => toast((await copyText("git pull --rebase origin main")) ? "Copied git pull --rebase origin main" : "Copy failed")}>Copy pull command</button>
        </div>
      )}
    </>
  );
}

function Owner({ login, names }: { login: string; names: Names }) {
  return <span className="work-owner" title={login}><Avatar login={login} name={names[login]} />{names[login] ?? login}</span>;
}

function Landings({ rows, data, names }: { rows: LandingV[]; data: NowData; names: Names }) {
  const refs = new Set([...data.asksForYou, ...data.asksWaiting].flatMap(a => a.ref ? [a.ref] : []));
  const render = (l: LandingV) => (
    <a className="work-row landed" key={l.landingId} href={l.prUrl} target="_blank" rel="noreferrer">
      <Node kind="landed" />
      <span className="work-title">{l.whatExists}
        <small>{l.prRef} · {l.agent} · {l.auto ? "Auto from merge" : "Reported landing"} <Icon name="square-share-line" size="sm" /></small>
      </span>
      <Owner login={l.login} names={names} />
      <time title={dayHeading(l.landedAt)}>{age(l.landedAt, data.at)}</time>
    </a>
  );
  return (
    <section aria-labelledby="h-landed">
      <div className="work-heading"><h2 id="h-landed">Landed</h2><span>{rows.length} · Last 24 hours</span></div>
      {rows.length === 0 && <p className="work-note">No landings reported in this view.</p>}
      {groupLandings(rows, refs).map(group => {
        const first = group[0];
        if (group.length === 1) return render(first);
        return (
          <details className="rollout" key={first.landingId}>
            <summary className="work-row">
              <Icon name="alt-arrow-right" />
              <span className="work-title">{first.whatExists}<small>{group.length} repositories · Individual merges</small></span>
              <Owner login={first.login} names={names} />
              <time title={dayHeading(first.landedAt)}>{age(first.landedAt, data.at)}</time>
            </summary>
            {group.map(render)}
          </details>
        );
      })}
    </section>
  );
}

export function NowPage() {
  const { session, viewer, org, toast } = useApp();
  const data = useQuery(api.web.now, { session });
  const [owner, setOwner] = useState("");
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (ignoreShortcut(e) || e.metaKey || e.ctrlKey || !["j", "k"].includes(e.key)) return;
      const rows = Array.from(list.current?.querySelectorAll<HTMLAnchorElement>("a[data-row]") ?? []);
      const index = rows.findIndex(row => row === document.activeElement);
      rows[Math.max(0, Math.min(rows.length - 1, index + (e.key === "j" ? 1 : -1)))]?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  if (data === undefined) return <Loading />;
  if (!data.ok) return <p role="alert">Your session ended. Reload to sign in again.</p>;
  const names = Object.fromEntries(data.people.map(p => [p.login, p.name]));
  const people = data.people.filter(p => !owner || p.login === owner);
  const recent = (a: IntentV, b: IntentV) => b.touchedAt - a.touchedAt;
  const live = people.flatMap(p => p.live).sort(recent);
  const quiet = people.flatMap(p => p.quiet).sort(recent);
  const unmatched = data.counts.unannounced;
  return (
    <main className="workspace">
      <Requests data={data} names={names} />
      <div className="work-list" ref={list}>
        <section aria-labelledby="h-work">
          <div className="work-heading">
            <h1 id="h-work">Active work</h1><span>{live.length}</span>
            <select name="owner" aria-label="Filter work by owner" value={owner} onChange={e => setOwner(e.target.value)}>
              <option value="">Everyone</option>
              <option value={viewer}>Mine</option>
              {data.people.filter(p => p.login !== viewer).map(p => <option key={p.login} value={p.login}>{p.name}</option>)}
              {owner && owner !== viewer && !names[owner] && <option value={owner}>{owner}</option>}
            </select>
          </div>
          {live.length === 0 && <p className="work-note">{owner ? "No live intents for this person." : "No live intents received."} Work may still be underway.</p>}
          {live.map(i => <WorkItem key={i.intentId} i={i} names={names} now={data.at} pull={data.pulls[i.intentId]} />)}
        </section>
        <Link className="coverage-line" to="/unannounced">
          <Node kind="unann" />
          <span><strong>{unmatched ? plural(unmatched, "unmatched activity record") : "No unmatched activity reported"}</strong>
            {" · "}Team coverage unverified{data.lastEventAt && ` · Last event ${agoLong(data.lastEventAt, data.at)}`}
          </span>
          <Icon name="alt-arrow-right" size="sm" />
        </Link>
        {quiet.length > 0 && (
          <section aria-labelledby="h-quiet">
            <div className="work-heading"><h2 id="h-quiet">Quiet</h2><span>{quiet.length} · No recent update</span></div>
            {quiet.map(i => <WorkItem key={i.intentId} i={i} names={names} now={data.at} />)}
          </section>
        )}
        <Landings rows={people.flatMap(p => p.landed)} data={data} names={names} />
        {data.empty && (
          <section className="work-note stack">
            <Link className="lnk" to="/knowledge/guides">Start with your team’s guides</Link>
            <details>
              <summary>Set up Lattice in your checkout</summary>
              {[`claude plugin install lattice@${org}`, "lattice login", "lattice init"].map(cmd =>
                <CmdCopy key={cmd} text={cmd} onCopied={ok => toast(ok ? "Copied" : "Copy failed")} />)}
              <p>Codex users run <code>/hooks</code> once to trust the Lattice hooks.</p>
            </details>
          </section>
        )}
        <div className="work-footer">
          <Link to="/text"><Icon name="code-square" size="sm" /> As text</Link>
          <span>As of {dayHeading(data.at)}</span>
          <div className="keys"><span><kbd>J</kbd><kbd>K</kbd> move</span><span><kbd>↵</kbd> open</span><span><kbd>/</kbd> search</span></div>
        </div>
      </div>
    </main>
  );
}
