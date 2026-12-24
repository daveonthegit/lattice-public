// Projects as roadmaps: the goal, the milestones in order, what holds them up,
// and only as much progress as finished work can show.
import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { ago, count, day, Do, Empty, Face, Fold, Form, Missing, PageRow, Stage, Waiting, type Field, type ItemView, type PageRef } from "../bits";
import { useApp, useWho } from "../ctx";
import { changeOf, ended, Turned, useDoer, useGoalInSight, type GoalView } from "../GoalNews";
import { Look, More, NoMatch, Some, useLook, useParts } from "../lists";
import { useRead, useSteady, useTitle } from "../ops";
import { Icon } from "../ui";
import { projectId } from "../NewAssignment";
import { NextLine } from "./Stack";

interface Tally { total: number; done: number; proved: number; working: number; percent: number }
interface Blocker { id: string; n: number | null; title: string; kind: string; why: string; who?: string; holdingUp: number }
interface Stone { id: string; title: string; summary?: string; status: string; stage: string; target?: string; late: boolean; pressing?: string; after: string[]; waitsFor: Array<{ id: string; title: string }>; progress: Tally; items: ItemView[]; itemsTotal: number; itemsNext?: string; blockers: Blocker[]; }
interface Road {
  at: number; project: { id: string; name: string; status: string; lead?: string; target?: string; repos: string[]; goal?: string; outcomes: string[]; notGoals: string[]; revision: number; change?: GoalView };
  progress: Tally; milestones: Stone[]; loose: ItemView[]; looseTotal: number; looseNext?: string; proofTotal: number; blockers: Blocker[]; next: ItemView[]; proof: Array<{ id: string; title: string; summary?: string; at?: number; proof: string; ref?: string }>; reading: PageRef[];
}

/** Finished work as a bar. Work that was only reported done is never said to be done without that. */
export function Progress({ t, label = true, claimed }: { t: Tally; label?: boolean; claimed?: boolean }) {
  const p = (n: number) => `${t.total ? (100 * n) / t.total : 0}%`;
  return <span className="prog"><span className="pbar" aria-hidden="true"><i style={{ width: p(t.proved) }} /><i className="said" style={{ width: p(t.done - t.proved) }} /></span>{label ? <span className="ptext">{claimed ? `${t.done} reported, ${t.proved} proved` : !t.total ? "Nothing planned yet" : t.done > t.proved ? `${t.done} of ${t.total} reported done, ${t.proved} proved` : `${t.done} of ${t.total} done`}</span> : <span className="sr-only">{t.done} of {t.total} {t.done > t.proved ? `reported done, ${t.proved} proved` : "done"}</span>}</span>;
}

