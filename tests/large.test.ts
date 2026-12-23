// A large workspace: more than 100 repositories and more than 1,000
// assignments. Whatever a list leaves out, it has to say so, and following it
// has to reach every record once. Small and exact sizes are here as well,
// because the edges of a part are where rows get lost.
import { beforeAll, describe, expect, test } from "vitest";
import { api } from "../convex/_generated/api";
import { cursorOf, partOf, readCursor, type Part } from "../convex/lib/ops/page";
import { briefly } from "../convex/lib/ops/brief";
import { groupLog, type LogEntry } from "../web/src/groups";
import { createTestBackend } from "./helpers";
import { CUT_ASK, itemId, itemTitle, LARGE, LONG_ASK, plantLarge, REPEATED, repoName } from "./large";
import { agent, person, team, type Hand, type Reply } from "./team";

type Row = Record<string, any>;
/** Follows a list to its end, and checks what must hold for every list. */
async function all(who: Hand, op: string, args: Row, key: string, id = "id"): Promise<{ rows: Row[]; first: Reply; parts: number }> {
  const rows: Row[] = []; let first: Reply | undefined, after: string | undefined, parts = 0;
  do {
    const r = await who.read(op, { ...args, ...(after ? { after } : {}) });
    expect(r.ok, `${op}: ${r.say}`).toBe(true);
    if (r.total !== undefined) { expect(r.from, `${op}: where the part begins`).toBe(r[key].length ? rows.length + 1 : 0); expect(r.total).toBe((first ?? r).total); }
    first ??= r; rows.push(...r[key]); after = r.next; parts++;
    expect(parts, `${op} does not end`).toBeLessThan(200);
  } while (after);
  expect(new Set(rows.map((x) => x[id])).size, `${op} repeats a row`).toBe(rows.length);
  if (first.total !== undefined) expect(rows.length, `${op} skips a row`).toBe(first.total);
  return { rows, first, parts };
}

describe("one part of a list", () => {
  const rows = (n: number) => Array.from({ length: n }, (_, k) => ({ id: `r${String(k).padStart(3, "0")}`, at: Math.floor(k / 4) }));
  const walk = (list: Array<{ id: string; at: number }>, limit: number) => { const ids: string[] = []; let after: string | undefined; do { const p = partOf(list, (x) => [x.at, x.id], { limit, after }) as Part<{ id: string }>; ids.push(...p.rows.map((x) => x.id)); after = p.next; } while (after); return ids; };
  test.each([0, 1, 9, 10, 11, 20, 21, 137])("%i rows in parts of 10 come once each and in order", (n) => { expect(walk(rows(n), 10)).toEqual(rows(n).map((r) => r.id)); });
  test("there is a next part only when something is left", () => {
    const next = (n: number) => (partOf(rows(n), (x) => [x.at, x.id], { limit: 10 }) as Part<unknown>).next !== undefined;
    expect([0, 1, 10, 11].map(next)).toEqual([false, false, false, true]);
  });
  test("a row that comes or goes above the place read so far moves nothing below it", () => {
    const list = rows(30), first = partOf(list, (x) => [x.at, x.id], { limit: 10 }) as Part<{ id: string }>;
    const changed = [{ id: "new", at: -1 }, ...list.filter((x) => x.id !== "r003" && x.id !== "r009")];
    const second = partOf(changed, (x) => [x.at, x.id], { limit: 10, after: first.next }) as Part<{ id: string }>;
    expect(second.rows[0]!.id).toBe("r010");
  });
  test("a place that is not one is refused instead of starting over", () => {
    for (const after of ["x", "%", "[]", "{}", "[null]"]) expect(partOf(rows(3), (x) => [x.id], { after })).toMatchObject({ ok: false, error: "bad_argument" });
  });
  test("a place survives a shell", () => { const c = cursorOf([-5, "it's $HOME (a) *"]); expect(c).toMatch(/^[\w%.-]+$/); expect(readCursor(c)).toEqual([-5, "it's $HOME (a) *"]); });
});

