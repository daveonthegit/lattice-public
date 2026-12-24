import { describe, expect, it } from "vitest";
import { internal } from "../convex/_generated/api";
import { briefly } from "../convex/lib/ops/brief";
import { createTestBackend } from "./helpers";
import { LARGE, plantLarge, repoName } from "./large";
import { agent, person, team, type Hand } from "./team";

type T = ReturnType<typeof createTestBackend>;
const access = (t: T, repo: string, login: string, level: string | null, tenant = "acme") => t.run(async (ctx) => {
  for (const r of await ctx.db.query("repo_access").collect()) if (r.login === login && r.repo === repo && r.tenant === tenant) await ctx.db.delete(r._id);
  if (level) await ctx.db.insert("repo_access", { tenant, repo, login, level, checkedAt: Date.now() } as any);
});
const connect = (t: T, repo: string, what: string, tenant = "acme") => t.run((ctx) => ctx.db.insert("vault_sources", { tenant, repo, owner: "example-org", what, state: "ready", claim: 0, pages: 1, held: 0, areas: [], connectedBy: "alex-demo", connectedAt: Date.now(), syncedAt: Date.now() } as any));
const page = (t: T, repo: string, path: string, more: Record<string, unknown> = {}) => t.run((ctx) => ctx.db.insert("vault_pages", { tenant: "acme", pageId: `${repo}:${path}`, repo, path, title: path, kind: "guide", lead: "How it works.", sha: "s1", changedAt: Date.now(), status: "verified", names: [], conflicts: [], codePaths: [], cites: [], citeRepos: [], held: 0, minutes: 1, roles: [], ...more } as any));

const plan = async (h: Hand, project = "reader") => ((await h.read("project.plan", { project, limit: 100 })).items as any[]).map((v) => v.title);
const stack = async (h: Hand) => ((await h.read("stack.list", { limit: 100 })).items as any[]).map((v) => v.title);

/** Two projects whose work alternates in the list of the team. */
async function two() {
  const s = await team();
  await s.alex.act("project.add", { id: "pay", name: "Payments", goal: "Paying takes one step", repos: ["pay-api"] });
  const ids: Record<string, string> = {};
  for (const [project, repo, title] of [["reader", "reader-app", "R1"], ["pay", "pay-api", "P1"], ["reader", "reader-app", "R2"], ["pay", "pay-api", "P2"], ["reader", "reader-app", "R3"]] as const)
    ids[title] = (await s.alex.act("item.add", { project, title, repo, fresh: true })).id;
  return { ...s, ids: ids as Record<"R1" | "R2" | "R3" | "P1" | "P2", string> };
}

