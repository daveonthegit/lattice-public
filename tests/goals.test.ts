import { describe, expect, it } from "vitest";
import { internal } from "../convex/_generated/api";
import { briefly } from "../convex/lib/ops/brief";
import { agent, person, team, type Hand, type Reply } from "./team";

const NEW = "People can read for a whole weekend offline", OLD = "People can read offline", WHY = "A partner asked for weekends without a connection.";
const plan = async (h: Hand) => ((await h.read("project.plan", { project: "reader", limit: 100 })).items as any[]).map((v) => v.title);
const open = async (h: Hand) => (await h.read("project.open", { project: "reader" })).project as Reply;
const item = async (h: Hand, id: string) => (await h.read("item.show", { id })).item as Reply;
/** What reaches somebody at once. Everything else waits until they look, or talk to their agent. */
const atOnce = async (h: Hand) => ((await h.read("inbox.list")).goals as any[]).map((g) => g.change.to);
const hears = async (h: Hand) => ((await h.act("inbox.hear")).news as any[]);

async function reader() {
  const s = await team(), ids: Record<string, string> = {};
  for (const title of ["A", "B", "C", "D"]) ids[title] = await s.add(title, { fresh: true });
  return { ...s, ids: ids as Record<"A" | "B" | "C" | "D", string>, change: (h: Hand = s.jordanAgent, goal = NEW) => h.act("project.goal", { project: "reader", goal, why: WHY, revision: undefined }) };
}
const ok = async (r: Promise<Reply>) => { const got = await r; expect(got, got.say).toMatchObject({ ok: true }); return got; };

