// Merging finished work. Lattice never merges: an agent asks here first, for
// one exact version, and then merges with its own access to GitHub. Without a
// yes from here it leaves that to a person.
import type { Doc } from "../../_generated/dataModel";
import type { QueryCtx } from "../../_generated/server";
import { accessOf, atLeast, shutRepos } from "../access";
import { notify, record } from "../coord";
import { judgeMerge, mergeFacts, mergeView, rulesOf, sameShown, shownNow, stops, type MergeLine, type MergeRules, type Verdict } from "../merging";
import { parseActor, sanitizeOneLine } from "../sanitize";
import { projectOf } from "./roadmap";
import { fail, ID, list, opt, read, str, write, yes, type Caller, type Failure, type Op } from "./types";
import { findItem, mayReport, openItem } from "./work";

type Item = Doc<"work_items">;
type Project = Doc<"projects">;
const SHA = str("The exact version: the full commit id of the newest commit of the pull request", 64), PROJECT = str("Project id", 80);
const bad = (x: object): x is Failure => "ok" in x && (x as Failure).ok === false;
const short = (sha: string) => sha.slice(0, 7);

/** Whether this person may change code there. GitHub decides, where Lattice asks it. */
async function mayWrite(ctx: QueryCtx, c: Pick<Caller, "tenant" | "login" | "now">) {
  const [shut, can] = await Promise.all([shutRepos(ctx, c), accessOf(ctx, c)]);
  return (repo: string) => !shut.has(repo) && (!can.has(repo) || atLeast(can.get(repo), "write"));
}

// ---- one version -------------------------------------------------------------------

const NOT_YET: Record<Exclude<Verdict, "merge">, [number, string, string]> = {
  refuse: [409, "refused", "This version must not merge."], wait: [409, "not_ready", "Not yet."], person: [403, "needs_person", "A person decides this one. Do not merge it."],
};

async function look(ctx: QueryCtx, c: Caller, id: string, sha: string) {
  const item = await openItem(ctx, c, id);
  if (bad(item)) return item;
  if (!/^[0-9a-f]{40}$/.test(sha)) return fail(400, "bad_sha", "Give the full commit id. A yes counts for one exact version.");
  const f = await mergeFacts(ctx, c, item, sha);
  if (f.pr?.state === "merged") return fail(409, "already_merged", `${f.pr.repo}#${f.pr.number} is merged already.`);
  return { item, f, ...judgeMerge(f) };
}
const refusal = (item: Item, sha: string, verdict: Exclude<Verdict, "merge">, lines: MergeLine[]) => {
  const [status, error, say] = NOT_YET[verdict], open = stops(lines);
  return fail(status, error, `${say} ${open.map((l) => `${l.name}: ${l.text}`).join(" ")}`, { verdict, lines, choices: verdict === "person" ? [`merge.allow ${item.itemId} ${sha}`] : [`merge.show ${item.itemId}`] });
};

// ---- the rules of a project ----------------------------------------------------------

/** Who may change what, and what the present rules do not reach. */
export async function mergingOf(ctx: QueryCtx, c: Caller, p: Project) {
  const r = rulesOf(p), shut = await shutRepos(ctx, c);
  return { agents: r.agents, visible: r.visible, review: r.review, ...(r.by ? { by: r.by, at: r.at } : {}), ...(p.lead ? { lead: p.lead } : {}), mayAllow: c.person && p.lead === c.login, ...(r.agents ? { without: p.repos.filter((x) => !r.repos.includes(x) && !shut.has(x)) } : {}) };
}
type Three = Pick<MergeRules, "agents" | "visible" | "review">;
const three = ({ agents, visible, review }: Three): Three => ({ agents, visible, review });
/** More freedom for agents than before. Only the lead gives that; anyone may take it away. */
const looser = (from: Three, to: Three) => (to.agents && !from.agents) || (to.visible && !from.visible) || (!to.review && from.review);
/** Back to what stood before, for someone who may give that. */
export const undoRules = (c: Caller, p: Project, before: Three) => (p.lead === c.login || !looser(rulesOf(p), before) ? { op: "merge.rules", args: { project: p.projectId, ...three(before) } } : undefined);

function said(from: Three, to: Three): string {
  return [
    ...(from.agents !== to.agents ? [to.agents ? "Agents may merge finished work" : "Only people merge"] : []),
    ...(from.visible !== to.visible && to.agents ? [to.visible ? "agents may also merge changes people can see" : "a person decides about changes people can see"] : []),
    ...(from.review !== to.review ? [to.review ? "someone else reads every change first" : "no independent review is needed"] : []),
  ].map((s, n) => (n ? s : s[0]!.toUpperCase() + s.slice(1))).join(", ");
}
/** The question about new rules, against the rules there are now. */
export const rulesText = (p: Project, to: Three) => sanitizeOneLine(`Change how work gets merged in ${p.name}? ${said(rulesOf(p), to)}.`, 300);
function wanted(p: Project, a: Record<string, any>): Three | Failure {
  const from = rulesOf(p), agents = a.agents ?? from.agents;
  if (a.visible && !agents) return fail(409, "needs_agents", "First let agents merge finished work. Changes people can see are a part of that.");
  return { agents, visible: agents && (a.visible ?? from.visible), review: a.review ?? from.review };
}

