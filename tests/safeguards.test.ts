// The server's half of the safeguards: who may decide, what must be proved
// first, and what a report is allowed to claim.
import { describe, expect, it } from "vitest";
import { internal } from "../convex/_generated/api";
import { badRule } from "../convex/lib/guards";
import { briefly } from "../convex/lib/ops/brief";
import { createTestBackend } from "./helpers";
import { agent, person, type Hand } from "./team";

const DAY = 86_400_000, REPO = "reader-app";
const sha = (c: string) => c.repeat(40);
type T = ReturnType<typeof createTestBackend>;

async function setup() {
  const t = createTestBackend();
  const alex = await person(t, "alex-demo"), jordan = await person(t, "jordan-demo"), alexAgent = await agent(t, "alex-demo"), jordanAgent = await agent(t, "jordan-demo", "codex");
  await t.run(async (ctx) => {
    for (const repo of [REPO, "sync-service"]) await ctx.db.insert("vault_sources", { tenant: "acme", repo, owner: "example-org", state: "ready", claim: 0, pages: 0, held: 0, areas: [], connectedBy: "alex-demo", connectedAt: 1 } as any);
    for (const [login, level] of [["alex-demo", "maintain"], ["jordan-demo", "write"]] as const) for (const repo of [REPO, "sync-service"]) await ctx.db.insert("repo_access", { tenant: "acme", repo, login, level, checkedAt: Date.now() } as any);
  });
  return { t, alex, jordan, alexAgent, jordanAgent };
}
const correct = (h: Hand, ref: string, more = {}) => h.act("guard.correct", { repo: REPO, cause: "raw date", said: "Dates were shown in the server's time zone", ref, path: "src/list.ts", bad: "new Date(x).toString()", good: "showDate(x)", ...more });
const PROPOSAL = { title: "Dates go through showDate", cause: "raw-date", repos: [REPO], rootCause: "Date has a method that looks right and is not", method: "lint", ladder: [{ method: "architecture", why: "Date is part of the language" }, { method: "type", why: "Both give a string" }], remedy: "Use showDate(x)", paths: ["src/**/*.ts"], pattern: "new Date\\([^)]*\\)\\.toString\\(\\)" };
const TRIAL = { repo: REPO, sha: sha("a"), caughtPast: 2, totalPast: 2, passedFixed: 2, totalFixed: 2, known: [{ path: "src/old.ts", print: "p1" }], scanned: 9, newStopped: true, brokeOnce: true, cleanRuns: 3 };
async function proposed(h: Awaited<ReturnType<typeof setup>>, more = {}) {
  await correct(h.alexAgent, "example-org/reader-app#1"); await correct(h.jordanAgent, "example-org/reader-app#2");
  const r = await h.alexAgent.act("guard.propose", { ...PROPOSAL, ...more });
  expect(r).toMatchObject({ ok: true });
  return r.id as string;
}
const report = (h: Hand, more = {}) => h.act("change.report", { repo: REPO, sha: sha("b"), base: sha("a"), risk: "normal", rows: [{ id: "tests_kept", state: "ok", text: "Kept" }], ...more });
const signal = (t: T, over = {}) => t.run((ctx) => ctx.db.insert("pull_requests", { tenant: "acme", repo: REPO, number: 5, url: "https://github.com/example-org/reader-app/pull/5", title: "Dates", author: "alex-demo", branch: "work", headSha: sha("b"), state: "open", checks: [], reviews: [], openedAt: 1, updatedAt: Date.now(), ...over } as any));

