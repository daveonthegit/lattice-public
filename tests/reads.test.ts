// What a page reads, and what makes an open page read it all again. A page loads
// again when a row it read is written, so a round that found nothing new must
// write nothing, and what must close still closes at once.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import * as ops from "../convex/ops";
import * as web from "../convex/web";
import { ACCESS_TTL_MS } from "../convex/lib/access";
import { HOUR_MS } from "../convex/lib/constants";
import { sha256Hex } from "../convex/lib/ids";
import { remember } from "../convex/lib/remember";
import * as vaultSync from "../convex/vaultSync";
import { fakeGithub, withApp, withoutApp } from "./fakeGithub";
import { createAuthedUser, createTestBackend } from "./helpers";
import { person, team } from "./team";

type T = ReturnType<typeof createTestBackend>;
const { RENEW_MS, ROSTER_MS } = vaultSync;
const REPOS = ["reader-app", "payroll", "sync-service"], LOGINS = ["alex-demo", "jordan-demo", "sam"];
const TABLES = ["repo_access", "vault_sources", "vault_pages", "vault_texts", "work_items", "tokens", "sessions"] as const;
const dump = (t: T, tables: readonly string[] = TABLES) => t.run(async (ctx) => Object.fromEntries(await Promise.all(tables.map(async (x) => [x, await ctx.db.query(x as "repo_access").collect()] as const))));
const rows = (t: T) => t.run((ctx) => ctx.db.query("repo_access").collect());
const levelOf = async (t: T, repo: string, login: string) => (await rows(t)).find((r) => r.repo === repo && r.login === login)?.level;
/** Every answer was given this long ago. */
const age = (t: T, ms: number) => t.run(async (ctx) => { for (const r of await ctx.db.query("repo_access").collect()) await ctx.db.patch(r._id, { checkedAt: Date.now() - ms }); });

/** The table of every row that is written meanwhile. The same value written again counts too: it also makes open pages load again. */
async function writes(run: () => Promise<unknown>): Promise<string[]> {
  const db = (globalThis as unknown as { Convex: { asyncSyscall: (op: string, args: string) => Promise<string> } }).Convex, real = db.asyncSyscall, seen: string[] = [];
  db.asyncSyscall = (op, args) => {
    if (["1.0/insert", "1.0/shallowMerge", "1.0/replace", "1.0/remove"].includes(op)) { const a = JSON.parse(args); seen.push(a.table ?? String(a.id).split(";")[1]); }
    return real(op, args);
  };
  try { await run(); } finally { db.asyncSyscall = real; }
  return seen.sort();
}

async function connected() {
  const x = await team();
  const gh = fakeGithub(Object.fromEntries(REPOS.map((r) => [r, { commits: [], can: Object.fromEntries(LOGINS.map((l) => [l, "write"])), required: true, rules: [] }])));
  for (const r of REPOS) gh.commit(r, { "README.md": `# ${r}\n\nWhat ${r} does, see \`src/a.ts\`.\n`, "docs/one.md": `# One in ${r}\n\nThe first page.\n`, "docs/two.md": `# Two in ${r}\n\nThe second page.\n`, "src/a.ts": "1" });
  vi.useFakeTimers({ toFake: ["setTimeout"] });
  for (const repo of REPOS) await x.alex.act("know.connect", { repo });
  await x.t.finishAllScheduledFunctions(vi.runAllTimers);
  const refresh = (more: object = {}) => x.t.action(internal.vaultSync.refreshAccess, { tenant: "acme", ...more });
  const sync = (repo = REPOS[0]!) => x.t.action(internal.vaultSync.syncRepo, { tenant: "acme", repo });
  return { ...x, gh, refresh, sync };
}
/** Runs something in the middle of a round, at the first answer about this person. */
function during(login: string, then: () => Promise<unknown>) {
  const real = globalThis.fetch; let done = false;
  vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
    const reply = await real(input, init);
    if (!done && String(input).includes(`/collaborators/${login}/`)) { done = true; await then(); }
    return reply;
  });
}

