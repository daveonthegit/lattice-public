// Work that starts without its person, changes hands while agents come and go,
// and never has two owners. Names, projects and repositories are made up.
import { describe, expect, it } from "vitest";
import { internal } from "../convex/_generated/api";
import { HOLD_MS, MAX_TRIES } from "../convex/lib/claims";
import { agent, team, type Hand, type Reply } from "./team";

const MIN = 60_000, HOUR = 60 * MIN;
const t0 = Date.now();
type X = Awaited<ReturnType<typeof team>>;

/** An agent as its watcher runs it: it keeps the claim it was given and sends it with everything. */
function runner(x: X, hand: Hand, name: string, projects?: string[]) {
  let claim: { item: string; n: number } | undefined;
  const send = (op: string, args: Record<string, unknown> = {}, now = t0, key?: string): Promise<Reply> =>
    x.t.mutation(internal.ops.actAs, { tenant: "acme", login: hand.login, actor: hand.actor, op, args, now, ...(claim ? { claim } : {}), ...(key ? { key } : {}) })
      .catch((e: any) => { if (!e.data) throw e; return (typeof e.data === "string" ? JSON.parse(e.data) : e.data) as Reply; });
  return {
    take: async (now = t0, key?: string) => {
      const kept = claim; claim = undefined;
      const r = await send("work.take", { runner: name, ...(projects ? { projects } : {}) }, now, key);
      claim = r.id ? { item: r.id as string, n: r.claim as number } : kept;
      return r;
    },
    keep: (now: number) => send("work.keep", { id: claim!.item, claim: claim!.n, runner: name }, now),
    end: (now = t0, note?: string) => send("work.end", { id: claim!.item, claim: claim!.n, runner: name, ...(note ? { note } : {}) }, now),
    act: send,
    get claim() { return claim; },
  };
}
const item = async (x: X, id: string) => (await x.alex.read("item.show", { id })) as Reply & { item: any; attempts: any[]; requests: any[]; history: any[] };
const row = (x: X, id: string) => x.t.run(async (ctx) => (await ctx.db.query("work_items").collect()).find((i) => i.itemId === id)!);
const sweep = (x: X, now: number) => x.t.mutation(internal.ops.sweep, { now });

