// What the team knows, one sentence at a time. The subject stands on the left,
// the sentence beside it, and under it who said so and where it comes from.
// Two answers about one thing stand side by side until someone settles it.
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";
import type { FactView } from "../../../convex/lib/ops/fact";
import { ago, count, Empty, Face, Fold, pageUrl, Waiting } from "../bits";
import { useApp, useNamed, useWho, useWhose } from "../ctx";
import { Look, More, NoMatch, useLook, useParts, useShown } from "../lists";
import { useAct, useBusy, useRead, useTitle, type Reply } from "../ops";
import { Icon } from "../ui";
import { VaultNav } from "./Vault";

export type { FactView };
interface Dispute { id: string; about: string; because: string; facts: FactView[] }

/** “You”, “Jordan” or “Jordan’s codex”. */
export function useVoice() {
  const who = useWho(), whose = useWhose();
  return (by: string, small?: boolean) => { const agent = by.split("/")[1]; return agent && agent !== "web" && agent !== "auto" ? `${whose(by, small)} ${agent}` : who(by, small ? "you" : "You"); };
}
/** A person is a circle. An agent has the colour of its person and corners of its own. */
export const Voice = ({ by }: { by: string }) => { const agent = by.split("/")[1]; return <span className={agent && agent !== "web" && agent !== "auto" ? "voice agentvoice" : "voice"}><Face login={by.split("/")[0]} /></span>; };

function Source({ s }: { s: FactView["sources"][number] }) {
  if (s.kind === "link") return <a className="lnk" href={s.url} target="_blank" rel="noreferrer noopener">{s.title}</a>;
  return <Link className="lnk" to={s.kind === "page" ? pageUrl(s.id) : s.kind === "item" ? `/p/${s.project}/a/${s.id}` : `/p/${s.project}/talk/${s.id}`}>{s.title}</Link>;
}
/** Who said it, from where, and when. */
export function From({ f, now }: { f: FactView; now: number }) {
  const voice = useVoice(), who = useWho(), some = f.sources.slice(0, 2);
  return (
    <p className="factfrom"><Voice by={f.by} /><span>{voice(f.by)}, {ago(f.at, now)}{some.length ? ", from " : ""}{some.map((s, n) => <span key={s.id}>{n ? " and " : ""}<Source s={s} /></span>)}{f.sources.length > 2 ? ` and ${f.sources.length - 2} more` : ""}{f.also.length ? `. ${f.also.slice(0, 2).map((x, n) => voice(x, n > 0)).join(" and ")}${f.also.length > 2 ? ` and ${f.also.length - 2} others` : ""} said so too` : ""}{!f.checkedBy || f.standing === "stale" || f.standing === "doubted" ? null : <><span className="apart">{" "}</span>{f.standing === "checked" ? <span className="factok"><Icon name="check-circle" size="sm" />Checked by {who(f.checkedBy, "you")}</span> : <span className="factby">Checked by {voice(f.checkedBy, true)}</span>}</>}</span></p>
  );
}
/** Said only where a reader should not simply believe it. */
export const Doubt = ({ f }: { f: FactView }) => f.standing === "stale" || f.standing === "doubted" || (f.standing === "disputed" && f.why) ? <p className="factwhy"><Icon name={f.standing === "doubted" ? "question-circle" : "clock-circle"} size="sm" /><span>{f.why?.endsWith("may be out of date.") ? <b>{f.why}</b> : <><b>{f.standing === "doubted" ? "Doubted" : "May be out of date"}.</b> {f.why}</>}</span></p> : f.standing === "replaced" ? <p className="factwhy plainwhy">Another answer took its place.</p> : null;

// ---- writing one down ------------------------------------------------------------------