describe("a person's second thoughts", () => {
  it("takes back a safeguard's new level, also one an agent asked for", async () => {
    const h = await setup(), id = await proposed(h), level = async () => (await h.alex.read("guard.show", { guard: id })).guard;
    await h.alexAgent.act("guard.level", { guard: id, level: "observe" });
    const [ask] = (await h.alex.read("approval.list")).approvals, agreed = await h.alex.act("approval.decide", { approval: ask.id, answer: "agree" });
    expect((await level()).level).toBe("observe");
    expect(await h.jordan.act(agreed.undo.op, agreed.undo.args)).toMatchObject({ ok: false, error: "not_allowed" });
    expect(await h.alex.act(agreed.undo.op, agreed.undo.args)).toMatchObject({ ok: true });
    const back = await level(); expect(back.level).toBe("proposed"); expect(back.startedAt).toBeUndefined();
  });

  it("stops telling that a safeguard waits to be started once it was", async () => {
    const h = await setup(), id = await proposed(h), waits = async () => (await h.alex.read("inbox.list")).notices.filter((n: any) => /until you start it/.test(n.text)).length;
    expect(await waits()).toBe(1);
    const list = await h.alex.read("guard.list");
    expect(briefly("guard.list", list as any)).toMatchObject({ say: "1 safeguard. 0 mistakes came back without one.", lines: [`${id} · Dates go through showDate · ${list.guards[0].levelName} · reader-app · corrected 2 times, found 0`] });
    await h.alexAgent.act("guard.prove", { guard: id, ...TRIAL }); await h.alex.act("guard.level", { guard: id, level: "observe" });
    expect(await waits()).toBe(0);
  });

  it("offers no way back that would skip the proof", async () => {
    const h = await setup(), id = await proposed(h);
    await h.alexAgent.act("guard.trial", { guard: id, ...TRIAL });
    for (const level of ["observe", "advise"]) await h.alex.act("guard.level", { guard: id, level });
    const off = await h.alex.act("guard.level", { guard: id, level: "retired", why: "Not needed" });
    expect(off.ok).toBe(true); expect(off.undo).toBeUndefined();
  });

  it("opens a decided exception again", async () => {
    const h = await setup(), id = await proposed(h);
    const e = await h.jordanAgent.act("guard.except", { guard: id, repo: REPO, path: "src/log.ts", why: "Only a log" });
    const yes = await h.alex.act("guard.decide", { exception: e.id, answer: "agree" });
    await h.alex.act(yes.undo.op, yes.undo.args);
    expect((await h.alex.read("guard.show", { guard: id })).exceptions).toMatchObject([{ id: e.id, state: "asked" }]);
    expect(await h.jordan.act("guard.decide", { exception: e.id, answer: "reopen" })).toMatchObject({ ok: false, error: "not_allowed" });
  });
});

describe("from corrections to a safeguard", () => {
  it("needs the same mistake on two separate changes", async () => {
    const { alexAgent, jordanAgent } = await setup();
    await correct(alexAgent, "example-org/reader-app#1");
    await correct(jordanAgent, "example-org/reader-app#1", { path: "src/other.ts" });
    expect((await alexAgent.read("guard.list")).patterns).toHaveLength(0);
    expect(await alexAgent.act("guard.propose", PROPOSAL)).toMatchObject({ ok: false, error: "one_time" });
    expect(await correct(jordanAgent, "example-org/reader-app#2")).toMatchObject({ times: 2 });
    expect((await alexAgent.read("guard.list")).patterns).toMatchObject([{ cause: "raw-date", times: 2 }]);
  });

  it("asks why each stronger method does not work before accepting a weaker one", async () => {
    const h = await setup();
    await correct(h.alexAgent, "#1"); await correct(h.alexAgent, "#2");
    expect(await h.alexAgent.act("guard.propose", { ...PROPOSAL, ladder: [] })).toMatchObject({ error: "ladder", missing: ["architecture", "type"] });
    expect(await h.alexAgent.act("guard.propose", { ...PROPOSAL, pattern: undefined })).toMatchObject({ error: "nothing_to_run" });
    expect(await h.alexAgent.act("guard.propose", { ...PROPOSAL, pattern: "(a+)+b" })).toMatchObject({ error: "bad_rule" });
    expect(badRule({ paths: ["a"], pattern: "x*", message: "m" })).toContain("empty line");
  });

  it("keeps secrets out of recorded corrections", async () => {
    const { t, alexAgent } = await setup();
    await correct(alexAgent, "#1", { bad: `const key = "${"sk_live_" + "a1B2c3D4e5F6g7H8i9J0k1L2"}"` });
    expect(JSON.stringify(await t.run((ctx) => ctx.db.query("corrections").collect()))).not.toContain("a1B2c3D4");
  });
});