describe("an agent that is there starts work by itself", () => {
  it("takes what was given to its person first, with the request word for word and nothing it may not do", async () => {
    const x = await team(), codex = runner(x, x.jordanAgent, "studio-codex");
    await x.add("Free work at the top");
    const id = await x.add("Keep articles offline", { brief: "On the Shelf:\n- Articles open with no signal\n- “Saved” shows how many" });
    await x.alex.act("item.give", { id, to: "jordan-demo" });
    const got = await codex.take();
    expect(got).toMatchObject({ ok: true, id, again: false, item: { title: "Keep articles offline", owner: "jordan-demo", agent: "codex", run: { alive: true } } });
    expect(got.item.brief).toBe("On the Shelf:\n- Articles open with no signal\n- “Saved” shows how many");
    expect(got.parts).toHaveLength(2);
    expect(got.limits).toMatch(/gives you no access.*Do not merge, release, deploy/);
    expect((await item(x, id)).item).toMatchObject({ state: "in_progress", presence: "reporting" });
  });

  it("gives one assignment to one of many that ask in the same moment", async () => {
    const x = await team(), ids = [await x.add("One"), await x.add("Two")];
    const hands = [x.alexAgent, x.jordanAgent, x.samAgent, x.jordanAgent, x.alexAgent].map((h, n) => runner(x, h, `machine-${n}`));
    const got = await Promise.all(hands.map((h) => h.take()));
    expect(got.filter((r) => r.id).map((r) => r.id).sort()).toEqual([...ids].sort());
    expect(got.filter((r) => r.ok && r.id === null)).toHaveLength(3);
  });

  it("gives the first answer again when the same question is sent twice", async () => {
    const x = await team(), codex = runner(x, x.jordanAgent, "studio-codex");
    await x.add("One"); await x.add("Two");
    const a = await codex.take(t0, "take-1"), b = await codex.take(t0 + 1000, "take-1");
    expect(b).toMatchObject({ id: a.id, claim: a.claim, repeated: true });
    expect((await row(x, a.id as string)).tries).toBe(1);
  });

  it("leaves what is not ready, waits, is paused, is somebody’s own or may not be changed", async () => {
    const x = await team(), codex = runner(x, x.jordanAgent, "studio-codex");
    const first = await x.add("Blocked by an answer"), after = await x.add("Comes later", { after: [first] });
    await x.alexAgent.act("ask.send", { to: "jordan-demo", text: "Which size of picture do we keep?", item: first });
    const own = await x.add("Write the launch note"); await x.alex.act("item.byhand", { id: own });
    const closed = await x.add("Change the service", { repo: "sync-service" });
    await x.t.run((ctx) => ctx.db.insert("repo_access", { tenant: "acme", repo: "sync-service", login: "jordan-demo", level: "read", checkedAt: t0 }));
    await x.alex.act("project.add", { id: "later", name: "Later" });
    const paused = (await x.alex.act("item.add", { project: "later", title: "Another project" })).id as string;
    await x.t.run(async (ctx) => { const p = (await ctx.db.query("projects").collect()).find((q) => q.projectId === "later")!; await ctx.db.patch(p._id, { status: "paused" }); });
    const got = await codex.take();
    expect(got).toMatchObject({ ok: true, id: null });
    expect(Object.fromEntries(got.passed.map((p: any) => [p.id, p.why]))).toEqual({
      [first]: "waits for an answer", [after]: "waits for “Blocked by an answer”", [closed]: "jordan-demo may not change sync-service", [paused]: "its project is paused",
    });
    expect(got.passed.some((p: any) => p.id === own)).toBe(false);
  });

  it("starts nothing when the team switched it off, and only what was given when free work is off", async () => {
    const x = await team(), codex = runner(x, x.jordanAgent, "studio-codex"), id = await x.add("One");
    await x.alex.act("auto.set", { key: "pickup", on: false });
    expect(await codex.take()).toMatchObject({ ok: true, id: null, off: true });
    await x.alex.act("auto.set", { key: "pickup", on: true }); await x.alex.act("auto.set", { key: "next", on: false });
    expect(await codex.take()).toMatchObject({ ok: true, id: null });
    await x.alex.act("item.give", { id, to: "jordan-demo" });
    expect(await codex.take()).toMatchObject({ id });
  });

  it("says who will start it, and never that someone did who is away", async () => {
    const x = await team(), codex = runner(x, x.jordanAgent, "studio-codex"), one = await x.add("One");
    expect((await item(x, one)).item.start).toEqual({ how: "nobody" });
    await x.alex.act("item.byhand", { id: one });
    await codex.take(t0 - 3 * HOUR);
    const id = await x.add("Two"), given = await x.alex.act("item.give", { id, to: "jordan-demo" });
    expect(given.say).toMatch(/It waits for jordan-demo’s codex, last seen 3 hours ago, which starts it when it is back\./);
    expect((await item(x, id)).item).toMatchObject({ state: "ready", presence: "none", start: { how: "waiting", login: "jordan-demo", agent: "codex" } });
    expect(await x.alex.read("agent.list")).toMatchObject({ there: 0, agents: [{ login: "jordan-demo", agent: "codex", there: false }] });
    // Back again: it starts without anyone doing anything.
    expect(await codex.take(Date.now())).toMatchObject({ id });
    expect(await x.alex.read("agent.list")).toMatchObject({ there: 1, agents: [{ there: true, busy: true, on: { id } }] });
    expect((await x.alex.read("agent.list")).agents[0].runner).toBeUndefined();
  });
});