describe("a project has an order of its own", () => {
  it("starts as the order the team already had, and a change to one project moves nothing else", async () => {
    const { alex, ids } = await two();
    expect(await plan(alex)).toEqual(["R1", "R2", "R3"]);
    const before = await stack(alex);
    expect(await alex.act("project.move", { id: ids.R3, to: 1 })).toMatchObject({ ok: true, from: 3, to: 1 });
    expect(await plan(alex)).toEqual(["R3", "R1", "R2"]);
    expect(await plan(alex, "pay")).toEqual(["P1", "P2"]);
    // The old order of the team is still there, so nothing of it was lost.
    expect(await stack(alex)).toEqual(before);
  });

  it("goes back with one step, and keeps both moves in the history", async () => {
    const { alex, ids } = await two();
    for (const [id, to] of [[ids.R1, 3], [ids.R2, 1], [ids.R3, 2]] as const) {
      const before = await plan(alex), moved = await alex.act("project.move", { id, to });
      expect(moved.ok).toBe(true);
      if (moved.undo) await alex.act(moved.undo.op, moved.undo.args);
      expect(await plan(alex)).toEqual(before);
    }
    const story = (await alex.read("log.list", { project: "reader" })).log as any[];
    expect(story.filter((r) => r.op === "project.move").length).toBeGreaterThanOrEqual(4);
    expect(story.every((r) => r.item.id !== ids.P1 && r.item.id !== ids.P2)).toBe(true);
  });

  it("lets a person still shape an untouched project through the list of the team, and never a project with its own order", async () => {
    const { alex, ids } = await two();
    await alex.act("item.move", { id: ids.R3, to: 1 });
    expect(await plan(alex)).toEqual(["R3", "R1", "R2"]);
    await alex.act("project.move", { id: ids.R2, to: 1 });
    await alex.act("item.move", { id: ids.R1, to: 1 });
    expect(await plan(alex)).toEqual(["R2", "R3", "R1"]);
  });

  it("puts new work last and a part right below its original", async () => {
    const { alex, ids, add } = await two();
    await alex.act("project.move", { id: ids.R3, to: 1 });
    await add("R4", { at: 1, fresh: true });
    expect(await plan(alex)).toEqual(["R3", "R1", "R2", "R4"]);
    expect((await alex.act("item.split", { id: ids.R3, title: "R3b" })).ok).toBe(true);
    expect((await plan(alex)).slice(0, 3)).toEqual(["R3", "R3b", "R1"]);
  });

  it("stays right after many moves into the same gap", async () => {
    const { alex, ids } = await two();
    for (let n = 0; n < 61; n++) {
      await alex.act("project.move", { id: n % 2 ? ids.R1 : ids.R2, below: ids.R3 });
      expect(await plan(alex), `after move ${n + 1}`).toEqual(n % 2 ? ["R3", "R1", "R2"] : n ? ["R3", "R2", "R1"] : ["R1", "R3", "R2"]);
    }
  });
});

