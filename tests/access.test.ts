// What someone may see when GitHub's answer about them is missing, old or no.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import { PROJECT_CONTRACT_VERSION } from "../convex/lib/projects";
import { ACCESS_TTL_MS } from "../convex/lib/access";
import { fakeGithub, withApp, withoutApp } from "./fakeGithub";
import { createAuthedUser, createTestBackend } from "./helpers";
import { agent, person, team, type Hand } from "./team";

type T = ReturnType<typeof createTestBackend>;
const OPEN = "reader-app", CLOSED = "payroll", SECRET = /payroll|salar/i;

const source = (t: T, repo: string, over = {}) => t.run((ctx) => ctx.db.insert("vault_sources", { tenant: "acme", repo, owner: "example-org", state: "ready", syncedAt: 1, claim: 0, pages: 0, held: 0, areas: [], connectedBy: "jordan-demo", connectedAt: 1, ...over } as any));
/** Replaces GitHub's last answer about someone; no level means it never answered. */
const answer = (t: T, login: string, repo: string, level?: string, age = 0) => t.run(async (ctx) => {
  for (const r of await ctx.db.query("repo_access").collect()) if (r.login === login && r.repo === repo) await ctx.db.delete(r._id);
  if (level) await ctx.db.insert("repo_access", { tenant: "acme", repo, login, level, checkedAt: Date.now() - age } as any);
});
const OLD = ACCESS_TTL_MS + 60_000;
/** Every way in which GitHub does not say yes now. */
const NO: Array<[string, string | undefined, number]> = [
  ["never answered", undefined, 0], ["an old yes", "write", OLD], ["a yes that ends now", "write", ACCESS_TTL_MS], ["a fresh no", "none", 0], ["an old no", "none", OLD],
];

// ---- safeguards ---------------------------------------------------------------

const PROPOSAL = { title: "Salaries are rounded once", cause: "rounded-twice", repos: [OPEN], rootCause: "Two places round", method: "lint", ladder: [{ method: "architecture", why: "No one place" }, { method: "type", why: "Both are numbers" }], remedy: "Round once", paths: ["src/**/*.ts"], pattern: "round\\(round\\(" };
const TRIAL = { repo: OPEN, sha: "a".repeat(40), caughtPast: 3, totalPast: 4, passedFixed: 4, totalFixed: 4, known: [], scanned: 9, newStopped: true, brokeOnce: true, cleanRuns: 3 };
const correct = (h: Hand, repo: string, n: number, more = {}) => h.act("guard.correct", { repo, cause: "rounded twice", said: "Rounded two times", ref: `example-org/${repo}#${n}`, bad: "round(round(x))", good: "round(x)", ...more });

/** alex may open both repositories, jordan only reader-app. */
async function guarded() {
  const t = createTestBackend();
  const alex = await person(t, "alex-demo"), jordan = await person(t, "jordan-demo"), alexAgent = await agent(t, "alex-demo"), jordanAgent = await agent(t, "jordan-demo", "codex");
  for (const repo of [OPEN, CLOSED]) { await source(t, repo); await answer(t, "alex-demo", repo, "maintain"); }
  await answer(t, "jordan-demo", OPEN, "maintain");
  return { t, alex, jordan, alexAgent, jordanAgent };
}