describe("one run has the work", () => {
  it("refuses the same name on another machine, until that person moves it on purpose", async () => {
    const x = await team(), codex = runner(x, x.jordanAgent, "studio-codex"), id = await x.add("One");
    await codex.take();
    const other = await agent(x.t, "jordan-demo", "codex");
    for (const [op, args] of [["item.report", { text: "Mine" }], ["item.done", { summary: "Mine" }], ["item.plan", { paths: ["src/a.ts"] }], ["item.start", {}]] as const)
      expect(await other.act(op, { id, ...args }, { now: t0 })).toMatchObject({ ok: false, status: 409, error: op === "item.start" ? "already_claimed" : "running_elsewhere" });
    expect(await other.act("item.next", {}, { now: t0 })).toMatchObject({ ok: true, id: null });
    expect(await other.act("item.takeover", { id }, { now: t0 })).toMatchObject({ ok: true });
    expect(await codex.act("item.report", { id, text: "Still me" })).toMatchObject({ ok: false, error: "moved_on" });
    expect(await codex.keep(t0 + MIN)).toMatchObject({ ok: false, error: "moved_on" });
    expect((await row(x, id)).progress!.text).not.toBe("Still me");
  });

  it("closes the older doors too", async () => {
    const x = await team(), codex = runner(x, x.jordanAgent, "studio-codex"), id = await x.add("One");
    await codex.take();
    const base = { tenant: "acme", login: "jordan-demo", actor: "jordan-demo/codex", itemId: id, now: t0 }, p = internal.projects;
    expect(await x.t.mutation(p.claimItem, base)).toMatchObject({ ok: false, error: "still_working" });
    expect(await x.t.mutation(p.releaseItem, base)).toMatchObject({ ok: false, error: "still_working" });
    expect(await x.t.mutation(p.handoffItem, { ...base, note: "Over to you", to: "sam" })).toMatchObject({ ok: false, error: "still_working" });
    expect(await x.t.mutation(p.changeItem, { ...base, state: "done" })).toMatchObject({ ok: false, error: "still_working" });
    expect(await x.t.mutation(p.claimItem, { ...base, login: "sam", actor: "sam/gemini", force: true, expectedVersion: codex.claim!.n })).toMatchObject({ ok: false, error: "still_working" });
    await x.alex.act("item.takeover", { id });
    expect(await x.t.mutation(p.changeItem, { ...base, title: "Another name", claim: codex.claim })).toMatchObject({ ok: false, error: "moved_on" });
    // Its push no longer moves the assignment either.
    await x.t.mutation(internal.intents.touchIntent, { actor: base.actor, login: base.login, tenant: "acme", repo: "reader-app", branch: "x", files: ["src/late.ts"], claim: codex.claim, now: t0 });
    expect((await row(x, id)).ownerLogin).toBe("alex-demo");
  });

  it("refuses late answers, folds and links from a run that was replaced", async () => {
    const x = await team(), first = runner(x, x.jordanAgent, "studio-codex"), id = await x.add("One");
    expect(await first.take()).toMatchObject({ id });
    const other = await x.add("Two"); await first.act("item.plan", { id, paths: ["src/app.ts"] }); await first.act("item.report", { id, text: "Half", files: ["src/app.ts"] });
    await x.alexAgent.act("item.start", { id: other, paths: ["src/app.ts"] });
    const asked = await x.alexAgent.act("file.settle", { id: other, path: "src/app.ts", how: "first" });
    expect(asked).toMatchObject({ request: expect.any(String) });
    const mine = await first.act("item.request", { id: other, why: "I know it" });
    expect(mine.ok).toBe(true);
    const branch = await x.t.run((ctx) => ctx.db.insert("gh_activity", { tenant: "acme", repo: "reader-app", branch: "late", author: "jordan-demo", firstSeenAt: t0 }));
    // Its watcher restarts, so a second run has the work under a new number.
    const late = first.claim!, second = runner(x, x.jordanAgent, "studio-codex");
    expect(await second.take(t0 + MIN)).toMatchObject({ id, again: true });
    const files = () => x.t.run(async (ctx) => (await ctx.db.query("item_files").collect()).map((f) => [f.itemId, f.path, f.state]));
    const before = await files(), send = (op: string, args: Record<string, unknown>) => x.t.mutation(internal.ops.actAs, { tenant: "acme", login: "jordan-demo", actor: "jordan-demo/codex", op, args, now: t0 + 2 * MIN, claim: late });
    for (const [op, args] of [["request.answer", { request: asked.request, answer: "done" }], ["request.answer", { request: asked.request, answer: "cannot", note: "No" }], ["item.merge", { id: other, into: id }], ["branch.match", { id: branch, item: id }]] as const)
      expect(await send(op, args).catch((e: any) => (typeof e.data === "string" ? JSON.parse(e.data) : e.data))).toMatchObject({ ok: false, status: 409, error: "moved_on" });
    expect(await files()).toEqual(before);
    expect((await row(x, id)).branch).toBeUndefined();
    expect((await item(x, id)).requests.find((r: any) => r.id === asked.request).state).toBe("open");
    // The run that has it answers, and what a run asked of others stays its own to take back.
    expect(await second.act("request.answer", { request: asked.request, answer: "done" }, t0 + 3 * MIN)).toMatchObject({ ok: true });
    const again = await send("item.request", { id, why: "I was not done" });
    for (const request of [mine.request, again.request]) expect(await send("request.withdraw", { request })).toMatchObject({ ok: true, state: "withdrawn" });
  });

  it("counts one run as one agent, whatever name a part of it signs with", async () => {
    const x = await team(), codex = runner(x, x.jordanAgent, "studio-codex"), id = await x.add("One"), sha = "a".repeat(40);
    await codex.take();
    const helper = (op: string, args: object) => x.t.mutation(internal.ops.actAs, { tenant: "acme", login: "jordan-demo", actor: "jordan-demo/reviewer", op, args, now: t0, claim: codex.claim }).catch((e: any) => (typeof e.data === "string" ? JSON.parse(e.data) : e.data));
    expect(await helper("item.report", { id, text: "Pages work", commit: sha })).toMatchObject({ ok: true });
    expect((await row(x, id)).head).toMatchObject({ sha, by: "jordan-demo/codex" });
    await helper("change.report", { repo: "reader-app", sha, base: "b".repeat(40), item: id, risk: "normal", rows: [] });
    expect(await helper("change.review", { repo: "reader-app", sha, verdict: "pass", note: "Read it all" })).toMatchObject({ ok: false, error: "not_independent" });
  });
});