describe("an agent puts work in the order the goal asks for", () => {
  const why = "Reading offline needs this first";

  it("acts at once, says why, and one step takes it back", async () => {
    const { alex, alexAgent, ids } = await two();
    // It has to know the goal that stands, and give a reason: without them it is told both, and nothing moves.
    expect(await alexAgent.act("project.move", { id: ids.R3, to: 1, why })).toMatchObject({ ok: false, error: "say_goal", goal: 1, text: "People can read offline" });
    expect(await alexAgent.act("project.move", { id: ids.R3, to: 1, goal: 1 })).toMatchObject({ ok: false, error: "say_why" });
    expect(await plan(alex)).toEqual(["R1", "R2", "R3"]);
    const moved = await alexAgent.act("project.move", { id: ids.R3, to: 1, why, goal: 1 });
    expect(moved).toMatchObject({ ok: true, from: 3, to: 1 });
    expect(moved).not.toHaveProperty("asked");
    expect(await plan(alex)).toEqual(["R3", "R1", "R2"]);
    const { needs, changes, plan: rows } = await alex.read("project.open", { project: "reader" });
    expect(needs.count).toBe(0);
    expect(rows[0].placed).toMatchObject({ by: "alex-demo/claude", why });
    expect(changes.rows[0]).toMatchObject({ by: "alex-demo/claude", op: "project.move", text: `Moved it from 3 to 1 in the plan: ${why}`, undo: { op: "project.move" } });
    expect((await alex.act(changes.rows[0].undo.op, changes.rows[0].undo.args)).ok).toBe(true);
    expect(await plan(alex)).toEqual(["R1", "R2", "R3"]);
    // Asking for the place it already has is no move.
    expect(await alexAgent.act("project.move", { id: ids.R2, to: 2 })).toMatchObject({ ok: true, from: 2, to: 2 });
  });

  it("takes back only its own last move, and what a person took back stays where it is", async () => {
    const { alex, alexAgent, jordanAgent, ids } = await two();
    const moved = await alexAgent.act("project.move", { id: ids.R3, to: 1, why, goal: 1 });
    expect(await jordanAgent.act(moved.undo.op, moved.undo.args)).toMatchObject({ ok: false, error: "not_yours" });
    expect((await alexAgent.act(moved.undo.op, moved.undo.args)).ok).toBe(true);
    expect(await plan(alex)).toEqual(["R1", "R2", "R3"]);
    const again = await alexAgent.act("project.move", { id: ids.R3, to: 1, why, goal: 1 });
    await alex.act(again.undo.op, again.undo.args);
    for (const h of [alexAgent, jordanAgent]) {
      expect(await h.act("project.move", { id: ids.R3, to: 1, why, goal: 1, over: true })).toMatchObject({ ok: false, error: "taken_back" });
      // Moving the other one around it would be the same thing.
      expect(await h.act("project.move", { id: ids.R1, below: ids.R3, why, goal: 1, over: true })).toMatchObject({ ok: false, error: "taken_back" });
    }
    expect(await plan(alex)).toEqual(["R1", "R2", "R3"]);
    // A person may move it, and with that it is open again.
    await alex.act("project.move", { id: ids.R3, to: 2 });
    expect(await alexAgent.act("project.move", { id: ids.R3, to: 1, why, goal: 1, over: true })).toMatchObject({ ok: true });
  });

  it("means the neighbour that was named, also when places changed since", async () => {
    const { alex, alexAgent, ids } = await two();
    await alex.act("project.move", { id: ids.R2, to: 1 });
    expect((await alexAgent.act("project.move", { id: ids.R3, above: ids.R2, why, goal: 1, over: true })).ok).toBe(true);
    expect(await plan(alex)).toEqual(["R3", "R2", "R1"]);
  });

  it("says that the place is gone instead of guessing another one", async () => {
    const { alex, alexAgent, ids } = await two();
    await alex.act("item.drop", { id: ids.R1, why: "Not needed" });
    expect(await alexAgent.act("project.move", { id: ids.R3, above: ids.R1, why, goal: 1 })).toMatchObject({ ok: false, error: "changed_since" });
    expect(await alexAgent.act("project.move", { id: ids.R1, to: 1, why, goal: 1 })).toMatchObject({ ok: false, error: "already_closed" });
    expect(await plan(alex)).toEqual(["R2", "R3"]);
  });

  it("still lets a person answer what an agent had asked before, and closes it with the work", async () => {
    const { t, alex, alexAgent, ids } = await two();
    const old = (id: string, approvalId: string) => t.run((ctx) => ctx.db.insert("approvals", { tenant: "acme", approvalId, op: "project.move", argsJson: JSON.stringify({ id, above: ids.R1 }), text: "Move it?", byActor: "alex-demo/claude", byLogin: "alex-demo", state: "open", at: Date.now() }));
    await old(ids.R3, "old-1"); await old(ids.R2, "old-2");
    expect((await alex.read("project.open", { project: "reader" })).needs.approvals.map((a: any) => [a.id, a.yes]).sort()).toEqual([["old-1", "Move it"], ["old-2", "Move it"]]);
    expect(await alexAgent.act("approval.decide", { approval: "old-1", answer: "agree" })).toMatchObject({ ok: false, error: "person_only" });
    expect((await alex.act("approval.decide", { approval: "old-1", answer: "agree" })).ok).toBe(true);
    expect(await plan(alex)).toEqual(["R3", "R1", "R2"]);
    await alex.act("item.drop", { id: ids.R2, why: "Not needed" });
    expect((await alex.read("inbox.list")).approvals).toEqual([]);
    expect(await t.run(async (ctx) => (await ctx.db.query("approvals").collect()).map((a) => [a.approvalId, a.state]).sort())).toEqual([["old-1", "agreed"], ["old-2", "refused"]]);
  });

  it("has no other way to change the plan: not the list of the team, not a priority, not a place for new work", async () => {
    const { t, alex, alexAgent, ids } = await two();
    expect((await alexAgent.act("item.move", { id: ids.R3, to: 1 })).ok).toBe(true);
    expect(await plan(alex)).toEqual(["R1", "R2", "R3"]);
    await alexAgent.act("item.add", { project: "pay", title: "P0", at: 1, fresh: true });
    expect(await plan(alex)).toEqual(["R1", "R2", "R3"]);
    expect(await plan(alex, "pay")).toEqual(["P1", "P2", "P0"]);
    // The older API sorts by priority where the list of the team has no order yet.
    const me = { tenant: "acme", actor: alexAgent.actor, login: alexAgent.login };
    await alex.act("project.add", { id: "old", name: "Older" });
    const made: string[] = [];
    for (const title of ["O1", "O2", "O3"]) made.push((await t.mutation(internal.projects.createItem, { ...me, projectId: "old", title, priority: 2 }) as any).item.itemId);
    expect(await plan(alex, "old")).toEqual(["O1", "O2", "O3"]);
    expect(await t.mutation(internal.projects.changeItem, { ...me, itemId: made[2]!, priority: 0 })).toMatchObject({ ok: true });
    expect(await plan(alex, "old")).toEqual(["O1", "O2", "O3"]);
  });

  it("cannot reorder by closing work and opening it again", async () => {
    const { alex, alexAgent, ids } = await two(), again = async (h: Hand, id: string) => expect((await h.act("item.reopen", { id, why: "Still needed" })).ok).toBe(true);
    await alexAgent.act("item.drop", { id: ids.R1, why: "Not needed" }); await again(alexAgent, ids.R1);
    expect(await plan(alex)).toEqual(["R1", "R2", "R3"]);
    for (const id of [ids.P1]) await alexAgent.act("item.drop", { id, why: "Not needed" });
    await alexAgent.act("item.move", { id: ids.P2, to: 1 }); await again(alexAgent, ids.P1);
    expect(await plan(alex, "pay")).toEqual(["P1", "P2"]);
  });
});

