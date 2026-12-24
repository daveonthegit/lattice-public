import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { api, internal } from "../convex/_generated/api";
import { hmacSha256Hex } from "../convex/lib/github";
import { ALL } from "../convex/lib/ops";
import { createAuthedUser, createTestBackend } from "./helpers";
import { agent, person, team } from "./team";
import { briefly } from "../convex/lib/ops/brief";
import { pressing } from "../convex/lib/ops/roadmap";

const HOUR = 3_600_000;

describe("one action list for people and agents", () => {
  it("lets an agent do everything a person can, except the decisions kept for people", () => {
    expect(ALL.filter((o) => o.person || o.name === "approval.decide").map((o) => o.name).sort()).toEqual([
      "approval.decide", "ask.clear", "auto.set", "guard.decide", "guard.level", "guard.set", "know.check", "merge.allow", "merge.rules",
    ]);
    expect(new Set(ALL.map((o) => o.name)).size).toBe(ALL.length);
  });

  it("answers over HTTP with the same rules, and refuses without a token", async () => {
    const t = createTestBackend();
    expect((await t.fetch("/api/act", { method: "POST", body: "{}" })).status).toBe(401);
    const { headers } = await createAuthedUser(t, "alex-demo", "claude", "acme");
    const post = (path: string, body: unknown) => t.fetch(path, { method: "POST", headers, body: JSON.stringify(body) });
    const ops = await (await t.fetch("/api/ops", { headers })).json();
    expect(ops.ops.find((o: any) => o.name === "item.move").usage).toBe("lattice item move <id> <to> [--why …]");
    await post("/api/act", { op: "project.add", args: { id: "reader", name: "Reader" } });
    const added = await post("/api/act", { op: "item.add", args: { project: "reader", title: "Show saved articles" } });
    expect(added.status).toBe(200);
    expect((await (await post("/api/read", { op: "stack.list" })).json()).items).toHaveLength(1);
    // A command line asks for the short answer; nothing of the record is lost or renamed.
    const { id } = await (await post("/api/read", { op: "stack.list" })).json().then((r: any) => r.items[0]);
    const short = async (op: string, args = {}) => (await post("/api/read", { op, args, brief: true })).json();
    const listed = await short("stack.list");
    expect(listed).toMatchObject({ say: "1 assignment, most important first. 1 free, 0 need a person.", brief: [`#1 ${id} · Show saved articles · [ready, free] · Any agent can take it`] });
    expect(listed.items).toHaveLength(1);
    expect((await short("item.show", { id })).say).toBe("#1 “Show saved articles” is ready, and free to take.");
    expect(await short("project.roadmap", { project: "reader" })).toMatchObject({ say: "“Reader”: 0 of 1 done, 0 proved by a merge, 0 held up.", brief: [expect.stringContaining("Show saved articles")] });
    expect((await short("project.list")).brief).toEqual(["reader · Reader · 0 of 1 done"]);
    expect((await short("inbox.list")).say).toMatch(/^Nothing waits for your answer/);
    expect((await (await post("/api/read", { op: "stack.list" })).json()).brief).toBeUndefined();
    expect((await short("item.show", { id: "nope" })).error).toBe("not_found");
    const refused = await post("/api/act", { op: "item.add", args: { project: "nope", title: "x y" } });
    expect([refused.status, (await refused.json()).error]).toEqual([404, "project_not_found"]);
    expect((await post("/api/act", { op: "item.fly" })).status).toBe(404);
    expect((await post("/api/read", { op: "item.add", args: {} })).status).toBe(405);
    expect((await (await post("/api/act", { op: "item.add", args: { project: "reader", titel: "x" } })).json()).say).toContain('no argument "titel"');
  });

  it("refuses a signed-out page and keeps organizations apart", async () => {
    const { t, add } = await team();
    const id = await add("Show saved articles");
    expect(await t.query(api.ops.read, { session: "lws_nothing_like_a_session", op: "stack.list" })).toMatchObject({ ok: false, status: 401 });
    const other = await agent(t, "alex-demo", "claude", "beta-org");
    expect(await other.read("item.show", { id })).toMatchObject({ ok: false, status: 404 });
    expect(await other.act("item.takeover", { id })).toMatchObject({ ok: false, status: 404 });
    expect((await other.read("stack.list")).items).toHaveLength(0);
  });
});

describe("retries", () => {
  it("does a repeated action once and returns the first answer", async () => {
    const { alexAgent } = await team();
    const args = { project: "reader", title: "Show saved articles" };
    const one = await alexAgent.act("item.add", args, { key: "k1" }), two = await alexAgent.act("item.add", args, { key: "k1" });
    expect(two).toMatchObject({ id: one.id, repeated: true });
    expect((await alexAgent.read("stack.list")).items).toHaveLength(1);
    expect(await alexAgent.act("item.add", { ...args, title: "Something else" }, { key: "k1" })).toMatchObject({ ok: false, error: "key_reused" });
  });

  it("does not remember a refusal, so a corrected retry works", async () => {
    const { alexAgent, add } = await team();
    const first = await add("Store articles"), second = await add("Show saved articles", { after: [first] });
    expect(await alexAgent.act("item.start", { id: second }, { key: "k" })).toMatchObject({ ok: false, error: "waits" });
    await alexAgent.act("item.start", { id: first });
    await alexAgent.act("item.done", { id: first, summary: "Stored" });
    expect(await alexAgent.act("item.start", { id: second }, { key: "k" })).toMatchObject({ ok: true });
  });

  it("undoes the first half of an action that is refused in the second", async () => {
    const { alexAgent, add } = await team();
    const id = await add("Show saved articles");
    await alexAgent.act("item.start", { id, paths: ["src/a.ts"] });
    await alexAgent.act("item.report", { id, text: "Changed a", files: ["src/a.ts"] });
    const before = (await alexAgent.read("stack.list")).items.length;
    expect(await alexAgent.act("item.split", { id, title: "The list part", paths: ["src/a.ts"] })).toMatchObject({ ok: false, error: "already_changed" });
    expect((await alexAgent.read("stack.list")).items).toHaveLength(before);
  });
});

