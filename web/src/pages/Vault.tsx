// The knowledge front page: carry on, read for the work at hand, see what
// changed, or look something up.
import { useDeferredValue, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, Navigate, NavLink, useSearchParams } from "react-router-dom";
import { ago, count, day, Do, Empty, Fold, Form, kindName, PageRow, pageUrl, Waiting, type PageRef } from "../bits";
import { useApp, useWho } from "../ctx";
import { Diagram } from "../Diagram";
import { copyText } from "../format";
import { useAct, useBusy, useRead, useSteady, useTitle } from "../ops";
import { Icon } from "../ui";

export function VaultNav() {
  return <nav className="subnav" aria-label="Knowledge">{[["/knowledge", "Home"], ["/knowledge/map", "Map"], ["/knowledge/changes", "Changes"], ["/knowledge/history", "Yours"], ["/knowledge/sources", "Sources"]].map(([to, name]) => <NavLink key={to} to={to!} end>{name}</NavLink>)}</nav>;
}

interface Home {
  at: number; since: number; total: number; reading: Array<PageRef & { progress: number; left: number }>; bookmarks: PageRef[];
  task?: { id: string; title: string; n: number | null; minutes: number; reading: Array<PageRef & { because: string; read: boolean }> };
  changes: Array<PageRef & { at: number; what: string }>; shelves: Array<{ key: string; title: string; count: number; pages: PageRef[] }>; check: Array<PageRef & { why?: string }>;
  repos: Array<{ repo: string; what?: string; state: string; pages: number }>; start: { role: string; hidden: boolean; complete: boolean; steps: Array<{ title: string; done: boolean }>; path: Array<PageRef & { done: boolean; because: string }> }; checking: boolean; connected: boolean;
}

export function VaultHome() {
  const [params, setParams] = useSearchParams(), asked = params.get("q") ?? "", [q, setQ] = useState(asked), h = useSteady(useRead<Home>("know.home")), act = useAct(), [go, setGo] = useState(0);
  useTitle("Knowledge");
  const visited = useRef(false);
  useEffect(() => { if (visited.current) return; visited.current = true; void act("know.visit", {}, { quiet: true }); }, [act]);
  useEffect(() => { const t = setTimeout(() => setParams((p) => { if (q.trim()) p.set("q", q.trim()); else p.delete("q"); return p; }, { replace: true }), 200); return () => clearTimeout(t); }, [q, setParams]);
  // Folder links inside the older guides.
  if (asked.startsWith("in:")) return <Navigate replace to={`/knowledge/guides?q=${encodeURIComponent(asked)}`} />;
  return (
    <main className="wide vault">
      <VaultNav />
      <div className="vsearch"><h1>What do you want to know?</h1>
        {h?.ok && !h.total && !h.connected && !asked ? null : <form role="search" className="bigsearch" onSubmit={(e) => { e.preventDefault(); setParams((p) => { if (q.trim()) p.set("q", q.trim()); return p; }, { replace: true }); setGo((n) => n + 1); }}><Icon name="magnifer" /><input type="search" aria-label="Search knowledge" placeholder="Ask a question or search" value={q} onChange={(e) => setQ(e.target.value)} />{q ? <button type="button" className="btn ghost icon" aria-label="Clear" onClick={() => setQ("")}><Icon name="close" size="sm" /></button> : null}</form>}
      </div>
      {asked.length > 1 ? <Results q={asked} go={go} /> : !h ? <Waiting rows={6} label="Loading knowledge" /> : !h.ok ? <Empty title="Knowledge could not be shown"><p>{h.say}</p></Empty>
        : !h.total ? <Empty title={h.checking ? "Checking what you may open" : h.connected ? "Reading your repositories" : "No repository is connected yet"}><p>{h.checking ? "GitHub decides which pages you see. This usually takes less than a minute." : h.connected ? "Pages appear here as they are read." : "Connect one, and its documents, decisions and commands become pages everyone can read."}</p><Link className={h.connected || h.checking ? "btn" : "btn primary"} to="/knowledge/sources">{h.connected || h.checking ? "Sources" : "Connect a repository"}</Link></Empty>
        : <HomeBody h={h} />}
    </main>
  );
}