describe("an agent changes the goal at once", () => {
  it("with a reason, and everyone with a part in it is told at once, once, and can take it back", async () => {
    const { t, alex, jordan, alexAgent, jordanAgent, samAgent, ids, change } = await reader(), sam = await person(t, "sam"), casey = await person(t, "casey-demo");
    await alex.act("item.offer", { id: ids.B, to: "sam", note: "Yours" });
    expect(await jordanAgent.act("project.goal", { project: "reader", goal: NEW })).toMatchObject({ ok: false, error: "say_why", goal: 1, text: OLD });
    expect((await open(alex)).goal).toBe(OLD);
    expect(await ok(change())).toMatchObject({ revision: 2, undo: { op: "goal.undo", args: { project: "reader", goal: 2 } } });
    expect(await open(alex)).toMatchObject({ goal: NEW, goalNumber: 2, goalBy: "jordan-demo/codex", change: { goal: 2, by: "jordan-demo/codex", why: WHY, from: OLD, to: NEW, stands: true } });
    // The lead, whoever was offered work, and the person whose own agent did it. Not somebody without a part in it.
    for (const h of [alex, sam, jordan]) expect(await atOnce(h), h.login).toEqual([NEW]);
    expect(await atOnce(casey)).toEqual([]);
    expect((await alex.read("inbox.list")).notices.filter((n: any) => n.kind === "goal")).toMatchObject([{ text: `jordan-demo’s codex changed the goal of Reader to “${NEW}”. Reason: A partner asked for weekends without a connection.`, link: "/p/reader?goal=2" }]);
    // Reading it is the end of it for the person. Their agents still hear it, each piece once.
    await alex.act("inbox.seen", {});
    expect(await atOnce(alex)).toEqual([]);
    expect((await hears(alexAgent)).filter((n) => n.kind === "goal")).toMatchObject([{ project: "reader", goal: 2, do: "lattice project open reader" }]);
    expect((await hears(alexAgent)).filter((n) => n.kind === "goal")).toEqual([]);
    expect(await hears(samAgent)).toContainEqual(expect.objectContaining({ kind: "goal" }));
  });

  it("tells nobody when the same goal is saved again, and calls a changed scope what it is", async () => {
    const { alex, jordan, jordanAgent } = await reader();
    expect(await ok(jordanAgent.act("project.goal", { project: "reader", goal: OLD }))).toMatchObject({ revision: 1 });
    expect(await atOnce(alex)).toEqual([]);
    await ok(jordan.act("project.goal", { project: "reader", goal: OLD, notGoals: ["Video"] }));
    expect((await alex.read("inbox.list")).notices[0].text).toBe(`jordan-demo changed what the goal of Reader includes. It is still “${OLD}”. No reason was given.`);
    // Whoever changed it on the page knows it already.
    expect(await atOnce(jordan)).toEqual([]);
  });

  it("keeps the older ways to save a goal, and they tell people as well", async () => {
    const { t, alex, jordan } = await reader(), me = { tenant: "acme", actor: "jordan-demo/codex", login: "jordan-demo" };
    expect(await t.mutation(internal.projects.updateVision, { ...me, projectId: "reader", vision: { summary: NEW }, why: WHY })).toMatchObject({ ok: true, visionRevision: 2 });
    expect(await open(alex)).toMatchObject({ change: { why: WHY, from: OLD } });
    // Saved again without a difference, as a nightly job does: no news, and the number an agent has just read still counts.
    expect(await t.mutation(internal.projects.updateVision, { ...me, projectId: "reader", vision: { summary: NEW } })).toMatchObject({ ok: true, visionRevision: 3 });
    expect((await alex.read("inbox.list")).notices.filter((n: any) => n.kind === "goal")).toHaveLength(1);
    await t.mutation(internal.projects.upsertProject, { ...me, projectId: "reader", name: "Reader", vision: { summary: "Something else" } });
    expect((await alex.read("inbox.list")).goals).toMatchObject([{ change: { goal: 4, from: NEW, to: "Something else" } }]);
    expect(await ok(jordan.act("goal.undo", { project: "reader", goal: 4 }))).toMatchObject({ goal: 5 });
    expect((await open(alex)).goal).toBe(NEW);
  });

  it("does not let two agents write over each other unread", async () => {
    const { alex, alexAgent, jordanAgent, samAgent } = await reader();
    const set = (h: Hand, goal: string, more = {}) => h.act("project.goal", { project: "reader", goal, why: `Because of ${goal}`, ...more });
    const got = await Promise.all([set(alexAgent, "One", { revision: 1 }), set(jordanAgent, "Two", { revision: 1 }), set(samAgent, "Three", { revision: 1 })]);
    expect(got.filter((r) => r.ok)).toHaveLength(1);
    expect(got.filter((r) => !r.ok).map((r) => r.error)).toEqual(["vision_revision_conflict", "vision_revision_conflict"]);
    const now = (await open(alex)).goal, winner = [alexAgent, jordanAgent, samAgent][got.findIndex((r) => r.ok)]!, loser = [alexAgent, jordanAgent, samAgent].find((h) => h !== winner)!;
    // Without a number it is told what stands, by whom and why.
    expect(await set(loser, "Four")).toMatchObject({ ok: false, error: "say_revision", goal: 2, text: now, say: expect.stringContaining(`Because of ${now}`) });
    expect((await open(alex)).goal).toBe(now);
    await ok(set(loser, "Four", { revision: 2 }));
    expect(await atOnce(alex)).toEqual(["Four"]);
  });
});