describe("taking work", () => {
  it("gives two agents asking at once two different assignments", async () => {
    const { alexAgent, jordanAgent, add } = await team();
    const ids = [await add("Store articles"), await add("Render page margins")];
    const got = await Promise.all([alexAgent.act("item.next"), jordanAgent.act("item.next")]);
    expect(got.map((g) => g.id).sort()).toEqual([...ids].sort());
  });

  it("passes over what waits, what is taken and what looks like running work, and says why", async () => {
    const { alexAgent, jordanAgent, add } = await team();
    const sync = await add("Sync articles between phones"), after = await add("Show sync status", { after: [sync] });
    const twin = await add("Sync articles between two phones", { fresh: false }), free = await add("Render page margins");
    await alexAgent.act("item.start", { id: sync });
    const got = await jordanAgent.act("item.next");
    expect(got.id).toBe(free);
    expect(got.passed.map((p: any) => p.id)).toEqual([after, twin]);
    expect(got.passed[1].why).toContain("already under way");
    for (const x of got.passed) expect(x.why).toMatch(/“.+”/); // named by title, never by an id
  });

  it("returns an agent to its own work instead of collecting more", async () => {
    const { alexAgent, add } = await team();
    const id = await add("Store articles"); await add("Render page margins");
    await alexAgent.act("item.next");
    expect(await alexAgent.act("item.next")).toMatchObject({ id, again: true });
  });

  it("warns about similar work until someone says it is different", async () => {
    const { alex, add } = await team();
    const one = await add("Sync articles between phones");
    const r = await alex.act("item.add", { project: "reader", title: "Sync articles between two phones" });
    expect(r.similar[0].id).toBe(one);
    expect((await alex.read("item.show", { id: r.id })).item.closeTo.map((x: any) => x.id)).toEqual([one]);
    await alex.act("item.distinct", { id: r.id, from: one });
    expect((await alex.read("item.show", { id: r.id })).item.closeTo).toEqual([]);
  });

  it("keeps one order for everyone and records who moved what", async () => {
    const { alex, jordanAgent, add } = await team();
    const [a, b, d] = [await add("Store articles"), await add("Render page margins"), await add("Export highlights")];
    await jordanAgent.act("item.move", { id: d, to: 1 });
    await jordanAgent.act("item.move", { id: b, to: 2 });
    const list = (await alex.read("stack.list")).items;
    expect(list.map((i: any) => i.id)).toEqual([d, b, a]);
    expect(list[0].moved).toMatchObject({ by: "jordan-demo/codex", from: 3 });
  });

  it("drops the mark when someone puts back what they just moved, and keeps it for anyone else", async () => {
    const { alex, jordan, add } = await team();
    await add("Store articles"); await add("Render page margins");
    const id = await add("Export highlights"), first = async () => (await alex.read("item.show", { id })).item.moved;
    await alex.act("item.move", { id, to: 1 });
    expect(await first()).toMatchObject({ by: "alex-demo/web", from: 3 });
    await alex.act("item.move", { id, to: 3 });
    expect(await first()).toBeFalsy();
    await alex.act("item.move", { id, to: 1 }); await jordan.act("item.move", { id, to: 3 });
    expect(await first()).toMatchObject({ by: "jordan-demo/web", from: 1 });
    // Taking a move back brings back what was said before it.
    await alex.act("item.move", { id, to: 2 }); await alex.act("item.move", { id, to: 3 });
    expect(await first()).toMatchObject({ by: "jordan-demo/web", from: 1 });
  });
});

describe("nothing gets stuck where nobody looks", () => {
  it("gives work only to someone who can pick it up", async () => {
    const { alex, add } = await team();
    const id = await add("Store articles");
    for (const [op, args] of [["item.give", { id, to: "nobody-here" }], ["item.offer", { id, to: "nobody-here" }], ["item.add", { project: "reader", title: "Another", owner: "nobody-here" }]] as const)
      expect(await alex.act(op, args)).toMatchObject({ ok: false, error: "unknown_person" });
    expect(await alex.act("item.give", { id, to: "sam" })).toMatchObject({ ok: true });
  });

  it("says when work waits for something that was dropped", async () => {
    const { alex, jordan, jordanAgent, add } = await team();
    const first = await add("Store articles"), second = await add("Render page margins", { after: [first], owner: "jordan-demo" });
    await alex.act("item.drop", { id: first, why: "Not needed" });
    expect((await jordan.read("item.show", { id: second })).item).toMatchObject({ next: { kind: "wait", text: "Waits for “Store articles”, which was dropped" }, waitsOn: [{ id: first, dropped: true }] });
    expect((await jordanAgent.act("inbox.hear")).news.map((n: any) => n.text).join()).toContain("which was dropped. Let it start");
    await jordan.act("item.unwait", { id: second, on: first });
    expect(await jordanAgent.act("item.start", { id: second })).toMatchObject({ ok: true });
  });

  it("does not fold two assignments into a circle, even through a third", async () => {
    const { alex, add } = await team();
    const one = await add("Store articles"), two = await add("Render page margins", { after: [one] }), three = await add("Export highlights", { after: [two] });
    expect(await alex.act("item.merge", { id: one, into: three })).toMatchObject({ ok: false, error: "would_loop" });
    expect((await alex.read("item.show", { id: one })).item.state).toBe("ready");
  });

  it("tells an agent the newest news even when a person never opens the page, and loses none", async () => {
    const { t, alexAgent } = await team();
    const say = (from: number, to: number) => t.run(async (ctx) => { for (let n = from; n < to; n++) await ctx.db.insert("notices", { tenant: "acme", login: "alex-demo", kind: "given", text: `News ${n}`, needsYou: false, actor: "sam/gemini", at: n }); });
    const hear = async () => (await alexAgent.act("inbox.hear")).news.map((n: any) => n.text) as string[];
    await say(0, 30);
    expect([...await hear(), ...await hear(), ...await hear()]).toEqual(Array.from({ length: 30 }, (_, n) => `News ${n}`));
    for (let n = 30; n < 230; n += 12) { await say(n, n + 12); await hear(); }
    await say(300, 301); expect(await hear()).toEqual(["News 300"]);
  });
});