describe("the next work of one project", () => {
  it("follows the plan of that project only", async () => {
    const { alex, jordanAgent, ids } = await two();
    await alex.act("project.move", { id: ids.P2, to: 1 });
    expect((await jordanAgent.act("item.next", { project: "pay" })).id).toBe(ids.P2);
    expect(await jordanAgent.act("item.next", { project: "nowhere" })).toMatchObject({ ok: false, error: "not_found" });
  });

  it("never gives the same work to two agents that ask at once", async () => {
    const { alexAgent, jordanAgent, samAgent, ids } = await two();
    const got = await Promise.all([alexAgent, jordanAgent, samAgent].map((h) => h.act("item.next", { project: "reader" })));
    expect(got.map((r) => r.id).sort()).toEqual([ids.R1, ids.R2, ids.R3].sort());
  });
});

describe("only what someone may see", () => {
  it("keeps hidden work out of the plan, its numbers, its moves and its people", async () => {
    const { t, alex, jordan, alexAgent, ids } = await two();
    await alex.act("project.edit", { project: "reader", repos: ["reader-app", "payroll"] });
    const secret = (await alex.act("item.add", { project: "reader", title: "Hidden pay run", repo: "payroll", fresh: true })).id;
    await alex.act("project.move", { id: secret, to: 1 });
    expect((await alexAgent.act("project.move", { id: secret, to: 3, why: "It can wait", goal: 1, over: true })).ok).toBe(true);
    await access(t, "payroll", "jordan-demo", "none");
    const open = await jordan.read("project.open", { project: "reader" });
    expect(open).toMatchObject({ counts: { all: 3 }, total: 3 });
    expect(open.plan.map((v: any) => v.plan)).toEqual([1, 2, 3]);
    expect(open.repos).toMatchObject([{ repo: "reader-app", access: "unknown" }, { repo: "payroll", access: "none" }]);
    expect(JSON.stringify(open)).not.toContain("Hidden pay run");
    expect(await jordan.act("project.move", { id: secret, to: 1 })).toMatchObject({ ok: false, error: "not_found" });
    expect(await jordan.act("project.move", { id: ids.R1, above: secret })).toMatchObject({ ok: false, error: "not_found" });
    // Undo goes back to the true neighbour, also when that one is hidden, and says nothing about it.
    const whole = await plan(alex), moved = await jordan.act("project.move", { id: ids.R1, to: 3 });
    expect(JSON.stringify(moved)).not.toContain(secret);
    expect(await jordan.act("project.move", { id: ids.R1, back: moved.undo.args.back - 1 })).toMatchObject({ ok: false, error: "changed_since" });
    expect((await jordan.act(moved.undo.op, moved.undo.args)).ok).toBe(true);
    expect(await plan(alex)).toEqual(whole);
    // What an agent moved is told only to those who may see it.
    expect(JSON.stringify(await alex.read("project.open", { project: "reader" }))).toContain("Hidden pay run");
    await access(t, "payroll", "alex-demo", "none");
    expect((await alex.read("project.open", { project: "reader" })).needs.count).toBe(0);
    expect(JSON.stringify(await alex.read("project.open", { project: "reader" }))).not.toContain("Hidden pay run");
    expect(JSON.stringify(await alex.read("inbox.list"))).not.toContain("Hidden pay run");
  });

  it("answers another organization as if the project did not exist", async () => {
    const { t, ids } = await two(), other = await person(t, "casey-demo", "example-org"), theirs = await agent(t, "casey-demo", "claude", "example-org");
    for (const op of ["project.open", "project.plan", "project.knowledge"]) expect(await other.read(op, { project: "reader" }), op).toMatchObject({ ok: false, error: "not_found" });
    expect(await theirs.read("project.find", { q: "Reader" })).toMatchObject({ match: null, candidates: [] });
    expect((await other.read("project.mine")).projects).toEqual([]);
    expect(await other.act("project.move", { id: ids.R1, to: 1 })).toMatchObject({ ok: false, error: "not_found" });
  });
});