describe("the hourly round about access", () => {
  beforeEach(withApp);
  afterEach(() => { withoutApp(); vi.useRealTimers(); });

  it("asks about everyone and writes nothing when nothing changed", async () => {
    const x = await connected();
    await age(x.t, HOUR_MS);
    const before = await dump(x.t);
    expect(before.repo_access).toHaveLength(9);
    expect(await writes(async () => { for (const _ of [1, 2]) expect(await x.refresh()).toEqual({ checked: 9 }); })).toEqual([]);
    expect(await dump(x.t)).toEqual(before);
  });

  it("writes unchanged answers again well before they run out, all at one time", async () => {
    const x = await connected();
    await age(x.t, RENEW_MS + 1000);
    const start = Date.now(), kept: unknown[] = [];
    await (vaultSync.refreshAccess as unknown as { _handler: (ctx: unknown, a: object) => Promise<unknown> })._handler({
      runQuery: (f: any, a: any) => x.t.query(f, a),
      runMutation: (f: any, a: any) => { kept.push(a); return x.t.mutation(f, a); },
    }, { tenant: "acme" });
    expect(kept).toHaveLength(1);
    expect((await rows(x.t)).filter((r) => r.checkedAt >= start)).toHaveLength(9);
    // Two rounds that fail in a row do not hide anything.
    expect(RENEW_MS + 3 * HOUR_MS).toBeLessThan(ACCESS_TTL_MS);
  });

  it("closes what GitHub withdrew, and touches no other answer", async () => {
    const x = await connected(), id = await x.add("Pay everyone", { repo: "payroll" });
    await age(x.t, HOUR_MS);
    const others = (all: Awaited<ReturnType<typeof rows>>) => all.filter((r) => !(r.repo === "payroll" && r.login === "jordan-demo"));
    const before = others(await rows(x.t));
    expect((await x.jordan.read("item.show", { id })).ok).toBe(true);
    delete x.gh.repos.payroll!.can["jordan-demo"];
    await x.refresh();
    expect(await levelOf(x.t, "payroll", "jordan-demo")).toBe("none");
    for (const hand of [x.jordan, x.jordanAgent]) {
      expect((await hand.read("item.show", { id })).ok).toBe(false);
      expect(JSON.stringify(await hand.read("stack.list"))).not.toContain("Pay everyone");
    }
    expect((await x.alex.read("item.show", { id })).ok).toBe(true);
    expect(others(await rows(x.t))).toEqual(before);
    // And back again, in the next round.
    x.gh.repos.payroll!.can["jordan-demo"] = "read";
    await x.refresh();
    expect(await levelOf(x.t, "payroll", "jordan-demo")).toBe("read");
    expect((await x.jordan.read("item.show", { id })).ok).toBe(true);
  });

  it("closes a withdrawn access before it asks about the next repository", async () => {
    const x = await connected();
    await age(x.t, HOUR_MS);
    delete x.gh.repos.payroll!.can["sam"];
    let seen: string | undefined;
    const real = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
      if (seen === undefined && String(input).includes("/reader-app/collaborators/")) seen = await levelOf(x.t, "payroll", "sam");
      return real(input, init);
    });
    await x.refresh();
    expect(seen).toBe("none");
  });

  it("drops an answer that GitHub's report of a change overtook, and asks again", async () => {
    const x = await connected();
    // The round hears "write", then GitHub reports that this person is out, and only then is the round kept.
    await age(x.t, RENEW_MS + 1000);
    during("jordan-demo", async () => {
      for (const r of REPOS) delete x.gh.repos[r]!.can["jordan-demo"];
      await x.t.mutation(internal.vaultSync.accessChanged, { tenant: "acme", login: "jordan-demo" });
    });
    await x.refresh();
    const now = (await rows(x.t)).filter((r) => r.login === "jordan-demo");
    expect(now.filter((r) => r.level !== "none")).toEqual([]);
    // Everyone else was renewed all the same.
    expect((await rows(x.t)).filter((r) => r.login !== "jordan-demo" && Date.now() - r.checkedAt < HOUR_MS)).toHaveLength(6);
    await x.t.finishAllScheduledFunctions(vi.runAllTimers);
    for (const r of REPOS) expect(await levelOf(x.t, r, "jordan-demo")).toBe("none");
  });

  it("never opens anything with an answer older than the one it has", async () => {
    const x = await connected(), now = Date.now();
    const set = (level: "none" | "read" | "write", at: number) => x.t.mutation(internal.vaultSync.setAccess, { tenant: "acme", rows: [{ repo: "payroll", login: "sam", level, at }] });
    await set("none", now + 1000);
    await set("write", now + 500);
    expect(await levelOf(x.t, "payroll", "sam")).toBe("none");
    await set("write", now + 2000);
    expect(await levelOf(x.t, "payroll", "sam")).toBe("write");
    // An older no still closes.
    await set("none", now + 1500);
    expect(await levelOf(x.t, "payroll", "sam")).toBe("none");
  });

  it("lets answers run out when GitHub cannot repeat them", async () => {
    const x = await connected(), id = await x.add("Pay everyone", { repo: "payroll" });
    await age(x.t, ACCESS_TTL_MS + 1000);
    x.gh.fail(true);
    await x.refresh();
    expect((await x.jordan.read("item.show", { id })).ok).toBe(false);
    expect((await x.t.mutation(internal.ops.sweep, {})).access).toBe(9);
  });

  it("finds everyone a few times a day, and whoever signed in every time", async () => {
    const x = await connected();
    const listAge = (ms: number) => x.t.run(async (ctx) => { for (const r of await ctx.db.query("rosters").collect()) await ctx.db.patch(r._id, { at: Date.now() - ms }); });
    await x.refresh({ hourly: true });
    const plan = async () => { const p = await x.t.query(internal.vaultSync.accessPlan, { tenant: "acme", hourly: true }); return { whole: p.whole, logins: p.logins.sort() }; };
    expect(await plan()).toEqual({ whole: false, logins: LOGINS });
    await person(x.t, "robin-demo");
    expect(await plan()).toEqual({ whole: false, logins: ["alex-demo", "jordan-demo", "robin-demo", "sam"] });
    // Someone who was only named has nothing open until the next whole list.
    await x.t.run(async (ctx) => { const i = (await ctx.db.query("projects").first())!; await ctx.db.patch(i._id, { lead: "kim-demo" }); });
    expect((await plan()).logins).not.toContain("kim-demo");
    await listAge(ROSTER_MS);
    expect(await plan()).toMatchObject({ whole: true, logins: expect.arrayContaining(["kim-demo", "robin-demo"]) });
    // Every other round asks about everyone there is now.
    await listAge(0);
    expect((await x.t.query(internal.vaultSync.accessPlan, { tenant: "acme" })).logins).toContain("kim-demo");
  });
});