export function FactForm({ project, name, about: subject = "", text: was = "", replaces, onDone, onCancel }: { project?: string; /** What the project is called. */ name?: string; about?: string; text?: string; replaces?: string[]; onDone: () => void; onCancel: () => void }) {
  const { org } = useApp(), act = useAct(), named = useNamed(), id = useId(), [busy, run] = useBusy(), [text, setText] = useState(was), [about, setAbout] = useState(subject), [link, setLink] = useState(""), [all, setAll] = useState(!project), [no, setNo] = useState<Reply | null>(null), ready = !!text.trim() && !!about.trim();
  const send = (sure?: boolean) => run(async () => {
    const r = await act("fact.share", { text, about, ...(all ? {} : { project }), ...(link.trim() ? { links: [link.trim()] } : {}), ...(replaces ? { replaces } : {}), ...(sure ? { sure } : {}) }, { own: true });
    if (r.ok) onDone(); else setNo(r);
  });
  return (
    <form className="factform" onSubmit={(e) => { e.preventDefault(); if (ready) void send(); }} onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); onCancel(); } if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); if (ready) void send(); } }}>
      <label htmlFor={`${id}t`}>What is true?</label><textarea id={`${id}t`} className="field" rows={2} autoFocus maxLength={280} value={text} placeholder="One sentence, as you would say it" onChange={(e) => { setText(e.target.value); setNo(null); }} />
      <div className="factpair"><div><label htmlFor={`${id}a`}>What is it about?</label><input id={`${id}a`} className="field" maxLength={60} value={about} autoComplete="off" placeholder="Releases" onChange={(e) => { setAbout(e.target.value); setNo(null); }} /></div>
        <div><label htmlFor={`${id}l`}>Where does it say so? <span className="quiet">(optional)</span></label><input id={`${id}l`} className="field" type="url" inputMode="url" value={link} autoComplete="off" placeholder="https://" onChange={(e) => { setLink(e.target.value); setNo(null); }} /></div></div>
      {project && !replaces ? <label className="check"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />It holds for all of {org}, not only for {name}</label> : null}
      {no ? <p className="errline" role="alert">{named(no.say ?? "That did not work.")}</p> : null}
      <div className="btnrow">{no?.error === "looks_private" ? <button type="button" className="btn primary" aria-disabled={busy} onClick={() => void send(true)}>Share it anyway</button> : <button className={`btn ${ready ? "primary" : "short"}`} aria-disabled={busy || !ready}>{replaces ? "Use this instead" : "Share"}</button>}<button type="button" className="btn ghost" onClick={onCancel}>Cancel</button></div>
    </form>
  );
}

// ---- one fact ----------------------------------------------------------------------------