describe("an agent that disappears", () => {
  it("keeps the work for half an hour, then another carries on from the same place", async () => {
    const x = await team(), codex = runner(x, x.jordanAgent, "studio-codex"), claude = runner(x, x.alexAgent, "desk-claude");
    const id = await x.add("Keep articles offline", { brief: "- Articles open with no signal\n- The number of saved ones shows" });
    await codex.take();
    const sha = "c".repeat(40);
    await codex.act("item.report", { id, text: "Articles open with no signal", next: "Show the number", branch: "work/offline", commit: sha, files: ["src/store.ts"], evidence: [{ part: 1, where: "Articles open with no signal", shows: "Opened ten in flight mode" }] });
    expect(await claude.take(t0 + HOLD_MS - MIN)).toMatchObject({ id: null });
    const got = await claude.take(t0 + HOLD_MS + MIN);
    expect(got).toMatchObject({ ok: true, id, branch: "work/offline-claude", say: expect.stringContaining("jordan-demo’s codex had it; it stopped checking in 31 minutes ago") });
    // Everything goes along: what works, the commit, the evidence with its version, and who tried before.
    expect(got.resume).toMatchObject({ head: { sha, branch: "work/offline" }, attempts: [{ by: "jordan-demo/codex", how: "quiet", branch: "work/offline", sha, last: "Articles open with no signal", next: "alex-demo/claude" }], lastProgress: { text: "Articles open with no signal" } });
    expect(got.resume.verify.join(" ")).toMatch(/last commit on work\/offline.*at least ccccccc.*Check again every part that your changes touch/);
    expect(got.parts.map((p: any) => [p.state, p.evidence?.sha])).toEqual([["shown", sha], ["missing", undefined]]);
    const { item: now, requests } = await item(x, id);
    expect(now).toMatchObject({ owner: "alex-demo", agent: "claude", nextStep: "Show the number", earlier: { actor: "jordan-demo/codex", stopped: false, alone: true } });
    // The agent finds out when it checks in, so its person is told and has nothing to do.
    expect(requests).toEqual([]); expect((await x.jordan.read("inbox.list")).notices.map((n: any) => [n.kind, n.needsYou ?? false, n.text])).toContainEqual(["taken", false, expect.stringContaining("Yours stops when it checks in next")]);
  });

  it("carries on when it is back and nobody took the work, and stops when someone did", async () => {
    const x = await team(), codex = runner(x, x.jordanAgent, "studio-codex"), claude = runner(x, x.alexAgent, "desk-claude");
    const id = await x.add("One"); await codex.take();
    expect(await sweep(x, t0 + 2 * HOUR)).toMatchObject({ quiet: 1 }); expect(await sweep(x, t0 + 2 * HOUR + MIN)).toMatchObject({ quiet: 0 });
    expect(await codex.keep(t0 + 3 * HOUR)).toMatchObject({ ok: true, back: true });
    expect(await codex.act("item.report", { id, text: "Went on after the train" }, t0 + 3 * HOUR)).toMatchObject({ ok: true });
    expect(await claude.take(t0 + 3 * HOUR + MIN)).toMatchObject({ id: null });
    expect(await claude.take(t0 + 4 * HOUR)).toMatchObject({ id });
    for (const r of [await codex.keep(t0 + 5 * HOUR), await codex.act("item.report", { id, text: "Late" }, t0 + 5 * HOUR), await codex.act("item.done", { id, summary: "Late" }, t0 + 5 * HOUR), await codex.end(t0 + 5 * HOUR)])
      expect(r).toMatchObject({ ok: false, status: 409, error: "moved_on" });
    // What it had is not lost: it says where it stopped, and the new agent reads that.
    expect(await codex.act("item.stopped", { id, left: "The number is on work/one, not pushed further" }, t0 + 5 * HOUR)).toMatchObject({ ok: true });
    expect((await item(x, id)).item).toMatchObject({ owner: "alex-demo", note: { text: "The number is on work/one, not pushed further", by: "jordan-demo/codex" } });
  });

  it("lets exactly one of several carry on", async () => {
    const x = await team(), id = await x.add("One"), codex = runner(x, x.jordanAgent, "studio-codex");
    await codex.take();
    const late = t0 + HOLD_MS + MIN, others = [x.alexAgent, x.samAgent, x.alexAgent].map((h, n) => runner(x, h, `m${n}`));
    const got = await Promise.all([...others.map((o) => o.take(late)), codex.keep(late)]);
    expect(got.filter((r) => r.ok && r.id === id)).toHaveLength(1);
    expect((await item(x, id)).attempts.length).toBeLessThanOrEqual(1);
  });

  it("goes on with its own work after a restart, on the same branch, and shuts out what it was before", async () => {
    const x = await team(), codex = runner(x, x.jordanAgent, "studio-codex"), id = await x.add("One");
    await codex.take(); await codex.act("item.report", { id, text: "Half of it", branch: "work/one" });
    const before = codex.claim!, again = runner(x, x.jordanAgent, "studio-codex"), got = await again.take(t0 + MIN);
    expect(got).toMatchObject({ id, again: true, branch: "work/one" });
    expect(got.claim).toBeGreaterThan(before.n);
    expect(await codex.act("item.report", { id, text: "From the dead" }, t0 + 2 * MIN)).toMatchObject({ ok: false, error: "moved_on" });
    expect((await item(x, id)).item.progress.text).toBe("Half of it");
  });

  it("stays put when the team does not want silent work moved", async () => {
    const x = await team(), codex = runner(x, x.jordanAgent, "studio-codex"), claude = runner(x, x.alexAgent, "desk-claude");
    await x.add("One"); await codex.take(); await x.alex.act("auto.set", { key: "resume", on: false });
    expect(await claude.take(t0 + 5 * HOUR)).toMatchObject({ id: null });
  });
});

