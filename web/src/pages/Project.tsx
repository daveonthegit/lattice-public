// One project as the place to work: its plan in its own order, and beside it
// what needs this person, or the work they opened. What is known and who takes
// part are one press away and come from the same answers agents get.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, Navigate, useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { ago, count, Empty, Face, Fold, kindName, Missing, pageUrl, Waiting, type ItemView, type PageRef } from "../bits";
import { told, useApp, useNamed, useWho, useWhose } from "../ctx";
import { initial, avClass } from "../format";
import { keepLast, lastProject } from "../lastProject";
import { Look, More, NoMatch, useLook, useParts } from "../lists";
import { useAct, useBusy, useRead, useSteady, useTitle } from "../ops";
import { Icon } from "../ui";
import { Assignment, useAlone } from "./Assignment";
import { InboxCards, type Inbox } from "./ForYou";
import { MoveMenu, StackPage, useDrag } from "./Stack";
import { Answer } from "./Vault";

type Filter = "all" | "active" | "ready" | "free";
interface Goal { id: string; title: string; target?: string; reached: boolean; open: number; total: number; under: boolean }
interface Change { id: string; at: number; by: string; op: string; text: string; said?: boolean; item?: { id: string; title: string } }
interface Person { login: string; lead: boolean; you: boolean; open: number; helping: number; done: number; agents: Array<{ agent: string; heardAt: number; presence: string; on: Array<{ id: string; title: string }>; onTotal: number }> }
interface Opened {
  at: number; project: { id: string; name: string; status: string; goal?: string; lead?: string }; now?: Goal; goals: Goal[]; counts: Record<Filter, number>; finished: number;
  plan: ItemView[]; total: number; next?: string; needs: Pick<Inbox, "asks" | "requests" | "offers" | "approvals" | "yours" | "count">;
  changes: { days: number; rows: Change[]; total: number; routine: number; more?: boolean }; people: Person[];
  repos: Array<{ repo: string; access: "none" | "unknown" | "read" | "write"; say?: string; what?: string }>; knowledge: { total: number; check: number };
}

/** The same colour for a project everywhere. The letter says it too, so the colour is only a help. */
export function Tile({ id, name, big }: { id: string; name: string; big?: boolean }) {
  let h = 0; for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return <span className={`tile t${(h % 5) + 1}${big ? " big" : ""}`} aria-hidden="true">{initial(name)}</span>;
}

// ---- the first page ---------------------------------------------------------------

interface Mine { id: string; name: string; goal?: string; status: string; needs: number; yours: number; active: number; open: number }
/** Opens the project this person had open last, or the only one there is. With more to choose from, they choose. */
export function HomePage({ list }: { /** The list of the team was asked for by name. */ list?: boolean }) {
  const { search } = useLocation(), { org, viewer } = useApp(), r = useSteady(useRead<{ projects: Mine[]; total: number }>("project.mine", { limit: 6 })), last = lastProject(org, viewer);
  const known = useRead<{ open: boolean }>("project.plan", { project: last ?? "", limit: 1 }, !!last);
  if (!list && (!r || (last && !known))) return <main className="two"><div className="listside"><Waiting rows={7} label="Opening your project" /></div></main>;
  const there = last && known?.ok && known.open;
  const only = r?.ok && r.total === 1 ? r.projects[0]!.id : null;
  if (!list && (there || only)) return <Navigate to={search ? `/work${search}` : `/p/${there ? last : only}`} replace />; // a search or a filter is about the list of the team
  const gone = !!last && !!known && !there;
  // The same page with and without an open assignment, so the list stays where it is.
  return <StackPage above={r?.ok && r.total > 1 && (!last || gone) ? <Choose r={r} gone={gone} /> : null} />;
}
function Choose({ r, gone }: { r: { projects: Mine[]; total: number }; gone: boolean }) {
  return (
    <section className="choose" aria-labelledby="choose">
      <div className="yhead"><h2 id="choose">Open a project</h2>{r.total > r.projects.length ? <Link className="quiet lnk0" to="/projects">All {r.total} projects</Link> : null}</div>
      {gone ? <p className="calm" role="status">The project you had open last is finished or stored away.</p> : null}
      <ul>{r.projects.map((p) => <li key={p.id}><Link to={`/p/${p.id}`}><Tile id={p.id} name={p.name} /><span><b>{p.name}</b><small>{p.needs ? <span className="youneed">{p.needs === 1 ? "One thing needs you" : `${p.needs} things need you`}</span> : p.yours ? `${count(p.yours, "assignment")} of yours` : `${p.active} active, ${p.open} in the plan`}</small></span></Link></li>)}</ul>
    </section>
  );
}

