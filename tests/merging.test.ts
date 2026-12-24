// Proof, review and permission to merge. GitHub is only simulated: nothing here
// or in Lattice merges anything. Names, projects and repositories are made up.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { internal } from "../convex/_generated/api";
import { keptFor, seenByPeople, type MergeLine } from "../convex/lib/merging";
import { fakeGithub, withApp, withoutApp } from "./fakeGithub";
import { agent, person, team, type Hand, type Reply } from "./team";

const REPO = "reader-app", URL = "https://github.com/acme/reader-app/pull/7";
const sha = (c: string) => c.repeat(40), A = sha("a"), B = sha("b"), C = sha("c");
const BRIEF = "- Settings: the text size stays after a restart\n- Settings: the margins stay after a restart";
const PICS = { before: "https://example.com/before.png", after: "https://example.com/after.png" };
const part = (n: number, more = {}) => ({ part: n, where: "Settings", shows: "Still there after a restart", ...more });
const row = (id: string, state = "ok", text = `${id} is in order.`) => ({ id, state, text });
const ROWS = ["tests_kept", "silenced", "commands", "break_once", "clean_runs", "bounds"].map((id) => row(id));
const FILES = ["src/settings.ts", "src/settings.test.ts"];
const ok = async (r: Promise<Reply>) => { const got = await r; expect(got, got.say).toMatchObject({ ok: true }); return got; };

/** Alex's agent has the work, Jordan's reviews it, Sam only looks on. */
async function scene(brief: string | undefined = BRIEF) {
  const x = await team(), { t, alex, alexAgent, jordanAgent } = x, sam = await person(t, "sam");
  await t.run(async (ctx) => {
    await ctx.db.insert("vault_sources", { tenant: "acme", repo: REPO, owner: "acme", state: "ready", claim: 0, pages: 0, held: 0, areas: [], connectedBy: "alex-demo", connectedAt: 1 } as any);
    for (const [login, level] of [["alex-demo", "maintain"], ["jordan-demo", "write"], ["sam", "read"]]) await ctx.db.insert("repo_access", { tenant: "acme", repo: REPO, login, level, checkedAt: Date.now() } as any);
    await ctx.db.insert("repo_profiles", { tenant: "acme", repo: REPO, levels: [], commands: [], bounds: [], risk: [], debt: [], requiredChecks: { branch: "main", names: ["test", "lint"], at: 1 }, updatedBy: "lattice/auto", updatedAt: 1 } as any);
  });
  const id = await x.add("Keep your settings", brief ? { brief } : {});
  await ok(alexAgent.act("item.start", { id }));
  const pr = (action: string, headSha = A, more = {}) => t.mutation(internal.github.processEvent, { event: { kind: "pr", action, owner: "acme", repo: REPO, number: 7, url: URL, title: "Keep your settings", branch: "work/settings", author: "alex-demo", headSha, merged: false, base: "main", draft: false, ...more } });
  const signal = (s: object) => t.mutation(internal.github.recordSignal, { signal: { owner: "acme", repo: REPO, ...s } });
  const h = {
    ...x, sam, id, pr,
    check: (name: string, conclusion = "success", at = A) => signal({ kind: "check", sha: at, name, conclusion }),
    reviewed: (by: string, state: string, at = A) => signal({ kind: "review", url: URL, by, sha: at, state }),
    prove: (at = A, evidence: object[] = [part(1), part(2)], hand: Hand = alexAgent) => ok(hand.act("item.report", { id, text: "It is kept", commit: at, pr: URL, ...(evidence.length ? { evidence } : {}) })),
    report: (at = A, more: object = {}, hand: Hand = alexAgent) => ok(hand.act("change.report", { repo: REPO, sha: at, base: sha("0"), item: id, risk: "normal", rows: ROWS, files: FILES, ...more })),
    review: (at = A, verdict = "pass", hand: Hand = jordanAgent, note = "Read it all") => hand.act("change.review", { repo: REPO, sha: at, verdict, note }),
    ask: (at = A, hand: Hand = alexAgent) => hand.act("merge.ask", { id, sha: at }),
    rules: (rules: object, hand: Hand = alex) => hand.act("merge.rules", { project: "reader", ...rules }),
    allow: (at = A, hand: Hand = alex, more = {}) => hand.act("merge.allow", { item: id, sha: at, ...more }),
    show: async (hand: Hand = alex) => (await hand.read("item.show", { id })) as Reply & { item: any; merge?: any; parts: any[] },
    merged: (at = A, more = {}) => pr("closed", at, { merged: true, mergeSha: sha("e"), mergedBy: "alex-demo", ...more }),
    row: () => t.run(async (ctx) => (await ctx.db.query("pull_requests").collect())[0]!),
    /** Everything that has to be there for one version. */
    async all(at = A, o: { report?: object; evidence?: object[] } = {}) {
      await h.prove(at, o.evidence ?? (brief ? [part(1), part(2)] : [])); await h.report(at, o.report); await ok(h.review(at)); await h.check("test", "success", at); await h.check("lint", "success", at);
    },
  };
  await pr("opened");
  return h;
}
const line = (r: Reply | any, id: string): MergeLine | undefined => (r.lines as MergeLine[]).find((l) => l.id === id);
const open = (r: Reply | any) => (r.lines as MergeLine[]).filter((l) => l.state !== "ok").map((l) => `${l.id} ${l.state}`);

