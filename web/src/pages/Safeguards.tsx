// Safeguards: what keeps being corrected, the rules made from it, and exactly
// how much each rule is allowed to do.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link, NavLink, useLocation, useNavigate, useParams } from "react-router-dom";
import { ago, count, day, Do, Empty, file, Fold, Form, Missing, PageRow, Waiting, type PageRef } from "../bits";
import { useWho, useWhose } from "../ctx";
import { fit } from "../../../convex/lib/similar";
import { Look, More, NoMatch, Pick, Some, useLook, useParts, useShown } from "../lists";
import { useAct, useBusy, useRead, useSteady, useTitle } from "../ops";
import { Icon } from "../ui";
import type { Change } from "./Changes";

interface Correction { id: string; repo: string; ref?: string; path?: string; said: string; bad?: string; good?: string; kind: string; by: string; madeBy?: string; at: number }
/** What a trial showed, in numbers when this person may know them. */
function triedOn(t: Trial) {
  if (t.totalPast === undefined) return { finds: !t.misses, accepts: !t.complains, past: t.misses ? "Misses some past mistakes" : "Finds every past mistake", fixed: t.complains ? "Accepts some corrected versions" : "Accepts every corrected version" };
  return { finds: t.caughtPast! >= t.totalPast, accepts: t.passedFixed! >= t.totalFixed!, past: `Finds ${t.caughtPast} of ${t.totalPast} past mistakes`, fixed: `Accepts ${t.passedFixed} of ${t.totalFixed} corrected versions` };
}
interface Trial { /** Left out when some of those mistakes are in a repository this person cannot open. */ caughtPast?: number; totalPast?: number; passedFixed?: number; totalFixed?: number; misses?: boolean; complains?: boolean; known: number; scanned: number; newStopped: boolean; brokeOnce: boolean; cleanRuns: number; by: string; sha: string; at: number }
interface Guard {
  id: string; title: string; repos: string[]; cause: string; rootCause: string; method: string; methodName: string; ladder: Array<{ method: string; verdict: string; why: string }>; rule?: { pattern: string; paths: string[]; fix?: string }; command?: string; remedy: string;
  level: string; levelName: string; enforcement: { real: boolean; text: string }; trial?: Trial; by: string; at: number; startedAt?: number; history: Array<{ by: string; text: string; at: number }>; known: number; caught: number; wrong: number; corrections: number; next: Array<{ level: string; name: string; missing: string[] }>;
}
interface Exception { id: string; guard: string; repo: string; path: string; why: string; until: number; by: string; state: string; decidedBy?: string }
const RULED: Record<string, string> = { architecture: "Make the mistake impossible", type: "A type the compiler checks", lint: "A rule that reads the change", test: "A test that fails", formal: "A machine-checked model", doc: "A written reminder" };

export function GuardNav() {
  // One rule belongs to Rules; the other three have pages of their own.
  const other = /^\/(changes|safeguards\/(repos|changes|results))(\/|$)/.test(useLocation().pathname);
  return <nav className="subnav" aria-label="Safeguards">{[["/safeguards", "Rules"], ["/safeguards/repos", "Repositories"], ["/safeguards/changes", "Changes"], ["/safeguards/results", "Results"]].map(([to, name]) => <NavLink key={to} to={to!} end={to === "/safeguards" && other}>{name}</NavLink>)}</nav>;
}
/** The short name agents give a mistake, as words. */
const named = (cause: string) => cause[0]!.toUpperCase() + cause.slice(1).replace(/-/g, " ");
/** The question Now asks as well, wherever this safeguard is being looked at. */
function AskedException({ e, title }: { e: Exception; title?: string }) {
  const who = useWho();
  return <><p className="ctext">{title ? <>Let <span className="mono">{file(e.path)}</span> break “{title}”?</> : <>{who(e.by)} asks to let <span className="mono">{file(e.path)}</span> break it</>}</p><p className="cwhy">{e.why}</p>{title ? <p className="quiet small">Asked by {who(e.by, "you")} · <Link className="lnk" to={`/safeguards/${e.guard}`}>See the safeguard</Link></p> : null}
    <div className="btnrow"><Do op="guard.decide" args={{ exception: e.id, answer: "agree" }} kind="primary">Allow for {Math.max(1, Math.round((e.until - Date.now()) / 86_400_000))} days</Do><Do op="guard.decide" args={{ exception: e.id, answer: "refuse" }}>Refuse</Do></div></>;
}
const Level = ({ g }: { g: Pick<Guard, "level" | "levelName"> }) => <span className={`lvl l-${g.level}`}>{g.levelName}</span>;

function Compare({ c }: { c: Correction }) {
  return <div className="compare">{c.bad ? <div><span className="quiet small">Before</span><pre className="textview scroll" tabIndex={0}>{c.bad}</pre></div> : null}{c.good ? <div><span className="quiet small">Corrected</span><pre className="textview scroll" tabIndex={0}>{c.good}</pre></div> : null}</div>;
}
function Corrected({ c }: { c: Correction }) {
  const who = useWho(), link = c.ref && /^https:\/\//.test(c.ref);
  return <li><p>{c.said}</p><p className="quiet small">{link ? <a className="lnk" href={c.ref} target="_blank" rel="noreferrer">{c.repo}</a> : <span className="mono">{c.repo}</span>}{c.path ? <span className="mono"> {file(c.path)}</span> : null} · corrected by {who(c.by, "you")} {ago(c.at, Date.now())}{c.kind === "regression" ? " · broke something that worked" : ""}</p>{c.bad || c.good ? <Compare c={c} /> : null}</li>;
}