describe("looking at a repository again", () => {
  beforeEach(withApp);
  afterEach(() => { withoutApp(); vi.useRealTimers(); });

  it("writes no page and no repository when no commit is new, and still says when it looked", async () => {
    const x = await connected();
    await x.t.run(async (ctx) => { for (const s of await ctx.db.query("vault_sources").collect()) await ctx.db.patch(s._id, { syncedAt: Date.now() - 7 * HOUR_MS }); });
    expect(await x.t.query(internal.vaultSync.oldSources, { tenant: "acme" })).toHaveLength(3);
    const before = await dump(x.t), start = Date.now();
    await x.t.run(async (ctx) => { for (const p of await ctx.db.query("repo_profiles").collect()) await ctx.db.patch(p._id, { requiredChecks: undefined, requiredCheckedAt: 1 }); });
    x.gh.calls.length = 0;
    expect(await writes(async () => expect(await x.sync()).toEqual({ ok: true, read: 0 }))).toEqual(["repo_profiles", "stamps"]);
    expect(await dump(x.t)).toEqual(before);
    expect(x.gh.calls.filter((c) => c.includes("/git/"))).toEqual([]);
    const shown = (await x.alex.read("know.sources")).sources.find((s: { repo: string }) => s.repo === REPOS[0]);
    expect(shown).toMatchObject({ state: "ready", pages: 3 }); expect(shown.syncedAt).toBeGreaterThanOrEqual(start);
    expect(await x.t.query(internal.vaultSync.oldSources, { tenant: "acme" })).toHaveLength(2);
    // The checks GitHub waits for can change without a commit.
    const rules = await x.t.run(async (ctx) => (await ctx.db.query("repo_profiles").collect()).find((p) => p.repo === REPOS[0]));
    expect(rules).toMatchObject({ required: true, requiredChecks: { branch: "main", names: ["lattice-safeguards"] } }); expect(rules!.requiredCheckedAt).toBeGreaterThanOrEqual(start);
  });

  it("writes only the pages that changed when a commit is new", async () => {
    const x = await connected(), t0 = await dump(x.t, ["vault_pages"]);
    x.gh.commit(REPOS[0]!, { "docs/one.md": "# One in reader-app\n\nNew words.\n" });
    // The page that was read, once. The others are not written again.
    expect((await writes(async () => expect(await x.sync()).toEqual({ ok: true, read: 1 }))).filter((w) => w === "vault_pages")).toHaveLength(1);
    const t1 = await dump(x.t, ["vault_pages"]);
    const changed = t1.vault_pages!.filter((p, n) => JSON.stringify(p) !== JSON.stringify(t0.vault_pages![n])) as unknown as Array<{ path: string }>;
    expect(changed.map((p) => p.path)).toEqual(["docs/one.md"]);
  });

  it("closes a repository whose connector lost it, also without a new commit", async () => {
    const x = await connected();
    delete x.gh.repos["reader-app"]!.can["alex-demo"];
    expect(await x.sync()).toMatchObject({ ok: false });
    expect((await dump(x.t)).vault_sources!.find((s) => s.repo === "reader-app")).toMatchObject({ state: "failed" });
  });

  it("goes on with a whole read after one that failed", async () => {
    const x = await connected();
    x.gh.fail(true);
    expect((await x.sync()).ok).toBe(false);
    x.gh.fail(false);
    expect(await x.sync()).toEqual({ ok: true, read: 0 });
    const s = (await dump(x.t)).vault_sources!.find((r) => r.repo === "reader-app") as unknown as { state: string; error?: string };
    expect(s.state).toBe("ready"); expect(s.error).toBeUndefined();
  });
});