describe("without a word from the project's lead", () => {
  it("leaves the merge to a person, also when everything has passed", async () => {
    const x = await scene(); await x.all();
    const no = await x.ask();
    expect(no).toMatchObject({ ok: false, error: "needs_person", verdict: "person", choices: [`merge.allow ${x.id} ${A}`] });
    expect(open(no)).toEqual(["merge person"]);
    expect(no.command).toBeUndefined();
    expect((await x.row()).cleared).toBeUndefined();
    expect((await x.alex.read("project.open", { project: "reader" })).project.merging).toMatchObject({ agents: false, visible: false, review: true, lead: "alex-demo", mayAllow: true });
  });

  it("does not let an agent give itself more, only ask its own person", async () => {
    const x = await scene(); await x.all();
    expect(await x.rules({ agents: true }, x.alexAgent)).toMatchObject({ ok: true, asked: expect.any(String) });
    expect((await x.ask()).error).toBe("needs_person");
    expect(await x.rules({ agents: true }, x.jordanAgent)).toMatchObject({ ok: false, error: "not_lead" });
    const [a] = (await x.alex.read("approval.list")).approvals;
    expect(a).toMatchObject({ op: "merge.rules", yes: "Change the rules", text: "Change how work gets merged in Reader? Agents may merge finished work." });
    await ok(x.alex.act("approval.decide", { approval: a.id, answer: "agree" }));
    expect(await x.ask()).toMatchObject({ ok: true, under: "rules", allowedBy: "alex-demo" });
  });
});

describe("the rules of a project", () => {
  it("are loosened by its lead alone and made stricter by anyone, who is then told and can go back", async () => {
    const x = await scene();
    for (const loose of [{ agents: true }, { review: false }]) expect(await x.rules(loose, x.jordan)).toMatchObject({ ok: false, error: "not_lead" });
    expect(await x.rules({ visible: true })).toMatchObject({ ok: false, error: "needs_agents" });
    const did = await ok(x.rules({ agents: true, visible: true }));
    expect(did.undo).toEqual({ op: "merge.rules", args: { project: "reader", agents: false, visible: false, review: true } });
    await new Promise((r) => setTimeout(r, 3)); // two changes, two moments
    const strict = await ok(x.rules({ agents: false }, x.jordan));
    expect(strict).toMatchObject({ rules: { agents: false, visible: false, review: true } });
    expect(strict.undo).toBeUndefined(); // going back would give freedom only the lead can give
    expect((await x.alex.read("inbox.list")).notices.map((n: any) => n.text)).toContain("jordan-demo changed how work gets merged in Reader: Only people merge.");
    const changes = (await x.alex.read("project.open", { project: "reader" })).changes.rows.filter((e: any) => e.op === "merge.rules");
    expect(changes.map((e: any) => [e.text, !!e.undo])).toEqual([["Changed how work gets merged: only people merge", true], ["Changed how work gets merged: agents may merge finished work, agents may also merge changes people can see", false]]);
    await ok(x.alex.act(changes[0].undo.op, changes[0].undo.args));
    expect((await x.alex.read("project.open", { project: "reader" })).project.merging).toMatchObject({ agents: true, visible: true, review: true });
  });

  it("can be loosened by nobody while nobody leads the project", async () => {
    const x = await scene();
    await x.t.run(async (ctx) => { const p = (await ctx.db.query("projects").collect()).find((q) => q.projectId === "reader")!; await ctx.db.patch(p._id, { lead: undefined }); });
    expect(await x.rules({ agents: true })).toMatchObject({ ok: false, error: "not_lead" });
  });

  it("hold for that project and the repositories it had, not for what is added later", async () => {
    const x = await scene(); await x.all();
    await x.t.run(async (ctx) => { const p = (await ctx.db.query("projects").collect()).find((q) => q.projectId === "reader")!; await ctx.db.patch(p._id, { repos: ["sync-service"] }); });
    await ok(x.rules({ agents: true }));
    await x.t.run(async (ctx) => { const p = (await ctx.db.query("projects").collect()).find((q) => q.projectId === "reader")!; await ctx.db.patch(p._id, { repos: ["sync-service", REPO] }); });
    expect(await x.ask()).toMatchObject({ ok: false, error: "needs_person" });
    expect((await x.alex.read("project.open", { project: "reader" })).project.merging.without).toEqual([REPO]);
    // Another switch does not take the new repository in unnoticed. Saying it again does.
    await ok(x.rules({ visible: true })); expect((await x.ask()).error).toBe("needs_person");
    await ok(x.rules({ agents: true })); expect(await x.ask()).toMatchObject({ ok: true });
    // One that leaves the project leaves its rules too.
    await x.t.run(async (ctx) => { const p = (await ctx.db.query("projects").collect()).find((q) => q.projectId === "reader")!; await ctx.db.patch(p._id, { repos: ["sync-service"] }); });
    expect((await x.ask()).error).toBe("needs_person");
    await ok(x.alex.act("project.add", { id: "other", name: "Other", repos: [REPO] }));
    expect((await x.alex.read("project.open", { project: "other" })).project.merging.agents).toBe(false);
  });

  it("cover no repository their lead cannot change on GitHub", async () => {
    const x = await scene();
    await x.t.run(async (ctx) => { const r = (await ctx.db.query("repo_access").collect()).find((q) => q.login === "alex-demo")!; await ctx.db.patch(r._id, { level: "read" }); });
    expect(await x.rules({ agents: true })).toMatchObject({ ok: false, error: "no_repository" });
  });
});