describe("what a safeguard may do", () => {
  it("does nothing when proposed, and an agent can only ask for more", async () => {
    const h = await setup(), id = await proposed(h);
    expect((await h.alex.read("guard.show", { guard: id })).guard).toMatchObject({ level: "proposed", enforcement: { real: false } });
    expect(await h.alexAgent.act("guard.level", { guard: id, level: "observe" })).toMatchObject({ pending: true });
    expect((await h.alex.read("inbox.list")).approvals).toMatchObject([{ text: "Should “Dates go through showDate” start counting, without interrupting anyone?", why: PROPOSAL.rootCause, link: `/safeguards/${id}` }]);
    expect(await h.alexAgent.act("guard.level", { guard: "gnone", level: "observe" })).toMatchObject({ ok: false, error: "not_found" });
    expect((await h.alex.read("guard.show", { guard: id })).guard.level).toBe("proposed");
  });

  it("does not take one change of a repository's profile for the answer to another", async () => {
    const h = await setup(), waiting = async () => (await h.alex.read("inbox.list")).approvals.length;
    await h.alexAgent.act("guard.set", { repo: REPO, check: "bounds", level: "advise" });
    await h.alex.act("guard.set", { repo: REPO, commands: ["npm test"] });
    expect(await waiting()).toBe(1);
    await h.alex.act("guard.set", { repo: REPO, check: "bounds", level: "advise" });
    expect(await waiting()).toBe(0);
  });

  it("closes an agent's request once a person has done the same thing directly", async () => {
    const h = await setup(), id = await proposed(h), waiting = async () => (await h.alex.read("inbox.list")).approvals.length;
    await h.alexAgent.act("guard.level", { guard: id, level: "observe" });
    await h.alex.act("guard.set", { repo: REPO, check: "bounds", level: "advise" });
    expect(await waiting()).toBe(1);
    expect(await h.alex.act("guard.level", { guard: id, level: "observe" })).toMatchObject({ ok: true });
    expect(await waiting()).toBe(0);
    // The person's own decision is no news to that person, and still reaches the agent that asked.
    expect(await h.alex.read("inbox.list")).toMatchObject({ notices: expect.arrayContaining([expect.objectContaining({ kind: "decided", read: true })]) });
    expect((await h.alexAgent.act("inbox.hear")).news.map((n: any) => n.text).join()).toContain("alex-demo agreed: Should “Dates go through showDate” start counting");
  });

  it("never quotes or names a repository that is closed to the reader", async () => {
    const h = await setup(), id = await proposed(h);
    await h.t.run(async (ctx) => {
      await ctx.db.insert("vault_sources", { tenant: "acme", repo: "payroll", owner: "example-org", state: "ready", claim: 0, pages: 0, held: 0, areas: [], connectedBy: "alex-demo", connectedAt: 1 } as any);
      await ctx.db.insert("repo_access", { tenant: "acme", repo: "payroll", login: "alex-demo", level: "maintain", checkedAt: Date.now() } as any);
    });
    for (const cause of ["raw date", "salary rounding"]) for (const n of [1, 2]) await h.alexAgent.act("guard.correct", { repo: "payroll", cause, said: "Pay dates were wrong", ref: `example-org/payroll#${n}`, bad: "paySalary(date)" });
    expect(await h.alexAgent.act("guard.propose", { ...PROPOSAL, title: "Salaries are rounded once", cause: "salary-rounding", repos: ["payroll"] })).toMatchObject({ ok: true });
    await h.alex.act("guard.set", { repo: "payroll", check: "bounds", level: "advise" });
    const seen = (who: Hand) => Promise.all([who.read("guard.show", { guard: id }), who.read("guard.bundle", { repo: REPO }), who.read("guard.profile", {}), who.read("guard.list"), who.act("guard.correct", { repo: REPO, cause: "salary rounding", said: "Rounded twice", ref: `#9 ${who.login}` })]).then((x) => JSON.stringify(x));
    expect(await seen(h.alexAgent)).toMatch(/paySalary/);
    expect(await seen(h.jordanAgent)).not.toMatch(/payroll|paySalary|Salaries/);
  });

  it("keeps requests, exceptions and news about a closed repository from everyone who may not read it", async () => {
    const h = await setup();
    await h.t.run(async (ctx) => {
      await ctx.db.insert("vault_sources", { tenant: "acme", repo: "payroll", owner: "example-org", state: "ready", claim: 0, pages: 0, held: 0, areas: [], connectedBy: "alex-demo", connectedAt: 1 } as any);
      await ctx.db.insert("repo_access", { tenant: "acme", repo: "payroll", login: "alex-demo", level: "maintain", checkedAt: Date.now() } as any);
    });
    for (const n of [1, 2]) await h.alexAgent.act("guard.correct", { repo: "payroll", cause: "salary rounding", said: "Rounded twice", ref: `example-org/payroll#${n}`, bad: "round(round(salary))" });
    const { id } = await h.alexAgent.act("guard.propose", { ...PROPOSAL, title: "Salaries are rounded once", rootCause: "Salary has two rounders", cause: "salary-rounding", repos: ["payroll", REPO] });
    const asked = [await h.alexAgent.act("guard.level", { guard: id, level: "observe" }), await h.alexAgent.act("guard.set", { repo: " payroll ", commands: ["npm run payroll"] })];
    await h.alex.act("guard.level", { guard: id, level: "observe" });
    await h.alexAgent.act("guard.except", { guard: id, repo: REPO, path: "src/salary.ts", why: "Salary import", days: 3 });
    const exception = (await h.alex.read("inbox.list")).exceptions[0].id;
    asked.push(await h.alexAgent.act("guard.decide", { exception, answer: "agree" }));
    expect(asked.every((r) => r.ok && r.asked)).toBe(true);
    const lists = async (who: Hand) => JSON.stringify([await who.read("approval.list"), await who.read("inbox.list"), await who.read("approval.list", { id: asked[1].asked })]), secret = /payroll|salar/i;
    expect((await h.alex.read("approval.list")).approvals).toHaveLength(3);
    // Someone GitHub never spoke of is shut out like someone it refused.
    expect(await lists(h.jordan)).not.toMatch(secret); expect(await lists(h.jordanAgent)).not.toMatch(secret);
    for (const r of asked) expect(await h.jordan.act("approval.decide", { approval: r.asked, answer: "refuse" })).toMatchObject({ ok: false, error: "not_found" });
    expect(await h.jordanAgent.act("guard.set", { repo: "payroll", commands: ["true"] })).toMatchObject({ ok: false, error: "not_found" });
    // Losing access closes what was already asked, decided and told, and keeps the rest.
    await h.alex.act("approval.decide", { approval: asked[2].asked, answer: "agree" });
    const plain = await proposed(h);
    expect(await lists(h.alex)).toMatch(secret);
    await h.t.run(async (ctx) => { for (const r of await ctx.db.query("repo_access").collect()) if (r.repo === "payroll") await ctx.db.delete(r._id); });
    expect(await lists(h.alex)).not.toMatch(secret);
    expect(JSON.stringify(await h.jordanAgent.act("inbox.hear"))).not.toMatch(secret);
    const other = await agent(h.t, "alex-demo", "gemini");
    expect(JSON.stringify(await other.act("inbox.hear"))).not.toMatch(secret);
    expect((await h.alex.read("inbox.list")).notices.map((n: any) => n.link)).toEqual([`/safeguards/${plain}`]);
  });

  it("lets only someone who maintains the repository decide", async () => {
    const h = await setup(), id = await proposed(h);
    expect(await h.jordan.act("guard.level", { guard: id, level: "observe" })).toMatchObject({ ok: false, error: "not_allowed" });
    expect(await h.jordan.act("guard.set", { repo: REPO, check: "bounds", level: "block" })).toMatchObject({ error: "not_allowed" });
    expect(await h.alex.act("guard.level", { guard: id, level: "observe" })).toMatchObject({ ok: true });
  });

  it("goes up only with proof, one step at a time", async () => {
    const h = await setup(), id = await proposed(h), up = (level: string) => h.alex.act("guard.level", { guard: id, level });
    expect(await up("block")).toMatchObject({ error: "not_proved" });
    expect(await up("observe")).toMatchObject({ ok: true });
    expect((await up("advise")).missing.join()).toContain("has not been tried");
    await h.alexAgent.act("guard.trial", { guard: id, ...TRIAL, cleanRuns: 2, caughtPast: 1 });
    expect((await up("advise")).missing).toHaveLength(2);
    await h.alexAgent.act("guard.trial", { guard: id, ...TRIAL, newStopped: false });
    expect(await up("advise")).toMatchObject({ ok: true });
    expect((await up("block")).missing.join()).toContain("new violation");
    expect((await up("fix")).missing.join()).toContain("no replacement");
    await h.alexAgent.act("guard.trial", { guard: id, ...TRIAL });
    expect((await up("block")).say).toContain("not known yet");
  });

  it("loses the way up after being wrong once", async () => {
    const h = await setup(), id = await proposed(h);
    await h.alexAgent.act("guard.trial", { guard: id, ...TRIAL });
    for (const level of ["observe", "advise"]) await h.alex.act("guard.level", { guard: id, level });
    await report(h.alexAgent, { hits: [{ guard: id, path: "src/a.ts", line: 3, print: "x" }] });
    const hit = (await h.alex.read("guard.show", { guard: id })).hits[0];
    await h.jordanAgent.act("guard.wrong", { hit: hit.id, why: "This one is a log line" });
    expect((await h.alex.act("guard.level", { guard: id, level: "block" })).missing.join()).toContain("it was wrong");
    expect(await h.alex.act("guard.level", { guard: id, level: "observe" })).toMatchObject({ ok: true });
  });

  it("never blocks everywhere by default", async () => {
    const h = await setup();
    expect(await h.alex.act("guard.set", { check: "tests_kept", level: "block" })).toMatchObject({ error: "no_blanket" });
    expect(await h.alex.act("guard.set", { check: "tests_kept", level: "advise" })).toMatchObject({ ok: true });
    expect(await h.alex.act("guard.set", { repo: REPO, check: "tests_kept", level: "block" })).toMatchObject({ ok: true });
    expect((await h.alexAgent.read("guard.bundle", { repo: REPO })).checks.tests_kept).toBe("block");
    expect((await h.alexAgent.read("guard.bundle", { repo: "sync-service" })).checks).toMatchObject({ tests_kept: "advise", bounds: "observe" });
  });

  it("claims to stop a merge only when GitHub requires the check", async () => {
    const h = await setup();
    await h.alex.act("guard.set", { repo: REPO, check: "tests_kept", level: "block" });
    const real = async () => (await h.alex.read("guard.profile", { repo: REPO })).checks.find((c: any) => c.id === "tests_kept").enforcement;
    expect((await real()).real).toBe(false);
    for (const required of [false, true]) {
      await h.t.run(async (ctx) => { const p = await ctx.db.query("repo_profiles").first(); await ctx.db.patch(p!._id, { required } as any); });
      expect((await real()).real).toBe(required);
    }
  });
});

