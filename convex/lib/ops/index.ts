// The one list of actions. `dispatch` is the only way to run one, for people
// and agents alike, so permission and retry rules cannot differ between them.
import type { MutationCtx, QueryCtx } from "../../_generated/server";
import { notify } from "../coord";
import { isRun, isStale, runOf } from "../claims";
import { getItem } from "../coord";
import { sha256Hex } from "../ids";
import { FACT_OPS } from "./fact";
import { following, GOAL } from "./goal";
import { GUARDS, sightOf } from "./guards";
import { HANDLE } from "./handle";
import { KNOW } from "./know";
import { MERGE } from "./merge";
import { approvalView, askForApproval, PEOPLE } from "./people";
import { PLAN } from "./plan";
import { ROADMAP } from "./roadmap";
import { checkArgs, fail, inputSchema, opt, pick, str, usage, write, type Caller, type Op, type Outcome } from "./types";
import { RUN } from "./run";
import { TALK_OPS } from "./talk";
import { TEAM } from "./team";
import { WORK } from "./work";

const DECIDE: Op = write({
  name: "approval.decide", title: "Decide what an agent asked", typed: ["approval", "answer"], args: { approval: str("Request id", 40), answer: pick("Decision", ["agree", "refuse"]), note: opt(str("Reason", 280)) },
  run: async (ctx, c, a) => {
    // Unlike other person-only actions, asking for permission to give permission makes no sense.
    if (!c.person) return fail(403, "person_only", "Only a person can decide this, on the web page.");
    const row = await ctx.db.query("approvals").withIndex("by_approvalId", (q) => q.eq("tenant", c.tenant).eq("approvalId", a.approval)).first();
    if (!row || !(await approvalView(ctx, c, row, await sightOf(ctx, c)))) return fail(404, "not_found", "There is no such request.");
    if (row.state !== "open") return { ok: true, state: row.state, say: `Already ${row.state}.` };
    let result: Outcome | undefined;
    if (a.answer === "agree") {
      const op = OPS.get(row.op);
      const checked = op && checkArgs(op, JSON.parse(row.argsJson));
      if (!op || !checked || "ok" in checked) return fail(409, "changed_since", "This action no longer exists in that form. Refuse it and ask the agent to ask again.");
      result = await op.run(ctx, c, checked.args);
      if (!result.ok) return result;
    }
    const state = a.answer === "agree" ? ("agreed" as const) : ("refused" as const);
    await ctx.db.patch(row._id, { state, decidedBy: c.login, note: a.note, decidedAt: c.now });
    await notify(ctx, c, row.byLogin, { kind: "decided", evenSelf: true, link: row.link, text: `${c.login} ${state}: ${row.text}${a.note ? `. ${a.note}` : ""}` });
    return { ok: true, state, say: result?.say ?? "Refused. Nothing changed.", ...(result?.undo ? { undo: result.undo } : {}) };
  },
});

export const ALL: Op[] = [...WORK, ...RUN, ...ROADMAP, ...PLAN, ...GOAL, ...KNOW, ...FACT_OPS, ...TALK_OPS, ...GUARDS, ...MERGE, ...PEOPLE, ...HANDLE, ...TEAM, DECIDE];
export const OPS = new Map(ALL.map((o) => [o.name, o]));

/** Plain descriptions of every action, for command line help and tool lists. */
export const catalog = () => ALL.map((o) => ({
  name: o.name, title: o.title, write: o.write, core: !!o.core, person: !!o.person || o.name === "approval.decide", typed: o.typed ?? [], usage: usage(o), input: inputSchema(o),
}));

const unknown = (name: string) => fail(404, "unknown_action", `There is no action ${name}.`, { near: ALL.filter((o) => o.name.split(".")[0] === name.split(".")[0]).map((o) => o.name) });

export async function runRead(ctx: QueryCtx, c: Caller, name: string, raw: unknown): Promise<Outcome> {
  const op = OPS.get(name);
  if (!op) return unknown(name);
  if (op.write) return fail(405, "is_write", `${name} changes something. Send it as an action.`);
  const checked = checkArgs(op, raw);
  return "ok" in checked ? checked : op.run(ctx, c, checked.args);
}