type P = { id: string; name: string; goal?: string; status: string; target?: string; progress: Tally; milestone?: { id: string; title: string; pressing?: string }; milestones: number; reached: number; unproved: number; blockers: number; silent: number; people: string[]; next?: { id: string; title: string; text: string } };
export function ProjectsRoad() {
  const look = useLook(), words = look.q ? { q: look.q } : {}, list = (x: Record<string, unknown>) => x.projects as P[], p1 = useParts<P>("project.list", words, list), p2 = useParts<P>("project.list", { old: true, ...words }, list), r = p1.first, [adding, setAdding] = useState(false), who = useWho();
  useTitle("Projects");
  if (!r) return <main className="wide even"><Waiting /></main>;
  const open = p1.rows, old = p2.rows, none = !open.length && !look.q;
  return (
    <main className="wide even">
      <div className="phead row-h"><div><h1>Projects{p1.total && p1.total > 8 ? <>{" "}<span className="n">{p1.total}</span></> : null}</h1><p>What the team wants to be true, and how far it is.</p></div>{adding || none ? null : <button className="btn" onClick={() => setAdding(true)}><Icon name="plus" size="sm" />New project</button>}</div>
      {adding ? <div className="modeform"><h3>New project</h3><Form op="project.add" fields={[{ name: "name", label: "Name", max: 120 }, { name: "goal", label: "What is true when it is finished", kind: "text", max: 400 }, { name: "repos", label: "Repositories, one on each line", kind: "lines", optional: true }, { name: "target", label: "Target date", kind: "date", optional: true }]} map={(v) => ({ ...v, id: projectId(String(v.name)) })} submit="Start the project" onDone={() => setAdding(false)} onCancel={() => setAdding(false)} /></div> : null}
      {(p1.total ?? 0) + (p2.total ?? 0) > 8 || look.text ? <div className="tools"><Look look={look} label="Search projects" /></div> : null}
      {!r.ok ? <Empty title="Projects could not be shown"><p>{r.say}</p></Empty> : look.q && !open.length && !old.length && p2.first ? <NoMatch q={look.q} onClear={() => look.set("")} /> : null}
      {r.ok && none && !adding ? <Empty title="No projects yet"><p>A project gives assignments a goal and an order.</p><div className="btnrow"><button className="btn primary" onClick={() => setAdding(true)}><Icon name="plus" size="sm" />New project</button></div></Empty> : null}
      <ul className="projects">{open.map((p) => (
        <li key={p.id}><Link to={`/p/${p.id}`} className="pcard">
          <span className="ptop"><span className="pname">{p.name}{p.status === "paused" ? <span className="quiet"> · paused</span> : null}</span>
          {p.goal ? <span className="pgoal">{p.goal}</span> : null}
          {p.milestone ? <span className="pnow"><span className="quiet">Working towards</span> {p.milestone.title}{p.milestone.pressing ? <span className="warnish"> · {p.milestone.pressing}</span> : null}</span> : null}
          {p.next ? <span className="pnow"><span className="quiet">Can move now</span> {p.next.title}</span> : null}</span>
          <span className="pcols"><Progress t={p.progress} /><span>{p.milestones ? `${p.reached} of ${p.milestones} milestones ${p.unproved ? "reported reached" : "reached"}` : ""}</span><span className={p.blockers ? "warnish" : "quiet"}>{p.blockers ? `${p.blockers} held up` : "Nothing held up"}</span>{p.silent ? <span>{p.silent} without a report</span> : null}</span><span className="pcols pend"><span>{p.target ? `by ${day(p.target)}` : "No date"}</span><span className="faces">{p.people.slice(0, 5).map((l) => <Face key={l} login={l} />)}{p.people.length > 5 ? <span className="quiet">+{p.people.length - 5}</span> : null}<span className="sr-only">{p.people.map((l) => who(l)).join(", ")}</span></span></span>
        </Link></li>))}</ul>
      <More p={p1} one="project" />
      <p className="lfoot"><Link className="lnk" to="/backlogs">Import a project from a file</Link></p>
      {old.length ? <Fold key={look.q} title="Finished and stored away" side={p2.total} open={!!look.q}><ul className="plain">{old.map((p) => <li key={p.id}><Link className="ilink" to={`/projects/${p.id}`}>{p.name}</Link></li>)}</ul><More p={p2} one="project" /></Fold> : null}
    </main>
  );
}