describe("a large workspace", { timeout: 60_000 }, () => {
  const t = createTestBackend(), org = "example-org", done = LARGE.done + REPEATED.batch;
  let alex: Hand & { session: string }, codex: Hand, jordan: Hand, before: string;
  const stored = () => t.run(async (ctx) => JSON.stringify(await Promise.all((["work_items", "events", "asks", "notices", "gh_activity"] as const).map((x) => ctx.db.query(x).collect()))));
  beforeAll(async () => {
    alex = await person(t, "alex-demo", org); codex = await agent(t, "alex-demo", "codex", org); jordan = await person(t, "jordan-demo", org); await person(t, "sam-demo", org);
    await plantLarge(t);
    before = await stored();
  }, 120_000);

  test("every assignment is reachable, in the order of the list, with its place in the whole", async () => {
    const { rows, first } = await all(codex, "stack.list", { limit: 90 }, "items");
    expect(first.total).toBe(LARGE.open);
    expect(rows.map((r) => r.n)).toEqual(rows.map((_, n) => n + 1));
    expect((await codex.read("stack.list")).items).toHaveLength(50);
  });
  test("filters and searches go through the whole list", async () => {
    const { rows } = await all(codex, "stack.list", { repo: repoName(5) }, "items");
    expect(rows.map((r) => r.id)).toEqual([5, 5 + LARGE.repos, 5 + 2 * LARGE.repos, 5 + 3 * LARGE.repos, 5 + 4 * LARGE.repos].filter((n) => n < LARGE.open).map(itemId));
    const far = itemTitle(LARGE.open - 1);
    expect((await codex.read("stack.list", { q: far })).items.map((i: Row) => i.id)).toContain(itemId(LARGE.open - 1));
    expect((await codex.read("item.find", { q: `step ${LARGE.open - 1}` })).items[0].id).toBe(itemId(LARGE.open - 1));
    expect(await codex.read("stack.list", { q: "no such words anywhere" })).toMatchObject({ ok: true, items: [], total: 0, from: 0 });
  });
  test("similar work is found wherever it stands in the list", async () => {
    const r = await codex.read("item.like", { title: itemTitle(LARGE.open - 3), repo: repoName((LARGE.open - 3) % LARGE.repos) });
    expect(r.compared).toBe(LARGE.open);
    expect(r.near.some((i: Row) => i.id === itemId(LARGE.open - 3) && i.same)).toBe(true);
  });
  test("all finished work is reachable, newest first, though many finished in the same minute", async () => {
    const { rows, first } = await all(codex, "done.list", { limit: 70 }, "items");
    expect(first.total).toBe(done);
    expect(rows.map((r) => r.at)).toEqual([...rows.map((r) => r.at)].sort((a, b) => b - a));
    expect((await codex.read("stack.list")).doneTotal).toBeGreaterThanOrEqual(LARGE.doneToday);
  });
  test("a person’s and a repository’s page say how much there is, and carry on from there", async () => {
    for (const [op, args, list] of [["people.show", { login: "sam-demo" }, { login: "sam-demo" }], ["repo.show", { repo: repoName(1) }, { repo: repoName(1) }]] as const) {
      const page = await alex.read(op, args), rest: Row[] = [...page.done];
      const whole = await all(alex, "done.list", { ...list, days: 14 }, "items");
      expect(page.totals.done).toBe(whole.first.total);
      expect(page.totals.done, "more than one part, or this proves nothing").toBeGreaterThan(page.done.length);
      let after = page.next.done;
      while (after) { const r = await alex.read("done.list", { ...list, days: 14, after }); rest.push(...r.items); after = r.next; }
      expect(rest.map((r) => r.id)).toEqual(whole.rows.map((r) => r.id));
      expect(page.totals.everDone).toBe((await alex.read("done.list", list)).total);
    }
  });
  test("the sidebar and the page of repositories count the same ones, and all are reachable", async () => {
    const { rows, first } = await all(alex, "repo.list", {}, "repos", "repo"), shell = await t.query(api.web.shell, { session: alex.session }) as Row;
    expect(rows.length).toBeGreaterThanOrEqual(LARGE.repos);
    expect(shell.repos.map((r: Row) => r.name).sort()).toEqual(rows.map((r) => r.repo).sort());
    expect(first.known).toBe(rows.length);
    expect(shell.projects).toHaveLength(LARGE.projects - 3);
    expect((await alex.read("repo.list", { q: "legacy-clients" })).repos.map((r: Row) => r.repo)).toEqual([repoName(7)]);
  });
  test("people, projects, their work, pages, decisions and news end where they say", async () => {
    expect((await all(alex, "people.list", { limit: 13 }, "people", "login")).rows).toHaveLength(LARGE.people + 3);
    expect((await all(alex, "project.list", { limit: 5 }, "projects")).rows).toHaveLength(LARGE.projects - 3);
    expect((await all(alex, "project.list", { old: true }, "projects")).rows).toHaveLength(3);
    const road = await alex.read("project.roadmap", { project: "large-0" });
    let sum = 0;
    for (const m of [...road.milestones.map((x: Row) => x.id), "none"]) { const { rows, first } = await all(alex, "project.items", { project: "large-0", milestone: m }, "items"), stone = road.milestones.find((x: Row) => x.id === m); expect(first.total).toBe(stone ? stone.itemsTotal : road.looseTotal); sum += rows.length; }
    expect(sum).toBe(road.progress.total);
    expect((await all(alex, "know.pages", {}, "pages")).rows).toHaveLength(LARGE.pages);
    expect((await all(alex, "know.pages", { check: true }, "pages")).rows).toHaveLength((await alex.read("know.home")).checkTotal);
    expect((await all(alex, "inbox.news", { limit: 25 }, "notices")).rows).toHaveLength(LARGE.notices + REPEATED.sources);
  });
  test("what can move is named, also when the first ones of a project all wait", async () => {
    const road = await alex.read("project.roadmap", { project: "large-0" }), stuck = new Set(road.blockers.map((b: Row) => b.id)), row = (await alex.read("project.list", { q: "large-0" })).projects.find((p: Row) => p.id === "large-0");
    const open = (await all(alex, "stack.list", { project: "large-0" }, "items")).rows, first = open.filter((i) => !stuck.has(i.id)).slice(0, 5).map((i) => i.id);
    expect(open.slice(0, 5).some((i) => stuck.has(i.id)), "some of the first ones wait, or this proves nothing").toBe(true);
    expect(road.next.map((i: Row) => i.id)).toEqual(first); expect(first).toHaveLength(5);
    expect(row.next.id).toBe(first[0]);
  });
  test("branches with pictures are a part of the same number, and each is still there", async () => {
    const { rows, first } = await all(alex, "branch.list", { limit: 9 }, "branches"), only = await all(alex, "branch.list", { shots: "only" }, "branches"), without = await all(alex, "branch.list", { shots: "without" }, "branches");
    expect([rows.length, first.all, only.rows.length, without.rows.length]).toEqual([LARGE.branches + REPEATED.shots, LARGE.branches + REPEATED.shots, REPEATED.shots, LARGE.branches]);
    expect(only.rows.every((b) => b.branch.startsWith("pr-screenshots-"))).toBe(true);
    expect((await t.query(api.web.shell, { session: alex.session }) as Row).unannounced).toBe(rows.length);
  });
  test("answered questions are all there, and a search reaches the oldest", async () => {
    const old = await all(alex, "ask.list", { closed: true, days: 0, limit: 30 }, "asks");
    expect(old.rows).toHaveLength(LARGE.answered + 1);
    expect((await alex.read("ask.list", { closed: true, days: 0, q: `number ${LARGE.answered - 1}` })).asks.map((a: Row) => a.id)).toEqual([`la${LARGE.answered - 1}`]);
  });

  test("a long question is whole everywhere, also in what an agent reads as text", async () => {
    const [list, one, inbox] = [await alex.read("ask.list", { side: "for_you" }), await alex.read("ask.show", { ask: "lq0" }), await alex.read("inbox.list")];
    for (const a of [list.asks.find((x: Row) => x.id === "lq0"), one.ask, inbox.asks.find((x: Row) => x.id === "lq0")]) { expect(a.text).toBe(LONG_ASK); expect(a.cut).toBeFalsy(); }
    for (const [op, args] of [["ask.show", { ask: "lq0" }], ["inbox.list", {}], ["ask.list", {}]] as const) expect(briefly(op, await codex.read(op, args) as never)!.lines.join("\n"), op).toContain("keep the old address.");
    expect(LONG_ASK.length).toBeGreaterThan(900);
  });
  test("a question whose end was lost says so, and a whole one of the same length does not", async () => {
    expect((await alex.read("ask.show", { ask: "lq1" })).ask).toMatchObject({ text: CUT_ASK, cut: true });
    const whole = "w".repeat(280), sent = await jordan.act("ask.send", { to: "alex-demo", text: whole });
    expect((await alex.read("ask.show", { ask: sent.id })).ask).toMatchObject({ text: whole });
    expect((await alex.read("ask.show", { ask: sent.id })).ask.cut).toBeFalsy();
    await jordan.act("ask.answer", { ask: sent.id, answer: "withdraw" });
  });
  test("a question an agent asks to carry out is whole where a person decides about it, with its lines", async () => {
    const text = `Deploy the import after these checks:\n- ${"the partner file is there and its columns have the names we expect, ".repeat(6)}\n- keep the old address`, sent = await jordan.act("ask.send", { to: "alex-demo", text });
    const decision = (await alex.read("inbox.list")).approvals.find((x: Row) => x.question?.id === sent.id);
    expect(decision.text).toContain("[cut"); expect(decision.question).toMatchObject({ from: "jordan-demo", cut: false }); expect(decision.question.text.replace(/ +\n/g, "\n")).toBe(text.replace(/ +\n/g, "\n"));
    expect((await alex.read("ask.show", { ask: sent.id })).ask.text).toBe(decision.question.text);
    await jordan.act("ask.answer", { ask: sent.id, answer: "withdraw" });
  });
  test("the questions agents deal with come in parts like every other list", async () => {
    const { rows } = await all(codex, "ask.queue", { limit: 3 }, "asks");
    expect(rows.map((a) => a.id)).toEqual(expect.arrayContaining(["lq0", "lq1", `lq${LARGE.asks - 1}`]));
    expect(await codex.read("ask.queue", { after: "nowhere" })).toMatchObject({ ok: false, error: "bad_argument" });
  });
  test("what an agent reads as text says where the rest of a list is", async () => {
    const r = await codex.read("stack.list", { limit: 2, q: "in reports-api" }), text = briefly("stack.list", r as never)!.lines.join("\n");
    expect(text).toContain(`1–2 of ${r.total}`); expect(text).toContain(`--after ${r.next}`);
  });
  test("a question is shown only to those it is between", async () => { expect(await jordan.read("ask.show", { ask: "lq1" })).toMatchObject({ ok: false, error: "not_found" }); });

  test("the same question to two people: one answer leaves the other open, and shows both", async () => {
    const r = await alex.read("ask.list", { side: "waiting" }), open = r.asks.find((a: Row) => a.id === "lg0"), told = r.besides.find((a: Row) => a.id === "lg1");
    expect([open.can, open.state, told.can, told.state, told.reply]).toEqual(["withdraw", "open", "none", "yes", "Nobody uses it now"]);
  });
  test("completions made at once are told apart from a later edit of the same work", async () => {
    const { rows } = await all(alex, "log.list", { limit: 13, days: 1, login: "sam-demo" }, "log"), batch = rows.filter((e) => e.op === "item.finished");
    expect(batch).toHaveLength(REPEATED.batch);
    expect(batch.every((e) => e.text === "Marked done")).toBe(true);
    expect(rows.filter((e) => e.item.id === "g000").map((e) => e.text)).toEqual(["Changed its details", "Marked done"]);
    // Read in parts of 13, all of them are still one row, and every one is in it.
    expect(groupLog(rows as LogEntry[]).filter((g) => g.rows[0]!.op === "item.finished").map((g) => [g.bulk, g.rows.length])).toEqual([[true, REPEATED.batch]]);
  });
  test("the record is read to its end", async () => {
    const { rows } = await all(alex, "log.list", { days: 0, limit: 200 }, "log");
    expect(rows).toHaveLength(LARGE.events + REPEATED.batch + 1 + REPEATED.details + 1);
    expect((await alex.read("log.list", { days: 0, q: "decision" })).log.map((e: Row) => e.text)).toEqual(["Stopped: the import needs a decision"]);
  });

  test("someone GitHub does not let in sees none of it, in no list and no number", async () => {
    // Nobody confirmed any of these repositories for Jordan.
    for (const [op, key] of [["stack.list", "items"], ["done.list", "items"], ["item.find", "items"], ["log.list", "log"], ["branch.list", "branches"], ["know.pages", "pages"], ["repo.list", "repos"]] as const) {
      const r = await jordan.read(op, op === "log.list" ? { days: 0 } : {});
      expect(r[key], op).toEqual([]);
      if (r.total !== undefined) expect(r.total, op).toBe(0);
    }
    expect((await t.query(api.web.shell, { session: (jordan as Hand & { session: string }).session }) as Row).repos).toEqual([]);
    expect(await jordan.read("item.show", { id: itemId(3) })).toMatchObject({ ok: false, error: "not_found" });
    expect(await jordan.read("item.history", { id: itemId(3) })).toMatchObject({ ok: false, error: "not_found" });
  });
  test("reading all of it changed nothing", async () => {
    const now = JSON.parse(await stored()) as Row[][], was = JSON.parse(before) as Row[][], ids = new Set(was.flat().map((x) => x._id));
    expect(now.map((x) => x.filter((r) => ids.has(r._id)))).toEqual(was);
  });
});