describe("an agent that calls", () => {
  it("does not write its sign-in, and the list still says when it was last used", async () => {
    const t = createTestBackend(), a = await createAuthedUser(t, "alex-demo", "codex", "acme");
    const before = await dump(t, ["tokens"]), tokenHash = await sha256Hex(a.token), later = Date.now() + 90_000;
    expect(await writes(async () => { for (const now of [later, later + 5000]) expect(await t.mutation(internal.auth.verifyToken, { tokenHash, agent: "codex", now })).toMatchObject({ login: "alex-demo" }); })).not.toContain("tokens");
    expect(await dump(t, ["tokens"])).toEqual(before);
    const list = await (await t.fetch("/api/signins", { headers: a.headers })).json();
    expect(JSON.stringify(list)).toMatch(new RegExp(String(later + 5000)));
    // A sign-in that was ended is refused at the very next call.
    await t.run(async (ctx) => { const r = (await ctx.db.query("tokens").first())!; await ctx.db.patch(r._id, { revokedAt: 1 }); });
    expect(await t.mutation(internal.auth.verifyToken, { tokenHash, agent: "codex" })).toBeNull();
  });

  it("that watches each minute is written every other minute, and never counts as away", async () => {
    const { t, alexAgent } = await team(), t0 = Date.now(), wrote = new Set<number>();
    for (let n = 0; n < 12; n++) {
      const now = t0 + n * 60_000;
      await alexAgent.act("work.take", { runner: "desk", every: 60 }, { now });
      const r = (await t.run((ctx) => ctx.db.query("runners").first()))!;
      wrote.add(r.at);
      expect(r.until - now).toBeGreaterThanOrEqual(3 * 60_000);
    }
    expect(wrote.size).toBe(6);
  });
});

