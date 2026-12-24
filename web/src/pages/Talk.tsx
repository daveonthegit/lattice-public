// The conversations of a project. They read like a script: who on the left,
// what was said beside it. When one becomes work, that one assignment stands
// on top with where it is now.
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import type { TalkView } from "../../../convex/lib/ops/talk";
import { ago, count, Empty, Face, Waiting } from "../bits";
import { useApp, useNamed, useWho } from "../ctx";
import { age, clock } from "../format";
import { ItemPick, Look, More, NoMatch, Pick, useLook, useParts } from "../lists";
import { Markdown } from "../Markdown";
import { useAct, useBusy, useTitle, type Reply } from "../ops";
import { Icon } from "../ui";
import { From, useVoice, Voice, type FactView } from "./Facts";
import { useStanding } from "./Project";

export type { TalkView };
interface Line { id: string; kind: "said" | "work" | "apart" | "closed" | "opened"; by: string; text: string; at: number; gone?: boolean; item?: { id: string; title: string }; mine: boolean }

// ---- the list ---------------------------------------------------------------------------

/** Where a conversation stands, in a few words. */
function Standing({ t, now }: { t: TalkView; now: number }) {
  const { viewer } = useApp(), who = useWho(), standing = useStanding();
  if (t.state === "waits") return <span className={`talkat${t.waitsFor === viewer ? " info" : ""}`}>Waits for {who(t.waitsFor, "you")}</span>;
  if (t.state === "closed") return <span className="talkat">Closed</span>;
  if (!t.work) return null;
  const [tone, name] = standing(t.work, now);
  return <span className={`talkat ${t.state === "done" ? "ok" : tone}`}><Icon name={t.state === "done" ? "check-circle" : "checklist-minimalistic"} size="sm" />{t.state === "done" ? "Done" : `Work, ${name.toLowerCase()}`}</span>;
}
export function TalkRow({ t, now }: { t: TalkView; now: number }) {
  const voice = useVoice(), last = t.last;
  return <li><Link className="talkrow" to={`/p/${t.project}/talk/${t.id}`}><Voice by={last?.by ?? t.by} /><span><b>{t.title}</b><small>{last ? `${voice(last.by)}: ${last.text.replace(/[`*]/g, "")}` : "Nothing said yet"}</small></span><span className="talkside"><time>{age(t.lastAt, now)}</time><Standing t={t} now={now} /></span></Link></li>;
}

const SHOW: Array<[string, string]> = [["open", "Open"], ["closed", "Closed"]];
export function Talks({ project, name }: { project: string; name: string }) {
  const look = useLook(), nav = useNavigate(), [show, setShow] = useState("open"), p = useParts<TalkView>("talk.list", { project, ...(show === "open" ? {} : { show }), ...(look.q ? { q: look.q } : {}) }, (r) => r.talks as TalkView[]), r = p.first, counts = r?.counts as { open: number; closed: number; all: number } | undefined;
  return (
    <div className="talks">
      <Say start label={`Ask or tell everyone on ${name}`} project={project} onSaid={(x) => nav(`/p/${project}/talk/${x.id}`)} />
      {(counts?.closed ?? 0) || (counts?.all ?? 0) > 12 || look.text || show !== "open" ? <div className="tools talktools">{(counts?.all ?? 0) > 12 || look.text ? <Look look={look} label="Search the conversations" /> : null}<div className="filters" role="group" aria-label="Show">{SHOW.map(([k, title]) => <button key={k} aria-pressed={show === k} onClick={() => setShow(k)}>{title}<span>{counts?.[k as "open"] ?? ""}</span></button>)}</div></div> : null}
      {!r ? <Waiting rows={4} label="Loading the conversations" /> : !r.ok ? <Empty title="The conversations could not be shown"><p>{r.say}</p></Empty>
        : !p.rows.length ? look.q ? <NoMatch q={look.q} onClear={() => look.set("")} /> : <Empty title={show === "open" ? "No open conversation" : "Nothing is closed yet"}>{show === "open" ? <p>Ask something, or say what should happen. Agents read along and answer what they know. When it turns into work, the work stays connected to it.</p> : null}</Empty>
        : <ul className="talklist">{p.rows.map((t) => <TalkRow key={t.id} t={t} now={r.at as number} />)}</ul>}
      <More p={p} one="conversation" />
    </div>
  );
}

// ---- one conversation ----------------------------------------------------------------------

export function Talk({ id, project, inside }: { id: string; project: string; /** It takes the place of the plan, so its title names the page. */ inside?: boolean }) {
  const base = `/p/${project}/talk`, p = useParts<Line>("talk.show", { talk: id }, (r) => r.lines as Line[]), r = p.first, t = r?.ok ? (r.talk as TalkView) : undefined, Title = inside ? "h1" : "h2", voice = useVoice(), who = useWho(), { viewer } = useApp(), act = useAct(), [busy, run] = useBusy();
  const [mode, setMode] = useState<"" | "work" | "join" | "close">(""), draft = useState(""), end = useRef<HTMLDivElement>(null), head = useRef<HTMLHeadingElement>(null), ready = !!t, newest = p.rows[0]?.id, was = useRef<string>();
  useTitle(t?.title ?? "Conversation");
  useEffect(() => { if (ready) head.current?.focus({ preventScroll: true }); }, [ready]);
  // A long one opens at its newest words, a short one at its name, and what is said next stays in sight.
  useLayoutEffect(() => { if (!newest || was.current === newest) return; const first = !was.current; was.current = newest; const last = end.current; if (last && ((first && last.getBoundingClientRect().bottom > 2 * innerHeight) || document.activeElement?.closest(".saying")) && last.getBoundingClientRect().bottom > innerHeight) { const down = () => last.scrollIntoView({ block: "end" }); down(); requestAnimationFrame(down); } }, [newest]);
  const top = <header className="dtop"><Link className="btn ghost backto" to={base}><Icon name="arrow-left" size="sm" /><span>Conversations</span></Link></header>;
  if (!r) return <div className="detail talk1">{top}<Waiting rows={5} label="Loading the conversation" /></div>;
  if (!t) return <div className="detail talk1">{top}<div className="blank"><Title>This conversation cannot be shown</Title><p>{r.say}</p></div></div>;
  const now = r.at as number, lines = [...p.rows].reverse(), facts = r.facts as FactView[], closed = t.state === "closed", over = () => setMode("");
  return (
    <article className="detail talk1">
      {top}
      <Title ref={head} className="dtitle" tabIndex={-1}>{t.title}</Title>
      <p className="talkby">{voice(t.by)} began it {ago(t.at, now)}. {t.people.length > 1 ? `${t.people.map((x, n) => who(x, n ? "you" : "You")).slice(0, 4).join(", ").replace(/, ([^,]*)$/, " and $1")}${t.people.length > 4 ? ` and ${t.people.length - 4} others` : ""} take part.` : ""}{t.state === "waits" ? <b className={t.waitsFor === viewer ? "waitsnow info" : "waitsnow"}> Waits for {who(t.waitsFor, "you")}.</b> : null}{t.limited ? <span className="limited"><Icon name="lock-keyhole-minimalistic" size="sm" />Only for people who may open <span className="mono">{t.limited.join(", ")}</span></span> : null}</p>
      {t.work ? <Tracked t={t} work={t.work} project={project} now={now} /> : null}
      {p.more || p.busy ? <button className="btn earlier" aria-disabled={p.busy} onClick={() => p.show()}>{p.busy ? "Loading…" : "Show what was said before"}</button> : null}{p.loaders}
      <ol className="script" aria-label="What was said">{lines.map((l, n) => <Said key={l.id} l={l} now={now} before={lines[n - 1]} onUnsay={() => void act("talk.unsay", { line: l.id })} />)}</ol>
      {facts.length ? <section className="cameof"><h3>What the team knows from this</h3><ul>{facts.map((f) => <li key={f.id}><Link to={`/p/${project}/knowledge?fact=${f.id}`}>{f.text}</Link><From f={{ ...f, sources: [] }} now={now} /></li>)}</ul></section> : null}
      {mode === "work" ? <Work t={t} project={project} onDone={over} /> : mode === "join" ? <section className="modeform"><h3>Which work is it about?</h3><ItemPick label="Work it belongs to" empty="Choose work in this project" project={project} onPick={(item) => { if (item) void run(async () => { const x = await act("talk.work", { talk: id, join: item }); if (x.ok) over(); }); }} /><div className="btnrow"><button className="btn ghost" onClick={over}>Cancel</button></div></section>
        : mode === "close" ? <Close id={id} onDone={over} /> : null}
      {closed ? <div className="talkclosed"><p>Closed by {voice(t.closedBy ?? "", true)} {ago(t.closedAt!, now)}.</p><button className="btn" aria-disabled={busy} onClick={() => void run(() => act("talk.reopen", { talk: id }))}>Open it again</button></div>
        : mode ? null : <div className="saybox"><Say label="Say something" talk={id} draft={draft} waitsFor={t.waitsFor} quiet />
          <div className="talkacts">{t.work ? <button className="btn ghost" aria-disabled={busy} onClick={() => void run(() => act("talk.apart", { talk: id }))}>Unlink from this work</button> : <><button className="btn ghost lead" onClick={() => setMode("work")}><Icon name="checklist-minimalistic" size="sm" />Turn into work</button><button className="btn ghost" onClick={() => setMode("join")}>Link to work</button></>}<button className="btn ghost" aria-label="Close conversation" onClick={() => setMode("close")}><span>Close<span className="longer"> conversation</span></span></button></div></div>}
      <div ref={end} className="talkend" />
    </article>
  );
}

/** The one assignment it became, with where that is now. It stays in sight while the words scroll. */
function Tracked({ t, work, project, now }: { t: TalkView; work: NonNullable<TalkView["work"]>; project: string; now: number }) {
  const standing = useStanding(), who = useWho(), voice = useVoice(), [tone, name, why] = standing(work, now), done = work.state === "done";
  return <Link className="tracked" to={`/p/${project}/a/${work.id}`}><Face login={work.owner} /><span><b>{work.title}</b><small><i className={done ? "ok" : tone}>{done ? "Done" : name}</i> {done ? work.summary ?? "" : work.owner ? `${work.agent ? voice(`${work.owner}/${work.agent}`) : who(work.owner)}${work.heardAt ? `, last report ${ago(work.heardAt, now)}` : ""}` : why || "Nobody has it"}</small></span><Icon name="alt-arrow-right" size="sm" /></Link>;
}

const sameDay = (a: number, b: number) => new Date(a).toDateString() === new Date(b).toDateString();
const EVENT: Record<string, string> = { work: "tracks this as work", apart: "separated this from", closed: "closed this", opened: "opened this again" };
function Said({ l, before, now, onUnsay }: { l: Line; before?: Line; now: number; onUnsay: () => void }) {
  const voice = useVoice(), named = useNamed(), [all, setAll] = useState(false), [ask, setAsk] = useState(false), [long, setLong] = useState(false), box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { const el = box.current; if (el && !all) setLong(el.scrollHeight > el.clientHeight + 8); }, [l.text, all]);
  const day = !before || !sameDay(before.at, l.at) ? sameDay(l.at, now) ? "Today" : sameDay(l.at, now - 86_400_000) ? "Yesterday" : new Date(l.at).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" }) : "";
  const top = day ? <li className="talkday"><span>{day}</span></li> : null;
  if (l.kind !== "said") return <>{top}<li className="event"><Icon name={l.kind === "work" ? "checklist-minimalistic" : l.kind === "closed" ? "check" : "refresh"} size="sm" /><p>{voice(l.by)} {named(EVENT[l.kind]!)}{l.kind === "apart" && l.item ? ` “${l.item.title}”` : ""}{l.text ? `: ${l.text}` : ""}<time>{clock(l.at)}</time></p></li></>;
  const goes = !day && before?.kind === "said" && before.by === l.by && l.at - before.at < 10 * 60_000;
  return (
    <>{top}<li className={goes ? "on" : undefined}>
      <p className="by">{goes ? <span className="sr-only">{voice(l.by)}</span> : <><Voice by={l.by} /><span><b>{voice(l.by)}</b><time>{clock(l.at)}</time></span></>}</p>
      <div className="words1">{l.gone ? <p className="gone">Taken back</p> : <div ref={box} className={`doc md${all ? "" : " part"}`}><Markdown text={l.text} path="" go={() => null} /></div>}
        {long && !l.gone ? <button className="lnk" aria-expanded={all} onClick={() => setAll((x) => !x)}>{all ? "Show less" : "Show all of it"}</button> : null}
        {l.mine && !l.gone ? ask ? <p className="unsay"><span>The words are gone for everyone then.</span><button className="lnk" autoFocus onClick={onUnsay}>Take it back</button><button className="lnk" onClick={() => setAsk(false)}>Keep it</button></p> : <button className="lnk takeback" aria-label={`Take back: ${l.text.slice(0, 60)}`} onClick={() => setAsk(true)}>Take back</button> : null}</div>
    </li></>
  );
}

/** Becomes one assignment. Something close to it in the plan is offered first. */
function Work({ t, project, onDone }: { t: TalkView; project: string; onDone: () => void }) {
  // A question is not a result. Whoever adds it says what will be there.
  const asks = t.title.endsWith("?"), act = useAct(), who = useWho(), id = useId(), [busy, run] = useBusy(), [title, setTitle] = useState(asks ? "" : t.title), [brief, setBrief] = useState(""), [no, setNo] = useState<Reply | null>(null), near = (no?.similar ?? []) as Array<{ id: string; title: string; owner?: string }>;
  const send = (more = {}) => run(async () => { const r = await act("talk.work", { talk: t.id, title, brief, ...more }, { own: true }); if (r.ok) onDone(); else setNo(r); });
  if (near.length) return (
    <section className="modeform" aria-label="Work like this"><h3>{near.length === 1 ? "This is in the plan already" : "The plan has work like this"}</h3><ul className="nearwork">{near.map((x) => <li key={x.id}><Link to={`/p/${project}/a/${x.id}`}><b>{x.title}</b><small>{x.owner ? `${who(x.owner)} ${who(x.owner) === "You" ? "have" : "has"} it` : "Nobody has it"}</small></Link><button className="btn" aria-disabled={busy} aria-label={`Join “${x.title}”`} onClick={() => void send({ join: x.id })}>Join it</button></li>)}</ul>
      <div className="btnrow"><button className="btn" aria-disabled={busy} onClick={() => void send({ fresh: true })}>Mine is different, add it</button><button className="btn ghost" onClick={onDone}>Cancel</button></div></section>
  );
  return (
    <form className="modeform" onSubmit={(e) => { e.preventDefault(); if (title.trim()) void send(); }} onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); onDone(); } }}>
      <h3>Turn into work</h3><div className="fline"><label htmlFor={id}>What should exist when it is done?</label><input id={id} className="field" autoFocus maxLength={160} autoComplete="off" placeholder="The result in one line, not the question" value={title} onChange={(e) => { setTitle(e.target.value); setNo(null); }} /></div>
      <div className="fline"><label htmlFor={`${id}b`}>How will you know? <span className="quiet">(optional)</span></label><textarea id={`${id}b`} className="field" rows={2} maxLength={4000} value={brief} onChange={(e) => setBrief(e.target.value)} /></div>
      {no ? <p className="errline" role="alert">{no.say}</p> : <p className="hint">It goes into the plan once, and this conversation stays connected to it.</p>}
      <div className="btnrow"><button className={`btn ${title.trim() ? "primary" : "short"}`} aria-disabled={busy || !title.trim()}>Add to the plan</button><button type="button" className="btn ghost" onClick={onDone}>Cancel</button></div>
    </form>
  );
}
function Close({ id: talk, onDone }: { id: string; onDone: () => void }) {
  const act = useAct(), id = useId(), [busy, run] = useBusy(), [text, setText] = useState(""), [no, setNo] = useState<Reply | null>(null), send = (sure?: boolean) => run(async () => { const r = await act("talk.close", { talk, outcome: text, ...(sure ? { sure } : {}) }, { own: true }); if (r.ok) onDone(); else setNo(r); });
  return <form className="modeform" onSubmit={(e) => { e.preventDefault(); void send(); }} onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); onDone(); } }}><h3>Close the conversation</h3><div className="fline"><label htmlFor={id}>What came of it? <span className="quiet">(optional)</span></label><input id={id} className="field" autoFocus maxLength={280} autoComplete="off" value={text} onChange={(e) => { setText(e.target.value); setNo(null); }} /></div>{no ? <p className="errline" role="alert">{no.say}</p> : null}<div className="btnrow">{no?.error === "looks_private" ? <button type="button" className="btn primary" aria-disabled={busy} onClick={() => void send(true)}>Close with it anyway</button> : <button className="btn primary" aria-disabled={busy}>Close it</button>}<button type="button" className="btn ghost" onClick={onDone}>Cancel</button></div></form>;
}

// ---- saying something ------------------------------------------------------------------------

/** One field that grows with the words. Enter sends where there is a keyboard. */
export function Say({ label, project, talk, start, waitsFor, quiet, auto, onSaid, children, draft }: { /** Words that outlive the field, such as while another form stands in its place. */ draft?: [string, (f: (was: string) => string) => void]; label: string; project?: string; talk?: string; /** It begins a conversation. */ start?: boolean; waitsFor?: string; quiet?: boolean; auto?: boolean; onSaid?: (r: Reply) => void; children?: ReactNode }) {
  const { names = {}, viewer } = useApp(), who = useWho(), named = useNamed(), act = useAct(), id = useId(), box = useRef<HTMLTextAreaElement>(null), [busy, run] = useBusy(), own = useState(""), [text, change] = draft ?? own, [to, setTo] = useState(""), [no, setNo] = useState<Reply | null>(null), others = Object.keys(names).filter((l) => l !== viewer).sort();
  useLayoutEffect(() => { const el = box.current; if (!el) return; el.style.height = "0"; el.style.height = `${Math.min(el.scrollHeight + 2, 190)}px`; el.style.overflowY = el.scrollHeight > 190 ? "auto" : "hidden"; }, [text]);
  const send = (sure?: boolean) => run(async () => {
    if (!text.trim()) return;
    const sent = text, r = await act(start ? "talk.start" : "talk.say", { ...(start ? { project } : { talk }), text, to, ...(sure ? { sure } : {}) }, { own: true, quiet });
    if (r.ok) { change((x) => (x === sent ? "" : x)); setTo(""); setNo(null); onSaid?.(r); } else setNo(r);
    box.current?.focus({ preventScroll: true });
  });
  return (
    <form className={`saying${text ? " some" : ""}`} onSubmit={(e) => { e.preventDefault(); void send(); }}>
      <label htmlFor={id} className={start ? undefined : "sr-only"}>{label}</label>
      <div className="sayfield"><textarea ref={box} id={id} rows={1} maxLength={4000} autoFocus={auto} placeholder={start ? "What do you want to ask or say?" : waitsFor === viewer ? "Your answer" : "Say something"} value={text} onChange={(e) => { const x = e.target.value; change(() => x); setNo(null); }}
        onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && (e.metaKey || e.ctrlKey || !matchMedia("(pointer: coarse)").matches)) { e.preventDefault(); void send(); } }} />
        <button className="sendit" aria-label="Send" aria-disabled={busy || !text.trim()}><Icon name="arrow-up" /></button></div>
      {no ? <div className="sayno" role="alert"><p>{named(no.say ?? "That did not work.")}</p>{no.error === "looks_private" ? <button type="button" className="btn" aria-disabled={busy} onClick={() => void send(true)}>Say it anyway</button> : null}</div> : null}
      {text && others.length ? <div className="sayto"><span>Who should answer?</span><Pick label="Who should answer" value={to} options={[["", "Anyone"], ...others.map((l): [string, string] => [l, who(l, false)])]} onPick={setTo} /></div> : null}
      {children}
    </form>
  );
}

/** On the first page of a project: what is being talked about now. */
export function Latest({ d, base, most = 3 }: { most?: number; d: { at: number; talks: { total: number; rows: TalkView[] } }; base: string }) {
  const { total } = d.talks, rows = d.talks.rows.slice(0, most);
  return <section className="around latest"><h2><Link to={`${base}/talk`}>Conversations<Icon name="alt-arrow-right" size="sm" /></Link></h2>{rows.length ? <ul className="talklist">{rows.map((t) => <TalkRow key={t.id} t={t} now={d.at} />)}</ul> : <p className="calm">Ask something, or say what should happen. <Link className="lnk" to={`${base}/talk`}>Start a conversation</Link></p>}{total > rows.length ? <Link className="lnk small" to={`${base}/talk`}>{count(total - rows.length, "more", "more")}</Link> : null}</section>;
}