function HomeBody({ h }: { h: Home }) {
  const next = h.start.path.find((p) => !p.done), showStart = !h.start.hidden && !h.start.complete, done = h.start.steps.filter((s) => s.done).length;
  const unread = h.task?.reading.filter((r) => !r.read) ?? [];
  return (
    <div className="vcols">
      <div>
        {h.reading[0] ? <Link className="carry" to={pageUrl(h.reading[0].id)}><span className="quiet">Continue reading</span><b>{h.reading[0].title}</b><span className="carrybar"><i style={{ transform: `scaleX(${h.reading[0].progress})` }} /></span><span className="quiet">{h.reading[0].left} min left</span></Link> : null}
        {h.task && h.task.reading.length ? <section className="vsec"><h2>For your assignment</h2><p className="hint"><Link className="lnk" to={`/a/${h.task.id}`}>{h.task.n ? `#${h.task.n} ` : ""}{h.task.title}</Link><span className="nowrap">{unread.length ? ` · ${h.task.minutes} min to read` : " · all read"}</span></p>{h.task.reading.map((p) => <PageRow key={p.id} p={p} because={p.because} done={p.read} lead />)}</section>
          : next ? <section className="vsec"><h2>Read this first</h2>{h.start.path.filter((p) => !p.done).slice(0, 3).map((p) => <PageRow key={p.id} p={p} because={p.because} lead />)}</section> : null}
        <div className="shelves">{h.shelves.map((s) => <section key={s.key} className="vsec"><h2>{s.title}{s.count > s.pages.length ? <>{" "}<span className="n">{s.count}</span></> : null}</h2>{s.pages.map((p) => <PageRow key={p.id} p={p} />)}</section>)}</div>
      </div>
      <aside>
        {showStart ? <Link className="startcard" to="/start"><span className="ring big" style={{ ["--p" as string]: `${(100 * done) / h.start.steps.length}%` }} /><span><b>First steps</b><span className="quiet">{done} of {h.start.steps.length} done</span></span><Icon name="alt-arrow-right" size="sm" /></Link> : null}
        {h.changes.length ? <section className="vsec"><h2>New since {day(h.since)}</h2><ul className="held">{h.changes.map((c) => <li key={c.id}><Link to={pageUrl(c.id)}><b>{c.title}</b><span>{c.what} · {ago(c.at, h.at)}</span></Link></li>)}</ul><Link className="lnk small" to="/knowledge/changes">All changes</Link></section> : null}
        {h.bookmarks.length ? <section className="vsec"><h2>Kept for later</h2><ul className="held">{h.bookmarks.map((c) => <li key={c.id}><Link to={pageUrl(c.id)}><b>{c.title}</b><span>{c.minutes} min</span></Link></li>)}</ul></section> : null}
        {h.check.length ? <section className="vsec"><h2>Needs a look</h2><ul className="held">{h.check.map((c) => <li key={c.id}><Link to={pageUrl(c.id)}><b>{c.title}</b><span>{c.why}</span></Link></li>)}</ul></section> : null}
      </aside>
    </div>
  );
}