test("what is newer and closed never hides what is older and open", async () => {
  const { t, alex, add } = await team(), id = await add("Keep the reading place"), now = Date.now();
  await alex.act("item.report", { id, text: "First half works" });
  const quiet = (await t.run((ctx) => ctx.db.query("events").collect())).length;
  await t.run(async (ctx) => {
    await ctx.db.insert("vault_sources", { tenant: "acme", repo: "closed-repo", owner: "acme", state: "ready", claim: 0, pages: 0, held: 0, areas: [], connectedBy: "sam", connectedAt: 1, syncedAt: 1 });
    await ctx.db.insert("work_items", { tenant: "acme", itemId: "hidden1", projectId: "reader", repo: "closed-repo", title: "Closed work", state: "ready", priority: 2, rank: 1, labels: [], claimVersion: 1, dependsOn: [], linkedIntentIds: [], linkedAskIds: [], linkedPrUrls: [], linkedLandingIds: [], createdBy: "sam/gemini", updatedBy: "sam/gemini", createdAt: now, updatedAt: now });
    // More than one stretch of the record holds, so the first look finds nothing at all.
    for (let n = 0; n < 4100; n++) await ctx.db.insert("events", { tenant: "acme", at: now + 1 + n, actor: "sam/gemini", type: "coord", payloadJson: JSON.stringify({ op: "item.report", itemId: "hidden1", text: `Closed report ${n}` }) });
  });
  const first = await alex.read("log.list", { days: 0 });
  expect(first).toMatchObject({ ok: true, log: [], more: true });
  expect(first.next).toBeTruthy();
  const whole = await all(alex, "log.list", { days: 0 }, "log"), own = await all(alex, "item.history", { id }, "history");
  expect(quiet).toBeGreaterThan(1);
  expect(whole.rows.map((e) => e.text)).toContain("Added it");
  expect(own.rows.map((e) => e.text)).toContain("Added it");
  expect(JSON.stringify([whole.rows, own.rows])).not.toContain("Closed");
}, 60_000);