export function RoadmapPage() {
  const { projectId = "" } = useParams(), look = useLook(), [early, setEarly] = useState(false), r = useSteady(useRead<Road>("project.roadmap", { project: projectId })), who = useWho(), { openNew } = useApp();
  const [mode, setMode] = useState<"goal" | "stone" | null>(null), sight = useGoalInSight(projectId);
  useTitle(r?.ok ? r.project.name : "Project");
  if (!r) return <main className="wide"><Waiting rows={7} label="Loading the roadmap" /></main>;
  if (!r.ok) return <Missing r={r} what="project" />;
  const p = r.project, turned = changeOf(p), running = p.status === "active" || p.status === "paused", stones = r.milestones.filter((m) => m.status !== "dropped"), current = stones.find((m) => m.stage !== "reached");
  const held = r.blockers.filter((b) => b.kind !== "silent"), silent = r.blockers.filter((b) => b.kind === "silent");
  // On a long road the way already gone is one line, and the numbers stay what they are.
  const gone = stones.length > 12 && !early ? stones.filter((m) => m.stage === "reached").slice(0, -2) : [];
  const done = () => setMode(null), movable = r.next.slice(0, 3);
  return (
    <main className="wide">
      <header className="roadhead">
        <div><h1>{p.name}</h1>{p.goal ? <p className="goal" ref={sight}>{p.goal}</p> : <p className="goal quiet" ref={sight}>No goal yet. Say what is true when this is finished.</p>}{turned ? <Turned g={turned} project={p.id} at={r.at} open={running} always /> : null}
          <div className="pinfo"><Progress t={r.progress} />{r.progress.done > r.progress.proved ? <a href="#finished">What awaits proof</a> : null}{held.length ? <a className="warnish" href="#held-up">{held.length} held up</a> : null}{silent.length ? <a href="#check-in">{silent.length} without a report</a> : null}{p.target ? <span>by {day(p.target)}</span> : null}{p.lead ? <span>led by {who(p.lead, "you")}</span> : null}</div></div>
        <div className="btnrow quietrow"><Link className="btn" to={`/p/${p.id}`}>Open the plan</Link><button className="btn" onClick={() => setMode("goal")}>Change the goal</button></div>
      </header>
      {mode === "goal" ? <div className="modeform"><h3>Goal</h3><Form op="project.goal" args={{ project: p.id, revision: p.revision }} fields={[{ name: "goal", label: "What is true when it is finished", kind: "text", value: p.goal, max: 400 }, ...(p.goal ? [{ name: "why", label: "Why it changes", max: 280, hint: "Everyone with a part in this project is told at once, with this reason." }] : []), { name: "outcomes", label: "What people can then do, one on each line", kind: "lines", optional: true, value: p.outcomes.join("\n") }, { name: "notGoals", label: "What it will not do, one on each line", kind: "lines", optional: true, value: p.notGoals.join("\n") }]} submit="Save the goal" onDone={done} onCancel={done} /></div> : null}
      {p.outcomes.length || p.notGoals.length ? <Fold title="What this makes possible" side={p.outcomes.length || undefined}><div className="outcomes"><ul>{p.outcomes.map((o) => <li key={o}>{o}</li>)}</ul>{p.notGoals.length ? <p className="quiet">Not part of this: {p.notGoals.map((x) => x[0]!.toLowerCase() + x.slice(1)).join("; ")}.</p> : null}</div></Fold> : null}
      <Earlier project={p.id} />
      {r.progress.total > 20 || look.text ? <div className="tools"><Look look={look} label="Search the work of this project" /></div> : null}
      <div className="roadcols">
        {look.q ? <section className="road" aria-label="Search results"><Found project={p.id} q={look.q} onClear={() => look.set("")} /></section> : <section className="road" aria-label="Milestones">
          {gone.length ? <button className="more" onClick={() => setEarly(true)}>Show {gone.length} earlier milestones, all reached</button> : null}
          <ol>{stones.map((m, n) => gone.includes(m) ? null : <StoneRow key={m.id} m={m} project={p.id} open={m === current} all={stones} n={n + 1} />)}</ol>
          {mode === "stone" ? <div className="modeform"><h3>New milestone</h3><Form op="milestone.add" args={{ project: p.id }} fields={[{ name: "title", label: "What is true when it is reached", max: 120 }, { name: "summary", label: "More detail", kind: "text", optional: true, max: 1000 }, { name: "target", label: "Target date", kind: "date", optional: true }]} map={(v) => ({ ...v, ...(stones.length ? { after: [stones.at(-1)!.id] } : {}) })} submit="Add the milestone" onDone={done} onCancel={done} /></div> : <button className="addrow" onClick={() => setMode("stone")}><Icon name="plus" size="sm" />Add a milestone</button>}
          {r.loose.length ? <section className="loose"><h2>Not in a milestone{" "}<span>{r.looseTotal}</span></h2><Items project={p.id} milestone="none" items={r.loose} total={r.looseTotal} next={r.looseNext} /></section> : null}
        </section>}
        <aside className="roadside">
          <section id="held-up"><h2>Held up{held.length ? <>{" "}<span className="n">{held.length}</span></> : null}</h2>{held.length ? <Stuck rows={held} /> : <p className="calm">Nothing is held up.</p>}</section>
          {silent.length ? <section id="check-in"><h2>Check in{" "}<span className="n">{silent.length}</span></h2><p className="hint">No report does not mean that it stopped.</p><Stuck rows={silent} /></section> : null}
          <section><h2>Can move now</h2>{movable.length ? <ul className="held">{movable.map((i) => <li key={i.id}><Link to={`/a/${i.id}`}><b>{i.title}</b><span>{i.next.text}</span></Link></li>)}</ul> : <p className="calm">Everything open is waiting.</p>}<button className="btn" onClick={() => openNew?.({ project: p.id, milestone: current?.id, repo: p.repos[0] })}>Add an assignment</button></section>
          {r.proof.length ? <section id="finished"><h2>{r.progress.done > r.progress.proved ? "Reported done" : "Finished"}</h2>{r.progress.done > r.progress.proved ? <p className="hint">Proof comes by itself: GitHub confirms it when the linked pull request merges.</p> : null}<ul className="held">{r.proof.slice(0, 5).map((x) => <li key={x.id}><Link to={`/a/${x.id}`}><b>{x.title}</b>{x.summary ? <span className="came">{x.summary}</span> : null}<span>{x.proof === "merged" ? `Merged${x.ref ? ` in ${x.ref}` : ""}` : "No merged pull request yet"}{x.at ? ` · ${ago(x.at, r.at)}` : ""}</span></Link></li>)}</ul>{r.proofTotal > 5 ? <Link className="lnk small" to={`/done?project=${encodeURIComponent(p.id)}`}>All {r.proofTotal} finished</Link> : null}</section> : null}
          <p className="hint"><Link className="lnk" to={`/projects/${p.id}/manage`}>Export, goal history and handoffs</Link></p>
          {r.reading.length ? <section><h2>Read about it</h2>{r.reading.map((x) => <PageRow key={x.id} p={x} />)}</section> : null}
        </aside>
      </div>
    </main>
  );
}

