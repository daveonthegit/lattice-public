import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { internal } from "../convex/_generated/api";
import { atDepth, codeRefs, HELD_LINE, holdSecrets, mayRead, pageFrom, passagesFor, sectionsOf } from "../convex/lib/vault";
import { fakeGithub, withApp, withoutApp } from "./fakeGithub";
import { createTestBackend } from "./helpers";
import { person, team } from "./team";

const README = "# Reader app\n\nReads articles on a phone, even with no signal. It talks to `sync-service`.\n\n## Set up\n\nYou need Node 20.\n\n```sh\nnpm install\nnpm run dev\n```\n";
const OFFLINE = "# How offline reading works\n\nArticles are stored in a table in `src/db.ts` before they are shown. The reader never waits for the network.\n\n## Why a table\n\nA table can be searched while the phone is offline, which files could not do quickly.\n";
const ADR = "# Keep articles in a table\n\nStatus: superseded by [0002](0002-sqlite.md)\n\nWe stored files first.\n";
const ADR2 = "# Use one database file\n\nStatus: accepted\n\nOne file is easier to move between phones than many small ones.\n";
const base = { "README.md": README, "docs/offline.md": OFFLINE, "docs/adr/0001-table.md": ADR, "docs/adr/0002-sqlite.md": ADR2, "src/db.ts": "export const v = 1;", "package.json": JSON.stringify({ engines: { node: ">=22" }, scripts: { dev: "vite", test: "vitest" } }), CODEOWNERS: "* @alex-demo\n/src/db.ts @jordan-demo\n" };

describe("reading files", () => {
  it("never opens files that usually hold secrets", () => {
    for (const p of [".env", "docs/.env.local", "docs/secrets.md", "docs/id_rsa", "docs/server.pem", "docs/aws-credentials.md", "node_modules/x/README.md"]) expect(mayRead(p), p).toBe(false);
    for (const p of ["README.md", "docs/setup.md", "docs/adr/0001-x.md", "packages/ui/README.md", ".github/CODEOWNERS", "package.json"]) expect(mayRead(p), p).toBe(true);
    expect([mayRead("notes/a.md"), mayRead("notes/a.md", "notes"), mayRead("docs/a.md", "notes")]).toEqual([false, true, false]);
  });

  it("holds back lines that carry a secret and keeps the rest", () => {
    const fake = ["ghp_" + "a1B2c3D4e5F6g7H8i9J0k1L2", "AKIA" + "ABCDEFGHIJKLMNOP", "postgres" + "://app:hunter22@db.example.com/x", "API_KEY=" + "a8f3k29dk3920fkd"];
    const { text, held } = holdSecrets(["before", ...fake.map((f) => `use ${f} here`), "-----BEGIN " + "PRIVATE KEY-----", "MIIabc", "-----END " + "PRIVATE KEY-----", "after"].join("\n"));
    expect(held).toBe(5);
    expect(text.split("\n")).toEqual(["before", ...Array(5).fill(HELD_LINE), "after"]);
    // Words about secrets are not secrets.
    const prose = "The token: rotated weekly.\nSet API_KEY=<your key>\npassword: process.env.PASSWORD1\nThe API key is stored in the vault.";
    expect(holdSecrets(prose)).toEqual({ text: prose, held: 0 });
  });

  it("cuts one page to three depths without losing a heading", () => {
    const long = `${README}\n## Commands\n\nRun these.\n\n\`\`\`sh\n${"echo hi\n".repeat(12)}\`\`\`\n`;
    const p = { lead: "x", body: long, article: false };
    const [o, d, t] = (["overview", "detailed", "technical"] as const).map((x) => atDepth(p, x));
    expect(o!.length).toBeLessThan(d!.length); expect(d!.length).toBeLessThan(t!.length);
    for (const text of [o, d, t]) expect(sectionsOf(text!).map((s) => s.title)).toEqual(["Reader app", "Set up", "Commands"]);
    expect(d).toContain("12 lines of sh: see Technical");
  });

  it("finds the code a page describes, only if it exists", () => {
    expect(codeRefs("docs/a.md", "See `src/db.ts`, `src/gone.ts` and [it](../src/app.ts#L3).", new Set(["src/db.ts", "src/app.ts"]))).toEqual(["src/db.ts", "src/app.ts"]);
    expect(pageFrom("reader-app", "docs/adr/0001-table.md", ADR, new Set())).toMatchObject({ kind: "decision", status: "superseded", replacedBy: "docs/adr/0002-sqlite.md" });
  });

  it("introduces a decision with what was decided, not with its status line", () => {
    expect(pageFrom("reader-app", "docs/adr/0002-sqlite.md", ADR2, new Set()).lead).toBe("One file is easier to move between phones than many small ones.");
  });

  it("quotes the passage that answers a question and stays silent when none does", () => {
    const pages = [{ pageId: "a", title: "How offline reading works", body: OFFLINE }];
    expect(passagesFor("Why are articles stored in a table?", pages)[0]!.text).toContain("table");
    expect(passagesFor("Who pays the electricity bill?", pages)).toEqual([]);
  });

  it("answers why with the reason, and takes one point of a list at a time", () => {
    const body = "# Places\n\n## Rule\n\nThe furthest place wins between two phones.\n\n## Trouble\n\n- The phone was full, so nothing was written.\n- Two phones were used. The furthest place wins.\n\n## Reason\n\nThe furthest place wins because losing it is worse.\n";
    const found = passagesFor("Why does the furthest place win?", [{ pageId: "a", title: "Places", body }]);
    expect(found[0]!.text).toContain("because losing it is worse");
    expect(found.some((f) => f.text.includes("phone was full"))).toBe(false);
  });

  it("answers how to run something with its command, and where something is with its row", () => {
    const body = "# Sync service\n\nSends new articles.\n\n## Set it up\n\n```sh\nnpm install\nnpm run dev\n```\n\n## Folders\n\n| Folder | Holds |\n| --- | --- |\n| `src/store` | Saved articles |\n| `src/pay` | Prices |\n";
    const pages = [{ pageId: "a", title: "Sync service", body }];
    expect(passagesFor("How do I run the sync service?", pages)[0]!.text).toBe("npm install, npm run dev");
    expect(passagesFor("Where are saved articles?", pages)[0]!.text).toBe("src/store: Saved articles");
  });
});

