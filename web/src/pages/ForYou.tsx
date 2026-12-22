// Everything that waits for this person, answered in place. News is below it
// and never mixed in: a list of things to do is only useful if all of it is.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { ago, count, Do, Empty, Face, Fold, Waiting } from "../bits";
import { WordsAnswer, yesOrNo } from "../Answer";
import { useApp, useNamed, useWho, useWhose } from "../ctx";
import { useAct, useBusy, useRead, useSteady } from "../ops";
import { Icon } from "../ui";

type About = { id: string; title: string } | undefined;
export interface Inbox {
  at: number; count: number; unread: number;
  asks: Array<{ id: string; from: string; to: string; text: string; reply?: string; state: string; can: string; at: number; about: About }>;
  requests: Array<{ id: string; kind: string; text: string; about: About; from: string; late: boolean; at: number }>;
  offers: Array<{ id: string; title: string; note?: string; from: string; at: number }>;
  approvals: Array<{ id: string; text: string; why?: string; link?: string; yes: string; byActor: string; mine: boolean; at: number }>;
  yours?: Array<{ id: string; n: number | null; title: string; kind: string }>;
  exceptions: Array<{ id: string; guard: string; title: string; repo: string; path: string; why: string; by: string; until: number }>;
  notices: Array<{ id: string; kind: string; text: string; itemId?: string; link?: string; at: number; read: boolean; by: string }>;
}

export function ForYou({ compact, bare }: { compact?: boolean; bare?: boolean }) {
  const { names } = useApp();
  const inbox = useSteady(useRead<Inbox>("inbox.list")), start = useRead("start.show");
  if (!inbox) return compact ? null : <div className="you"><h2>For you</h2><Waiting rows={3} label="Loading what needs you" /></div>;
  if (!inbox.ok) return null;
  const mine = inbox.approvals.filter((a) => a.mine), n = inbox.asks.length + inbox.requests.length + inbox.offers.length + mine.length + inbox.exceptions.length + (inbox.yours?.length ?? 0);
  // With nothing on the list either, the list below says how to begin.
  if (bare && compact && !n) return null;
  const steps = !(bare && !compact) && start?.ok && !start.hidden && !start.complete ? (start.steps as Array<{ title: string; done: boolean }>) : null;
  const todo = steps?.find((s) => !s.done);
  const start1 = todo ? <Link className="startline" to="/start"><span className="ring" style={{ ["--p" as string]: `${(100 * steps!.filter((s) => s.done).length) / steps!.length}%` }} /><span><b>First steps</b><span className="quiet">{compact ? `${steps!.filter((s) => s.done).length}/${steps!.length}` : `Next: ${todo.title.toLowerCase()}`}</span></span><Icon name="alt-arrow-right" size="sm" /></Link> : null;
  return (
    <div className={`you${compact ? " compact" : ""}`}>
      <div className="yhead"><h2>For you{n ? <>{" "}<span className="n">{n}</span></> : null}</h2><span className="ylinks">{compact ? <a className="quiet lnk0" href="#work">Active work<Icon name="alt-arrow-down" size="sm" /></a> : null}{Object.keys(names ?? {}).length > 1 ? <Link className="quiet lnk0" to="/asks?new=1">{compact ? "Ask" : "Ask a teammate"}</Link> : null}</span></div>
      {n === 0 ? <p className="calm" tabIndex={-1}><Icon name="check-circle" size="sm" />Nothing waits for you.</p> : null}
      <Cards one={!!compact} cards={[
        ...inbox.offers.map((o) => [o.id, o.title, <Offer key={o.id} o={o} now={inbox.at} />] as const),
        ...inbox.asks.map((a) => [a.id, a.text, <Ask key={a.id} a={a} now={inbox.at} />] as const),
        ...inbox.requests.map((r) => [r.id, r.text, <Request key={r.id} r={r} now={inbox.at} />] as const),
        ...mine.map((a) => [a.id, a.text, <Decide key={a.id} a={a} now={inbox.at} />] as const),
        ...inbox.exceptions.map((e) => [e.id, `Let ${e.path} break “${e.title}”?`, <Exception key={e.id} e={e} />] as const),
        ...(inbox.yours ?? []).map((y) => [y.id, y.title, <Yours key={y.id} y={y} />] as const),
      ]} />
      {compact ? <><div className="pair">{start1}<News inbox={inbox} compact /></div><Branches /></> : <>{start1}<Branches /><News inbox={inbox} /></>}
    </div>
  );
}