test("a small team gets everything at once, and an empty one gets empty lists", async () => {
  const { alex, add } = await team();
  for (const op of ["stack.list", "done.list", "log.list"]) { const r = await alex.read(op); expect(r.ok).toBe(true); expect(r.next).toBeUndefined(); }
  expect(await alex.read("stack.list")).toMatchObject({ items: [], total: 0, from: 0 });
  await add("Keep the reading place"); await add("Show the date of an article");
  const r = await alex.read("stack.list");
  expect(r).toMatchObject({ total: 2, from: 1 }); expect(r.next).toBeUndefined();
});

test("moving a row uses its place in the whole list, also while a part or a search is shown", async () => {
  const { alex, add } = await team(), ids: string[] = [];
  for (let n = 0; n < 12; n++) ids.push(await add(["Alpha", "Birch", "Cedar", "Delta", "Ember", "Fjord", "Grove", "Haven", "Inlet", "Juniper", "Karst", "Lagoon"][n]!, { fresh: true }));
  const second = await alex.read("stack.list", { limit: 5, after: (await alex.read("stack.list", { limit: 5 })).next });
  expect(second.items.map((i: Row) => i.n)).toEqual([6, 7, 8, 9, 10]);
  expect((await alex.act("item.move", { id: ids[8]!, to: 6 })).ok).toBe(true);
  expect((await alex.read("stack.list")).items.map((i: Row) => i.id)).toEqual([...ids.slice(0, 5), ids[8], ...ids.slice(5, 8), ...ids.slice(9)]);
  expect((await alex.read("stack.list", { q: "inlet" })).items.map((i: Row) => i.n)).toEqual([6]);
});
