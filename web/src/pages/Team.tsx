// Who has what, what happens in one repository, questions, unlinked branches
// and the full record. All of them read the same actions agents use.
import { useEffect, useState } from "react";
import { Link, useLocation, useParams, useSearchParams } from "react-router-dom";
import { Agent, ago, count, day, Do, Empty, Face, Fold, Form, Missing, pageUrl, Stage, Waiting, type ItemView } from "../bits";
import { WordsAnswer, yesOrNo } from "../Answer";
import { told, useApp, useNamed, useWho, useWhose } from "../ctx";
import { useAct, useBusy, useRead, useSteady, useTitle } from "../ops";
import { Icon } from "../ui";
import { MAX_ASK_LENGTH } from "../../../convex/lib/constants";
import { CutOff, linked, Words } from "../AskText";
import { groupLog, groupSent, isOpen, plain, toggled, type LogEntry } from "../groups";
import { ItemPick, Look, More, NoMatch, Pick, useFewItems, useLook, useParts, useShown } from "../lists";
import { NextLine } from "./Stack";

interface Branch { id: string; repo: string; branch?: string; pr?: string; by: string; at: number; shots?: boolean }
const Failed = ({ say }: { say?: string }) => <Empty title="This list could not be shown"><p>{say}</p></Empty>;

/** Assignments as rows, in the order of the team's list. */
export function WorkRows({ items, now, people = true }: { items: ItemView[]; now: number; people?: boolean }) {
  const { viewer } = useApp(), who = useWho();
  return <ul className={`wrows${people ? "" : " solo"}`}>{items.map((i) => (
    <li key={i.id}><Link to={`/a/${i.id}`}>
      <span className="rank">{i.n ?? ""}</span>
      <span className="wmain"><b>{i.title}</b><span className="where"><Stage state={i.state} />{i.repo ? <span className="mono">{i.repo}</span> : null}</span></span>
      <span className="next"><NextLine i={i} viewer={viewer} /></span>
      <span className="whom">{people ? <span className="owner"><Face login={i.owner} /><span>{i.owner ? who(i.owner) : "Free"}</span></span> : null}<Agent i={i} now={now} /></span>
    </Link></li>))}</ul>;
}
interface Finished { id: string; title: string; summary?: string; by?: string; owner?: string; proof?: string | { kind: string }; ref?: string; at?: number; doneAt?: number; repo?: string; /** What was asked for and never shown. */ gaps?: string[] }
function DoneRows({ items, now, people, repo }: { items: Finished[]; now: number; people?: boolean; repo?: boolean }) {
  const who = useWho();
  return <ul className="held donel">{items.map((i) => { const at = i.at ?? i.doneAt, proof = typeof i.proof === "string" ? i.proof : i.proof?.kind; return <li key={i.id}><Link to={`/a/${i.id}`}><b>{i.title}</b>{i.summary && i.summary !== i.title ? <span className="came">{i.summary}</span> : null}<span>{people ? `${who(i.by ?? i.owner)} · ` : ""}{repo && i.repo ? <><span className="mono">{i.repo}</span> · </> : null}{proof === "merged" ? `merged${i.ref ? ` in ${i.ref}` : ""}` : "no proof yet"}{i.gaps?.length ? <>, <span className="warnish">{i.gaps.length === 1 ? "one gap" : `${i.gaps.length} gaps`}</span></> : null}{at ? ` · ${ago(at, now)}` : ""}</span></Link></li>; })}</ul>;
}
/** A section of a page that goes on where the page itself stopped. */
interface Section { rows: unknown[]; total: number; next?: string }
function WorkSection({ first, args, now, people }: { first: Section; args: Record<string, unknown>; now: number; people?: boolean }) {
  const p = useParts<ItemView>("stack.list", args, (r) => r.items as ItemView[], { first: { ok: true, items: first.rows, total: first.total, next: first.next } });
  return <><WorkRows items={p.rows} now={now} people={people} /><More p={p} one="assignment" /></>;
}
function DoneSection({ first, ever, args, now, people }: { first: Section; ever: number; args: Record<string, string>; now: number; people?: boolean }) {
  const p = useParts<Finished>("done.list", { ...args, days: 14 }, (r) => r.items as Finished[], { first: { ok: true, items: first.rows, total: first.total, next: first.next } });
  const all = ever > first.total ? <Link className="lnk small" to={`/done?${new URLSearchParams(args.login ? { by: args.login } : args)}`}>All {ever} finished</Link> : null;
  return <section className="vsec"><h2>Finished in the last two weeks{" "}<span className="n">{first.total || ""}</span></h2>{p.rows.length ? <DoneRows items={p.rows} now={now} people={people} /> : <p className="calm">Nothing reported.</p>}<More p={p} one="assignment" />{all}</section>;
}