describe("old places and exceptions", () => {
  it("only lets the list of old places shrink once it has started", async () => {
    const h = await setup(), id = await proposed(h), known = async () => (await h.alexAgent.read("guard.bundle", { repo: REPO })).guards[0].known.map((k: any) => k.print);
    await h.alexAgent.act("guard.trial", { guard: id, ...TRIAL });
    await h.alex.act("guard.level", { guard: id, level: "observe" });
    await h.alexAgent.act("guard.trial", { guard: id, ...TRIAL, known: [{ path: "src/old.ts", print: "p1" }, { path: "src/new.ts", print: "p2" }] });
    expect(await known()).toEqual(["p1"]);
    await h.alexAgent.act("guard.trial", { guard: id, ...TRIAL, known: [] });
    expect(await known()).toEqual([]);
  });

  it("gives an exception only when a person agrees, and it ends by itself", async () => {
    const h = await setup(), id = await proposed(h), open = async (now?: number) => (await h.alexAgent.read("guard.bundle", { repo: REPO }, { now })).guards[0].exceptions.length;
    const e = await h.jordanAgent.act("guard.except", { guard: id, repo: REPO, path: "src/log.ts", why: "Logs use server time", days: 400 });
    expect([e.state, await open()]).toEqual(["asked", 0]);
    expect((await h.alex.read("inbox.list")).exceptions).toMatchObject([{ id: e.id, path: "src/log.ts" }]);
    expect((await h.jordan.read("inbox.list")).exceptions).toHaveLength(0);
    expect(await h.jordan.act("guard.decide", { exception: e.id, answer: "agree" })).toMatchObject({ error: "not_allowed" });
    await h.alex.act("guard.decide", { exception: e.id, answer: "agree" });
    expect(await open()).toBe(1);
  });
});