describe("only a change of the goal is told at once", () => {
  it("not a new order, not new, dropped or waiting work, not a milestone, not a report", async () => {
    const { alex, jordan, jordanAgent, alexAgent, ids } = await reader();
    await alex.act("item.give", { id: ids.C, to: "jordan-demo" });
    await ok(alexAgent.act("project.move", { id: ids.C, to: 1, why: "Needed first", goal: 1 }));
    await ok(alexAgent.act("item.add", { project: "reader", title: "E", fresh: true }));
    await ok(alexAgent.act("item.wait", { id: ids.C, on: ids.A }));
    await ok(alexAgent.act("item.drop", { id: ids.C, why: "Not needed" }));
    await ok(alexAgent.act("milestone.add", { project: "reader", title: "Works on a train" }));
    await ok(jordanAgent.act("item.start", { id: ids.A })); await ok(jordanAgent.act("item.report", { id: ids.A, text: "Half" }));
    for (const h of [alex, jordan]) {
      expect(await atOnce(h), h.login).toEqual([]);
      expect(await h.act("inbox.tell", { runner: "laptop" })).toMatchObject({ ok: true, goals: [] });
    }
    // They hear the rest when they next talk to their agent.
    expect((await hears(jordanAgent)).map((n) => n.kind)).toEqual(expect.arrayContaining(["moved", "waits", "dropped"]));
  });

  it("a program on one machine shows it, once, and another tries again when that failed", async () => {
    const { t, change } = await reader(), claude = await agent(t, "alex-demo", "desk"), now = Date.now();
    await ok(change());
    const [goal] = (await claude.act("inbox.tell", { runner: "laptop" })).goals;
    expect(goal).toMatchObject({ event: "goal", project: "reader", goal: 2, undo: "lattice goal undo reader 2", text: expect.stringContaining(NEW) });
    expect((await claude.act("inbox.tell", { runner: "desktop" })).goals).toEqual([]);
    expect((await claude.act("inbox.tell", { runner: "desktop" }, { now: now + 3 * 60_000 })).goals).toMatchObject([{ id: goal.id }]);
    expect(await claude.act("inbox.tell", { runner: "desktop", shown: [goal.id] })).toMatchObject({ seen: 1 });
    expect((await claude.act("inbox.tell", { runner: "laptop" }, { now: now + 9 * 60_000 })).goals).toEqual([]);
  });

  it("someone who was away finds the goal that stands, whatever happened in between", async () => {
    const { alex, alexAgent, jordan, change } = await reader();
    await ok(change()); await ok(change(jordan, "People can read on a plane")); await ok(jordan.act("goal.undo", { project: "reader", goal: 3 }));
    const { goals } = await alex.read("inbox.list");
    expect(goals).toMatchObject([{ project: "reader", change: { goal: 4, to: NEW, undoes: 3 } }]);
    expect(goals[0].ids).toHaveLength(3);
    const told = await hears(alexAgent);
    expect(told.map((n) => n.goal)).toEqual([2, 3, 4]);
    expect(told.at(-1)!.text).toContain(`brought back the goal of Reader: “${NEW}”`);
    // One look at the project says all of it, also on a command line.
    const lines = briefly("project.open", await alexAgent.read("project.open", { project: "reader" }) as any)!.lines;
    expect(lines[0]).toBe(`goal 4: ${NEW}`);
    expect(lines[1]).toContain("before: People can read on a plane");
    expect((await alexAgent.read("item.context", { id: (await alexAgent.read("project.plan", { project: "reader" })).items[0].id }))).toMatchObject({ goal: NEW, goalNumber: 4 });
  });
});

describe("the goal settles what comes first", () => {
  const move = (h: Hand, id: string, where: Record<string, unknown>, more = {}) => h.act("project.move", { id, goal: 1, why: `${h.login} needs it`, ...where, ...more });

  it("refuses an order that was weighed against an earlier goal", async () => {
    const { alex, alexAgent, change, ids } = await reader();
    await ok(change());
    expect(await move(alexAgent, ids.D, { to: 1 })).toMatchObject({ ok: false, error: "goal_changed", goal: 2, text: NEW, say: expect.stringContaining("A partner asked") });
    expect(await plan(alex)).toEqual(["A", "B", "C", "D"]);
    await ok(move(alexAgent, ids.D, { to: 1 }, { goal: 2 }));
    expect(await plan(alex)).toEqual(["D", "A", "B", "C"]);
  });

  it("does not let two agents pull the same work back and forth", async () => {
    const { alex, alexAgent, jordanAgent, samAgent, ids, change } = await reader();
    // Both at once: one is first, and the other learns why before it does anything.
    const [one, two] = await Promise.all([move(alexAgent, ids.D, { to: 1 }), move(jordanAgent, ids.D, { to: 2 })]);
    expect([one.ok, two.ok].sort()).toEqual([false, true]);
    const [first, second] = one.ok ? [alexAgent, jordanAgent] : [jordanAgent, alexAgent], after = await plan(alex);
    expect(one.ok ? two : one).toMatchObject({ error: "weighed_already", placedBy: first.actor, why: `${first.login} needs it` });
    // Around it is no way either, and neither is another name.
    expect(await move(samAgent, ids.A, { above: ids.D })).toMatchObject(one.ok ? { error: "weighed_already" } : {});
    expect(await plan(alex)).toEqual(after);
    await ok(move(second, ids.D, { below: ids.C }, { over: true }));
    expect(await plan(alex)).toEqual(["A", "B", "C", "D"]);
    // Both had their say under this goal. Now a person is asked, by whoever comes next.
    expect(await move(first, ids.D, { to: 1 }, { over: true })).toMatchObject({ ok: false, error: "goal_unclear", placedBy: second.actor, choices: [expect.stringContaining("ask.send alex-demo")] });
    // Another goal is another question.
    await ok(change(first));
    await ok(move(first, ids.D, { to: 1 }, { goal: 2 }));
    expect((await plan(alex))[0]).toBe("D");
  });

  it("keeps a person’s own order until the agent has read it, and lets the person decide what agents cannot", async () => {
    const { alex, alexAgent, jordanAgent, ids } = await reader();
    await alex.act("project.move", { id: ids.C, to: 1, why: "The demo needs it" });
    expect(await move(alexAgent, ids.A, { above: ids.C })).toMatchObject({ ok: false, error: "weighed_already", why: "The demo needs it" });
    // What does not touch it is free.
    await ok(move(alexAgent, ids.D, { above: ids.A }));
    await ok(move(jordanAgent, ids.D, { below: ids.B }, { over: true }));
    expect((await move(alexAgent, ids.D, { above: ids.A }, { over: true })).error).toBe("goal_unclear");
    await ok(alex.act("project.move", { id: ids.D, above: ids.A }));
    expect(await plan(alex)).toEqual(["C", "D", "A", "B"]);
  });
});