describe("a run that ends", () => {
  it("puts unfinished work back where it came from, with what it left", async () => {
    const x = await team(), codex = runner(x, x.jordanAgent, "studio-codex"), claude = runner(x, x.alexAgent, "desk-claude");
    const free = await x.add("Free"); await codex.take(); await codex.act("item.report", { id: free, text: "Half", branch: "work/free" });
    expect(await codex.end(t0 + MIN, "The build stopped with an error")).toMatchObject({ ended: "back", state: "ready" });
    expect((await item(x, free)).item).toMatchObject({ state: "ready", note: { text: "The build stopped with an error" } });
    expect((await row(x, free)).ownerLogin).toBeUndefined();
    // It said itself that it ended, so its branch is safe to go on with.
    expect(await claude.take(t0 + 2 * MIN)).toMatchObject({ id: free, branch: "work/free", resume: { attempts: [{ how: "stopped", last: "The build stopped with an error" }] } });
    const given = await x.add("Given"); await x.alex.act("item.give", { id: given, to: "jordan-demo" });
    await codex.take(t0 + 3 * MIN); await codex.end(t0 + 4 * MIN);
    expect(await row(x, given)).toMatchObject({ ownerLogin: "jordan-demo", state: "ready" });
  });

  it("asks a person after three runs that led nowhere, and starts again only when told", async () => {
    const x = await team(), codex = runner(x, x.jordanAgent, "studio-codex"), id = await x.add("One");
    for (let n = 1; n <= MAX_TRIES; n++) { expect(await codex.take(t0 + n * MIN)).toMatchObject({ id }); expect(await codex.end(t0 + n * MIN)).toMatchObject({ ended: n === MAX_TRIES ? "stuck" : "back" }); }
    expect(await codex.take(t0 + HOUR)).toMatchObject({ id: null });
    expect((await item(x, id)).item).toMatchObject({ state: "blocked", blockedReason: "Agents started this 3 times and none finished it" });
    expect((await x.alex.read("inbox.list")).notices.some((n: any) => n.kind === "stuck" && n.itemId === id && n.needsYou)).toBe(true);
    await x.alex.act("item.unwait", { id });
    expect(await codex.take(t0 + 2 * HOUR)).toMatchObject({ id });
  });

  it("lets a person out of stuck work every way they can take it, and never hides the choice", async () => {
    const x = await team(), stuck = async (title: string) => {
      const id = await x.add(title), codex = runner(x, x.jordanAgent, `studio-${title}`);
      for (let n = 0; n < MAX_TRIES; n++) { expect(await codex.take()).toMatchObject({ id }); await codex.end(); }
      expect(await row(x, id)).toMatchObject({ state: "blocked", tries: MAX_TRIES });
      return { id, codex };
    };
    // By hand: it is under way at once, and an agent may have it again afterwards.
    const hand = await stuck("Hand");
    await x.alex.act("item.byhand", { id: hand.id });
    let now = await row(x, hand.id);
    expect([now.state, now.blockedReason, now.byHand]).toEqual(["in_progress", undefined, true]);
    await x.alex.act("item.byhand", { id: hand.id, off: true });
    await x.alex.act("item.release", { id: hand.id });
    expect(await hand.codex.take()).toMatchObject({ id: hand.id });
    // Only another owner: nothing is decided yet, so the new one is asked.
    const given = await stuck("Given");
    expect((await x.alex.act("item.give", { id: given.id, to: "jordan-demo" })).say).toBe("Gave “Given” to jordan-demo. It stands still: Agents started this 3 times and none finished it.");
    expect((await item(x, given.id)).item).toMatchObject({ owner: "jordan-demo", state: "blocked", tries: MAX_TRIES });
    expect((await x.jordan.read("inbox.list")).yours).toMatchObject([{ id: given.id, kind: "stuck" }]);
    await x.alex.act("item.takeover", { id: given.id });
    expect(await row(x, given.id)).toMatchObject({ ownerLogin: "alex-demo", state: "blocked", tries: MAX_TRIES });
    await x.alex.act("item.offer", { id: given.id, to: "jordan-demo" }); await x.jordan.act("item.accept", { id: given.id });
    expect(await row(x, given.id)).toMatchObject({ ownerLogin: "jordan-demo", state: "blocked", tries: MAX_TRIES });
    // Whoever lets it go on has decided, whichever way: the count starts again.
    await x.jordanAgent.act("item.start", { id: given.id });
    now = await row(x, given.id);
    expect([now.state, now.blockedReason, now.tries]).toEqual(["in_progress", undefined, undefined]);
    const base = { tenant: "acme", login: "alex-demo", actor: "alex-demo/claude" }, p = internal.projects;
    const back = await stuck("Back");
    await x.alex.act("item.give", { id: back.id, to: "jordan-demo" });
    await x.jordanAgent.act("item.takeover", { id: back.id }); await x.alex.act("item.takeover", { id: back.id });
    expect(await x.alex.act("item.return", { id: back.id })).toMatchObject({ ok: true });
    expect(await row(x, back.id)).toMatchObject({ ownerActor: "jordan-demo/codex", state: "blocked", tries: MAX_TRIES });
    await x.jordanAgent.act("item.report", { id: back.id, text: "It goes on" });
    now = await row(x, back.id);
    expect([now.state, now.blockedReason, now.tries]).toEqual(["in_progress", undefined, undefined]);
    for (const [name, open] of [["Changed", (itemId: string) => x.t.mutation(p.changeItem, { ...base, itemId, state: "ready" })], ["Released", (itemId: string) => x.t.mutation(p.releaseItem, { ...base, itemId })], ["Passed on", (itemId: string) => x.t.mutation(p.handoffItem, { ...base, itemId, note: "Anyone" })]] as const) {
      const old = await stuck(name);
      if (name !== "Changed") await x.alex.act("item.give", { id: old.id, to: "me" });
      expect(await open(old.id)).toMatchObject({ ok: true });
      expect(await old.codex.take()).toMatchObject({ id: old.id });
    }
  });

  it("counts runs that disappeared as well", async () => {
    const x = await team(), id = await x.add("One");
    for (let n = 0; n < MAX_TRIES; n++) expect(await runner(x, n % 2 ? x.alexAgent : x.jordanAgent, `m${n}`).take(t0 + n * HOUR)).toMatchObject({ id });
    expect(await runner(x, x.samAgent, "last").take(t0 + 9 * HOUR)).toMatchObject({ id: null });
    expect((await item(x, id)).item.state).toBe("blocked");
  });

  it("rests while others review, and comes back when there is something to do", async () => {
    const x = await team(), codex = runner(x, x.jordanAgent, "studio-codex"), url = "https://github.com/example-org/reader-app/pull/7", id = await x.add("One");
    await codex.take(); await codex.act("item.report", { id, text: "Ready to look at", branch: "work/one", pr: url });
    expect(await codex.end(t0 + MIN)).toMatchObject({ ended: "rests", state: "in_review" });
    expect(await codex.take(t0 + 2 * MIN)).toMatchObject({ id: null });
    await x.t.run((ctx) => ctx.db.insert("pull_requests", { tenant: "acme", repo: "reader-app", number: 7, url, title: "One", author: "jordan-demo", branch: "work/one", headSha: "d".repeat(40), state: "open", itemId: id, reviews: [{ by: "alex-demo", sha: "d".repeat(40), state: "changes_requested", at: t0 }], checks: [], openedAt: t0, updatedAt: t0 }));
    expect(await codex.take(t0 + 3 * MIN)).toMatchObject({ id, branch: "work/one", say: "“One” needs you again.", item: { state: "in_progress" } });
  });
});