describe("checks for one exact revision", () => {
  it("takes the level from the server, not from the report", async () => {
    const h = await setup();
    await h.alex.act("guard.set", { repo: REPO, check: "tests_kept", level: "block" });
    expect(await report(h.alexAgent, { rows: [{ id: "tests_kept", state: "failed", text: "gone", level: "observe" }] })).toMatchObject({ blocked: true });
    expect(await report(h.alexAgent, { sha: "abc123" })).toMatchObject({ error: "bad_sha" });
  });

  it("does not accept a review as a reported row, or from the author", async () => {
    const h = await setup();
    await report(h.alexAgent, { rows: [{ id: "review", state: "ok", text: "Reviewed it myself" }] });
    const review = async () => (await h.alex.read("change.show", { repo: REPO, sha: sha("b") })).changes[0].needs.find((n: any) => n.id === "review").state;
    expect(await review()).toBe("open");
    expect(await h.alexAgent.act("change.review", { repo: REPO, sha: sha("b"), verdict: "pass", note: "ok" })).toMatchObject({ error: "not_independent" });
    expect(await h.jordanAgent.act("change.review", { repo: REPO, sha: sha("c"), verdict: "pass", note: "ok" })).toMatchObject({ error: "not_found" });
    expect(await h.jordanAgent.act("change.review", { repo: REPO, sha: sha("b"), verdict: "pass", note: "Read it" })).toMatchObject({ ok: true });
    expect(await review()).toBe("ok");
  });

  it("tells whoever continues an assignment what failed on its newest revision, and nobody who may not open it", async () => {
    const h = await setup();
    await h.alexAgent.act("project.add", { id: "reader", name: "Reader", repos: [REPO] });
    const { id } = await h.alexAgent.act("item.add", { project: "reader", title: "Show dates", repo: REPO });
    await h.alexAgent.act("item.start", { id });
    await report(h.alexAgent, { item: id, sha: sha("a"), base: sha("0"), rows: [{ id: "tests_kept", state: "failed", text: "An old mistake." }] });
    await h.t.run(async (ctx) => { for (const k of await ctx.db.query("change_checks").collect()) await ctx.db.patch(k._id, { at: k.at - 60_000 }); });
    await report(h.alexAgent, { item: id, rows: [{ id: "clean_runs", state: "failed", text: "Passed 2 of 3 times." }] });
    const seen = (await h.alex.read("item.show", { id })).checked;
    expect(seen).toMatchObject({ sha: sha("b"), problems: ["Three clean passes: Passed 2 of 3 times."] });
    expect(briefly("item.show", await h.alex.read("item.show", { id }) as any)!.lines.join()).toContain("problems: Three clean passes: Passed 2 of 3 times. (at ");
    expect((await h.jordanAgent.act("item.takeover", { id })).resume.verify.join()).toContain("Passed 2 of 3 times.");
    await h.t.run(async (ctx) => { for (const a of await ctx.db.query("repo_access").collect()) await ctx.db.patch(a._id, { level: "none" }); });
    expect(JSON.stringify(await h.alex.read("item.show", { id }))).not.toContain("Passed 2 of 3");
  });

  it("asks for a new review when there are newer commits", async () => {
    const h = await setup();
    const id = (await h.alexAgent.act("project.add", { id: "reader", name: "Reader", repos: [REPO] })) && (await h.alexAgent.act("item.add", { project: "reader", title: "Show dates", repo: REPO })).id;
    await h.alexAgent.act("item.start", { id }); await report(h.alexAgent, { item: id });
    await signal(h.t, { headSha: sha("d"), itemId: id });
    expect(await h.jordanAgent.act("change.review", { repo: REPO, sha: sha("b"), verdict: "pass", note: "ok" })).toMatchObject({ error: "old_revision", newest: sha("d") });
  });

  it("says verified only when GitHub ran it on the same revision", async () => {
    const h = await setup(), state = async () => (await h.alex.read("change.show", { repo: REPO, sha: sha("b") })).changes[0].verified.state;
    await report(h.alexAgent);
    expect(await state()).toBe("reported");
    const pr = await signal(h.t, { checks: [{ name: "lattice-safeguards", sha: sha("a"), conclusion: "success", at: 1 }] });
    expect(await state()).toBe("reported");
    await h.t.run((ctx) => ctx.db.patch(pr, { checks: [{ name: "lattice-safeguards", sha: sha("b"), conclusion: "success", at: 1 }] } as any));
    expect(await state()).toBe("passed");
  });

  it("records a hit once per revision and never for a proposal", async () => {
    const h = await setup(), id = await proposed(h), hits = [{ guard: id, path: "src/a.ts", line: 3, print: "x" }];
    await report(h.alexAgent, { hits });
    expect((await h.alex.read("guard.show", { guard: id })).hits).toHaveLength(0);
    await h.alex.act("guard.level", { guard: id, level: "observe" });
    await report(h.alexAgent, { hits }); await report(h.alexAgent, { hits });
    expect((await h.alex.read("guard.show", { guard: id })).hits).toMatchObject([{ outcome: "counted" }]);
  });
});