describe("taking a goal back", () => {
  /** A new goal, and an agent that changes the plan because of it. */
  async function followed() {
    const s = await reader(), m = (await ok(s.alex.act("milestone.add", { project: "reader", title: "Works on a train" }))).id as string;
    await ok(s.change());
    const act = (op: string, args: object) => ok(s.jordanAgent.act(op, { ...args, follows: 2 }));
    await act("project.move", { id: s.ids.D, to: 1, why: "A weekend needs this first" });
    await act("project.move", { id: s.ids.C, to: 1, why: "And this before it" });
    const added = (await act("item.add", { project: "reader", title: "Keep a weekend of articles", fresh: true })).id as string;
    await act("item.edit", { id: s.ids.A, title: "A for a weekend", milestone: m });
    await act("item.wait", { id: s.ids.B, on: added });
    await act("item.drop", { id: s.ids.D, why: "A weekend does not need it" });
    await act("milestone.add", { project: "reader", title: "Works for a weekend" });
    return { ...s, m, added };
  }

  it("takes everything back that followed from it, and nothing else", async () => {
    const { alex, jordan, jordanAgent, alexAgent, ids, added } = await followed();
    // By the same agent, a minute later, for another reason. And by somebody else, for no stated reason.
    const other = (await ok(jordanAgent.act("item.add", { project: "reader", title: "Another thing", fresh: true }))).id;
    await ok(alexAgent.act("item.edit", { id: ids.C, title: "C, clearer" }));
    expect((await open(alex)).change.followed).toMatchObject({ total: 6 });
    const back = await ok(alex.act("goal.undo", { project: "reader", goal: 2, why: "The partner left" }));
    expect(back).toMatchObject({ goal: 3, back: 6, kept: [] });
    expect((await open(alex)).goal).toBe(OLD);
    expect(await plan(alex)).toEqual(["A", "B", "C, clearer", "D", "Another thing"]);
    expect(await item(alex, ids.A)).toMatchObject({ title: "A" });
    expect(await item(alex, ids.A)).not.toHaveProperty("milestoneId", expect.anything());
    expect((await item(alex, ids.B)).waitsOn).toEqual([]);
    expect(await item(alex, ids.D)).toMatchObject({ state: "ready" });
    expect(await item(alex, added)).toMatchObject({ state: "dropped" });
    expect(await item(alex, other)).toMatchObject({ state: "ready" });
    expect((await alex.read("project.roadmap", { project: "reader" })).milestones.map((x: any) => [x.title, x.status])).toEqual([["Works on a train", expect.not.stringMatching("dropped")], ["Works for a weekend", "dropped"]]);
    // The other side is told at once, with the reason, and so is their agent.
    expect(await atOnce(jordan)).toEqual([OLD]);
    expect((await jordan.read("inbox.list")).notices.find((n: any) => n.kind === "goal").text).toBe(`alex-demo brought back the goal of Reader: “${OLD}”. 6 changes in the plan went back with it. Reason: The partner left.`);
    // Whoever took it back knows, also when they had not read the news before.
    expect(await atOnce(alex)).toEqual([]);
  });

  it("can itself be taken back, with the plan as the new goal had it, but only by a person", async () => {
    const { alex, jordan, jordanAgent, alexAgent, ids, added } = await followed(), after = await plan(alex), stones = async () => (await alex.read("project.roadmap", { project: "reader" })).milestones.map((x: any) => [x.id, x.status]), had = await stones();
    await ok(alex.act("goal.undo", { project: "reader", goal: 2 }));
    expect(await jordanAgent.act("goal.undo", { project: "reader", goal: 3, why: "It was better" })).toMatchObject({ ok: false, error: "taken_back" });
    // Setting the same words again is the same thing, however they are written.
    expect(await alexAgent.act("project.goal", { project: "reader", goal: `${NEW.toUpperCase()}.`, why: "Still better", revision: 3 })).toMatchObject({ ok: false, error: "taken_back" });
    expect(await jordanAgent.act("project.move", { id: ids.C, to: 1, why: "Weekend", follows: 2 })).toMatchObject({ ok: false, error: "goal_changed" });
    expect(await ok(jordan.act("goal.undo", { project: "reader", goal: 3 }))).toMatchObject({ goal: 4, kept: [] });
    expect((await open(alex)).goal).toBe(NEW);
    expect(await plan(alex)).toEqual(after);
    expect(await stones()).toEqual(had);
    expect((await item(alex, ids.B)).waitsOn).toMatchObject([{ id: added }]);
    expect(await item(alex, ids.D)).toMatchObject({ state: "dropped" });
    // And once more: every step has its own way back.
    await ok(alex.act("goal.undo", { project: "reader", goal: 4 }));
    expect(await plan(alex)).toEqual(["A", "B", "C", "D"]);
    // A person sets it again; from then on it is a goal like any other.
    await ok(jordan.act("project.goal", { project: "reader", goal: NEW }));
    expect((await open(alex)).goal).toBe(NEW);
  });

  it("keeps work that somebody has started, with its words and its owner", async () => {
    const { alex, alexAgent, jordanAgent, ids, added } = await followed();
    await ok(alexAgent.act("item.start", { id: added, branch: "work/weekend" })); await ok(alexAgent.act("item.report", { id: added, text: "Half of it is stored" }));
    await ok(jordanAgent.act("item.start", { id: ids.A }));
    const was = await item(alex, added), back = await ok(alex.act("goal.undo", { project: "reader", goal: 2 }));
    expect(await item(alex, added)).toMatchObject({ state: "in_progress", owner: "alex-demo", agent: "claude", branch: "work/weekend", version: was.version, progress: { text: "Half of it is stored" } });
    expect(await item(alex, ids.A)).toMatchObject({ state: "in_progress", title: "A for a weekend", owner: "jordan-demo" });
    expect(back.kept.map((k: any) => [k.id, k.why]).sort()).toEqual([[added, "somebody has started on it"], [ids.A, "somebody has started on it"]].sort());
    expect(back.say).toContain("“Keep a weekend of articles” stays as it is: somebody has started on it.");
    // Its agent goes on as before, and hears that the goal is another one.
    await ok(alexAgent.act("item.report", { id: added, text: "All of it is stored" }));
    expect(await hears(alexAgent)).toContainEqual(expect.objectContaining({ kind: "goal" }));
  });

  it("keeps what somebody changed again since", async () => {
    const { alex, jordan, ids, added, m } = await followed();
    await ok(jordan.act("item.edit", { id: ids.A, title: "A, my way" }));
    await ok(jordan.act("item.edit", { id: added, brief: "Forty articles" }));
    await ok(jordan.act("project.move", { id: ids.C, below: ids.B }));
    const order = await plan(alex), back = await ok(alex.act("goal.undo", { project: "reader", goal: 2 }));
    expect(await item(alex, ids.A)).toMatchObject({ title: "A, my way" });
    expect((await item(alex, ids.A)).milestoneId).not.toBe(m);
    expect(await item(alex, added)).toMatchObject({ state: "ready", brief: "Forty articles" });
    expect((await plan(alex)).filter((x) => x !== "D")).toEqual(order);
    expect(back.kept.map((k: any) => k.id).sort()).toEqual([ids.A, ids.C, added].sort());
  });

  it("never makes two milestones wait for each other", async () => {
    const { alex, jordanAgent, change } = await reader(), stone = async (title: string, more = {}) => (await ok(alex.act("milestone.add", { project: "reader", title, ...more }))).id as string;
    const first = await stone("First"), second = await stone("Second", { after: [first] }), third = await stone("Third", { after: [first] });
    await ok(change());
    for (const milestone of [second, third]) await ok(jordanAgent.act("milestone.edit", { project: "reader", milestone, after: [], follows: 2 }));
    await ok(alex.act("milestone.edit", { project: "reader", milestone: first, after: [second] }));
    expect(await ok(alex.act("goal.undo", { project: "reader", goal: 2 }))).toMatchObject({ back: 1, kept: [{ title: "Second", why: "it was changed again since" }] });
    const after = Object.fromEntries((await alex.read("project.roadmap", { project: "reader" })).milestones.map((m: any) => [m.title, m.after]));
    expect(after).toEqual({ First: [second], Second: [], Third: [first] });
  });

  it("happens once when two people press it at the same moment, and never reaches past a newer goal", async () => {
    const { alex, jordan, alexAgent, change } = await followed();
    const both = await Promise.all([alex.act("goal.undo", { project: "reader", goal: 2 }), jordan.act("goal.undo", { project: "reader", goal: 2 })]);
    expect(both.map((r) => [r.ok, !!r.already]).sort()).toEqual([[true, false], [true, true]]);
    expect(await open(alex)).toMatchObject({ goal: OLD, goalNumber: 3 });
    await ok(change(jordan, "People can read on a plane")); await ok(change(alex, "People can read anywhere"));
    expect(await alex.act("goal.undo", { project: "reader", goal: 4 })).toMatchObject({ ok: false, error: "changed_since", goal: 5 });
    expect(await alexAgent.act("goal.undo", { project: "reader", goal: 5 })).toMatchObject({ ok: false, error: "say_why" });
    expect((await open(alex)).goal).toBe("People can read anywhere");
    expect(await alex.act("goal.undo", { project: "reader", goal: 1 })).toMatchObject({ ok: false, error: "not_found" });
  });

  it("finds the work however its id was written", async () => {
    const { alex, jordanAgent, ids, change } = await reader(); await ok(change());
    await ok(jordanAgent.act("item.edit", { id: `#${ids.A}`, title: "A for a weekend", follows: 2 }));
    await ok(alex.act("goal.undo", { project: "reader", goal: 2 })); expect(await item(alex, ids.A)).toMatchObject({ title: "A" });
  });

  it("counts only what was said to follow from the goal that stands", async () => {
    const { alex, jordanAgent, ids, change } = await reader();
    expect(await jordanAgent.act("item.add", { project: "reader", title: "E", follows: 1 })).toMatchObject({ ok: false, error: "goal_not_new" });
    await ok(change()); await ok(change(jordanAgent, "People can read on a plane"));
    expect(await jordanAgent.act("item.drop", { id: ids.A, why: "Weekend", follows: 2 })).toMatchObject({ ok: false, error: "goal_changed" });
    expect(await item(alex, ids.A)).toMatchObject({ state: "ready" });
    // A refused action leaves nothing behind that could go back later.
    expect(await jordanAgent.act("item.wait", { id: ids.A, on: ids.A, follows: 3 })).toMatchObject({ ok: false });
    expect((await open(alex)).change.followed.total).toBe(0);
  });

  it("takes the first goal back to none, and says so", async () => {
    const { alex, jordan, jordanAgent } = await reader();
    await alex.act("project.add", { id: "bare", name: "Bare" });
    await ok(jordanAgent.act("project.goal", { project: "bare", goal: "It works" }));
    expect((await alex.read("inbox.list")).goals).toEqual([]);
    expect((await ok(jordan.act("goal.undo", { project: "bare", goal: 1 }))).say).toContain("Bare has no goal again");
    expect((await alex.read("project.open", { project: "bare" })).project.goal).toBeUndefined();
  });
});