function Fact({ f, now, open, onOpen, copy }: { f: FactView; now: number; open: boolean; onOpen: (on: boolean) => void; /** It is on the page a second time, and links lead to the other one. */ copy?: boolean }) {
  const id = useId();
  return (
    <li id={copy ? undefined : `fact-${f.id}`} className={`fact${open ? " open" : ""}`}>
      <button className="facttext" aria-expanded={open} aria-controls={id} onClick={() => onOpen(!open)}><span>{f.text}</span><Icon name="alt-arrow-right" size="sm" /></button>
      <From f={f} now={now} /><Doubt f={f} />
      {open ? <div id={id} className="factmore"><Deeds f={f} now={now} onGone={() => onOpen(false)} /></div> : null}
    </li>
  );
}
/** What can be done about it, and what was said before. */
function Deeds({ f, now, onGone }: { f: FactView; now: number; onGone: () => void }) {
  const act = useAct(), voice = useVoice(), named = useNamed(), [busy, run] = useBusy(), [mode, setMode] = useState<"" | "doubt" | "correct">(""), [why, setWhy] = useState(""), [no, setNo] = useState(""), r = useRead<{ past: FactView[]; beside: FactView[] }>("fact.show", { fact: f.id }), id = useId();
  const own = f.standing === "held" || f.standing === "private", decide = (answer: string) => run(async () => { const x = await act("fact.keep", { fact: f.id, answer }); if (x.ok) onGone(); });
  // A decision can be reversed long after it was made, also by whoever only heard of it.
  const again = (all: FactView[]) => <button className="btn reopen" aria-disabled={busy} onClick={() => void run(async () => { const x = await act("fact.reopen", { fact: f.id, with: all.map((y) => y.id) }); if (x.ok) onGone(); })}>Open the question again</button>;
  if (mode === "correct") return <FactForm project={f.project} about={f.about} text={f.text} replaces={[f.id]} onDone={() => { setMode(""); onGone(); }} onCancel={() => setMode("")} />;
  if (mode === "doubt") return <form className="factform" onSubmit={(e) => { e.preventDefault(); if (why.trim()) void run(async () => { const x = await act("fact.doubt", { fact: f.id, why }, { own: true }); if (x.ok) setMode(""); else setNo(named(x.say ?? "")); }); }} onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); setMode(""); } }}><label htmlFor={id}>What makes you doubt it?</label><input id={id} className="field" autoFocus maxLength={200} autoComplete="off" value={why} onChange={(e) => { setWhy(e.target.value); setNo(""); }} />{no ? <p className="errline" role="alert">{no}</p> : null}<div className="btnrow"><button className={`btn ${why.trim() ? "primary" : "short"}`} aria-disabled={busy || !why.trim()}>Mark it as doubted</button><button type="button" className="btn ghost" onClick={() => setMode("")}>Cancel</button></div></form>;
  return (
    <>
      {own ? <div className="btnrow"><button className="btn" aria-disabled={busy} onClick={() => void decide("share")}>Share it</button><button className="btn" aria-disabled={busy} onClick={() => void decide("forget")}>Delete it</button></div>
        : f.standing === "replaced" ? f.mine ? <div className="btnrow"><button className="btn" aria-disabled={busy} onClick={() => void decide("private")}>Stop sharing it</button></div> : null : <div className="btnrow"><button className="btn" aria-disabled={busy} onClick={() => void run(() => act("fact.check", { fact: f.id }))}>It still holds</button><button className="btn" onClick={() => setMode("correct")}>Correct it</button><button className="btn" onClick={() => setMode("doubt")}>I doubt it</button>{f.mine ? <button className="btn" aria-disabled={busy} onClick={() => void decide("private")}>Stop sharing it</button> : null}</div>}
      {f.checkedBy && f.checkedWhy ? <p className="factreason">{voice(f.checkedBy)} gave this reason: {f.checkedWhy}</p> : null}
      {r?.ok && r.beside.length ? <div className="past"><h4>Said to hold as well</h4><ul>{r.beside.map((x) => <li key={x.id}><p>{x.text}</p><From f={x} now={now} /></li>)}</ul>{again(r.beside)}</div> : null}
      {r?.ok && r.past.length ? <div className="past"><h4>What it replaced</h4><ul>{r.past.map((x) => <li key={x.id}><p>{x.text}</p><From f={x} now={now} /></li>)}</ul>{f.standing === "replaced" ? null : again(r.past)}</div> : null}
    </>
  );
}

// ---- two answers -----------------------------------------------------------------------