// ---- the project ------------------------------------------------------------------

export function ProjectPage({ tab = "plan" }: { tab?: "plan" | "knowledge" | "people" }) {
  const { projectId = "", id } = useParams(), { org, viewer, openNew } = useApp(), nav = useNavigate(), narrow = useAlone(), [params] = useSearchParams();
  const r = useSteady(useRead<Opened>("project.open", { project: projectId })), base = `/p/${projectId}`, open = r?.ok && (r.project.status === "active" || r.project.status === "paused");
  useTitle(id ? undefined : r?.ok ? r.project.name : "Project");
  useEffect(() => { if (open) keepLast(org, viewer, projectId); }, [open, org, viewer, projectId]);
  const close = useCallback(() => {
    nav({ pathname: base, search: params.toString() });
    requestAnimationFrame(() => document.getElementById(`i-${id}`)?.focus({ preventScroll: true }));
  }, [nav, base, params, id]);
  useEffect(() => {
    if (!id) return;
    const key = (e: KeyboardEvent) => { if (e.key === "Escape" && !e.defaultPrevented && !document.querySelector("dialog[open]")) close(); };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [id, close]);
  if (!r) return <main className="two"><div className="listside"><Waiting rows={7} label="Opening the project" /></div></main>;
  if (!r.ok) return <Missing r={r} what="project" back={["/projects", "All projects"]} />;
  const p = r.project, n = r.needs.count, tabs: Array<[string, string, ReactNode]> = [[base, "Plan", null], [`${base}/knowledge`, "Knowledge", r.knowledge.check ? <span className="n" title={`${r.knowledge.check} to check`}>{r.knowledge.check}</span> : null], [`${base}/people`, "People", null]];
  return (
    <main className={`two proj${id ? " has-open" : ""}${tab === "plan" ? "" : " solo"}`}>
      <div className="listside"><div className="projin">
        <header className="projhead">
          <Tile id={p.id} name={p.name} big />
          <div><h1>{p.name}</h1><p>{p.goal ?? "No goal yet. Say in the roadmap what is true when this is finished."}</p></div>
          <button className="btn d-only" onClick={() => openNew?.({ project: p.id })}><Icon name="plus" size="sm" />Add work</button>
        </header>
        <p className="focusline">{open ? r.now ? <b>Now: {r.now.title}</b> : null : <b>{p.status === "done" ? "This project is finished" : "This project is stored away"}</b>}<span>{r.counts.active} active, {r.counts.all} in the plan</span><Link className="lnk" to={`/projects/${p.id}`}>Goals and progress</Link></p>
        {narrow && tab === "plan" && n ? <Strip needs={r.needs} at={r.at} /> : null}
        <nav className="subnav" aria-label={p.name}>{tabs.map(([to, name, side]) => <Link key={to} to={to} aria-current={to === (tab === "plan" ? base : `${base}/${tab}`) ? "page" : undefined}>{name}{side}</Link>)}</nav>
        {tab === "plan" ? <><Plan d={r} openId={id} />{narrow ? <Changes d={r} /> : null}</> : tab === "knowledge" ? <Knowledge d={r} /> : <People d={r} />}
      </div></div>
      {tab === "plan" ? <aside className="panelside" aria-label={id ? "Assignment" : "Needs you"}>
        {id ? <Assignment key={id} id={id} onClose={close} inPlan /> : narrow ? null : <div className="you">
          <div className="yhead"><h2>Needs you{n ? <>{" "}<span className="n">{n}</span></> : null}</h2></div>
          {n ? null : <p className="calm" tabIndex={-1}><Icon name="check-circle" size="sm" />Nothing here waits for you.</p>}
          <InboxCards inbox={r.needs} at={r.at} />
          <Changes d={r} />
        </div>}
      </aside> : null}
    </main>
  );
}

/** On a small screen: how many things wait, and the first of them. The cards open in place. */
function Strip({ needs, at }: { needs: Opened["needs"]; at: number }) {
  const [on, set] = useState(false), named = useNamed(), first = needs.offers[0]?.title ?? needs.asks[0]?.text ?? needs.requests[0]?.text ?? needs.approvals[0]?.text ?? needs.yours?.[0]?.title ?? "";
  return <div className="needstrip"><button aria-expanded={on} onClick={() => set((x) => !x)}><Icon name="question-circle" /><span><b>{needs.count === 1 ? "One thing here needs you" : `${needs.count} things here need you`}</b>{on ? null : <small>{named(first)}</small>}</span><Icon name={on ? "alt-arrow-down" : "alt-arrow-right"} size="sm" /></button>{on ? <div className="you compact"><InboxCards inbox={needs} at={at} one /></div> : null}</div>;
}

const CHANGED: Record<string, [string, string]> = { "item.finished": ["check", "ok"], "item.done": ["check", "ok"], "item.reopen": ["refresh", ""], "item.drop": ["close", ""], "item.takeover": ["user-circle", ""], "project.move": ["sort-vertical", ""], "milestone.done": ["flag", "ok"], "project.goal": ["flag", ""] };
function Changes({ d }: { d: Opened }) {
  const who = useWho(), whose = useWhose(), named = useNamed(), c = d.changes, to = `/activity?project=${encodeURIComponent(d.project.id)}`;
  const by = (x: Change) => { const agent = x.by.split("/")[1]; return !agent || agent === "web" || agent === "auto" ? who(x.by) : `${whose(x.by)} ${agent}`; };
  return (
    <section className="changed"><h2>What changed</h2>
      {c.rows.length ? <ul>{c.rows.map((x) => { const [icon, tone] = CHANGED[x.op] ?? ["history", ""], body = <><span className={`chico ${tone}`} aria-hidden="true"><Icon name={icon} size="sm" /></span><span><b>{x.item?.title ?? d.project.name}</b><small>{by(x)}{named(told(x))} · {ago(x.at, d.at)}</small></span></>; return <li key={x.id}>{x.item ? <Link to={`/p/${d.project.id}/a/${x.item.id}`}>{body}</Link> : <div>{body}</div>}</li>; })}</ul>
        : <p className="calm">Nothing was finished, moved or handed over {c.more ? "lately" : "this week"}.</p>}
      {c.routine || c.total > c.rows.length ? <Link className="lnk small" to={to}>{c.total > c.rows.length ? `${c.total - c.rows.length} more and ` : ""}{c.routine}{c.more ? "+" : ""} routine {c.routine === 1 ? "update" : "updates"}</Link> : null}
    </section>
  );
}

// ---- the plan ----------------------------------------------------------------------

const FILTERS: Array<[Filter, string]> = [["all", "All"], ["active", "Active"], ["ready", "Ready"], ["free", "Nobody has it"]];
function Plan({ d, openId }: { d: Opened; openId?: string }) {
  const [params, setParams] = useSearchParams(), filter = (FILTERS.find(([k]) => k === params.get("show"))?.[0] ?? "all") as Filter, look = useLook(), whole = filter === "all" && !look.q, { openNew } = useApp();
  const p = useParts<ItemView>("project.plan", { project: d.project.id, ...(filter === "all" ? {} : { filter }), ...(look.q ? { q: look.q } : {}) }, (r) => r.items as ItemView[], whole ? { first: { ok: true, at: d.at, items: d.plan, total: d.total, next: d.next, counts: d.counts } } : {});
  const counts = (p.first?.counts as Opened["counts"] | undefined) ?? d.counts;
  if (!d.counts.all && !look.text) return <Empty title={d.finished ? "Everything in the plan is done" : "Nothing in the plan yet"}><p>{d.finished ? `${count(d.finished, "assignment")} finished.` : "Say what should exist. Agents take the first thing that is ready."}</p><div className="btnrow"><button className="btn primary" onClick={() => openNew?.({ project: d.project.id })}><Icon name="plus" size="sm" />Add the {d.finished ? "next" : "first"} thing</button></div></Empty>;
  return (
    <>
      <div className="tools"><Look look={look} label={`Search ${d.project.name}`} />
        <div className="filters" role="group" aria-label="Show">{FILTERS.map(([k, name]) => <button key={k} aria-pressed={filter === k} onClick={() => setParams((x) => { if (k === "all") x.delete("show"); else x.set("show", k); return x; }, { replace: true })}>{name}<span>{counts[k]}</span></button>)}</div></div>
      {!p.first ? <Waiting rows={6} label="Loading the plan" /> : !p.first.ok ? <Empty title="The plan could not be shown"><p>{p.first.say}</p></Empty>
        : !p.rows.length ? look.q ? <NoMatch q={look.q} onClear={() => look.set("")} /> : <Empty title={{ all: "", active: "Nobody is working on this now", ready: "Nothing is ready to start", free: "Everything has someone" }[filter]} />
        : <Rows rows={p.rows} d={d} at={p.first.at as number} grouped={whole} openId={openId} />}
      <More p={p} one="assignment" />
    </>
  );
}

function Rows({ rows, d, at, grouped, openId }: { rows: ItemView[]; d: Opened; at: number; grouped: boolean; openId?: string }) {
  const act = useAct(), box = useRef<HTMLOListElement>(null), total = d.counts.all;
  // Where a move puts each row, shown at once and kept until the server agrees.
  const [places, setPlaces] = useState<Map<string, number> | null>(null), [moved, setMoved] = useState<string | null>(null), listed = !!openId && rows.some((i) => i.id === openId);
  useEffect(() => { if (!moved) return; const t = setTimeout(() => setMoved(null), 1600); return () => clearTimeout(t); }, [moved]);
  useEffect(() => { if (listed) document.getElementById(`i-${openId}`)?.scrollIntoView({ block: "nearest" }); }, [listed, openId]);
  const shown = useMemo(() => rows.map((i) => ({ i, n: places?.get(i.id) ?? i.plan ?? total })).sort((a, b) => a.n - b.n), [rows, places, total]);
  const latest = useRef(0);
  const move = useCallback(async (id: string, to: number, beside?: { above: string } | { below: string }) => {
    const from = shown.find((x) => x.i.id === id)?.n, goal = Math.max(1, Math.min(total, to));
    if (!from || from === goal) return;
    setPlaces(new Map(shown.map(({ i, n }) => [i.id, i.id === id ? goal : from < goal && n > from && n <= goal ? n - 1 : goal < from && n >= goal && n < from ? n + 1 : n])));
    setMoved(id);
    const mine = ++latest.current;
    await act("project.move", { id, ...(beside ?? { to: goal }) });
    // A quicker second move is already shown; only the last one gives the order back to the server.
    if (latest.current === mine) setPlaces(null);
  }, [act, shown, total]);
  const drag = useDrag(box, shown.map((x) => x.i.id), (id, before) => {
    const from = shown.find((x) => x.i.id === id)!.n, rest = shown.filter((x) => x.i.id !== id), next = rest.find((x) => x.i.id === before), last = rest.at(-1)!;
    // What it was dropped beside is what was meant, also when places changed meanwhile.
    void move(id, next ? next.n - (from < next.n ? 1 : 0) : last.n + (from < last.n ? 0 : 1), next ? { above: next.i.id } : { below: last.i.id });
  });
  const goals = new Map(d.goals.map((g) => [g.id, g])), seen = new Set<string>();
  let before: string | undefined;
  return (
    <ol className="planlist stack-list" ref={box} aria-label="The plan, first things first">
      {shown.flatMap(({ i, n }) => {
        const key = i.milestoneId && goals.has(i.milestoneId) ? i.milestoneId : "", g = goals.get(key), out: ReactNode[] = [];
        if (grouped && goals.size && key !== before) {
          out.push(<li key={`g-${i.id}`} className="goalrow"><h2>{g?.title ?? "Without a goal"}<small>{seen.has(key) ? "continued" : g ? `${g.id === d.now?.id ? "Now" : g.reached ? "Reached" : g.under ? "Under way" : "Later"} · ${g.open} open` : ""}</small></h2></li>);
          seen.add(key); before = key;
        }
        out.push(<Row key={i.id} i={i} now={at} place={n} total={total} open={i.id === openId} moved={i.id === moved} base={`/p/${d.project.id}`} onGrab={drag} onMove={move} />);
        return out;
      })}
    </ol>
  );
}

/** Where it stands and why, in words that need no other list to be understood. */
function useStanding() {
  const { viewer } = useApp(), who = useWho();
  return (i: ItemView): [tone: string, icon: string | null, name: string, why: string] => {
    const n = i.next, says = i.progress?.text ?? "";
    if (n.kind === "wait") return ["warn", "hourglass", "Blocked", i.waitsOn.length ? i.waitsOn.some((r) => r.dropped) ? n.text : `Starts when “${i.waitsOn[0]!.title}” is done${i.waitsOn.length > 1 ? `, and ${count(i.waitsOn.length - 1, "other")}` : ""}` : n.text];
    if (n.kind === "ask") return ["warn", "hourglass", "Waits", n.who === viewer ? "for your answer" : n.who ? `for ${who(n.who, false)}’s answer` : "for anyone’s answer"];
    if (n.kind === "settle") return ["warn", "intersect-minimalistic", "Waits", n.text];
    if (i.offer) return ["", "users-group-rounded", "Offered", `to ${who(i.offer.to, "you")}`];
    if (n.kind === "free") return i.state === "ready" ? ["", null, "Ready", "Anyone can take it"] : ["", null, "Not ready", "It is still being described"];
    if (n.kind === "silent") return ["warn", "clock-circle", "No report", says ? `Last: ${says}` : n.text];
    if (n.kind === "connect") return ["", "user-circle", "Taken", "No agent has started"];
    if (i.state === "in_review") return ["info", "check-read", "In review", says || n.text];
    return i.state === "in_progress" ? ["info", "clock-circle", "In progress", says || "Nothing reported yet"] : ["", null, "Taken", says || n.text];
  };
}

function Row({ i, now, place, total, open, moved, base, onGrab, onMove }: { i: ItemView; now: number; place: number; total: number; open: boolean; moved: boolean; base: string; onGrab: (e: React.PointerEvent, id: string) => void; onMove: (id: string, to: number) => void }) {
  const { search } = window.location, who = useWho(), standing = useStanding(), [menu, setMenu] = useState(false), grip = useRef<HTMLButtonElement>(null), pressed = useRef(0), [tone, icon, name, why] = standing(i);
  return (
    <li className={`srow prow1${open ? " open" : ""}${moved ? " justmoved" : ""}`} data-id={i.id}>
      <button ref={grip} className="grip" aria-expanded={menu} aria-label={`${i.title}, ${place} of ${total} in this project. Press up or down to change the order.`} title="Drag to move, or press for choices"
        onPointerDown={(e) => { pressed.current = e.clientY + window.scrollY; onGrab(e, i.id); }} onClick={(e) => { if (e.detail === 0 || Math.abs(e.clientY + window.scrollY - pressed.current) < 5) setMenu((m) => !m); }}
        onKeyDown={(e) => { if (e.key === "ArrowUp" || e.key === "ArrowDown") { e.preventDefault(); const el = e.currentTarget; onMove(i.id, place + (e.key === "ArrowUp" ? -1 : 1)); requestAnimationFrame(() => el.focus()); } }}><span className="rank">{place}</span></button>
      {menu ? <MoveMenu place={place} total={total} title={i.title} onMove={(to) => onMove(i.id, to)} onClose={(back) => { setMenu(false); if (back) grip.current?.focus(); }} grip={grip} /> : null}
      <Link id={`i-${i.id}`} className="planbody" to={{ pathname: `${base}/a/${i.id}`, search }} aria-current={open || undefined}>
        <span className="planwhat"><span className="what">{i.title}</span><span className="standing"><span className={`chip1 ${tone}`}>{icon ? <Icon name={icon} size="sm" /> : <i className="hollow" aria-hidden="true" />}{name}</span><span className="cut">{why}</span></span></span>
        {i.heardAt ? <span className="lastheard">Last report {ago(i.heardAt, now)}</span> : <span />}
        <span className="planface" title={i.owner ? `${who(i.owner)}${i.agent ? `, with ${i.agent}` : ""}` : "Nobody has it"}><Face login={i.owner} />{i.agent ? <span className="agentmark" aria-hidden="true">{initial(i.agent)}</span> : null}<span className="sr-only">{i.owner ? `${who(i.owner)}${i.agent ? `, with ${i.agent}` : ""}` : "Nobody has it"}</span></span>
      </Link>
    </li>
  );
}

// ---- what is known -------------------------------------------------------------------

type Known = Omit<PageRef, "status"> & { path?: string; scope: "project" | "repository"; standing: string; says: string; why?: string; conflicts?: Array<{ id: string; title: string; repo?: string; path?: string; why: string }>; replacedBy?: { id: string; title: string }; commit?: string; by?: string; checkedBy?: string; checkedAt?: number };
const TRUST: Record<string, [string, string]> = { disputed: ["bad", "danger-triangle"], conflict: ["bad", "danger-triangle"], stale: ["warn", "history"], proposed: ["warn", "question-circle"], inferred: ["", "lightbulb-minimalistic"], verified: ["ok", "check-circle"], decided: ["ok", "check-circle"], superseded: ["", "refresh"] };
function Knowledge({ d }: { d: Opened }) {
  const look = useLook(), [params, setParams] = useSearchParams(), check = params.get("only") === "check", who = useWho(), act = useAct(), [busy, run] = useBusy(), [q, setQ] = useState(""), [answer, setAnswer] = useState<{ q: string; found: Parameters<typeof Answer>[0]["found"]; files?: string[] } | null>(null);
  const p = useParts<Known>("project.knowledge", { project: d.project.id, ...(look.q ? { q: look.q } : {}), ...(check ? { check: true } : {}) }, (r) => r.pages as Known[]), r = p.first, counts = r?.counts as { all: number; check: number } | undefined;
  const ask = () => run(async () => { const a = await act("know.ask", { text: q.trim(), project: d.project.id }, { quiet: true }); if (a.ok) setAnswer({ q: q.trim(), found: a.found, files: a.files }); });
  return (
    <div className="knows">
      <form className="askproj" onSubmit={(e) => { e.preventDefault(); if (q.trim() && !busy) void ask(); }}><label htmlFor="askproj">Ask about {d.project.name}</label><div><input id="askproj" className="field" value={q} maxLength={400} autoComplete="off" placeholder="How do I set it up?" onChange={(e) => setQ(e.target.value)} /><button className={`btn ${q.trim() ? "primary" : "short"}`} aria-disabled={busy}>{busy ? "Looking…" : "Ask"}</button></div><p className="hint">Answers are quoted from the pages below. Your agent gets the same ones.</p></form>
      {answer ? <Answer q={answer.q} found={answer.found} files={answer.files} /> : null}
      <h2 className="sech">Sources</h2>
      <div className="tools"><Look look={look} label="Search the sources" /><div className="filters" role="group" aria-label="Show">{([["", "All", counts?.all], ["check", "To check", counts?.check]] as const).map(([k, name, n]) => <button key={k} aria-pressed={check === !!k} onClick={() => setParams((x) => { if (k) x.set("only", k); else x.delete("only"); return x; }, { replace: true })}>{name}<span>{n ?? ""}</span></button>)}</div></div>
      {!r ? <Waiting label="Loading the sources" /> : !r.ok ? <Empty title="The sources could not be shown"><p>{r.say}</p></Empty> : !p.rows.length ? look.q ? <NoMatch q={look.q} onClear={() => look.set("")} /> : <Empty title={check ? "Nothing needs a look" : "Nothing you can open is written down here yet"}>{check ? null : <p>Pages come from the repositories of this project, once GitHub confirms that you may open them.</p>}</Empty>
        : <ul className="srcs">{p.rows.map((x) => { const [tone, icon] = TRUST[x.standing] ?? ["", "document"]; return (
          <li key={x.id}><Link to={pageUrl(x.id)}><b>{x.title}</b><span className="srcwhere">{x.scope === "project" ? <>Written for this project{x.repo ? <> · <span className="mono">{x.repo}</span></> : null}</> : <span className="mono">{x.repo}{x.path ? `/${x.path}` : ""}</span>}<span>{kindName(x.kind)}</span></span></Link>
            <p className="srctrust"><span className={`chip1 ${tone}`}><Icon name={icon} size="sm" />{x.says}</span><span className="quiet">{x.checkedBy && x.checkedAt ? `Checked by ${who(x.checkedBy, "you")} ${ago(x.checkedAt, d.at)}` : `Changed ${ago(x.changedAt, d.at)}`}{x.by ? `, written by ${who(x.by, "you")}` : ""}{x.commit ? <> · <span className="mono">{x.commit.slice(0, 7)}</span></> : null}</span></p>
            {x.why && !x.conflicts ? <p className="srcwhy">{x.why}</p> : null}
            {x.conflicts?.map((c) => <p key={c.id} className="srcwhy">{c.why}. The other one: <Link className="lnk" to={pageUrl(c.id)}>{c.title}</Link>{c.repo ? <> in <span className="mono">{c.repo}{c.path ? `/${c.path}` : ""}</span></> : null}</p>)}
            {x.replacedBy ? <p className="srcwhy">Read <Link className="lnk" to={pageUrl(x.replacedBy.id)}>{x.replacedBy.title}</Link> instead.</p> : null}</li>); })}</ul>}
      <More p={p} one="source" />
    </div>
  );
}

// ---- who takes part ------------------------------------------------------------------

const ACCESS: Record<string, [string, string, string]> = { write: ["ok", "check-circle", "You may change it"], read: ["", "eye-closed", "You may read it"], unknown: ["", "question-circle", "Access not checked"], none: ["warn", "lock-keyhole-minimalistic", "No access"] };
function People({ d }: { d: Opened }) {
  const who = useWho(), base = `/p/${d.project.id}`;
  return (
    <>
      <p className="hint lead1">An agent acts for the person it belongs to. Lattice knows when it last reported, not whether it is running.</p>
      {d.people.length ? <ul className="folks">{d.people.map((x) => <li key={x.login}>
        <Link className="folk" to={`/people/${x.login}`}><span className={`avatar lg ${avClass(x.login)}`} aria-hidden="true">{initial(who(x.login, false))}</span><span><b>{who(x.login)}{x.lead ? <span className="tag1">Leads it</span> : null}</b><small>{[x.open ? `Responsible for ${x.open}` : "", x.helping ? `helps with ${x.helping}` : "", x.done ? `${x.done} finished in two weeks` : ""].filter(Boolean).join(", ").replace(/^./, (c) => c.toUpperCase()) || "Nothing open here"}</small></span></Link>
        {x.agents.map((a) => <div key={a.agent} className="folkagent"><span className="agentmark still" aria-hidden="true">{initial(a.agent)}</span><span><b>{a.agent}</b> <span className={a.presence === "silent" ? "warnish" : "quiet"}>last report {ago(a.heardAt, d.at)}</span><ul>{a.on.map((o) => <li key={o.id}><Link className="lnk" to={`${base}/a/${o.id}`}>{o.title}</Link></li>)}{a.onTotal > a.on.length ? <li className="quiet">and {a.onTotal - a.on.length} more</li> : null}</ul></span></div>)}
      </li>)}</ul> : <Empty title="Nobody takes part yet"><p>Whoever takes something from the plan stands here.</p></Empty>}
      <h2 className="sech">Repositories</h2>
      {d.repos.length ? <ul className="srcs">{d.repos.map((x) => { const [tone, icon, name] = ACCESS[x.access]!; return <li key={x.repo}><Link to={`/repos/${encodeURIComponent(x.repo)}`}><b className="mono">{x.repo}</b>{x.what ? <span className="srcwhere">{x.what}</span> : null}</Link><p className="srctrust"><span className={`chip1 ${tone}`}><Icon name={icon} size="sm" />{name}</span>{x.say ? <span className="quiet">{x.say}</span> : null}</p></li>; })}</ul> : <p className="calm">No repository belongs to this project yet.</p>}
      <Fold title="Use it from an agent"><p className="hint">An agent finds this project by its name, before it has the code: <code>lattice project find "{d.project.name}"</code></p></Fold>
    </>
  );
}