describe("a goal and who may see what", () => {
  it("never names work somebody cannot open, and takes it back all the same", async () => {
    const { t, alex, jordan, jordanAgent, change } = await reader();
    await alex.act("project.edit", { project: "reader", repos: ["reader-app", "payroll"] });
    await ok(change());
    const secret = (await ok(jordanAgent.act("item.add", { project: "reader", title: "Hidden pay run", repo: "payroll", fresh: true, follows: 2 }))).id;
    await t.run((ctx) => ctx.db.insert("repo_access", { tenant: "acme", repo: "payroll", login: "alex-demo", level: "none", checkedAt: Date.now() } as any));
    const seen = [await alex.read("project.open", { project: "reader" }), await alex.read("inbox.list"), await alex.read("goal.list", { project: "reader" })];
    expect(seen[0]!.project.change.followed).toMatchObject({ total: 1, rows: [], hidden: true });
    seen.push(await ok(alex.act("goal.undo", { project: "reader", goal: 2 })));
    expect(JSON.stringify(seen)).not.toMatch(/Hidden pay run/); expect(JSON.stringify(seen)).not.toContain(secret);
    expect(await item(jordan, secret)).toMatchObject({ state: "dropped" });
  });

  it("says the same of work somebody cannot open as of work that does not exist, whatever goal they name", async () => {
    const { t, alex, jordan, jordanAgent, ids, change } = await reader();
    await alex.act("project.edit", { project: "reader", repos: ["reader-app", "payroll"] });
    const secret = (await ok(jordanAgent.act("item.add", { project: "reader", title: "Hidden pay run", repo: "payroll", fresh: true }))).id as string;
    await ok(change());
    await t.run((ctx) => ctx.db.insert("repo_access", { tenant: "acme", repo: "payroll", login: "alex-demo", level: "none", checkedAt: Date.now() } as any));
    for (const follows of [0, 1, 2, 999]) for (const [op, args] of [["item.edit", { title: "X" }], ["item.drop", { why: "X" }], ["item.wait", { on: ids.A }], ["item.unwait", {}], ["project.move", { to: 1, why: "X" }]] as const) {
      const [hidden, none] = [await alex.act(op, { id: secret, ...args, follows }), await alex.act(op, { id: "w99999", ...args, follows })];
      expect(hidden).toMatchObject({ ok: false, error: "not_found" }); expect(JSON.stringify(hidden).replaceAll(secret, "w99999")).toBe(JSON.stringify(none));
    }
    expect(await jordan.act("item.edit", { id: secret, title: "X", follows: 999 })).toMatchObject({ ok: false, error: "goal_changed" });
  });

  it("does not exist for another organization", async () => {
    const { t, change } = await reader(), other = await person(t, "alex-demo", "example-org");
    await ok(change());
    expect((await other.read("inbox.list")).goals).toEqual([]);
    expect(await other.read("goal.list", { project: "reader" })).toMatchObject({ ok: false, error: "not_found" });
    expect(await other.act("goal.undo", { project: "reader", goal: 2 })).toMatchObject({ ok: false, error: "not_found" });
  });
});

