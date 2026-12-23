// The short answer a command line prints first: one sentence, then one line for
// each thing. It only shortens what the action already returned.
import type { ItemView } from "./views";
import type { Outcome } from "./types";
import type { Coverage, PartState } from "../coverage";

const ago = (at: number, now: number) => { const m = Math.max(1, Math.round((now - at) / 60_000)); return m < 90 ? `${m}m ago` : m < 48 * 60 ? `${Math.floor(m / 60)}h ago` : `${Math.floor(m / 1440)}d ago`; };
const some = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const cut = (s: string, max = 160) => { const one = s.replace(/\s+/g, " ").trim(); return one.length > max ? `${one.slice(0, max - 1)}…` : one; };
const STATE: Record<string, string> = { ready: "ready", in_progress: "in progress", in_review: "in review", blocked: "blocked", done: "done", dropped: "dropped" };
const STATE_OF_PART: Record<PartState, string> = { shown: "shown", missing: "no evidence yet", partial: "partly there", wrong_place: "shown in the wrong place", unclear: "unclear evidence" };
const state = (s: string) => STATE[s] ?? s.replace(/_/g, " ");

const row = (v: ItemView, now: number) => cut(`${v.n ? `#${v.n} ` : ""}${v.id} · ${v.title} · [${state(v.state)}, ${v.owner ? `${v.owner}${v.agent ? `/${v.agent}` : ""}` : "free"}${v.heardAt ? `, ${ago(v.heardAt, now)}` : ""}] · ${v.next.text}`, 260);

function item(r: any): Short {
  const v: ItemView = r.item, now: number = r.at, lines: string[] = [];
  const put = (name: string, value?: string | null | false) => { if (value) lines.push(cut(`${name}: ${value}`, 400)); };
  put("project", `${v.project}${v.repo ? `, ${v.repo}` : ""}`);
  const whole = `lattice item show ${v.id} --json`, full = (v.brief ?? "").replace(/\s+/g, " ").trim();
  put("done means", full.length > 380 ? `${full.slice(0, 280)}… [cut; read all of it first: ${whole}]` : full);
  for (const p of (r.parts ?? []) as Coverage["parts"]) lines.push(`part ${p.n}, ${STATE_OF_PART[p.state]}${p.where ? `, on ${cut(p.where)}` : ""}: ${p.text.length > 400 ? `${cut(p.text, 300)} [cut; read all of it first: ${whole}]` : cut(p.text, 400)}`);
  for (const u of (r.followUps ?? []) as Array<{ id: string; from: string; state: string; text: string; reply?: string }>) put(`question ${u.id}`, `${u.from}: ${cut(u.text, 180)} [${u.reply ? cut(u.reply, 140) : u.state}]`);
  put("last report", v.progress && `${v.progress.text} (${v.progress.by}, ${ago(v.progress.at, now)})`);
  put("next", v.next.text);
  put("branch", v.branch);
  put("start from", v.startFrom !== v.branch && `the last commit on ${v.startFrom}`);
  put("earlier agent", v.earlier && `${v.earlier.actor} was asked to stop and has not confirmed${v.earlier.branch ? `; its branch is ${v.earlier.branch}` : ""}`);
  put("note", v.note && `${v.note.text} (${v.note.by})`);
  put("waits for", v.waitsOn.map((x) => `${x.id} ${x.title}`).join("; "));
  put("holds up", v.holdingUp.map((x) => `${x.id} ${x.title}`).join("; "));
  for (const s of v.shared) put("shared file", `${s.path} with ${s.other.id} ${s.other.title}`);
  put("may be the same as", v.closeTo.map((x) => `${x.id} ${x.title}`).join("; "));
  put("pull requests", (r.prs as Array<{ ref: string; state: string }>).map((p) => `${p.ref} ${p.state}`).join(", "));
  put("failing checks", [...new Set((r.prs as Array<{ checks: Array<{ name: string; conclusion: string }> }>).flatMap((p) => p.checks.filter((k) => ["failure", "timed_out", "cancelled", "action_required"].includes(k.conclusion)).map((k) => k.name)))].join(", "));
  put("problems", r.checked?.problems.length && `${r.checked.problems.join(" ")} (at ${r.checked.sha.slice(0, 7)})`);
  put("files", r.files.length > 0 && `${r.files.slice(0, 3).map((f: any) => f.path).join(", ")}${r.files.length > 3 ? ` and ${r.files.length - 3} more` : ""}`);
  put("read first", (r.reading as Array<{ id: string; title: string }>).map((p) => `${p.title} (lattice know read ${p.id})`).join("; "));
  return { say: `${v.n ? `#${v.n} ` : ""}“${v.title}” is ${state(v.state)}, ${v.owner ? `with ${v.owner}${v.agent ? `/${v.agent}` : ""}` : "and free to take"}.`, lines };
}

export interface Short { say: string; lines: string[] }
const SHORT: Record<string, (r: any) => Short> = {
  "stack.list": (r) => ({
    say: r.items.length ? `${some(r.items.length, "assignment")}, most important first. ${r.counts.free} free, ${r.counts.person} ${r.counts.person === 1 ? "needs" : "need"} a person.` : "Nothing on this list.",
    lines: r.items.map((v: ItemView) => row(v, r.at)),
  }),
  "item.show": item,
  "guard.list": (r) => ({
    say: r.guards.length || r.patterns.length ? `${some(r.guards.length, "safeguard")}. ${some(r.patterns.length, "mistake")} came back without one.` : "Nothing keeps being corrected.",
    lines: [
      ...r.guards.map((g: any) => cut(`${g.id} · ${g.title} · ${g.levelName} · ${g.repos.join(", ")} · corrected ${g.corrections} times, found ${g.caught}`, 260)),
      ...r.patterns.map((p: any) => cut(`no rule yet: ${p.cause} · ${p.times} changes · last time: ${p.said}`, 260)),
      ...r.exceptions.filter((e: any) => e.state === "asked").map((e: any) => cut(`exception asked ${e.id} · ${e.path} · ${e.why}`, 260)),
    ],
  }),
  "project.list": (r) => ({
    say: r.projects.length ? `${some(r.projects.length, "project")}.` : "No project yet.",
    lines: r.projects.map((p: any) => cut(`${p.id} · ${p.name} · ${p.progress.done} of ${p.progress.total} done${p.blockers ? `, ${p.blockers} held up` : ""}${p.silent ? `, ${p.silent} without a report` : ""}${p.milestone ? `, now: ${p.milestone.title}${p.milestone.pressing ? ` (${p.milestone.pressing})` : ""}` : ""}`, 260)),
  }),
  "project.roadmap": (r) => ({
    say: `“${r.project.name}”: ${r.progress.done} of ${r.progress.total} done, ${r.progress.proved} proved by a merge, ${r.blockers.filter((b: any) => b.kind !== "silent").length} held up${r.blockers.some((b: any) => b.kind === "silent") ? `, ${r.blockers.filter((b: any) => b.kind === "silent").length} without a report` : ""}.`,
    lines: [
      ...(r.project.goal ? [cut(`goal: ${r.project.goal}`, 400)] : []),
      ...r.milestones.map((m: any) => cut(`milestone ${m.id} · ${m.title} · [${m.stage}${m.late ? ", late" : m.pressing ? `, ${m.pressing}` : ""}] · ${m.progress.done} of ${m.progress.total} done${m.waitsFor.length ? `, after ${m.waitsFor.map((x: any) => x.title).join(", ")}` : ""}`, 260)),
      ...r.blockers.map((b: any) => cut(`${b.kind === "silent" ? "check in" : "held up"}: ${b.id} ${b.title} · ${b.why}`, 260)),
      ...r.next.map((v: ItemView) => `next: ${row(v, r.at)}`),
    ],
  }),
  "ask.list": (r) => ({
    say: r.asks.length ? `${some(r.asks.length, "question")}.` : "No questions.",
    lines: r.asks.map((a: any) => cut(`${a.id} · ${a.from} to ${a.to === "@all" ? "everyone" : a.to} · ${a.text}${a.reply ? ` · answer: ${a.reply}` : ""} · [${a.can === "answer" ? "waits for you" : a.can === "settle" ? "you decide" : a.state === "open" || a.state === "counter" ? "waits" : a.state}, ${ago(a.at, r.at)}]`, 320)),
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
        ...r.asks.map((a: any) => cut(`question ${a.id} from ${a.from}: ${cut(a.text, 240)} (lattice ask answer ${a.id} ${a.can === "settle" ? "yes|no" : "\"…\""})`, 320)),
        ...r.requests.map((q: any) => cut(`request ${q.id} from ${q.from}: ${cut(q.text, 220)} (lattice request answer ${q.id} done|cannot)`, 320)),
        ...r.offers.map((o: any) => cut(`offer ${o.id} from ${o.from}: ${o.title} (lattice item accept ${o.id})`, 320)),
        ...(r.yours ?? []).map((y: any) => cut(`yours ${y.id}: ${y.title} · ${y.kind === "silent" ? "its agent went quiet" : "no agent has started"}`, 320)),
        ...r.approvals.map((a: any) => cut(`for a person ${a.id}: ${a.text ?? a.title ?? a.op}`, 320)),
        ...r.exceptions.map((e: any) => cut(`for a person ${e.id}: an exception for ${e.path}. ${e.why}`, 320)),
        ...news.slice(0, 12).map((n: any) => cut(`news: ${n.text} (${ago(n.at, r.at)})`, 320)),
        ...(news.length > 12 ? [`and ${news.length - 12} more news`] : []),
      ],
    };
  },
};

/** Undefined where the full answer is already the short one. */
export function briefly(op: string, r: Outcome): Short | undefined {
  return r.ok ? SHORT[op]?.(r) : undefined;
}
