// One assignment, beside the list on a wide screen and on its own on a phone.
// The top answers three questions: who has it, what works now, what is next.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { Agent, ago, count, Do, Empty, Face, file, Fold, Form, ItemLink, PageRow, Stage, Waiting, type Field, type ItemView, type PageRef } from "../bits";
import { Attempts, KeepReady, Moved, Stuck, useAgent, useStart, type Attempt } from "../Handoff";
import { told, useApp, useNamed, useNum, useWho, useWhose } from "../ctx";
import type { MergeView } from "../../../convex/lib/merging";
import { MAX_TRIES } from "../../../convex/lib/claims";
import { MAX_ASK_LENGTH } from "../../../convex/lib/constants";
import { clock, copyText } from "../format";
import { foldRuns, isOpen, toggled } from "../groups";
import { More, useParts } from "../lists";
import { inline } from "../Markdown";
import { useRead, useSteady, useTitle } from "../ops";
import { Merging } from "../Merging";
import { Proof, Seat, type ShownPart } from "../Proof";
import { Icon } from "../ui";
import { Doubt, From, useVoice, Voice, type FactView } from "./Facts";
import { Ask, Decide, Request, type Inbox } from "./ForYou";
import { NextLine } from "./Stack";
import { ChangeCheck, type Change } from "./Changes";

interface Shown {
  at: number; item: ItemView; history: Told[]; historyNext?: string; listed: number;
  files: Array<{ path: string; state: "planned" | "holding" | "waiting"; waitsFor?: string; editedAt?: number; unplanned: boolean }>;
  requests: Array<{ id: string; kind: string; to: string; from: string; text: string; state: string; late: boolean; at: number; dueAt: number; answer?: string; mine: boolean; itemId: string }>; /** Who had it before, the latest first. */ attempts: Attempt[];
  prs: Array<{ ref: string; url: string; state: string }>; /** What stands between it and its merge, or how it was merged. */ merge?: MergeView; unresolved?: string[]; /** Each thing the request asks for, and what shows it. */ parts?: ShownPart[];
  reading: Array<PageRef & { because: string }>; readingMinutes: number; guards: Array<{ id: string; title: string; remedy: string; level: string }>;
  /** The conversations it came from, and what is known about it. */ talks: Array<{ id: string; title: string; project: string; by: string; at: number; lines: number; last?: { by: string; text: string } }>; known: Array<FactView & { use?: false; because?: string }>;
}
type Told = { id: string; at: number; by: string; op: string; state?: string; text: string; said?: boolean };
type Mode = "offer" | "give" | "release" | "takeover" | "join" | "edit" | "wait" | "split" | "merge" | "done" | "drop" | "ask" | "reopen" | "request" | null;

/** On a narrow window the assignment replaces the list, so its title names the page. */
export function useAlone() {
  const [alone, set] = useState(() => matchMedia("(max-width: 1240px)").matches);
  useEffect(() => { const m = matchMedia("(max-width: 1240px)"), on = () => set(m.matches); m.addEventListener("change", on); return () => m.removeEventListener("change", on); }, []);
  return alone;
}