describe("finding a project before its code is there", () => {
  it("knows it by name, another name, repository and address, and says who asks", async () => {
    const { t, alex, alexAgent } = await two();
    await alex.act("project.edit", { project: "pay", aliases: ["Checkout service"] });
    await connect(t, "pay-api", "Takes card payments"); await access(t, "pay-api", "alex-demo", "write");
    for (const q of ["Payments", "pay", "checkout service", "pay-api", "example-org/pay-api", "https://github.com/example-org/pay-api.git", "git@github.com:example-org/pay-api.git"])
      expect((await alexAgent.read("project.find", { q })).match?.id, q).toBe("pay");
    const r = await alexAgent.read("project.find", { q: "Payments" });
    expect(r).toMatchObject({ you: { login: "alex-demo", agent: "claude", org: "acme", person: false }, repos: [{ repo: "pay-api", access: "write", clone: "https://github.com/example-org/pay-api.git" }] });
    expect(r.plan.map((v: any) => v.title)).toEqual(["P1", "P2"]);
    // The same name in another organization is another repository.
    expect(await alexAgent.read("project.find", { q: "https://github.com/acme/pay-api" })).toMatchObject({ match: null, candidates: [] });
    // Looking is not taking.
    expect((await alex.read("project.plan", { project: "pay" })).counts.free).toBe(2);
    expect(briefly("project.find", r as any)!.lines.join("\n")).toContain("git clone https://github.com/example-org/pay-api.git");
  });

  it("asks back when more than one may be meant, and never picks for you", async () => {
    const { alex, alexAgent } = await two();
    await alex.act("project.add", { id: "pay-two", name: "Payments for partners", repos: ["pay-api"] });
    for (const q of ["pay-api", "pay api"]) {
      const r = await alexAgent.read("project.find", { q });
      expect(r.match, q).toBeNull();
      expect(r.candidates.map((x: any) => x.id).sort(), q).toEqual(["pay", "pay-two"]);
    }
    // A full name still wins over one that only contains it.
    expect((await alexAgent.read("project.find", { q: "payments" })).match.id).toBe("pay");
    expect(await alexAgent.read("project.find", { q: "weather balloons" })).toMatchObject({ ok: true, match: null, candidates: [] });
  });

  it("does not open a finished project, and does not say what a closed repository is for", async () => {
    const { t, alex, jordanAgent } = await two();
    await alex.act("project.edit", { project: "pay", status: "archived" });
    expect(await jordanAgent.read("project.find", { q: "Payments" })).toMatchObject({ match: null, candidates: [{ id: "pay", status: "archived" }] });
    // Another open project with these words is no answer to the name of the finished one.
    await alex.act("project.add", { id: "pay-two", name: "Payments for partners", repos: ["partner-api"] });
    for (const q of ["Payments", "pay"]) expect((await jordanAgent.read("project.find", { q })).match, q).toBeNull();
    await connect(t, "reader-app", "Quarterly zeppelin numbers");
    const byWhat = await jordanAgent.read("project.find", { q: "zeppelin" });
    expect(byWhat).toMatchObject({ match: null, candidates: [] });
    const r = await jordanAgent.read("project.find", { q: "Reader" });
    expect(r.repos).toMatchObject([{ repo: "reader-app", access: "none" }]);
    expect(JSON.stringify(r)).not.toMatch(/zeppelin|clone/);
  });
});