export function SafeguardsPage() {
  const r = useSteady(useRead<{ at: number; guards: Guard[]; patterns: Array<{ cause: string; times: number; said: string; repos: string[]; corrections: Correction[] }>; single: number; exceptions: Exception[] }>("guard.list")), look = useLook();
  useTitle("Safeguards");
  if (!r) return <main className="wide even"><GuardNav /><Waiting rows={6} label="Loading safeguards" /></main>;
  if (!r.ok) return <Missing r={r} what="page" />;
  const hit = (...x: string[]) => !look.q || x.some((t) => fit(t, look.q) < 9), guards = r.guards.filter((g) => hit(g.title, g.cause, g.rootCause, ...g.repos)), patterns = r.patterns.filter((p) => hit(named(p.cause), p.said, ...p.repos));
  const waiting = guards.filter((g) => g.level === "proposed"), on = guards.filter((g) => !["proposed", "retired"].includes(g.level)), off = guards.filter((g) => g.level === "retired"), asked = r.exceptions.filter((e) => e.state === "asked"), ready = [...asked.map((e) => ({ id: e.id, e, g: undefined })), ...waiting.map((g) => ({ id: g.id, e: undefined, g }))];
  return (
    <main className="wide even guards"><GuardNav />
      <div className="phead"><h1>Mistakes that should not come back</h1><p>When the same thing is corrected on two separate changes, an agent finds the cause and proposes a rule. You decide what the rule may do.</p></div>
      {!r.guards.length && !r.patterns.length ? <Empty title="Nothing keeps being corrected"><p>{r.single ? `${count(r.single, "correction")} so far, none of them twice.` : "Agents record corrections from reviews. You will see them here when one repeats."}</p></Empty> : null}
      {r.guards.length + r.patterns.length > 10 || look.text ? <div className="tools"><Look look={look} label="Search safeguards" /></div> : null}
      {look.q && !guards.length && !patterns.length ? <NoMatch q={look.q} onClear={() => look.set("")} /> : null}
      {ready.length ? <section className="vsec"><h2>Ready to look at{" "}<span className="n">{ready.length}</span></h2><Some all={ready} n={5}>{(rows) => <div className="cards">{rows.map(({ e, g }) => e ? <div key={e.id} className="ycard"><AskedException e={e} title={r.guards.find((g) => g.id === e.guard)?.title ?? "this rule"} /></div> : <Link key={g.id} className="ycard link" to={`/safeguards/${g.id}`}><p className="ctext">{g.title}<Level g={g} /></p><p className="cwhy">{g.rootCause}</p><p className="quiet small">Corrected {g.corrections} times · {g.trial ? triedOn(g.trial).past.replace(/^./, (x) => x.toLowerCase()) : "not tried yet"} · {g.repos.join(", ")}</p><span className="golook">See the evidence and decide<Icon name="alt-arrow-right" size="sm" /></span></Link>)}</div>}</Some></section> : null}
      {patterns.length ? <section className="vsec"><h2>Corrected again and again</h2><p className="hint">No rule covers these yet. An agent proposes one when it next works here.</p><Some all={patterns} n={10}>{(rows) => rows.map((p) => <Fold key={p.cause} title={<span className="cause"><b>{named(p.cause)}</b><span className="quiet small">Last time: {p.said}</span></span>} side={`${p.times} changes`}><ul className="corrs">{p.corrections.map((c) => <Corrected key={c.id} c={c} />)}</ul></Fold>)}</Some></section> : null}
      {on.length ? <section className="vsec"><h2>Watching now{on.length > 10 ? <>{" "}<span className="n">{on.length}</span></> : null}</h2><Some all={on} n={20}>{(rows) => <ul className="glist">{rows.map((g) => <li key={g.id}><Link to={`/safeguards/${g.id}`}><b>{g.title}</b><span className="quiet"><span className="mono">{g.repos.join(", ")}</span> · found {count(g.caught, "problem")}{g.wrong ? ` · wrong ${g.wrong === 1 ? "once" : `${g.wrong} times`}` : ""}</span></Link><span className="gend"><Level g={g} /><Icon name="alt-arrow-right" size="sm" /></span></li>)}</ul>}</Some></section> : null}
      {off.length ? <Fold key={look.q} title="Switched off" side={off.length} open={!!look.q}><Some all={off} n={20}>{(rows) => <ul className="glist">{rows.map((g) => <li key={g.id}><Link to={`/safeguards/${g.id}`}><b>{g.title}</b></Link></li>)}</ul>}</Some></Fold> : null}
    </main>
  );
}

// ---- one safeguard ---------------------------------------------------------------------