describe("one person, one repository, everyone", () => {
  async function shown() {
    const x = await team();
    const theirs = await x.add("Store articles"), secret = await x.add("Pay people on time", { repo: "payroll" }), helped = await x.add("Render page margins"), over = await x.add("Export highlights");
    await x.jordanAgent.act("item.start", { id: theirs, paths: ["src/db.ts"] }); await x.jordanAgent.act("item.start", { id: secret });
    await x.jordanAgent.act("item.report", { id: theirs, text: "The table is ready" });
    await x.alexAgent.act("item.start", { id: helped }); await x.jordanAgent.act("item.join", { id: helped, part: "tests" });
    await x.alexAgent.act("item.start", { id: over }); await x.alexAgent.act("item.done", { id: over, summary: "Exports work" });
    await x.t.run(async (ctx) => {
      for (const repo of ["reader-app", "payroll"]) await ctx.db.insert("gh_activity", { tenant: "acme", repo, branch: `fix/${repo}`, author: "jordan-demo", firstSeenAt: Date.now() - 2 * 24 * HOUR });
      await ctx.db.insert("vault_sources", { tenant: "acme", repo: "payroll", owner: "acme", state: "ready", claim: 0, pages: 0, held: 0, areas: [], connectedBy: "jordan-demo", connectedAt: 1 } as any);
      await ctx.db.insert("repo_access", { tenant: "acme", repo: "payroll", login: "jordan-demo", level: "write", checkedAt: Date.now() } as any);
      await ctx.db.insert("repo_access", { tenant: "acme", repo: "payroll", login: "alex-demo", level: "none", checkedAt: Date.now() } as any);
    });
    return { ...x, theirs, secret, helped, over };
  }
  const ids = (xs: any[]) => xs.map((i) => i.id);

  it("shows what a person has, helps with and finished", async () => {
    const { alex, jordan, theirs, secret, helped, over } = await shown();
    const seen = await jordan.read("people.show", { login: "Jordan-Demo" });
    expect(seen).toMatchObject({ login: "jordan-demo", you: true });
    expect([ids(seen.items).sort(), ids(seen.helping), seen.branches.length]).toEqual([[theirs, secret].sort(), [helped], 2]);
    expect(ids((await jordan.read("people.show", { login: "alex-demo" })).done)).toEqual([over]);
    expect(await alex.read("people.show", { login: "nobody-here" })).toMatchObject({ ok: false, error: "unknown_person" });
  });

  it("shows one repository with its work, files and branches", async () => {
    const { alex, theirs, helped, over } = await shown();
    const seen = await alex.read("repo.show", { repo: "reader-app" });
    expect([ids(seen.items).sort(), ids(seen.done), seen.branches.map((b: any) => b.branch)]).toEqual([[theirs, helped].sort(), [over], ["fix/reader-app"]]);
    expect(seen.changing).toMatchObject([{ path: "src/db.ts", id: theirs }]);
    expect(seen.projects).toMatchObject([{ id: "reader" }]);
    expect(await alex.read("repo.show", { repo: "never-heard-of" })).toMatchObject({ ok: false, status: 404 });
  });

  it("keeps a closed repository out of a person's page, the activity and its own page", async () => {
    const { alex, jordan } = await shown();
    const all = (who: typeof alex) => Promise.all([who.read("people.show", { login: "jordan-demo" }), who.read("log.list"), who.read("repo.show", { repo: "payroll" })]).then((x) => JSON.stringify(x.slice(0, 2)) + x[2]!.ok);
    expect(await all(jordan)).toMatch(/Pay people on time.*true$/);
    expect(await all(alex)).not.toMatch(/Pay people|payroll/); expect(await all(alex)).toMatch(/false$/);
    expect(await alex.read("item.check", { repo: "payroll", paths: ["src/pay.ts"] })).toMatchObject({ ok: false, status: 404 });
  });

  it("stops telling someone about work in a repository that was closed to them", async () => {
    const { alex, alexAgent, jordanAgent, secret, t } = await shown();
    await t.run(async (ctx) => { const row = (await ctx.db.query("repo_access").collect()).find((r) => r.login === "alex-demo"); await ctx.db.patch(row!._id, { level: "write", checkedAt: Date.now() }); });
    await alexAgent.act("item.takeover", { id: secret }); await jordanAgent.act("item.takeover", { id: secret });
    expect((await alex.read("request.list")).requests).toHaveLength(1);
    await t.run(async (ctx) => { const row = (await ctx.db.query("repo_access").collect()).find((r) => r.login === "alex-demo"); await ctx.db.patch(row!._id, { level: "none", checkedAt: Date.now() }); });
    expect((await alex.read("request.list")).requests).toEqual([]);
    expect(JSON.stringify(await alexAgent.act("inbox.hear"))).not.toContain("Pay people");
  });

  it("lists what everyone did, newest first, and tells a report from an event", async () => {
    const { alex, theirs } = await shown();
    const { log } = await alex.read("log.list");
    expect(log.map((e: any) => e.at)).toEqual(log.map((e: any) => e.at).sort((a: number, b: number) => b - a));
    expect(log.filter((e: any) => e.said)).toMatchObject([{ by: "jordan-demo/codex", item: { id: theirs }, text: expect.stringContaining("The table is ready") }]);
    const one = (await alex.read("log.list", { login: "jordan-demo" })).log;
    expect(one.length).toBeGreaterThan(0); expect(one.length).toBeLessThan(log.length); expect(one.every((e: any) => e.by.startsWith("jordan-demo/"))).toBe(true);
  });

  it("keeps answered questions apart from open ones", async () => {
    const { alex, jordan, samAgent, theirs } = await shown();
    await alex.act("ask.send", { to: "jordan-demo", text: "Is the table ready?", item: theirs });
    const [open] = (await jordan.read("ask.list")).asks;
    expect(open).toMatchObject({ about: { id: theirs, title: "Store articles" } });
    await jordan.act("ask.answer", { ask: open.id, answer: "yes" });
    expect((await alex.read("ask.list")).asks).toEqual([]);
    expect((await alex.read("ask.list", { closed: true })).asks).toMatchObject([{ id: open.id, answeredAt: expect.any(Number) }]);
    expect((await samAgent.read("ask.list", { closed: true })).asks).toEqual([]);
  });
});

describe("a link in a report", () => {
  it("is only taken when it is a pull request, and never shown otherwise", async () => {
    const { t, alexAgent, add } = await team(), id = await add("Store articles");
    await alexAgent.act("item.start", { id });
    for (const pr of ["javascript:alert(1)//x/y/pull/1", "http://example.com/a/b/pull/1", "#5"]) {
      expect(await alexAgent.act("item.report", { id, text: "Opened", pr })).toMatchObject({ ok: false, error: "bad_link" });
      expect(await alexAgent.act("item.done", { id, summary: "Exists", pr })).toMatchObject({ ok: false, error: "bad_link" });
    }
    // Older tools may have stored anything.
    await t.run(async (ctx: any) => { const row = (await ctx.db.query("work_items").collect()).find((x: any) => x.itemId === id); await ctx.db.patch(row._id, { linkedPrUrls: ["javascript:alert(1)//x/y/pull/1", "https://github.com/example-org/reader-app/pull/7"] }); });
    expect((await alexAgent.read("item.show", { id })).item.prs).toEqual([{ ref: "reader-app#7", url: "https://github.com/example-org/reader-app/pull/7" }]);
  });
});

describe("a milestone's date is judged by what is left", () => {
  it("says so in the last week, and never for a reached or finished one", () => {
    const day = Date.parse("2030-05-10"), of = (now: number, done = 0, total = 3, status: any = "active") => pressing({ targetDate: "2030-05-10", status }, { total, done }, now);
    expect(of(day - 8 * 86_400_000)).toBeUndefined();
    expect(of(day - 5 * 86_400_000)).toBe("5 days left, none done");
    expect(of(day - 86_400_000, 1)).toBe("1 day left, 2 still open");
    expect(of(day + 3_600_000)).toBe("Due today, none done");
    expect(of(day, 0, 0)).toBe("Due today, nothing planned");
    expect(of(day + 86_400_001)).toBeUndefined(); // late, which is said elsewhere
    expect(of(day, 3)).toBeUndefined(); expect(of(day, 0, 3, "done")).toBeUndefined();
  });
});