export function Disputes({ all, now, asked, heading: H = "h2" }: { all: Dispute[]; now: number; /** A link led to this one of the answers. */ asked?: string; heading?: "h2" | "h3" }) {
  // Closed until it is wanted: what is settled is what most people came for. The answers are known by any of them, as the first may change.
  const [picked, pick] = useState<string | null>(), led = asked && all.some((d) => d.facts.some((f) => f.id === asked)) ? asked : null, at = picked === undefined ? led : picked;
  // Many open questions do not push what is known off the page.
  const [every, setEvery] = useState(false), most = every ? all.length : Math.max(2, all.findIndex((d) => d.facts.some((f) => f.id === led)) + 1);
  return <>{all.slice(0, most).map((d) => <Settle key={d.facts.map((f) => f.id).sort().join()} d={d} now={now} H={H} open={d.facts.some((f) => f.id === at)} onOpen={(on) => pick(on ? d.id : null)} />)}{all.length > most ? <button className="more moredisputes" onClick={() => setEvery(true)}>{all.length - most} more to decide</button> : null}</>;
}
function Settle({ d, now, H, open, onOpen }: { d: Dispute; now: number; H: "h2" | "h3"; open: boolean; onOpen: (on: boolean) => void }) {
  const act = useAct(), whose = useWhose(), one = new Set(d.facts.map((f) => f.by.split("/")[0])).size < d.facts.length, [busy, run] = useBusy(), [own, setOwn] = useState(false), id = useId(), two = d.facts.length === 2, project = d.facts.find((f) => f.project)?.project;
  const settle = (fact: string, how: string) => run(() => act("fact.settle", { fact, how, shown: d.facts.map((f) => f.id) })), box = useId();
  return (
    <section className={`dispute${open ? " open" : ""}`} aria-labelledby={id}>
      <H id={id}><button aria-expanded={open} aria-controls={box} onClick={() => onOpen(!open)}><span><b>{d.about}</b><small>{two ? "Two" : d.facts.length} answers, someone has to decide</small></span><Icon name="alt-arrow-right" size="sm" /></button></H>
      {open ? <div id={box} className="disputebody"><p className="settlenote">Agents use {one ? "the first" : whose(d.facts[0]!.by.split("/")[0]!, true)} answer for now, because {d.because.charAt(0).toLowerCase() + d.because.slice(1)} Choose one to settle it.</p>
      <ul className={two ? "answers" : "answers many"}>{d.facts.map((f, n) => <li key={f.id} id={`fact-${f.id}`}>
        <p className={`used${n ? " not" : ""}`}>{n ? "Not used for now" : <><Icon name="check-circle" size="sm" />Used for now</>}</p><p className="answer1">{f.text}</p><From f={f} now={now} /><Doubt f={f} />
        <button className="btn" aria-disabled={busy} aria-label={`Use this answer: ${f.text}`} onClick={() => void settle(f.id, "this")}>Use this answer</button></li>)}</ul>
      {own ? <FactForm project={project} about={d.about} replaces={d.facts.map((f) => f.id)} onDone={() => setOwn(false)} onCancel={() => setOwn(false)} />
        : <p className="ways"><button className="lnk" aria-disabled={busy} onClick={() => void settle(d.facts[0]!.id, "all")}>{two ? "Both are true" : "All of them are true"}</button><button className="lnk" onClick={() => setOwn(true)}>Write another answer</button></p>}</div> : null}
    </section>
  );
}

// ---- all of it ---------------------------------------------------------------------------

interface Topic { key: string; about: string; project?: string; facts: FactView[] }
const topicsOf = (all: FactView[]) => all.reduce<Topic[]>((out, f) => { const key = `${f.project ?? ""} ${f.about.toLowerCase()}`, last = out.at(-1); if (last?.key === key) last.facts.push(f); else out.push({ key, about: f.about, project: f.project, facts: [f] }); return out; }, []);

function TopicRow({ t, now, asked, open, setOpen }: { t: Topic; now: number; asked?: string; open?: string; setOpen: (id?: string) => void }) {
  const at = t.facts.findIndex((f) => f.id === asked), [some, rest] = useShown(t.facts, Math.max(3, at + 1), 20), id = useId();
  return <section className="topic" aria-labelledby={id}><h4 id={id}>{t.about}</h4><div><ul>{some.map((f) => <Fact key={f.id} f={f} now={now} open={open === f.id} onOpen={(on) => setOpen(on ? f.id : undefined)} />)}</ul>{rest}</div></section>;
}

