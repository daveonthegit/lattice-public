// The first page: one ranked list for the whole team, and beside it what needs
// this person or the assignment they opened.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { Agent, ago, Empty, Face, file, Stage, Waiting, type ItemView } from "../bits";
import { useApp, useNum, useWho } from "../ctx";
import { age } from "../format";
import { teamList } from "../lastProject";
import { Look, More, NoMatch, useLook, useParts } from "../lists";
import { useAct, useTitle } from "../ops";
import { Icon } from "../ui";
import { Assignment, useAlone } from "./Assignment";
import { ForYou } from "./ForYou";

type Filter = "all" | "mine" | "person" | "free";
interface Stack { at: number; items: ItemView[]; /** Matching the words, by filter. */ counts: Record<Filter, number>; /** The whole list, whatever is shown of it. */ stack: number; done: ItemView[]; doneTotal: number; everDone: number; lastHeardAt: number | null }
/** Above this many rows, words find one faster than the eye. */
const LOOKS = 20;
const FILTERS: Array<[Filter, string]> = [["all", "All"], ["mine", "Yours"], ["person", "Needs attention"], ["free", "Free"]];

export function StackPage({ above }: { above?: React.ReactNode }) {
  const { id } = useParams(), { org, viewer, openNew, from } = useApp(), nav = useNavigate(), narrow = useAlone();
  const [params, setParams] = useSearchParams(), filter = (FILTERS.find(([k]) => k === params.get("show"))?.[0] ?? "all") as Filter;
  const look = useLook(), rows = useParts<ItemView>("stack.list", { filter, ...(look.q ? { q: look.q } : {}) }, (r) => r.items as ItemView[]), stack = rows.first as (Stack & { ok: boolean; say?: string }) | undefined;
  useTitle(id ? undefined : "Now");
  const close = useCallback(() => {
    if (from) {
      nav(from.to);
      // The page may still be loading its rows.
      const find = (n: number) => {
        const row = document.querySelector<HTMLElement>(`main a[href="/a/${id}"]`);
        if ((document.activeElement ?? document.body) !== document.body) return;
        if (row) { row.focus({ preventScroll: true }); row.scrollIntoView({ block: "center" }); } else if (n) setTimeout(() => find(n - 1), 50);
      };
      setTimeout(() => find(30), 50);
      return;
    }
    nav({ pathname: teamList(org, viewer), search: params.toString() });
    requestAnimationFrame(() => document.getElementById(`i-${id}`)?.focus({ preventScroll: true }));
  }, [nav, params, id, from, org, viewer]);
  useEffect(() => {
    if (!id) return;
    const key = (e: KeyboardEvent) => { if (e.key === "Escape" && !e.defaultPrevented && !document.querySelector("dialog[open]")) close(); };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [id, close]);

  const empty = stack?.ok && stack.stack === 0 && stack.everDone === 0;
  return (
    <main className={`two${id ? " has-open" : ""}`}>
      <div className="listside">
        {above}
        {narrow ? <div className="phone-you"><ForYou compact bare={!!empty} /></div> : null}
        <div className="lhead" id="work"><h1>Active work</h1>
          {empty ? null : <div className="filters" role="group" aria-label="Show">
            {FILTERS.map(([k, name]) => <button key={k} aria-pressed={filter === k} onClick={() => setParams((p) => { if (k === "all") p.delete("show"); else p.set("show", k); return p; }, { replace: true })}>{name}<span>{stack?.ok ? stack.counts[k] : ""}</span></button>)}
          </div>}
        </div>
        {stack?.ok && (stack.stack > LOOKS || look.text) ? <Look look={look} label="Search active work" /> : null}
        <p className="lsub">{empty ? "One order for the whole team. Agents take work from the top." : filter === "all" ? `One order for the whole team. Agents take work from the top. ${matchMedia("(pointer: coarse)").matches ? "Tap" : "Click or drag"} a number to move its row.` : filter === "mine" ? "What you are responsible for." : filter === "person" ? "Silent, stuck, in review, or without an agent. What only you can answer is under For you." : "Nobody has these yet. Any agent can take one."}</p>
        {!stack ? <Waiting rows={7} label="Loading assignments" /> : !stack.ok ? <Empty title="The list could not be shown"><p>{stack.say}</p></Empty>
          : empty ? <FirstRun />
          : look.q && !stack.counts[filter] ? <NoMatch q={look.q} onClear={() => look.set("")} />
          : <><List rows={rows.rows} at={stack.at} total={stack.stack} filter={filter} openId={id} viewer={viewer} /><More p={rows} one="assignment" /></>}
        {stack?.ok && stack.stack > 0 ? <button className="addrow" onClick={() => openNew?.()}><Icon name="plus" size="sm" />Add an assignment</button> : null}
        {stack?.ok && (stack.doneTotal > 0 || stack.everDone > 0) && filter === "all" ? <Done items={stack.done} total={stack.doneTotal} now={stack.at} q={look.q} /> : null}
        {stack?.ok ? <p className="lfoot">{stack.lastHeardAt ? `Last report ${ago(stack.lastHeardAt, stack.at)}. ` : ""}Lattice knows what agents and GitHub report. No report does not mean nothing is happening. <Link className="lnk" to="/activity">Activity</Link></p> : null}
      </div>
      <aside className="panelside" aria-label={id ? "Assignment" : "For you"}>
        {id ? <Assignment key={id} id={id} onClose={close} /> : narrow ? null : <ForYou bare={!!empty} />}
      </aside>
    </main>
  );
}

function FirstRun() {
  const { openNew } = useApp();
  return (
    <Empty title="Nothing on the list yet">
      <p>First steps takes you through these, to a finished assignment. You can also add work right away.</p>
      <ol className="steps firstrun">{[["Connect a repository", "Its pages become knowledge everyone can ask.", "/knowledge/sources"], ["Connect your agent", "Two commands to copy. It then sees this list.", "/start"], ["Add an assignment", "Say what should exist. Any agent can take it."]].map(([name, text, to], n) => <li key={name}><span className="pin" aria-hidden="true">{n + 1}</span><div><h3>{to ? <Link className="lnk" to={to}>{name}</Link> : <button className="lnkbtn" onClick={() => openNew?.()}>{name}</button>}</h3><p className="hint">{text}</p></div></li>)}</ol>
      <div className="btnrow"><Link className="btn primary" to="/start">First steps</Link></div>
    </Empty>
  );
}

function List({ rows, at, total, filter, openId, viewer }: { rows: ItemView[]; at: number; total: number; filter: Filter; openId?: string; viewer: string }) {
  const act = useAct(), box = useRef<HTMLOListElement>(null);
  // Where a move puts each row, shown at once and kept until the server agrees. Places are those of the whole list, also when only a part of it is here.
  const [places, setPlaces] = useState<Map<string, number> | null>(null), [moved, setMoved] = useState<string | null>(null), listed = !!openId && rows.some((i) => i.id === openId);
  useEffect(() => { if (!moved) return; const t = setTimeout(() => setMoved(null), 1600); return () => clearTimeout(t); }, [moved]);
  useEffect(() => setMoved(null), [openId]);
  // After Undo the row is far from where it was looked for, so the list shows it.
  const last = useRef<{ id: string; from: number; left: boolean } | null>(null);
  useEffect(() => {
    const m = last.current;
    if (!m) return;
    const back = rows.find((i) => i.id === m.id)?.n === m.from;
    if (!back) m.left = true;
    else if (m.left) {
      last.current = null;
      const row = document.getElementById(`i-${m.id}`), at = row?.getBoundingClientRect();
      if (at && (at.top < 70 || at.bottom > innerHeight - 140)) row!.scrollIntoView({ block: "center" });
      setMoved(null); requestAnimationFrame(() => setMoved(m.id));
    }
  }, [rows]);
  // The open assignment is in sight in the list as well, also right after it was added.
  useEffect(() => { if (listed) document.getElementById(`i-${openId}`)?.scrollIntoView({ block: "nearest" }); }, [listed, openId]);
  const shown = useMemo(() => { const n = (i: ItemView) => places?.get(i.id) ?? i.n ?? total; return rows.map((i) => ({ i, n: n(i) })).sort((a, b) => a.n - b.n); }, [rows, places, total]);

  const move = useCallback(async (id: string, to: number) => {
    const from = shown.find((x) => x.i.id === id)?.n, at = Math.max(1, Math.min(total, to));
    if (!from || from === at) return;
    setPlaces(new Map(shown.map(({ i, n }) => [i.id, i.id === id ? at : from < at && n > from && n <= at ? n - 1 : at < from && n >= at && n < from ? n + 1 : n])));
    setMoved(id);
    last.current = { id, from, left: false };
    await act("item.move", { id, to: at }, { undo: { op: "item.move", args: { id, to: from } } });
    setPlaces(null);
  }, [act, shown, total]);
  const drag = useDrag(box, shown.map((x) => x.i.id), (id, before) => {
    const from = shown.find((x) => x.i.id === id)!.n, rest = shown.filter((x) => x.i.id !== id), next = rest.find((x) => x.i.id === before);
    // Before the row it was dropped on; at the end of what is shown, right behind the last one.
    void move(id, next ? next.n - (from < next.n ? 1 : 0) : rest.at(-1)!.n + (from < rest.at(-1)!.n ? 0 : 1));
  });

  if (!shown.length) return <Empty title={{ all: "Everything is done", mine: "You are not responsible for anything", person: "Nothing needs attention", free: "Everything has someone" }[filter]}><p>{{ all: "Add the next thing, or look at the roadmap.", mine: "Take something free, or let an agent pick the next one.", person: "Agents can carry on by themselves.", free: "Add something new when there is room." }[filter]}</p></Empty>;
  return (
    <ol className="stack-list" ref={box} aria-label="Assignments, most important first">
      {shown.map(({ i, n }) => <Row key={i.id} i={i} now={at} open={i.id === openId} moved={i.id === moved} viewer={viewer} place={n} total={total} onGrab={drag} onMove={move} />)}
    </ol>
  );
}

function Row({ i, now, open, moved, viewer, place, total, onGrab, onMove }: { i: ItemView; now: number; open: boolean; moved: boolean; viewer: string; place: number; total: number; onGrab: (e: React.PointerEvent, id: string) => void; onMove: (id: string, to: number) => void }) {
  const who = useWho(), { search } = window.location;
  const [menu, setMenu] = useState(false), grip = useRef<HTMLButtonElement>(null), pressed = useRef(0);
  const you = (i.next.who === viewer && ["ask", "settle", "silent", "connect"].includes(i.next.kind)) || i.offer?.to === viewer;
  const meta = i.areas.slice(0, 1);
  return (
    <li className={`srow${open ? " open" : ""}${moved ? " justmoved" : ""}${i.owner ? "" : " unowned"}${you ? " you" : ""}`} data-id={i.id}>
      <button ref={grip} className="grip" aria-expanded={menu} aria-label={`${i.title}, ${place} of ${total}. Press up or down to change the order.`} title="Drag to move, or press for choices"
        onPointerDown={(e) => { pressed.current = e.clientY + window.scrollY; onGrab(e, i.id); }} onClick={(e) => { if (e.detail === 0 || Math.abs(e.clientY + window.scrollY - pressed.current) < 5) setMenu((m) => !m); }}
        onKeyDown={(e) => { if (e.key === "ArrowUp" || e.key === "ArrowDown") { e.preventDefault(); const el = e.currentTarget; onMove(i.id, place + (e.key === "ArrowUp" ? -1 : 1)); requestAnimationFrame(() => el.focus()); } }}>
        <span className="rank">{place}</span><span className="dots" aria-hidden="true" />
      </button>
      {menu ? <MoveMenu place={place} total={total} title={i.title} onMove={(to) => onMove(i.id, to)} onClose={(back) => { setMenu(false); if (back) grip.current?.focus(); }} grip={grip} /> : null}
      <Link id={`i-${i.id}`} className="sbody" to={{ pathname: `/a/${i.id}`, search }} aria-current={open || undefined}>
        <span className="c1">
          <span className="what">{i.title}</span>
          <span className="where"><Stage state={i.state} />{i.repo ? <span className="mono">{i.repo}</span> : null}{meta.length ? <span className="areas">{meta.join(", ")}</span> : null}</span>
          <Notes i={i} />
        </span>
        <span className="c2">
          <span className={`next k-${i.next.kind}`}><NextLine i={i} viewer={viewer} /></span>
          <span className="did">{i.progress ? <><span className="quiet">Works</span><span className="cut" title={i.progress.text}>{i.progress.text}</span></> : <span className="quiet added">Added by {who(i.createdBy, "you")} · {age(i.createdAt, now)}</span>}</span>
        </span>
        <span className="c3">
          <span className="owner"><Face login={i.owner} /><span>{i.owner ? who(i.owner) : "Free"}</span></span>
          <span className="ag"><Agent i={i} now={now} /></span>
          {you && i.next.kind !== "ask" ? <span className="youtag">{i.owner === viewer ? "Needs you" : "You"}</span> : null}
        </span>
      </Link>
    </li>
  );
}

/** The same moves without dragging, for a finger, a keyboard or a long list. */
export function MoveMenu({ place, total, title, onMove, onClose, grip }: { place: number; total: number; title: string; onMove: (to: number) => void; onClose: (back: boolean) => void; grip: React.RefObject<HTMLButtonElement> }) {
  const box = useRef<HTMLDivElement>(null), [to, setTo] = useState(String(place)), close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    box.current?.querySelector<HTMLElement>("button:not(:disabled)")?.focus({ preventScroll: true });
    const out = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node) && !grip.current?.contains(e.target as Node)) close.current(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); e.preventDefault(); close.current(true); } };
    document.addEventListener("pointerdown", out); document.addEventListener("keydown", esc, true);
    return () => { document.removeEventListener("pointerdown", out); document.removeEventListener("keydown", esc, true); };
  }, [grip]);
  const go = (n: number) => { onClose(true); onMove(n); };
  return (
    <div ref={box} className="menu movemenu" role="dialog" aria-label={`Move ${title}`}>
      <p>Now #{place} of {total}</p>
      <button disabled={place === 1} onClick={() => go(place - 1)}>Move up{place > 1 ? ` to #${place - 1}` : ""}</button>
      <button disabled={place === total} onClick={() => go(place + 1)}>Move down{place < total ? ` to #${place + 1}` : ""}</button>
      {place > 2 ? <button onClick={() => go(1)}>Move to the top</button> : null}
      <form onSubmit={(e) => { e.preventDefault(); const n = Math.round(Number(to)); if (n >= 1 && n <= total) go(n); }}><label>Move to <input className="field" type="number" inputMode="numeric" min={1} max={total} value={to} onChange={(e) => setTo(e.target.value)} /></label><button className="btn">Move</button></form>
      <button type="button" className="shut" onClick={() => onClose(true)}>Cancel</button>
    </div>
  );
}

