// The short answer a command line prints first: one sentence, then one line for
// each thing. It only shortens what the action already returned.
import type { ItemView } from "./views";
import type { Outcome } from "./types";
import type { Coverage, PartState } from "../coverage";

const ago = (at: number, now: number) => { const m = Math.max(1, Math.round((now - at) / 60_000)); return m < 90 ? `${m}m ago` : m < 48 * 60 ? `${Math.floor(m / 60)}h ago` : `${Math.floor(m / 1440)}d ago`; };
const some = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const cut = (s: string, max = 160) => { const one = s.replace(/\s+/g, " ").trim(); return one.length > max ? `${one.slice(0, max - 1)}…` : one; };
const STATE: Record<string, string> = { ready: "ready", in_progress: "in progress", in_review: "in review", blocked: "blocked", done: "done", dropped: "dropped" };
const STATE_OF_PART: Record<PartState, string> = { shown: "shown", missing: "no evidence yet", partial: "partly there", wrong_place: "shown in the wrong place", unclear: "unclear evidence", unchecked: "not checked" };
const state = (s: string) => STATE[s] ?? s.replace(/_/g, " ");

const row = (v: ItemView, now: number) => cut(`${v.n ? `#${v.n} ` : ""}${v.id} · ${v.title} · [${state(v.state)}, ${v.owner ? `${v.owner}${v.agent ? `/${v.agent}` : ""}` : "free"}${v.heardAt ? `, ${ago(v.heardAt, now)}` : ""}] · ${v.next.text}`, 260);

const MARK_OF_LINE: Record<string, string> = { ok: "ok", wait: "waits", failed: "stops it", person: "a person decides" };
/** What stands between the work and its merge. Nothing is left out: an agent acts on it. */
function merging(m: any): string[] {
  if (m.merged) return [cut(`merged: ${m.ref} at ${m.sha.slice(0, 7)}${m.merged.by ? ` by ${m.merged.by}` : ""}${m.merged.under === "rules" ? ", under the rules of the project" : m.merged.under ? `, allowed by ${m.merged.allowedBy}` : ""}`, 260)];
  return [`merge ${m.ref} at ${m.sha.slice(0, 7)}: ${({ merge: "an agent may merge it", person: "a person decides", wait: "not yet", refuse: "must not merge" } as Record<string, string>)[m.verdict]}`, ...m.lines.filter((l: any) => l.state !== "ok").map((l: any) => cut(`  ${MARK_OF_LINE[l.state]}: ${l.name}: ${l.text}`, 500))];
}
const ruled = (x: any) => `merging: ${x.agents ? `agents merge finished work${x.visible ? ", also what people can see" : ", but not what people can see"}` : "a person merges"}${x.review ? ", after an independent review" : ""}`;

const ENDED: Record<string, string> = { finished: "finished its part", handed: "handed it over", stopped: "stopped before the end", quiet: "could not be reached any more", moved: "someone else took it" };
function item(r: any): Short {
  const v: ItemView = r.item, now: number = r.at, lines: string[] = [];
  const put = (name: string, value?: string | null | false) => { if (value) lines.push(cut(`${name}: ${value}`, 400)); };
  put("project", `${v.project}${v.repo ? `, ${v.repo}` : ""}`);
  const whole = `lattice item show ${v.id} --json`, full = (v.brief ?? "").replace(/\s+/g, " ").trim();
  put("done means", full.length > 380 ? `${full.slice(0, 280)}… [cut; read all of it first: ${whole}]` : full);
  for (const p of (r.parts ?? []) as Coverage["parts"]) lines.push(`part ${p.n}, ${STATE_OF_PART[p.state]}${p.where ? `, on ${cut(p.where)}` : ""}: ${p.text.length > 400 ? `${cut(p.text, 300)} [cut; read all of it first: ${whole}]` : cut(p.text, 400)}`);
  for (const u of (r.followUps ?? []) as Array<{ id: string; from: string; state: string; text: string; reply?: string }>) put(`question ${u.id}`, `${u.from}: ${cut(u.text, 180)} [${u.reply ? cut(u.reply, 140) : u.state}]${u.text.length > 180 || (u.reply?.length ?? 0) > 140 ? ` [cut; all of it: lattice do ask.show ${u.id}]` : ""}`);
  put("last report", v.progress && `${v.progress.text} (${v.progress.by}, ${ago(v.progress.at, now)})`);
  put("placed", v.placed && `by ${v.placed.by}, ${ago(v.placed.at, now)}${v.placed.why ? `: ${v.placed.why}` : ""}`);
  put("next", v.next.text);
  put("branch", v.branch);
  put("start from", v.startFrom !== v.branch && `the last commit on ${v.startFrom}`);
  put("last commit", v.head && `${v.head.sha.slice(0, 12)}${v.head.branch ? ` on ${v.head.branch}` : ""} (${ago(v.head.at, now)})`);
  put("agent", v.run && v.run.ended === undefined && (v.run.alive ? `started it by itself, checked in ${ago(v.run.at, now)}` : `cannot be reached, last checked in ${ago(v.run.at, now)}; to carry on: lattice item takeover ${v.id}`));
  put("starts", v.start?.agent && (v.start.how === "soon" ? `${v.start.login}/${v.start.agent} is there and starts it${v.start.busy ? " after its present work" : ""}` : `when ${v.start.login}/${v.start.agent} is back, last seen ${ago(v.start.at!, now)}; any other agent may take it before`));
  put("done by hand", v.byHand && `${v.owner} does it without an agent`);
  put("earlier agent", v.earlier && `${v.earlier.actor} ${v.earlier.alone ? "stops when it checks in next" : "was asked to stop and has not confirmed"}${v.earlier.branch ? `; its branch is ${v.earlier.branch}` : ""}`);
  for (const t of ((r.attempts ?? []) as any[]).slice(0, 3)) put("had it before", `${t.by}, ${ENDED[t.how]} ${ago(t.to, now)}${t.why ? ` (${t.why})` : ""}${t.branch ? `; ${t.branch}${t.sha ? ` at ${t.sha.slice(0, 7)}` : ""}` : ""}${t.last ? `; last: ${cut(t.last, 140)}` : ""}`);
  put("note", v.note && `${v.note.text} (${v.note.by})`);
  put("waits for", v.waitsOn.map((x) => `${x.id} ${x.title}`).join("; "));
  put("holds up", v.holdingUp.map((x) => `${x.id} ${x.title}`).join("; "));
  for (const s of v.shared) put("shared file", `${s.path} with ${s.other.id} ${s.other.title}`);
  put("may be the same as", v.closeTo.map((x) => `${x.id} ${x.title}`).join("; "));
  put("pull requests", (r.prs as Array<{ ref: string; state: string }>).map((p) => `${p.ref} ${p.state}`).join(", "));
  put("failing checks", [...new Set((r.prs as Array<{ checks: Array<{ name: string; conclusion: string }> }>).flatMap((p) => p.checks.filter((k) => ["failure", "timed_out", "cancelled", "action_required"].includes(k.conclusion)).map((k) => k.name)))].join(", "));
  if (r.merge) lines.push(...merging(r.merge));
  put("problems", r.checked?.problems.length && `${r.checked.problems.join(" ")} (at ${r.checked.sha.slice(0, 7)})`);
  put("files", r.files.length > 0 && `${r.files.slice(0, 3).map((f: any) => f.path).join(", ")}${r.files.length > 3 ? ` and ${r.files.length - 3} more` : ""}`);
  for (const f of (r.known ?? []) as any[]) lines.push(fact(f, now));
  for (const t of (r.talks ?? []) as any[]) put("conversation", `${t.title}${t.last ? ` · ${t.last.by}: ${cut(t.last.text, 140)}` : ""} (lattice talk show ${t.id})`);
  put("read first", (r.reading as Array<{ id: string; title: string }>).map((p) => `${p.title} (lattice know read ${p.id})`).join("; "));
  return { say: `${v.n ? `#${v.n} ` : ""}“${v.title}” is ${state(v.state)}, ${v.owner ? `with ${v.owner}${v.agent ? `/${v.agent}` : ""}` : "and free to take"}.`, lines };
}

/** Longer than anything that can be stored: only line breaks are taken out. */
const MAX = 5000;
/** The end of an old question was never saved. Whoever answers has to know that before, not after. */
const lost = (a: any) => (a.cut ? ` [the end was not saved; ask ${a.from} for the rest before you answer]` : "");
/** A question that waits for the reader is never shortened: nobody should answer half of one. */
function question(a: any, now: number, whole = false) {
  const full = whole || a.can === "answer" || a.can === "settle", max = full ? MAX : 240;
  const short = !full && (a.text.length > max || (a.reply?.length ?? 0) > max);
  return `${a.id} · ${a.from} to ${a.to === "@all" ? "everyone" : a.to} · ${cut(a.text, max)}${lost(a)}${a.reply ? ` · answer: ${cut(a.reply, max)}` : ""}${short ? ` [cut; all of it: lattice do ask.show ${a.id}]` : ""} · [${a.can === "answer" ? "waits for you" : a.can === "settle" ? "you decide" : a.state === "open" || a.state === "counter" ? "waits" : a.state}, ${ago(a.at, now)}]`;
}

/** A plan has its own numbers. They are never the numbers of the list of the team. */
const planned = (v: ItemView, now: number) => row({ ...v, n: null }, now).replace(/^/, `${v.plan ?? "–"}. `);
/** Where a page stands comes before what it says. */
const known = (p: any) => cut(`page ${p.id} · ${p.title} · [${p.says}${p.why ? `: ${p.why}` : ""}]${p.replacedBy ? ` · now: ${p.replacedBy.id}` : ""}`, 320);

/** A fact with whoever said it, how far to trust it, and which of two answers to act on. */
const fact = (f: any, now: number) => cut(`${f.use === false ? "disputed" : "known"} ${f.id} · ${f.about}: ${f.text} · [${f.says}${f.why ? `: ${f.why}` : ""}${f.use === false ? "; do not act on this one" : f.because ? `; use this one until it is settled. ${f.because}` : ""}] · ${f.by}, ${ago(f.at, now)}${f.sources?.length ? `, from ${f.sources.map((s: any) => s.kind === "page" || s.kind === "link" ? s.id : `${s.kind} ${s.id}`).join(" and ")}` : ""}`, 700);
const TALKS: Record<string, (t: any) => string> = { open: () => "open", waits: (t) => `waits for ${t.waitsFor}`, work: (t) => `work ${t.work.id}, ${state(t.work.state)}, ${t.work.owner ?? "nobody has it"}`, done: (t) => `done as ${t.work.id}`, closed: () => "closed" };
const talk = (t: any, now: number) => cut(`${t.id} · ${t.title} · [${TALKS[t.state]!(t)}, ${ago(t.lastAt, now)}]${t.last ? ` · ${t.last.by}: ${t.last.text}` : ""}`, 340);

/** The goal with its number, and why it is not the one from before. An agent weighs its next change against it. */
const aim = (r: any): string[] => {
  const p = r.project, g = p.change, n = p.goalNumber ?? p.revision;
  return [...(p.goal ? [cut(`goal ${n}: ${p.goal}`, 440)] : []), ...(g?.from ? [cut(`${g.undoes !== undefined ? "brought back" : "changed"} by ${g.by}, ${ago(g.at, r.at)}${g.why ? `: ${g.why}` : ""}; before: ${g.from}${g.followed.total ? `; ${some(g.followed.total, "change")} followed` : ""} (lattice goal undo ${p.id} ${n} takes it back)`, 900)] : [])];
};
export interface Short { say: string; lines: string[] }
const SHORT: Record<string, (r: any) => Short> = {
  "stack.list": (r) => ({
    say: r.items.length ? `${some(r.total, "assignment")}, most important first. ${r.counts.free} free, ${r.counts.person} ${r.counts.person === 1 ? "needs" : "need"} a person.` : "Nothing on this list.",
    lines: r.items.map((v: ItemView) => row(v, r.at)),
  }),
  "item.show": item,
  "merge.show": (r) => ({ say: r.say ?? `“${r.title}”: ${r.merge.merged ? "merged" : ({ merge: "an agent may merge it now", person: "a person decides about merging it", wait: "not ready to merge", refuse: "must not merge" } as Record<string, string>)[r.merge.verdict]}.`, lines: [...(r.merge ? merging(r.merge) : []), ...(r.rules ? [ruled(r.rules)] : [])] }),
  "guard.list": (r) => ({
    say: r.guards.length || r.patterns.length ? `${some(r.guards.length, "safeguard")}. ${some(r.patterns.length, "mistake")} came back without one.` : "Nothing keeps being corrected.",
    lines: [
      ...r.guards.map((g: any) => cut(`${g.id} · ${g.title} · ${g.levelName} · ${g.repos.join(", ")} · corrected ${g.corrections} times, found ${g.caught}`, 260)),
      ...r.patterns.map((p: any) => cut(`no rule yet: ${p.cause} · ${p.times} changes · last time: ${p.said}`, 260)),
      ...r.exceptions.filter((e: any) => e.state === "asked").map((e: any) => cut(`exception asked ${e.id} · ${e.path} · ${e.why}`, 260)),
    ],
  }),
  "project.list": (r) => ({
    say: r.projects.length ? `${some(r.total, "project")}.` : "No project yet.",
    lines: r.projects.map((p: any) => cut(`${p.id} · ${p.name} · ${p.progress.done} of ${p.progress.total} done${p.blockers ? `, ${p.blockers} held up` : ""}${p.silent ? `, ${p.silent} without a report` : ""}${p.milestone ? `, now: ${p.milestone.title}${p.milestone.pressing ? ` (${p.milestone.pressing})` : ""}` : ""}`, 260)),
  }),
  "project.find": (r) => ({
    say: r.say,
    lines: [
      `you: ${r.you.login}${r.you.agent ? `, through ${r.you.agent}` : ""}, in ${r.you.org}`,
      ...(!r.match ? r.candidates.map((p: any) => cut(`${p.id} · ${p.name}${p.status === "active" ? "" : ` · [${p.status}]`}${p.goal ? ` · ${p.goal}` : ""} · ${p.why}`, 300)) : [
        ...(r.match.goal ? [cut(`goal: ${r.match.goal}`, 400)] : []), ...(r.match.now ? [cut(`now: ${r.match.now.title}`)] : []),
        ...r.repos.map((x: any) => cut(`repository ${x.repo} · ${x.access === "write" ? "you may change it" : x.access === "read" ? "you may read it" : "access not confirmed"}${x.clone ? ` · git clone ${x.clone}` : x.say ? ` · ${x.say}` : ""}`, 300)),
        ...r.setup.map(known), ...r.plan.map((v: ItemView) => planned(v, r.at)), ...r.do.map((x: string) => `then: ${x}`),
      ]),
    ],
  }),
  "project.open": (r) => ({
    say: `“${r.project.name}”: ${some(r.counts.all, "assignment")} in the plan, ${r.counts.active} active, ${r.counts.ready} ready. ${r.needs.count ? `${some(r.needs.count, "thing")} for you.` : "Nothing waits for you."}`,
    lines: [
      ...aim(r), ruled(r.project.merging), ...(r.now ? [cut(`now: ${r.now.title} · ${r.now.total - r.now.open} of ${r.now.total} done`)] : []),
      ...r.plan.map((v: ItemView) => planned(v, r.at)), ...(r.total > r.plan.length ? [`and ${r.total - r.plan.length} more: lattice project plan ${r.project.id}`] : []),
      ...r.needs.approvals.map((a: any) => cut(`for a person ${a.id}: ${a.text}`, 320)), ...r.needs.asks.map((a: any) => question(a, r.at)),
      ...r.changes.rows.map((x: any) => cut(`changed: ${x.item ? `${x.item.title} · ` : ""}${x.text} (${ago(x.at, r.at)})`, 260)),
      ...r.facts.top.map((f: any) => fact(f, r.at)), ...(r.facts.total > r.facts.top.length ? [`${some(r.facts.total, "fact")} in all: lattice fact list --project ${r.project.id}`] : []),
      ...r.talks.rows.map((t: any) => `conversation ${talk(t, r.at)}`), ...(r.talks.total > r.talks.rows.length ? [`${some(r.talks.total, "open conversation")}: lattice talk list ${r.project.id}`] : []),
      ...(r.knowledge.total ? [`knowledge: ${some(r.knowledge.total, "page")}, ${r.knowledge.check} to check (lattice project knowledge ${r.project.id})`] : []),
    ],
  }),
  "fact.list": (r) => ({
    say: r.counts.all ? `${some(r.counts.all, "fact")}${r.disputes.length ? `, ${r.disputes.length} with two answers` : ""}.` : "Nothing is known about this yet.",
    lines: [...r.disputes.flatMap((d: any) => d.facts.map((f: any, n: number) => fact({ ...f, ...(n ? { use: false } : { because: d.because }) }, r.at))), ...r.facts.map((f: any) => fact(f, r.at))],
  }),
  "fact.mine": (r) => ({ say: `${r.held.length ? `${some(r.held.length, "thing")} for your person to decide. ` : ""}${some(r.recent, "fact")} shared for them this week.`, lines: [...r.held.map((f: any) => `for a person ${f.id}: ${f.about}: ${f.text} · ${f.why ?? ""}`), ...r.facts.map((f: any) => fact(f, r.at))] }),
  "talk.list": (r) => ({ say: r.talks.length ? `${some(r.total, "conversation")}.` : "No conversation here.", lines: r.talks.map((t: any) => talk(t, r.at)) }),
  "talk.show": (r) => ({
    say: `“${r.talk.title}”: ${TALKS[r.talk.state]!(r.talk)}.${r.next ? " This is the newest part." : ""}`,
    lines: [...[...r.lines].reverse().map((l: any) => l.kind === "said" ? `${l.by}, ${ago(l.at, r.at)}: ${l.gone ? "[taken back]" : cut(l.text, MAX)}` : `${l.by}, ${ago(l.at, r.at)}: [${{ work: `tracked as ${l.item?.id} ${l.item?.title}`, apart: `taken apart from ${l.item?.id}`, closed: `closed${l.text ? `: ${l.text}` : ""}`, opened: "opened again" }[l.kind as "work"]}]`), ...r.facts.map((f: any) => fact(f, r.at))],
  }),
  "agent.list": (r) => ({
    say: r.say,
    lines: r.agents.map((x: any) => cut(`${x.login}/${x.agent}${x.runner ? ` on ${x.runner}` : ""} · ${x.there ? (x.busy ? `at work${x.on ? ` on ${x.on.id} ${x.on.title}` : ""}, checked in ${ago(x.at, r.at)}` : "ready to start work") : `away, last seen ${ago(x.at, r.at)}`}${x.projects.length ? ` · only ${x.projects.join(", ")}` : ""}`, 260)),
  }),
  "project.plan": (r) => ({ say: r.items.length ? `${some(r.total, "assignment")}, in the order of the project.` : "Nothing in this part of the plan.", lines: r.items.map((v: ItemView) => planned(v, r.at)) }),
  "project.knowledge": (r) => ({ say: r.pages.length ? `${some(r.total, "page")}, ${r.counts.check} to check.` : "Nothing is written down here yet.", lines: r.pages.map(known) }),
  "project.mine": (r) => ({ say: r.projects.length ? `${some(r.total, "project")}, yours first.` : "No open project.", lines: r.projects.map((p: any) => cut(`${p.id} · ${p.name} · ${p.open} open, ${p.active} active${p.needs ? ` · ${some(p.needs, "thing")} for you` : ""}`, 260)) }),
  "goal.list": (r) => ({
    say: r.text ? `Goal ${r.goal} of “${r.project.name}” is “${r.text}”.` : `“${r.project.name}” has no goal.`,
    lines: r.changes.flatMap((g: any) => [cut(`goal ${g.goal} · ${g.by}, ${ago(g.at, r.at)}${g.undoes !== undefined ? `, took goal ${g.undoes} back` : ""}${g.undoneBy ? ` · [taken back by ${g.undoneBy}]` : ""} · ${g.to ?? "no goal"}${g.why ? ` · why: ${g.why}` : ""}`, 900), ...g.followed.rows.map((x: any) => cut(`  followed: ${x.id ? `${x.id} ` : ""}${x.title} · ${x.said}`))]),
  }),
  "project.roadmap": (r) => ({
    say: `“${r.project.name}”: ${r.progress.done} of ${r.progress.total} done, ${r.progress.proved} proved by a merge, ${r.blockers.filter((b: any) => b.kind !== "silent").length} held up${r.blockers.some((b: any) => b.kind === "silent") ? `, ${r.blockers.filter((b: any) => b.kind === "silent").length} without a report` : ""}.`,
    lines: [
      ...aim(r),
      ...r.milestones.map((m: any) => cut(`milestone ${m.id} · ${m.title} · [${m.stage}${m.late ? ", late" : m.pressing ? `, ${m.pressing}` : ""}] · ${m.progress.done} of ${m.progress.total} done${m.waitsFor.length ? `, after ${m.waitsFor.map((x: any) => x.title).join(", ")}` : ""}`, 260)),
      ...r.blockers.map((b: any) => cut(`${b.kind === "silent" ? "check in" : "held up"}: ${b.id} ${b.title} · ${b.why}`, 260)),
      ...r.next.map((v: ItemView) => `next: ${row(v, r.at)}`),
    ],
  }),
  "ask.list": (r) => ({
    say: r.asks.length ? `${some(r.total, "question")}.` : "No questions.",
    lines: r.asks.map((a: any) => question(a, r.at)),
  }),
  "ask.show": (r) => ({ say: `${r.ask.from} asked ${r.ask.to === "@all" ? "everyone" : r.ask.to}.`, lines: [question(r.ask, r.at, true)] }),
  "done.list": (r) => ({
    say: r.items.length ? `${some(r.total, "assignment")} finished, newest first.` : "Nothing finished here.",
    lines: r.items.map((i: any) => cut(`${i.id} · ${i.title} · ${i.by ?? "someone"}, ${ago(i.at, r.at)}${i.ref ? ` · ${i.ref}` : ""}${i.summary ? ` · ${i.summary}` : ""}`, 260)),
  }),
  "repo.list": (r) => ({
    say: r.repos.length ? `${some(r.total, "repository", "repositories")}.` : "No repository.",
    lines: r.repos.map((x: any) => `${x.repo} · ${x.open} open${x.working ? `, ${x.working} being worked on` : ""}${x.branches ? `, ${some(x.branches, "branch", "branches")} without an assignment` : ""}`),
  }),
  "ask.queue": (r) => ({
    say: r.total ? `${some(r.total, "question")} to deal with.${r.on ? "" : " Handling them automatically is switched off."}` : "No question waits.",
    lines: [
      ...r.asks.map((a: any) => cut(`${a.id} from ${a.from} · ${a.state === "person" ? `for a person: ${a.whyText}` : a.state === "taken" ? `${a.takenBy} is on it` : a.late ? "free, nobody has started" : "free"} · ${a.text.length > 140 ? `${cut(a.text, 120)} [cut; all of it: lattice ask queue --json]` : cut(a.text)}`, 420)),
      ...(r.next ? [`more: lattice ask queue --after ${r.next}`] : []),
    ],
  }),
  "inbox.list": (r) => {
    const news = r.notices.filter((n: any) => !n.read);
    return {
      say: r.say ?? (r.count ? `${some(r.count, "thing")} for you.` : "Nothing waits for you."),
      lines: [
        ...r.asks.map((a: any) => `question ${a.id} from ${a.from}: ${cut(a.text, MAX)}${a.can === "settle" ? ` · they suggest: ${cut(a.reply ?? "", MAX)}` : ""}${lost(a)} (lattice ask answer ${a.id} ${a.can === "settle" ? "yes|no" : "\"…\""})`),
        ...r.talks.map((t: any) => `conversation ${t.id} “${t.title}” waits for you. ${t.by}: ${cut(t.text, MAX)} (lattice talk say ${t.id} "…")`),
        ...r.held.map((f: any) => cut(`for a person ${f.id}: may the team know this about “${f.about}”? ${f.text}`, 420)),
        ...r.requests.map((q: any) => `request ${q.id} from ${q.from}: ${cut(q.text, MAX)} (lattice request answer ${q.id} done|cannot)`),
        ...r.offers.map((o: any) => cut(`offer ${o.id} from ${o.from}: ${o.title} (lattice item accept ${o.id})`, 320)),
        ...(r.yours ?? []).map((y: any) => cut(`yours ${y.id}: ${y.title} · ${y.kind === "stuck" ? `agents tried several times and none finished it; look at what they left, then lattice item unwait ${y.id}` : y.kind === "silent" ? "its agent went quiet" : "no agent has started"}`, 320)),
        ...r.approvals.map((a: any) => cut(`for a person ${a.id}: ${a.text ?? a.title ?? a.op}`, 320)),
        ...r.exceptions.map((e: any) => cut(`for a person ${e.id}: an exception for ${e.path}. ${e.why}`, 320)),
        ...news.slice(0, 12).map((n: any) => `news: ${cut(n.text, 700)} (${ago(n.at, r.at)})`),
        ...((r.unread ?? news.length) > Math.min(12, news.length) ? [`and ${(r.unread ?? news.length) - Math.min(12, news.length)} more news (lattice inbox news)`] : []),
      ],
    };
  },
};

/** Where each list keeps its rows. */
const ROWS: Record<string, string> = { "stack.list": "items", "done.list": "items", "project.list": "projects", "repo.list": "repos", "ask.list": "asks", "project.plan": "items", "project.knowledge": "pages", "project.mine": "projects", "fact.list": "facts", "fact.mine": "facts", "talk.list": "talks", "talk.show": "lines" };

/** Undefined where the full answer is already the short one. */
export function briefly(op: string, r: Outcome): Short | undefined {
  if (!r.ok || !SHORT[op]) return undefined;
  const short = SHORT[op]!(r), shown = (r[ROWS[op] ?? ""] as unknown[] | undefined)?.length;
  // A list that goes on always says so, and how to read on.
  if (r.next && shown) short.lines.push(`${r.from}–${(r.from as number) + shown - 1} of ${r.total}. For the rest, run the same command with --after ${r.next}`);
  return short;
}