describe("connected repositories", () => {
  beforeEach(withApp);
  afterEach(() => { withoutApp(); vi.useRealTimers(); });

  async function connected() {
    const x = await team();
    const gh = fakeGithub({ "reader-app": { commits: [], can: { "alex-demo": "maintain", "jordan-demo": "read" } }, payroll: { commits: [], can: { "jordan-demo": "admin" } } });
    gh.commit("reader-app", base);
    gh.commit("payroll", { "README.md": "# Payroll\n\nPays people offline from a table of articles each month.\n" });
    const sync = (repo = "reader-app") => x.t.action(internal.vaultSync.syncRepo, { tenant: "acme", repo });
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    const connect = async (who: typeof x.alex, repo: string) => { await who.act("know.connect", { repo }); await x.t.finishAllScheduledFunctions(vi.runAllTimers); };
    await connect(x.alex, "reader-app"); await connect(x.jordan, "payroll");
    return { ...x, gh, sync, connect };
  }

  it("reads documents, decisions, owners and commands, each with a status and a source", async () => {
    const { alexAgent } = await connected();
    const page = async (p: string) => (await alexAgent.read("know.read", { page: `reader-app:${p}` })).page;
    expect(await page("docs/offline.md")).toMatchObject({ status: "verified", source: expect.stringContaining("github.com/acme/reader-app/blob/") });
    expect(await page("docs/adr/0001-table.md")).toMatchObject({ status: "superseded" });
    expect((await alexAgent.read("know.read", { page: "reader-app:docs/adr/0001-table.md" })).replacedBy.id).toBe("reader-app:docs/adr/0002-sqlite.md");
    expect(await page("package.json")).toMatchObject({ status: "inferred", title: "Commands in reader-app" });
    expect((await page("CODEOWNERS")).title).toBe("Who looks after reader-app");
    expect((await alexAgent.read("know.read", { page: "reader-app:README.md" })).conflicts).toMatchObject([{ why: "This page says Node 20. package.json needs >=22." }]);
  });

  it("shows nothing from a repository someone cannot open, not even that it exists", async () => {
    const { alexAgent, jordanAgent, samAgent } = await connected();
    expect((await jordanAgent.read("know.search", { q: "payroll pays people" })).results).toHaveLength(1);
    for (const hand of [alexAgent, samAgent]) {
      const seen = JSON.stringify(await Promise.all([hand.read("know.search", { q: "payroll pays people" }), hand.read("know.home"), hand.read("know.map"), hand.read("know.sources"), hand.read("know.changes", { days: 90 }), hand.act("know.ask", { text: "How are people paid each month?" })]));
      expect(seen.toLowerCase()).not.toContain("payroll");
    }
    expect(await alexAgent.read("know.read", { page: "payroll:README.md" })).toMatchObject({ ok: false, status: 404 });
    expect((await samAgent.read("know.home")).total).toBe(0);
    expect(await alexAgent.act("know.write", { title: "Pay", overview: "How pay works", detail: "x", cites: ["payroll:README.md"] })).toMatchObject({ ok: false, status: 404 });
  });

  it("hides an article, its answers and its citations as soon as one source is closed to the reader", async () => {
    const { t, alexAgent, jordanAgent, gh } = await connected();
    gh.repos.payroll!.can["alex-demo"] = "read";
    await t.action(internal.vaultSync.refreshAccess, { tenant: "acme" });
    const made = await jordanAgent.act("know.write", { title: "Pay and reading", overview: "How both fit.", detail: "They share nothing.", cites: ["payroll:README.md", "reader-app:README.md"] });
    const q = await alexAgent.act("know.ask", { text: "How are people paid each month?" });
    await alexAgent.act("know.answer", { question: q.id, text: "Once a month.", cites: ["payroll:README.md"] });
    expect((await alexAgent.read("know.read", { page: made.id })).ok).toBe(true);
    delete gh.repos.payroll!.can["alex-demo"];
    await t.mutation(internal.github.recordSignal, { signal: { kind: "access", owner: "acme", repo: "payroll", login: "alex-demo" } });
    // Closed at once, before GitHub is even asked again.
    expect(await alexAgent.read("know.read", { page: made.id })).toMatchObject({ ok: false, status: 404 });
    expect(JSON.stringify(await alexAgent.read("know.questions"))).not.toContain("Once a month");
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await alexAgent.read("know.search", { q: "pay" })).results).toEqual([]);
    expect((await jordanAgent.read("know.read", { page: made.id })).ok).toBe(true);
  });

  it("treats an old answer about access as no", async () => {
    const { t, alexAgent } = await connected();
    const later = Date.now() + 7 * 3_600_000;
    expect((await alexAgent.read("know.home", {}, { now: later })).total).toBe(0);
    expect((await t.mutation(internal.ops.sweep, { now: later })).access).toBeGreaterThan(0);
    expect((await alexAgent.read("know.home")).total).toBe(0);
  });

  it("fetches only what changed, and removes what was deleted", async () => {
    const { gh, sync, alexAgent } = await connected();
    gh.commit("reader-app", { "docs/offline.md": `${OFFLINE}\nNew words.\n`, "docs/adr/0002-sqlite.md": null });
    gh.calls.length = 0;
    expect(await sync()).toMatchObject({ ok: true, read: 1 });
    expect(gh.calls.filter((c) => c.includes("/git/blobs/"))).toHaveLength(1);
    expect(await alexAgent.read("know.read", { page: "reader-app:docs/adr/0002-sqlite.md" })).toMatchObject({ ok: false });
    expect((await alexAgent.read("know.search", { q: "easier to move" })).results).toEqual([]);
  });

  it("says a page is out of date when the code it describes changed, and that a person's check settles it", async () => {
    const { gh, sync, alex, alexAgent } = await connected();
    const page = "reader-app:docs/offline.md";
    gh.commit("reader-app", { "src/db.ts": "export const v = 2;" });
    await sync();
    expect((await alexAgent.read("know.read", { page })).page).toMatchObject({ status: "stale", why: "src/db.ts changed after this was written." });
    expect(await alexAgent.act("know.check", { page })).toMatchObject({ pending: true });
    expect((await alexAgent.read("know.read", { page })).page.status).toBe("stale");
    await alex.act("know.check", { page });
    await sync();
    expect((await alexAgent.read("know.read", { page })).page).toMatchObject({ status: "verified", checkedBy: "alex-demo" });
  });

  it("keeps a reader's report through a new sync until the page itself changes", async () => {
    const { gh, sync, alexAgent } = await connected();
    const page = "reader-app:docs/offline.md", status = async () => (await alexAgent.read("know.read", { page })).page.status;
    await alexAgent.act("know.flag", { page, why: "It is two tables now" });
    await sync(); expect(await status()).toBe("stale");
    gh.commit("reader-app", { "docs/offline.md": `${OFFLINE}\nTwo tables.\n` });
    await sync(); expect(await status()).toBe("verified");
  });

  it("marks an article proposed until checked, and out of date when a source changes", async () => {
    const { gh, sync, alex, alexAgent } = await connected();
    const { id } = await alexAgent.act("know.write", { title: "Reading with no signal", overview: "Stored first.", detail: "Longer.", cites: ["reader-app:docs/offline.md"] });
    const at = async () => (await alexAgent.read("know.read", { page: id })).page;
    expect((await at()).status).toBe("proposed");
    await alex.act("know.check", { page: id });
    expect((await at()).status).toBe("verified");
    gh.commit("reader-app", { "docs/offline.md": `${OFFLINE}\nChanged.\n` });
    await sync();
    expect(await at()).toMatchObject({ status: "stale", why: expect.stringContaining("changed after this was written") });
  });

  it("does not let an overtaken or repeated run publish over a newer one", async () => {
    const { t, alexAgent } = await connected();
    const target = { tenant: "acme", repo: "reader-app" };
    const slow = (await t.mutation(internal.vaultSync.begin, target))!, fast = (await t.mutation(internal.vaultSync.begin, target))!;
    const old = pageFrom("reader-app", "README.md", "# Old words\n\nFrom a run that was overtaken.\n", new Set());
    const page = { ...old, codePaths: [], sha: "old", changedAt: 1 };
    expect((await t.mutation(internal.vaultSync.put, { ...target, claim: slow.claim, pages: [page] })).ok).toBe(false);
    const done = (claim: number, paths: string[]) => t.mutation(internal.vaultSync.finish, { ...target, claim, headSha: "x", paths, code: [], areas: [] });
    expect((await done(fast.claim, ["README.md", "docs/offline.md"])).ok).toBe(true);
    expect((await done(slow.claim, [])).ok).toBe(false);
    expect((await done(fast.claim, [])).ok).toBe(false);
    expect((await alexAgent.read("know.home")).total).toBe(2);
  });

  it("keeps the last good pages when GitHub fails, says so, and recovers", async () => {
    const { gh, sync, alexAgent } = await connected();
    const before = (await alexAgent.read("know.home")).total;
    gh.fail(true);
    expect((await sync()).ok).toBe(false);
    expect((await alexAgent.read("know.home")).total).toBe(before);
    expect((await alexAgent.read("know.sources")).sources[0]).toMatchObject({ state: "ready", error: expect.any(String) });
    gh.fail(false);
    expect((await sync()).ok).toBe(true);
    expect((await alexAgent.read("know.sources")).sources[0].error).toBeUndefined();
  });

  it("refuses a repository the person who connects it cannot open", async () => {
    const { samAgent, t, alexAgent } = await connected();
    await samAgent.act("know.connect", { repo: "payroll" });
    await alexAgent.act("know.connect", { repo: "unknown-repo" });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await alexAgent.read("know.sources")).sources.find((s: any) => s.repo === "unknown-repo").state).toBe("failed");
  });

  it("finds every repository a person can open, and leaves removed ones alone", async () => {
    const { t, gh, alex, alexAgent } = await connected();
    gh.repos["sync-service"] = { commits: [], can: { "alex-demo": "write" } };
    gh.commit("sync-service", { "README.md": "# Sync service\n\nMoves articles between phones.\n" });
    expect((await alex.act("know.disconnect", { repo: "reader-app" })).ok).toBe(true);
    await alexAgent.act("know.connect", {});
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await alexAgent.read("know.sources")).sources.map((s: any) => s.repo)).not.toContain("payroll");
    expect((await alexAgent.read("know.search", { q: "moves articles" })).results).toHaveLength(1);
    expect(await alexAgent.read("know.read", { page: "reader-app:README.md" })).toMatchObject({ ok: false });
  });

  it("draws a line between repositories only from pages the reader can open", async () => {
    const { t, gh, alex, alexAgent, connect } = await connected();
    gh.repos["sync-service"] = { commits: [], can: { "alex-demo": "write" } };
    gh.commit("sync-service", { "README.md": "# Sync service\n\nMoves articles.\n" });
    await connect(alex, "sync-service");
    expect((await alexAgent.read("know.map")).links).toMatchObject([{ from: "reader-app", to: "sync-service" }]);
    expect(t).toBeTruthy();
  });

  it("gives an agent the same reading a person sees, with the reason", async () => {
    const { alex, alexAgent, add } = await connected();
    const id = await add("Store articles for offline reading", { paths: ["src/db.ts"] });
    await alex.act("item.give", { id, to: "me" });
    const seen = (await alex.read("know.home")).task, pack = await alexAgent.act("item.start", { id });
    expect(pack.reading.map((r: any) => r.id)).toEqual(seen.reading.map((r: any) => r.id));
    expect(pack.reading[0]).toMatchObject({ id: "reader-app:docs/offline.md", because: "Describes db.ts, which this changes" });
  });

  it("takes someone new from a role to a first assignment", async () => {
    const { alex, alexAgent, add } = await connected();
    const id = await add("Show how many articles are stored", { size: "S" });
    expect((await alex.read("start.show")).steps.filter((s: any) => s.done).map((s: any) => s.key)).toEqual(["agent"]);
    await alex.act("start.role", { role: "engineer" });
    const start = await alex.read("start.show");
    expect(start.path[0].kind).toBe("setup"); expect(start.first[0].item.id).toBe(id);
    for (const p of start.path) await alex.act("know.progress", { page: p.id, progress: 1 });
    await alexAgent.act("item.start", { id }); await alexAgent.act("item.done", { id, summary: "Shown" });
    expect((await alex.read("start.show")).complete).toBe(true);
  });

  it("tells the first person in an empty organization what to do first", async () => {
    const t = createTestBackend(), alex = await person(t, "alex-demo"), steps = async () => (await alex.read("start.show")).steps.filter((s: any) => !s.done).map((s: any) => s.key);
    expect(await steps()).toEqual(["repo", "agent", "add", "role", "read", "task", "finish"]);
    await alex.act("project.add", { id: "reader", name: "Reader" }); await alex.act("item.add", { project: "reader", title: "Store articles" });
    expect(await steps()).toEqual(["repo", "agent", "role", "read", "task", "finish"]);
  });

  it("remembers reading, bookmarks and notes, and keeps private notes private", async () => {
    const { alex, jordan } = await connected();
    const page = "reader-app:docs/offline.md";
    await alex.act("know.progress", { page, progress: 0.4 }); await alex.act("know.bookmark", { page });
    await alex.act("know.note", { page, quote: "a table", text: "Mine" }); await alex.act("know.note", { page, quote: "a table", text: "For all", shared: true });
    const home = await alex.read("know.home");
    expect(home.reading).toMatchObject([{ id: page, progress: 0.4 }]); expect(home.bookmarks).toHaveLength(1);
    expect((await jordan.read("know.read", { page })).notes.map((n: any) => n.text)).toEqual(["For all"]);
    const [mine] = (await alex.read("know.read", { page })).notes;
    expect(await jordan.act("know.unnote", { note: mine.id })).toMatchObject({ ok: false, status: 404 });
  });

  it("refuses an answer with no source, or with a secret in it", async () => {
    const { alexAgent } = await connected();
    const { id } = await alexAgent.act("know.ask", { text: "Which database engine is used?" });
    expect(await alexAgent.act("know.answer", { question: id, text: "SQLite", cites: [] })).toMatchObject({ error: "cite_needed" });
    expect(await alexAgent.act("know.answer", { question: id, text: "Use ghp_" + "a1B2c3D4e5F6g7H8i9J0k1L2", cites: ["reader-app:README.md"] })).toMatchObject({ error: "looks_secret" });
    expect(await alexAgent.act("know.write", { title: "Release access", overview: "How to release", detail: "Use ghp_" + "a1B2c3D4e5F6g7H8i9J0k1L2", cites: ["reader-app:README.md"] })).toMatchObject({ error: "looks_secret" });
  });
});