interface Shown { guard: Guard; corrections: Correction[]; since: number; hits: Array<{ id: string; repo: string; sha: string; path: string; line: number; outcome: string; wrong?: { by: string; why: string }; by: string; at: number }>; known: Array<{ repo: string; path: string }>; exceptions: Exception[]; page?: PageRef; mayDecide: boolean; totals: { hits: number; moreHits: boolean; known: number } }
const DOES: Record<string, string> = { observe: "Counts what it finds. Nobody is interrupted.", advise: "Tells the agent while it works. Nothing is stopped.", fix: "Changes the line itself, and says so.", block: "Fails the check on a new mistake." };
const DO: Record<string, string> = { observe: "Start counting", advise: "Let it advise", fix: "Let it fix", block: "Let it block" };
/** Less power than now is not a start. */
const doing = (to: string, from: string) => to === "observe" && from !== "proposed" ? "Only count" : to === "advise" && ["fix", "block"].includes(from) ? "Only advise" : DO[to];
/** A step that ends blocking for the whole team, or cannot be taken back in one step, is asked first. */
const steep = (to: string, from: string) => (to === "observe" && from === "fix") || (from === "block" && to !== "block");
const less: Record<string, string> = { observe: "agents are not told", advise: "agents are only told about it", fix: "the line is changed instead" };
/** A question in place of the button that asked for it: in view, and the keyboard goes there. */
function Asked({ children }: { children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { box.current?.scrollIntoView({ block: "center" }); box.current?.focus({ preventScroll: true }); }, []);
  return <div ref={box} className="modeform" tabIndex={-1} role="group">{children}</div>;
}
const OUTCOME: Record<string, string> = { counted: "counted", advised: "agent told", fixed: "fixed", blocked: "check failed", excepted: "exception" };