/** Every goal this project had, why it changed, and what followed. */
function Earlier({ project }: { project: string }) {
  const r = useRead<{ at: number; changes: GoalView[] }>("goal.list", { project }), doer = useDoer(), all = r?.ok ? r.changes.filter((g) => g.from) : [];
  if (!all.length) return null;
  return <Fold title="How the goal changed" side={all.length}><ol className="oldgoals">{all.map((g) => (
    <li key={g.goal}><p>{g.to ?? "No goal"}</p><small>{doer(g.by, false)} {g.undoes !== undefined ? "put it back" : "changed it"} {ago(g.at, r!.at)}{g.why ? `: ${ended(g.why)}` : "."}{g.followed.total ? ` ${count(g.followed.total, "change")} ${g.undoes !== undefined ? "went back" : "followed"}.` : ""}{g.undoneBy ? ` ${doer(g.undoneBy, false)} took it back ${ago(g.undoneAt!, r!.at)}.` : ""}</small></li>))}</ol></Fold>;
}

function Stuck({ rows }: { rows: Blocker[] }) {
  const who = useWho();
  return <Some all={rows} n={6}>{(some) => <ul className="held">{some.map((b) => <li key={b.id}><Link to={`/a/${b.id}`}><b>{b.title}</b><span>{b.why}{b.who ? ` · ${who(b.who)}` : ""}{b.holdingUp ? ` · holds up ${b.holdingUp}` : ""}</span></Link></li>)}</ul>}</Some>;
}