describe("a yes under the rules", () => {
  it("is for one exact version, says how to merge only that one, and is remembered", async () => {
    const x = await scene(); await x.all(); await ok(x.rules({ agents: true }));
    const yes = await ok(x.ask());
    expect(yes).toMatchObject({ under: "rules", allowedBy: "alex-demo", command: `gh pr merge ${URL} --match-head-commit ${A}` });
    expect(yes.lines.map((l: MergeLine) => [l.id, l.state])).toEqual(["version", "proof", "tests", "review", "required", "merge"].map((id) => [id, "ok"]));
    await ok(x.ask()); // asked twice, said once
    expect((await x.show()).history.filter((e: any) => e.op === "merge.ask")).toHaveLength(1);
    await x.merged();
    const done = await x.show();
    expect(done.item).toMatchObject({ state: "done", proof: { kind: "merged", under: "rules", allowedBy: "alex-demo" } });
    expect(done.merge).toMatchObject({ merged: { by: "alex-demo", under: "rules", agent: "alex-demo/claude" } });
    expect(done.merge.lines).toHaveLength(6);
  });

  it("ends with a new commit: everything is shown, checked and read again", async () => {
    const x = await scene(); await x.all(); await ok(x.rules({ agents: true })); await ok(x.ask());
    await x.pr("synchronize", B);
    expect(await x.ask(A)).toMatchObject({ ok: false, error: "refused" });
    const no = await x.ask(B);
    expect(no).toMatchObject({ ok: false, error: "not_ready" });
    expect(open(no)).toEqual(["proof wait", "tests wait", "review wait", "required wait"]);
    expect(line(no, "proof")!.text).toBe("Seen on another version, so check again: parts 1, 2.");
    expect(line(no, "review")!.text).toMatch(/before the last change/);
    await x.all(B); expect(await x.ask(B)).toMatchObject({ ok: true });
    // Merged at a version nobody cleared: it is told as merged, and not as allowed.
    await x.pr("synchronize", C); await x.merged(C);
    expect((await x.show()).merge.merged.under).toBeUndefined();
  });

  it("is never repeated from memory, also not with the same retry key", async () => {
    const x = await scene(); await x.all(); await ok(x.rules({ agents: true }));
    const again = () => x.alexAgent.act("merge.ask", { id: x.id, sha: A }, { key: "retry-1" });
    await ok(again()); await x.check("test", "failure");
    expect(await again()).toMatchObject({ ok: false, error: "refused" });
  });

  it("needs a full commit id, and is not given for what was merged or closed", async () => {
    const x = await scene(); await x.all(); await ok(x.rules({ agents: true }));
    expect(await x.ask("aaaaaaa")).toMatchObject({ ok: false, error: "bad_sha" });
    await x.pr("closed"); expect(await x.ask()).toMatchObject({ ok: false, error: "refused" });
    await x.pr("reopened", A, { draft: true }); expect(line(await x.ask(), "version")).toMatchObject({ state: "wait" });
    await x.pr("ready_for_review"); expect(await x.ask()).toMatchObject({ ok: true });
  });
});