describe("a goal and work that changes hands", () => {
  it("a take-over carries the goal that stands, and an agent that was replaced changes nothing for it", async () => {
    const { t, alex, alexAgent, jordanAgent, ids, change } = await reader();
    await ok(jordanAgent.act("item.start", { id: ids.A })); await ok(change());
    const claim = (await item(alex, ids.A)).version, late = (op: string, args: object) => t.mutation(internal.ops.actAs, { tenant: "acme", login: "jordan-demo", actor: "jordan-demo/codex", op, args, claim: { item: ids.A, n: claim } }).then((r) => r as Reply, (e) => (typeof e.data === "string" ? JSON.parse(e.data) : e.data) as Reply);
    await ok(alexAgent.act("item.takeover", { id: ids.A, why: "I need it today" }));
    expect(await alexAgent.read("item.context", { id: ids.A })).toMatchObject({ goal: NEW, goalNumber: 2, item: { owner: "alex-demo", agent: "claude" } });
    expect(await late("item.drop", { id: ids.A, why: "Weekend", follows: 2 })).toMatchObject({ ok: false, error: "moved_on" });
    await ok(alex.act("goal.undo", { project: "reader", goal: 2 }));
    expect(await item(alex, ids.A)).toMatchObject({ state: "in_progress", owner: "alex-demo", agent: "claude" });
  });
});