export function SafeguardPage() {
  const { id = "" } = useParams(), [every, setEvery] = useState(false), r = useSteady(useRead<Shown>("guard.show", { guard: id, ...(every ? { all: true } : {}) })), who = useWho(), whose = useWhose(), [mode, setMode] = useState<string | null>(null);
  useTitle(r?.ok ? r.guard.title : "Safeguard");
  if (!r) return <main className="wide"><GuardNav /><Waiting rows={6} /></main>;
  if (!r.ok) return <Missing r={r} what="safeguard" back={["/safeguards", "Back to Safeguards"]} />;
  const g = r.guard, t = g.trial, tried = t && triedOn(t), agent = g.by.split("/")[1];
  const wrong = r.hits.filter((h) => h.wrong).length, asked = r.exceptions.filter((e) => e.state === "asked");
  const rungs = g.next.filter((n) => n.level !== "proposed" && (n.level !== "fix" || g.rule?.fix)), then = rungs[rungs.findIndex((n) => n.level === g.level) + 1];
  // The evidence comes before the decision. A question somebody asked comes before both.
  const decide = (
      <aside className="decide" aria-label="Where it stands">
        {r.mayDecide ? asked.map((e) => <div key={e.id} className="askedex"><AskedException e={e} /></div>) : null}
        <h2><Level g={g} /></h2><p>{g.enforcement.text}</p>
        <ul className="cks">
          <li className="ck ck-ok"><Icon name="history" /><span><b>Corrected {g.corrections} times</b> <button className="lnkbtn" onClick={() => { const at = document.getElementById("evidence"); at?.querySelector("details")?.setAttribute("open", ""); at?.scrollIntoView({ block: "start" }); at?.focus({ preventScroll: true }); }}>See them</button></span></li>
          {tried ? tried.finds && tried.accepts ? null : <Proof ok={false} name={`${tried.past}, ${tried.fixed.replace(/^A/, "a")}`} /> : <Proof ok={false} name="Not tried yet" />}
          {t && !t.newStopped ? <Proof ok={false} name="New and old mistakes are not told apart" /> : null}
          {wrong ? <Proof ok={false} name={`Wrong ${wrong === 1 ? "once" : `${wrong} times`}`} /> : null}
        </ul>
        {g.level === "retired" ? null : !r.mayDecide ? <p className="hint">Someone who maintains {g.repos.join(" or ")} on GitHub decides what it may do.</p> : <>
          {then?.missing.length ? <p className="hint"><b>{then.name}</b> comes next. {then.missing.join(" ")}</p> : null}
          {then && !then.missing.length && mode !== "off" ? <p className="hint nextup"><b>{g.level === "proposed" ? "If you start it" : `Next: ${then.name.toLowerCase()}`}.</b> {then.level === "block" ? <>It then fails the check on a new mistake. <button className="lnkbtn" onClick={() => { const at = document.getElementById("may"); at?.scrollIntoView({ block: "start" }); at?.focus({ preventScroll: true }); }}>See what that does</button></> : DOES[then.level]}{then.level === "advise" && g.startedAt && Date.now() - g.startedAt < 7 * 86_400_000 ? " Better after a week of counting." : ""}</p> : null}
          {mode === "off" && !["proposed", "observe"].includes(g.level) ? <p className="hint">If it is needed again, it starts over by counting.</p> : null}
          {mode === "off" ? <Form op="guard.level" args={{ guard: g.id, level: "retired" }} fields={[{ name: "why", label: "Why?", max: 200 }]} submit={g.level === "proposed" ? "Refuse" : "Switch it off"} onDone={() => setMode(null)} onCancel={() => setMode(null)} />
            : <div className="btnrow">{then && !then.missing.length && then.level !== "block" ? <Do op="guard.level" args={{ guard: g.id, level: then.level }} kind={g.level === "proposed" ? "primary" : ""}>{DO[then.level]}</Do> : null}<button className="btn" onClick={() => setMode("off")}>{g.level === "proposed" ? "Refuse" : "Switch it off"}</button></div>}
          </>}
      </aside>
  );
  return (
    <main className="wide guards">
      <GuardNav />
      <div className={`gcols${asked.length ? "" : " after"}`}><div className="phead"><h1>{g.title}</h1><p>{g.remedy}</p>{asked.length ? null : <p className="stands"><Level g={g} /><button className="lnkbtn" onClick={() => document.querySelector(".decide")?.scrollIntoView({ block: "center" })}>{g.level === "proposed" ? "Go to the decision" : "What it does now"}</button></p>}</div>
      {asked.length ? decide : null}

      <div className="gmain">

      <section className="dsec"><h2>Why</h2><p className="lead">{g.rootCause}</p>
        {r.page ? <PageRow p={r.page} /> : null}
        <div id="evidence" tabIndex={-1}><Fold title={`Corrected ${g.corrections} times before`} open={g.level === "proposed" || (!!g.startedAt && Date.now() - g.startedAt < 86_400_000)}><Some all={r.corrections.filter((c) => !g.startedAt || c.at <= g.startedAt)}>{(rows) => <ul className="corrs">{rows.map((c) => <Corrected key={c.id} c={c} />)}</ul>}</Some></Fold></div>
        {g.startedAt ? <p className={`since ${r.since ? "warnish" : "quiet"}`}>{r.since ? `It still happened ${r.since === 1 ? "once" : `${r.since} times`} since it started. The rule needs another look.` : Date.now() - g.startedAt < 7 * 86_400_000 ? `Started ${day(g.startedAt)}. Too early to say whether it helps.` : `It has not come back since ${day(g.startedAt)}.`}</p> : null}
      </section>

      <section className="dsec"><h2>Does it work?</h2>
        {!t ? <p className="hint">Not tried yet. An agent runs <span className="mono">lattice-guard prove {g.id}</span>. It cannot start before that.</p> : <>
          <ul className="cks">
            <Proof ok={tried!.finds} name={tried!.past} text="Run on the code as it was before each correction." />
            <Proof ok={tried!.accepts} name={tried!.fixed} text="It does not complain about the right way." />
            <Proof ok={t.brokeOnce && t.cleanRuns >= 3} name={t.brokeOnce ? `Failed once on purpose, then passed ${t.cleanRuns} times` : "Not seen failing"} text="A check that never failed proves nothing." />
            <Proof ok={t.newStopped} name={t.newStopped ? "Only new mistakes count" : "New and old mistakes are not told apart"} text={g.known ? `${count(g.known, "older place")} ${g.known === 1 ? "is" : "are"} left alone.` : `Nothing in ${count(t.scanned, "file")} breaks it today.`} />
          </ul>
          <p className="quiet small">Tried by {whose(t.by, true)} {t.by.split("/")[1]} on <span className="mono">{t.sha.slice(0, 7)}</span>, {ago(t.at, Date.now())}.</p></>}
        {wrong ? <p className="warnish">People said it was wrong {wrong === 1 ? "once" : `${wrong} times`}.</p> : null}
      </section>

      {asked.length ? null : decide}

      {g.level !== "retired" ? <section className="dsec" id="may" tabIndex={-1}><h2>What it may do</h2>
        <ol className="ladder">{g.next.filter((n) => n.level !== "proposed" && (n.level !== "fix" || g.rule?.fix)).map((n) => { const here = n.level === g.level; return <li key={n.level} className={here ? "here" : ""} aria-current={here || undefined}><span className="rung" aria-hidden="true">{here ? <Icon name="check" size="sm" /> : n.missing.length ? <Icon name="lock-keyhole-minimalistic" size="sm" /> : null}</span><div><b>{n.name}</b>{here ? <span className="nowpill">Now</span> : null}<p>{n.level === "block" ? here ? g.enforcement.text : "Fails the check on a new mistake. Older places never count." : DOES[n.level]}</p>{!here && n.missing.length ? <p className="quiet small">{n.missing.join(" ")}</p> : null}</div>{here || g.level === "proposed" ? null : r.mayDecide && !n.missing.length && n.level === "block" ? mode === "block" ? null : <button className="btn" onClick={() => setMode("block")}>{DO.block}…</button> : r.mayDecide && !n.missing.length ? steep(n.level, g.level) ? mode === `less-${n.level}` ? null : <button className="btn" onClick={() => setMode(`less-${n.level}`)}>{doing(n.level, g.level)}…</button> : <Do op="guard.level" args={{ guard: g.id, level: n.level }}>{doing(n.level, g.level)}</Do> : null}
          {steep(n.level, g.level) && mode === `less-${n.level}` ? <Asked><h3>{doing(n.level, g.level)}?</h3><div className="hint"><p>{g.level === "block" ? "A new mistake no longer fails the check" : "It no longer corrects lines"}, and {less[n.level]}. That starts at once, for everyone.</p>{n.level === "observe" ? <p>There is no way straight back: it has to advise again before it may {g.level === "block" ? "block" : "fix"}.</p> : null}</div><div className="btnrow"><Do op="guard.level" args={{ guard: g.id, level: n.level }} kind="primary" onDone={() => setMode(null)}>{doing(n.level, g.level)}</Do><button className="btn ghost" onClick={() => setMode(null)}>Cancel</button></div></Asked> : null}
          {n.level === "block" && mode === "block" && !here ? <Asked><h3>Let it block?</h3><div className="hint"><p>A new mistake in {g.repos.join(" or ")} fails the check until it is corrected or excepted.</p><p>{g.known ? `${count(g.known, "older place")} never ${g.known === 1 ? "counts" : "count"}.` : "No older place breaks it today."}</p><p>So far it found {count(g.caught, "problem")}{wrong ? ` and was wrong ${wrong === 1 ? "once" : `${wrong} times`}` : " and nobody said it was wrong"}.</p></div><div className="btnrow"><Do op="guard.level" args={{ guard: g.id, level: "block" }} kind="primary" onDone={() => setMode(null)}>{DO.block}</Do><button className="btn ghost" onClick={() => setMode(null)}>Cancel</button></div></Asked> : null}</li>; })}</ol>
      </section> : null}

      {r.hits.length ? <section className="dsec"><h2>What it found{" "}<span className="n">{r.totals.moreHits ? "300 or more" : r.totals.hits}</span></h2><ul className="hits">{r.hits.map((h) => <Hit key={h.id} h={h} />)}</ul>{r.totals.hits > r.hits.length ? <button className="more" onClick={() => setEvery(true)}>Show {r.totals.hits - r.hits.length} more</button> : null}{r.totals.moreHits && every ? <p className="hint">The newest 300 are shown.</p> : null}</section> : null}
      {g.level !== "proposed" || r.exceptions.length ? <section className="dsec"><h2>Exceptions</h2>{r.exceptions.length ? <Some all={r.exceptions}>{(rows) => <ul className="excs">{rows.map((e) => <li key={e.id}><div><span className="mono">{e.path}</span><p>{e.why}</p><span className="quiet small">{who(e.by)} · {e.state === "asked" ? "not decided" : e.state === "refused" ? "refused" : e.until > Date.now() ? `until ${day(e.until)}` : "ended"}</span></div></li>)}</ul>}</Some> : <p className="calm">None. An exception is for one file and ends by itself.</p>}
        {mode === "except" ? <div className="modeform"><Form op="guard.except" args={{ guard: g.id }} fields={[...(g.repos.length > 1 ? [{ name: "repo", label: "Repository", kind: "pick" as const, value: g.repos[0], options: g.repos.map((x): [string, string] => [x, x]) }] : []), { name: "path", label: "File" }, { name: "why", label: "Why is this one different?", kind: "text", max: 280 }]} map={(v) => ({ repo: g.repos[0], ...v })} submit="Ask" onDone={() => setMode(null)} onCancel={() => setMode(null)} /></div> : <button className="btn ghost sm" onClick={() => setMode("except")}>Ask for one</button>}</section> : null}
      <div className="folds">
        <Fold title="Why this kind of rule" side={g.methodName}><p className="hint">Stronger ways come first, because nobody has to remember them.</p><ol className="tried">{g.ladder.map((l) => <li key={l.method} className={l.verdict === "chosen" ? "chosen" : ""}><b>{RULED[l.method] ?? l.method}</b>{l.verdict === "chosen" ? <span className="trust t-verified"><Icon name="check-circle" size="sm" />Chosen</span> : <p>{l.why}</p>}</li>)}</ol></Fold>
        <Fold title="The rule itself">{g.rule ? <dl className="kv"><dt>Finds</dt><dd><code>{g.rule.pattern}</code></dd><dt>In</dt><dd>{g.rule.paths.length ? g.rule.paths.map((p) => <code key={p}>{p}</code>) : "every file"}</dd>{g.rule.fix ? <><dt>Replaces with</dt><dd><code>{g.rule.fix}</code></dd></> : null}</dl> : null}{g.command ? <pre className="textview scroll" tabIndex={0}>{g.command}</pre> : null}</Fold>
        <Fold title="History" side={g.history.length}><Some all={[...g.history].reverse()} n={20}>{(rows) => <ul className="hist">{rows.map((h, n) => <li key={n}><b>{who(h.by)}</b> {h.text}<time>{ago(h.at, Date.now())}</time></li>)}</ul>}</Some></Fold>
      </div>
      <p className="quiet small lfoot">Proposed by {whose(g.by, true)} {agent}, {day(g.at)}.</p>
      </div></div>
    </main>
  );
}
const Proof = ({ ok, name, text }: { ok: boolean; name: string; text?: string }) => <li className={`ck ck-${ok ? "ok" : "failed"}`}><Icon name={ok ? "check-circle" : "danger-triangle"} /><span><b>{name}</b><span className="sr-only">{ok ? ": yes." : ": not yet."}</span>{text ? <small>{text}</small> : null}</span></li>;