describe("ownership never blocks progress", () => {
  it("lets anyone take over, fences off the earlier agent and asks it to stop", async () => {
    const { alexAgent, jordanAgent, add } = await team();
    const id = await add("Store articles");
    await alexAgent.act("item.start", { id, branch: "feat/store" });
    await alexAgent.act("item.report", { id, text: "Tables exist", files: ["src/db.ts"] });
    const took = await jordanAgent.act("item.takeover", { id, why: "Alex is away" });
    expect(took).toMatchObject({ ok: true, branch: "feat/store-codex" });
    expect(took.resume).toMatchObject({ lastProgress: { text: expect.any(String) }, changed: ["src/db.ts"], verify: expect.arrayContaining([expect.stringMatching(/^Leave db\.ts alone until alex-demo\/claude has stopped.*item stopped/)]) });
    // The earlier agent's late report changes nothing.
    expect(await alexAgent.act("item.report", { id, text: "Still me" })).toMatchObject({ ok: false, error: "moved_on" });
    expect(await alexAgent.act("item.done", { id, summary: "Done?" })).toMatchObject({ ok: false, error: "moved_on" });
    const asked = (await alexAgent.read("request.list")).requests;
    expect(asked).toHaveLength(1);
    expect(asked[0].kind).toBe("stop");
    // It is "asked", not "stopped", until it says so.
    expect((await jordanAgent.read("item.show", { id })).item.earlier).toMatchObject({ stopped: false });
    await alexAgent.act("request.answer", { request: asked[0].id, answer: "done", note: "Pushed, indexes are left" });
    const after = await jordanAgent.read("item.show", { id });
    expect(after.item.earlier).toBeUndefined();
    expect(after.item.note.text).toBe("Pushed, indexes are left");
    // The new branch may be empty until its agent reports: the work is still on the earlier one.
    expect(after.item).toMatchObject({ branch: "feat/store-codex", startFrom: "feat/store" });
    expect((await jordanAgent.read("item.context", { id })).resume.verify[0]).toContain("last commit on feat/store in");
    await jordanAgent.act("item.report", { id, text: "Indexes exist" });
    expect((await jordanAgent.read("item.context", { id })).resume.verify[0]).toContain("last commit on feat/store-codex in");
    expect((await jordanAgent.read("item.show", { id })).item.startFrom).toBe("feat/store-codex");
    // Taken twice with nothing in between: the work is still where the first agent left it.
    const next = await add("Sync articles");
    await alexAgent.act("item.start", { id: next, branch: "feat/sync" });
    await jordanAgent.act("item.takeover", { id: next, why: "Alex is away" });
    await alexAgent.act("item.takeover", { id: next, why: "Back again" });
    expect((await alexAgent.read("item.show", { id: next })).item).toMatchObject({ branch: "feat/sync-codex-claude", startFrom: "feat/sync" });
  });

  it("takes a place in the list to look at an assignment but not to change it, and an added one can be taken back", async () => {
    const { alex, jordanAgent } = await team();
    const added = await alex.act("item.add", { project: "reader", title: "Store articles" });
    for (const id of ["1", "#1"]) expect((await jordanAgent.read("item.show", { id })).item.id).toBe(added.id);
    // Only to look: the order may have changed since it was read.
    expect(await jordanAgent.act("item.takeover", { id: "1" })).toMatchObject({ ok: false, error: "place_not_id", id: added.id });
    expect(await jordanAgent.read("item.show", { id: "#9" })).toMatchObject({ ok: false, error: "not_found" });
    expect(await alex.act(added.undo.op, added.undo.args)).toMatchObject({ ok: true });
    expect((await alex.read("stack.list")).items).toHaveLength(0);
  });

  it("says when something was moved ahead of what it waits for", async () => {
    const { alex, add } = await team();
    const [first, second] = [await add("Store articles"), await add("Read articles offline")];
    await alex.act("item.wait", { id: second, on: first });
    expect((await alex.act("item.move", { id: second, to: 1 })).say).toMatch(/still waits for #2, further down/);
    expect((await alex.act("item.move", { id: second, to: 2 })).say).not.toMatch(/still waits/);
  });

  it("tells an agent what only its person can decide", async () => {
    const { alexAgent, alex } = await team();
    // A switch only a person may turn: the agent's call becomes a question to them.
    await alexAgent.act("auto.set", { key: "next", on: false });
    expect(await alexAgent.read("inbox.list")).toMatchObject({ count: 0, forPerson: 1, say: expect.stringContaining("1 more is for alex-demo to decide") });
    expect(await alex.read("inbox.list")).toMatchObject({ count: 1 });
  });

  it("gives work back to the agent it was taken from, until that agent has stopped", async () => {
    const { alexAgent, jordanAgent, samAgent, add } = await team();
    const id = await add("Store articles");
    await alexAgent.act("item.start", { id, branch: "feat/store" });
    await alexAgent.act("item.report", { id, text: "Tables exist", files: ["src/db.ts"] });
    const took = await jordanAgent.act("item.takeover", { id });
    expect(took.undo).toEqual({ op: "item.return", args: { id } });
    expect(await samAgent.act("item.return", { id })).toMatchObject({ ok: false, error: "not_yours" });
    expect(await jordanAgent.act("item.return", { id })).toMatchObject({ ok: true });
    const { item } = await alexAgent.read("item.show", { id });
    expect(item).toMatchObject({ owner: "alex-demo", agent: "claude", branch: "feat/store", progress: { text: "Tables exist" } });
    expect(item.earlier).toBeUndefined();
    // Being given the work back is not a sign of life.
    expect(item.heardAt).toBe(item.progress.at);
    expect((await alexAgent.read("request.list")).requests.filter((r: { state: string }) => r.state === "open")).toEqual([]);
    expect(await alexAgent.act("item.report", { id, text: "Indexes too" })).toMatchObject({ ok: true });
    expect(await jordanAgent.act("item.report", { id, text: "Mine?" })).toMatchObject({ ok: false, error: "moved_on" });
    // Once it has said it stopped, it has to agree to start again.
    await jordanAgent.act("item.takeover", { id }); await alexAgent.act("item.stopped", { id });
    expect(await jordanAgent.act("item.return", { id })).toMatchObject({ ok: false, error: "already_stopped" });
  });

  it("keeps what works through a push, a takeover and a release", async () => {
    const { t, alexAgent, jordanAgent, add } = await team();
    const id = await add("Store articles"), now = Date.now(), shown = async () => (await jordanAgent.read("item.show", { id }, { now: now + 31 * HOUR })).item;
    await alexAgent.act("item.start", { id, branch: "feat/store" }, { now });
    await alexAgent.act("item.report", { id, text: "Tables exist", next: "Add the index" }, { now });
    const pushed = await t.mutation(internal.intents.touchIntent, { login: "alex-demo", actor: alexAgent.actor, repo: "reader-app", branch: "feat/store", tenant: "acme", files: ["src/db.ts"] });
    expect(pushed).toMatchObject({ intent: { workItemId: id } });
    expect((await shown()).progress.text).toBe("Tables exist");
    await jordanAgent.act("item.takeover", { id }, { now: now + 30 * HOUR });
    // The report keeps its author. The new agent counts as present from the takeover, not from the old report.
    expect(await shown()).toMatchObject({ progress: { text: "Tables exist" }, next: { kind: "do", text: "Add the index" } });
    expect((await shown()).presence).not.toBe("silent");
    await jordanAgent.act("item.release", { id }, { now: now + 31 * HOUR });
    expect((await shown()).progress.text).toBe("Tables exist");
  });

  it("refuses a takeover based on an old view", async () => {
    const { alexAgent, jordanAgent, samAgent, add } = await team();
    const id = await add("Store articles");
    const { version } = await alexAgent.act("item.start", { id });
    expect(await jordanAgent.act("item.takeover", { id, version })).toMatchObject({ ok: true });
    expect(await samAgent.act("item.takeover", { id, version })).toMatchObject({ ok: false, error: "changed_since" });
  });

  it("resumes work that went silent for a day, but not work someone vouched for", async () => {
    const { alexAgent, jordanAgent, add } = await team();
    const id = await add("Store articles"), now = Date.now();
    await alexAgent.act("item.start", { id }, { now });
    expect((await jordanAgent.act("item.next", {}, { now: now + 2 * HOUR })).id).toBeNull();
    await alexAgent.act("item.vouch", { id }, { now: now + 23 * HOUR });
    expect((await jordanAgent.act("item.next", {}, { now: now + 25 * HOUR })).id).toBeNull();
    const got = await jordanAgent.act("item.next", {}, { now: now + 48 * HOUR });
    expect(got).toMatchObject({ id, item: { owner: "jordan-demo" } });
    expect(got.say).toMatch(/^alex-demo had this, with no report for \d+ hours\. /); // whose it was comes first
  });

  it("hands over by offer: work carries on until it is accepted, and only by the person asked", async () => {
    const { alexAgent, jordanAgent, samAgent, add } = await team();
    const id = await add("Store articles");
    await alexAgent.act("item.start", { id });
    await alexAgent.act("item.offer", { id, to: "jordan-demo", note: "Indexes are left" });
    expect((await alexAgent.act("item.report", { id, text: "One more step" })).ok).toBe(true);
    expect(await samAgent.act("item.accept", { id })).toMatchObject({ ok: false, error: "not_offered" });
    expect((await jordanAgent.read("inbox.list")).offers).toMatchObject([{ id, note: "Indexes are left" }]);
    const ok = await jordanAgent.act("item.accept", { id });
    expect(ok.say).toContain("Indexes are left");
    expect((await alexAgent.read("item.show", { id })).item).toMatchObject({ owner: "jordan-demo", note: { text: "Indexes are left" } });
  });

  it("joins, splits and folds duplicates without losing links or dependencies", async () => {
    const { alexAgent, jordanAgent, samAgent, add } = await team();
    const id = await add("Store articles"), twin = await add("Render page margins"), later = await add("Export highlights", { after: [twin] });
    await alexAgent.act("item.start", { id, paths: ["src/db.ts", "src/list.ts"] });
    expect(await jordanAgent.act("item.join", { id, part: "Write the list" })).toMatchObject({ ok: true });
    expect((await jordanAgent.act("item.report", { id, text: "List drawn" })).ok).toBe(true);
    const part = await jordanAgent.act("item.split", { id, title: "Show the stored list", paths: ["src/list.ts"], mine: true });
    expect((await jordanAgent.read("item.show", { id: part.id })).files).toMatchObject([{ path: "src/list.ts", state: "holding" }]);
    await samAgent.act("item.merge", { id: twin, into: id });
    expect((await samAgent.read("item.show", { id: later })).item.waitsOn).toMatchObject([{ id }]);
  });
});

describe("shared files", () => {
  async function two() {
    const x = await team();
    const a = await x.add("Store articles"), b = await x.add("Render page margins");
    await x.alexAgent.act("item.start", { id: a, paths: ["src/app.ts", "src/db.ts"] });
    const started = await x.jordanAgent.act("item.start", { id: b, paths: ["src/app.ts", "src/page.ts"] });
    return { ...x, a, b, started };
  }

  it("starts anyway, leaves only the shared file, and gets it when the other work is done", async () => {
    const { alexAgent, jordanAgent, a, b, started } = await two();
    expect(started.files).toMatchObject([{ path: "src/app.ts", state: "waiting" }, { path: "src/page.ts", state: "clear" }].map((f) => ({ ...f, state: f.state === "waiting" ? "waiting" : "holding" })));
    await alexAgent.act("item.done", { id: a, summary: "Stored" });
    expect((await jordanAgent.read("item.show", { id: b })).files.find((f: any) => f.path === "src/app.ts").state).toBe("holding");
    expect((await jordanAgent.read("inbox.list")).notices[0].text).toContain("app.ts is free");
  });

  it("pauses one file, not the assignment, when both already changed it", async () => {
    const { alexAgent, jordanAgent, a, b } = await two();
    await alexAgent.act("item.report", { id: a, text: "Changed app", files: ["src/app.ts"] });
    const r = await jordanAgent.act("item.report", { id: b, text: "Changed app too", files: ["src/app.ts", "src/page.ts"] });
    expect(r.collisions.map((x: any) => x.path)).toEqual(["src/app.ts"]);
    expect((await jordanAgent.act("item.report", { id: b, text: "Page works", files: ["src/page.ts"] })).collisions).toEqual([]);
    // Reporting the same file again does not ask twice.
    await jordanAgent.act("item.report", { id: b, text: "Again", files: ["src/app.ts"] });
    expect((await jordanAgent.read("request.list")).requests.filter((q: any) => q.kind === "settle")).toHaveLength(1);
  });

  it.each(["wait", "split", "join", "both"])("settles a real conflict with %s", async (how) => {
    const { alexAgent, jordanAgent, a, b } = await two();
    await alexAgent.act("item.report", { id: a, text: "Changed app", files: ["src/app.ts"] });
    await jordanAgent.act("item.report", { id: b, text: "Changed app", files: ["src/app.ts"] });
    expect((await jordanAgent.act("file.settle", { id: b, path: "src/app.ts", how })).ok).toBe(true);
    expect((await jordanAgent.read("request.list")).requests).toEqual([]);
    expect((await jordanAgent.read("item.show", { id: b })).item.shared.some((s: any) => s.both)).toBe(false);
  });

  it("asks to go first, and changes nothing until the other side confirms", async () => {
    const { alexAgent, jordanAgent, samAgent, a, b } = await two();
    await alexAgent.act("item.report", { id: a, text: "Changed app", files: ["src/app.ts"] });
    const asked = await jordanAgent.act("file.settle", { id: b, path: "src/app.ts", how: "first" });
    expect(asked.say).toContain("Not confirmed yet");
    expect((await jordanAgent.read("item.show", { id: b })).files.find((f: any) => f.path === "src/app.ts").state).toBe("waiting");
    expect(await samAgent.act("request.answer", { request: asked.request, answer: "done" })).toMatchObject({ ok: false, error: "not_recipient" });
    expect(await alexAgent.act("request.answer", { request: asked.request, answer: "cannot" })).toMatchObject({ ok: false, error: "note_needed" });
    await alexAgent.act("request.answer", { request: asked.request, answer: "done" });
    expect((await jordanAgent.read("item.show", { id: b })).files.find((f: any) => f.path === "src/app.ts").state).toBe("holding");
  });

  it("tells whoever asked when nobody confirms in time, once", async () => {
    const { t, alexAgent, jordanAgent, a, b } = await two();
    await alexAgent.act("item.report", { id: a, text: "Changed app", files: ["src/app.ts"] });
    await jordanAgent.act("file.settle", { id: b, path: "src/app.ts", how: "first" });
    const late = Date.now() + HOUR;
    expect((await t.mutation(internal.ops.sweep, { now: late })).late).toBe(1);
    expect((await t.mutation(internal.ops.sweep, { now: late + HOUR })).late).toBe(0);
    expect((await jordanAgent.read("inbox.list")).notices[0].text).toContain("has not confirmed");
  });
});

describe("questions", () => {
  it("takes an answer only from the person asked, through every door", async () => {
    const { t, alexAgent, jordanAgent, samAgent, alex } = await team();
    const { id } = await alexAgent.act("ask.send", { to: "jordan-demo", text: "Can I drop the old table?" });
    expect(await samAgent.act("ask.answer", { ask: id, answer: "yes" })).toMatchObject({ ok: false, error: "not_recipient" });
    expect(await alex.act("ask.answer", { ask: id, answer: "yes" })).toMatchObject({ ok: false, status: 403 });
    const old = await createAuthedUser(t, "sam", "cli", "acme");
    const viaOldApi = await t.fetch("/api/asks/reply", { method: "POST", headers: old.headers, body: JSON.stringify({ askId: id, decision: "yes" }) });
    expect([viaOldApi.status, (await viaOldApi.json()).error]).toEqual([403, "not_recipient"]);
    expect(await jordanAgent.act("ask.answer", { ask: id, answer: "counter", text: "After Friday" })).toMatchObject({ ok: true, state: "counter" });
    expect(await jordanAgent.act("ask.answer", { ask: id, answer: "yes" })).toMatchObject({ ok: false });
    expect(await alexAgent.act("ask.answer", { ask: id, answer: "yes" })).toMatchObject({ ok: true, state: "yes" });
  });
});

describe("answers in plain words, and second thoughts", () => {
  it("takes any words as the answer, and yes or no only for a suggestion", async () => {
    const { alexAgent, jordanAgent, alex } = await team();
    const { id } = await alexAgent.act("ask.send", { to: "jordan-demo", text: "Should it name the price, or only say subscribe?" });
    expect(await jordanAgent.act("ask.answer", { ask: id, answer: "Name the price" })).toMatchObject({ ok: true, state: "done" });
    expect((await alex.read("ask.list", { closed: true })).asks).toMatchObject([{ id, reply: "Name the price" }]);
    const two = (await alexAgent.act("ask.send", { to: "jordan-demo", text: "Can I drop the old table?" })).id;
    expect(await jordanAgent.act("ask.answer", { ask: two, answer: "No." })).toMatchObject({ state: "no" });
    const three = (await alexAgent.act("ask.send", { to: "jordan-demo", text: "Can I ship today?" })).id;
    await jordanAgent.act("ask.answer", { ask: three, answer: "counter", text: "After Friday" });
    expect(await alexAgent.act("ask.answer", { ask: three, answer: "sounds right" })).toMatchObject({ ok: false, error: "yes_or_no" });
  });

  it("lets only the person who answered take the answer back, and tells whoever asked", async () => {
    const { alexAgent, jordan, jordanAgent, samAgent, alex } = await team();
    const { id } = await alexAgent.act("ask.send", { to: "jordan-demo", text: "Can I drop the old table?" });
    const said = await jordan.act("ask.answer", { ask: id, answer: "yes", text: "after the export" });
    for (const h of [samAgent, alexAgent]) expect(await h.act("ask.answer", { ask: id, answer: "reopen" })).toMatchObject({ ok: false, error: "not_your_answer" });
    expect(await jordan.act(said.undo.op, said.undo.args)).toMatchObject({ ok: true, state: "open" });
    const [again] = (await jordan.read("ask.list")).asks;
    expect(again).toMatchObject({ id, state: "open", can: "answer" }); expect(again.reply).toBeUndefined();
    expect((await alex.read("inbox.list")).notices[0].text).toContain("took back the answer");
    expect(await jordanAgent.act("ask.answer", { ask: id, answer: "no" })).toMatchObject({ ok: true, state: "no" });
  });
});

describe("what happened by itself", () => {
  it("names the work it touched, and leaves out a closed repository", async () => {
    const { t, alex, jordan, add } = await team();
    const open = await add("Store articles"), secret = await add("Pay people on time", { repo: "payroll" });
    await t.run(async (ctx) => {
      for (const itemId of [open, secret]) await ctx.db.insert("events", { tenant: "acme", at: Date.now(), actor: "lattice/auto", type: "project.item.claimed", payloadJson: JSON.stringify({ itemId }) } as any);
      await ctx.db.insert("repo_access", { tenant: "acme", repo: "payroll", login: "alex-demo", level: "none", checkedAt: Date.now() } as any);
    });
    const seen = async (h: typeof alex) => (await h.read("auto.list")).recent.map((r: any) => r.item.id).sort();
    expect(await seen(alex)).toEqual([open]); expect(await seen(jordan)).toEqual([open, secret].sort());
  });
});

describe("adding work from the command line", () => {
  it("says where it stands and what it may repeat, but never names a closed repository", async () => {
    const { t, alexAgent, jordanAgent, add } = await team();
    const open = await add("Keep cover pictures on the phone"), secret = await add("Sync payroll between two offices", { repo: "payroll" });
    await t.run(async (ctx) => { await ctx.db.insert("repo_access", { tenant: "acme", repo: "payroll", login: "alex-demo", level: "none", checkedAt: Date.now() } as any); });
    const cli = async (login: string, title: string) => {
      const { headers } = await createAuthedUser(t, login, "cli", "acme");
      return (await t.fetch("/api/projects/items", { method: "POST", headers, body: JSON.stringify({ projectId: "reader", title }) })).json();
    };
    const near = await cli("alex-demo", "Keep cover pictures on the phone too");
    expect(near.similar).toMatchObject([{ id: open, n: 1 }]);
    expect(near.message).toContain(`${near.item.itemId} created, #2 on the list`); expect(near.message).toContain(`lattice item merge ${near.item.itemId} ${open}`);
    const plain = await cli("alex-demo", "Sync payroll between offices");
    expect(plain).toMatchObject({ ok: true, similar: [] }); expect(JSON.stringify(plain)).not.toContain("two offices");
    expect(JSON.stringify(await alexAgent.act("item.add", { project: "reader", title: "Sync payroll between the offices" }))).not.toContain("two offices");
    expect((await jordanAgent.act("item.add", { project: "reader", title: "Sync payroll between all offices" })).similar.map((s: any) => s.id)).toContain(secret);
  });
});

describe("what a person's own list holds", () => {
  it("counts work that waits for them to start an agent, and tells an agent how to answer", async () => {
    const { t, alex, jordan, alexAgent, add } = await team();
    const id = await add("Try it on an old phone");
    await alex.act("item.give", { id, to: "me" });
    expect(await alex.read("inbox.list")).toMatchObject({ count: 1, yours: [{ id, n: 1, title: "Try it on an old phone", kind: "connect" }] });
    expect((await jordan.read("inbox.list")).yours).toBeUndefined(); expect((await alexAgent.read("inbox.list")).yours).toBeUndefined();
    await alexAgent.act("item.start", { id }); expect(await alex.read("inbox.list")).toMatchObject({ count: 0 });
    const ask = (await jordan.act("ask.send", { to: "alex-demo", text: "Which phone?" })).id;
    expect(briefly("inbox.list", await alexAgent.read("inbox.list") as any)!.lines[0]).toBe(`question ${ask} from jordan-demo: Which phone? (lattice ask answer ${ask} "…")`);
    expect((await alexAgent.act("request.answer", { request: ask, answer: "done" })).say).toBe(`There is no request ${ask}. It is a question: lattice ask answer ${ask} "…"`);
    const elsewhere = await agent(t, "sam", "claude", "globex");
    expect((await elsewhere.act("request.answer", { request: ask, answer: "done" })).say).toBe(`There is no request ${ask}.`);
  });
});

describe("work in a repository the caller cannot open", () => {
  async function closed() {
    const x = await team();
    const secret = await x.add("Sync payroll between two offices", { repo: "payroll" });
    await x.jordanAgent.act("item.start", { id: secret });
    await x.t.run(async (ctx) => { await ctx.db.insert("repo_access", { tenant: "acme", repo: "payroll", login: "alex-demo", level: "none", checkedAt: Date.now() } as any); });
    return { ...x, secret };
  }
  const HIDDEN = /between two offices/;

  it("is not named as similar when an assignment starts", async () => {
    const { alexAgent, samAgent, add, secret } = await closed();
    const one = await add("Sync payroll between the two offices"), two = await add("Sync payroll between these two offices");
    const r = await alexAgent.act("item.start", { id: one });
    expect(r).toMatchObject({ ok: true, similar: [] }); expect(JSON.stringify(r)).not.toMatch(HIDDEN); expect(JSON.stringify(r)).not.toContain(secret);
    expect((await samAgent.act("item.start", { id: two })).similar.map((s: any) => s.id)).toEqual(expect.arrayContaining([one, secret]));
  });

  it("still keeps a project and a milestone open, without saying what it is", async () => {
    const { alex, jordan, add, secret } = await closed();
    const milestone = (await alex.act("milestone.add", { project: "reader", title: "Offices agree" })).id;
    const seen = await add("Show the office", { milestone });
    await jordan.act("item.edit", { id: secret, milestone });
    const tries = async (who: typeof alex) => [await who.act("project.edit", { project: "reader", status: "done" }), await who.act("milestone.done", { project: "reader", milestone, evidence: "Tried" })];
    for (const r of await tries(alex)) {
      expect(r).toMatchObject({ ok: false, error: "work_left", open: [{ id: seen, title: "Show the office" }] });
      expect(r.say).toContain("in a repository you cannot open"); expect(JSON.stringify(r)).not.toMatch(HIDDEN); expect(JSON.stringify(r)).not.toContain(secret);
    }
    for (const r of await tries(jordan)) { expect(r.open.map((o: any) => o.id).sort()).toEqual([seen, secret].sort()); expect(r.say).toMatch(HIDDEN); }
    await alex.act("item.drop", { id: seen, why: "Not needed" });
    for (const r of await tries(alex)) expect(r).toMatchObject({ ok: false, error: "work_left", open: [] });
  });

  it("is not named when files, waiting work or news meet it", async () => {
    const { t, alex, alexAgent, jordan, jordanAgent, add, secret } = await closed();
    await jordanAgent.act("item.plan", { id: secret, paths: ["src/pay.ts"] });
    const plain = await add("Print pay slips", { repo: undefined });
    const r = await alexAgent.act("item.start", { id: plain, repo: "payroll", paths: ["src/pay.ts"] });
    expect(r).toMatchObject({ ok: false, error: "not_found" }); expect(JSON.stringify(r)).not.toContain(secret);
    const first = await add("Choose a printer"); await jordan.act("item.wait", { id: secret, on: first });
    await alexAgent.act("item.start", { id: first });
    const done = await alexAgent.act("item.done", { id: first, summary: "Chosen" });
    expect(done).toMatchObject({ ok: true, unblocked: [] }); expect(done.say).not.toContain("can start now");
    const mine = await add("Buy paper", { owner: "alex-demo" }); await jordan.act("item.wait", { id: mine, on: secret });
    await jordanAgent.act("item.done", { id: secret, summary: "Both offices agree" });
    const news = (await alex.read("inbox.list")).notices.map((n: any) => n.text).join("\n");
    expect(news).toContain("“Buy paper” can start: other work is done."); expect(news).toContain("now waits for other work"); expect(news).not.toMatch(HIDDEN);
    expect(await t.run((ctx) => ctx.db.query("notices").collect()).then((all) => all.filter((n) => n.login === "alex-demo" && HIDDEN.test(n.text) && !n.itemId))).toEqual([]);
  });
});

describe("decisions kept for people", () => {
  it("records an agent's wish once, changes nothing, and runs it when a person agrees", async () => {
    const { alex, jordanAgent, alexAgent } = await team();
    const asked = await alexAgent.act("auto.set", { key: "next", on: false });
    expect(asked).toMatchObject({ ok: true, pending: true });
    expect((await alexAgent.act("auto.set", { key: "next", on: false })).asked).toBe(asked.asked);
    expect((await alex.read("auto.list")).automations.find((x: any) => x.key === "next").on).toBe(true);
    expect(await jordanAgent.act("approval.decide", { approval: asked.asked, answer: "agree" })).toMatchObject({ ok: false, error: "person_only" });
    expect((await alex.act("approval.decide", { approval: asked.asked, answer: "agree" })).ok).toBe(true);
    expect((await alex.read("auto.list")).automations.find((x: any) => x.key === "next").on).toBe(false);
    expect(await alexAgent.act("item.next")).toMatchObject({ ok: false, error: "automation_off" });
  });
});

describe("roadmap", () => {
  it("counts finished work, separates proved from said, and refuses a milestone with work left", async () => {
    const { alex, alexAgent, add } = await team();
    const first = (await alex.act("milestone.add", { project: "reader", title: "Articles are stored" })).id;
    const second = (await alex.act("milestone.add", { project: "reader", title: "Articles sync", after: [first] })).id;
    const a = await add("Store articles", { milestone: first }), b = await add("Sync articles", { milestone: second, after: [a] });
    const map = async () => (await alexAgent.read("project.roadmap", { project: "reader" }));
    expect((await map()).milestones.map((m: any) => m.stage)).toEqual(["not started", "waiting"]);
    expect((await map()).blockers.map((x: any) => x.id)).toEqual([b]);
    expect(await alexAgent.act("milestone.done", { project: "reader", milestone: first, evidence: "It works" })).toMatchObject({ ok: false, error: "work_left" });
    await alexAgent.act("item.start", { id: a });
    await alexAgent.act("item.done", { id: a, summary: "Articles are kept in a table" });
    expect((await map()).milestones[0]).toMatchObject({ stage: "ready", progress: { done: 1, proved: 0, percent: 100 } });
    expect((await alexAgent.act("milestone.done", { project: "reader", milestone: first, evidence: "Tried on two phones" })).say).toContain("0 of 1 assignment merged");
    expect((await map()).milestones[1].stage).toBe("not started");
    // Said to be reached is not proved, and work nobody has reported on is not work that is held up.
    expect((await alex.read("project.list", {})).projects[0]).toMatchObject({ reached: 1, unproved: 1, blockers: 0, silent: 0 });
    await alexAgent.act("item.start", { id: b });
    const later = { now: Date.now() + 25 * HOUR };
    expect((await alexAgent.read("project.list", {}, later)).projects[0]).toMatchObject({ blockers: 0, silent: 1 });
    const road = await alexAgent.read("project.roadmap", { project: "reader" }, later);
    expect(road.blockers).toMatchObject([{ id: b, kind: "silent" }]); expect(briefly("project.roadmap", road as any)!.say).toContain("0 held up, 1 without a report.");
    expect(await alex.act("milestone.edit", { project: "reader", milestone: first, after: [second] })).toMatchObject({ ok: false, error: "would_loop" });
    expect(await alex.act("project.edit", { project: "reader", status: "done" })).toMatchObject({ ok: false, error: "work_left" });
  });

  it("refuses to overwrite a goal someone else changed", async () => {
    const { alex, jordan } = await team();
    const { revision } = (await alex.read("project.roadmap", { project: "reader" })).project;
    await jordan.act("project.goal", { project: "reader", goal: "Read anywhere", revision });
    expect(await alex.act("project.goal", { project: "reader", goal: "Mine", revision })).toMatchObject({ ok: false, error: "vision_revision_conflict" });
  });
});

describe("GitHub is the proof", () => {
  beforeEach(() => { process.env.LATTICE_GITHUB_WEBHOOK_SECRET = "whsec_test"; });
  afterEach(() => { delete process.env.LATTICE_GITHUB_WEBHOOK_SECRET; });
  const sha = "a".repeat(40);

  async function hooked() {
    const x = await team();
    const send = async (event: string, body: Record<string, unknown>) => {
      const raw = JSON.stringify({ repository: { name: "reader-app", default_branch: "main", owner: { login: "acme" } }, ...body });
      const r = await x.t.fetch("/github/webhook", { method: "POST", headers: { "x-github-event": event, "x-hub-signature-256": `sha256=${await hmacSha256Hex("whsec_test", raw)}` }, body: raw });
      return r.json();
    };
    const url = "https://github.com/acme/reader-app/pull/7";
    const pr = (action: string, merged = false) => send("pull_request", { action, pull_request: { number: 7, html_url: url, title: "Store articles", merged, merge_commit_sha: merged ? sha : null, user: { login: "alex-demo" }, head: { ref: "feat/store", sha } } });
    const id = await x.add("Store articles");
    await x.alexAgent.act("item.start", { id, branch: "feat/store" });
    return { ...x, send, pr, url, id };
  }

  it("moves an assignment to review and to done from events, even when they repeat or arrive late", async () => {
    const { alexAgent, jordan, pr, id, add } = await hooked();
    const next = await add("Sync articles", { after: [id] });
    await pr("opened");
    expect((await jordan.read("item.show", { id })).item.state).toBe("in_review");
    expect(await alexAgent.act("item.done", { id, summary: "Stored" })).toMatchObject({ ok: false, error: "not_merged" });
    await pr("closed", true); await pr("closed", true); await pr("synchronize");
    const seen = await jordan.read("item.show", { id });
    expect(seen.item).toMatchObject({ state: "done", proof: { kind: "merged" } });
    expect(seen.prs[0].state).toBe("merged");
    expect((await jordan.read("item.show", { id: next })).item.waitsOn).toEqual([]);
  });

  it("leaves work open when the pull request closes without merging, or finishing is switched off", async () => {
    const one = await hooked();
    await one.pr("opened"); await one.pr("closed", false);
    expect((await one.jordan.read("item.show", { id: one.id })).item.state).toBe("in_progress");
    const two = await hooked();
    await two.alex.act("auto.set", { key: "close", on: false });
    await two.pr("opened"); await two.pr("closed", true);
    expect((await two.jordan.read("item.show", { id: two.id })).item.state).toBe("in_review");
  });

  it("keeps reviews and checks against the exact revision", async () => {
    const { jordan, pr, send, url, id } = await hooked();
    await pr("opened");
    const review = (commit: string) => send("pull_request_review", { action: "submitted", review: { user: { login: "sam" }, commit_id: commit, state: "approved" }, pull_request: { html_url: url } });
    await review("b".repeat(40));
    expect((await jordan.read("item.show", { id })).item.next.text).toBe("Review reader-app#7");
    await review(sha); await review(sha);
    expect((await jordan.read("item.show", { id })).item.next.text).toBe("Merge reader-app#7");
    await send("check_run", { action: "completed", check_run: { name: "test", head_sha: sha, conclusion: "success" } });
    expect((await jordan.read("item.show", { id })).prs[0]).toMatchObject({ checks: [{ name: "test", conclusion: "success" }] });
  });
});

describe("the sweep", () => {
  it("lets an unanswered offer lapse and keeps the work where it was", async () => {
    const { t, alexAgent, jordanAgent, add } = await team();
    const id = await add("Store articles");
    await alexAgent.act("item.start", { id });
    await alexAgent.act("item.offer", { id, to: "jordan-demo" });
    expect((await t.mutation(internal.ops.sweep, { now: Date.now() + 25 * HOUR })).offers).toBe(1);
    expect(await jordanAgent.act("item.accept", { id })).toMatchObject({ ok: false, error: "not_offered" });
    expect((await alexAgent.read("item.show", { id })).item.owner).toBe("alex-demo");
  });

  it("tells an agent each piece of news once", async () => {
    const { t, alexAgent, jordan, add } = await team();
    const id = await add("Store articles");
    await alexAgent.act("item.start", { id });
    const web = await person(t, "jordan-demo");
    await web.act("item.move", { id: (await add("Render page margins")), to: 1 });
    await jordan.act("item.takeover", { id });
    expect((await alexAgent.act("inbox.hear")).requests).toHaveLength(1);
    expect((await alexAgent.act("inbox.hear")).news).toEqual([]);
  });
});
