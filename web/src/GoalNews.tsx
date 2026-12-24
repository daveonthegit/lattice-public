// The one thing people are told of at once: the goal of a project they have a
// part in is another one now. It stands over whatever page is open, blocks
// nothing, and stays until it was read here or the goal itself was in sight.
import { useCallback, useEffect, useId, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import type { GoalView } from "../../convex/lib/ops/goal";
import { ago, count } from "./bits";
import { useApp, useWho, useWhose } from "./ctx";
import { useAct, useBusy, type Reply } from "./ops";
import { Tile } from "./pages/Project";
import { Icon } from "./ui";

export type { GoalView };
export type GoalsNews = Array<{ project: string; name: string; ids: string[]; change: GoalView }>;

/** "Jordan’s codex", "your claude", "Jordan". */
export function useDoer() {
  const who = useWho(), whose = useWhose();
  return useCallback((actor: string, small = true) => { const agent = actor.split("/")[1]; return agent && agent !== "web" && agent !== "auto" ? `${whose(actor, small)} ${agent}` : who(actor, small ? "you" : "You"); }, [who, whose]);
}

/** A reason as a sentence, however it was written. */
export const ended = (s: string) => (/[.!?…”"]\s*$/.test(s) ? s.trim() : `${s.trim()}.`);

export interface Kept { id?: string; title: string; why: string }
/** Takes a goal back with everything that followed from it. What stays, and why, is for whoever pressed it. */
export function useTakeBack() {
  const act = useAct(), [busy, run] = useBusy();
  const back = useCallback((project: string, goal: number) => run(async () => await act("goal.undo", { project, goal }, { quiet: true }) as Reply & { back?: number; kept?: Kept[] }), [act, run]);
  return [busy, back] as const;
}
export const wentBack = (r: { back?: number; kept?: Kept[] }) => `The goal is back${r.back ? `, and ${count(r.back, "change")} went back with it` : ""}.${r.kept?.length ? ` ${r.kept.length === 1 ? `“${r.kept[0]!.title}” stays: ${r.kept[0]!.why}.` : `${r.kept.length} things stay as they are.`}` : ""}`;

const WEEK = 7 * 86_400_000;
/** Who changed the goal and why, and one step that takes back both the goal and what followed from it. */
export function Turned({ g, project, at, road, open, always }: { g: GoalView; project: string; at: number; /** Where the goal is written. Left out on that page itself. */ road?: string; open: boolean; /** Undo stands here for as long as it works, not only while the change is fresh. */ always?: boolean }) {
  const doer = useDoer(), [busy, takeBack] = useTakeBack(), [more, setMore] = useState(false), [kept, setKept] = useState<{ goal: number; rows: Kept[] } | null>(null), id = useId();
  const n = g.followed.total, /** Its words stayed; what it includes is something else. */ same = g.from === g.to, back = g.undoes !== undefined, stays = kept?.goal === g.goal ? kept.rows : [];
  return (
    <div className="turned">
      <p className="aimwhy" aria-live="polite">{doer(g.by, false)} {back ? "put this goal back" : same ? "changed what this includes" : "changed this"} {ago(g.at, at)}{g.why ? `: ${ended(g.why)}` : back ? "." : ". No reason was given."}</p>
      {stays.length ? <ul className="stays" aria-label="Stays as it is">{stays.map((x) => <li key={x.id ?? x.title}>{x.id ? <Link to={`/p/${project}/a/${x.id}`}>{x.title}</Link> : <b>{x.title}</b>} stays, because {x.why}.</li>)}</ul> : null}
      <div className="aimacts">
        {open && (always || at - g.at < WEEK) ? <button className="btn" aria-disabled={busy} onClick={() => void takeBack(project, g.goal).then((r) => { if (r?.ok) setKept({ goal: r.goal, rows: r.kept ?? [] }); })}>{back ? "Use the new goal" : "Undo"}</button> : null}
        {n || !same ? <button className="lnk0" aria-expanded={more} aria-controls={id} onClick={() => setMore((x) => !x)}>{n ? back ? `${count(n, "change")} went back` : `${count(n, "change")} followed` : back ? "The new goal" : "The old goal"}<Icon name="alt-arrow-down" size="sm" /></button> : null}
        {road ? <Link className="lnk0" to={road}>Change it</Link> : null}
      </div>
      {more && (n || !same) ? <div className="followed" id={id}>
        {same ? null : <p><small>{back ? "The goal that was taken back" : "The goal before"}</small>{g.from}</p>}
        {n ? <ul>{g.followed.rows.map((x) => <li key={x.id ?? x.milestone}><small>{x.said}</small>{x.id ? <Link to={`/p/${project}/a/${x.id}`}>{x.title}</Link> : <span>{x.title}</span>}</li>)}</ul> : <p className="quiet">Nothing in the plan followed from it.</p>}
        {n > g.followed.rows.length ? <p className="quiet">{g.followed.hidden ? `${n - g.followed.rows.length} more, some of it work you cannot open.` : `${n - g.followed.rows.length} more.`}</p> : null}
      </div> : null}
    </div>
  );
}

/** A goal that was only written once was not changed. */
export const changeOf = (p: { goal?: string; change?: GoalView }) => (p.change?.from && p.change.to === p.goal ? p.change : undefined);
/** For the words of the goal on a page: while they are in sight, news of them needs no card. */
export function useGoalInSight(project: string) {
  const { goalInSight } = useApp(), [at, box] = useState<HTMLElement | null>(null);
  useEffect(() => {
    if (!at || !goalInSight) return;
    const look = new IntersectionObserver(([x]) => goalInSight(project, !!x?.isIntersecting), { threshold: 0.5 });
    look.observe(at);
    return () => { look.disconnect(); goalInSight(project, null); };
  }, [goalInSight, project, at]);
  return box;
}

const READ_MS = 1000, LEAVE_MS = 180;
export function GoalNews({ goals, sight }: { goals: GoalsNews; sight: { project: string; on: boolean } | null }) {
  const { toast } = useApp(), act = useAct(), doer = useDoer(), { pathname } = useLocation(), [busy, takeBack] = useTakeBack();
  const [read, setRead] = useState<string[]>([]), [shown, setShown] = useState<GoalsNews[number] | null>(null), [leaving, setLeaving] = useState(false);
  const seen = useCallback((ids: string[]) => { setRead((x) => [...x, ...ids]); void act("inbox.seen", { ids }, { quiet: true, own: true }); }, [act]);
  const left = goals.filter((g) => g.ids.some((id) => !read.includes(id)));
  // The page of the project says it in full. While that is in sight, a card would only cover it.
  const here = left.find((g) => (sight?.project === g.project ? sight.on : pathname === `/p/${g.project}` || pathname === `/projects/${g.project}`)), next = left.find((g) => g !== here), key = next && `${next.project} ${next.change.goal}`;
  const hereIds = here && sight?.on ? here.ids.join() : "";
  useEffect(() => {
    if (!hereIds) return;
    let timer: number | undefined;
    const look = () => { window.clearTimeout(timer); if (document.visibilityState === "visible") timer = window.setTimeout(() => seen(hereIds.split(",")), READ_MS); };
    look(); document.addEventListener("visibilitychange", look);
    return () => { window.clearTimeout(timer); document.removeEventListener("visibilitychange", look); };
  }, [hereIds, seen]);
  // It leaves the way it came, also when it was answered somewhere else.
  useEffect(() => {
    if (next) { setShown(next); setLeaving(false); return; }
    setLeaving(true);
    const timer = window.setTimeout(() => setShown(null), LEAVE_MS);
    return () => window.clearTimeout(timer);
  }, [key, !next]); // eslint-disable-line react-hooks/exhaustive-deps
  const g = shown, c = g?.change;
  return (
    <div className="goalnews" role="status">
      {g && c ? (
        <section className={leaving ? "leaving" : ""} key={`${g.project} ${c.goal}`} aria-label={`News of ${g.name}`}>
          <header><Tile id={g.project} name={g.name} /><h2>{c.undoes !== undefined ? `${g.name} has its old goal back` : c.from === c.to ? `The goal of ${g.name} includes other things now` : `${g.name} has a new goal`}</h2><button className="btn ghost icon" aria-label="I have read it" title="I have read it" onClick={() => seen(g.ids)}><Icon name="close" size="sm" /></button></header>
          <p className="togoal">{c.to ?? "It has no goal now."}</p>
          <p className="says">{doer(c.by, false)}, {ago(c.at, Date.now())}{c.why ? `: ${ended(c.why)}` : ". No reason was given."}</p>
          <div className="btnrow">
            <Link className="btn primary" to={`/p/${g.project}`} onClick={() => window.scrollTo(0, 0)}>See the plan</Link>
            <button className="btn" aria-disabled={busy} onClick={() => void takeBack(g.project, c.goal).then((r) => { if (!r?.ok) return; seen(g.ids); toast(wentBack(r), r.undo && { label: "Undo", run: () => void takeBack(g.project, r.undo.args.goal).then((x) => { if (x?.ok) toast(wentBack(x)); }) }); })}>{c.undoes === undefined ? "Undo" : "Use the new goal"}</button>
          </div>
        </section>
      ) : null}
    </div>
  );
}