function Hit({ h }: { h: Shown["hits"][number] }) {
  const [say, setSay] = useState(false);
  return <li><div><Link className="mono lnk" to={`/changes/${h.repo}/${h.sha}`}>{file(h.path)}:{h.line}</Link><span className="quiet small">{OUTCOME[h.outcome] ?? h.outcome} · {h.repo} · {ago(h.at, Date.now())}</span>{h.wrong ? <p className="warnish">Wrong here: {h.wrong.why}</p> : null}</div>{!h.wrong && h.outcome !== "excepted" && !say ? <button className="btn ghost sm" onClick={() => setSay(true)}>It was wrong</button> : null}{say && !h.wrong ? <div className="modeform"><Form op="guard.wrong" args={{ hit: h.id }} fields={[{ name: "why", label: "Why is this line fine?", max: 280, hint: "The rule gets no more power until it is corrected." }]} submit="Send" onDone={() => setSay(false)} onCancel={() => setSay(false)} /></div> : null}</li>;
}

// ---- what a repository expects -------------------------------------------------------------

interface Profile { repo: string; mayDecide: boolean; required?: boolean; requiredCheckedAt?: number; updatedBy?: string; revision: number; checks: Array<{ id: string; name: string; does: string; level: string; levelName: string; from: string; enforcement: { real: boolean; text: string } }>; commands: string[]; bounds: Array<{ from: string; never: string; why: string }>; risk: Array<{ path: string; why: string }>; debt: string[]; repos: string[] }
export function ProfilePage() {
  const { repo = "" } = useParams(), nav = useNavigate(), r = useSteady(useRead<Profile>("guard.profile", repo ? { repo } : {})), act = useAct(), [busy, run] = useBusy(), [edit, setEdit] = useState<string | null>(null);
  useTitle(repo ? `${repo} safeguards` : "Default safeguards");
  if (!r) return <main className="wide even"><GuardNav /><Waiting /></main>;
  if (!r.ok) return <Missing r={r} what="repository" back={["/safeguards/repos", "Every repository"]} />;
  const pairs = (key: string, a: string, b: string) => (v: Record<string, unknown>) => ({ [key]: ((v[key] as string[]) ?? []).map((l) => { const [x, ...why] = l.split(" — "); const [f, n] = x!.split(" -> "); return b ? { [a]: f?.trim(), [b]: n?.trim() ?? "", why: why.join(" — ").trim() } : { [a]: x!.trim(), why: why.join(" — ").trim() }; }) });
  return (
    <main className="wide even guards"><GuardNav />
      <div className="profcols">{r.repos.length > 12 ? <div className="repolist"><Pick label="Repository" value={repo} options={[["", "Every repository"], ...r.repos.map((x): [string, string] => [x, x])]} onPick={(x) => nav(x ? `/safeguards/repos/${x}` : "/safeguards/repos")} /></div> : <nav className="repolist" aria-label="Repository"><NavLink to="/safeguards/repos" end>Every repository</NavLink>{r.repos.map((x) => <NavLink key={x} className="mono" to={`/safeguards/repos/${x}`}>{x}</NavLink>)}</nav>}
        <div>
          <div className="phead"><h1>{r.repo ? <span className="mono">{r.repo}</span> : "Every repository"}</h1><p>{r.repo ? (r.required === true ? "GitHub refuses to merge when a blocking check fails here." : r.required === false ? "GitHub would still merge when a blocking check fails: lattice-safeguards is not a required check here." : "Not known yet whether GitHub enforces the check here.") : "Used where a repository has not chosen for itself. A default can count or advise, never block."}</p></div>
          <ul className="profile">{r.checks.map((k) => <li key={k.id}><div><b>{k.name}</b><p>{k.does}</p>{k.level === "block" && !k.enforcement.real ? <p className="warnish small">{k.enforcement.text}</p> : null}</div>
            {r.mayDecide ? <select className="field" aria-label={k.name} aria-disabled={busy} value={k.level} onChange={(e) => { const level = e.target.value; void run(() => act("guard.set", { repo: r.repo, check: k.id, level })); }}><option value="observe">Counts only</option><option value="advise">Advises</option>{r.repo || k.level === "block" ? <option value="block">Blocks</option> : null}</select> : <span className="lvl">{k.levelName}</span>}
            <span className="quiet small">{r.repo ? (k.from === "repo" ? "Chosen here" : "Default") : ""}</span></li>)}</ul>
          {!r.mayDecide ? <p className="hint">Someone who maintains {r.repo || "every connected repository"} on GitHub can change this.</p> : null}
          {r.repo ? <>
            <Part title="Must pass" empty="No command yet. The tests an agent runs are its own choice." list={r.commands.map((c) => <code key={c}>{c}</code>)} open={edit === "commands"} may={r.mayDecide} onEdit={() => setEdit("commands")}><Form op="guard.set" args={{ repo: r.repo }} fields={[{ name: "commands", label: "One command per line", kind: "lines", value: r.commands.join("\n"), optional: true }]} submit="Save" onDone={() => setEdit(null)} onCancel={() => setEdit(null)} /></Part>
            <Part title="Areas that stay apart" empty="None declared." list={r.bounds.map((b) => <span key={b.from + b.never}><code>{b.from}</code> never uses <code>{b.never}</code>{b.why ? <span className="quiet"> {b.why}</span> : null}</span>)} open={edit === "bounds"} may={r.mayDecide} onEdit={() => setEdit("bounds")}><Form op="guard.set" args={{ repo: r.repo }} map={pairs("bounds", "from", "never")} fields={[{ name: "bounds", label: "One per line", kind: "lines", optional: true, hint: "src/ui/** -> src/db/** — why", value: r.bounds.map((b) => `${b.from} -> ${b.never}${b.why ? ` — ${b.why}` : ""}`).join("\n") }]} submit="Save" onDone={() => setEdit(null)} onCancel={() => setEdit(null)} /></Part>
            <Part title="Places that need more care" empty="None declared. A change here counts as high risk." list={r.risk.map((b) => <span key={b.path}><code>{b.path}</code>{b.why ? <span className="quiet"> {b.why}</span> : null}</span>)} open={edit === "risk"} may={r.mayDecide} onEdit={() => setEdit("risk")}><Form op="guard.set" args={{ repo: r.repo }} map={pairs("risk", "path", "")} fields={[{ name: "risk", label: "One per line", kind: "lines", optional: true, hint: "src/billing/** — money moves here", value: r.risk.map((b) => `${b.path}${b.why ? ` — ${b.why}` : ""}`).join("\n") }]} submit="Save" onDone={() => setEdit(null)} onCancel={() => setEdit(null)} /></Part>
            <Part title="Known debt" empty="None written down." list={r.debt.map((d) => <span key={d}>{d}</span>)} open={edit === "debt"} may={r.mayDecide} onEdit={() => setEdit("debt")}><Form op="guard.set" args={{ repo: r.repo }} fields={[{ name: "debt", label: "One per line", kind: "lines", optional: true, value: r.debt.join("\n") }]} submit="Save" onDone={() => setEdit(null)} onCancel={() => setEdit(null)} /></Part></> : null}
        </div></div>
    </main>
  );
}
function Part({ title, list, empty, open, may, onEdit, children }: { title: string; list: React.ReactNode[]; empty: string; open: boolean; may: boolean; onEdit: () => void; children: React.ReactNode }) {
  return <section className="dsec part"><div className="yhead"><h2>{title}</h2>{may && !open ? <button className="btn ghost sm" onClick={onEdit} aria-label={`Edit: ${title}`}>Edit</button> : null}</div>{open ? <div className="modeform">{children}</div> : list.length ? <ul className="plainlist">{list.map((x, n) => <li key={n}>{x}</li>)}</ul> : <p className="calm">{empty}</p>}</section>;
}