const STAGE_WORD: Record<string, string> = { reached: "Reached", waiting: "Waits", ready: "Ready to confirm", "under way": "Under way", "not started": "Not started" };
function StoneRow({ m, project, open: first, all, n }: { m: Stone; project: string; open: boolean; all: Stone[]; n: number }) {
  const [open, setOpen] = useState(first || m.stage === "ready" || m.stage === "under way"), [mode, setMode] = useState<"done" | "edit" | null>(null), { openNew } = useApp();
  const end = () => setMode(null), id = `m-${m.id}`, claimed = m.stage === "reached" && m.progress.done > m.progress.proved;
  const edit: Field[] = [{ name: "title", label: "What is true when it is reached", value: m.title, max: 120 }, { name: "summary", label: "More detail", kind: "text", optional: true, value: m.summary, max: 1000 }, { name: "target", label: "Target date", kind: "date", optional: true, value: m.target }];
  return (
    <li className={`stone s-${m.stage.replace(" ", "-")}${claimed ? " unproved" : ""}`}>
      <span className="pin" aria-hidden="true">{claimed ? <Icon name="hourglass" size="sm" /> : m.stage === "reached" ? <Icon name="check" size="sm" /> : n}</span>
      <button className="shead" aria-expanded={open} aria-controls={id} onClick={() => setOpen((o) => !o)}>
        <span className="stitle">{m.title}</span><span className="smeta"><span className={m.late ? "warnish" : ""}>{m.late ? "Late" : claimed ? "Reported reached, awaiting proof" : STAGE_WORD[m.stage] ?? m.stage}</span>{m.target && m.stage !== "reached" ? <span>by {day(m.target)}</span> : null}{m.pressing ? <span className="warnish">{m.pressing}</span> : null}<Progress t={m.progress} claimed={claimed} /></span><Icon name="alt-arrow-down" size="sm" />
      </button>
      {open ? <div className="sin" id={id}>
        {m.summary ? <p className="quiet">{m.summary}</p> : null}
        {m.waitsFor.length ? <p className="quiet"><Icon name="hourglass" size="sm" /> Comes after “{m.waitsFor[0]!.title}”. Its assignments can already be worked on.</p> : null}
        {m.itemsTotal ? <Items project={project} milestone={m.id} items={m.items} total={m.itemsTotal} next={m.itemsNext} /> : <p className="calm">No assignments yet.</p>}
        {mode === "done" ? <div className="modeform"><h3>Confirm that it is reached</h3><Form op="milestone.done" args={{ project, milestone: m.id }} fields={[{ name: "evidence", label: "What shows it", hint: "A link, a result, or what someone tried.", kind: "text", max: 400 }]} submit="It is reached" onDone={end} onCancel={end} /></div>
          : mode === "edit" ? <div className="modeform"><h3>Change the milestone</h3><Form op="milestone.edit" args={{ project, milestone: m.id }} fields={edit} submit="Save" onDone={end} onCancel={end} />{all.length > 1 ? <div className="btnrow">{n > 1 ? <Do op="milestone.edit" args={{ project, milestone: m.id, at: n - 1 }} kind="ghost" onDone={end}>Move earlier</Do> : null}{n < all.length ? <Do op="milestone.edit" args={{ project, milestone: m.id, at: n + 1 }} kind="ghost" onDone={end}>Move later</Do> : null}</div> : null}</div>
          : <div className="btnrow">{m.stage === "ready" ? <button className="btn primary" onClick={() => setMode("done")}>Confirm that it is reached</button> : null}{m.stage !== "reached" ? <><button className="btn ghost sm" onClick={() => openNew?.({ project, milestone: m.id })}>Add an assignment</button><button className="btn ghost sm" onClick={() => setMode("edit")}>Change</button></> : <Do op="milestone.edit" args={{ project, milestone: m.id, reopen: true }} kind="ghost sm">Open again</Do>}</div>}
      </div> : null}
    </li>
  );
}

function Items({ project, milestone, items, total, next }: { project: string; milestone: string; items: ItemView[]; total: number; next?: string }) {
  const p = useParts<ItemView>("project.items", { project, milestone }, (r) => r.items as ItemView[], { first: { ok: true, items, total, next } });
  return <><ItemRows items={p.rows} /><More p={p} one="assignment" /></>;
}
function Found({ project, q, onClear }: { project: string; q: string; onClear: () => void }) {
  const p = useParts<ItemView>("project.items", { project, q }, (r) => r.items as ItemView[]);
  return !p.first ? <Waiting /> : p.rows.length ? <><h2>Found{" "}<span className="n">{p.total}</span></h2><ItemRows items={p.rows} /><More p={p} one="assignment" /></> : <NoMatch q={q} onClear={onClear} />;
}
function ItemRows({ items }: { items: ItemView[] }) {
  const { viewer } = useApp(), who = useWho();
  return <ul className="mitems">{items.map((i) => <li key={i.id}><Link to={`/a/${i.id}`} className={i.state === "done" ? "isdone" : ""}><span className="mn">{i.state === "done" ? <Icon name="check-circle" size="sm" /> : i.n ? `#${i.n}` : ""}</span><span className="what">{i.title}</span><span className="mnext">{i.state === "done" ? <span className="quiet">{i.proof?.kind === "merged" ? "Merged" : "Reported done, not proved"}</span> : <NextLine i={i} viewer={viewer} />}</span><Stage state={i.state} label={false} /><Face login={i.owner} /><span className="sr-only">{i.owner ? who(i.owner) : "Free"}</span></Link></li>)}</ul>;
}