describe("what no yes gets past", () => {
  const cases: Array<[string, (x: Awaited<ReturnType<typeof scene>>) => Promise<unknown>, string, string]> = [
    ["a check that failed on GitHub", (x) => x.check("lint", "failure"), "required failed", "refused"],
    ["a check that failed and is not required", (x) => x.check("extra", "timed_out"), "required failed", "refused"],
    ["a test that failed on this version", (x) => x.report(A, { rows: [...ROWS.filter((r) => r.id !== "commands"), row("commands", "failed", "2 of 9 failed.")] }), "tests failed", "refused"],
    ["a test that was never seen failing", (x) => x.report(A, { rows: ROWS.filter((r) => r.id !== "break_once") }), "tests wait", "not_ready"],
    ["a reviewer who asks for changes", (x) => x.review(A, "changes", x.samAgent, "It forgets the margins"), "review failed", "refused"],
    ["a reviewer on GitHub who asks for changes", (x) => x.reviewed("casey-demo", "changes_requested"), "review failed", "refused"],
    ["a part that is only half there", (x) => x.prove(A, [part(2, { left: "Not after an update" })]), "proof wait", "not_ready"],
    ["a branch whose required checks nobody read", (x) => x.pr("edited", A, { base: "release" }), "required wait", "not_ready"],
    ["required checks that are unknown", (x) => x.t.run(async (ctx) => { const p = (await ctx.db.query("repo_profiles").collect())[0]!; await ctx.db.patch(p._id, { requiredChecks: undefined }); }), "required wait", "not_ready"],
    ["a required check that has not reported", (x) => x.t.run(async (ctx) => { const p = (await ctx.db.query("repo_profiles").collect())[0]!; await ctx.db.patch(p._id, { requiredChecks: { branch: "main", names: ["test", "lint", "build"], at: 1 } }); }), "required wait", "not_ready"],
    ["an open question about it", (x) => x.jordan.act("ask.send", { to: "alex-demo", text: "Which margins do you mean?", item: x.id }), "proof wait", "not_ready"],
  ];
  for (const [name, spoil, stands, error] of cases) it(name, async () => {
    const x = await scene(); await x.all(); await ok(x.rules({ agents: true, visible: true, review: false })); await ok(x.ask());
    await spoil(x);
    const no = await x.ask();
    expect(open(no)).toEqual([stands]);
    expect(no).toMatchObject({ ok: false, error });
    // Nor can a person tell an agent to go past it, or an agent ask them to.
    expect(await x.allow()).toMatchObject({ ok: false, error });
    expect(await x.allow(A, x.alexAgent)).toMatchObject({ ok: false, error });
  });
});

describe("what always asks a person", () => {
  const cases: Array<[string, object, object[] | undefined, string, RegExp]> = [
    ["stored data", { files: ["db/migrations/004_margins.ts"] }, undefined, "kept", /stored data/],
    ["who may do what", { files: ["src/auth/session.ts"] }, undefined, "kept", /security or access/],
    ["releases", { files: [".github/workflows/release.yml"] }, undefined, "kept", /releases or live systems/],
    ["a place marked as risky", { files: ["src/billing/total.ts"] }, undefined, "kept", /Money/],
    ["a change whose files were not reported", { files: undefined }, undefined, "kept", /not reported/],
    ["a high risk", { risk: "high", rows: [...ROWS, row("blast", "ok", "It touches 40 files."), row("packages")] }, undefined, "kept", /40 files/],
    ["a new package", { rows: [...ROWS, row("packages", "open", "It adds left-pad.")] }, undefined, "kept", /left-pad/],
    ["a screen without pictures", { files: ["src/Settings.tsx"] }, undefined, "pictures", /no pictures/],
    ["pictures of only one of two parts", { files: ["src/Settings.tsx"] }, [part(1, PICS), part(2)], "pictures", /part 2/],
    ["a part nobody could check", {}, [part(1), { part: 2, unchecked: "No tablet here" }], "proof", /No tablet here/],
  ];
  for (const [name, report, evidence, id, says] of cases) it(name, async () => {
    const x = await scene();
    await x.t.run(async (ctx) => { const p = (await ctx.db.query("repo_profiles").collect())[0]!; await ctx.db.patch(p._id, { risk: [{ path: "src/billing", why: "Money" }] }); });
    await x.all(A, { report, evidence }); await ok(x.rules({ agents: true, visible: true }));
    const no = await x.ask();
    expect(open(no)).toEqual([`${id} person`]); expect(line(no, id)!.text).toMatch(says);
    expect(no).toMatchObject({ ok: false, error: "needs_person" });
    // One person can say yes to exactly this.
    await ok(x.allow()); expect(await x.ask()).toMatchObject({ ok: true, under: "person", allowedBy: "alex-demo" });
  });

  it("a change people see, until the lead allows those too, and then only with pictures", async () => {
    const x = await scene(); await x.all(A, { report: { files: ["src/Settings.tsx"] }, evidence: [part(1, PICS), part(2, PICS)] });
    await ok(x.rules({ agents: true })); expect(open(await x.ask())).toEqual(["pictures person"]);
    await ok(x.rules({ visible: true })); expect(await x.ask()).toMatchObject({ ok: true });
  });

  it("one thing without a test or a picture that shows it", async () => {
    const x = await scene(""), rows = [...ROWS.filter((r) => r.id !== "break_once"), row("break_once", "note", "No new test.")];
    await x.all(A, { report: { rows } }); await ok(x.rules({ agents: true }));
    expect(open(await x.ask())).toEqual(["proof person"]);
    await x.report(A, { rows, pictures: [PICS] }); expect(await x.ask()).toMatchObject({ ok: true });
  });

  it("tells files apart by what they do, and does not count tests", () => {
    expect(["src/author.ts", "src/lists/access-log.ts", "docs/schema-notes.md", "tests/auth.test.ts", "src/released.ts"].map((f) => keptFor([f]).length)).toEqual([0, 1, 0, 0, 0]);
    for (const f of ["convex/schema.ts", "src/userAuth.ts", "src/authService.ts", "src/Session.tsx", "src/authorize.ts", "src/lib/permissions.ts", "infra/main.tf", "deploy.sh", "Dockerfile", ".github/CODEOWNERS"]) expect(keptFor([f]), f).toHaveLength(1);
    expect(keptFor(["src/a.ts", "src/pay/x/y.ts"], [{ path: "src/pay/**", why: "Money" }])).toEqual(["It changes src/pay/x/y.ts: Money"]);
    expect([["src/a.css"], ["src/a.test.tsx"], ["src/a.ts"]].map(seenByPeople)).toEqual([true, false, false]);
  });
});