export const MERGE: Op[] = [
  read({
    name: "merge.show", title: "See what stands between an assignment and its merge", core: true, typed: ["id"], args: { id: ID },
    run: async (ctx, c, a) => {
      const item = await findItem(ctx, c, a.id, true);
      if (bad(item)) return item;
      const view = await mergeView(ctx, c, item), p = await projectOf(ctx, c, item.projectId);
      return { ok: true, id: item.itemId, title: item.title, ...(view ? { merge: view } : {}), ...(p ? { rules: await mergingOf(ctx, c, p) } : {}), ...(view ? {} : { say: "There is no pull request to merge that Lattice has heard of." }) };
    },
  }),
  write({
    // Answers yes or fails, so that `lattice merge ask … && gh pr merge …` cannot go past a no.
    name: "merge.ask", title: "Ask whether you may merge one exact version now", core: true, anew: true, typed: ["id", "sha"], args: { id: ID, sha: SHA },
    run: async (ctx, c, a) => {
      const got = await look(ctx, c, a.id, a.sha);
      if (bad(got)) return got;
      const { item, f, verdict, lines, allowedBy } = got, no = mayReport(item, c);
      if (no) return no;
      if (!c.person && item.ownerActor !== c.actor) return fail(403, "helper", "You help with this. Whoever has it merges it.", { owner: item.ownerLogin });
      if (verdict !== "merge") return refusal(item, a.sha, verdict, lines);
      const pr = f.pr!, under = allowedBy ? ("person" as const) : ("rules" as const), by = allowedBy ?? f.rules.by!;
      const again = pr.cleared?.sha === a.sha && pr.cleared?.by === c.actor;
      await ctx.db.patch(pr._id, { cleared: { sha: a.sha, by: c.actor, at: c.now, under, allowedBy: by, lines } });
      if (!again) await record(ctx, c, "merge.ask", { itemId: item.itemId, ref: `${pr.repo}#${pr.number}`, sha: a.sha, under, allowedBy: by });
      const command = `gh pr merge ${pr.url} --match-head-commit ${a.sha}`;
      return { ok: true, id: item.itemId, sha: a.sha, under, allowedBy: by, lines, command, say: `Yes, ${under === "rules" ? `under the rules of ${f.project}` : `${by} allowed it`}. Merge this version now, and only this one: ${command} (add --merge, --squash or --rebase as the repository does). If you change anything or wait, ask again.` };
    },
  }),
  write({
    name: "merge.allow", title: "Let the agent merge one exact version", person: true, typed: ["item", "sha"], args: { item: ID, sha: SHA, off: opt(yes("Take that yes back")), for: opt(str("The agent it was shown for. Lattice fills this in", 200)), knew: opt(list("The open lines as they were shown. Lattice fills this in", 100_000)) },
    settles: async (_ctx, _c, asked, did) => asked.item === did.item && asked.sha === did.sha && !asked.off === !did.off && (!did.for || asked.for === did.for),
    ask: async (ctx, c, a) => {
      const got = await look(ctx, c, a.item, a.sha);
      if (bad(got)) return got;
      const { item, f, verdict, lines } = got, no = mayReport(item, c), pr = f.pr;
      if (no) return no;
      if (a.off) return { text: `Take back the yes to merge “${item.title}”?`, link: `/p/${item.projectId}/a/${item.itemId}` };
      if (verdict === "merge") return fail(409, "no_need", "Nobody has to decide this. Ask with merge.ask and merge it.", { choices: [`merge.ask ${item.itemId} ${a.sha}`] });
      if (verdict !== "person") return refusal(item, a.sha, verdict, lines);
      if (!(await mayWrite(ctx, c))(pr!.repo)) return fail(403, "not_allowed", `${c.login} cannot change ${pr!.repo} on GitHub, so somebody who can has to merge this.`);
      return { text: `Let ${item.ownerLogin}’s ${parseActor(item.ownerActor ?? c.actor).agent} merge “${sanitizeOneLine(item.title, 160)}” (${pr!.repo}#${pr!.number} at ${short(a.sha)})?`, why: stops(lines).map((l) => l.text).join(" "), link: `/p/${item.projectId}/a/${item.itemId}`, args: { item: item.itemId, sha: a.sha, ...shownNow(f, lines) } };
    },
    run: async (ctx, c, a) => {
      const got = await look(ctx, c, a.item, a.sha);
      if (bad(got)) return got;
      const { item, f, verdict, lines } = got, pr = f.pr;
      if (!pr) return refusal(item, a.sha, "wait", lines);
      const ref = `${pr.repo}#${pr.number}`;
      if (!(await mayWrite(ctx, c))(pr.repo)) return fail(403, "not_allowed", `Only someone who can change ${pr.repo} on GitHub can decide this.`);
      if (a.off) {
        if (pr.allowed?.sha === a.sha) { await ctx.db.patch(pr._id, { allowed: undefined, cleared: undefined }); await record(ctx, c, "merge.allow", { itemId: item.itemId, ref, sha: a.sha, off: true }); }
        return { ok: true, id: item.itemId, say: `Its agent asks you again before it merges ${ref}.` };
      }
      if (verdict === "refuse" || verdict === "wait") return refusal(item, a.sha, verdict, lines);
      if (!item.ownerActor?.includes("/") || item.ownerActor.endsWith("/web")) return fail(409, "no_agent", "No agent has this now, so there is nobody to allow it to. You can merge it on GitHub.", { url: pr.url });
      if (verdict === "merge") return { ok: true, id: item.itemId, say: "Its agent may merge this version already." };
      // Nobody says yes to what they were not shown.
      if ((a.for || a.knew) && !sameShown(f, lines, a)) return fail(409, "changed_since", "What stands in the way, or who has the work, has changed since this was shown. Read it again first.", { lines });
      const { knew } = shownNow(f, lines);
      await ctx.db.patch(pr._id, { allowed: { sha: a.sha, by: c.login, at: c.now, for: item.ownerActor, knew } });
      await notify(ctx, c, item.ownerLogin, { kind: "decided", itemId: item.itemId, text: `${c.login} lets your agent merge “${item.title}” (${ref}) at ${short(a.sha)}.` });
      await record(ctx, c, "merge.allow", { itemId: item.itemId, ref, sha: a.sha, knew });
      return { ok: true, id: item.itemId, sha: a.sha, say: `Its agent may merge ${ref} at ${short(a.sha)}. A newer version needs a new yes.`, undo: { op: "merge.allow", args: { item: item.itemId, sha: a.sha, off: true } } };
    },
  }),
  write({
    name: "merge.rules", title: "Change how finished work gets merged in a project", person: true, typed: ["project"],
    args: { project: PROJECT, agents: opt(yes("Agents may merge work that is proven, reviewed and passed every required check")), visible: opt(yes("Also changes people can see, only with pictures from before and after")), review: opt(yes("Someone who did not write it reads every change first")) },
    settles: async (ctx, c, asked) => { const p = await projectOf(ctx, c, asked.project); return !!p && JSON.stringify(three(rulesOf(p))) === JSON.stringify(three(asked as Three)); },
    ask: async (ctx, c, a) => {
      const p = await projectOf(ctx, c, a.project);
      if (!p) return null;
      const to = wanted(p, a);
      if (bad(to)) return to;
      const from = rulesOf(p), text = said(from, to);
      if (!text) return fail(409, "no_change", "These are the rules already.");
      if (looser(from, to) && p.lead !== c.login) return fail(403, "not_lead", p.lead ? `Only ${p.lead}, who leads ${p.name}, can allow that.` : `Nobody leads ${p.name} yet, so nobody can allow that.`);
      // All three are kept, so that the yes gives exactly the rules that were described.
      return { text: rulesText(p, to), link: `/p/${p.projectId}/people`, args: { project: p.projectId, ...to } };
    },
    run: async (ctx, c, a) => {
      const p = await projectOf(ctx, c, a.project);
      if (!p) return fail(404, "not_found", `There is no project ${a.project}.`);
      const from = rulesOf(p), to = wanted(p, a);
      if (bad(to)) return to;
      if (looser(from, to) && p.lead !== c.login) return fail(403, "not_lead", p.lead ? `Only ${p.lead}, who leads ${p.name}, can allow that. Anyone can make it stricter.` : `Nobody leads ${p.name} yet. Choose who does first; only they can allow that.`);
      const may = await mayWrite(ctx, c), /* Repositories the project got later are not covered until its lead says so again. */ renew = a.agents === true && p.lead === c.login && (!from.agents || (a.visible === undefined && a.review === undefined)), repos = !to.agents ? [] : renew ? p.repos.filter(may) : from.repos.filter((r) => p.repos.includes(r));
      if (to.agents && !repos.length) return fail(409, "no_repository", `${p.name} has no repository that you can change on GitHub, so there is nothing agents could merge.`);
      const text = said(from, to) || (JSON.stringify(repos) !== JSON.stringify(from.repos) ? "Agents may merge in the repositories the project has now" : "");
      if (!text) return { ok: true, project: p.projectId, rules: to, say: "These are the rules already." };
      await ctx.db.patch(p._id, { merging: { ...to, repos, by: looser(from, to) || renew ? c.login : from.by ?? c.login, at: c.now } });
      await record(ctx, c, "merge.rules", { projectId: p.projectId, text, before: three(from), after: to });
      if (p.lead && p.lead !== c.login) await notify(ctx, c, p.lead, { kind: "rules", link: `/p/${p.projectId}/people`, text: `${c.login} changed how work gets merged in ${p.name}: ${text}.` });
      const undo = undoRules(c, { ...p, merging: { ...to, repos, by: c.login, at: c.now } }, three(from));
      return { ok: true, project: p.projectId, rules: to, say: `${text}. This holds for ${p.name} only.`, ...(undo ? { undo } : {}) };
    },
  }),
];