describe("handing work over", () => {
  it("asks an agent that is at work, which gives it up with its branch and says what is left", async () => {
    const x = await team(), codex = runner(x, x.jordanAgent, "studio-codex"), claude = runner(x, x.alexAgent, "desk-claude"), id = await x.add("One");
    await codex.take(); await codex.act("item.report", { id, text: "Half", branch: "work/one" });
    for (const [op, args] of [["item.takeover", {}], ["item.release", {}], ["item.offer", { to: "sam" }], ["item.drop", { why: "Not needed" }]] as const)
      expect(await x.alexAgent.act(op, { id, ...args }, { now: t0 + MIN })).toMatchObject({ ok: false, error: "still_working", choices: [expect.stringContaining("item.request"), expect.stringContaining("item.join"), expect.stringContaining("item.split")] });
    const asked = await x.alexAgent.act("item.request", { id, why: "I know the store well" }, { now: t0 + MIN });
    expect(await x.alexAgent.act("item.request", { id, why: "Again" }, { now: t0 + 2 * MIN })).toMatchObject({ request: asked.request });
    expect(await codex.keep(t0 + 2 * MIN)).toMatchObject({ requests: [{ id: asked.request, kind: "hand_over", from: "alex-demo" }] });
    expect(await codex.act("item.report", { id, text: "Three quarters" }, t0 + 3 * MIN)).toMatchObject({ wanted: [{ id: asked.request }], say: expect.stringContaining("I know the store well") });
    // Another agent of the same person cannot give away what this run is doing.
    expect(await x.jordanAgent.act("request.answer", { request: asked.request, answer: "done" }, { now: t0 + 3 * MIN })).toMatchObject({ ok: false, error: "running_elsewhere" });
    expect(await codex.act("request.answer", { request: asked.request, answer: "done", note: "Only the number is left" }, t0 + 4 * MIN)).toMatchObject({ ok: true });
    expect((await item(x, id)).item).toMatchObject({ owner: "jordan-demo", offer: { to: "alex-demo" } });
    await codex.end(t0 + 5 * MIN);
    const got = await claude.take(t0 + 6 * MIN);
    expect(got).toMatchObject({ id, branch: "work/one", item: { owner: "alex-demo", note: { text: "Only the number is left" } }, resume: { attempts: [{ by: "jordan-demo/codex", how: "handed", next: "alex-demo/claude" }] } });
    // It ended in good order, so nobody is asked to stop.
    expect((await item(x, id)).requests.filter((r: any) => r.kind === "stop")).toEqual([]);
    expect(await codex.act("item.report", { id, text: "Late" }, t0 + 7 * MIN)).toMatchObject({ ok: false, error: "moved_on" });
  });

  it("lets a person release or drop running work without having to confirm that the agent stopped", async () => {
    const x = await team();
    for (const [op, args, error] of [["item.release", {}, "moved_on"], ["item.drop", { why: "Not needed" }, "already_closed"]] as const) {
      const codex = runner(x, x.jordanAgent, `studio-${op}`), id = await x.add(`Try ${op}`);
      expect(await codex.take()).toMatchObject({ id });
      expect(await x.alex.act(op, { id, ...args }, { now: t0 + MIN })).toMatchObject({ ok: true });
      expect((await item(x, id)).requests).toEqual([]);
      expect(await codex.keep(t0 + 2 * MIN)).toMatchObject({ ok: false, error });
      expect(await codex.act("item.report", { id, text: "Late" }, t0 + 3 * MIN)).toMatchObject({ ok: false });
      expect((await row(x, id)).progress?.text).not.toBe("Late");
      if (op === "item.release") { expect((await row(x, id)).earlier).toMatchObject({ actor: "jordan-demo/codex", alone: true }); await x.alex.act("item.byhand", { id }); }
    }
  });

  it("forgets that a person did it by hand once an older command moves it on", async () => {
    const x = await team(), id = await x.add("One"), p = internal.projects;
    await x.alex.act("item.byhand", { id });
    expect(await x.t.mutation(p.releaseItem, { tenant: "acme", login: "alex-demo", actor: "alex-demo/claude", itemId: id })).toMatchObject({ ok: true });
    expect((await row(x, id)).byHand).toBeUndefined();
  });

  it("may be refused with a reason, and counts no answer in time as a yes", async () => {
    const x = await team(), codex = runner(x, x.jordanAgent, "studio-codex"), id = await x.add("One");
    await codex.take();
    const { request } = await x.alexAgent.act("item.request", { id, why: "It is urgent" }, { now: t0 });
    expect(await codex.act("request.answer", { request, answer: "cannot", note: "Done in ten minutes" }, t0 + MIN)).toMatchObject({ ok: true });
    await codex.keep(t0 + 20 * MIN); await codex.keep(t0 + 40 * MIN);
    expect(await x.alexAgent.act("item.takeover", { id }, { now: t0 + 41 * MIN })).toMatchObject({ ok: false, error: "still_working" });
    await x.alexAgent.act("item.request", { id, why: "Now it is" }, { now: t0 + 41 * MIN }); await codex.keep(t0 + 60 * MIN);
    expect(await x.alexAgent.act("item.takeover", { id }, { now: t0 + 70 * MIN })).toMatchObject({ ok: false, error: "still_working", request: expect.any(String) });
    expect(await x.alexAgent.act("item.takeover", { id, why: "No answer" }, { now: t0 + 72 * MIN })).toMatchObject({ ok: true });
  });

  it("never holds up a person, and tells the agent to stop", async () => {
    const x = await team(), codex = runner(x, x.jordanAgent, "studio-codex"), id = await x.add("One");
    await codex.take(); await codex.act("item.report", { id, text: "Half", branch: "work/one" });
    expect(await x.alex.act("item.takeover", { id, why: "I need it today" })).toMatchObject({ ok: true });
    expect((await item(x, id)).attempts).toMatchObject([{ by: "jordan-demo/codex", how: "moved", why: "I need it today", next: "alex-demo/web" }]);
    expect(await codex.keep(t0 + MIN)).toMatchObject({ error: "moved_on" });
    // Given back, that person's agent starts it again by itself.
    await x.alex.act("item.return", { id });
    expect(await codex.take(Date.now() + MIN)).toMatchObject({ id, branch: "work/one" });
  });

  it("is given to a teammate whose agent takes it up when it is there", async () => {
    const x = await team(), codex = runner(x, x.jordanAgent, "studio-codex"), id = await x.add("One");
    await x.alexAgent.act("item.start", { id, branch: "work/one" });
    await x.alex.act("item.offer", { id, to: "jordan-demo", note: "The tests are missing" });
    expect(await codex.take(Date.now())).toMatchObject({ id, branch: "work/one-codex", item: { owner: "jordan-demo", note: { text: "The tests are missing" } } });
  });

  it("gives no access that was not there, and keeps closed work closed", async () => {
    const x = await team(), codex = runner(x, x.jordanAgent, "studio-codex"), gemini = runner(x, x.samAgent, "sam-gemini"), id = await x.add("One");
    const level = (login: string, l: "none" | "read" | "write", at = t0) => x.t.run(async (ctx) => { for (const r of await ctx.db.query("repo_access").collect()) if (r.login === login) await ctx.db.delete(r._id); await ctx.db.insert("repo_access", { tenant: "acme", repo: "reader-app", login, level: l, checkedAt: at }); });
    await level("sam", "none"); await codex.take();
    const late = t0 + HOUR;
    expect(await gemini.take(late)).toMatchObject({ id: null, passed: [] });
    expect(await x.samAgent.act("item.takeover", { id }, { now: late })).toMatchObject({ ok: false, status: 404 });
    expect((await x.samAgent.read("agent.list")).agents.find((a: any) => a.login === "jordan-demo").on).toBeUndefined();
    await level("sam", "read", late);
    expect(await gemini.take(late)).toMatchObject({ id: null, passed: [{ id, why: "sam may not change reader-app" }] });
    // Access that ends while an agent works ends its work.
    await level("jordan-demo", "read", late); expect(await codex.keep(late)).toMatchObject({ ok: false, error: "no_access" });
    await level("jordan-demo", "none", late); expect(await codex.keep(late)).toMatchObject({ ok: false, status: 404 });
  });

  it("does not let anyone who did a part review the whole", async () => {
    const x = await team(), codex = runner(x, x.jordanAgent, "studio-codex"), claude = runner(x, x.alexAgent, "desk-claude"), gemini = runner(x, x.samAgent, "sam-gemini"), id = await x.add("One"), sha = "e".repeat(40);
    await codex.take(); await gemini.take(t0 + HOUR); await claude.take(t0 + 2 * HOUR);
    await claude.act("change.report", { repo: "reader-app", sha, base: "f".repeat(40), item: id, risk: "normal", rows: [] }, t0 + 2 * HOUR);
    expect((await item(x, id)).attempts.map((a: any) => a.by)).toEqual(["sam/gemini", "jordan-demo/codex"]);
    expect(await x.jordanAgent.act("change.review", { repo: "reader-app", sha, verdict: "pass", note: "Read it all" }, { now: t0 + 2 * HOUR })).toMatchObject({ ok: false, error: "not_independent" });
    expect(await (await agent(x.t, "jordan-demo", "claude")).act("change.review", { repo: "reader-app", sha, verdict: "pass", note: "Read it all" }, { now: t0 + 2 * HOUR })).toMatchObject({ ok: true });
  });
});