describe("who can read it for somebody else", () => {
  it("is nobody who wrote a part of it, here or on GitHub", async () => {
    const x = await scene(); await x.prove(); await x.report(); await x.check("test"); await x.check("lint"); await ok(x.rules({ agents: true }));
    expect(await x.review(A, "pass", x.alexAgent)).toMatchObject({ ok: false, error: "not_independent" });
    await x.reviewed("alex-demo", "approved"); expect(open(await x.ask())).toEqual(["review wait"]);
    await x.reviewed("casey-demo", "approved"); expect(await x.ask()).toMatchObject({ ok: true });
    await x.reviewed("casey-demo", "dismissed"); expect(open(await x.ask())).toEqual(["review wait"]);
  });

  it("is no longer the one who read it and then took the work over", async () => {
    const x = await scene(); await x.all(); await ok(x.rules({ agents: true })); await ok(x.ask());
    await ok(x.jordanAgent.act("item.takeover", { id: x.id, why: "Agreed" }));
    expect(open(await x.ask(A, x.jordanAgent))).toEqual(["review wait"]);
  });

  it("is not somebody else while the one who asked for changes has not looked again", async () => {
    for (const no of ["here", "on GitHub"]) {
      const x = await scene(); await x.prove(); await x.report(); await ok(x.rules({ agents: true }));
      if (no === "here") await ok(x.review(A, "changes", x.samAgent, "It forgets the margins")); else await x.reviewed("casey-demo", "changes_requested");
      await x.pr("synchronize", B); await x.all(B); // read and passed by Jordan's agent
      const got = await x.ask(B); expect(open(got), no).toEqual(["review wait"]); expect(line(got, "review")!.text).toMatch(/asked for changes on aaaaaaa and has not looked again/);
      if (no === "here") await ok(x.review(B, "pass", x.samAgent)); else await x.reviewed("casey-demo", "approved", B);
      expect(await x.ask(B), no).toMatchObject({ ok: true });
    }
  });

  it("does not forget who asked for changes when a new version comes", async () => {
    const x = await scene(); await x.prove(); await x.report(); await ok(x.review(A, "changes", x.samAgent, "It forgets the margins")); await ok(x.rules({ agents: true, review: false }));
    await x.pr("synchronize", B); await x.prove(B); await x.report(B); await x.check("test", "success", B); await x.check("lint", "success", B);
    // Also where the project does not ask for a review: somebody said no.
    expect(line(await x.ask(B), "review")).toMatchObject({ state: "wait", text: "sam’s gemini asked for changes on aaaaaaa and has not looked again." });
    await ok(x.review(B, "pass", x.samAgent)); expect(await x.ask(B)).toMatchObject({ ok: true });
  });
});