describe("what a safeguard says about corrections in a closed repository", () => {
  it("counts only what the person recording may see, also when it was recorded before", async () => {
    const h = await guarded();
    for (const n of [1, 2, 3]) await correct(h.alexAgent, CLOSED, n);
    const first = await correct(h.jordanAgent, OPEN, 1), again = await correct(h.jordanAgent, OPEN, 1);
    expect(first).toMatchObject({ ok: true, times: 1, say: expect.stringMatching(/^Recorded\. If it happens again/) });
    expect(again).toMatchObject({ ok: true, id: first.id, times: 1, say: "Already recorded." });
    // Someone who may open both is told of all four.
    expect(await correct(h.alexAgent, OPEN, 1)).toMatchObject({ id: first.id, times: 4 });
    expect(await correct(h.alexAgent, OPEN, 2)).toMatchObject({ times: 5, say: expect.stringContaining("5 separate changes") });
  });

  it.each(NO)("does the same when GitHub's answer is: %s", async (_n, level, age) => {
    const h = await guarded(); await answer(h.t, "jordan-demo", CLOSED, level, age);
    for (const n of [1, 2]) await correct(h.alexAgent, CLOSED, n);
    expect(await correct(h.jordanAgent, OPEN, 1)).toMatchObject({ times: 1 });
    expect(await h.jordanAgent.act("guard.propose", PROPOSAL)).toMatchObject({ ok: false, error: "one_time" });
  });

  it("does not let a proposal show that others were corrected, or keep their ids", async () => {
    const h = await guarded();
    for (const n of [1, 2]) await correct(h.alexAgent, CLOSED, n);
    await correct(h.jordanAgent, OPEN, 1);
    expect(await h.jordanAgent.act("guard.propose", PROPOSAL)).toMatchObject({ ok: false, error: "one_time" });
    await correct(h.jordanAgent, OPEN, 2);
    const { id } = await h.jordanAgent.act("guard.propose", PROPOSAL);
    expect((await h.jordan.read("guard.show", { guard: id })).guard.corrections).toBe(2);
    const { ids, own } = await h.t.run(async (ctx) => ({ ids: (await ctx.db.query("guards").collect())[0]!.correctionIds, own: (await ctx.db.query("corrections").collect()).filter((r) => r.repo === OPEN).map((r) => r.correctionId) }));
    expect([...ids].sort()).toEqual([...own].sort());
  });

  it("does not say how many mistakes a safeguard was made from, or tried on, to who may not know them all", async () => {
    const h = await guarded();
    for (const n of [1, 2, 3]) await correct(h.alexAgent, CLOSED, n);
    await correct(h.alexAgent, OPEN, 1);
    const { id } = await h.alexAgent.act("guard.propose", { ...PROPOSAL, title: "Round once" });
    await h.alexAgent.act("guard.trial", { guard: id, ...TRIAL });
    await h.alex.act("guard.level", { guard: id, level: "observe" });
    const see = async (who: Hand) => { const show = await who.read("guard.show", { guard: id }), list = await who.read("guard.list"); expect(list.guards[0]).toEqual(show.guard); return show; };
    const mine = await see(h.jordan), all = await see(h.alex);
    expect(mine.guard).toMatchObject({ corrections: 1, trial: { misses: true, complains: false, cleanRuns: 3 } });
    expect(mine.corrections).toHaveLength(1);
    for (const k of ["caughtPast", "totalPast", "passedFixed", "totalFixed"]) expect(mine.guard.trial).not.toHaveProperty(k);
    const refused = await h.jordan.act("guard.level", { guard: id, level: "advise" });
    expect(refused.error).toBe("not_proved");
    expect(JSON.stringify([mine.guard.history, mine.guard.next, refused])).not.toMatch(/\b3 of|of 4|\b4 past/);
    // Nothing is taken from someone who may open both.
    expect(all.guard).toMatchObject({ corrections: 4, trial: { caughtPast: 3, totalPast: 4, passedFixed: 4, totalFixed: 4 } });
    expect(all.corrections).toHaveLength(4);
  });

  it("answers a second proposal without the name or id of a safeguard that also covers a closed repository", async () => {
    const h = await guarded();
    await correct(h.alexAgent, CLOSED, 1); await correct(h.alexAgent, OPEN, 1);
    const { id } = await h.alexAgent.act("guard.propose", { ...PROPOSAL, repos: [OPEN, CLOSED] });
    await correct(h.jordanAgent, OPEN, 2);
    const other = await h.jordanAgent.act("guard.propose", { ...PROPOSAL, title: "Round once" });
    expect(other).toMatchObject({ ok: false, status: 409, error: "exists" });
    expect(other).not.toHaveProperty("guard");
    expect(JSON.stringify(other)).not.toMatch(SECRET); expect(JSON.stringify(other)).not.toContain(id);
    const recorded = await correct(h.jordanAgent, OPEN, 3);
    expect(JSON.stringify(recorded)).not.toMatch(SECRET); expect(JSON.stringify(recorded)).not.toContain(id);
    expect(await h.alexAgent.act("guard.propose", PROPOSAL)).toMatchObject({ ok: false, error: "exists", guard: id, say: expect.stringContaining("Salaries are rounded once") });
  });

  it("still gives the runner the rule, without the closed repository's words", async () => {
    const h = await guarded();
    await correct(h.alexAgent, CLOSED, 1); await correct(h.alexAgent, OPEN, 1);
    const { id } = await h.alexAgent.act("guard.propose", { ...PROPOSAL, repos: [OPEN, CLOSED] });
    await h.alex.act("guard.level", { guard: id, level: "observe" });
    const bundle = async (who: Hand) => (await who.read("guard.bundle", { repo: OPEN })).guards;
    const [mine] = await bundle(h.jordanAgent), [all] = await bundle(h.alexAgent);
    expect(mine).toMatchObject({ id, title: `A rule for ${OPEN}`, level: "observe", rule: { pattern: PROPOSAL.pattern } });
    expect(mine).not.toHaveProperty("by"); expect(mine.past).toHaveLength(1); expect(JSON.stringify(mine)).not.toMatch(SECRET);
    expect(all).toMatchObject({ title: PROPOSAL.title, by: h.alexAgent.actor }); expect(all.past).toHaveLength(2);
  });

  it("does not name such a safeguard on an assignment", async () => {
    const h = await guarded();
    await h.alex.act("project.add", { id: "reader", name: "Reader", repos: [OPEN] });
    const item = (await h.alex.act("item.add", { project: "reader", title: "Store articles", repo: OPEN })).id;
    await correct(h.alexAgent, CLOSED, 1); await correct(h.alexAgent, OPEN, 1);
    const { id } = await h.alexAgent.act("guard.propose", { ...PROPOSAL, repos: [OPEN, CLOSED] });
    await h.alex.act("guard.level", { guard: id, level: "observe" });
    expect(JSON.stringify(await h.alex.read("item.show", { id: item }))).toContain(PROPOSAL.title);
    const seen = await h.jordan.read("item.show", { id: item });
    expect(seen.ok).toBe(true); expect(JSON.stringify(seen)).not.toMatch(SECRET);
  });

  it("does not tell the proposer where it happened again, once that is closed to them", async () => {
    const h = await guarded(); await answer(h.t, "jordan-demo", CLOSED, "maintain");
    await correct(h.jordanAgent, OPEN, 1); await correct(h.jordanAgent, OPEN, 2);
    const { id } = await h.jordanAgent.act("guard.propose", { ...PROPOSAL, title: "Round once" });
    await h.jordan.act("guard.level", { guard: id, level: "observe" });
    const told = async () => (await h.t.run((ctx) => ctx.db.query("notices").collect())).filter((n: any) => n.kind === "recurred" && n.login === "jordan-demo").length;
    await correct(h.alexAgent, CLOSED, 1); expect(await told()).toBe(1);
    await answer(h.t, "jordan-demo", CLOSED, "none");
    await correct(h.alexAgent, CLOSED, 2); expect(await told()).toBe(1);
  });
});