// ---- results and recent changes ----------------------------------------------------------------

interface Metrics { days: number; countedFrom?: number; effect: Array<{ id: string; title: string; before: number; after: number; perMonthBefore: number; perMonthAfter: number; days: number; caught: number; wrong: number; enough: boolean }>; numbers: { recurred: { n: number; of: number }; regressions: number; caught: number; wrong: number; exceptions: { open: number; asked: number }; rework: { n: number; of: number }; firstPass: { percent: number | null; n: number; of: number }; verified: { n: number; of: number } } }
export function ResultsPage() {
  const [days, setDays] = useState(90), r = useSteady(useRead<Metrics>("guard.metrics", { days })), [effects, rest] = useShown(r?.ok ? r.effect : [], 20);
  useTitle("Results");
  if (!r) return <main className="wide even"><GuardNav /><Waiting /></main>;
  if (!r.ok) return <Missing r={r} what="page" />;
  const n = r.numbers, top = Math.max(1, ...r.effect.flatMap((e) => [e.perMonthBefore, e.perMonthAfter]));
  const rows: Array<[string, string, string]> = [
    ["Came back anyway", String(n.recurred.n), n.recurred.of ? `of ${count(n.recurred.of, "correction")} were for something a rule should have stopped` : "no corrections in this time"],
    ["Broke something that worked", String(n.regressions), n.regressions === 1 ? "correction was for a regression" : "corrections were for a regression"],
    ["Right the first time", n.firstPass.percent === null ? "–" : `${n.firstPass.percent}%`, n.firstPass.of ? `${n.firstPass.n} of ${n.firstPass.of} reviewed changes were approved on the first review` : "no reviewed change merged yet"],
    ["Done again", String(n.rework.n), n.rework.of ? `${n.rework.n === 1 ? "change" : "changes"} sent back or reopened, ${n.rework.of} merged` : "nothing merged yet"],
    ["Found by a rule", String(n.caught), n.wrong ? `and wrong ${n.wrong === 1 ? "once" : `${n.wrong} times`}` : "and never said to be wrong"],
    ["Exceptions open", String(n.exceptions.open), n.exceptions.asked ? `${n.exceptions.asked} more asked for` : "each ends by itself"],
    ["Confirmed by GitHub", `${n.verified.n}/${n.verified.of}`, "checked revisions; the rest were reported from someone’s machine"],
  ];
  const known = r.effect.filter((e) => e.enough), sum = (pick: (e: Metrics["effect"][number]) => number) => Math.round(10 * known.reduce((t, e) => t + pick(e), 0)) / 10;
  const was = sum((e) => e.perMonthBefore), now = sum((e) => e.perMonthAfter), late = r.effect.length - known.length;
  const told = !known.length ? "Too early to say. Every rule started less than a month ago." : <><b>{now < was ? "Yes." : now === was ? "No change yet." : "Not yet."}</b> {known.length === 1 ? "This mistake" : `${known.length} mistakes`} came up <b>{was}</b> times a month before {known.length === 1 ? "its rule" : "their rules"}, and <b>{now}</b> since.{late ? ` ${late} more ${late === 1 ? "is" : "are"} too new to judge.` : ""}</>;
  return (
    <main className="wide even guards"><GuardNav />
      <div className="phead row-h"><div><h1>Is it helping?</h1><p>How often each mistake was corrected, before its rule and since.</p></div><div className="filters" role="group" aria-label="How far back">{[30, 90, 365].map((d) => <button key={d} aria-pressed={days === d} onClick={() => setDays(d)}>{d === 365 ? "A year" : `${d} days`}</button>)}</div></div>
      {r.effect.length ? <p className="verdictline">{told}</p> : null}
      {r.effect.length ? <div className="tbl"><table className="effect"><thead><tr><th>Mistake</th><th>Corrections a month</th><th>Found</th></tr></thead><tbody>{effects.map((e) => <tr key={e.id}><td><Link className="lnk" to={`/safeguards/${e.id}`}>{e.title}</Link>{!e.enough ? <span className="quiet small">Only {count(e.days, "day")} so far. Too early to say.</span> : null}</td>
        <td><span className="bars"><span><i className="was" style={{ width: `${(100 * e.perMonthBefore) / top}%` }} /><span>{e.perMonthBefore} before</span></span><span><i style={{ width: `${(100 * e.perMonthAfter) / top}%` }} /><span>{e.perMonthAfter} since</span></span></span></td><td>{e.caught}{e.wrong ? <span className="quiet"> · {e.wrong} wrong</span> : null}</td></tr>)}</tbody></table>{rest}</div> : <Empty title="No rule has started yet"><p>Start one, and its effect shows here after a few weeks.</p></Empty>}
      <dl className="numbers">{rows.map(([name, value, text]) => <div key={name}><dt>{name}</dt><dd><b>{value}</b><span>{text}</span></dd></div>)}</dl>
      {r.countedFrom ? <p className="hint">So much happened that these numbers only count what is newer than {day(r.countedFrom)}.</p> : null}
    </main>
  );
}

