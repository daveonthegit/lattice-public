// Everything that waits for this person, answered in place. News is below it
// and never mixed in: a list of things to do is only useful if all of it is.
import { useDeferredValue, useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useParams } from "react-router-dom";
import { ago, count, Do, Empty, Face, Fold, Waiting } from "../bits";
import { WordsAnswer, yesOrNo } from "../Answer";
import { useApp, useNamed, useWho, useWhose } from "../ctx";
import { MAX_ASK_LENGTH } from "../../../convex/lib/constants";
import { CutOff, linked, Words } from "../AskText";
import { groupNews, isOpen, toggled } from "../groups";
import { ItemPick, Look, More, useFewItems, useParts, useShown } from "../lists";
import { useAct, useBusy, useRead, useSteady, useTitle } from "../ops";
import { Icon } from "../ui";
import { HeldCard, type HeldFact } from "./Facts";
import { Say } from "./Talk";

type About = { id: string; title: string } | undefined;
export interface Inbox {
  at: number; count: number; unread: number;
  asks: Array<{ id: string; from: string; to: string; text: string; reply?: string; state: string; can: string; at: number; about: About; cut?: boolean; replyCut?: boolean }>;
  requests: Array<{ id: string; kind: string; text: string; about: About; from: string; late: boolean; at: number }>;
  offers: Array<{ id: string; title: string; note?: string; from: string; at: number }>;
  approvals: Array<{ id: string; op: string; /** The work it is about, where it is about work. */ itemId?: string; project?: string; text: string; why?: string; link?: string; yes: string; byActor: string; mine: boolean; at: number; /** The question it is about, whole. */ question?: { id: string; from: string; text: string; cut: boolean } }>;
  yours?: Array<{ id: string; n: number | null; title: string; kind: string; start?: { how: string } }>;
  /** Conversations where someone waits for this person. */ talks: Array<{ id: string; title: string; project: string; by: string; text: string; at: number }>; /** What an agent was unsure about. Nobody else sees it. */ held: HeldFact[];
  exceptions: Array<{ id: string; guard: string; title: string; repo: string; path: string; why: string; by: string; until: number }>;
  notices: Array<{ id: string; kind: string; text: string; itemId?: string; link?: string; at: number; read: boolean; by: string; needsYou?: boolean }>; newsNext?: string;
}

export function ForYou({ compact, bare }: { compact?: boolean; bare?: boolean }) {
  const { names } = useApp();
  const inbox = useSteady(useRead<Inbox>("inbox.list")), start = useRead("start.show");
  if (!inbox) return compact ? null : <div className="you"><h2>For you</h2><Waiting rows={3} label="Loading what needs you" /></div>;
  if (!inbox.ok) return null;
  const mine = inbox.approvals.filter((a) => a.mine), n = inbox.asks.length + inbox.requests.length + inbox.offers.length + mine.length + inbox.talks.length + inbox.held.length + inbox.exceptions.length + (inbox.yours?.length ?? 0);
  // With nothing on the list either, the list below says how to begin.
  if (bare && compact && !n) return null;
  const steps = !(bare && !compact) && start?.ok && !start.hidden && !start.complete ? (start.steps as Array<{ title: string; done: boolean }>) : null;
  const todo = steps?.find((s) => !s.done);
  const start1 = todo ? <Link className="startline" to="/start"><span className="ring" style={{ ["--p" as string]: `${(100 * steps!.filter((s) => s.done).length) / steps!.length}%` }} /><span><b>First steps</b><span className="quiet">{compact ? `${steps!.filter((s) => s.done).length}/${steps!.length}` : `Next: ${todo.title.toLowerCase()}`}</span></span><Icon name="alt-arrow-right" size="sm" /></Link> : null;
  return (
    <div className={`you${compact ? " compact" : ""}`}>
      <div className="yhead"><h2>For you{n ? <>{" "}<span className="n">{n}</span></> : null}</h2><span className="ylinks">{compact ? <a className="quiet lnk0" href="#work">Active work<Icon name="alt-arrow-down" size="sm" /></a> : null}{Object.keys(names ?? {}).length > 1 ? <Link className="quiet lnk0" to="/asks?new=1">{compact ? "Ask" : "Ask a teammate"}</Link> : null}</span></div>
      {n === 0 ? <p className="calm" tabIndex={-1}><Icon name="check-circle" size="sm" />Nothing waits for you.</p> : null}
      <InboxCards inbox={inbox} at={inbox.at} one={compact} />
      {compact ? <><div className="pair">{start1}<News inbox={inbox} compact /></div><Branches /></> : <>{start1}<Branches /><News inbox={inbox} /></>}
    </div>
  );
}