// ---- assignments ----------------------------------------------------------------

async function assigned() {
  const x = await team();
  await source(x.t, OPEN); await source(x.t, CLOSED);
  for (const login of ["alex-demo", "jordan-demo", "sam"]) await answer(x.t, login, OPEN, "write");
  await answer(x.t, "jordan-demo", CLOSED, "write");
  const secret = (await x.jordan.act("item.add", { project: "reader", title: "Fix salary rounding", repo: CLOSED, paths: ["src/salary.ts"] })).id as string;
  const plain = await x.add("Store articles");
  await x.jordanAgent.act("item.start", { id: secret });
  const { intent, branch } = await x.t.run(async (ctx) => {
    const branch = await ctx.db.insert("gh_activity", { tenant: "acme", repo: CLOSED, branch: "fix/salary", author: "jordan-demo", firstSeenAt: Date.now() - 2 * 24 * 3_600_000 });
    await ctx.db.insert("landings", { tenant: "acme", landingId: "l900", repo: CLOSED, actor: "jordan-demo/codex", login: "jordan-demo", prUrl: "https://github.com/example-org/payroll/pull/9", files: [], whatExists: "Salary table", landedAt: Date.now() - 1000, auto: false });
    return { branch, intent: (await ctx.db.query("intents").collect()).find((i) => i.repo === CLOSED)!.intentId };
  });
  const call = async (login: string, tenant = "acme") => {
    const { headers } = await createAuthedUser(x.t, login, "cli", tenant);
    return async (method: string, path: string, body?: unknown) => { const r = await x.t.fetch(path, { method, headers, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, text: await r.text() }; };
  };
  return { ...x, secret, plain, intent, branch, call };
}
type Assigned = Awaited<ReturnType<typeof assigned>>;

/** Everything a page or an agent shows someone, in one string. */
async function everything(x: Assigned, who: Hand & { session: string }) {
  const { session } = who, http = await x.call(who.login);
  const parts = await Promise.all([
    who.read("stack.list"), who.read("log.list"), who.read("people.show", { login: "jordan-demo" }), who.read("project.show", { id: "reader" }), who.read("request.list"),
    x.t.query(api.web.now, { session }), x.t.query(api.web.shell, { session }), x.t.query(api.web.unannounced, { session }), x.t.query(api.web.lookText, { session }), x.t.query(api.web.person, { session, login: "jordan-demo" }),
    x.t.query(api.web.search, { session, q: "table" }), x.t.query(api.web.projectsList, { session }), x.t.query(api.web.projectDetail, { session, projectId: "reader" }),
    http("GET", "/api/look"), http("GET", "/api/projects"), http("GET", "/api/projects/items?includeClosed=1"), http("GET", "/api/projects/show?project=reader"), http("GET", "/api/projects/export?project=reader"), http("GET", "/api/projects/participation"),
  ]);
  return JSON.stringify(parts);
}

describe("assignments of a connected repository", () => {
  it.each(NO)("are closed when GitHub's answer is: %s", async (_n, level, age) => {
    const x = await assigned(), { alex, alexAgent, secret, plain } = x;
    await answer(x.t, "alex-demo", CLOSED, level, age);
    const seen = await everything(x, alex);
    expect(seen).not.toMatch(/salary/i); expect(seen).not.toContain(`"${secret}"`);
    expect(seen).toContain("Store articles");
    expect(await alex.read("item.show", { id: secret })).toMatchObject({ ok: false, status: 404 });
    for (const op of ["item.start", "item.takeover"]) expect(await alexAgent.act(op, { id: secret })).toMatchObject({ ok: false, status: 404 });
    expect(await alex.read("repo.show", { repo: CLOSED })).toMatchObject({ ok: false, status: 404 });
    expect(await x.t.query(api.web.repo, { session: alex.session, repo: CLOSED })).toMatchObject({ ok: false });
    const web = { session: alex.session };
    expect(await x.t.query(api.web.intent, { ...web, intentId: x.intent })).toMatchObject({ ok: false });
    expect(await x.t.mutation(api.web.ignoreActivity, { ...web, id: x.branch })).toMatchObject({ ok: false, error: "not_found" });
    await x.t.mutation(api.web.ignoreActivity, { session: x.jordan.session, id: x.branch });
    expect(await x.t.query(api.web.unannounced, web)).toMatchObject({ ignoredThisWeek: 0 });
    expect(await x.t.query(api.web.unannounced, { session: x.jordan.session })).toMatchObject({ ignoredThisWeek: 1 });
    const http = await x.call("alex-demo");
    for (const [path, body] of [["change", { priority: 1 }], ["claim", {}], ["release", {}], ["handoff", { to: "sam", note: "Yours" }]] as const) {
      const r = await http("POST", `/api/projects/items/${path}`, { itemId: secret, ...body });
      expect([path, r.status]).toEqual([path, 404]); expect(r.text).not.toMatch(/salary/i);
    }
    expect((await http("POST", "/api/projects/items", { projectId: "reader", title: "x", repo: CLOSED })).status).toBe(404);
    expect((await alex.read("item.show", { id: plain })).ok).toBe(true);
  });

  it("stay open to someone GitHub said yes to, everywhere", async () => {
    const x = await assigned(), seen = await everything(x, x.jordan);
    expect(seen).toContain("Fix salary rounding"); expect(seen).toContain("Salary table"); expect(seen).toContain("fix/salary");
    expect(await x.jordan.read("item.show", { id: x.secret })).toMatchObject({ ok: true });
    expect((await x.t.query(api.web.repo, { session: x.jordan.session, repo: CLOSED })).ok).toBe(true);
    expect((await x.t.query(api.web.intent, { session: x.jordan.session, intentId: x.intent })).ok).toBe(true);
    const http = await x.call("jordan-demo");
    for (const p of ["/api/projects/items", "/api/projects/show?project=reader", "/api/projects/export?project=reader"]) expect((await http("GET", p)).text).toContain("Fix salary rounding");
    expect((await http("POST", "/api/projects/items/change", { itemId: x.secret, priority: 1 })).status).toBe(200);
  });

  it("are not named by what waits for them, and keep holding it up", async () => {
    const x = await assigned(), jordan = await x.call("jordan-demo"), alex = await x.call("alex-demo");
    expect((await jordan("POST", "/api/projects/items/change", { itemId: x.plain, dependsOn: [x.secret] })).status).toBe(200);
    const item = async (http: typeof alex) => JSON.parse((await http("GET", "/api/projects/items")).text).items.find((i: any) => i.itemId === x.plain);
    expect(await item(alex)).toMatchObject({ dependsOn: [], unmetDependencies: [], isBlocked: true });
    expect(await item(jordan)).toMatchObject({ dependsOn: [x.secret] });
    // Someone who was never told of it cannot name it, nor remove it by leaving it out.
    expect((await alex("POST", "/api/projects/items/change", { itemId: x.plain, dependsOn: [x.secret] })).status).toBeGreaterThanOrEqual(400);
    expect((await alex("POST", "/api/projects/items/change", { itemId: x.plain, dependsOn: [] })).status).toBe(200);
    expect((await item(jordan)).dependsOn).toEqual([x.secret]);
  });

  it("are not shown by a second item with the same key", async () => {
    const x = await assigned(), jordan = await x.call("jordan-demo"), alex = await x.call("alex-demo");
    const made = await jordan("POST", "/api/projects/items", { projectId: "reader", title: "Salary report", repo: CLOSED, externalKey: "k-1" });
    expect(made.status).toBe(200);
    const taken = await alex("POST", "/api/projects/items", { projectId: "reader", title: "Mine", externalKey: "k-1" });
    expect(taken.status).toBe(409); expect(JSON.parse(taken.text)).toEqual({ ok: false, error: "external_key_in_use" });
    const again = await jordan("POST", "/api/projects/items", { projectId: "reader", title: "Salary report", repo: CLOSED, externalKey: "k-1" });
    expect(JSON.parse(again.text)).toMatchObject({ ok: true, item: { title: "Salary report" } });
  });

  it("are not touched or shown by bringing in a whole project", async () => {
    const x = await assigned(), jordan = await x.call("jordan-demo"), alex = await x.call("alex-demo");
    const sync = (http: typeof alex, items: unknown[]) => http("POST", "/api/projects/sync", { schemaVersion: PROJECT_CONTRACT_VERSION, project: { projectId: "reader", name: "Reader" }, items });
    const made = await sync(jordan, [{ externalKey: "pay", title: "Salary export", repo: CLOSED }, { externalKey: "list", title: "Show the list", repo: OPEN, dependsOn: ["pay"] }]);
    expect(made.status).toBe(200);
    const { pay, list } = JSON.parse(made.text).itemMap;
    const taken = await sync(alex, [{ externalKey: "pay", title: "Mine" }]);
    expect(taken.status).toBe(409); expect(taken.text).not.toMatch(SECRET); expect(taken.text).not.toContain(pay);
    expect((await sync(alex, [{ externalKey: "new", title: "x", repo: CLOSED }])).status).toBe(404);
    const again = await sync(alex, [{ externalKey: "list", title: "Show the whole list", repo: OPEN, dependsOn: [] }]);
    expect(again.status).toBe(200); expect(again.text).not.toMatch(/salar/i); expect(again.text).not.toContain(pay);
    const item = JSON.parse((await jordan("GET", "/api/projects/items")).text).items.find((i: any) => i.itemId === list);
    expect(item).toMatchObject({ title: "Show the whole list", dependsOn: [pay] });
  });

  it("are not shown by announcing work on the same files", async () => {
    const x = await assigned(), post = async (login: string) => (await (await x.call(login))("POST", "/api/intents", { repo: CLOSED, what: "Tidy up", files: ["src/salary.ts"], branch: `tidy-${login}` })).text;
    await post("jordan-demo");
    const mine = await post("alex-demo");
    expect(JSON.parse(mine)).toMatchObject({ ok: true, overlaps: [] }); expect(mine).not.toContain("jordan-demo");
    await answer(x.t, "sam", CLOSED, "write");
    expect(JSON.parse(await post("sam")).overlaps.length).toBeGreaterThan(0);
  });

  it("leave no request to answer once they are closed", async () => {
    const x = await assigned();
    await answer(x.t, "alex-demo", CLOSED, "write");
    await x.jordanAgent.act("item.release", { id: x.secret }); await x.alexAgent.act("item.start", { id: x.secret });
    await x.jordanAgent.act("item.takeover", { id: x.secret });
    const [r] = (await x.alex.read("request.list")).requests; expect(r).toBeTruthy();
    await answer(x.t, "alex-demo", CLOSED);
    expect((await x.alex.read("request.list")).requests).toEqual([]);
    const no = await x.alexAgent.act("request.answer", { request: r.id, answer: "done" });
    expect(no).toMatchObject({ ok: false, status: 404 }); expect(JSON.stringify(no)).not.toMatch(SECRET);
  });
});

describe("work that waits for a closed assignment", () => {
  /** reader-app's assignment waits for payroll's, which alex may not see. */
  async function waiting() {
    const x = await assigned();
    await x.t.run(async (ctx) => { const row = (await ctx.db.query("work_items").collect()).find((i) => i.itemId === x.plain)!; await ctx.db.patch(row._id, { dependsOn: [x.secret] }); });
    return x;
  }

  it("cannot be started by any way, and says only that it waits", async () => {
    const x = await waiting(), http = await x.call("alex-demo");
    const claim = await http("POST", "/api/projects/items/claim", { itemId: x.plain });
    expect(claim.status).toBe(409); expect(JSON.parse(claim.text)).toMatchObject({ error: "unmet_dependencies", unmetDependencies: [] });
    const web = await x.t.mutation(api.web.claimWorkItem, { session: x.alex.session, itemId: x.plain });
    expect(web).toMatchObject({ ok: false, error: "unmet_dependencies" });
    const start = await x.alexAgent.act("item.start", { id: x.plain }), take = await x.alexAgent.act("item.takeover", { id: x.plain }), next = await x.alexAgent.act("item.next");
    expect(start).toMatchObject({ ok: false, error: "waits", say: "“Store articles” waits for other work.", waitsOn: [] });
    expect(take).toMatchObject({ ok: false, error: "waits", waitsOn: [] });
    expect(next).toMatchObject({ id: null, passed: [{ id: x.plain, why: "waits for other work" }] });
    expect((await x.alex.read("item.show", { id: x.plain })).item).toMatchObject({ next: { kind: "wait", text: "Waits for other work" }, waitsOn: [] });
    for (const r of [claim, web, start, take, next]) { expect(JSON.stringify(r)).not.toMatch(/salar/i); expect(JSON.stringify(r)).not.toContain(x.secret); }
    // Someone who may see it is told what it is.
    expect((await x.jordan.read("item.show", { id: x.plain })).item.waitsOn).toMatchObject([{ id: x.secret, title: "Fix salary rounding" }]);
  });

  it("can start once that is done", async () => {
    const take = async (go: (x: Assigned) => Promise<any>) => { const x = await waiting(); await x.jordanAgent.act("item.done", { id: x.secret, summary: "Rounded" }); return { x, r: await go(x) }; };
    const { x, r } = await take((x) => x.alexAgent.act("item.next"));
    expect(r).toMatchObject({ ok: true, id: x.plain });
    expect((await take((x) => x.alexAgent.act("item.takeover", { id: x.plain }))).r.ok).toBe(true);
    expect((await take(async (x) => (await x.call("alex-demo"))("POST", "/api/projects/items/claim", { itemId: x.plain }))).r.status).toBe(200);
  });
});

describe("finishing an assignment with a pull request in a closed repository", () => {
  const url = (repo: string, n: number) => `https://github.com/example-org/${repo}/pull/${n}`;
  /** payroll and reader-app each have an open (1), a merged (2) and a closed (3) pull request. Number 99 does not exist. */
  async function withPrs() {
    const x = await assigned();
    await x.t.run(async (ctx) => {
      for (const repo of [CLOSED, OPEN]) for (const [n, state] of [[1, "open"], [2, "merged"], [3, "closed"]] as const) await ctx.db.insert("pull_requests", { tenant: "acme", repo, number: n, url: url(repo, n), title: "Salary", author: "jordan-demo", branch: "b", headSha: "c".repeat(40), state, checks: [], reviews: [], openedAt: 1, updatedAt: 1 } as any);
    });
    let made = 0;
    /** What one try tells, with everything that differs between any two assignments left out. */
    const done = async (who: Hand, prs: string[], linked: string[] = []) => {
      const id = await x.add(`${["Export the notes", "Tune playback speed", "Widget for tablets", "Larger headings", "Keyboard shortcuts", "Share a quote", "Night colours", "Podcast queue"][made++]}`, { fresh: true });
      await who.act("item.start", { id });
      if (linked.length) await x.t.run(async (ctx) => { const row = (await ctx.db.query("work_items").collect()).find((i) => i.itemId === id)!; await ctx.db.patch(row._id, { linkedPrUrls: linked }); });
      const r = await who.act("item.done", { id, summary: "Done", ...(prs[0] ? { pr: prs[0] } : {}) }), { item, prs: shown } = await who.read("item.show", { id });
      return { r, item, tells: { ok: r.ok, error: r.error, url: r.url, proof: r.proof, say: r.say?.replace(item.title, "it"), state: item.state, kind: item.proof?.kind, shown } };
    };
    return { ...x, done };
  }

  it.each(NO)("tells nothing about it, guessed or linked before, when GitHub's answer is: %s", async (_n, level, age) => {
    const x = await withPrs(); await answer(x.t, "alex-demo", CLOSED, level, age);
    const none = await x.done(x.alexAgent, [url(CLOSED, 99)]);
    expect(none.tells).toMatchObject({ ok: true, proof: "said", state: "done", kind: "said", shown: [] });
    for (const n of [1, 2, 3]) expect([n, (await x.done(x.alexAgent, [url(CLOSED, n)])).tells]).toEqual([n, none.tells]);
    for (const n of [1, 2]) expect([n, (await x.done(x.alexAgent, [], [url(CLOSED, n)])).tells]).toEqual([n, none.tells]);
  });

  it("does not let it stand in the way of, or replace, a pull request the caller may open", async () => {
    const x = await withPrs();
    expect((await x.done(x.alexAgent, [url(OPEN, 2)], [url(CLOSED, 1)])).item.proof).toMatchObject({ kind: "merged", ref: url(OPEN, 2) });
    expect((await x.done(x.alexAgent, [url(OPEN, 1)], [url(CLOSED, 2)])).r).toMatchObject({ ok: false, error: "not_merged", url: url(OPEN, 1) });
  });

  it("still proves and refuses for someone who may open it", async () => {
    const x = await withPrs();
    for (const repo of [CLOSED, OPEN]) {
      expect((await x.done(x.jordanAgent, [url(repo, 2)])).tells).toMatchObject({ ok: true, proof: "merged", kind: "merged" });
      expect((await x.done(x.jordanAgent, [url(repo, 1)])).r).toMatchObject({ ok: false, error: "not_merged", url: url(repo, 1) });
      expect((await x.done(x.jordanAgent, [url(repo, 3)])).tells).toMatchObject({ ok: true, proof: "said" });
    }
  });
});

describe("announced work in a closed repository, reached by its id", () => {
  const states = (x: Assigned) => x.t.run(async (ctx) => (await ctx.db.query("intents").collect()).find((i) => i.intentId === x.intent)!);

  it.each(NO)("is neither shown nor changed when GitHub's answer is: %s", async (_n, level, age) => {
    const x = await assigned(), http = await x.call("alex-demo"), before = await states(x);
    await answer(x.t, "alex-demo", CLOSED, level, age);
    for (const [path, body] of [["/api/intents/touch", { intentId: x.intent, what: "Mine now" }], ["/api/intents/drop", { intentId: x.intent }], ["/api/intents", { intentId: x.intent, repo: OPEN, what: "Mine now" }]] as const) {
      const r = await http("POST", path, body);
      expect([path, r.status, JSON.parse(r.text)]).toEqual([path, 404, { ok: false, error: "intent_not_found" }]);
    }
    const landed = await http("POST", "/api/landings", { repo: OPEN, prUrl: "https://github.com/example-org/reader-app/pull/3", whatExists: "Mine", auto: true, intentId: x.intent, workItemId: x.secret });
    expect(landed.status).toBe(200); expect(landed.text).not.toMatch(/salar/i); expect(JSON.parse(landed.text)).not.toHaveProperty("closedIntentId");
    expect(await states(x)).toEqual(before);
    const item = await x.t.run(async (ctx) => (await ctx.db.query("work_items").collect()).find((i) => i.itemId === x.secret)!);
    expect(item.linkedLandingIds).toEqual([]);
  });

  it("stays open to who may see it, and to what GitHub reports about anyone", async () => {
    const x = await assigned(), http = await x.call("jordan-demo");
    expect((await http("POST", "/api/intents/touch", { intentId: x.intent, files: ["src/salary.ts"] })).status).toBe(200);
    await answer(x.t, "jordan-demo", CLOSED);
    const who = { actor: "jordan-demo/codex", login: "jordan-demo", tenant: "acme", intentId: x.intent };
    expect(await x.t.mutation(internal.intents.touchIntent, { ...who, files: [] })).toBeNull();
    expect((await x.t.mutation(internal.intents.touchIntent, { ...who, files: [], fromGithub: true }))?.intent.intentId).toBe(x.intent);
    const landing = { ...who, repo: CLOSED, prUrl: "https://github.com/example-org/payroll/pull/8", whatExists: "Done" };
    expect((await x.t.mutation(internal.landings.recordLanding, { ...landing, auto: true, fromGithub: true })).closedIntentId).toBe(x.intent);
  });

  it("is not replayed to someone who sends the same task again", async () => {
    const x = await assigned(), body = { repo: CLOSED, what: "Salary import", source: "steward", task: "t-1" };
    const post = async (login: string) => (await x.call(login))("POST", "/api/intents", body);
    expect((await post("jordan-demo")).status).toBe(200); expect((await post("jordan-demo")).status).toBe(200);
    const other = await post("alex-demo");
    expect(other.status).toBe(404); expect(other.text).not.toMatch(/salar/i);
  });

  it("is left out of a project whose open assignment links to it", async () => {
    const x = await assigned();
    await x.t.run(async (ctx) => {
      const row = (await ctx.db.query("work_items").collect()).find((i) => i.itemId === x.plain)!, url = "https://github.com/example-org/payroll/pull/9";
      await ctx.db.patch(row._id, { linkedIntentIds: [x.intent], linkedLandingIds: ["l900"], linkedPrUrls: [url] });
      await ctx.db.insert("pull_requests", { tenant: "acme", repo: CLOSED, number: 9, url, title: "Salary", author: "jordan-demo", branch: "b", headSha: "c".repeat(40), state: "open", checks: [], reviews: [], openedAt: 1, updatedAt: 1 } as any);
    });
    const show = async (who: typeof x.alex) => (await x.t.query(api.web.projectDetail, { session: who.session, projectId: "reader" })) as any;
    expect(await show(x.jordan)).toMatchObject({ linkedIntents: [{ intentId: x.intent }], linkedLandings: [{ landingId: "l900" }] });
    expect(await show(x.alex)).toMatchObject({ linkedIntents: [], linkedLandings: [] });
    const http = await (await x.call("alex-demo"))("GET", "/api/projects/show?project=reader");
    expect(JSON.parse(http.text)).toMatchObject({ linkedIntents: [], linkedLandings: [] }); expect(http.text).not.toMatch(/salar/i);
    expect((await x.jordan.read("item.show", { id: x.plain })).prs).toHaveLength(1);
    expect((await x.alex.read("item.show", { id: x.plain })).prs).toEqual([]);
  });
});

describe("assignments of a repository GitHub does not decide about", () => {
  it("stay open to the organization when nobody connected it, except to who was refused", async () => {
    const x = await team(), id = await x.add("Store articles");
    for (const who of [x.alex, x.jordan, x.samAgent]) expect((await who.read("item.show", { id })).ok).toBe(true);
    await answer(x.t, "sam", OPEN, "none", OLD);
    expect((await x.samAgent.read("item.show", { id })).ok).toBe(false);
  });

  it("follow GitHub's answer also after knowledge was disconnected", async () => {
    const x = await assigned();
    await x.t.run(async (ctx) => { for (const s of await ctx.db.query("vault_sources").collect()) await ctx.db.patch(s._id, { state: "disconnected" }); });
    await x.t.mutation(internal.vaultSync.forget, { tenant: "acme", repo: CLOSED });
    expect((await x.jordan.read("item.show", { id: x.secret })).ok).toBe(true);
    expect((await x.alex.read("item.show", { id: x.secret })).ok).toBe(false);
    expect((await x.t.query(internal.vaultSync.accessPlan, { tenant: "acme" })).repos.map((r) => r.repo).sort()).toEqual([CLOSED, OPEN].sort());
    expect(await x.t.query(internal.vaultSync.tenants, {})).toEqual(["acme"]);
  });
});

// ---- keeping answers current ------------------------------------------------------

describe("the round that ends old answers", () => {
  const rows = (t: T) => t.run((ctx) => ctx.db.query("repo_access").collect());
  const fill = (t: T, n: number, level: string, age: number, tag: string) => t.run(async (ctx) => { for (let i = 0; i < n; i++) await ctx.db.insert("repo_access", { tenant: "acme", repo: `${tag}-${i}`, login: "sam", level, checkedAt: Date.now() - age } as any); });
  afterEach(() => { vi.useRealTimers(); });

  it("is not held up by old refusals, so an open page closes", async () => {
    const x = await assigned();
    await fill(x.t, 600, "none", 9 * OLD, "refused");
    await answer(x.t, "alex-demo", CLOSED, "write", OLD);
    expect((await x.t.mutation(internal.ops.sweep, {})).access).toBe(1);
    const left = await rows(x.t);
    expect(left.some((r) => r.login === "alex-demo" && r.repo === CLOSED)).toBe(false);
    expect(left.filter((r) => r.level === "none")).toHaveLength(600);
    expect(left.some((r) => r.login === "jordan-demo" && r.repo === CLOSED)).toBe(true);
  });

  it("ends every old answer, however many and whatever the level", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    const t = createTestBackend();
    await fill(t, 620, "read", OLD, "many");
    for (const level of ["write", "maintain", "admin"]) await fill(t, 1, level, ACCESS_TTL_MS + 1000, level);
    await fill(t, 1, "read", 1000, "fresh");
    await t.mutation(internal.ops.sweep, {}); await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await rows(t)).map((r) => r.repo)).toEqual(["fresh-0"]);
  });
});

