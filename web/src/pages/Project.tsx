// One project as the place to work. The plan stands on one side as a route, in
// its own order; on the other what it is all for and what needs this person, or
// the work they opened. What is known and who takes part come from the same
// answers agents get.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, Navigate, useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { ago, count, day, Empty, Face, Fold, kindName, Missing, pageUrl, Waiting, type ItemView, type PageRef } from "../bits";
import { changeOf, Turned, useDoer, useGoalInSight, type GoalView } from "../GoalNews";
import { KeepReady, useStart } from "../Handoff";
import { told, useApp, useNamed, useWho, useWhose } from "../ctx";
import { initial, avClass } from "../format";
import { keepLast, lastProject } from "../lastProject";
import { Look, More, NoMatch, useLook, useParts } from "../lists";
import { MergeRules, type Rules } from "../Merging";
import { useAct, useBusy, useRead, useSteady, useTitle } from "../ops";
import { Seat, shownOf } from "../Proof";
import { Icon } from "../ui";
import { Assignment, useAlone } from "./Assignment";
import { InboxCards, type Inbox } from "./ForYou";
import { Facts, Held, type FactView } from "./Facts";
import { MoveMenu, scrollerOf, StackPage, useDrag } from "./Stack";
import { Latest, Talk, Talks, type TalkView } from "./Talk";
import { Answer } from "./Vault";