/** On a small screen one card is open at a time, so the list below stays in reach. */
function Cards({ cards, one }: { cards: Array<readonly [string, string, ReactNode]>; one: boolean }) {
  const [picked, pick] = useState<string>();
  const open = cards.some(([id]) => id === picked) ? picked : cards[0]?.[0];
  const box = useRef<HTMLDivElement>(null), inside = useRef(false), ids = cards.map(([id]) => id).join();
  useEffect(() => {
    const at = (e: FocusEvent) => { inside.current = !!(e.target as Element).closest?.(".cwrap"); };
    document.addEventListener("focusin", at); return () => document.removeEventListener("focusin", at);
  }, []);
  // The answered card goes away. The keyboard goes on to the next one.
  useEffect(() => {
    if (!inside.current || (document.activeElement ?? document.body) !== document.body) return;
    box.current?.querySelector<HTMLElement>(".cwrap.on")?.focus({ preventScroll: true });
    if (!cards.length) document.querySelector<HTMLElement>(".you .calm")?.focus({ preventScroll: true });
  }, [ids]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!cards.length) return null;
  return <div ref={box} className="cards">{cards.map(([id, text, card]) => <div key={id} tabIndex={-1} role="group" aria-label={text} className={`cwrap${id === open ? " on" : ""}${one && id !== open ? " shut" : ""}`}>{card}{one && id !== open ? <Icon name="alt-arrow-down" size="sm" /> : null}{one && id !== open ? <button className="cover" aria-label={`Show: ${text}`} onClick={() => pick(id)} /> : null}</div>)}</div>;
}

function Head({ by, verb, at, now }: { by: string; verb: string; at: number; now: number }) {
  const who = useWho(), whose = useWhose(), agent = by.split("/")[1];
  return <div className="chead"><Face login={by.split("/")[0]} /><span><b>{agent && agent !== "web" ? `${whose(by)} ${agent}` : who(by)}</b> {verb}</span><time>{ago(at, now)}</time></div>;
}
const About = ({ a }: { a: About }) => (a ? <Link className="cabout" to={`/a/${a.id}`}>{a.title}<Icon name="alt-arrow-right" size="sm" /></Link> : null);

export function Ask({ a, now, here }: { a: Inbox["asks"][number]; now: number; here?: boolean }) {
  const act = useAct(), [busy, run] = useBusy(), [own, setOwn] = useState(false), [text, setText] = useState("");
  const say = (answer: string, more = {}) => run(() => act("ask.answer", { ask: a.id, answer, ...more }));
  const settle = a.can === "settle";
  return (
    <article className="ycard ask">
      <Head by={settle ? a.to : a.from} verb={settle ? "suggests something else" : a.to === "@all" ? "asks everyone" : "asks you"} at={a.at} now={now} />
      {settle ? <p className="qwas">You asked: {a.text}</p> : null}
      <p className="ctext">{settle ? a.reply : a.text}</p>
      {here ? null : <About a={a.about} />}
      {!settle && !yesOrNo(a.text) ? <WordsAnswer ask={a.id} /> : own ? <div className="own"><label htmlFor={`o-${a.id}`}>Your answer</label><textarea id={`o-${a.id}`} className="field" rows={2} autoFocus maxLength={280} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); setOwn(false); } }} />
        <div className="btnrow"><button className="btn primary" aria-disabled={busy} onClick={() => { if (text.trim()) void say("counter", { text }); }}>Send</button><button className="btn ghost" onClick={() => setOwn(false)}>Cancel</button></div></div>
        : <div className="btnrow"><button className="btn primary" aria-disabled={busy} onClick={() => void say("yes")}>{settle ? "Agree" : "Yes"}</button><button className="btn" aria-disabled={busy} onClick={() => void say("no")}>No</button>{settle ? null : <button className="btn" onClick={() => setOwn(true)}>Answer in words</button>}</div>}
    </article>
  );
}