describe("knowledge of one project", () => {
  it("keeps apart files with the same name, and says how far each may be trusted", async () => {
    const { t, alex, alexAgent, jordan } = await two();
    for (const r of ["reader-app", "pay-api"]) { await connect(t, r, r); await access(t, r, "alex-demo", "write"); }
    await alex.act("project.edit", { project: "reader", repos: ["reader-app", "sync"] });
    await connect(t, "sync", "sync"); await access(t, "sync", "alex-demo", "read");
    await page(t, "reader-app", "README.md", { conflicts: [{ pageId: "sync:README.md", why: "They name different ports" }, { pageId: "pay-api:README.md", why: "Another port" }] });
    await page(t, "sync", "README.md", { status: "stale", why: "The code changed" });
    await page(t, "sync", "old.md", { status: "superseded", supersededBy: "sync:README.md" });
    await page(t, "pay-api", "README.md");
    const r = await alex.read("project.knowledge", { project: "reader" });
    expect(r.pages.map((p: any) => [p.id, p.standing])).toEqual([["reader-app:README.md", "conflict"], ["sync:README.md", "stale"], ["sync:old.md", "superseded"]]);
    expect(r.pages[0]).toMatchObject({ says: "Sources disagree", why: "They name different ports" });
    expect(r.pages[2].replacedBy.id).toBe("sync:README.md");
    expect(r.counts).toEqual({ all: 3, check: 2 });
    expect((await alex.read("project.knowledge", { project: "reader", check: true })).total).toBe(2);
    // A person and their agent get the same answer; someone without access gets none of it.
    expect((await alexAgent.read("project.knowledge", { project: "reader" })).pages).toEqual(r.pages);
    expect((await jordan.read("project.knowledge", { project: "reader" })).pages).toEqual([]);
    // The other side of a disagreement is not named to someone who may not open it.
    await access(t, "pay-api", "alex-demo", "none");
    expect(JSON.stringify(await alex.read("project.knowledge", { project: "reader" }))).not.toMatch(/pay-api|Another port/);
    // With both sides closed it is still not called trustworthy.
    await access(t, "sync", "alex-demo", "none");
    expect((await alex.read("project.knowledge", { project: "reader" })).pages).toMatchObject([{ id: "reader-app:README.md", standing: "disputed" }]);
  });
});