const ICON: Record<string, string> = { wait: "hourglass", silent: "clock-circle", ask: "chat-round-line", settle: "intersect-minimalistic", connect: "user-circle" };
export function NextLine({ i, viewer }: { i: ItemView; viewer: string }) {
  const who = useWho(), num = useNum(), { workAt } = useApp(), n = i.next;
  if (workAt && n.kind === "wait" && i.waitsOn.length && !i.waitsOn.some((r) => r.dropped)) return <><Icon name="hourglass" size="sm" /><b>Waits for {i.waitsOn.map(num).join(", ")}</b></>;
  if (n.kind === "free") return <span className="quiet">{n.text}</span>;
  if (n.kind === "ask") return <><Icon name={ICON.ask!} size="sm" /><b>{n.who ? n.who === viewer ? "Waits for your answer" : `Waits for ${who(n.who, false)}’s answer` : n.text}</b></>;
  if (ICON[n.kind] && !n.step) return <><Icon name={ICON[n.kind]!} size="sm" /><b>{n.text}</b></>;
  return <><span className="quiet">Next</span><b className="cut">{n.text}</b></>;
}

/** Only what changes someone's plan: shared files, an offer, who is held up. */
function Notes({ i }: { i: ItemView }) {
  const who = useWho(), out: Array<[string, React.ReactNode, string]> = [];
  for (const s of i.shared.slice(0, 1)) out.push(["intersect-minimalistic", <><span className="mono">{file(s.path)}</span>{s.both ? <> was changed here and in #{s.other.n}</> : s.mine === "waiting" ? <> waits for #{s.other.n}. The rest goes on.</> : <>: #{s.other.n} waits for this</>}{i.shared.length > 1 ? ` · ${i.shared.length - 1} more` : ""}</>, s.both ? "warn" : ""]);
  if (i.offer) out.push(["users-group-rounded", <>Offered to {who(i.offer.to, "you")}</>, "warn"]);
  if (!i.shared.length && i.closeTo[0]) out.push(["link-minimalistic", <>Close to #{i.closeTo[0].n} {i.closeTo[0].title}</>, ""]);
  if (i.holdingUp.length) out.push(["routing-2", <>{i.holdingUp.map((r) => `#${r.n}`).join(", ")} {i.holdingUp.length === 1 ? "starts" : "start"} when this is done</>, ""]);
  if (!out.length) return null;
  return <span className="notes">{out.slice(0, 1).map(([icon, text, tone], n) => <span key={n} className={`rnote ${tone}`}><Icon name={icon} size="sm" /><span>{text}</span></span>)}</span>;
}

/** What was finished today, a few of it and in one line each. The rest is one press away, never on this page. */
function Done({ items, total, now, q }: { items: ItemView[]; total: number; now: number; q: string }) {
  const who = useWho();
  return <section className="done-today"><h2>Done in the last day{" "}<span>{total}</span></h2>{items.length ? <ul>{items.map((i) => <li key={i.id}><Link to={`/a/${i.id}`} title={i.summary ?? i.title}><Icon name="check-circle" size="sm" /><span className="what">{i.summary ?? i.title}</span><span className="quiet">{who(i.owner)}{i.proof?.kind === "merged" ? " · merged" : " · no proof yet"} · {i.doneAt ? age(i.doneAt, now) : ""}</span></Link></li>)}</ul> : null}<Link className="lnk small" to={`/done${q ? `?q=${encodeURIComponent(q)}` : ""}`}>{total > items.length ? `${total - items.length} more, and everything finished before` : "Everything finished before"}</Link></section>;
}

/** What moves when a row is dragged to the edge: the list's own pane, or the page. */
export const scrollerOf = (el: Element): { top: () => number; by: (d: number) => void; edges: () => [number, number] } => {
  const own = el.closest<HTMLElement>(".ownscroll");
  return own && own.scrollHeight > own.clientHeight + 1 && getComputedStyle(own).overflowY !== "visible" ? { top: () => own.scrollTop, by: (d) => { own.scrollTop += d; }, edges: () => { const b = own.getBoundingClientRect(); return [b.top, b.bottom]; } }
    : { top: () => window.scrollY, by: (d) => window.scrollBy(0, d), edges: () => [0, innerHeight] };
};
/**
 * Drags one row by its handle. The row stays under the finger from where it was
 * grabbed; the others step aside. Letting go puts it where it would come to rest.
 */
export function useDrag(box: React.RefObject<HTMLOListElement>, ids: string[], drop: (id: string, before: string | null) => void) {
  const latest = useRef({ ids, drop });
  useLayoutEffect(() => { latest.current = { ids, drop }; });
  return useCallback((e: React.PointerEvent, id: string) => {
    if (e.button !== 0 || !box.current) return;
    const handle = e.currentTarget as HTMLElement, list = box.current, order = latest.current.ids;
    const rows = order.map((x) => list.querySelector<HTMLElement>(`[data-id="${x}"]`)!), me = order.indexOf(id), row = rows[me]!;
    const boxes = rows.map((r) => ({ top: r.offsetTop, h: r.offsetHeight })), start = e.clientY, view = scrollerOf(list), scroll0 = view.top(), h = boxes[me]!.h;
    let live = false, y = 0, at = me, timer = 0, pointer = e.clientY;
    handle.setPointerCapture(e.pointerId);
    const place = () => {
      y = pointer - start + view.top() - scroll0;
      const min = boxes[0]!.top - boxes[me]!.top, max = boxes.at(-1)!.top + boxes.at(-1)!.h - boxes[me]!.top - h;
      const soft = y < min ? min - (min - y) * 0.25 : y > max ? max + (y - max) * 0.25 : y;
      row.style.transform = `translateY(${soft}px)`;
      const mid = boxes[me]!.top + soft + h / 2;
      at = me;
      boxes.forEach((b, n) => { if (n < me && mid < b.top + b.h / 2) at = Math.min(at, n); if (n > me && mid > b.top + b.h / 2) at = Math.max(at, n); });
      rows.forEach((r, n) => { if (n !== me) r.style.transform = n >= at && n < me ? `translateY(${h}px)` : n <= at && n > me ? `translateY(${-h}px)` : ""; });
    };
    const edge = () => { const [top, bottom] = view.edges(), d = pointer < top + 110 ? pointer - top - 110 : pointer > bottom - 110 ? pointer - bottom + 110 : 0; if (d) { view.by(d / 7); place(); } timer = requestAnimationFrame(edge); };
    const go = (m: PointerEvent) => {
      pointer = m.clientY;
      // A small slip of a finger is still a press.
      if (!live && Math.abs(pointer - start) < 5) return;
      if (!live) { live = true; list.classList.add("dragging"); row.classList.add("lifted"); timer = requestAnimationFrame(edge); }
      place();
    };
    const end = (stay: boolean) => {
      cancelAnimationFrame(timer);
      handle.removeEventListener("pointermove", go); handle.removeEventListener("pointerup", up); handle.removeEventListener("pointercancel", cancel); window.removeEventListener("keydown", esc, true);
      if (!live) return;
      list.classList.remove("dragging"); row.classList.remove("lifted");
      const from = row.getBoundingClientRect().top;
      rows.forEach((r) => { r.style.transform = ""; });
      const rest = order.filter((x) => x !== id);
      if (stay && at !== me) latest.current.drop(id, rest[at] ?? null);
      // Settle from where it was let go, not from where it started.
      requestAnimationFrame(() => {
        const now = list.querySelector<HTMLElement>(`[data-id="${id}"]`);
        if (now && !matchMedia("(prefers-reduced-motion: reduce)").matches) now.animate([{ transform: `translateY(${from - now.getBoundingClientRect().top}px)` }, { transform: "none" }], { duration: 260, easing: "cubic-bezier(.2,.8,.2,1)" });
      });
    };
    const up = () => end(true), cancel = () => end(false), esc = (k: KeyboardEvent) => { if (k.key === "Escape") { k.stopPropagation(); k.preventDefault(); end(false); } };
    handle.addEventListener("pointermove", go); handle.addEventListener("pointerup", up); handle.addEventListener("pointercancel", cancel); window.addEventListener("keydown", esc, true);
  }, [box]);
}