export function ChangesPage() {
  const p = useParts<Change & { id: string }>("change.show", {}, (x) => (x.changes as Change[]).map((c) => ({ ...c, id: `${c.repo} ${c.sha}` }))), r = p.first, rows = p.rows, who = useWho();
  useTitle("Changes");
  return (
    <main className="wide even guards"><GuardNav /><div className="phead"><h1>Checked changes</h1><p>Each result belongs to one exact revision. New commits start again.</p></div>
      {!r ? <Waiting /> : !r.ok ? <Empty title="The changes could not be shown"><p>{r.say}</p></Empty> : !rows.length ? <Empty title="Nothing was checked yet"><p>An agent runs <span className="mono">lattice-guard check</span> before it asks for a review.</p></Empty> : <ul className="glist">{rows.map((c) => { const bad = c.needs.filter((n) => n.state === "failed").length, ok = c.needs.filter((n) => n.state === "ok" || n.state === "note").length; return <li key={c.repo + c.sha}><Link to={`/changes/${c.repo}/${c.sha}`}><b>{c.title ?? (c.old ? "Earlier revision" : `Change in ${c.repo}`)}</b><span className="quiet"><span className="mono">{c.repo} {c.sha.slice(0, 7)}</span> · {who(c.by)} · <span className="nowrap">{ago(c.at, Date.now())}</span>{c.old ? " · newer commits exist" : ""}</span></Link><span className={bad ? "wrongish" : "quiet"}>{bad ? count(bad, "problem") : ok === c.needs.length ? "All checks passed" : `${ok} of ${c.needs.length} checks reported`}</span></li>; })}</ul>}
      <More p={p} one="change" />{!p.more && r?.ok && r.newestOnly ? <p className="hint">The newest {String(r.newestOnly)} checks are kept in this list. Older ones are with their assignments.</p> : null}
    </main>
  );
}