function Request({ r, now }: { r: Inbox["requests"][number]; now: number }) {
  const act = useAct(), named = useNamed(), [busy, run] = useBusy(), [cannot, setCannot] = useState(false), [note, setNote] = useState("");
  return (
    <article className="ycard">
      <Head by={r.from} verb={r.late ? "still needs this" : "needs this from you"} at={r.at} now={now} />
      <p className="ctext">{named(r.text)}</p><About a={r.about} />
      {cannot ? <div className="own"><label htmlFor={`c-${r.id}`}>Why not? They then choose another way.</label><input id={`c-${r.id}`} className="field" autoFocus maxLength={280} value={note} onChange={(e) => setNote(e.target.value)} />
        <div className="btnrow"><button className="btn primary" aria-disabled={busy} onClick={() => void run(() => act("request.answer", { request: r.id, answer: "cannot", note }))}>Send</button><button className="btn ghost" onClick={() => setCannot(false)}>Cancel</button></div></div>
        : <div className="btnrow"><button className="btn primary" aria-disabled={busy} onClick={() => void run(() => act("request.answer", { request: r.id, answer: "done" }))}>Done</button><button className="btn" onClick={() => setCannot(true)}>I can’t</button></div>}
    </article>
  );
}

const Offer = ({ o, now }: { o: Inbox["offers"][number]; now: number }) => (
  <article className="ycard"><Head by={o.from} verb="offers you this" at={o.at} now={now} /><p className="ctext">{o.title}</p>{o.note ? <p className="cwhy">{o.note}</p> : null}
    <div className="btnrow"><Do op="item.accept" args={{ id: o.id }} kind="primary">Accept</Do><Do op="item.accept" args={{ id: o.id, pass: true }}>Pass</Do><Link className="btn ghost" to={`/a/${o.id}`}>Open</Link></div></article>
);
export const Decide = ({ a, now }: { a: Inbox["approvals"][number]; now: number }) => (
  <article className="ycard"><Head by={a.byActor} verb={a.yes === "Agree" ? "asks you to decide" : `asks: ${a.yes.toLowerCase()}?`} at={a.at} now={now} /><p className="ctext">{a.text}</p>{a.why ? <p className="cwhy">{a.why}</p> : null}
    <div className="btnrow"><Do op="approval.decide" args={{ approval: a.id, answer: "agree" }} kind="primary">{a.yes}</Do><Do op="approval.decide" args={{ approval: a.id, answer: "refuse" }}>Refuse</Do>{a.link ? <Link className="cabout" to={a.link}>See the details<Icon name="alt-arrow-right" size="sm" /></Link> : null}</div></article>
);
const Exception = ({ e }: { e: Inbox["exceptions"][number] }) => {
  const who = useWho();
  return <article className="ycard"><div className="chead"><Face login={e.by.split("/")[0]} /><span><b>{who(e.by)}</b> asks for an exception</span></div><p className="ctext">Let <span className="mono">{e.path.split("/").pop()}</span> break “{e.title}”?</p><p className="cwhy">{e.why}</p>
    <div className="btnrow"><Do op="guard.decide" args={{ exception: e.id, answer: "agree" }} kind="primary">Allow for {Math.max(1, Math.round((e.until - Date.now()) / 86_400_000))} days</Do><Do op="guard.decide" args={{ exception: e.id, answer: "refuse" }}>Refuse</Do><Link className="cabout" to={`/safeguards/${e.guard}`}>See the safeguard<Icon name="alt-arrow-right" size="sm" /></Link></div></article>;
};

/** Your own work that stands still until you do something. */
const YOURS: Record<string, [string, string]> = { connect: ["No agent is on it yet", "Start your agent"], silent: ["Your agent went quiet", "Look at it"] };
const Yours = ({ y }: { y: NonNullable<Inbox["yours"]>[number] }) => (
  <article className="ycard"><div className="chead"><Icon name={y.kind === "silent" ? "clock-circle" : "code-square"} /><span><b>{y.n ? `#${y.n} ` : ""}is yours</b> {YOURS[y.kind]?.[0].toLowerCase()}</span></div><p className="ctext">{y.title}</p>
    <div className="btnrow"><Link className="btn primary" to={`/a/${y.id}`}>{YOURS[y.kind]?.[1] ?? "Open"}</Link></div></article>
);