/** Everything that waits for this person, of the whole team or of one project. */
export function InboxCards({ inbox, at, one }: { inbox: Pick<Inbox, "offers" | "asks" | "requests" | "approvals" | "yours" | "talks" | "held"> & { exceptions?: Inbox["exceptions"] }; at: number; one?: boolean }) {
  return <Cards one={!!one} cards={[
    ...inbox.offers.map((o) => [o.id, o.title, <Offer key={o.id} o={o} now={at} />] as const),
    ...inbox.asks.map((a) => [a.id, a.text, <Ask key={a.id} a={a} now={at} />] as const),
    ...inbox.talks.map((t) => [t.id, t.text, <TalkCard key={t.id} t={t} now={at} />] as const),
    ...inbox.requests.map((r) => [r.id, r.text, <Request key={r.id} r={r} now={at} />] as const),
    ...inbox.approvals.filter((a) => a.mine).map((a) => [a.id, a.text, <Decide key={a.id} a={a} now={at} />] as const),
    ...inbox.held.map((f) => [f.id, f.text, <HeldCard key={f.id} f={f} now={at} />] as const),
    ...(inbox.exceptions ?? []).map((e) => [e.id, `Let ${e.path} break “${e.title}”?`, <Exception key={e.id} e={e} />] as const),
    ...(inbox.yours ?? []).map((y) => [y.id, y.title, <Yours key={y.id} y={y} />] as const),
  ]} />;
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
  const [shown, rest] = useShown(cards, 5, 10);
  if (!cards.length) return null;
  return <><div ref={box} className="cards">{shown.map(([id, text, card]) => <div key={id} tabIndex={-1} role="group" aria-label={text.slice(0, 140)} className={`cwrap${id === open ? " on" : ""}${one && id !== open ? " shut" : ""}`}>{card}{one && id !== open ? <Icon name="alt-arrow-down" size="sm" /> : null}{one && id !== open ? <button className="cover" aria-label={`Show: ${text.slice(0, 140)}`} onClick={() => pick(id)} /> : null}</div>)}</div>{rest}</>;
}

function Head({ by, verb, at, now }: { by: string; verb: string; at: number; now: number }) {
  const who = useWho(), whose = useWhose(), agent = by.split("/")[1];
  return <div className="chead"><Face login={by.split("/")[0]} /><span><b>{agent && agent !== "web" ? `${whose(by)} ${agent}` : who(by)}</b> {verb}</span><time>{ago(at, now)}</time></div>;
}
const About = ({ a }: { a: About }) => { const { workAt = "/a/" } = useApp(); return a ? <Link className="cabout" to={`${workAt}${a.id}`}>{a.title}<Icon name="alt-arrow-right" size="sm" /></Link> : null; };

export function Ask({ a, now, here }: { a: Inbox["asks"][number]; now: number; here?: boolean }) {
  const act = useAct(), [busy, run] = useBusy(), [own, setOwn] = useState(false), [text, setText] = useState("");
  const say = (answer: string, more = {}) => run(() => act("ask.answer", { ask: a.id, answer, ...more }));
  const settle = a.can === "settle", lost = settle ? a.replyCut : a.cut;
  const answers = !settle && !yesOrNo(a.text) ? <WordsAnswer ask={a.id} /> : own ? <div className="own"><label htmlFor={`o-${a.id}`}>Your answer</label><textarea id={`o-${a.id}`} className="field" rows={2} autoFocus maxLength={MAX_ASK_LENGTH} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); setOwn(false); } }} />
    <div className="btnrow"><button className="btn primary" aria-disabled={busy} onClick={() => { if (text.trim()) void say("counter", { text }); }}>Send</button><button className="btn ghost" onClick={() => setOwn(false)}>Cancel</button></div></div>
    : <div className="btnrow"><button className="btn primary" aria-disabled={busy} onClick={() => void say("yes")}>{settle ? "Agree" : "Yes"}</button><button className="btn" aria-disabled={busy} onClick={() => void say("no")}>No</button>{settle ? null : <button className="btn" onClick={() => setOwn(true)}>Answer in words</button>}</div>;
  return (
    <article className="ycard ask">
      <Head by={settle ? a.to : a.from} verb={settle ? "suggests something else" : a.to === "@all" ? "asks everyone" : "asks you"} at={a.at} now={now} />
      {settle ? <p className="qwas">You asked: {linked(a.text)}</p> : null}
      <Words text={(settle ? a.reply : a.text) ?? ""}>{lost ? null : answers}</Words>
      {lost ? <CutOff from={settle ? a.to : a.from} text={(settle ? a.reply : a.text) ?? ""} item={a.about?.id} answer={settle}>{answers}</CutOff> : null}
      {here ? null : <About a={a.about} />}
    </article>
  );
}