/** The facts of a project and of everywhere, or, with no project, of the whole organization. */
export function Facts({ project, name, few, waiting, title }: { project?: string; name?: string; /** The head of a page that is about nothing else. */ title?: ReactNode; /** Only the first of them, on a page that is about more. */ few?: number; /** What waits for this person comes first. */ waiting?: ReactNode }) {
  const { org } = useApp(), look = useLook("fact.q"), [params, setParams] = useSearchParams(), asked = params.get("fact") ?? undefined, [weak, setWeak] = useState(false), [adding, setAdding] = useState(false), [open, setOpen] = useState(asked);
  const p = useParts<FactView>("fact.list", { ...(project ? { project } : {}), ...(few ? { scope: "org" } : {}), ...(look.q ? { q: look.q } : {}), ...(weak ? { check: true } : {}) }, (r) => r.facts as FactView[]), r = p.first, now = (r?.at as number) ?? 0;
  const names = (r?.names ?? {}) as Record<string, string>, disputes = (r?.disputes ?? []) as Dispute[], counts = r?.counts as { all: number; check: number } | undefined, topics = topicsOf(p.rows), at = asked ? topics.findIndex((t) => t.facts.some((f) => f.id === asked)) : -1, [some, rest] = useShown(topics, Math.max(few ?? 12, few ? 0 : at + 1), 40);
  // A link to one fact opens it. When it is not in the list, because it was replaced for example, it stands above.
  const listed = !!asked && (p.rows.some((f) => f.id === asked) || disputes.some((d) => d.facts.some((f) => f.id === asked))), one = useRead<{ fact: FactView; use?: string }>("fact.show", { fact: asked ?? "" }, !!asked && !!r?.ok && !listed && !few), seen = useRef<string>();
  useEffect(() => { if (!asked || !r?.ok || seen.current === asked) return; const el = document.getElementById(`fact-${asked}`); if (!el) return; seen.current = asked; setOpen(asked); el.scrollIntoView({ block: "center" }); (el.closest(".dispute") ?? el).querySelector<HTMLElement>("button")?.focus({ preventScroll: true }); }, [asked, r, one]);
  const lots = (counts?.all ?? 0) > 20 || !!look.text, scopes = new Set(topics.map((t) => t.project ?? "")).size;
  let before: string | undefined;
  return (
    <section className="known" {...(title ? { "aria-label": "Everything we know" } : { "aria-labelledby": `known${few ?? ""}` })}>
      <div className="knownhead">{title ?? <h2 id={`known${few ?? ""}`}>{project ? "What we know" : few ? <Link to="/knowledge/facts">What {org} knows<Icon name="alt-arrow-right" size="sm" /></Link> : null}</h2>}<span className="knownacts">{!few && (counts?.check || weak) ? <button className="btn ghost" aria-pressed={weak} onClick={() => setWeak((x) => !x)}>Needs a look<span className="quiet">{counts?.check}</span></button> : null}{adding ? null : <button className="btn addfact" aria-label="Add a fact" onClick={() => setAdding(true)}><Icon name="plus" size="sm" /><span>Add a fact</span></button>}</span></div>
      {adding ? <FactForm project={project} name={name} onDone={() => setAdding(false)} onCancel={() => setAdding(false)} /> : null}
      {waiting}
      {!few && lots ? <div className="tools factools"><Look look={look} label="Search the facts" /></div> : null}
      {one ? one.ok ? <ul className="onefact"><Fact f={one.fact} now={now} open onOpen={() => setParams((x) => { x.delete("fact"); return x; }, { replace: true })} /></ul> : <p className="calm" role="status">{one.say} It may have been taken back.</p> : null}
      {!r ? <Waiting rows={3} label="Loading what is known" /> : !r.ok ? <Empty title="What is known could not be shown"><p>{r.say}</p></Empty>
        : !topics.length && !disputes.length ? look.q ? <NoMatch q={look.q} onClear={() => look.set("")} /> : weak ? <Empty title="Nothing needs a look" /> : adding ? null : <div className="blank"><h3>Nothing yet</h3><p>Agents add what they learn while they work: a requirement, a date, a limit. You can too.</p></div>
        : <><Disputes all={few ? disputes.slice(0, 1) : disputes} now={now} asked={asked} heading="h3" />
          {some.length ? <div className="spec">{some.map((t) => { const place = t.project ?? "", head = place !== before && (project ? !place && scopes > 1 : scopes > 1); before = place; return <div key={t.key}>{head ? <h3 className="scope">{place ? <Link to={`/p/${place}/knowledge`}>{names[place] ?? place}</Link> : `Everywhere in ${org}`}</h3> : null}<TopicRow t={t} now={now} asked={asked} open={open} setOpen={setOpen} /></div>; })}</div> : null}
          {few ? topics.length > some.length || disputes.length > 1 || (counts && counts.all > p.rows.length) ? <Link className="lnk small" to="/knowledge/facts">All {counts?.all} facts</Link> : null : <>{rest}{rest ? null : <More p={p} one="fact" />}</>}</>}
    </section>
  );
}