/** A branch of yours nobody announced: which assignment is it? */
function Branches() {
  const { viewer } = useApp(), rows = useRead<{ branches: Array<{ id: string; repo: string; branch?: string; pr?: string; by: string; at: number }> }>("branch.list"), stack = useRead("stack.list", { filter: "mine" });
  const act = useAct();
  const mine = rows?.ok ? rows.branches.filter((b) => b.by === viewer) : [];
  if (!mine.length || !stack?.ok) return null;
  return <Fold title={count(mine.length, "branch is not linked", "branches are not linked")}>{mine.slice(0, 4).map((b) => <div key={b.id} className="brow"><span className="mono">{b.branch ?? b.pr}</span><select className="field" aria-label={`Assignment for ${b.branch ?? b.pr}`} defaultValue="" onChange={(e) => { if (e.target.value === "hide") void act("branch.hide", { id: b.id }); else if (e.target.value) void act("branch.match", { id: b.id, item: e.target.value }); }}><option value="">Which assignment?</option>{stack.items.map((i: { id: string; title: string }) => <option key={i.id} value={i.id}>{i.title}</option>)}<option value="hide">None of these</option></select></div>)}</Fold>;
}

function News({ inbox, compact }: { inbox: Inbox; compact?: boolean }) {
  const act = useAct(), named = useNamed(), [all, setAll] = useState(false);
  // What already has a card above is not news as well.
  const news = inbox.notices.filter((n) => !["approval", "exception", "ask", "request", "offer"].includes(n.kind));
  const fresh = news.filter((n) => !n.read), list = all ? news : fresh.slice(0, 5);
  if (!news.length) return null;
  if (compact && !all) return <button className="newsline" onClick={() => setAll(true)}><span>What changed</span><span className="n">{fresh.length || "Nothing new"}</span><Icon name="alt-arrow-right" size="sm" /></button>;
  return (
    <section className="news">
      <div className="yhead"><h3>What changed{fresh.length ? <>{" "}<span className="n">{fresh.length}</span></> : null}</h3>{fresh.length ? <button className="quiet lnk0" onClick={() => void act("inbox.seen", {}, { quiet: true })}>Mark as read</button> : null}</div>
      {!fresh.length && !all ? <p className="calm">You are up to date.</p> : null}
      <ul>{list.map((n) => { const to = n.itemId ? `/a/${n.itemId}` : n.link; const body = <><span className={`ndot${n.read ? " read" : ""}`} aria-hidden="true" /><span>{named(n.text)}</span><time>{ago(n.at, inbox.at).replace(" ago", "")}</time></>; return <li key={n.id}>{to ? <Link to={to} onClick={() => void act("inbox.seen", { ids: [n.id] }, { quiet: true })}>{body}</Link> : <div>{body}</div>}</li>; })}</ul>
      {!all && news.length > list.length ? <button className="more" onClick={() => setAll(true)}>{fresh.length > list.length ? `${fresh.length - list.length} more` : "Earlier"}</button> : null}
    </section>
  );
}

export function ApprovalPage() { return <main className="wide"><Approvals /></main>; }
function Approvals() {
  const r = useRead("approval.list");
  if (!r) return <Waiting />;
  const rows = (r.ok ? r.approvals : []) as Array<Inbox["approvals"][number] & { state: string; note?: string }>;
  const open = rows.filter((a) => a.state === "open"), old = rows.filter((a) => a.state !== "open");
  return <><div className="phead"><h1>Decisions agents asked for</h1><p>These few things are kept for people. Everything else an agent may do by itself.</p></div>
    {open.length ? <div className="cards narrow">{open.map((a) => <Decide key={a.id} a={a} now={Date.now()} />)}</div> : <Empty title="Nothing to decide" />}
    {old.length ? <Fold title="Decided" side={old.length}>{old.map((a) => <p key={a.id} className="quiet">{a.state === "agreed" ? "Agreed" : "Refused"}: {a.text}</p>)}</Fold> : null}</>;
}