export function Request({ r, now, here }: { r: Inbox["requests"][number]; now: number; here?: boolean }) {
  const act = useAct(), named = useNamed(), give = r.kind === "hand_over", [busy, run] = useBusy(), [cannot, setCannot] = useState(false), [note, setNote] = useState("");
  return (
    <article className="ycard">
      <Head by={r.from} verb={give ? "asks for this work" : r.late ? "still needs this" : "needs this from you"} at={r.at} now={now} />
      <p className="ctext">{give ? r.text.replace(/^[^“]*“.*?”: /, "") : named(r.text)}</p>{give ? <p className="cwhy">If you hand it over, your agent stops and theirs goes on from what it pushed. With no answer, theirs may take it half an hour after asking.</p> : null}{here ? null : <About a={r.about} />}
      {cannot ? <div className="own"><label htmlFor={`c-${r.id}`}>{give ? "Why do you keep it?" : "Why not? They then choose another way."}</label><input id={`c-${r.id}`} className="field" autoFocus maxLength={280} value={note} onChange={(e) => setNote(e.target.value)} />
        <div className="btnrow"><button className="btn primary" aria-disabled={busy} onClick={() => void run(() => act("request.answer", { request: r.id, answer: "cannot", note }))}>Send</button><button className="btn ghost" onClick={() => setCannot(false)}>Cancel</button></div></div>
        : <div className="btnrow"><button className="btn primary" aria-disabled={busy} onClick={() => void run(() => act("request.answer", { request: r.id, answer: "done" }))}>{give ? "Hand it over" : "Done"}</button><button className="btn" onClick={() => setCannot(true)}>{give ? "Keep it" : "I can’t"}</button></div>}
    </article>
  );
}

/** Someone waits for an answer in a conversation. It is given here, or read in full there. */
function TalkCard({ t, now }: { t: Inbox["talks"][number]; now: number }) {
  return <article className="ycard talkcard"><Head by={t.by} verb={`asks you in “${t.title}”`} at={t.at} now={now} /><Words text={t.text}><Say label="Your answer" talk={t.id} /></Words><Link className="cabout" to={`/p/${t.project}/talk/${t.id}`}>Open the conversation<Icon name="alt-arrow-right" size="sm" /></Link></article>;
}