/** A person did it themselves: the same request from an agent has its answer. */
async function settleAsked(ctx: MutationCtx, c: Caller, op: Op, args: Record<string, unknown>) {
  const key = (a: Record<string, unknown>) => JSON.stringify((op.typed ?? Object.keys(op.args)).map((k) => a[k]));
  const open = await ctx.db.query("approvals").withIndex("by_state", (q) => q.eq("tenant", c.tenant).eq("state", "open")).collect();
  for (const row of open.filter((r) => r.op === op.name)) {
    const asked = JSON.parse(row.argsJson) as Record<string, unknown>;
    if (!(op.settles ? await op.settles(ctx, c, asked, args) : key(asked) === key(args))) continue;
    await ctx.db.patch(row._id, { state: "agreed", decidedBy: c.login, decidedAt: c.now });
    await notify(ctx, c, row.byLogin, { kind: "decided", evenSelf: true, link: row.link, text: `${c.login} agreed: ${row.text}` });
  }
}

/** Thrown to undo a half-done action; its message is the answer the caller gets. */
export class Refused extends Error {
  constructor(readonly outcome: Outcome) { super("refused"); }
}

/** What an agent may still say about work that has moved on: that it stopped, and that it would like it back. */
const LATE = new Set(["item.stopped", "item.request", "work.keep", "work.end", "work.take"]);
/** One place refuses what an earlier run still sends, whichever action it uses and whatever name it signs with. */
async function staleClaim(ctx: MutationCtx, c: Caller, name: string, a: Record<string, unknown>): Promise<Outcome | null> {
  if (!/^(item|file|change|guard|branch|request|merge)\./.test(name)) return null;
  const r = a.request ? await ctx.db.query("coord_requests").withIndex("by_requestId", (q) => q.eq("tenant", c.tenant).eq("requestId", a.request as string)).first() : null;
  // It may still confirm that it stopped, and take back what it asked for itself.
  const about = r ? (r.kind === (name === "request.answer" ? "stop" : "hand_over") ? [] : [r.itemId, r.otherItemId]) : [a.id, a.item, a.into];
  if (!about.includes(c.claim!.item)) return null;
  const item = await getItem(ctx, c.tenant, c.claim!.item);
  if (!item || !isStale(item, c)) return null;
  return fail(409, "moved_on", `“${item.title}” has moved on since you started. Stop here, push what you have to your own branch, and say so with item.stopped.`, { owner: item.ownerLogin, do: `item.stopped ${item.itemId}` });
}

/** One run is one agent, whatever name a part of it signs with. So it cannot review its own work under another name either. */
async function asRun(ctx: MutationCtx, c: Caller): Promise<Caller> {
  const item = c.claim && !c.person ? await getItem(ctx, c.tenant, c.claim.item) : null, run = item && runOf(item);
  return run && isRun(run, item, c) ? { ...c, actor: run.actor } : c;
}

export async function runWrite(ctx: MutationCtx, c: Caller, name: string, raw: unknown, key?: string): Promise<Outcome> {
  const op = OPS.get(name);
  if (!op) return unknown(name);
  if (!op.write) return fail(405, "is_read", `${name} only reads. Ask for it as a read.`);
  const checked = checkArgs(op, raw);
  if ("ok" in checked) return checked;
  if (op.anew) key = undefined;
  const argsHash = await sha256Hex(JSON.stringify([name, Object.entries(checked.args).sort(([x], [y]) => (x < y ? -1 : 1))]));
  if (key) {
    if (key.length > 120) return fail(400, "bad_key", "The retry key is longer than 120 characters.");
    const prior = await ctx.db.query("op_receipts").withIndex("by_key", (q) => q.eq("tenant", c.tenant).eq("actor", c.actor).eq("key", key)).first();
    if (prior && prior.argsHash !== argsHash) return fail(409, "key_reused", "That retry key was used for a different action.");
    if (prior) return { ...(JSON.parse(prior.resultJson) as Outcome), repeated: true } as Outcome;
  }
  // After the receipt: a repeated call that worked the first time still gets its answer.
  const stale = c.claim && !LATE.has(name) ? await staleClaim(ctx, c, name, checked.args) : null;
  if (stale) return stale;
  c = await asRun(ctx, c);
  const run = () => op.run(ctx, c, checked.args);
  const result = op.person && !c.person ? await askForApproval(ctx, c, op, checked.args) : checked.args.follows !== undefined ? await following(ctx, c, checked.args, run) : await run();
  // A refusal can come after a first write. Undo everything, then say why.
  if (!result.ok) throw new Refused(result);
  if (op.person && c.person) await settleAsked(ctx, c, op, checked.args);
  if (key) await ctx.db.insert("op_receipts", { tenant: c.tenant, actor: c.actor, key, op: name, argsHash, resultJson: JSON.stringify(result), at: c.now });
  return result;
}