describe("a yes to something else than what was shown", () => {
  const asked = async (more: object = {}) => { const x = await scene(); await x.all(A, more); await ok(x.allow(A, x.alexAgent)); return { x, card: (await x.alex.read("approval.list")).approvals[0] }; };
  const later: Array<[string, (x: Awaited<ReturnType<typeof scene>>) => Promise<unknown>]> = [
    ["a sensitive file that is reported later", (x) => x.report(A, { files: ["src/auth/session.ts"] })],
    ["a part that turns out not to be checked", (x) => x.prove(A, [{ part: 2, unchecked: "No tablet here" }])],
    ["another agent that took the work over", (x) => ok(x.samAgent.act("item.takeover", { id: x.id, why: "Agreed" }))],
  ];
  for (const [name, change] of later) it(`is not given for ${name}`, async () => {
    const { x, card } = await asked(), shown = (await x.show()).merge.shown;
    await change(x);
    expect((await x.alex.read("approval.list")).approvals).toEqual([]);
    expect(await x.alex.act("approval.decide", { approval: card.id, answer: "agree" })).toMatchObject({ ok: false });
    // Nor from a page that was open before.
    expect(await x.alex.act("merge.allow", { item: x.id, sha: A, ...shown })).toMatchObject({ ok: false, error: "changed_since" });
    expect((await x.row()).allowed).toBeUndefined();
  });

  it("is asked with every reason whole, however many there are", async () => {
    const long = Array.from({ length: 5 }, (_, n) => `- Screen ${n + 1}: ${"the margins stay after a restart ".repeat(2)}`).join("\n"), x = await scene(long);
    await x.all(A, { evidence: Array.from({ length: 5 }, (_, n) => ({ part: n + 1, unchecked: `Reason ${n + 1} ${"is a long one ".repeat(11)}` })) }); await ok(x.allow(A, x.alexAgent));
    const [card] = (await x.alex.read("approval.list")).approvals;
    expect(card.why.length).toBeGreaterThan(600); expect(card.why).toContain("Reason 5"); expect(card.why).toContain("a person merges");
    await ok(x.alex.act("approval.decide", { approval: card.id, answer: "agree" })); expect(await x.ask()).toMatchObject({ ok: true, under: "person" });
  });

  it("does not change rules other than the ones described", async () => {
    const x = await scene(); await ok(x.rules({ agents: true }, x.alexAgent));
    const [card] = (await x.alex.read("approval.list")).approvals;
    await ok(x.rules({ review: false }));
    expect((await x.alex.read("approval.list")).approvals).toEqual([]);
    expect(await x.alex.act("approval.decide", { approval: card.id, answer: "agree" })).toMatchObject({ ok: false });
    expect((await x.alex.read("project.open", { project: "reader" })).project.merging).toMatchObject({ agents: false, review: false });
    // Doing it by hand answers the question.
    await ok(x.rules({ review: true })); await ok(x.rules({ agents: true }));
    expect((await x.alex.read("approval.list", { id: card.id })).approvals).toMatchObject([{ state: "agreed" }]);
  });
});

describe("one person's yes", () => {
  it("is asked for by the agent, with what stands in the way, and holds for this version only", async () => {
    const x = await scene(); await x.all();
    await ok(x.allow(A, x.alexAgent));
    const [a] = (await x.alex.read("approval.list")).approvals;
    expect(a).toMatchObject({ op: "merge.allow", yes: "Let it merge", itemId: x.id, text: "Let alex-demo’s claude merge “Keep your settings” (reader-app#7 at aaaaaaa)?", why: "In Reader a person merges, also when everything has passed." });
    await ok(x.alex.act("approval.decide", { approval: a.id, answer: "agree" }));
    expect(await x.ask()).toMatchObject({ ok: true, under: "person", allowedBy: "alex-demo" });
    await x.pr("synchronize", B); await x.all(B);
    expect(await x.ask(B)).toMatchObject({ ok: false, error: "needs_person" });
  });

  it("is not left standing as a question about a version that is gone", async () => {
    const x = await scene(); await x.all(); await ok(x.allow(A, x.alexAgent));
    const [a] = (await x.alex.read("approval.list")).approvals;
    await x.pr("synchronize", B);
    expect((await x.alex.read("approval.list")).approvals).toEqual([]);
    expect(await x.alex.act("approval.decide", { approval: a.id, answer: "agree" })).toMatchObject({ ok: false });
    expect((await x.row()).allowed).toBeUndefined();
  });

  it("does not cover what came to light after it, and can be taken back", async () => {
    const x = await scene(); await x.all(); const yes = await ok(x.allow());
    expect(yes.undo).toEqual({ op: "merge.allow", args: { item: x.id, sha: A, off: true } });
    await x.report(A, { files: ["src/auth/session.ts"] });
    expect(open(await x.ask())).toEqual(["kept person", "merge person"]); expect((await x.ask()).ok).toBe(false);
    await ok(x.allow()); expect(await x.ask()).toMatchObject({ ok: true });
    await ok(x.alex.act(yes.undo.op, yes.undo.args));
    expect(await x.ask()).toMatchObject({ ok: false, error: "needs_person" }); expect((await x.row()).cleared).toBeUndefined();
  });

  it("comes only from somebody who can change the repository", async () => {
    const x = await scene(); await x.all();
    expect(await x.allow(A, x.sam)).toMatchObject({ ok: false, error: "not_allowed" });
    expect(await x.ask()).toMatchObject({ ok: false });
    await ok(x.allow(A, x.jordan)); expect(await x.ask()).toMatchObject({ ok: true, allowedBy: "jordan-demo" });
  });
});