describe("asking GitHub in time", () => {
  beforeEach(() => { withApp(); vi.useFakeTimers({ toFake: ["setTimeout"] }); });
  afterEach(() => { withoutApp(); vi.useRealTimers(); });
  const github = () => {
    const gh = fakeGithub({ [OPEN]: { commits: [], can: { "alex-demo": "admin", "jordan-demo": "read", "robin-demo": "read" } } });
    gh.commit(OPEN, { "README.md": "# Reader app\n\nReads articles.\n" });
    return gh;
  };

  it("asks about everyone before the first reading closes a repository", async () => {
    const x = await team(), id = await x.add("Store articles"); github();
    await x.alex.act("know.connect", { repo: OPEN });
    await x.t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await x.jordan.read("item.show", { id })).ok).toBe(true);
    expect((await x.samAgent.read("item.show", { id })).ok).toBe(false);
  });

  it("asks about someone who signs in for the first time", async () => {
    const x = await team(), id = await x.add("Store articles"); github();
    await x.alex.act("know.connect", { repo: OPEN });
    await x.t.finishAllScheduledFunctions(vi.runAllTimers);
    const robin = await person(x.t, "robin-demo"), eve = await agent(x.t, "eve-demo");
    expect((await robin.read("item.show", { id })).ok).toBe(false);
    await x.t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await robin.read("item.show", { id })).ok).toBe(true);
    expect((await eve.read("item.show", { id })).ok).toBe(false);
  });
});