describe("one page", () => {
  /** The database of a query, with a note of everything that is asked of it. */
  function noted<C extends { db: any }>(ctx: C) {
    const asked: string[] = [], end = (key: string, q: any): any => new Proxy(q, { get: (o, k) => {
      if (k === "order") return (by: string) => end(`${key} ${by}`, o.order(by));
      if (["collect", "take", "first"].includes(String(k))) return (n?: number) => { asked.push(`${key} ${String(k)} ${n ?? ""}`); return o[k](n); };
      const v = o[k]; return typeof v === "function" ? v.bind(o) : v;
    } });
    const query = (table: string) => ({ ...end(table, ctx.db.query(table)), withIndex: (index: string, range?: (q: any) => any) => {
      const said: unknown[] = [], q: any = new Proxy({}, { get: (_, how) => (field: string, v: unknown) => { said.push([how, field, v]); return q; } });
      range?.(q);
      return end(`${table} ${index} ${JSON.stringify(said)}`, ctx.db.query(table).withIndex(index, range));
    } });
    return { asked, ctx: { ...ctx, db: { get: (id: string) => ctx.db.get(id), normalizeId: (...a: [string, string]) => ctx.db.normalizeId(...a), system: ctx.db.system, query } } };
  }

  it("asks the database for each list once, and shows the same as before", async () => {
    const x = await team();
    for (let n = 0; n < 5; n++) await x.add(`Assignment ${n}`);
    const { session } = x.alex, screens: Array<[string, unknown, object]> = [
      ["shell", web.shell, { session }],
      ...["inbox.list", "project.mine", "stack.list"].map((op) => [op, ops.read, { session, op, args: {} }] as [string, unknown, object]),
      ["the agent", ops.readAs, { tenant: "acme", login: "alex-demo", actor: "alex-demo/claude", op: "stack.list", args: {} }],
    ];
    for (const [name, fn, args] of screens) {
      const { asked, value } = await x.t.run(async (ctx) => { const n = noted(ctx); return { value: await (fn as { _handler: (c: unknown, a: object) => Promise<{ ok: boolean }> })._handler(n.ctx, args), asked: n.asked }; });
      expect(value.ok, name).toBe(true);
      expect(asked.length, name).toBeGreaterThan(3);
      expect(asked.filter((k, n) => asked.indexOf(k) !== n), name).toEqual([]);
    }
    expect((await x.t.query(api.web.shell, { session })).ok).toBe(true);
  });

  it("gives every caller its own list, keeps different questions apart, and refuses to remember for a write", async () => {
    const x = await team();
    for (let n = 0; n < 4; n++) await x.add(`Assignment ${n}`);
    await x.t.run(async (ctx) => {
      const { insert: _i, patch: _p, replace: _r, delete: _d, ...db } = ctx.db as any, r = remember({ db: { ...db, query: (t: string) => (ctx.db as any).query(t), get: (id: never) => ctx.db.get(id) } } as any) as unknown as typeof ctx;
      const all = (tenant: string) => r.db.query("work_items").withIndex("by_tenant_project", (q) => q.eq("tenant", tenant));
      const first = await all("acme").collect();
      expect(first).toHaveLength(4);
      first.length = 0;
      expect(await all("acme").collect()).toEqual(await ctx.db.query("work_items").withIndex("by_tenant_project", (q) => q.eq("tenant", "acme")).collect());
      expect(await all("example-org").collect()).toEqual([]);
      expect(await all("acme").take(2)).toHaveLength(2);
      expect((await all("acme").order("desc").first())!._id).toBe((await all("acme").collect()).at(-1)!._id);
      expect((await all("acme").first())!._id).toBe((await all("acme").collect())[0]!._id);
      expect(() => remember({ db: ctx.db } as any)).toThrow("Only a query");
    });
  });
});