describe("a part nobody could check", () => {
  it("is said with a reason, and not together with a claim that it was seen", async () => {
    const x = await scene(), give = (e: object) => x.alexAgent.act("item.report", { id: x.id, text: "Kept", evidence: [e] });
    for (const wrong of [{ part: 1, unchecked: " " }, { ...part(1), unchecked: "No tablet" }, { part: 1, unchecked: "No tablet", ...PICS }, part(1, { before: PICS.before }), part(1, { ...PICS, after: "http://example.com/a.png" }), part(1, { ...PICS, after: "javascript:alert(1)" })]) expect(await give(wrong)).toMatchObject({ ok: false });
    await ok(give({ part: 1, unchecked: "No tablet here." }));
    expect((await x.show()).parts.map((p) => p.state)).toEqual(["unchecked", "missing"]);
    // The work is not closed by an agent as if it had been seen.
    expect(await x.alexAgent.act("item.done", { id: x.id, summary: "Kept", evidence: [part(2)] })).toMatchObject({ ok: false, error: "parts_unresolved" });
  });

  it("stays in sight after the merge a person allowed knowing it", async () => {
    const x = await scene(); await x.all(A, { evidence: [part(1), { part: 2, unchecked: "No tablet here" }] });
    await ok(x.allow()); await ok(x.ask()); await x.merged();
    expect((await x.show()).item).toMatchObject({ state: "done", proof: { under: "person", allowedBy: "alex-demo" } });
    const [done] = (await x.jordan.read("done.list")).items;
    expect(done.gaps).toEqual(["Settings: the margins stay after a restart: No tablet here"]);
  });

  it("keeps the work open when it was merged without that yes", async () => {
    const x = await scene(); await x.all(A, { evidence: [part(1), { part: 2, unchecked: "No tablet here" }] });
    await x.merged();
    expect((await x.show()).item.state).toBe("in_progress");
  });
});

describe("two agents and a person, a partial failure and a takeover", () => {
  it("goes from a red check through another agent's hands to a merge that a person allowed", async () => {
    const x = await scene();
    // The first agent gets one of two parts done, a check is red, and it is gone.
    await x.prove(A, [part(1), part(2, { left: "Margins are lost after an update" })]); await x.report(); await x.check("test", "failure"); await x.check("lint");
    expect(await x.ask()).toMatchObject({ ok: false, error: "refused" });
    // An early yes is not possible, so none can lie around for the next agent.
    expect(await x.allow()).toMatchObject({ ok: false, error: "refused" });
    await ok(x.jordanAgent.act("item.takeover", { id: x.id, why: "Nothing came for a day" }));
    expect(await x.ask()).toMatchObject({ ok: false, error: "moved_on" });
    // The second one ends it on a new version. The first cannot review it: a part of it is its own.
    await x.pr("synchronize", B); await x.prove(B, [part(1), part(2, { shows: undefined, where: undefined, unchecked: "No old version here to update from" })], x.jordanAgent); await x.report(B, {}, x.jordanAgent); await x.check("test", "success", B); await x.check("lint", "success", B);
    expect(await x.review(B, "pass", x.alexAgent)).toMatchObject({ ok: false, error: "not_independent" });
    expect(open(await x.ask(B, x.jordanAgent))).toEqual(["proof person", "review wait", "merge person"]);
    await ok(x.review(B, "pass", x.samAgent));
    // Its person reads what is missing, and says yes to this version.
    await ok(x.allow(B, x.jordanAgent));
    const [a] = (await x.jordan.read("approval.list")).approvals;
    expect(a).toMatchObject({ mine: true, text: "Let jordan-demo’s codex merge “Keep your settings” (reader-app#7 at bbbbbbb)?" }); expect(a.why).toContain("No old version here to update from");
    expect(await x.ask(B, x.jordanAgent)).toMatchObject({ ok: false, error: "needs_person" });
    await ok(x.jordan.act("approval.decide", { approval: a.id, answer: "agree" }));
    // The one that lost the work cannot use that yes. The one that has it can.
    expect(await x.ask(B, x.alexAgent)).toMatchObject({ ok: false, error: "moved_on" });
    expect(await x.ask(B, x.jordanAgent)).toMatchObject({ ok: true, under: "person", allowedBy: "jordan-demo", command: `gh pr merge ${URL} --match-head-commit ${B}` });
    await x.merged(B, { mergedBy: "jordan-demo" });
    const done = await x.show();
    expect(done.item).toMatchObject({ state: "done", proof: { kind: "merged", under: "person", allowedBy: "jordan-demo" } });
    expect(done.parts.map((p) => p.state)).toEqual(["shown", "unchecked"]);
  });

  it("tells whoever gave the rule what was merged under it, though somebody else had the work", async () => {
    const x = await scene(); await ok(x.rules({ agents: true })); await ok(x.jordanAgent.act("item.takeover", { id: x.id, why: "Agreed" }));
    await x.prove(A, undefined, x.jordanAgent); await x.report(A, {}, x.jordanAgent); await ok(x.review(A, "pass", x.samAgent)); await x.check("test"); await x.check("lint");
    await ok(x.ask(A, x.jordanAgent)); await x.merged();
    for (const h of [x.alex, x.jordan]) expect((await h.read("inbox.list")).notices.map((n: any) => n.text).filter((s: string) => /is done/.test(s)), h.login).toEqual(["“Keep your settings” is done, merged by an agent under the project’s rules."]);
  });

  it("gives a yes to the agent that had the work, not to the one that takes it over", async () => {
    const x = await scene(); await x.all(); await ok(x.allow()); await ok(x.ask());
    await x.t.run(async (ctx) => { const i = (await ctx.db.query("work_items").collect()).find((q) => q.itemId === x.id)!; await ctx.db.patch(i._id, { ownerActor: "sam/gemini", ownerLogin: "sam" }); });
    expect(await x.ask(A, x.samAgent)).toMatchObject({ ok: false, error: "needs_person" });
    expect(await x.ask()).toMatchObject({ ok: false });
  });

  it("does not let a helper merge, nor an agent whose run has ended", async () => {
    const x = await scene(); await x.all(); await ok(x.rules({ agents: true }));
    await ok(x.samAgent.act("item.join", { id: x.id }));
    expect(await x.ask(A, x.samAgent)).toMatchObject({ ok: false, error: "helper" });
    const old = await x.t.mutation(internal.ops.actAs, { tenant: "acme", login: "alex-demo", actor: "alex-demo/claude", op: "merge.ask", args: { id: x.id, sha: A }, claim: { item: x.id, n: 99 } }).then((r) => r, (e) => (typeof e.data === "string" ? JSON.parse(e.data) : e.data));
    expect(old).toMatchObject({ ok: false }); expect((await x.row()).cleared).toBeUndefined();
  });
});