// ---- what Lattice does by itself -----------------------------------------------------------------

export function AutomationsPage() {
  const r = useSteady(useRead<{ automations: Array<{ key: string; name: string; does: string; otherwise: string; on: boolean; by?: string; at?: number }>; recent: Array<{ at: number; text: string; item: { id: string; title: string } }> }>("auto.list")), act = useAct(), who = useWho();
  useTitle("Automatic");
  if (!r) return <main className="wide even"><Waiting /></main>;
  if (!r.ok) return <Missing r={r} what="page" />;
  return (
    <main className="wide even"><div className="phead"><h1>What happens by itself</h1><p>Routine coordination nobody should have to do. A person can turn each one off.</p></div>
      <div className="roadcols"><ul className="autos">{r.automations.map((a) => <li key={a.key}><div><b id={`au-${a.key}`}>{a.name}</b><p>{a.on ? a.does : a.otherwise}</p>{a.by && a.at ? <span className="quiet small">{who(a.by)}, {day(a.at)}</span> : null}</div><button role="switch" aria-checked={a.on} aria-labelledby={`au-${a.key}`} className="switch" onClick={() => void act("auto.set", { key: a.key, on: !a.on }, { undo: { op: "auto.set", args: { key: a.key, on: a.on } } })}><i /></button></li>)}</ul>
        <aside className="roadside"><section><h2>Done lately</h2>{r.recent.length ? <ul className="held">{r.recent.slice(0, 8).map((x, n) => <li key={n}><Link to={`/a/${x.item.id}`}><b>{x.item.title}</b><span>{x.text} · {ago(x.at, Date.now())}</span></Link></li>)}</ul> : <p className="calm">Nothing yet.</p>}<Link className="lnk small" to="/activity?by=lattice">Everything it did</Link></section>
          <section><h2>Kept for people</h2><p className="hint">Giving a safeguard more power, exceptions and these switches. An agent can only ask.</p><Link className="btn" to="/approvals">What agents asked for</Link></section></aside></div>
    </main>
  );
}
