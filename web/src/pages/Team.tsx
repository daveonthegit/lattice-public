// Who has what, what happens in one repository, questions, unlinked branches
// and the full record. All of them read the same actions agents use.
import { useEffect, useState } from "react";
import { Link, useLocation, useParams, useSearchParams } from "react-router-dom";
import { Agent, ago, count, day, Do, Empty, Face, Fold, Form, Missing, pageUrl, Stage, Waiting, type ItemView } from "../bits";
import { WordsAnswer, yesOrNo } from "../Answer";
import { told, useApp, useNamed, useWho, useWhose } from "../ctx";
import { useAct, useBusy, useRead, useSteady, useTitle } from "../ops";
import { Icon } from "../ui";
import { NextLine } from "./Stack";

interface Branch { id: string; repo: string; branch?: string; pr?: string; by: string; at: number }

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
function DoneRows({ items, now, people }: { items: ItemView[]; now: number; people?: boolean }) {
  const who = useWho();
  return <ul className="held">{items.map((i) => <li key={i.id}><Link to={`/a/${i.id}`}><b>{i.title}</b>{i.summary ? <span className="came">{i.summary}</span> : null}<span>{people ? `${who(i.owner)} · ` : ""}{i.proof?.kind === "merged" ? "merged" : "no proof yet"}{i.doneAt ? ` · ${ago(i.doneAt, now)}` : ""}</span></Link></li>)}</ul>;
}