describe("work somebody may not see", () => {
  it("looks like work that does not exist, in another organization too", async () => {
    const x = await scene(); await x.all();
    await x.t.run(async (ctx) => { const r = (await ctx.db.query("repo_access").collect()).find((q) => q.login === "sam")!; await ctx.db.patch(r._id, { level: "none" } as any); });
    const outside = await agent(x.t, "robin-demo", "claude", "example-org"), blank = (r: Reply, id: string) => JSON.stringify(r).replaceAll(id, "…");
    for (const [hand, name] of [[x.sam, "closed"], [outside, "other"]] as const) {
      const real = await hand.read("merge.show", { id: x.id }), none = await hand.read("merge.show", { id: "item-none" });
      expect(blank(real, x.id), name).toBe(blank(none, "item-none")); expect(real.ok).toBe(false);
      for (const [op, key] of [["merge.ask", "id"], ["merge.allow", "item"]] as const) {
        const a = await hand.act(op, { [key]: x.id, sha: A }), b = await hand.act(op, { [key]: "item-none", sha: A });
        expect(blank(a, x.id), `${name} ${op}`).toBe(blank(b, "item-none")); expect(a.ok).toBe(false);
      }
    }
    expect(blank(await outside.act("merge.rules", { project: "reader", agents: false }), "reader")).toBe(blank(await outside.act("merge.rules", { project: "nothing", agents: false }), "nothing"));
  });
});

describe("which checks GitHub requires", () => {
  beforeEach(withApp); afterEach(withoutApp);
  const read = async (more: object) => {
    const x = await team(), gh = fakeGithub({ [REPO]: { commits: [], can: { "alex-demo": "admin" }, required: true, ...more } as any });
    gh.commit(REPO, { "README.md": "Hello" });
    await x.t.mutation(internal.vaultSync.onInstalled, { tenant: "acme" }).catch(() => undefined);
    await x.t.run(async (ctx) => { await ctx.db.insert("vault_sources", { tenant: "acme", repo: REPO, owner: "acme", state: "waiting", claim: 0, pages: 0, held: 0, areas: [], connectedBy: "alex-demo", connectedAt: 1 } as any); await ctx.db.insert("repo_profiles", { tenant: "acme", repo: REPO, levels: [], commands: [], bounds: [], risk: [], debt: [], requiredChecks: { branch: "main", names: ["old"], at: 1 }, updatedBy: "lattice/auto", updatedAt: 1 } as any); });
    expect(await x.t.action(internal.vaultSync.syncRepo, { tenant: "acme", repo: REPO })).toMatchObject({ ok: true });
    return x.t.run(async (ctx) => (await ctx.db.query("repo_profiles").collect())[0]!.requiredChecks);
  };
  it("are read from the branch and from the repository's rules together", async () => {
    expect(await read({ rules: [{ type: "required_status_checks", parameters: { required_status_checks: [{ context: "test" }, { context: "lattice-safeguards" }] } }, { type: "deletion" }] })).toMatchObject({ branch: "main", names: ["lattice-safeguards", "test"] });
    expect(await read({ required: undefined, rules: [] })).toMatchObject({ names: [] });
  });
  it("are unknown, and not the old ones, when GitHub does not say", async () => {
    expect(await read({})).toBeFalsy();
  });
});