const Offer = ({ o, now }: { o: Inbox["offers"][number]; now: number }) => { const { workAt = "/a/" } = useApp(); return (
  <article className="ycard"><Head by={o.from} verb="offers you this" at={o.at} now={now} /><p className="ctext">{o.title}</p>{o.note ? <p className="cwhy">{o.note}</p> : null}
    <div className="btnrow"><Do op="item.accept" args={{ id: o.id }} kind="primary">Accept</Do><Do op="item.accept" args={{ id: o.id, pass: true }}>Pass</Do><Link className="btn ghost" to={`${workAt}${o.id}`}>Open</Link></div></article>
); };
export function Decide({ a, now }: { a: Inbox["approvals"][number]; now: number }) {
  const who = useWho(), named = useNamed(), /* Lattice wrote the words about merging, except for a title and a reason in them. */ say = (t: string) => (a.op.startsWith("merge.") ? named(t) : t), q = a.question, answers = <div className="btnrow"><Do op="approval.decide" args={{ approval: a.id, answer: "agree" }} kind="primary">{a.yes}</Do><Do op="approval.decide" args={{ approval: a.id, answer: "refuse" }}>Refuse</Do>{a.link ? <Link className="cabout" to={q ? `/asks?id=${q.id}` : a.link}>See the details<Icon name="alt-arrow-right" size="sm" /></Link> : null}</div>;
  // Agreeing lets an agent carry the question out, so it is here whole, and read before the buttons are there.
  return (
  <article className="ycard"><Head by={a.byActor} verb={a.yes === "Agree" ? "asks you to decide" : `asks: ${a.yes.toLowerCase()}?`} at={a.at} now={now} />{q ? <p className="qwas">May an agent carry out this question from {who(q.from, false)}?</p> : null}{a.why ? <p className="cwhy">{say(a.why)}</p> : null}
      {q ? <><Words text={q.text}>{q.cut ? null : answers}</Words>{q.cut ? <CutOff from={q.from} text={q.text}>{answers}</CutOff> : null}</> : <><p className="ctext">{say(a.text)}</p>{answers}</>}</article>
  );
}
const Exception = ({ e }: { e: Inbox["exceptions"][number] }) => {
  const who = useWho();
  return <article className="ycard"><div className="chead"><Face login={e.by.split("/")[0]} /><span><b>{who(e.by)}</b> asks for an exception</span></div><p className="ctext">Let <span className="mono">{e.path.split("/").pop()}</span> break “{e.title}”?</p><p className="cwhy">{e.why}</p>
    <div className="btnrow"><Do op="guard.decide" args={{ exception: e.id, answer: "agree" }} kind="primary">Allow for {Math.max(1, Math.round((e.until - Date.now()) / 86_400_000))} days</Do><Do op="guard.decide" args={{ exception: e.id, answer: "refuse" }}>Refuse</Do><Link className="cabout" to={`/safeguards/${e.guard}`}>See the safeguard<Icon name="alt-arrow-right" size="sm" /></Link></div></article>;
};