/** Everything the organization knows, and what this person and their agents put there. */
export function FactsPage() {
  const { org } = useApp(), p = useParts<FactView>("fact.mine", {}, (r) => r.facts as FactView[]), r = p.first, held = (r?.held ?? []) as FactView[], [open, setOpen] = useState<string>();
  useTitle("Facts");
  return (
    <main className="wide vault facts1"><VaultNav />
      <Facts title={<div className="phead"><h1>Facts</h1><p>Short things {org} can rely on. Agents read them before they start, and say where each one comes from.</p></div>} waiting={held.length ? <Held all={held} now={r!.at as number} /> : null} />
      {p.rows.length ? <Fold title="Shared by you and your agents" side={p.total}><p className="hint">You can stop sharing any of these. Your agents then keep it to themselves.</p><ul className="onefact">{p.rows.map((f) => <Fact key={f.id} copy f={f} now={r!.at as number} open={open === f.id} onOpen={(on) => setOpen(on ? f.id : undefined)} />)}</ul><More p={p} one="fact" /></Fold> : null}
    </main>
  );
}

// ---- what only its person sees --------------------------------------------------------------

export interface HeldFact { id: string; text: string; about: string; project?: string; why?: string; by: string; at: number }
/** An agent was unsure. Nothing of it is anywhere else until this person says so. */
export function HeldCard({ f, now }: { f: HeldFact; now: number }) {
  const act = useAct(), named = useNamed(), voice = useVoice(), [busy, run] = useBusy(), [words, setWords] = useState<string | null>(null), id = useId();
  const say = (answer: string) => run(() => act("fact.keep", { fact: f.id, answer, ...(answer === "share" && words?.trim() ? { text: words } : {}) }));
  return (
    <article className="ycard heldfact"><p className="onlyyou"><Icon name="lock-keyhole-minimalistic" size="sm" />Only you can see this<time>{ago(f.at, now)}</time></p>
      {words === null ? <p className="ctext">{f.text}</p> : <div className="own"><label htmlFor={id}>What everyone may read</label><textarea id={id} className="field" rows={2} autoFocus maxLength={280} value={words} onChange={(e) => setWords(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); setWords(null); } }} /></div>}
      <p className="cwhy">{voice(f.by)} asks whether the team may know this. {f.why ? named(f.why).replace(/([^.!?])$/, "$1.") : ""}</p>
      <div className="btnrow"><button className={`btn ${words === null || words.trim() ? "primary" : "short"}`} aria-disabled={busy || (words !== null && !words.trim())} onClick={() => { if (words === null || words.trim()) void say("share"); }}>{words === null ? "Share it" : "Share these words"}</button><button className="btn" aria-disabled={busy} onClick={() => void say("private")}>Keep private</button>{words === null ? <button className="btn ghost" onClick={() => setWords(f.text)}>Edit</button> : null}</div></article>
  );
}
export const Held = ({ all, now }: { all: Array<HeldFact | FactView>; now: number }) => { const [some, rest] = useShown(all, 2, 10); return <div className="you heldones" role="group" aria-label={count(all.length, "thing only you can see", "things only you can see")}>{some.map((f) => <HeldCard key={f.id} f={f} now={now} />)}{rest}</div>; };