export function Assignment({ id, onClose, inPlan }: { id: string; onClose: () => void; /** Opened beside the plan of its project: its place is the one in there. */ inPlan?: boolean }) {
  const data = useSteady(useRead<Shown>("item.show", { id })), head = useRef<HTMLHeadingElement>(null);
  const { toast, from } = useApp(), Title = useAlone() ? "h1" : "h2";
  useTitle(data?.ok ? data.item.title : "Assignment");
  const ready = !!data;
  useEffect(() => { if (ready) head.current?.focus({ preventScroll: true }); }, [ready]);
  if (!data) return <div className="detail"><Waiting rows={6} label="Loading the assignment" /></div>;
  if (!data.ok) return <div className="detail"><div className="blank"><Title>This assignment cannot be shown</Title><p>{data.say}</p><button className="btn" onClick={onClose}>Back to {from?.name ?? "the list"}</button></div></div>;
  const i = data.item;
  return (
    <article className="detail">
      <header className="dtop">
        {from ? <button className="btn ghost backto" aria-label={`Back to ${from.name}`} onClick={onClose}><Icon name="arrow-left" size="sm" /><span>{from.name}</span></button> : <button className="btn ghost icon backbtn" aria-label="Back to the list" onClick={onClose}><Icon name="arrow-left" /></button>}
        <span>{inPlan ? <>{i.plan ? <><b>{i.plan}</b> in </> : null}{i.project}</> : <>{i.n ? <><b>#{i.n}</b> of {data.listed || i.n}{from?.to === `/projects/${i.projectId}` ? null : " · "}</> : null}{from?.to === `/projects/${i.projectId}` ? null : <Link className="lnk0" to={`/projects/${i.projectId}`}>{i.project}</Link>}</>}</span>
        <button className="idbtn mono" aria-label={`Copy the id ${i.id}`} title="Copy the id" onClick={() => void copyText(i.id).then((ok) => toast(ok ? `Copied ${i.id}` : "Could not copy it"))}>{i.id}<Icon name="copy" size="sm" /></button>
        <button className="btn ghost icon closebtn" aria-label="Close" onClick={onClose}><Icon name="close" /></button>
      </header>
      <Title ref={head} className="dtitle" tabIndex={-1}>{i.title}</Title>
      {inPlan ? <Holder i={i} now={data.at} attempts={data.attempts} /> : null}
      {i.brief && !(inPlan && data.parts) ? <Brief text={i.brief} /> : null}
      <Body d={data} inPlan={inPlan} />
    </article>
  );
}

const Brief = ({ text }: { text: string }) => <div className="brief">{text.split(/\n{2,}/).map((p, n) => <p key={n}>{inline(p, "")}</p>)}</div>;

/** Who has it and what was last heard, in one sentence. An agent that started by itself checks in; of any other a report is the only sign of life. */
function Holder({ i, now, attempts }: { i: ItemView; now: number; attempts: Attempt[] }) {
  const { viewer } = useApp(), start = useStart()(i, now), who = useWho(), whose = useWhose(), box = useRef<HTMLDivElement>(null);
  // The ring in the row grows into this one, so the eye stays on the same thing.
  useLayoutEffect(() => {
    const big = box.current?.querySelector<HTMLElement>(".seat"), row = document.querySelector<HTMLElement>(`#i-${CSS.escape(i.id)} .seat`);
    if (!big || !row?.offsetParent || matchMedia("(prefers-reduced-motion: reduce)").matches || document.querySelector(".planbody:focus-visible")) return;
    const a = row.getBoundingClientRect(), b = big.getBoundingClientRect();
    const go = big.animate([{ transform: `translate(${a.left - b.left}px, ${a.top - b.top}px) scale(${a.width / b.width})` }, { transform: "none" }], { duration: 380, easing: "cubic-bezier(.2,.8,.2,1)" });
    return () => go.cancel();
  }, [i.id]);
  const closed = i.state === "done" || i.state === "dropped", mine = i.owner === viewer, heard = i.heardAt ? ago(i.heardAt, now) : "", helpers = i.helpers.length ? ` ${i.helpers.map((h) => who(h.actor, "you")).join(" and ")} ${i.helpers.length === 1 && i.helpers[0]!.actor.split("/")[0] !== viewer ? "helps" : "help"}.` : "";
  const [name, says] = closed ? [i.state === "done" ? `Done${i.owner ? `, by ${who(i.owner, "you")}` : ""}` : "Dropped", i.doneAt ? `${ago(i.doneAt, now)}.`.replace(/^./, (c) => c.toUpperCase()) : ""]
    : start && !start.there ? [`Waiting for ${start.agent}`, `Not reachable, last seen ${start.seen}. It starts this when it is back. ${i.owner && !mine ? "Any other agent may take it before." : "You can also start another."}`]
    : start ? [i.owner ? `${who(i.owner)} ${mine ? "have" : "has"} this` : "Nobody has this", `${start.name} is there and starts it ${i.start!.busy ? "after its present work" : "by itself"}.`]
    : !i.owner ? ["Nobody has this", i.next.kind === "free" ? "Any agent can take it, or you can." : stuck(i) ? "No agent starts it until someone decides." : ""]
    : i.byHand ? [`${who(i.owner)} ${mine ? "do" : "does"} this without an agent`, "No agent starts it."]
    : !i.agent ? [`${who(i.owner)} ${mine ? "have" : "has"} this`, "No agent has started on it."]
    : i.run?.ended ? [`${whose(i.owner)} ${i.agent} has this`, `It ended its run ${ago(i.run.ended, now)} and goes on when it is needed again.`]
    : i.run ? [`${whose(i.owner)} ${i.agent} has this`, i.run.alive ? `Started by itself, checked in ${ago(i.run.at, now)}.` : `Not reachable, last checked in ${ago(i.run.at, now)}. ${mine ? "" : "Whoever takes it over gets everything reported so far."}`]
    : [`${whose(i.owner)} ${i.agent} has this`, i.presence === "silent" ? `No report for ${heard.replace(" ago", "")}. Work may still be going on.${mine ? "" : " Whoever takes it over gets everything reported so far."}` : heard ? `Last report ${heard}. Whether it runs right now is not known.` : "It has not reported yet."];
  return <div className="holder" ref={box}><Seat login={i.owner} parts={i.proofs} big there={i.run?.alive} /><div><p className="hname">{name}</p>{says || helpers ? <p>{says}{helpers}</p> : null}{closed ? null : <Moved i={i} attempts={attempts} now={now} />}</div></div>;
}

/** Agents tried several times. From here on a person decides. */
const stuck = (i: ItemView) => i.state === "blocked" && (i.tries ?? 0) >= MAX_TRIES;
const Fact = ({ name, children }: { name: string; children: ReactNode }) => <div><dt>{name}</dt><dd>{children}</dd></div>;

function Body({ d, inPlan }: { d: Shown; inPlan?: boolean }) {
  const { viewer } = useApp(), voice = useVoice(), who = useWho(), whose = useWhose(), named = useNamed(), i = d.item, now = d.at, inbox = useRead<Inbox>("inbox.list");
  const [mode, setMode] = useState<Mode>(null);
  const closed = i.state === "done" || i.state === "dropped";
  const facts = (
    <dl className="facts">
      {inPlan ? null : <Fact name="Responsible">{i.owner ? <><Face login={i.owner} /><b>{who(i.owner)}</b></> : <><Face /><span>Nobody yet</span></>}{i.helpers.length ? <span className="quiet">with {i.helpers.map((h) => who(h.actor, "you")).join(", ")}</span> : null}</Fact>}
      {!inPlan && i.owner && !closed && !(i.owner === viewer && i.presence === "none") ? <Fact name="Agent"><Agent i={i} now={now} long /></Fact> : null}
      <Fact name="Stage"><Stage state={i.state} />{i.owner === viewer && !closed && i.presence === "none" ? <span className="quiet">no agent yet</span> : null}</Fact>
      {i.repo ? <Fact name="Where"><span className="mono">{i.repo}</span>{i.areas.map((a) => <span key={a} className="area">{a}</span>)}</Fact> : null}
      {i.branch || d.prs.length ? <Fact name={d.prs.length ? "Pull request" : "Branch"}>{d.prs.length ? d.prs.map((p) => <a key={p.url} className="lnk" href={p.url} target="_blank" rel="noreferrer">{p.ref}</a>) : <span className="mono">{i.branch}</span>}</Fact> : null}
      {i.head ? <Fact name="Last commit"><span><span className="mono">{i.head.sha.slice(0, 7)}</span><span className="quiet"> reported {ago(i.head.at, now)}</span></span></Fact> : null}
    </dl>
  );
  // Whoever just got the work reads on from its top: what exists, and what to do next.
  const acts = mode ? <ModeForm mode={mode} d={d} done={() => {
    if (mode === "takeover") requestAnimationFrame(() => {
      const side = document.querySelector<HTMLElement>(".panelside");
      if (side && side.scrollHeight > side.clientHeight) side.scrollTop = 0; else document.querySelector(".detail .dtop")?.scrollIntoView({ block: "start" });
      document.querySelector<HTMLElement>(".detail .dtitle")?.focus({ preventScroll: true });
    });
    setMode(null);
  }} /> : <Actions i={i} setMode={setMode} closed={closed} lead={inPlan} />;
  return (
    <>
      {inPlan ? acts : facts}
      {closed ? <Closed i={i} now={now} parts={d.parts} onReopen={() => setMode("reopen")} /> : (
        <dl className="facts big">
          {i.progress || i.owner ? <Fact name={inPlan ? "Last reported" : "Works now"}>{i.progress ? <span><b>{i.progress.text}</b><small>{whose(i.progress.by, true)} {i.progress.by.split("/")[1] === "web" ? "note" : i.progress.by.split("/")[1]} · {ago(i.progress.at, now)}</small></span> : <span className="quiet">Nothing reported yet</span>}</Fact> : null}
          {i.presence === "silent" ? i.nextStep ? <Fact name="Next"><b>{i.nextStep}</b></Fact> : null : i.next.kind === "free" ? i.nextStep ? <Fact name="Next"><b>{i.nextStep}</b></Fact> : null : inPlan && stuck(i) ? null : inPlan && i.next.kind === "connect" && !i.next.step && (i.start?.agent || i.byHand) ? null : <Fact name="Next"><span className="nextbig"><NextLine i={i} viewer={viewer} /></span></Fact>}
        </dl>
      )}
      {inbox?.ok ? <div className="cards here">{inbox.requests.filter((r) => r.kind === "hand_over" && r.about?.id === i.id).map((r) => <Request key={r.id} r={r} now={inbox.at} here />)}{inbox.asks.filter((a) => a.about?.id === i.id).map((a) => <Ask key={a.id} a={a} now={inbox.at} here />)}{inbox.approvals.filter((a) => a.mine && a.itemId === i.id).map((a) => <Decide key={a.id} a={a} now={inbox.at} />)}</div> : null}
      <Callouts d={d} setMode={setMode} later={inPlan} />
      {inPlan ? null : acts}

      {d.parts ? <Proof parts={d.parts} now={now} closed={closed} head={i.head?.sha} /> : inPlan && !closed && !d.merge?.lines.some((l) => l.id === "proof" && l.state === "ok") ? <OneThing d={d} /> : null}
      {d.merge ? <Merging m={d.merge} i={i} now={now} parts={!!d.parts} /> : null}
      {inPlan ? i.shared.filter((s) => !s.both).map((s) => <SharedCard key={s.path} s={s} i={i} />) : null}
      {inPlan && d.parts && i.brief ? <section className="dsec folds"><Fold title="The whole request"><Brief text={i.brief} /></Fold></section> : null}
      {d.talks.length ? <section className="dsec"><h3>{d.talks.length === 1 ? "Where it came from" : "Conversations about it"}</h3><ul className="talklist">{d.talks.map((t) => <li key={t.id}><Link className="talkrow" to={`/p/${t.project}/talk/${t.id}`}><Voice by={t.last?.by ?? t.by} /><span><b>{t.title}</b><small>{t.last ? `${voice(t.last.by)}: ${t.last.text.replace(/[`*]/g, "")}` : ""}</small></span><Icon name="alt-arrow-right" size="sm" /></Link></li>)}</ul></section> : null}
      {d.known.length && !closed ? <section className="dsec"><h3>What to know</h3><ul className="toknow">{d.known.map((f) => <li key={f.id} ><Link to={`${f.project ? `/p/${f.project}/knowledge` : "/knowledge/facts"}?fact=${f.id}`}>{f.text}</Link><From f={f} now={now} />{f.because !== undefined ? <p className="factwhy"><Icon name="danger-triangle" size="sm" /><span><b>There is another answer.</b> Agents use this one for now. <Link className="lnk" to={`${f.project ? `/p/${f.project}/knowledge` : "/knowledge/facts"}?fact=${f.id}`}>Compare and decide</Link></span></p> : f.use === false ? <p className="factwhy plainwhy">The other answer. Not used for now.</p> : <Doubt f={f} />}</li>)}</ul></section> : null}
      {d.reading.length && !closed ? <section className="dsec"><h3>Read first <span>{d.readingMinutes} min</span></h3><p className="hint">The agent that takes this gets the same pages.</p>{d.reading.map((p) => <PageRow key={p.id} p={p} because={p.because} />)}</section> : null}
      <Checks d={d} />
      {inPlan ? <section className="dsec"><h3>Where it is</h3>{facts}</section> : null}
      <section className="dsec folds">
        {d.files.length ? <Fold title="Files" side={d.files.length}>{<ul className="flist">{d.files.map((f) => <li key={f.path}><span className="mono">{f.path}</span><span className="quiet">{f.state === "holding" ? (f.editedAt ? "changing" : "reserved") : f.state === "waiting" ? "waits" : "planned"}{f.unplanned ? ", not planned" : ""}</span></li>)}</ul>}</Fold> : null}
        <Attempts rows={d.attempts} now={now} />
        <Fold title="History" side={`${d.history.length}${d.historyNext ? "+" : ""}`}><History d={d} /></Fold>
      </section>
    </>
  );
}

/** A request with no list in it has one proof: its merged pull request. */
function OneThing({ d }: { d: Shown }) {
  const open = d.prs.filter((p) => p.state === "open");
  return <section className="proof"><h3>Nothing proves this yet</h3><p className="proofsay">{open.length ? <>{open.map((p, n) => <span key={p.url}>{n ? ", " : ""}<a className="lnk" href={p.url} target="_blank" rel="noreferrer">{p.ref}</a></span>)} {open.length === 1 ? "is" : "are"} open. A merge will prove this.</> : "It was asked for as one thing, so a merged pull request will prove it. None is known yet."}</p></section>;
}

/** Newest first and back to the beginning. The same line many times in a row is one, and opens to each. */
function History({ d }: { d: Shown }) {
  const who = useWho(), named = useNamed(), [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const p = useParts<Told>("item.history", { id: d.item.id }, (r) => r.history as Told[], { first: { ok: true, history: d.history, next: d.historyNext } });
  const line = (h: Told, extra?: ReactNode) => <li key={h.id}><b>{h.by.startsWith("lattice/") ? "Lattice" : who(h.by)}{h.by.split("/")[1] && !/^(web|auto)$/.test(h.by.split("/")[1]!) ? ` · ${h.by.split("/")[1]}` : ""}</b>{named(told(h))}{extra}<time>{ago(h.at, d.at)}</time></li>;
  return <><ol className="hist">{foldRuns(p.rows).flatMap((run) => { const on = isOpen(open, run); return [line(run[0]!, run.length > 1 ? <> <button className="more inline" aria-expanded={on} onClick={() => setOpen((o) => toggled(o, run))}>{on ? "Show less" : `${run.length} times`}</button></> : null), ...(on ? run.slice(1).map((h) => line(h)) : [])]; })}</ol><More p={p} one="entry" many="entries" older="Load older" /></>;
}

function Closed({ i, now, parts = [], onReopen }: { i: ItemView; now: number; parts?: ShownPart[]; onReopen: () => void }) {
  const proved = i.proof?.kind === "merged", gaps = i.state === "done" ? parts.filter((p) => p.state !== "shown") : [];
  return <div className="note-card"><p className="nt">{i.state === "done" ? i.summary ?? "Done" : "Dropped"}</p><p>{i.state === "done" ? proved ? <>GitHub confirms that {i.proof?.ref ?? "the pull request"} was merged.</> : "Someone said this is done. No merged pull request shows it yet." : null}{i.doneAt ? ` ${ago(i.doneAt, now)}.` : ""}</p>{gaps.length ? <p className="warnish gapsay"><Icon name="eye-closed" size="sm" /><span>{gaps.length === 1 ? "One gap" : `${gaps.length} gaps`}: {gaps.slice(0, 3).map((p) => `${p.text}${p.evidence?.unchecked ? ` (not checked: ${p.evidence.unchecked})` : " (not shown)"}`).join("; ")}{gaps.length > 3 ? `; and ${gaps.length - 3} more` : ""}</span></p> : null}<div className="btnrow"><button className="btn" onClick={onReopen}>Open it again</button></div></div>;
}

/** Cards for the few situations where the plan changed. Each says what happens if nobody acts. */
function Callouts({ d, setMode, later }: { d: Shown; setMode: (m: Mode) => void; /** What needs nothing from anybody stands further down. */ later?: boolean }) {
  const { viewer } = useApp(), agent = useAgent(), who = useWho(), whose = useWhose(), named = useNamed(), i = d.item, now = d.at, mine = i.owner === viewer, changed = d.files.filter((f) => f.editedAt && f.state === "holding");
  if (i.state === "done" || i.state === "dropped") return null;
  // The card about the earlier agent already says this one.
  const earlier = i.earlier?.alone ? undefined : i.earlier, stop = earlier ? d.requests.find((r) => r.kind === "stop" && r.state === "open") : undefined;
  const begin = mine && i.presence === "none" && !i.byHand, tired = stuck(i);
  return (
    <>
      {tired ? <Stuck i={i} /> : null}
      {i.offer ? <div className="note-card"><p className="nt"><Icon name="users-group-rounded" />{who(i.offer.by, "You")} offered this to {who(i.offer.to, "you")}</p>{i.offer.note ? <p>{i.offer.note}</p> : null}<p className="quiet">It stays with {who(i.owner, "you")} until then. After a day without an answer the offer ends.</p><div className="btnrow">{i.offer.to === viewer ? <><Do op="item.accept" args={{ id: i.id }} kind="primary">Accept</Do><Do op="item.accept" args={{ id: i.id, pass: true }}>Pass</Do></> : <Do op="item.unoffer" args={{ id: i.id }}>Take the offer back</Do>}</div></div> : null}
      {i.note ? <div className="note-card"><p className="nt"><Icon name="document-text" />Note from {agent(i.note.by, true)}</p><p>{i.note.text}</p></div> : null}
      {i.presence === "silent" && (mine || !later) ? <div className="note-card"><p className="nt"><Icon name="clock-circle" />{i.next.text}</p><p>{i.run ? "Any agent can take it, with everything it saved. If none does, it goes on when it is back." : "Work may still be going on. Any agent can pick it up and gets everything reported so far."}</p><div className="btnrow">{mine && i.run ? <><button className="btn" onClick={() => setMode("release")}>Leave it for anyone</button><Do op="item.byhand" args={{ id: i.id }}>I do it myself</Do></> : mine ? <><Do op="item.vouch" args={{ id: i.id }} kind="primary">It is still going</Do><button className="btn" onClick={() => setMode("release")}>Leave it for anyone</button></> : <button className="btn" onClick={() => setMode("takeover")}>Take over</button>}</div></div> : null}
      {mine && i.byHand ? <div className="note-card slim"><p className="nt"><Icon name="user-circle" />No agent starts this one</p><p>Add a note when something works, so that others can see where it stands.{i.earlier?.alone ? ` ${whose(i.earlier.actor)} ${i.earlier.actor.split("/")[1]} stops when it checks in next.` : ""}</p><div className="btnrow"><Do op="item.byhand" args={{ id: i.id, off: true }}>Let an agent do it</Do></div></div> : null}
      {begin && !tired ? <StartAgent i={i} now={now} leave={earlier ? changed.map((f) => file(f.path)) : []} late={stop?.late ? stop.id : undefined} /> : null}
      {earlier && !begin ? <div className="note-card"><p className="nt"><Icon name="history" />{whose(earlier.actor)} {earlier.actor.split("/")[1]} may still be working on this</p><p>It was asked to stop and has not confirmed.{mine ? changed.length ? changed.length === d.files.length ? <> Its change to <span className="mono">{changed.map((f) => file(f.path)).join(", ")}</span> may not be pushed yet. Read what exists now, and change it once the agent has stopped.</> : <> You can start now. Only leave <span className="mono">{changed.map((f) => file(f.path)).join(", ")}</span> until it has stopped, so that no change is lost.</> : " You can start now: it has not changed a file yet." : " The files it changed are left alone until then."}</p>{stop?.late && !mine ? <div className="btnrow"><Do op="request.withdraw" args={{ request: stop.id, again: true }}>Ask again</Do></div> : null}{earlier.actor.startsWith(`${viewer}/`) ? <div className="btnrow"><Do op="item.stopped" args={{ id: i.id }} kind="primary">It stopped</Do></div> : mine ? <div className="btnrow"><Do op="item.stopped" args={{ id: i.id }}>It has stopped</Do>{stop?.late ? <Do op="request.withdraw" args={{ request: stop.id, again: true }}>Ask again</Do> : null}<Do op="item.return" args={{ id: i.id }}>Give it back</Do></div> : null}</div> : null}
      {mine && i.presence === "none" && !tired ? <PickUp d={d} /> : null}
      {i.shared.filter((s) => s.both || !later).map((s) => <SharedCard key={s.path} s={s} i={i} />)}
      {i.closeTo.length ? <CloseCard i={i} /> : null}
      {i.waitsOn.length ? <div className="note-card"><p className="nt"><Icon name="hourglass" />{i.waitsOn.some((r) => r.dropped) ? "It waits for work that was dropped" : `Starts by itself when ${i.waitsOn.length === 1 ? "this is" : "these are"} done`}</p><ul className="plain">{i.waitsOn.map((r) => <li key={r.id}><ItemLink r={r} /><Do op="item.unwait" args={{ id: i.id, on: r.id }} undo={{ op: "item.wait", args: { id: i.id, on: r.id } }} kind="ghost sm">Do not wait</Do></li>)}</ul></div> : null}
      {i.holdingUp.length ? <div className="note-card slim"><p className="nt"><Icon name="routing-2" />{count(i.holdingUp.length, "assignment starts", "assignments start")} when this is done</p><ul className="plain">{i.holdingUp.map((r) => <li key={r.id}><ItemLink r={r} /></li>)}</ul></div> : null}
      {d.requests.filter((r) => r.kind === "hand_over" && r.state === "open" && r.from === viewer && !r.mine).map((r) => <div key={r.id} className="note-card slim"><p className="nt"><Icon name="chat-round-line" />You asked for this {ago(r.at, now)}</p><p>{i.agent ? `${whose(i.owner)} ${i.agent}` : who(i.owner)} keeps it until there is an answer. {r.dueAt > now ? `An agent of yours can take it from ${clock(r.dueAt)} if none comes.` : "None came, so an agent of yours can take it now."}</p><div className="btnrow"><Do op="request.withdraw" args={{ request: r.id }}>Withdraw the request</Do></div></div>)}
      {d.requests.filter((r) => r.kind !== "hand_over" && r.state === "open" && r.from === viewer && !r.mine && r !== stop).map((r) => <div key={r.id} className="note-card slim"><p className="nt"><Icon name="chat-round-line" />Asked {who(r.to, false)}: {named(r.text)}</p><p>{r.late ? "No answer yet, and it is late." : "Not confirmed yet."}</p><div className="btnrow">{r.late ? <Do op="request.withdraw" args={{ request: r.id, again: true }}>Ask again</Do> : null}<Do op="request.withdraw" args={{ request: r.id }} kind={r.late ? "ghost" : ""}>Withdraw the request</Do></div></div>)}
      {d.requests.filter((r) => r.state === "cannot" && now - r.at < 3 * 86_400_000).slice(0, 1).map((r) => <div key={r.id} className="note-card slim"><p className="nt"><Icon name="danger-triangle" />{who(r.to)} cannot do this: {named(r.text)}</p><p>{r.answer}</p></div>)}
    </>
  );
}

/** Where earlier work stands, for the person who carries on by hand. An agent is told the same. */
function PickUp({ d }: { d: Shown }) {
  const { viewer } = useApp(), i = d.item, from = i.startFrom, changed = d.files.filter((f) => f.editedAt && f.state === "holding");
  const open = d.prs.filter((p) => p.state === "open"), begun = i.earlier || i.startFrom !== i.branch || changed.length || open.length || (i.progress && i.progress.by.split("/")[0] !== viewer);
  if (!begun) return null;
  return <div className="note-card"><p className="nt"><Icon name="git-branch" />Continue from what exists</p><dl className="facts pick">
    <Fact name="Start from">{from ? <span>The last commit on <span className="mono">{from}</span>, not main</span> : "No branch was reported. Look for one before starting again."}</Fact>
    {i.branch && i.branch !== from ? <Fact name="Work on"><span className="mono">{i.branch}</span></Fact> : null}
    {changed.length ? <Fact name="Changed"><span className="mono">{changed.map((f) => f.path).join(", ")}</span></Fact> : null}
    {open.length ? <Fact name="Use">{open.map((p) => <a key={p.url} className="lnk" href={p.url} target="_blank" rel="noreferrer">{p.ref}</a>)}<span>instead of a new pull request</span></Fact> : null}
  </dl></div>;
}

/** What to say to an agent, so nobody has to know a command. Where one starts by itself, there is nothing to say. */
function StartAgent({ i, now, leave, late }: { i: ItemView; now: number; leave: string[]; late?: string }) {
  const start = useStart()(i, now), byhand = <Do op="item.byhand" args={{ id: i.id }}>I do it myself</Do>;
  if (start?.there && (!i.earlier || i.earlier.alone)) return <div className="note-card slim"><p className="nt"><Icon name="check-circle" />Nothing to do here</p><p>You see it here once {start.agent} has started.</p><div className="btnrow">{byhand}</div></div>;
  return <TellAgent i={i.earlier?.alone ? { ...i, earlier: undefined } : i} leave={leave} late={late} other={!!start} byhand={byhand} />;
}
function TellAgent({ i, leave, late, other, byhand }: { i: ItemView; leave: string[]; late?: string; /** One of theirs will start it, but is away. */ other: boolean; byhand: ReactNode }) {
  const { toast, viewer } = useApp(), whose = useWhose(), text = `Work on Lattice assignment ${i.id}`, old = i.earlier ? `${whose(i.earlier.actor)} ${i.earlier.actor.split("/")[1]}` : "";
  return <div className="note-card"><p className="nt"><Icon name="code-square" />{other ? "Start another agent now" : "Start your agent"}</p>
    {i.earlier ? <div className="stillon"><p><Icon name="history" size="sm" /><span><b>You can start now{leave.length ? <>, but leave <span className="mono">{leave.join(", ")}</span> alone</> : null}.</b> {old} may still be working on this{leave.length ? "." : ", but has not changed a file."}</span></p></div> : null}
    <p>{i.earlier ? "Tell it this. To go on yourself, use what is below." : "Tell it this. It gets what works, what is next, the files to stay out of and the pages to read."}</p><div className="copyline"><code>{text}</code><button className="btn primary" onClick={() => void copyText(text).then((ok) => toast(ok ? "Copied. Paste it to your agent." : "Could not copy it."))}><Icon name="copy" size="sm" />Copy</button></div>
    {i.earlier ? null : <div className="btnrow">{byhand}</div>}{i.earlier || other ? null : <Fold title="Let your agents start by themselves"><KeepReady project={i.projectId} /></Fold>}
    {i.earlier ? <div className="oldagent"><p className="hint">{old} was asked to stop and has not confirmed. {leave.length ? <>Its last change may not be pushed yet. Once you know that it stopped, say so here, and <span className="mono">{leave.join(", ")}</span> can change too.</> : "Nothing waits for that."}</p>
      <div className="btnrow"><Do op="item.stopped" args={{ id: i.id }}>It has stopped</Do>{late ? <Do op="request.withdraw" args={{ request: late, again: true }}>Ask again</Do> : null}{i.earlier.actor.startsWith(`${viewer}/`) ? null : <Do op="item.return" args={{ id: i.id }}>Give it back</Do>}</div></div> : null}</div>;
}

const WAYS: Array<[string, string, string]> = [
  ["first", "Go first here", "Asks the other agent to leave the file"],
  ["split", "Move that part to a follow-up", "This can finish now; the rest becomes its own assignment"],
  ["join", "Do it inside the other one", "Their agent makes the change for you"],
  ["both", "Keep both changes", "Whoever merges second puts them together"],
];
function SharedCard({ s, i }: { s: ItemView["shared"][number]; i: ItemView }) {
  const whose = useWhose(), num = useNum(), waits = s.mine === "waiting";
  const other = <ItemLink r={s.other} />;
  return (
    <div className={`note-card${s.both ? " hot" : ""}`}>
      <p className="nt"><Icon name="intersect-minimalistic" /><span><span className="mono">{file(s.path)}</span>{s.both ? " was changed in both" : waits ? ` waits for ${num(s.other)}` : `: ${num(s.other)} waits for this`}</span></p>
      <p>{s.both ? <>This and {other} both changed it. Someone has to choose before either merges.</> : waits ? <>{whose(s.other.owner)} {s.other.agent ?? "agent"} is changing it for {other}. {i.agent ?? "The agent"} works on the other files and gets this one when that merges. Nothing to do.</> : <>{other} leaves it alone until this merges. Nothing to do.</>}</p>
      {s.asked ? <p className="quiet">They were asked. Not confirmed yet.</p> : null}
      <Fold title={s.both ? "Choose what happens" : "Handle it differently"} open={s.both}><div className="ways">{WAYS.filter(([how]) => (waits || s.both) || how !== "first").map(([how, name, does]) => <div key={how}><Do op="file.settle" args={{ id: i.id, path: s.path, how }}>{name}</Do><span className="quiet">{does}</span></div>)}</div></Fold>
    </div>
  );
}

function CloseCard({ i }: { i: ItemView }) {
  const r = i.closeTo[0]!, who = useWho(), num = useNum();
  return <div className="note-card"><p className="nt"><Icon name="link-minimalistic" />This may be the same work as another</p><p><ItemLink r={r} />{r.owner ? `, with ${who(r.owner, "you")}` : ", free"}. Both can go on; nothing is stopped.</p><div className="btnrow"><Do op="item.merge" args={{ id: i.id, into: r.id }}>Same work: fold this into {num(r)}</Do><Do op="item.distinct" args={{ id: i.id, from: r.id }}>Different work</Do></div></div>;
}

function Actions({ i, setMode, closed, lead }: { i: ItemView; setMode: (m: Mode) => void; closed: boolean; /** No card below offers to take over silent work. */ lead?: boolean }) {
  const { viewer } = useApp(), mine = i.owner === viewer, busy = !mine && !!i.owner && !!i.run?.alive, [more, setMore] = useState(false), box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!more) return;
    const out = (e: Event) => { if (!box.current?.contains(e.target as Node)) setMore(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); setMore(false); box.current?.querySelector("button")?.focus(); } };
    document.addEventListener("pointerdown", out); document.addEventListener("keydown", esc, true);
    box.current?.querySelector<HTMLElement>(".menu button")?.focus();
    return () => { document.removeEventListener("pointerdown", out); document.removeEventListener("keydown", esc, true); };
  }, [more]);
  if (closed) return null;
  const pick = (m: Mode) => () => { setMore(false); setMode(m); };
  const list: Array<[string, Mode]> = [...(busy ? [["Help with it", "join"], ["Ask a question", "ask"]] as Array<[string, Mode]> : []), ["Change it", "edit"], ["Make it wait for…", "wait"], ["Split off a part", "split"], ["Fold into another", "merge"], ...(i.owner ? [["Mark it done", "done"] as [string, Mode]] : []), ...(!mine && i.owner ? [["Give it to someone", "give"] as [string, Mode]] : []), ["Drop it", "drop"]];
  // Opens towards the room there is.
  const at = box.current?.getBoundingClientRect(), above = !!at && innerHeight - at.bottom < 40 + 34 * list.length;
  const start = !!at && at.right - 215 < (box.current!.closest(".detail")?.getBoundingClientRect().left ?? 0);
  return (
    <div className="acts">
      {!i.owner ? <><Do op="item.give" args={{ id: i.id, to: "me" }} kind={stuck(i) ? "" : "primary"} undo={{ op: "item.release", args: { id: i.id } }}>Take it</Do><button className="btn" onClick={() => setMode("give")}>Give it to…</button></>
        : mine ? <><button className="btn" onClick={() => setMode("offer")}>Offer to…</button><button className="btn" onClick={() => setMode("release")}>Release</button></>
        : busy ? <><button className="btn" onClick={() => setMode("request")}>Ask for it</button><button className="btn" onClick={() => setMode("takeover")}>Take over now</button></>
        : <>{i.presence === "silent" && !lead ? null : <button className={`btn${i.presence === "silent" ? " primary" : ""}`} onClick={() => setMode("takeover")}>Take over</button>}<button className="btn" onClick={() => setMode("join")}>Help</button></>}
      {busy ? null : <button className="btn" onClick={() => setMode("ask")}>Ask</button>}
      <div className="menubox" ref={box}><button className="btn icon" aria-label="More actions" aria-expanded={more} aria-haspopup="menu" onClick={() => setMore((m) => !m)}><Icon name="menu-dots" /></button>
        {more ? <div className={`menu${above ? " above" : ""}${start ? " start" : ""}`} role="menu" onKeyDown={(e) => { if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return; e.preventDefault(); const all = [...e.currentTarget.querySelectorAll("button")], n = all.indexOf(document.activeElement as HTMLButtonElement); all[(n + (e.key === "ArrowDown" ? 1 : -1) + all.length) % all.length]?.focus(); }}>{list.map(([name, m]) => <button key={name} role="menuitem" className={m === "drop" ? "warn" : ""} onClick={pick(m)}>{name}</button>)}</div> : null}
      </div>
    </div>
  );
}

function ModeForm({ mode, d, done }: { mode: Exclude<Mode, null>; d: Shown; done: () => void }) {
  const { viewer, names = {} } = useApp(), who = useWho(), i = d.item, people = useRead<{ people: Array<{ login: string }> }>("people.list");
  const everyone = people?.ok ? people.people.map((p) => p.login) : Object.keys(names), others = everyone.filter((p) => p !== viewer && p !== i.owner);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { box.current?.scrollIntoView({ block: "nearest", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" }); }, [mode]);
  const note: Field = { name: "note", label: "What is done, and what is left", kind: "text", optional: true, max: 400 };
  const F: Record<Exclude<Mode, null>, { title: string; says?: string; op: string; args?: Record<string, unknown>; fields: Field[]; submit: string; danger?: boolean }> = {
    offer: { title: "Offer it to a teammate", says: "It stays yours until they accept.", op: "item.offer", fields: [{ name: "to", label: "Teammate", kind: "person" }, note], submit: "Offer it" },
    give: { title: "Give it to someone", says: "They are told at once. Any of their agents can start.", op: "item.give", fields: [{ name: "to", label: "Person", kind: "person" }], submit: "Give it" },
    release: { title: "Release it", says: "Any agent can then take it. Your notes stay with it.", op: "item.release", fields: [note], submit: "Release it" },
    takeover: { title: "Take over", says: `${who(i.owner, false)} is told, and ${i.run?.alive ? `${i.agent} stops when it checks in next, usually within a minute` : i.agent ? `${i.agent} is asked to stop` : "nothing is lost"}. ${i.agent && i.branch ? `You go on from ${i.branch}, on a branch of your own. What ${i.agent} has not pushed is not there yet. ` : ""}You do not need permission.`, op: "item.takeover", args: { version: i.version }, fields: [{ name: "why", label: "Reason they will see", optional: true, max: 200 }], submit: "Take over" },
    request: { title: "Ask for it", says: `${who(i.owner, false)}’s ${i.agent ?? "agent"} is asked to push what it has and hand it over. It keeps the work until it answers.`, op: "item.request", fields: [{ name: "why", label: "Why you should have it", max: 200 }], submit: "Ask for it" },
    join: { title: "Help with it", says: `${who(i.owner, false)} stays responsible.`, op: "item.join", fields: [{ name: "part", label: "The part you will do", optional: true, max: 160 }], submit: "Join" },
    edit: { title: "Change it", op: "item.edit", fields: [{ name: "title", label: "What should exist when it is done", value: i.title, max: 160 }, { name: "brief", label: "What done looks like", kind: "text", optional: true, value: i.brief, max: 4000 }, { name: "next", label: "Next step", optional: true, max: 160, value: i.next.kind === "do" ? i.next.text : "" }], submit: "Save" },
    wait: { title: "Make it wait", says: "It starts by itself when the other one is done.", op: "item.wait", fields: [{ name: "on", label: "Wait for", kind: "item" }], submit: "Wait for it" },
    split: { title: "Split off a part", says: "The part becomes its own assignment, right below this one.", op: "item.split", fields: [{ name: "title", label: "The part", max: 160 }, { name: "paths", label: "Files that go with it, one on each line", kind: "lines", optional: true }, { name: "after", label: "It waits until this one is done", kind: "check" }], submit: "Split it off" },
    merge: { title: "Fold it into another", says: "Its notes, files and pull requests move along. Its people become helpers.", op: "item.merge", fields: [{ name: "into", label: "The assignment that stays", kind: "item" }], submit: "Fold it in" },
    done: { title: "Mark it done", says: d.prs.some((p) => p.state === "open") ? `Its pull request is still open. When it merges, ${d.unresolved ? "this stays open until every part has evidence" : "this is done by itself"}.` : "Without a merged pull request, it is shown as done with no proof.", op: "item.done", fields: [{ name: "summary", label: "What now exists", max: 280 }], submit: "Mark it done" },
    drop: { title: "Drop it", says: i.holdingUp.length ? `${count(i.holdingUp.length, "assignment waits", "assignments wait")} for this and will be able to start.` : "It leaves the list. You can open it again.", op: "item.drop", fields: [{ name: "why", label: "Reason", max: 200 }], submit: "Drop it", danger: true },
    reopen: { title: "Open it again", op: "item.reopen", fields: [{ name: "why", label: "Reason", max: 200 }], submit: "Open it again" },
    ask: { title: "Ask about it", says: "The answer stays with this assignment.", op: "ask.send", args: { item: i.id }, fields: [{ name: "to", label: "Who", kind: "person", value: i.owner && i.owner !== viewer ? i.owner : "" }, { name: "text", label: "Question", kind: "text", max: MAX_ASK_LENGTH }], submit: "Ask" },
  };
  const f = F[mode], args = { ...(mode === "ask" ? {} : { id: i.id }), ...f.args };
  return <div className="modeform" ref={box}><h3>{f.title}</h3>{f.says ? <p className="hint">{f.says}</p> : null}<Form key={mode} op={f.op} args={args} fields={f.fields} submit={f.submit} danger={f.danger} people={mode === "ask" ? everyone.filter((p) => p !== viewer) : mode === "give" ? everyone.filter((p) => p !== i.owner) : others} not={i.id} onDone={done} onCancel={done} /></div>;
}

function Checks({ d }: { d: Shown }) {
  const r = useRead<{ changes: Change[] }>("change.show", { item: d.item.id });
  const c = r?.ok ? r.changes[0] : undefined;
  if (!c && !d.guards.length) return null;
  return <section className="dsec"><h3>Checks {c ? <span className="mono">{c.sha.slice(0, 7)}</span> : null}</h3>{c ? <ChangeCheck c={c} brief /> : <p className="hint">{count(d.guards.length, "safeguard applies", "safeguards apply")} here. The agent is told before it starts.</p>}
    {!c ? <ul className="plain">{d.guards.map((g) => <li key={g.id}><Link className="ilink" to={`/safeguards/${g.id}`}>{g.title}</Link></li>)}</ul> : null}</section>;
}