/** Your own work that stands still until you do something. */
const YOURS: Record<string, [string, string]> = { connect: ["No agent is on it yet", "Start your agent"], silent: ["Your agent went quiet", "Look at it"], waiting: ["Your agent is away, and starts it when it is back", "Look at it"], stuck: ["Agents tried, none finished", "Decide"] };
const Yours = ({ y }: { y: NonNullable<Inbox["yours"]>[number] }) => { const { workAt } = useApp(), kind = y.start?.how === "waiting" ? "waiting" : y.kind; return (
  <article className="ycard"><div className="chead"><Icon name={kind !== "connect" ? "clock-circle" : "code-square"} /><span><b>{kind === "stuck" ? "Stands still." : `${workAt || !y.n ? "This" : `#${y.n}`} is yours`}</b> {kind === "stuck" ? YOURS.stuck![0] : YOURS[kind]?.[0].toLowerCase()}</span></div><p className="ctext">{y.title}</p>
    <div className="btnrow"><Link className="btn primary" to={`${workAt ?? "/a/"}${y.id}`}>{YOURS[kind]?.[1] ?? "Open"}</Link></div></article>
); };

/** A branch of yours nobody announced: which assignment is it? */
function Branches() {
  const { viewer } = useApp(), rows = useRead<{ total: number; branches: Array<{ id: string; repo: string; branch?: string; pr?: string; by: string; at: number }> }>("branch.list", { login: viewer, shots: "without", limit: 4 }), some = !!rows?.ok && rows.total > 0, few = useFewItems(some);
  const act = useAct();
  if (!some) return null;
  return <Fold title={count(rows.total, "branch is not linked", "branches are not linked")}>{rows.branches.map((b) => <div key={b.id} className="brow"><span className="mono">{b.branch ?? b.pr}</span><ItemPick label={`Assignment for ${b.branch ?? b.pr}`} empty="Which assignment?" repo={b.repo} few={few} also={[["hide", "None of these"]]} onPick={(v) => { if (v === "hide") void act("branch.hide", { id: b.id }); else if (v) void act("branch.match", { id: b.id, item: v }); }} /></div>)}{rows.total > rows.branches.length ? <Link className="lnk small" to={`/unannounced?by=${viewer}`}>All {rows.total}</Link> : null}</Fold>;
}

type Notice = Inbox["notices"][number];
function News({ inbox, compact }: { inbox: Inbox; compact?: boolean }) {
  const act = useAct(), named = useNamed(), [all, setAll] = useState(false), [open, setOpen] = useState<ReadonlySet<string>>(new Set()), [text, setText] = useState(""), q = useDeferredValue(text.trim());
  // What already has a card above is not news as well.
  const news = (l: Notice[]) => l.filter((n) => !["approval", "exception", "ask", "request", "offer", "talk_you"].includes(n.kind));
  const p = useParts<Notice>("inbox.news", q ? { q } : {}, (r) => news(r.notices as Notice[]), q ? {} : { first: { ok: true, notices: inbox.notices, next: inbox.newsNext } });
  const fresh = news(inbox.notices).filter((n) => !n.read), older = Math.max(0, inbox.unread - inbox.notices.filter((n) => !n.read).length), unread = fresh.length + older, groups = groupNews(all ? p.rows : fresh), list = all ? groups : groups.slice(0, 5), left = groups.length - list.length;
  if (!news(inbox.notices).length) return null;
  if (compact && !all) return <button className="newsline" onClick={() => setAll(true)}><span>What changed</span><span className="n">{unread || "Nothing new"}</span><Icon name="alt-arrow-right" size="sm" /></button>;
  const row = (n: Notice) => { const to = n.itemId ? `/a/${n.itemId}` : n.link; const body = <><span className={`ndot${n.read ? " read" : ""}`} aria-hidden="true" /><span>{named(n.text)}</span><time>{ago(n.at, inbox.at).replace(" ago", "")}</time></>; return <li key={n.id}>{to ? <Link to={to} onClick={() => void act("inbox.seen", { ids: [n.id] }, { quiet: true })}>{body}</Link> : <div>{body}</div>}</li>; };
  return (
    <section className="news">
      <div className="yhead"><h3>What changed{unread ? <>{" "}<span className="n">{unread}</span></> : null}</h3>{unread ? <button className="quiet lnk0" onClick={() => void act("inbox.seen", {}, { quiet: true })}>Mark as read</button> : null}</div>
      {all ? <Look look={{ text, set: setText }} label="Search what changed" /> : null}
      {!fresh.length && !all ? <p className="calm">You are up to date.</p> : null}
      <ul>{list.map((g) => { const on = !!q || isOpen(open, g); return g.length === 1 ? row(g[0]!) : <li key={g[0]!.id} className="ngroup"><button aria-expanded={on} onClick={() => setOpen((o) => toggled(o, g))}><span className={`ndot${g.every((n) => n.read) ? " read" : ""}`} aria-hidden="true" /><span>Read {g.length} repositories</span><time>{ago(g[0]!.at, inbox.at).replace(" ago", "")}</time></button>{on ? <ul>{g.map(row)}</ul> : null}</li>; })}</ul>
      {all && q && p.first && !p.rows.length && !p.more ? <p className="calm">Nothing matches “{q}”.</p> : null}
      {all ? <More p={p} one="entry" many="entries" older="Load older" /> : inbox.notices.length > list.flat().length ? <button className="more" onClick={() => setAll(true)}>{left > 0 ? `${left} more` : "Earlier"}</button> : null}
    </section>
  );
}

export function ApprovalPage() { return <main className="wide"><Approvals /></main>; }
type Asked = Inbox["approvals"][number] & { state: string; note?: string };
function Approvals() {
  const { id } = useParams(), p = useParts<Asked>("approval.list", id ? { id } : {}, (r) => r.approvals as Asked[]), open = p.rows.filter((a) => a.state === "open"), old = p.rows.filter((a) => a.state !== "open"), [some, rest] = useShown(open, 10);
  useTitle("Decisions");
  if (!p.first) return <Waiting />;
  if (!p.first.ok) return <Empty title="The decisions could not be shown"><p>{p.first.say}</p></Empty>;
  return <><div className="phead"><h1>Decisions agents asked for</h1><p>These few things are kept for people. Everything else an agent may do by itself.</p></div>
    {open.length ? <div className="cards narrow">{some.map((a) => <Decide key={a.id} a={a} now={Date.now()} />)}{rest}</div> : <Empty title={id ? "This is decided, or no longer needed" : "Nothing to decide"} />}{id ? <Link className="lnk small" to="/approvals">Every decision</Link> : null}
    {old.length ? <Fold title="Decided" side={(p.total ?? 0) - open.length}>{old.map((a) => <p key={a.id} className="quiet">{a.state === "agreed" ? "Agreed" : "Refused"}: {a.text}</p>)}<More p={p} one="decision" /></Fold> : null}</>;
}