describe("whether safeguards help", () => {
  it("counts a mistake that came back after the safeguard started", async () => {
    const h = await setup(), id = await proposed(h), later = Date.now() + 10 * DAY;
    await h.alex.act("guard.level", { guard: id, level: "observe" });
    expect((await h.alexAgent.read("guard.metrics")).effect).toMatchObject([{ before: 2, after: 0, enough: false }]);
    // GitHub's last answer about access is old by then, so ask again.
    expect((await h.alexAgent.read("guard.metrics", {}, { now: later + DAY })).effect).toHaveLength(0);
    await h.t.run(async (ctx) => { for (const r of await ctx.db.query("repo_access").collect()) await ctx.db.patch(r._id, { checkedAt: later + DAY }); });
    await h.alexAgent.act("guard.correct", { repo: REPO, cause: "raw date", said: "Again", ref: "#9", regression: true }, { now: later });
    const m = await h.alexAgent.read("guard.metrics", {}, { now: later + DAY });
    expect(m.effect).toMatchObject([{ before: 2, after: 1 }]);
    expect(m.numbers).toMatchObject({ recurred: { n: 1, of: 3 }, regressions: 1, firstPass: { percent: null } });
  });

  it("hides a safeguard for a repository the reader cannot open", async () => {
    const h = await setup(), id = await proposed(h), sam = await agent(h.t, "sam", "gemini");
    expect(await sam.read("guard.show", { guard: id })).toMatchObject({ ok: false, status: 404 });
    expect(await sam.read("guard.list")).toMatchObject({ guards: [], patterns: [] });
    expect(await sam.read("guard.bundle", { repo: REPO })).toMatchObject({ status: 404 });
  });
});