type Filter = "all" | "active" | "ready" | "free";
interface Goal { id: string; title: string; target?: string; reached: boolean; open: number; total: number; under: boolean }
interface Change { id: string; at: number; by: string; op: string; text: string; said?: boolean; item?: { id: string; title: string }; /** Takes this move back. */ undo?: { op: string; args: Record<string, unknown> } }
interface Person { login: string; lead: boolean; you: boolean; open: number; helping: number; done: number; agents: Array<{ agent: string; heardAt: number; presence: string; /** It can start work by itself: there now, or away since `seenAt`. */ there?: boolean; seenAt?: number; busy?: boolean; on: Array<{ id: string; title: string }>; onTotal: number }> }
interface Opened {
  at: number; project: { id: string; name: string; status: string; goal?: string; /** Who last wrote the goal, person or agent. */ goalBy?: string; goalAt?: number; goalNumber: number; /** The change that made the goal what it is. */ change?: GoalView; lead?: string; /** Whether agents may merge finished work here. */ merging: Rules }; now?: Goal; goals: Goal[]; counts: Record<Filter, number>; finished: number;
  plan: ItemView[]; total: number; next?: string; needs: Pick<Inbox, "asks" | "requests" | "offers" | "approvals" | "yours" | "talks" | "held" | "count">;
  talks: { total: number; rows: TalkView[] }; facts: { total: number; disputed: number; top: Array<FactView & { use?: false }> };
  changes: { days: number; rows: Change[]; total: number; routine: number; more?: boolean }; people: Person[];
  repos: Array<{ repo: string; access: "none" | "unknown" | "read" | "write"; say?: string; what?: string }>; knowledge: { total: number; check: number; /** What to read first. */ top: Array<Pick<Known, "id" | "title" | "standing" | "says">> };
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

export function ProjectPage({ tab = "plan" }: { tab?: "plan" | "talk" | "knowledge" | "people" }) {
  const { projectId = "", id, talkId } = useParams(), { org, viewer, openNew } = useApp(), nav = useNavigate(), narrow = useAlone(), [params] = useSearchParams();
  const r = useSteady(useRead<Opened>("project.open", { project: projectId })), base = `/p/${projectId}`, open = r?.ok && (r.project.status === "active" || r.project.status === "paused");
  useTitle(id || talkId ? undefined : r?.ok ? r.project.name : "Project");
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
  if (!r) return <main className="two proj"><div className="listside planpane"><Waiting rows={7} label="Opening the project" /></div></main>;
  if (!r.ok) return <Missing r={r} what="project" back={["/projects", "All projects"]} />;
  const p = r.project, n = r.needs.count, at = tab === "plan" ? base : `${base}/${tab}`;
  const name = <h1><Link to={base} aria-current={!id && tab === "plan" ? "true" : undefined}><Tile id={p.id} name={p.name} big /><span>{p.name}</span></Link></h1>;
  const add = <button className="btn icon addto" aria-label="Add work" title="Add work" onClick={() => openNew?.({ project: p.id })}><Icon name="plus" /></button>;
  const work = id ? <Assignment key={id} id={id} onClose={close} inPlan /> : talkId ? <Talk key={talkId} id={talkId} project={p.id} inside={narrow} /> : null, page = tab === "talk" ? <Talks project={p.id} name={p.name} /> : tab === "knowledge" ? <Knowledge d={r} /> : tab === "people" ? <People d={r} /> : null;
  // One thing at a time on a narrow window: the project, and the work in its place once it is opened.
  if (narrow) return (
    <main className={`two proj one${work ? " has-open" : ""}`}>
      <div className="listside planpane">
        <header className="projhead">{name}{open ? add : null}</header>
        <nav className="filters pages" aria-label={p.name}>{([[base, "Plan", ""], [`${base}/talk`, "Talk", r.needs.talks.length ? `${r.needs.talks.length} for you` : ""], [`${base}/knowledge`, "Knowledge", r.knowledge.check ? `${r.knowledge.check} to check` : ""], [`${base}/people`, "People", ""]] as const).map(([to, title, says]) => <Link key={to} to={to} aria-current={to === at ? "page" : undefined}>{title}{says ? <i className="dot1" title={says}><span className="sr-only">, {says}</span></i> : null}</Link>)}</nav>
        {page ?? <><Purpose d={r} />{n ? <Strip needs={r.needs} at={r.at} name={p.name} /> : null}<Plan d={r} openId={id} heading /><div className="below"><Latest d={r} base={base} most={2} /><Known1 d={r} base={base} most={3} /></div><Changes d={r} /></>}
      </div>
      <aside className="panelside" aria-label={talkId ? "Conversation" : "Assignment"}>{work}</aside>
    </main>
  );
  return (
    <main className={`two proj wide2${id ? " has-open" : ""}`}>
      <section className="listside planpane ownscroll" aria-label="Plan"><header className="projhead">{name}{open ? add : null}</header><Plan d={r} openId={id} /></section>
      <section className="panelside pane" key={id ?? talkId ?? tab} aria-label={work ? talkId ? "Conversation" : "Assignment" : page ? undefined : "About this project"}>
        {work ?? (page ? <div className="about"><header className="panehead"><Link className="btn ghost backto" to={base}><Icon name="arrow-left" size="sm" />{p.name}</Link><h2>{tab === "knowledge" ? "Knowledge" : tab === "talk" ? "Conversations" : "People and agents"}</h2></header>{page}</div> : (
          <div className="about">
            <Purpose d={r} />
            <section className="you needs" aria-labelledby={n ? "needs" : undefined}>{n ? <h2 id="needs">{n === 1 ? "One thing needs you" : `${n} things need you`}</h2> : <p className="calm" tabIndex={-1}><Icon name="check-circle" size="sm" />Nothing here waits for you.</p>}<InboxCards inbox={r.needs} at={r.at} one /></section>
            <Latest d={r} base={base} /><div className="duo"><Known1 d={r} base={base} /><Around d={r} base={base} /></div>
            <Changes d={r} />
          </div>))}
      </section>
    </main>
  );
}

/** What all of the work is for, in the words of whoever set it, why it is that now, and how far along it is. */
function Purpose({ d }: { d: Opened }) {
  const { project: p, goals } = d, doer = useDoer(), road = `/projects/${p.id}`, size = !p.goal ? "" : p.goal.length > 260 ? " text" : p.goal.length > 120 ? " long" : "", box = useGoalInSight(p.id);
  const g = changeOf(p);
  return (
    <section className="purpose" aria-label="The goal">
      {p.goal ? <p className={`aim${size}`} key={p.goalNumber} ref={box}>{p.goal}</p> : <><p className="aim none" ref={box}>No goal yet</p><p className="aimby">Say what is true when this is finished. Agents read it before they start.</p></>}
      {g ? <Turned key={p.id} g={g} project={p.id} at={d.at} road={road} open={p.status === "active" || p.status === "paused"} />
        : <p className="aimby">{p.goal && p.goalBy && p.goalAt ? <>Set by {doer(p.goalBy)} {ago(p.goalAt, d.at)}. </> : null}<Link className="lnk" to={road}>{p.goal ? "Change it" : "Write the goal"}</Link></p>}
      {p.status === "done" || p.status === "archived" ? <p className="along"><b>{p.status === "done" ? "This project is finished" : "This project is stored away"}</b></p> : goals.length ? <Way d={d} road={road} /> : null}
    </section>
  );
}

/** The milestones as one line: what is reached, where the work is now, and what comes after. The plan beside it has the same stops. */
function Way({ d, road }: { d: Opened; road: string }) {
  const { goals, now } = d, done = goals.filter((g) => g.reached), left = goals.filter((g) => !g.reached), few = goals.length <= 4, first = few ? done : [], ahead = few ? left : left.slice(0, done.length ? 2 : 3), more = left.length - ahead.length;
  // When, not how much: how much is said at the same stop in the plan. Without a date there is only how much.
  const says = (g: Goal) => [g.reached ? "Reached" : g.id === now?.id ? "Now" : "", g.target && !g.reached ? `${g.id === now?.id ? "due" : "Due"} ${day(g.target)}` : "", g.reached || g.target ? "" : g.total ? `${g.total - g.open} of ${g.total} done` : g.id === now?.id ? "nothing planned yet" : ""].filter(Boolean).join(", ") || "Nothing planned yet";
  // The stop is in the plan when the plan is here; otherwise the page of milestones has it.
  const go = (g: Goal) => (e: React.MouseEvent) => { const stop = document.getElementById(`stop-${g.id}`); if (!stop) return; e.preventDefault(); stop.scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" }); };
  const stop = (key: string, tone: string, name: string, small: string, g?: Goal) => <li key={key} className={tone}><Link to={road} onClick={g && go(g)}><i className="stop" aria-hidden="true" /><b>{name}</b><small>{small}</small></Link></li>;
  return <ol className="way" aria-label="Milestones">
    {few ? first.map((g) => stop(g.id, "at-reached", g.title, says(g), g)) : done.length ? stop("done", "at-reached", count(done.length, "milestone"), "Reached") : null}
    {ahead.map((g) => stop(g.id, g.id === now?.id ? "at-now" : "", g.title, says(g), g))}
    {more > 0 ? stop("more", "", `${more} more`, "Later") : null}
  </ol>;
}

type OneAgent = Person["agents"][number];
/** One that is kept ready checks in by itself, so it is known whether it can start. Of the others only the last report is. */
const heardOf = (a: OneAgent, now: number) => (a.there ? (a.busy ? `at work, checked in ${ago(a.seenAt!, now)}` : "ready to start work") : a.seenAt !== undefined ? `away, last seen ${ago(Math.max(a.seenAt, a.heardAt), now)}` : a.presence === "silent" ? `no report for ${ago(a.heardAt, now).replace(" ago", "")}` : `last report ${ago(a.heardAt, now)}`);
const quiet1 = (a: OneAgent) => !a.there && (a.presence === "silent" || a.seenAt !== undefined);
/** Who is part of it, and which agents can start work without them. */
function Around({ d, base }: { d: Opened; base: string }) {
  const who = useWho(), some = d.people.slice(0, 5), more = d.people.length - some.length;
  return (
    <section className="around"><h2><Link to={`${base}/people`}>People and agents<Icon name="alt-arrow-right" size="sm" /></Link></h2>
      {some.length ? <ul>{some.map((x) => <li key={x.login}><Link to={`/people/${x.login}`}><Face login={x.login} /><span><b>{who(x.login)}{x.lead ? <span className="quiet"> leads</span> : null}</b>
        {x.agents.length ? x.agents.slice(0, 3).map((a) => <small key={a.agent} className={quiet1(a) ? "warnish" : ""}>{a.agent}, {heardOf(a, d.at)}</small>) : <small>{x.open ? `Has ${count(x.open, "thing")}, no agent started` : x.helping ? `Helps with ${count(x.helping, "thing")}` : x.done ? `Finished ${x.done} in two weeks` : "Nothing open here"}</small>}</span></Link></li>)}</ul>
        : <p className="calm">Whoever takes something from the plan stands here.</p>}
      {more > 0 ? <Link className="lnk small" to={`${base}/people`}>{more} more</Link> : null}
    </section>
  );
}

/** What to know before anything else. Until something is known, the few pages to read first. */
function Known1({ d, base, most = 4 }: { d: Opened; base: string; most?: number }) {
  const k = d.knowledge, f = d.facts, more = k.total - k.top.length, used = f.top.filter((x) => x.use !== false).slice(0, most);
  if (used.length) return (
    <section className="around"><h2><Link to={`${base}/knowledge`}>What we know<Icon name="alt-arrow-right" size="sm" /></Link></h2>
      <ul className="fewfacts">{used.map((x) => <li key={x.id}><Link className="bare" to={`${base}/knowledge?fact=${x.id}`}><span>{/* Neither of two answers is given as the one. */}<b>{x.standing === "disputed" ? x.about : x.text}</b><small className={x.standing === "disputed" ? "bad" : x.standing === "stale" || x.standing === "doubted" ? "warnish" : ""}>{x.standing === "disputed" ? `${x.rivals && x.rivals.length > 1 ? x.rivals.length + 1 : "Two"} answers, someone has to decide` : x.about}{x.standing === "disputed" ? "" : x.standing === "stale" ? ". May be out of date" : x.standing === "doubted" ? ". Doubted" : ""}</small></span></Link></li>)}</ul>
      <Link className="lnk small" to={`${base}/knowledge`}>{count(f.total, "fact")}, {count(k.total, "source")}</Link>
    </section>
  );
  return (
    <section className="around"><h2><Link to={`${base}/knowledge`}>Knowledge<Icon name="alt-arrow-right" size="sm" /></Link></h2>
      {k.top.length ? <ul>{k.top.map((x) => <li key={x.id}><Link className="bare" to={pageUrl(x.id)}><span><b>{x.title}</b><small className={`trust ${TRUST[x.standing]?.[0] ?? ""}`}>{x.says}</small></span></Link></li>)}</ul>
        : <p className="calm">Nothing you can open is written down here yet.</p>}
      {more > 0 || k.check ? <Link className="lnk small" to={`${base}/knowledge${k.check && more <= 0 ? "?only=check" : ""}`}>{more > 0 ? `${more} more` : ""}{more > 0 && k.check ? ", " : ""}{k.check ? `${k.check} to check` : ""}</Link> : null}
    </section>
  );
}

/** On a small screen: how many things wait, and the first of them. The cards open in place. */
function Strip({ needs, at, name }: { needs: Opened["needs"]; at: number; name: string }) {
  const [on, set] = useState(false), named = useNamed(), first = needs.offers[0]?.title ?? needs.asks[0]?.text ?? needs.requests[0]?.text ?? needs.approvals[0]?.text.replace(` in ${name}?`, "?") ?? needs.talks[0]?.text ?? needs.held[0]?.text ?? needs.yours?.[0]?.title ?? "";
  return <div className="needstrip"><button aria-expanded={on} onClick={() => set((x) => !x)}><span><small>{needs.count === 1 ? "One thing here needs you" : `${needs.count} things here need you`}{!on && first && first === needs.held[0]?.text ? <span className="onlylock"><Icon name="lock-keyhole-minimalistic" size="sm" />Only you can see it</span> : null}</small>{on ? null : <b>{named(first)}</b>}</span><Icon name={on ? "alt-arrow-down" : "alt-arrow-right"} size="sm" /></button>{on ? <div className="you compact"><InboxCards inbox={needs} at={at} one /></div> : null}</div>;
}

const CHANGED: Record<string, [string, string]> = { "item.finished": ["check", "ok"], "item.done": ["check", "ok"], "item.reopen": ["refresh", ""], "item.drop": ["close", ""], "item.takeover": ["user-circle", ""], "project.move": ["sort-vertical", ""], "milestone.done": ["flag", "ok"], "project.goal": ["flag", ""], "merge.rules": ["git-merge", ""] };
function Changes({ d }: { d: Opened }) {
  const named = useNamed(), c = d.changes, to = `/activity?project=${encodeURIComponent(d.project.id)}`;
  const doer = useDoer(), act = useAct(), [busy, run] = useBusy();
  return (
    <section className="changed"><h2>What changed</h2>
      {c.rows.length ? <ul>{c.rows.map((x) => { const [icon, tone] = CHANGED[x.op] ?? ["history", ""], body = <><span className={`chico ${tone}`} aria-hidden="true"><Icon name={icon} size="sm" /></span><span><b>{x.item?.title ?? d.project.name}</b><small>{doer(x.by, false)}{named(told(x))} · {ago(x.at, d.at)}</small></span></>; return <li key={x.id}>{x.item ? <Link to={`/p/${d.project.id}/a/${x.item.id}`}>{body}</Link> : <div>{body}</div>}{x.undo ? <button className="btn" aria-disabled={busy} aria-label={`Undo: ${x.item?.title ?? x.text}`} onClick={() => void run(() => act(x.undo!.op, x.undo!.args))}>Undo</button> : null}</li>; })}</ul>
        : <p className="calm">Nothing was finished, moved or handed over {c.more ? "lately" : "this week"}.</p>}
      {c.routine || c.total > c.rows.length ? <Link className="lnk small" to={to}>{c.total > c.rows.length ? `${c.total - c.rows.length} more and ` : ""}{c.routine}{c.more ? "+" : ""} routine {c.routine === 1 ? "update" : "updates"}</Link> : null}
    </section>
  );
}

// ---- the plan ----------------------------------------------------------------------

const FILTERS: Array<[Filter, string]> = [["all", "All"], ["active", "Active"], ["ready", "Ready"], ["free", "Nobody has it"]];
function Plan({ d, openId, heading }: { d: Opened; openId?: string; /** It follows other things on the page, so it says its name. On a phone the search waits behind a button. */ heading?: boolean }) {
  const [tools, setTools] = useState(false);
  const [params, setParams] = useSearchParams(), filter = (FILTERS.find(([k]) => k === params.get("show"))?.[0] ?? "all") as Filter, look = useLook(), whole = filter === "all" && !look.q;
  const p = useParts<ItemView>("project.plan", { project: d.project.id, ...(filter === "all" ? {} : { filter }), ...(look.q ? { q: look.q } : {}) }, (r) => r.items as ItemView[], whole ? { first: { ok: true, at: d.at, items: d.plan, total: d.total, next: d.next, counts: d.counts } } : {});
  const counts = (p.first?.counts as Opened["counts"] | undefined) ?? d.counts;
  if (!d.counts.all && !look.text) return <>{heading ? <div className="plantitle"><h2>Plan</h2></div> : null}<Bare d={d} /></>;
  return (
    <>
      {heading ? <div className="plantitle"><h2>Plan</h2><button className="btn icon addto" aria-label="Search and filter the plan" aria-expanded={tools} aria-controls="plantools" onClick={() => setTools((x) => !x)}><Icon name="magnifer" /></button></div> : null}
      <div className={`tools${tools || filter !== "all" || look.text ? "" : " tucked"}`} id="plantools"><Look look={look} label={`Search ${d.project.name}`} />
        <div className="filters" role="group" aria-label="Show">{FILTERS.map(([k, name]) => <button key={k} aria-pressed={filter === k} onClick={() => setParams((x) => { if (k === "all") x.delete("show"); else x.set("show", k); return x; }, { replace: true })}>{name}<span>{counts[k]}</span></button>)}</div></div>
      {!p.first ? <Waiting rows={6} label="Loading the plan" /> : !p.first.ok ? <Empty title="The plan could not be shown"><p>{p.first.say}</p></Empty>
        : !p.rows.length ? look.q ? <NoMatch q={look.q} onClear={() => look.set("")} /> : <Empty title={{ all: "", active: "Nobody is working on this now", ready: "Nothing is ready to start", free: "Everything has someone" }[filter]} />
        : <Rows rows={p.rows} d={d} at={p.first.at as number} grouped={whole} whole={!p.more} openId={openId} />}
      <More p={p} one="assignment" />
    </>
  );
}

const stop = (key: string, tone: string, title: ReactNode, says: ReactNode, id?: string) => <li key={key} id={id && `stop-${id}`} className={`goalrow ${tone}`}><i className="stop" aria-hidden="true" /><h2>{title}<small>{says}</small></h2></li>;
/** Nothing is planned: the way is still there, with one empty place on it where the first thing goes. */
function Bare({ d }: { d: Opened }) {
  const { openNew } = useApp(), done = d.goals.filter((g) => g.reached), left = d.goals.filter((g) => !g.reached), now = left.find((g) => g.id === d.now?.id) ?? left[0], ahead = left.filter((g) => g !== now);
  return (
    <ol className="planlist stack-list route" aria-label="The plan, first things first">
      {done.length ? stop("reached", "at-reached", done.length === 1 ? done[0]!.title : `${done.length} milestones`, "Reached") : null}
      {now ? stop(now.id, "at-now", now.title, now.target ? `Now, due ${day(now.target)}` : "Now", now.id) : null}
      <li className="srow prow1 vacant"><span /><div className="planbody"><Seat /><div className="planwhat"><h2 className="what">{d.finished ? "Everything in the plan is done" : "Nothing in the plan yet"}</h2><p className="standing">{d.finished ? `${count(d.finished, "assignment")} finished.` : "Say what should exist. Agents take the first thing that is ready."}</p>
        {d.project.status === "done" || d.project.status === "archived" ? null : <button className="btn primary" onClick={() => openNew?.({ project: d.project.id })}><Icon name="plus" size="sm" />Add the {d.finished ? "next" : "first"} thing</button>}</div></div></li>
      {ahead.slice(0, 3).map((g) => stop(g.id, "", g.title, g.target ? `Due ${day(g.target)}` : "Later", g.id))}
      {ahead.length > 3 ? stop("ahead", "", <Link to={`/projects/${d.project.id}`}>{ahead.length - 3} more milestones</Link>, "Later") : null}
    </ol>
  );
}

/** From here on a row says less, so that more of the plan is in sight. */
const MANY = 40;
function Rows({ rows, d, at, grouped, whole, openId }: { rows: ItemView[]; d: Opened; at: number; /** In the order of the plan, with nothing left out in between. */ grouped: boolean; /** All of it is here. */ whole: boolean; openId?: string }) {
  const act = useAct(), box = useRef<HTMLOListElement>(null), total = d.counts.all;
  // Where a move puts each row, shown at once and kept until the server agrees.
  const [places, setPlaces] = useState<Map<string, number> | null>(null), [moved, setMoved] = useState<string | null>(null), listed = !!openId && rows.some((i) => i.id === openId);
  useEffect(() => { if (!moved) return; const t = setTimeout(() => setMoved(null), 1600); return () => clearTimeout(t); }, [moved]);
  useEffect(() => { if (listed) document.getElementById(`i-${openId}`)?.scrollIntoView({ block: "nearest" }); }, [listed, openId]);
  const shown = useMemo(() => rows.map((i) => ({ i, n: places?.get(i.id) ?? i.plan ?? total })).sort((a, b) => a.n - b.n), [rows, places, total]);
  const latest = useRef(0), dropped = useRef(false), [reach, setReach] = useState<string>();
  // One row is in the tab order; the arrow keys go on from it. A long plan is not hundreds of stops on the way to the rest.
  const inReach = shown.some((x) => x.i.id === reach) ? reach : listed ? openId : shown[0]?.i.id;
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
    dropped.current = true;
    void move(id, next ? next.n - (from < next.n ? 1 : 0) : last.n + (from < last.n ? 0 : 1), next ? { above: next.i.id } : { below: last.i.id });
  });
  useGlide(box, shown.map((x) => x.i.id).join(), dropped);
  const goals = new Map(d.goals.map((g) => [g.id, g])), seen = new Set<string>(), keyOf = (i: ItemView) => (i.milestoneId && goals.has(i.milestoneId) ? i.milestoneId : "");
  // The plan has one order, and milestones may take turns in it. When they do so all the time, a row names its own instead.
  const turns = shown.filter((x, n) => !n || keyOf(x.i) !== keyOf(shown[n - 1]!.i)).length, kinds = new Set(shown.map((x) => keyOf(x.i))).size, headed = grouped && goals.size > 0 && (turns === kinds || turns * 3 <= shown.length);
  const reached = grouped ? d.goals.filter((g) => g.reached && !shown.some((x) => keyOf(x.i) === g.id)) : [], ahead = grouped && whole ? d.goals.filter((g) => !g.reached && !shown.some((x) => keyOf(x.i) === g.id)) : [];
  let before: string | undefined;
  return (
    <ol className={`planlist stack-list${grouped ? " route" : ""}${total > MANY ? " dense" : ""}`} ref={box} aria-label="The plan, first things first" onFocus={(e) => { const row = (e.target as Element).closest<HTMLElement>("[data-id]")?.dataset.id; if (row) setReach(row); }} onKeyDown={(e) => {
      const me = e.target as HTMLElement, id = me.closest<HTMLElement>("[data-id]")?.dataset.id;
      if (!me.matches(".planbody") || !id || !["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
      e.preventDefault();
      // With Option or Alt the row itself moves, and the keyboard stays on it.
      if (e.altKey) { const n = shown.find((x) => x.i.id === id)?.n; if (n && e.key.startsWith("Arrow")) { void move(id, n + (e.key === "ArrowUp" ? -1 : 1)); requestAnimationFrame(() => me.focus()); } return; }
      const all = [...e.currentTarget.querySelectorAll<HTMLElement>(".planbody")], at = all.indexOf(me);
      all[e.key === "Home" ? 0 : e.key === "End" ? all.length - 1 : at + (e.key === "ArrowDown" ? 1 : -1)]?.focus();
    }}>
      {reached.length ? stop("reached", "at-reached", reached.length === 1 ? reached[0]!.title : `${reached.length} milestones`, "Reached", reached.length === 1 ? reached[0]!.id : undefined) : null}
      {shown.flatMap(({ i, n }) => {
        const key = keyOf(i), g = goals.get(key), out: ReactNode[] = [];
        if (headed && key !== before) {
          const now = !!g && g.id === d.now?.id;
          out.push(stop(`g-${i.id}`, now ? "at-now" : g?.reached ? "at-reached" : "", g?.title ?? "Outside the milestones", seen.has(key) ? "continued" : g ? [now ? "Now" : g.reached ? "Reached" : "", g.target && !g.reached ? `${now ? "due" : "Due"} ${day(g.target)}` : "", `${g.total - g.open} of ${g.total} done`].filter(Boolean).join(", ") : "", seen.has(key) ? undefined : key));
          seen.add(key); before = key;
        }
        out.push(<Row key={i.id} i={i} now={at} place={n} total={total} open={i.id === openId} moved={i.id === moved} base={`/p/${d.project.id}`} goal={!headed && g ? g.title : undefined} reach={i.id === inReach} onGrab={drag} onMove={move} />);
        return out;
      })}
      {ahead.slice(0, 3).map((g) => stop(g.id, "", g.title, `${g.target ? `Due ${day(g.target)}, n` : "N"}othing planned for it yet`, g.id))}
      {ahead.length > 3 ? stop("ahead", "", <Link to={`/projects/${d.project.id}`}>{ahead.length - 3} more milestones</Link>, "Nothing planned for them yet") : null}
    </ol>
  );
}

/** Rows travel to their new places. A second change on the way starts from where each row is, not from where it was going. */
function useGlide(box: React.RefObject<HTMLOListElement>, order: string, dropped: React.MutableRefObject<boolean>) {
  const tops = useRef(new Map<string, number>()), was = useRef(order);
  useLayoutEffect(() => {
    const changed = was.current !== order, still = !changed || dropped.current || matchMedia("(prefers-reduced-motion: reduce)").matches, next = new Map<string, number>();
    was.current = order; if (changed) dropped.current = false;
    for (const row of box.current?.querySelectorAll<HTMLElement>("[data-id]") ?? []) {
      const id = row.dataset.id!, top = row.offsetTop, from = tops.current.get(id);
      next.set(id, top);
      if (still || from === undefined || from === top || Math.abs(from - top) > innerHeight) continue;
      const now = new DOMMatrixReadOnly(getComputedStyle(row).transform).m42;
      row.getAnimations().forEach((a) => { if (a.id === "glide") a.cancel(); });
      row.animate([{ transform: `translateY(${from - top + now}px)` }, { transform: "none" }], { duration: 350, easing: "cubic-bezier(.2,.8,.2,1)", id: "glide" });
    }
    tops.current = next;
  });
}

/** Where it stands and why, in words that need no other list to be understood. */
export function useStanding() {
  const { viewer } = useApp(), who = useWho(), whose = useWhose(), startOf = useStart();
  return (i: ItemView, now: number): [tone: string, name: string, why: string] => {
    const n = i.next, start = startOf(i, now), says = i.progress?.text ?? "";
    if (n.kind === "wait") return ["warn", "Blocked", i.waitsOn.length ? i.waitsOn.some((r) => r.dropped) ? n.text : `Starts when “${i.waitsOn[0]!.title}” is done${i.waitsOn.length > 1 ? `, and ${count(i.waitsOn.length - 1, "other")}` : ""}` : n.text];
    if (n.kind === "ask") return ["warn", "Waits", n.who === viewer ? "for your answer" : n.who ? `for ${who(n.who, false)}’s answer` : "for anyone’s answer"];
    if (n.kind === "settle") return ["warn", "Waits", n.text];
    if (i.offer) return ["", "Offered", `to ${who(i.offer.to, "you")}`];
    if (start) return start.there ? ["", i.owner ? "Taken" : "Ready", start.line] : ["warn", "Waiting", start.line];
    // Once the next agent checks in, how far it is matters more than the one before.
    if (i.earlier && !i.earlier.alone && !i.run?.alive) return ["warn", "Handing over", `${whose(i.earlier.actor)} ${i.earlier.actor.split("/")[1]} was asked to stop and has not confirmed`];
    if (n.kind === "free") return i.state === "ready" ? ["", "Ready", "Anyone can take it"] : ["", "Not ready", "It is still being described"];
    if (n.kind === "silent" && i.run) return ["warn", "Not reachable", `Last checked in ${ago(i.run.at, now)}${says ? `. Last: ${says}` : ""}`];
    if (n.kind === "silent") return ["warn", n.text, says ? `Last: ${says}` : ""];
    if (i.byHand) return ["info", "In progress", says || "Done without an agent"];
    if (n.kind === "connect") return ["", "Taken", "No agent has started"];
    if (i.state === "in_review") return ["info", "In review", says || n.text];
    return i.state === "in_progress" ? ["info", "In progress", says || "Nothing reported yet"] : ["", "Taken", says || n.text];
  };
}

function Row({ i, now, place, total, open, moved, base, goal, reach, onGrab, onMove }: { i: ItemView; now: number; place: number; total: number; open: boolean; moved: boolean; base: string; /** Its milestone, where no heading says it. */ goal?: string; /** The one row the Tab key stops at. */ reach: boolean; onGrab: (e: React.PointerEvent, id: string) => void; onMove: (id: string, to: number) => void }) {
  const { search } = window.location, who = useWho(), whose = useWhose(), standing = useStanding(), [menu, setMenu] = useState(false), grip = useRef<HTMLButtonElement>(null), pressed = useRef(0), [tone, name, why] = standing(i, now), here = (e: { clientY: number; currentTarget: Element }) => e.clientY + scrollerOf(e.currentTarget).top();
  return (
    <li className={`srow prow1${open ? " open" : ""}${moved ? " justmoved" : ""}`} data-id={i.id}>
      <button ref={grip} className="grip" tabIndex={reach ? 0 : -1} aria-expanded={menu} aria-label={`${i.title}, ${place} of ${total} in this project. Press up or down to change the order.`} title="Drag to move, or press for choices"
        onPointerDown={(e) => { pressed.current = here(e); onGrab(e, i.id); }} onClick={(e) => { if (e.detail === 0 || Math.abs(here(e) - pressed.current) < 5) setMenu((m) => !m); }}
        onKeyDown={(e) => { if (e.key === "ArrowUp" || e.key === "ArrowDown") { e.preventDefault(); const el = e.currentTarget; onMove(i.id, place + (e.key === "ArrowUp" ? -1 : 1)); requestAnimationFrame(() => el.focus()); } }}><span className="rank">{place}</span></button>
      {menu ? <MoveMenu place={place} total={total} title={i.title} onMove={(to) => onMove(i.id, to)} onClose={(back) => { setMenu(false); if (back) grip.current?.focus(); }} grip={grip} /> : null}
      <Link id={`i-${i.id}`} className="planbody" tabIndex={reach ? 0 : -1} aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown" to={{ pathname: `${base}/a/${i.id}`, search }} aria-current={open || undefined}>
        <Seat login={i.owner} parts={i.proofs} there={i.run?.alive} />
        <span className="planwhat">
          <span className="what">{i.title}</span>
          <span className="standing"><b className={tone}>{name}{i.proofs ? <span className="howmuch">, {shownOf(i.proofs)} of {i.proofs.length} shown</span> : null}</b> {why}</span>
        </span>
        <span className="whose">{i.owner ? <>{i.agent ? `${whose(i.owner)} ${i.agent}` : who(i.owner)}{i.heardAt && i.next.kind !== "silent" ? <span className="heard"><span className="comma">, </span>{i.run?.alive ? "checked in" : "last report"} {ago(i.heardAt, now)}</span> : null}</> : <span className={name === "Ready" ? "sr-only" : undefined}>Nobody has it</span>}{goal ? <span className="ofgoal">Milestone: {goal}</span> : null}</span>
      </Link>
    </li>
  );
}

// ---- what is known -------------------------------------------------------------------

type Known = Omit<PageRef, "status"> & { path?: string; scope: "project" | "repository"; standing: string; says: string; why?: string; conflicts?: Array<{ id: string; title: string; repo?: string; path?: string; why: string }>; replacedBy?: { id: string; title: string }; commit?: string; by?: string; checkedBy?: string; checkedAt?: number };
const TRUST: Record<string, [string, string]> = { disputed: ["bad", "danger-triangle"], conflict: ["bad", "danger-triangle"], stale: ["warn", "history"], proposed: ["warn", "question-circle"], inferred: ["", "lightbulb-minimalistic"], verified: ["ok", "check-circle"], decided: ["ok", "check-circle"], superseded: ["", "refresh"] };
function Knowledge({ d }: { d: Opened }) {
  const look = useLook(), [params, setParams] = useSearchParams(), check = params.get("only") === "check", who = useWho(), act = useAct(), [busy, run] = useBusy(), [q, setQ] = useState(""), [answer, setAnswer] = useState<{ q: string; found: Parameters<typeof Answer>[0]["found"]; files?: string[]; facts?: FactView[] } | null>(null);
  const p = useParts<Known>("project.knowledge", { project: d.project.id, ...(look.q ? { q: look.q } : {}), ...(check ? { check: true } : {}) }, (r) => r.pages as Known[]), r = p.first, counts = r?.counts as { all: number; check: number } | undefined;
  const ask = () => run(async () => { const a = await act("know.ask", { text: q.trim(), project: d.project.id }, { quiet: true }); if (a.ok) setAnswer({ q: q.trim(), found: a.found, files: a.files, facts: a.facts }); });
  return (
    <div className="knows">
      <form className="askproj" onSubmit={(e) => { e.preventDefault(); if (q.trim() && !busy) void ask(); }}><label htmlFor="askproj">Ask about {d.project.name}</label><div><Icon name="magnifer" /><input id="askproj" className="field" value={q} maxLength={400} autoComplete="off" placeholder="How do I set it up?" onChange={(e) => setQ(e.target.value)} /><button className={`btn ${q.trim() ? "primary" : "short"}`} aria-disabled={busy}>{busy ? "Looking…" : "Ask"}</button></div></form>
      {answer ? <Answer q={answer.q} found={answer.found} files={answer.files} facts={answer.facts} /> : null}
      <Facts project={d.project.id} name={d.project.name} waiting={d.needs.held.length ? <Held all={d.needs.held} now={d.at} /> : null} />
      <h2 className="sech" id="sources">Sources</h2>
      <div className="tools"><Look look={look} label="Search the sources" /><div className="filters" role="group" aria-label="Show">{([["", "All", counts?.all], ["check", "To check", counts?.check]] as const).map(([k, name, n]) => <button key={k} aria-pressed={check === !!k} onClick={() => setParams((x) => { if (k) x.set("only", k); else x.delete("only"); return x; }, { replace: true })}>{name}<span>{n ?? ""}</span></button>)}</div></div>
      {!r ? <Waiting label="Loading the sources" /> : !r.ok ? <Empty title="The sources could not be shown"><p>{r.say}</p></Empty> : !p.rows.length ? look.q ? <NoMatch q={look.q} onClear={() => look.set("")} /> : <Empty title={check ? "Nothing needs a look" : "Nothing you can open is written down here yet"}>{check ? null : <p>Pages come from the repositories of this project, once GitHub confirms that you may open them.</p>}</Empty>
        : <ul className="srcs">{p.rows.map((x) => { const [tone, icon] = TRUST[x.standing] ?? ["", "document"]; return (
          <li key={x.id}><Link to={pageUrl(x.id)}><b>{x.title}</b><span className="srcwhere">{x.scope === "project" ? <>Written for this project{x.repo ? <> · <span className="mono">{x.repo}</span></> : null}</> : <span className="mono">{x.repo}{x.path ? `/${x.path}` : ""}</span>}<span>{kindName(x.kind)}</span></span></Link>
            <p className="srctrust"><span className={`chip1 ${tone}`}><Icon name={icon} size="sm" />{x.says}</span><span className="quiet">{x.checkedBy && x.checkedAt ? `Checked by ${who(x.checkedBy, "you")} ${ago(x.checkedAt, d.at)}` : `Changed ${ago(x.changedAt, d.at)}`}{x.by ? `, written by ${who(x.by, "you")}` : ""}{x.commit ? <> · <span className="mono">{x.commit.slice(0, 7)}</span></> : null}</span></p>
            {x.why && !x.conflicts && !(x.standing === "proposed" && x.by) ? <p className="srcwhy">{x.why}</p> : null}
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
      <p className="hint lead1">An agent acts for the person it belongs to. One that is kept ready starts work without them and checks in. Of any other, Lattice knows only the last report.</p>
      {d.people.length ? <ul className="folks">{d.people.map((x) => <li key={x.login}>
        <Link className="folk" to={`/people/${x.login}`}><span className={`avatar lg ${avClass(x.login)}`} aria-hidden="true">{initial(who(x.login, false))}</span><span><b>{who(x.login)}{x.lead ? <span className="tag1">Leads it</span> : null}</b><small>{[x.open ? `Has ${x.open} open.` : "", x.helping ? `Helps with ${x.helping}.` : "", x.done ? `Finished ${x.done} in two weeks.` : ""].filter(Boolean).join(" ") || "Nothing open here"}</small></span></Link>
        {x.agents.map((a) => <div key={a.agent} className="folkagent"><span><b>{a.agent}</b> <span className={quiet1(a) ? "warnish" : "quiet"}>{heardOf(a, d.at)}</span><ul>{a.on.map((o) => <li key={o.id}><Link className="lnk" to={`${base}/a/${o.id}`}>{o.title}</Link></li>)}{a.onTotal > a.on.length ? <li className="quiet">and {a.onTotal - a.on.length} more</li> : null}</ul></span></div>)}
      </li>)}</ul> : <Empty title="Nobody takes part yet"><p>Whoever takes something from the plan stands here.</p></Empty>}
      <h2 className="sech">Repositories</h2>
      {d.repos.length ? <ul className="srcs">{d.repos.map((x) => { const [tone, icon, name] = ACCESS[x.access]!; return <li key={x.repo}><Link to={`/repos/${encodeURIComponent(x.repo)}`}><b className="mono">{x.repo}</b>{x.what ? <span className="srcwhere">{x.what}</span> : null}</Link><p className="srctrust"><span className={`chip1 ${tone}`}><Icon name={icon} size="sm" />{name}</span>{x.say ? <span className="quiet">{x.say}</span> : null}</p></li>; })}</ul> : <p className="calm">No repository belongs to this project yet.</p>}
      <MergeRules r={d.project.merging} project={d.project.id} name={d.project.name} now={d.at} />
      <Fold title="Let your agents start work by themselves"><KeepReady project={d.project.id} /></Fold>
      <Fold title="Use it from an agent"><p className="hint">An agent finds this project by its name, before it has the code: <code>lattice project find "{d.project.name}"</code></p></Fold>
    </>
  );
}