describe("what the page of a project says about its work", () => {
  it("shows for each asked part whether evidence proves it, the same in the plan as in the work itself", async () => {
    const { alex, alexAgent, ids } = await two();
    await alex.act("item.edit", { id: ids.R1, brief: "- Settings: the size stays\n- Reader: a page opens\n- Home: the list is there" });
    await alexAgent.act("item.start", { id: ids.R1 });
    expect(await alexAgent.act("item.report", { id: ids.R1, text: "The size stays", evidence: [{ part: 1, where: "Settings", shows: "Still 120%" }, { part: 2, where: "Home", shows: "The list opens" }] })).toMatchObject({ ok: true });
    const open = await alex.read("project.open", { project: "reader" }), row = open.plan.find((v: any) => v.id === ids.R1);
    expect(row.proofs).toEqual(["shown", "wrong_place", "missing"]);
    expect((await alex.read("item.show", { id: ids.R1 })).parts.map((p: any) => p.state)).toEqual(row.proofs);
    // Asked for as one thing: there are no parts to count, so none are claimed.
    expect(open.plan.find((v: any) => v.id === ids.R2)).not.toHaveProperty("proofs");
  });

  it("calls ready only what somebody could start now", async () => {
    const { alex, jordanAgent, ids } = await two();
    await alex.act("item.wait", { id: ids.R2, on: ids.R1 });
    await jordanAgent.act("ask.send", { to: "alex-demo", text: "Which size is right?", item: ids.R3 });
    const r = await alex.read("project.plan", { project: "reader", filter: "ready" });
    expect(r.items.map((v: any) => v.title)).toEqual(["R1"]);
    expect(r.counts).toMatchObject({ all: 3, ready: 1, free: 3 });
    expect((await alex.read("project.open", { project: "reader" })).counts).toEqual(r.counts);
  });

  it("says who last wrote the goal, person or agent, and nothing when nobody is known", async () => {
    const { t, alex, alexAgent } = await two();
    expect(await alexAgent.act("project.goal", { project: "reader", goal: "Reading works on a train", why: "Most people read there" })).toMatchObject({ ok: true });
    const { project, at } = await alex.read("project.open", { project: "reader" });
    expect(project).toMatchObject({ goal: "Reading works on a train", goalBy: "alex-demo/claude" });
    expect(project.goalAt).toBeLessThanOrEqual(at);
    await t.run(async (ctx) => { for (const p of await ctx.db.query("projects").collect()) await ctx.db.patch(p._id, { vision: undefined }); });
    expect((await alex.read("project.open", { project: "reader" })).project).not.toHaveProperty("goalBy");
  });

  it("names at most four pages to read first, in the order of the whole list, and none that is closed or replaced", async () => {
    const { t, alex, jordan } = await two();
    await connect(t, "reader-app", "reader-app"); await access(t, "reader-app", "alex-demo", "write");
    await page(t, "reader-app", "old.md", { status: "superseded", supersededBy: "reader-app:a.md" });
    for (const [n, x] of ["a", "b", "c", "d", "e"].entries()) await page(t, "reader-app", `${x}.md`, { changedAt: 1000 - n, ...(x === "e" ? { kind: "decision", status: "decided" } : {}) });
    const top = (await alex.read("project.open", { project: "reader" })).knowledge.top, all = (await alex.read("project.knowledge", { project: "reader" })).pages;
    expect(top.map((p: any) => p.id)).toEqual(["e", "a", "b", "c"].map((x) => `reader-app:${x}.md`));
    expect(top.map((p: any) => p.id)).toEqual(all.slice(0, 4).map((p: any) => p.id));
    expect(top[0]).toEqual({ id: all[0].id, title: all[0].title, standing: all[0].standing, says: all[0].says });
    expect((await jordan.read("project.open", { project: "reader" })).knowledge).toEqual({ total: 0, check: 0, top: [] });
  });
});

describe("a large project", () => {
  it("is whole, in order and quick, and the open page stays small", async () => {
    const t = createTestBackend(); await plantLarge(t);
    const alex = await person(t, "alex-demo", LARGE.tenant);
    const first = await alex.read("project.open", { project: "large-0" });
    expect(first.plan.length).toBeLessThan(first.counts.all);
    expect(JSON.stringify(first).length).toBeLessThan(150_000);
    const seen: any[] = [];
    for (let after: string | undefined, n = 0; n < 30; n++) {
      const r = await alex.read("project.plan", { project: "large-0", limit: 50, ...(after ? { after } : {}) });
      seen.push(...r.items); after = r.next;
      if (!after) break;
    }
    expect(seen).toHaveLength(first.counts.all);
    expect(seen.map((v) => v.plan)).toEqual(seen.map((_, n) => n + 1));
    const last = seen.at(-1);
    expect(await alex.act("project.move", { id: last.id, to: 1 })).toMatchObject({ ok: true, from: seen.length, to: 1 });
    expect((await alex.read("project.plan", { project: "large-0", limit: 1 })).items[0].id).toBe(last.id);
    expect((await alex.read("project.mine")).known).toBe(LARGE.projects - 3);
    // Two projects use this repository's words; the exact repository still decides.
    expect((await alex.read("project.find", { q: repoName(7) })).match?.id).toBe("large-7");
  }, 60_000);
});