const QUESTION = /\?$|^(how|why|what|where|when|who|which|can|does|do|is|are|should)\b/i;
interface Found { page: PageRef; section: string; title: string; text: string }
function Results({ q, go }: { q: string; go: number }) {
  const late = useDeferredValue(q), r = useSteady(useRead<{ results: Array<PageRef & { snippet: string }> }>("know.search", { q: late })), act = useAct(), [busy, run] = useBusy();
  const [answer, setAnswer] = useState<{ q: string; found: Found[]; files?: string[] } | null>(null), [kind, setKind] = useState("");
  const ask = () => run(async () => { const a = await act("know.ask", { text: q }, { quiet: true }); if (a.ok) setAnswer({ q, found: a.found, files: a.files }); });
  // Enter asks, when what was typed is a question.
  const asked = useRef(go);
  useEffect(() => { if (go === asked.current && go === 0) return; asked.current = go; if (go && QUESTION.test(q)) void ask(); }, [go]); // eslint-disable-line react-hooks/exhaustive-deps
  const list = r?.ok ? r.results : [], kinds = useMemo(() => [...new Set(list.map((p) => p.kind))], [list]);
  return (
    <div className="results">
      {answer?.q === q ? <Answer found={answer.found} files={answer.files} q={q} /> : QUESTION.test(q) ? <button className="askline" aria-disabled={busy} onClick={() => void ask()}><Icon name="chat-round-line" /><span><b>{busy ? "Looking in the pages…" : "Answer this from the pages"}</b><span className="quiet">Quoted, with the page it comes from</span></span><Icon name="alt-arrow-right" size="sm" /></button> : null}
      {!r ? <Waiting rows={4} label="Searching" /> : list.length ? <>
        <div className="reshead"><h2>{answer?.q === q && !answer.found.length && !answer.files?.length ? "Not close matches, but they share a word" : count(list.length, "page")}</h2>{kinds.length > 1 ? <div className="chips"><button aria-pressed={!kind} onClick={() => setKind("")}>All</button>{kinds.map((k) => <button key={k} aria-pressed={kind === k} onClick={() => setKind(k)}>{kindName(k)}</button>)}</div> : null}</div>
        {list.filter((p) => !kind || p.kind === kind).map((p) => <div key={p.id} className="hit"><PageRow p={p} /><p className="snip">{p.snippet.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[`*#|]/g, "")}</p></div>)}</> : <NoAnswer q={q} />}
    </div>
  );
}

/** Words cut from pages, never rewritten, each with a way back to where it stands. */
export function Answer({ found, q, files = [] }: { found: Found[]; q: string; files?: string[] }) {
  if (!found.length && !files.length) return <NoAnswer q={q} />;
  return <section className="answerbox" aria-label="Answer">{files.length ? <><p className="quiet small">Files this page describes</p><ul className="qfiles">{files.map((f) => <li key={f} className="mono">{f}</li>)}</ul></> : null}{found.length ? <p className="quiet small">From the pages you can open</p> : null}{found.map((f, n) => <blockquote key={n}><p>{f.text}</p><footer><Link className="lnk" to={`${pageUrl(f.page.id)}#${f.section}`}>{f.page.title}{f.title && f.title !== f.page.title ? `, “${f.title}”` : ""}</Link>{f.page.status === "stale" ? <span className="trust t-stale">May be out of date</span> : null}</footer></blockquote>)}</section>;
}
function NoAnswer({ q }: { q: string }) {
  return <Empty title="No page you can open answers this"><p>An agent can look in the code and answer from there, or you can ask a teammate.</p><Link className="btn" to={`/asks?new=1&text=${encodeURIComponent(q)}`}>Ask a teammate</Link></Empty>;
}

// ---- map ------------------------------------------------------------------------

interface MapRepo { repo: string; what?: string; areas: Array<{ path: string; files: number; page?: string; working: string[] }>; pages: number; open: number; main?: string }
export function VaultMap() {
  const m = useSteady(useRead<{ repos: MapRepo[]; links: Array<{ from: string; to: string; via: string; title: string }> }>("know.map")), [on, setOn] = useState<string | null>(null);
  const inside = useRef<HTMLElement>(null);
  useTitle("Map");
  if (!m) return <main className="wide vault"><VaultNav /><Waiting /></main>;
  const repos = m.ok ? m.repos : [], links = m.ok ? m.links : [], shown = repos.find((r) => r.repo === on) ?? repos[0];
  const beside = shown ? [...new Set(links.flatMap((l) => (l.from === shown.repo ? [l.to] : l.to === shown.repo ? [l.from] : [])))] : [];
  // Where the list stands above the details, a press must show what it changed.
  const bring = () => requestAnimationFrame(() => { const at = inside.current; if (at && at.getBoundingClientRect().top > innerHeight * 0.6) at.scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" }); });
  const near = (r: string) => !on || r === on || links.some((l) => (l.from === on && l.to === r) || (l.to === on && l.from === r));
  return (
    <main className="wide vault"><VaultNav />
      <div className="phead"><h1>How the repositories fit together</h1><p>Drawn from what their own pages say. Choose one to look inside.</p></div>
      {!repos.length ? <Empty title="Nothing to draw yet"><p>Connect a repository first.</p><Link className="btn primary" to="/knowledge/sources">Connect a repository</Link></Empty> : <><div className="mapcols">
        <div>{links.length ? <Diagram source={`flowchart LR\n${repos.map((r, n) => `r${n}[${r.repo}]`).join("\n")}\n${links.map((l) => `r${repos.findIndex((r) => r.repo === l.from)} --> r${repos.findIndex((r) => r.repo === l.to)}`).join("\n")}`} /> : null}<div className="mapbox" role="group" aria-label="Repositories">{repos.map((r) => <button key={r.repo} className={`mrepo${near(r.repo) ? "" : " far"}`} aria-pressed={shown?.repo === r.repo} onClick={() => { setOn(r.repo); bring(); }}><b className="mono">{r.repo}</b><span>{r.what}</span><span className="quiet">{count(r.pages, "page")}{r.open ? ` · ${r.open} open` : ""}</span></button>)}</div></div>
        {shown ? <section className="mapin" ref={inside} aria-live="polite"><h2><span className="mono">{shown.repo}</span></h2><p>{shown.what}</p>{shown.main ? <Link className="btn" to={pageUrl(shown.main)}>How it works</Link> : null}
          {beside.length ? <><h3>Connected to</h3><ul className="maplinks">{beside.map((x) => <li key={x}><span className="mono">{x}</span>{links.filter((l) => (l.from === shown.repo && l.to === x) || (l.to === shown.repo && l.from === x)).map((l) => <Link key={l.via} className="lnk small" to={pageUrl(l.via)}>{l.title}</Link>)}</li>)}</ul></> : null}
          <h3>Inside</h3><ul className="areas-l">{shown.areas.map((a) => <li key={a.path}><span><span className="mono">{a.path}</span>{a.working.map((id) => <Link key={id} className="chg" to={`/a/${id}`}>Being changed</Link>)}</span><span className="abar" aria-hidden="true"><i style={{ width: `${Math.max(6, (100 * a.files) / Math.max(...shown.areas.map((x) => x.files)))}%` }} /></span><span className="quiet">{count(a.files, "file")}</span>{a.page ? <Link className="lnk small" to={pageUrl(a.page)}>Read</Link> : <span />}</li>)}</ul></section> : null}
      </div></>}
    </main>
  );
}

// ---- changes, history, sources -----------------------------------------------------

interface Changes { since: number; pages: Array<PageRef & { at: number; what: string }>; work: Array<{ id: string; title: string; summary?: string; by?: string; at: number; proof: string; ref?: string }> }
export function VaultChanges() {
  const [days, setDays] = useState<number | undefined>(undefined), who = useWho(), none = (x?: Changes & { ok: boolean }) => !!x?.ok && !x.pages.length && !x.work.length;
  const asked = useSteady(useRead<Changes>("know.changes", days ? { days } : {}));
  // Nothing since yesterday is no reason for an empty page: the week is shown instead.
  const quiet = days === undefined && none(asked), week = useRead<Changes>("know.changes", { days: 7 }, quiet), r = quiet && week && !none(week) ? week : asked;
  useTitle("Changes");
  return (
    <main className="wide even vault"><VaultNav />
      <div className="phead row-h"><div><h1>What changed</h1><p>{!r?.ok ? " " : r === week && quiet ? "Nothing new since your last visit. This is the last week." : `Since ${day(r.since)}. Finished work first, then the pages behind it.`}</p></div><div className="filters" role="group" aria-label="How far back">{([[undefined, "Last visit"], [7, "7 days"], [30, "30 days"]] as const).map(([d, name]) => <button key={name} aria-pressed={days === d} onClick={() => setDays(d)}>{name}</button>)}</div></div>
      {!r ? <Waiting /> : !r.ok ? null : !r.pages.length && !r.work.length ? <Empty title="You are up to date"><p>Nothing new {days ? `in ${days} days` : "since your last visit"}.</p>{days === 30 ? null : <button className="btn" onClick={() => setDays(30)}>Show the last 30 days</button>}</Empty> : <div className="briefing">
        {r.work.length ? <section className="vsec"><h2>Finished</h2><ul className="held">{r.work.map((w) => <li key={w.id}><Link to={`/a/${w.id}`}><b>{w.title}</b>{w.summary ? <span className="came">{w.summary}</span> : null}<span>{who(w.by)} · {ago(w.at, Date.now())} · {w.proof === "merged" ? "merged" : "no proof yet"}</span></Link></li>)}</ul></section> : null}
        {r.pages.length ? <section className="vsec"><h2>Pages</h2>{r.pages.map((p) => <PageRow key={p.id} p={p} because={`${p.what} · ${ago(p.at, Date.now())}`} lead />)}</section> : null}</div>}
    </main>
  );
}

export function VaultYours() {
  const r = useSteady(useRead<{ pages: Array<PageRef & { at: number; progress: number; finished: boolean; bookmarked: boolean }> }>("know.history")), qs = useRead<{ questions: Array<{ id: string; text: string; page?: PageRef; found: Found[]; answer?: string; answeredBy?: string; cites: PageRef[]; at: number }> }>("know.questions"), who = useWho();
  useTitle("Your reading");
  const pages = r?.ok ? r.pages : [], kept = pages.filter((p) => p.bookmarked), read = pages.filter((p) => p.finished || p.progress > 0), questions = qs?.ok ? qs.questions : [];
  return (
    <main className="wide even vault"><VaultNav /><div className="phead"><h1>Your reading</h1><p>Only you see this.</p></div>
      {!r ? <Waiting /> : <div className="vcols even"><div>
        <section className="vsec"><h2>Kept for later</h2>{kept.length ? kept.map((p) => <PageRow key={p.id} p={p} done={p.finished} />) : <p className="calm">Press Keep on a page to find it here.</p>}</section>
        <section className="vsec"><h2>Read before</h2>{read.length ? read.map((p) => <PageRow key={p.id} p={p} done={p.finished} because={p.finished ? ago(p.at, Date.now()) : `${Math.round(p.progress * 100)}% · ${ago(p.at, Date.now())}`} />) : <p className="calm">Nothing yet.</p>}</section></div>
        <section className="vsec"><h2>Your questions</h2>{questions.length ? questions.map((x) => <Fold key={x.id} title={x.text} side={x.answer ? "Answered" : x.found.length ? "Quoted" : "Open"}>{x.answer ? <div className="answerbox"><p>{x.answer}</p><p className="quiet small">{who(x.answeredBy)} · {x.cites.map((c) => <Link key={c.id} className="lnk" to={pageUrl(c.id)}>{c.title}</Link>)}</p></div> : <Answer found={x.found} q={x.text} />}</Fold>) : <p className="calm">Ask something on any page.</p>}</section></div>}
    </main>
  );
}

const SOURCE: Record<string, string> = { waiting: "Waiting to be read", reading: "Being read now", ready: "Up to date", failed: "Could not be read", disconnected: "Removed" };
export function VaultSources() {
  const r = useSteady(useRead<{ sources: Array<{ repo: string; state: string; pages: number; held: number; syncedAt?: number; error?: string; by: string }> }>("know.sources")), [mode, setMode] = useState<string | null>(null), who = useWho();
  useTitle("Sources");
  const rows = (r?.ok ? r.sources : []).filter((s) => s.state !== "disconnected");
  return (
    <main className="wide even vault"><VaultNav />
      <div className="phead row-h"><div><h1>Where this knowledge comes from</h1><p>Documents, decisions, owners and commands in your repositories. Read again whenever they change.</p></div><div className="btnrow">{r && !rows.length && mode !== "add" ? <button className="btn primary" onClick={() => setMode("add")}>Connect a repository</button> : mode === "add" ? null : <button className="btn" onClick={() => setMode("add")}>Connect another</button>}<Do op="know.connect">Connect every repository</Do></div></div>
      {mode === "add" ? <div className="modeform"><h3>Connect a repository</h3><Form op="know.connect" fields={[{ name: "repo", label: "Repository" }, { name: "dir", label: "Read only this folder", optional: true, hint: "For a repository that holds only notes." }]} submit="Connect it" onDone={() => setMode(null)} onCancel={() => setMode(null)} /></div> : null}
      <div className="note-card slim"><p className="nt"><Icon name="lock-keyhole-minimalistic" />GitHub decides who sees what</p><p>A page is shown only to people GitHub lets open its repository, checked every few hours. Files that usually hold secrets are never read, and lines that look like one are held back.</p></div>
      {!r ? <Waiting /> : !rows.length ? <Empty title="No repository is connected"><p>Connect one to begin. Its pages appear here within a few minutes.</p></Empty> : <ul className="sources">{rows.map((s) => <li key={s.repo}><div><b className="mono">{s.repo}</b><span className={s.state === "failed" || s.error ? "warnish" : "quiet"}>{s.error ?? SOURCE[s.state]}{s.syncedAt ? ` · ${ago(s.syncedAt, Date.now())}` : ""}</span></div><span className="quiet">Made {count(s.pages, "page")}{s.held ? ` · ${count(s.held, "line")} held back` : ""} · added by {who(s.by, "you")}</span><div className="btnrow"><Do op="know.refresh" args={{ repo: s.repo }} kind="ghost sm">Read again</Do>{mode === s.repo ? <><Do op="know.disconnect" args={{ repo: s.repo }} kind="sm warnbtn" onDone={() => setMode(null)}>Remove its pages</Do><button className="btn ghost sm" onClick={() => setMode(null)}>Keep it</button></> : <button className="btn ghost sm" onClick={() => setMode(s.repo)}>Remove</button>}</div></li>)}</ul>}
      <p className="lfoot"><Link className="lnk" to="/knowledge/guides">Older project guides</Link></p>
    </main>
  );
}

// ---- the first day -------------------------------------------------------------------

export function StartPage() {
  const r = useSteady<any>(useRead("start.show")), { org, openNew } = useApp(), act = useAct();
  useTitle("First steps");
  if (!r) return <main className="wide"><Waiting /></main>;
  if (!r.ok) return null;
  type Step = { key: string; title: string; done: boolean; detail?: string };
  const steps = r.steps as Step[], now = steps.find((s) => !s.done)?.key;
  const body: Record<string, ReactNode> = {
    role: <div className="chips big" role="group" aria-label="What you do">{(r.roles as Array<{ id: string; name: string }>).map((x) => <button key={x.id} aria-pressed={r.role === x.id} onClick={() => void act("start.role", { role: x.id }, { quiet: true })}>{x.name}</button>)}</div>,
    read: r.path.length ? <div>{(r.path as Array<PageRef & { because: string; done: boolean }>).map((p) => <PageRow key={p.id} p={p} because={p.because} done={p.done} lead={!p.done} />)}</div> : <p className="hint">{r.role ? "There are no pages for you yet." : "Say what you do first, and the pages are picked for you."}</p>,
    repo: <div className="btnrow"><Link className="btn primary" to="/knowledge/sources">Connect a repository</Link></div>,
    add: <div className="btnrow"><button className="btn" onClick={() => openNew?.()}>Add an assignment</button></div>,
    agent: <Connect org={org} />,
    task: r.mine.length ? <p><Link className="ilink" to={`/a/${r.mine[0].id}`}>{r.mine[0].title}</Link></p> : r.first.length ? <><p className="hint">Small, free, and held up by nothing.</p><ul className="firsts">{(r.first as Array<{ item: { id: string; title: string; brief?: string; repo?: string }; minutes: number }>).map((f) => <li key={f.item.id}><div><Link className="ilink" to={`/a/${f.item.id}`}>{f.item.title}</Link><span className="quiet">{f.item.repo ? <span className="mono">{f.item.repo}</span> : null}{f.minutes ? ` · ${f.minutes} min to read` : ""}</span></div><Do op="item.give" args={{ id: f.item.id, to: "me" }} kind="sm">Take it</Do></li>)}</ul></> : steps.some((s) => s.key === "add") ? <p className="hint">Add one first. Then you or any agent can take it.</p> : <p className="hint">Nothing small is free right now. Look at <Link className="lnk" to="/?show=free">everything that is free</Link>.</p>,
    finish: <p className="hint">Tell your agent <span className="mono">Take my next Lattice assignment</span>. It gets the pages you read, the files to stay out of, and the safeguards. You see its progress on the list.</p>,
  };
  return (
    <main className="wide"><div className="phead"><h1>Welcome to {org}</h1><p>{r.complete ? "You have done all of this." : "From nothing to a first finished assignment. You and your agent start from the same pages."}</p></div>
      <ol className="steps">{steps.map((s, n) => <li key={s.key} className={s.done ? "did" : s.key === now ? "now" : ""}><span className="pin" aria-hidden="true">{s.done ? <Icon name="check" size="sm" /> : n + 1}</span><div><h2>{s.title}{s.done ? <span className="sr-only"> (done)</span> : null}</h2>{s.detail && !(s.key === "task" && r.mine.length) ? <p className="hint">{s.detail}</p> : null}{s.key === now || s.key === "role" || (["repo", "agent", "add"].includes(s.key) && !s.done) || (s.key === "read" && r.role) || (s.key === "task" && !s.done) ? body[s.key] : null}</div></li>)}</ol>
      <p className="lfoot">{r.hidden ? <button className="lnk0" onClick={() => void act("start.hide", { show: true })}>Show these steps on Now again</button> : <button className="lnk0" onClick={() => void act("start.hide", {})}>Hide these steps</button>}</p>
    </main>
  );
}
function Connect({ org }: { org: string }) {
  // The host that serves this page also serves /api. The dev server does not, so there it is Convex itself.
  const site = import.meta.env.DEV ? import.meta.env.VITE_CONVEX_URL.replace(".convex.cloud", ".convex.site") : location.origin;
  const { toast } = useApp(), text = `lattice login --url ${site} --org ${org}\nlattice init`;
  return <div className="connect"><p className="hint">Run this in a repository, in a terminal. Your agent then sees the same list and the same pages.</p><div className="copyline"><code className="lines cmd" tabIndex={0}>{text}</code><button className="btn" onClick={() => void copyText(text).then((ok) => toast(ok ? "Copied. Paste it in a terminal." : "Could not copy it."))}><Icon name="copy" size="sm" />Copy</button></div><p className="hint">Does it say <span className="mono">lattice: command not found</span>? <a className="lnk" href="https://github.com/daveonthegit/lattice-public#install" target="_blank" rel="noreferrer">Install Lattice first</a>, once on each machine. <Link className="lnk" to="/signins">Machines signed in as you</Link></p></div>;
}