/** Pushed work that no assignment explains yet. Linking it takes one choice. */
function BranchRows({ rows, now, people = true }: { rows: Branch[]; now: number; people?: boolean }) {
  const who = useWho(), act = useAct(), { openNew } = useApp(), few = useFewItems();
  return <ul className="loose-l">{rows.map((b) => {
    const name = b.branch ?? b.pr ?? "branch";
    return (
      <li key={b.id}>
        <span><b className="mono" title={name}>{name}</b><span className="quiet">{people ? `${who(b.by)} · ` : ""}<span className="mono">{b.repo}</span> · seen {ago(b.at, now)}</span></span>
        {few ? <ItemPick label={`Assignment for ${name}`} empty="Link it to…" repo={b.repo} few={few} also={[["new", "A new assignment"]]} onPick={(v) => {
          if (v === "new") openNew?.({ repo: b.repo, title: b.branch?.replace(/^[^/]+\//, "").replace(/[-_]/g, " ") });
          else if (v) void act("branch.match", { id: b.id, item: v });
        }} /> : <span className="field wait" aria-hidden="true" />}
        <Do op="branch.hide" args={{ id: b.id }} kind="ghost">Hide</Do>
      </li>
    );
  })}</ul>;
}
function BranchSection({ first, args, now, people }: { first: Section; args: Record<string, string>; now: number; people?: boolean }) {
  const p = useParts<Branch>("branch.list", args, (r) => r.branches as Branch[], { first: { ok: true, branches: first.rows, total: first.total, next: first.next } });
  return <><BranchRows rows={p.rows} now={now} people={people} /><More p={p} one="branch" many="branches" /></>;
}

export function LoosePage() {
  const [params, setParams] = useSearchParams(), by = params.get("by") ?? "", look = useLook(), { names = {} } = useApp(), who = useWho(), now = Date.now();
  const args = { ...(look.q ? { q: look.q } : {}), ...(by ? { login: by } : {}) }, p = useParts<Branch>("branch.list", { ...args, shots: "without" }, (r) => r.branches as Branch[]);
  const r = p.first as { ok: boolean; say?: string; all: number; shots: number } | undefined, filtered = !!(look.q || by);
  useTitle("Unlinked branches");
  return (
    <main className="wide even">
      <div className="phead"><h1>Unlinked branches{r?.ok && r.all ? <>{" "}<span className="n">{r.all}</span></> : null}</h1><p>GitHub saw these pushes, but no assignment explains them. Link one, and its progress shows on the list.</p></div>
      {(r?.ok && r.all > 8) || filtered || look.text ? <div className="tools"><Look look={look} label="Search branches" /><Pick label="Whose" value={by} options={[["", "Everyone"], ...Object.keys(names).map((l): [string, string] => [l, who(l)])]} onPick={(v) => setParams((o) => { if (v) o.set("by", v); else o.delete("by"); return o; }, { replace: true })} /></div> : null}
      {!r ? <Waiting rows={3} /> : !r.ok ? <Failed say={r.say} /> : !r.all ? filtered ? <NoMatch q={look.q || who(by)} onClear={() => { look.set(""); setParams({}, { replace: true }); }} /> : <Empty title="Every branch is explained"><p>New ones appear here 15 minutes after their first push.</p></Empty>
        : <>{p.rows.length ? <BranchRows rows={p.rows} now={now} /> : null}<More p={p} one="branch" many="branches" />{r.shots ? <Fold key={look.q} title="Screenshot branches" side={r.shots} open={!!look.q}><Shots args={args} now={now} /></Fold> : null}</>}
      <p className="lfoot">Hide takes a branch away for everyone until its next push. Work that was never pushed, or in a repository GitHub does not report, cannot appear here.</p>
    </main>
  );
}
/** Branches that only carry pictures for a pull request: each still there to link or hide, by repository. */
function Shots({ args, now }: { args: Record<string, unknown>; now: number }) {
  const p = useParts<Branch>("branch.list", { ...args, shots: "only" }, (r) => r.branches as Branch[]), repos = [...new Set(p.rows.map((b) => b.repo))];
  if (!p.first) return <Waiting rows={2} />;
  return <>{repos.map((x) => { const own = p.rows.filter((b) => b.repo === x); return <section key={x}><h3 className="mono">{x} <span className="n">{own.length}</span></h3><BranchRows rows={own} now={now} /></section>; })}<More p={p} one="branch" many="branches" /></>;
}

interface Person { at: number; login: string; name: string; you: boolean; agents: Array<{ agent: string; seenAt: number }>; items: ItemView[]; helping: ItemView[]; done: ItemView[]; branches: Branch[]; totals: Record<"items" | "helping" | "done" | "everDone" | "branches", number>; next: Partial<Record<"items" | "helping" | "done" | "branches", string>> }
export function PersonPage() {
  const { login = "" } = useParams(), r = useSteady(useRead<Person>("people.show", { login })), who = useWho();
  useTitle(r?.ok ? who(r.login, false) : "Person");
  if (!r) return <main className="wide even"><Waiting /></main>;
  if (!r.ok) return <Missing r={r} what="person" />;
  const name = who(r.login, false);
  return (
    <main className="wide even">
      <div className="phead row-h"><div className="pface"><Face login={r.login} size="lg" /><div><h1>{name}{r.you ? <span className="quiet"> (you)</span> : null}</h1>
        <p>{r.agents.length ? r.agents.map((a) => `${a.agent}, last seen ${ago(a.seenAt, r.at)}`).join(" · ") : "No agent has reported yet"}</p></div></div>
        {r.you ? null : <Link className="btn" to={`/asks?new=1&to=${r.login}`}><Icon name="chat-round-line" size="sm" />Ask {name}</Link>}</div>
      <section className="vsec"><h2>Responsible for{" "}<span className="n">{r.totals.items}</span></h2>{r.items.length ? <WorkSection key={login} first={{ rows: r.items, total: r.totals.items, next: r.next.items }} args={{ login: r.login }} now={r.at} people={false} /> : <p className="calm">Nothing right now.</p>}</section>
      {r.helping.length ? <section className="vsec"><h2>Helping with</h2><WorkSection key={login} first={{ rows: r.helping, total: r.totals.helping, next: r.next.helping }} args={{ helper: r.login }} now={r.at} /></section> : null}
      {r.branches.length ? <section className="vsec"><h2>Unlinked branches{" "}<span className="n">{r.totals.branches}</span></h2><BranchSection key={login} first={{ rows: r.branches, total: r.totals.branches, next: r.next.branches }} args={{ login: r.login }} now={r.at} people={false} /></section> : null}
      <DoneSection key={login} first={{ rows: r.done, total: r.totals.done, next: r.next.done }} ever={r.totals.everDone} args={{ login: r.login }} now={r.at} />
    </main>
  );
}

interface Repo { at: number; repo: string; items: ItemView[]; done: ItemView[]; branches: Branch[]; changing: Array<{ path: string; id: string; title: string; n: number | null }>; projects: Array<{ id: string; name: string }>; pages: number; main?: string; totals: Record<"items" | "done" | "everDone" | "branches", number>; next: Partial<Record<"items" | "done" | "branches", string>> }
export function RepoPage() {
  const { repo = "" } = useParams(), { org } = useApp(), r = useSteady(useRead<Repo>("repo.show", { repo })), [changing, rest] = useShown(r?.ok ? r.changing : [], 10);
  useTitle(repo);
  if (!r) return <main className="wide even"><Waiting /></main>;
  if (!r.ok) return <Missing r={r} what="repository" />;
  return (
    <main className="wide even">
      <div className="phead row-h"><div><h1 className="mono">{r.repo}</h1><p className="links">{r.projects.map((p) => <Link key={p.id} className="lnk" to={`/projects/${p.id}`}>{p.name}</Link>)}{r.pages ? <Link className="lnk" to="/knowledge/map">{count(r.pages, "page")}</Link> : null}<Link className="lnk" to={`/safeguards/repos/${r.repo}`}>Safeguards</Link></p></div>
        <div className="btnrow">{r.main ? <Link className="btn" to={pageUrl(r.main)}><Icon name="notebook" size="sm" />How it works</Link> : null}<a className="btn ghost" href={`https://github.com/${org}/${r.repo}`} target="_blank" rel="noreferrer">GitHub<Icon name="square-share-line" size="sm" /></a></div></div>
      <section className="vsec"><h2>Open work{" "}<span className="n">{r.totals.items}</span></h2>{r.items.length ? <WorkSection key={repo} first={{ rows: r.items, total: r.totals.items, next: r.next.items }} args={{ repo: r.repo }} now={r.at} /> : <p className="calm">Nothing is planned here.</p>}</section>
      {r.changing.length ? <section className="vsec"><h2>Files being changed{" "}<span className="n">{r.changing.length}</span></h2><ul className="held">{changing.map((f) => <li key={f.path + f.id}><Link to={`/a/${f.id}`}><b className="mono">{f.path}</b><span>{f.n ? `#${f.n} ` : ""}{f.title}</span></Link></li>)}</ul>{rest}</section> : null}
      {r.branches.length ? <section className="vsec"><h2>Unlinked branches{" "}<span className="n">{r.totals.branches}</span></h2><BranchSection key={repo} first={{ rows: r.branches, total: r.totals.branches, next: r.next.branches }} args={{ repo: r.repo }} now={r.at} /></section> : null}
      <DoneSection key={repo} first={{ rows: r.done, total: r.totals.done, next: r.next.done }} ever={r.totals.everDone} args={{ repo: r.repo }} now={r.at} people />
    </main>
  );
}

// ---- the lists behind the sidebar ----------------------------------------------------

/** Everyone, whoever has the most in hand first within what is loaded by name. */
export function PeoplePage() {
  const look = useLook(), who = useWho(), p = useParts<{ id: string; login: string; items: number; working: number }>("people.list", { limit: 50, ...(look.q ? { q: look.q } : {}) }, (r) => (r.people as Array<{ login: string; items: number; working: number }>).map((x) => ({ id: x.login, ...x }))), r = p.first;
  useTitle("People");
  return (
    <main className="wide even">
      <div className="phead"><h1>People{r?.ok ? <>{" "}<span className="n">{r.known}</span></> : null}</h1><p>Who has used Lattice here, and what each of them has.</p></div>
      <div className="tools"><Look look={look} label="Search people" /></div>
      {!r ? <Waiting /> : !r.ok ? <Failed say={r.say} /> : !p.rows.length ? <NoMatch q={look.q} onClear={() => look.set("")} /> : <ul className="glist index">{p.rows.map((x) => <li key={x.login}><Link to={`/people/${x.login}`}><span className="owner"><Face login={x.login} /><b>{who(x.login)}</b></span><span className="quiet">{x.items ? `${count(x.items, "open assignment")}${x.working ? `, ${x.working} under way` : ""}` : "Nothing right now"}</span></Link></li>)}</ul>}
      <More p={p} one="person" many="people" />
    </main>
  );
}

export function ReposPage() {
  type R = { id: string; repo: string; what?: string; open: number; working: number; branches: number };
  const look = useLook(), p = useParts<R>("repo.list", look.q ? { q: look.q } : {}, (r) => (r.repos as R[]).map((x) => ({ ...x, id: x.repo }))), r = p.first;
  useTitle("Repositories");
  return (
    <main className="wide even">
      <div className="phead"><h1>Repositories{r?.ok ? <>{" "}<span className="n">{r.known}</span></> : null}</h1><p>Everything Lattice knows of and you can open, by name.</p></div>
      {!r?.ok || r.known > 8 || look.text ? <div className="tools"><Look look={look} label="Search repositories" /></div> : null}
      {!r ? <Waiting /> : !r.ok ? <Failed say={r.say} /> : !p.rows.length ? look.q ? <NoMatch q={look.q} onClear={() => look.set("")} /> : <Empty title="No repository yet"><p>Connect one under <Link className="lnk" to="/knowledge/sources">Sources</Link>, or name one in an assignment.</p></Empty>
        : <ul className="glist index">{p.rows.map((x) => <li key={x.repo}><Link to={`/repos/${x.repo}`}><b className="mono" title={x.repo}>{x.repo}</b>{x.what ? <span className="quiet">{x.what}</span> : null}<span className="quiet">{x.open ? `${x.open} open${x.working ? `, ${x.working} under way` : ""}` : "No open work"}{x.branches ? ` · ${count(x.branches, "unlinked branch", "unlinked branches")}` : ""}</span></Link></li>)}</ul>}
      <More p={p} one="repository" many="repositories" />
    </main>
  );
}

/** Everything that was ever finished, newest first. */
export function DonePage() {
  const [params, setParams] = useSearchParams(), look = useLook(), { names = {} } = useApp(), who = useWho(), get = (k: string) => params.get(k) ?? "", by = get("by"), repo = get("repo"), project = get("project"), dropped = get("show") === "dropped";
  const p = useParts<Finished>("done.list", { ...(look.q ? { q: look.q } : {}), ...(by ? { login: by } : {}), ...(repo ? { repo } : {}), ...(project ? { project } : {}), ...(dropped ? { dropped: true } : {}) }, (r) => r.items as Finished[]), r = p.first;
  const put = (k: string, v: string) => setParams((o) => { if (v) o.set(k, v); else o.delete(k); return o; }, { replace: true }), days: Array<{ day: string; rows: Finished[] }> = [];
  for (const i of p.rows) { const d = day(i.at!), last = days.at(-1); if (last?.day === d) last.rows.push(i); else days.push({ day: d, rows: [i] }); }
  useTitle("Finished work");
  return (
    <main className="wide even">
      <div className="phead row-h"><div><h1>{dropped ? "Dropped work" : "Finished work"}{r?.ok && p.total ? <>{" "}<span className="n">{p.total}</span></> : null}</h1><p>{repo || project ? <>Only {repo ? <span className="mono">{repo}</span> : `the project ${project}`}. <button className="lnk0" onClick={() => { put(repo ? "repo" : "project", ""); }}>Show all of it</button></> : dropped ? "What the team decided not to do, newest first." : "Everything the team finished, newest first."}</p></div>
        <div className="filters" role="group" aria-label="Show">{([["", "Done"], ["dropped", "Dropped"]] as const).map(([k, name]) => <button key={k} aria-pressed={dropped === !!k} onClick={() => put("show", k)}>{name}</button>)}</div></div>
      <div className="tools"><Look look={look} label="Search finished work" /><Pick label="Whose" value={by} options={[["", "Everyone"], ...Object.keys(names).map((l): [string, string] => [l, who(l)])]} onPick={(v) => put("by", v)} /></div>
      {!r ? <Waiting /> : !r.ok ? <Failed say={r.say} /> : !p.rows.length ? look.q ? <NoMatch q={look.q} onClear={() => look.set("")} /> : <Empty title={dropped ? "Nothing was dropped" : "Nothing is finished yet"} />
        : days.map((d) => <section key={d.day} className="vsec"><h2>{d.day}</h2><DoneRows items={d.rows} now={Date.now()} people repo={!repo} /></section>)}
      <More p={p} one="assignment" />
    </main>
  );
}

// ---- the record --------------------------------------------------------------------

const DID: Record<string, (n: number) => string> = { "item.finished": (n) => `marked ${n} assignments done`, "item.done": (n) => `finished ${n} assignments`, "project.item.created": (n) => `added ${n} assignments`, "project.item.updated": (n) => `changed the details of ${n} assignments`, "item.move": (n) => `moved ${n} assignments`, "item.plan": (n) => `planned files for ${n} assignments`, landing: (n) => `merged ${n} pull requests` };
export function LogPage() {
  const [params, setParams] = useSearchParams(), login = params.get("by") ?? "", look = useLook(), days = Number(params.get("days") ?? 7), project = params.get("project") ?? "", { names = {} } = useApp(), who = useWho(), whose = useWhose(), named = useNamed();
  const p = useParts<LogEntry>("log.list", { days, ...(project ? { project } : {}), ...(login ? { login } : {}), ...(look.q ? { q: look.q } : {}) }, (r) => r.log as LogEntry[]), r = p.first, [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  useTitle("Activity");
  const put = (k: string, v: string) => setParams((o) => { if (v) o.set(k, v); else o.delete(k); return o; }, { replace: true });
  // One heading for each day. The parts are joined first, so the end of one never splits what belongs together.
  const sections: Array<{ day: string; rows: ReturnType<typeof groupLog> }> = [];
  for (const g of groupLog(p.rows)) { const d = day(g.rows[0]!.at) === day(r!.at as number) ? "Today" : day(g.rows[0]!.at), last = sections.at(-1); if (last?.day === d) last.rows.push(g); else sections.push({ day: d, rows: [g] }); }
  const name = (by: string) => { const agent = by.split("/")[1]; return !agent || agent === "web" || agent === "auto" ? who(by) : `${whose(by)} ${agent}`; };
  const clock = (at: number) => <time>{new Date(at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}</time>;
  const fold = (rows: LogEntry[], on: boolean, closed: string) => <button className="more inline" aria-expanded={on} onClick={() => setOpen((o) => toggled(o, rows))}>{on ? "Show less" : closed}</button>;
  return (
    <main className="wide even">
      <div className="phead row-h"><div><h1>Activity</h1><p>What people, agents and GitHub reported, newest first.{project ? <> Only <Link className="lnk" to={`/p/${project}`}>this project</Link>. <button className="lnk0" onClick={() => put("project", "")}>Show every project</button></> : null}</p></div>
        <div className="filters" role="group" aria-label="How far back">{[1, 7, 30, 0].map((d) => <button key={d} aria-pressed={days === d} onClick={() => put("days", d === 7 ? "" : String(d))}>{d === 0 ? "All" : d === 1 ? "1 day" : `${d} days`}</button>)}</div></div>
      <div className="tools"><Look look={look} label="Search activity" /><Pick label="Whose" value={login} options={[["", "Everyone"], ...Object.keys(names).map((l): [string, string] => [l, who(l)]), ["lattice", "Lattice"]]} onPick={(v) => put("by", v)} /></div>
      {!r ? <Waiting /> : !r.ok ? <Failed say={r.say} /> : !sections.length ? p.more ? <p className="calm">Nothing {look.q ? `with “${look.q}” ` : ""}since {day(p.last!.readTo as number)}. There is older activity.</p> : look.q ? <NoMatch q={look.q} onClear={() => look.set("")} /> : <Empty title="Nothing was reported"><p>No report does not mean nothing happened.</p></Empty> : sections.map((g) => (
        <section key={g.day} className="vsec logday"><h2>{g.day}</h2><ul className="logl">{g.rows.map((x) => {
          const e = x.rows[0]!, on = !!look.q || isOpen(open, x.rows);
          if (x.bulk) return <li key={e.id} className="bulk"><Face login={e.by.split("/")[0]} /><div><p><b>{name(e.by)}</b> {(DID[e.op] ?? ((n: number) => `changed ${n} assignments`))(x.rows.length)}</p>{fold(x.rows, on, `Show all ${x.rows.length}`)}
            {on ? <ul className="each">{x.rows.map((y) => <li key={y.id}><Link className="lnk small" to={`/a/${y.item.id}`}>{y.item.title}</Link><span className="quiet">{named(y.text)}</span>{clock(y.at)}</li>)}</ul> : null}</div>{clock(e.at)}</li>;
          // Reports, handoffs and the like are always there. Only what repeats behind the first two lines is folded.
          const hidden = on ? [] : x.rows.slice(3).filter(plain), rows = x.rows.filter((y) => !hidden.includes(y)), folds = x.rows.slice(3).filter(plain).length > 0;
          return <li key={e.id}><Face login={e.by.split("/")[0]} /><div><p><b>{name(e.by)}</b>{named(told(e))}</p>{rows.slice(1).map((y) => <p key={y.id} className="quiet">{named(y.text)}</p>)}{folds && !look.q ? fold(x.rows, on, `Show ${hidden.length} more`) : null}<Link className="lnk small" to={`/a/${e.item.id}`}>{e.item.title}</Link></div>{clock(e.at)}</li>;
        })}</ul></section>))}
      <More p={p} one="entry" many="entries" older="Load older" />
      <p className="lfoot"><Link className="lnk" to="/text">What an agent reads</Link></p>
    </main>
  );
}

// ---- questions ---------------------------------------------------------------------

interface Q { id: string; from: string; to: string; text: string; state: string; reply?: string; by?: string; at: number; answeredAt?: number; can: "answer" | "settle" | "withdraw" | "none"; about?: { id: string; title: string }; cut?: boolean; replyCut?: boolean }
const SAID: Record<string, string> = { yes: "Yes", no: "No", done: "", withdrawn: "Taken back" };

export function QuestionsPage() {
  const [params, setParams] = useSearchParams(), { viewer } = useApp(), who = useWho(), from = useLocation().state as { guideRepo?: unknown } | null, look = useLook(), words = look.q ? { q: look.q } : {};
  const pick = (r: Record<string, unknown>) => (r.asks ?? []) as Q[], [all, setAll] = useState(false);
  const yours = useParts<Q>("ask.list", { side: "for_you", limit: 20, ...words }, pick), wait = useParts<Q>("ask.list", { side: "waiting", limit: 20, ...words }, pick), old = useParts<Q>("ask.list", { closed: true, limit: 20, ...(all || look.q ? { days: 0 } : {}), ...words }, pick), people = useRead<{ people: Array<{ login: string }> }>("people.list");
  const target = params.get("id"), linkedTo = useRead<{ ask: Q }>("ask.show", { ask: target ?? "" }, !!target), repo = typeof from?.guideRepo === "string" && /^[a-zA-Z0-9_.-]{1,100}$/.test(from.guideRepo) ? from.guideRepo : "";
  const [writing, setWriting] = useState(params.get("new") === "1");
  useTitle("Questions");
  useEffect(() => { if (params.get("new") === "1") setWriting(true); }, [params]);
  const ready = !!yours.first && !!wait.first && !!old.first && (!target || !!linkedTo), here = [...yours.rows, ...wait.rows, ...old.rows].some((a) => a.id === target);
  useEffect(() => { if (ready && target) document.getElementById(`q-${target}`)?.focus(); }, [ready, target]);
  const end = () => { setWriting(false); setParams({}, { replace: true }); };
  const everyone = people?.ok ? people.people.map((p) => p.login).filter((l) => l !== viewer) : [];
  const sent = groupSent(wait.rows, (wait.first?.besides ?? []) as Q[]), many = (yours.total ?? 0) + (wait.total ?? 0) + (old.total ?? 0) > 8;
  return (
    <main className="wide even">
      <div className="phead row-h"><div><h1>Questions</h1><p>Ask a teammate, or their agent. The answer comes back here and to your agent.</p></div>{writing ? null : <button className="btn" onClick={() => setWriting(true)}><Icon name="chat-round-line" size="sm" />Ask a question</button>}</div>
      {writing && people ? <div className="modeform"><h2>Ask a question</h2><Form op="ask.send" fields={[
        { name: "to", label: "Who", kind: "pick", value: params.get("to") ?? "", options: [["", "Choose a person"], ...everyone.map((l): [string, string] => [l, who(l, false)]), ["@all", "Everyone: the first answer counts"]] },
        { name: "text", label: "Question", kind: "text", max: MAX_ASK_LENGTH, value: params.get("text") ?? (repo ? `What would be a good first change in ${repo}, and how should I verify it?` : ""), hint: "One that yes or no can answer is answered fastest." }]} submit="Ask" onDone={end} onCancel={end} /></div> : null}
      {many || look.text ? <div className="tools"><Look look={look} label="Search questions and answers" /></div> : null}
      {target && linkedTo && !here ? linkedTo.ok ? <section className="vsec"><h2>The question you opened</h2><ul className="qlist">{linkedTo.ask.answeredAt ? <Settled a={linkedTo.ask} /> : <Question a={linkedTo.ask} />}</ul></section> : <p className="hint" role="status">That question does not exist, or was not for you.</p> : null}
      {!yours.first || !wait.first ? <Waiting rows={3} /> : !yours.first.ok ? <Failed say={yours.first.say} /> : <div className="roadcols even"><div>
        <section className="vsec"><h2>For you{" "}<span className="n">{yours.total || ""}</span></h2>{yours.rows.length ? <ul className="qlist">{yours.rows.map((a) => <Question key={a.id} a={a} />)}</ul> : <p className="calm"><Icon name="check-circle" size="sm" />{look.q ? `Nothing for you with “${look.q}”.` : "Nobody waits for your answer."}</p>}<More p={yours} one="question" /></section>
        {old.total || all ? <Fold key={look.q} title={all || look.q ? "Answered" : "Answered in the last two weeks"} side={old.total} open={!!look.q || old.rows.some((a) => a.id === target)}><ul className="qlist">{old.rows.map((a) => <Settled key={a.id} a={a} />)}</ul><More p={old} one="question" />{all || look.q ? null : <button className="more" onClick={() => setAll(true)}>Also older ones</button>}</Fold> : look.q ? null : <button className="more" onClick={() => setAll(true)}>Answered questions</button>}</div>
        <section className="vsec"><h2>You asked{" "}<span className="n">{wait.total || ""}</span></h2>{sent.length ? <ul className="qlist">{sent.map((g) => (g.length === 1 ? <Question key={g[0]!.id} a={g[0]!} /> : <SentToMany key={g[0]!.id} g={g} />))}</ul> : <p className="calm">{look.q ? `Nothing with “${look.q}”.` : "Nobody owes you an answer."}</p>}<More p={wait} one="question" /></section></div>}
    </main>
  );
}

/** Asked and answered. Long ones open to all of it, on both sides. */
function Settled({ a }: { a: Q }) {
  const who = useWho(), named = useNamed(), said = [SAID[a.state], a.reply && named(a.reply)].filter(Boolean).join(". ") || "Done";
  return <li id={`q-${a.id}`} tabIndex={-1}><Face login={a.from} /><div><Words className="qwords" text={a.text} />{a.cut ? <p className="hint">The end of this question was not saved.</p> : null}<div className="quiet">{a.by && a.state !== "withdrawn" ? `${who(a.by)}: ` : ""}<b><Words className="qwords" text={said} /></b></div>{a.replyCut ? <CutOff from={(a.by ?? a.to).split("/")[0]!} text={a.reply ?? ""} item={a.about?.id} answer /> : null}</div><time>{ago(a.answeredAt ?? a.at, Date.now())}</time></li>;
}

/** The same question to several people: said once, with what each of them did. Taking it back from one leaves the others. */
function SentToMany({ g }: { g: Q[] }) {
  const who = useWho(), named = useNamed(), a = g[0]!;
  return (
    <li id={a.answeredAt ? undefined : `q-${a.id}`} tabIndex={-1}><Face login={a.from} />
      <div><p className="quiet">You asked {g.length} people</p><Words className="qtext" text={a.text} />
        {a.about ? <Link className="cabout" to={`/a/${a.about.id}`}>{a.about.title}<Icon name="alt-arrow-right" size="sm" /></Link> : null}
        <ul className="each people">{g.map((x) => <li key={x.id} id={x === a || x.answeredAt ? undefined : `q-${x.id}`} tabIndex={-1}><span className="owner"><Face login={x.to} /><b>{who(x.to, false)}</b></span>{x.can === "settle" ? <Question a={x} bare /> : x.can === "withdraw" ? <><span className="quiet">No answer yet</span><Do op="ask.answer" args={{ ask: x.id, answer: "withdraw" }} kind="ghost sm" label={`Take it back from ${who(x.to, false)}`}>Take it back</Do></> : <div className="quiet"><Words className="qwords" text={[SAID[x.state], x.reply && named(x.reply)].filter(Boolean).join(". ") || "Done"} /></div>}</li>)}</ul>
      </div><time>{ago(a.at, Date.now())}</time></li>
  );
}

function Question({ a, bare }: { a: Q; bare?: boolean }) {
  const who = useWho(), act = useAct(), { viewer } = useApp(), [busy, run] = useBusy(), [own, setOwn] = useState(false), settle = a.can === "settle", lost = settle ? a.replyCut : a.cut && a.from !== viewer;
  const say = (answer: string) => void run(() => act("ask.answer", { ask: a.id, answer }));
  const answers = a.can === "withdraw" ? <Do op="ask.answer" args={{ ask: a.id, answer: "withdraw" }} kind="ghost sm">Take it back</Do>
    : a.can === "none" ? null : !settle && !yesOrNo(a.text) ? <WordsAnswer ask={a.id} />
    : own ? <WordsAnswer ask={a.id} counter onCancel={() => setOwn(false)} />
    : <div className="btnrow"><button className="btn primary" aria-disabled={busy} onClick={() => say("yes")}>{settle ? "Agree" : "Yes"}</button><button className="btn" aria-disabled={busy} onClick={() => say("no")}>No</button>{settle ? null : <button className="btn" onClick={() => setOwn(true)}>Answer in words</button>}</div>;
  const words = settle ? `${who(a.by, false)} suggests: ${a.reply}` : a.text;
  const body = <><Words className="qtext" text={words}>{lost ? null : answers}</Words>{lost ? <CutOff from={settle ? a.to : a.from} text={(settle ? a.reply : a.text) ?? ""} item={a.about?.id} answer={settle}>{answers}</CutOff> : null}</>;
  if (bare) return <div>{body}</div>;
  return (
    <li id={`q-${a.id}`} tabIndex={-1}><Face login={settle ? a.to : a.from} />
      <div>{settle ? <p className="quiet">You asked: {linked(a.text)}</p> : <p className="quiet">{a.can === "withdraw" ? `You asked ${a.to === "@all" ? "everyone" : who(a.to, false)}` : `${who(a.from)} asks ${a.to === "@all" ? "everyone" : "you"}`}</p>}
        {body}
        {a.can === "none" && a.reply ? <p className="quiet">You suggested: {linked(a.reply)}. {who(a.from, false)} decides.</p> : null}
        {a.about ? <Link className="cabout" to={`/a/${a.about.id}`}>{a.about.title}<Icon name="alt-arrow-right" size="sm" /></Link> : null}
      </div><time>{ago(a.at, Date.now())}</time></li>
  );
}