/** Pushed work that no assignment explains yet. Linking it takes one choice. */
function BranchRows({ rows, now, people = true }: { rows: Branch[]; now: number; people?: boolean }) {
  const who = useWho(), act = useAct(), { openNew } = useApp(), stack = useRead<{ items: ItemView[] }>("stack.list"), items = stack?.ok ? stack.items : [];
  return <ul className="loose-l">{rows.map((b) => {
    const name = b.branch ?? b.pr ?? "branch", near = items.filter((i) => i.repo === b.repo), rest = items.filter((i) => i.repo !== b.repo);
    return (
      <li key={b.id}>
        <span><b className="mono">{name}</b><span className="quiet">{people ? `${who(b.by)} · ` : ""}<span className="mono">{b.repo}</span> · seen {ago(b.at, now)}</span></span>
        <select className="field" aria-label={`Assignment for ${name}`} value="" onChange={(e) => {
          const v = e.target.value;
          if (v === "new") openNew?.({ repo: b.repo, title: b.branch?.replace(/^[^/]+\//, "").replace(/[-_]/g, " ") });
          else if (v) void act("branch.match", { id: b.id, item: v });
        }}><option value="">Link it to…</option><option value="new">A new assignment</option>{near.length ? <optgroup label={b.repo}>{near.map((i) => <option key={i.id} value={i.id}>#{i.n} {i.title}</option>)}</optgroup> : null}{rest.length ? <optgroup label="Other repositories">{rest.map((i) => <option key={i.id} value={i.id}>#{i.n} {i.title}</option>)}</optgroup> : null}</select>
        <Do op="branch.hide" args={{ id: b.id }} kind="ghost">Hide</Do>
      </li>
    );
  })}</ul>;
}

export function LoosePage() {
  const r = useSteady(useRead<{ branches: Branch[] }>("branch.list")), now = Date.now();
  useTitle("Unlinked branches");
  return (
    <main className="wide even">
      <div className="phead"><h1>Unlinked branches</h1><p>GitHub saw these pushes, but no assignment explains them. Link one, and its progress shows on the list.</p></div>
      {!r ? <Waiting rows={3} /> : !r.ok ? null : r.branches.length ? <BranchRows rows={r.branches} now={now} /> : <Empty title="Every branch is explained"><p>New ones appear here 15 minutes after their first push.</p></Empty>}
      <p className="lfoot">Hide takes a branch away for everyone until its next push. Work that was never pushed, or in a repository GitHub does not report, cannot appear here.</p>
    </main>
  );
}

interface Person { at: number; login: string; name: string; you: boolean; agents: Array<{ agent: string; seenAt: number }>; items: ItemView[]; helping: ItemView[]; done: ItemView[]; branches: Branch[] }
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
      <section className="vsec"><h2>Responsible for{" "}<span className="n">{r.items.length}</span></h2>{r.items.length ? <WorkRows items={r.items} now={r.at} people={false} /> : <p className="calm">Nothing right now.</p>}</section>
      {r.helping.length ? <section className="vsec"><h2>Helping with</h2><WorkRows items={r.helping} now={r.at} /></section> : null}
      {r.branches.length ? <section className="vsec"><h2>Unlinked branches</h2><BranchRows rows={r.branches} now={r.at} people={false} /></section> : null}
      <section className="vsec"><h2>Finished in the last two weeks</h2>{r.done.length ? <DoneRows items={r.done} now={r.at} /> : <p className="calm">Nothing reported.</p>}</section>
    </main>
  );
}

interface Repo { at: number; repo: string; items: ItemView[]; done: ItemView[]; branches: Branch[]; changing: Array<{ path: string; id: string; title: string; n: number | null }>; projects: Array<{ id: string; name: string }>; pages: number; main?: string }
export function RepoPage() {
  const { repo = "" } = useParams(), { org } = useApp(), r = useSteady(useRead<Repo>("repo.show", { repo }));
  useTitle(repo);
  if (!r) return <main className="wide even"><Waiting /></main>;
  if (!r.ok) return <Missing r={r} what="repository" />;
  return (
    <main className="wide even">
      <div className="phead row-h"><div><h1 className="mono">{r.repo}</h1><p className="links">{r.projects.map((p) => <Link key={p.id} className="lnk" to={`/projects/${p.id}`}>{p.name}</Link>)}{r.pages ? <Link className="lnk" to="/knowledge/map">{count(r.pages, "page")}</Link> : null}<Link className="lnk" to={`/safeguards/repos/${r.repo}`}>Safeguards</Link></p></div>
        <div className="btnrow">{r.main ? <Link className="btn" to={pageUrl(r.main)}><Icon name="notebook" size="sm" />How it works</Link> : null}<a className="btn ghost" href={`https://github.com/${org}/${r.repo}`} target="_blank" rel="noreferrer">GitHub<Icon name="square-share-line" size="sm" /></a></div></div>
      <section className="vsec"><h2>Open work{" "}<span className="n">{r.items.length}</span></h2>{r.items.length ? <WorkRows items={r.items} now={r.at} /> : <p className="calm">Nothing is planned here.</p>}</section>
      {r.changing.length ? <section className="vsec"><h2>Files being changed</h2><ul className="held">{r.changing.map((f) => <li key={f.path + f.id}><Link to={`/a/${f.id}`}><b className="mono">{f.path}</b><span>{f.n ? `#${f.n} ` : ""}{f.title}</span></Link></li>)}</ul></section> : null}
      {r.branches.length ? <section className="vsec"><h2>Unlinked branches</h2><BranchRows rows={r.branches} now={r.at} /></section> : null}
      <section className="vsec"><h2>Finished in the last two weeks</h2>{r.done.length ? <DoneRows items={r.done} now={r.at} people /> : <p className="calm">Nothing reported.</p>}</section>
    </main>
  );
}

interface Log { at: number; since: number; log: Array<{ at: number; by: string; text: string; said?: boolean; item: { id: string; title: string } }>; more: boolean }
export function LogPage() {
  const [params, setParams] = useSearchParams(), login = params.get("by") ?? "", [days, setDays] = useState(7), { names = {} } = useApp(), who = useWho(), whose = useWhose(), named = useNamed();
  const r = useSteady(useRead<Log>("log.list", { days, ...(login ? { login } : {}) }));
  useTitle("Activity");
  // One heading for each day, and one entry for things the same hand did to the same work in a row.
  const groups: Array<{ day: string; rows: Array<Log["log"][number] & { also: string[] }> }> = [];
  for (const e of r?.ok ? r.log : []) {
    const d = day(e.at) === day(r!.at) ? "Today" : day(e.at), g = groups.at(-1)?.day === d ? groups.at(-1)! : (groups.push({ day: d, rows: [] }), groups.at(-1)!), last = g.rows.at(-1);
    if (last && last.by === e.by && last.item.id === e.item.id) { if (!(e.text === "Took it" && /started$/i.test(last.also.at(-1) ?? last.text))) last.also.push(e.text); } else g.rows.push({ ...e, also: [] });
  }
  return (
    <main className="wide even">
      <div className="phead row-h"><div><h1>Activity</h1><p>What people, agents and GitHub reported, newest first.</p></div>
        <div className="btnrow"><select className="field" aria-label="Whose" value={login} onChange={(e) => setParams(e.target.value ? { by: e.target.value } : {}, { replace: true })}><option value="">Everyone</option>{Object.keys(names).map((l) => <option key={l} value={l}>{who(l)}</option>)}</select>
          <div className="filters" role="group" aria-label="How far back">{[1, 7, 30].map((d) => <button key={d} aria-pressed={days === d} onClick={() => setDays(d)}>{d === 1 ? "1 day" : `${d} days`}</button>)}</div></div></div>
      {!r ? <Waiting /> : !groups.length ? <Empty title="Nothing was reported"><p>No report does not mean nothing happened.</p></Empty> : groups.map((g) => (
        <section key={g.day} className="vsec logday"><h2>{g.day}</h2><ul className="logl">{g.rows.map((e, n) => { const agent = e.by.split("/")[1], person = !agent || agent === "web" || agent === "auto"; return <li key={n}><Face login={e.by.split("/")[0]} /><div><p><b>{person ? who(e.by) : `${whose(e.by)} ${agent}`}</b>{named(told(e))}</p>{e.also.slice(0, 2).map((t, k) => <p key={k} className="quiet">{named(t)}</p>)}<Link className="lnk small" to={`/a/${e.item.id}`}>{e.item.title}</Link></div><time>{new Date(e.at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}</time></li>; })}</ul></section>))}
      <p className="lfoot">{r?.ok && r.more ? "Older entries are left out. Choose one person to see more of theirs. " : ""}<Link className="lnk" to="/text">What an agent reads</Link></p>
    </main>
  );
}

interface Q { id: string; from: string; to: string; text: string; state: string; reply?: string; by?: string; at: number; answeredAt?: number; can: "answer" | "settle" | "withdraw" | "none"; about?: { id: string; title: string } }
const SAID: Record<string, string> = { yes: "Yes", no: "No", done: "", withdrawn: "Taken back" };

export function QuestionsPage() {
  const [params, setParams] = useSearchParams(), { viewer } = useApp(), who = useWho(), named = useNamed(), from = useLocation().state as { guideRepo?: unknown } | null;
  const open = useSteady(useRead<{ asks: Q[] }>("ask.list")), old = useSteady(useRead<{ asks: Q[] }>("ask.list", { closed: true })), people = useRead<{ people: Array<{ login: string }> }>("people.list");
  const target = params.get("id"), repo = typeof from?.guideRepo === "string" && /^[a-zA-Z0-9_.-]{1,100}$/.test(from.guideRepo) ? from.guideRepo : "";
  const [writing, setWriting] = useState(params.get("new") === "1");
  useTitle("Questions");
  useEffect(() => { if (params.get("new") === "1") setWriting(true); }, [params]);
  const ready = !!open?.ok;
  useEffect(() => { if (ready && target) document.getElementById(`q-${target}`)?.focus(); }, [ready, target]);
  const all = open?.ok ? open.asks : [], yours = all.filter((a) => a.can === "answer" || a.can === "settle"), wait = all.filter((a) => a.can === "withdraw" || (a.can === "none" && a.from === viewer)), closed = old?.ok ? old.asks : [];
  const end = () => { setWriting(false); setParams({}, { replace: true }); };
  const everyone = people?.ok ? people.people.map((p) => p.login).filter((l) => l !== viewer) : [];
  return (
    <main className="wide even">
      <div className="phead row-h"><div><h1>Questions</h1><p>Ask a teammate, or their agent. The answer comes back here and to your agent.</p></div>{writing ? null : <button className="btn" onClick={() => setWriting(true)}><Icon name="chat-round-line" size="sm" />Ask a question</button>}</div>
      {writing && people ? <div className="modeform"><h2>Ask a question</h2><Form op="ask.send" fields={[
        { name: "to", label: "Who", kind: "pick", value: params.get("to") ?? "", options: [["", "Choose a person"], ...everyone.map((l): [string, string] => [l, who(l, false)]), ["@all", "Everyone: the first answer counts"]] },
        { name: "text", label: "Question", kind: "text", max: 280, value: params.get("text") ?? (repo ? `What would be a good first change in ${repo}, and how should I verify it?` : ""), hint: "One that yes or no can answer is answered fastest." }]} submit="Ask" onDone={end} onCancel={end} /></div> : null}
      {!open ? <Waiting rows={3} /> : <div className="roadcols even"><div>
        <section className="vsec"><h2>For you{" "}<span className="n">{yours.length || ""}</span></h2>{yours.length ? <ul className="qlist">{yours.map((a) => <Question key={a.id} a={a} />)}</ul> : <p className="calm"><Icon name="check-circle" size="sm" />Nobody waits for your answer.</p>}</section>
        {closed.length ? <Fold title="Answered in the last two weeks" side={closed.length} open={closed.some((a) => a.id === target)}><ul className="qlist">{closed.map((a) => <li key={a.id} id={`q-${a.id}`} tabIndex={-1}><Face login={a.from} /><div><p>{a.text}</p><p className="quiet">{a.by && a.state !== "withdrawn" ? `${who(a.by)}: ` : ""}<b>{[SAID[a.state], a.reply && named(a.reply)].filter(Boolean).join(". ") || "Done"}</b></p></div><time>{ago(a.answeredAt ?? a.at, Date.now())}</time></li>)}</ul></Fold> : null}
        {target && !all.concat(closed).some((a) => a.id === target) ? <p className="hint" role="status">That question was settled more than two weeks ago, or was not for you.</p> : null}</div>
        <section className="vsec"><h2>You asked{" "}<span className="n">{wait.length || ""}</span></h2>{wait.length ? <ul className="qlist">{wait.map((a) => <Question key={a.id} a={a} />)}</ul> : <p className="calm">Nobody owes you an answer.</p>}</section></div>}
    </main>
  );
}

function Question({ a }: { a: Q }) {
  const who = useWho(), act = useAct(), [busy, run] = useBusy(), [own, setOwn] = useState(false), settle = a.can === "settle";
  const say = (answer: string) => void run(() => act("ask.answer", { ask: a.id, answer }));
  return (
    <li id={`q-${a.id}`} tabIndex={-1}><Face login={settle ? a.to : a.from} />
      <div><p className="quiet">{settle ? `You asked: ${a.text}` : a.can === "withdraw" ? `You asked ${a.to === "@all" ? "everyone" : who(a.to, false)}` : `${who(a.from)} asks ${a.to === "@all" ? "everyone" : "you"}`}</p>
        <p className="qtext">{settle ? <>{who(a.by, false)} suggests: {a.reply}</> : a.text}</p>
        {a.about ? <Link className="cabout" to={`/a/${a.about.id}`}>{a.about.title}<Icon name="alt-arrow-right" size="sm" /></Link> : null}
        {a.can === "withdraw" ? <Do op="ask.answer" args={{ ask: a.id, answer: "withdraw" }} kind="ghost sm">Take it back</Do>
          : a.can === "none" ? null : !settle && !yesOrNo(a.text) ? <WordsAnswer ask={a.id} />
          : own ? <WordsAnswer ask={a.id} counter onCancel={() => setOwn(false)} />
          : <div className="btnrow"><button className="btn primary" aria-disabled={busy} onClick={() => say("yes")}>{settle ? "Agree" : "Yes"}</button><button className="btn" aria-disabled={busy} onClick={() => say("no")}>No</button>{settle ? null : <button className="btn" onClick={() => setOwn(true)}>Answer in words</button>}</div>}
      </div><time>{ago(a.at, Date.now())}</time></li>
  );
}
