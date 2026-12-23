// A question that was sent is dealt with once, by an agent that may, or put to
// the person it was sent to. Names and work here are made up.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { internal } from "../convex/_generated/api";
import { ASK_LATE_MS, ASK_LEASE_MS, MAX_LAPSES, personReasons, TELLING_MS } from "../convex/lib/asks";
import { MAX_ASK_LENGTH } from "../convex/lib/constants";
import { createAuthedUser } from "./helpers";
import { agent, person, team, type Hand } from "./team";

const T0 = 1_797_000_000_000, MIN = 60_000, HOUR = 60 * MIN;
const PLAIN = "Rename the settings label to Reading size";
const TWO = "Keep add in reach:\n- Shelf: the add button stays while scrolling\n- Friends: the add button moves into the tab bar";
const shelf = { part: 1, where: "Shelf", shows: "It stays above the tab bar" }, friends = { part: 2, where: "Friends", shows: "The tab bar has it" };

let now = T0;
beforeEach(() => { now = T0; vi.useFakeTimers({ now, toFake: ["Date"] }); });
afterEach(() => { vi.useRealTimers(); });
const wait = (ms: number) => { now += ms; vi.setSystemTime(now); };

async function desk() {
  const x = await team();
  const send = async (text: string, more: Record<string, unknown> = {}, from: Hand = x.jordanAgent) => (wait(1), await from.act("ask.send", { to: "alex-demo", text, ...more })).id as string;
  const sweep = () => x.t.mutation(internal.ops.sweep, {});
  const take = (runner = "mac-1", ask?: string, who: Hand = x.alexAgent) => who.act("ask.take", { runner, ...(ask ? { ask } : {}) });
  const queue = async (who: Hand = x.alexAgent) => (await who.read("ask.queue")).asks as any[];
  const row = (id: string) => x.t.run(async (ctx) => (await ctx.db.query("asks").withIndex("by_askId", (q) => q.eq("askId", id)).first())!);
  const notices = async (login: string, kind: string) => (await x.t.run((ctx) => ctx.db.query("notices").collect())).filter((n) => n.login === login && n.kind === kind);
  return { ...x, send, sweep, take, queue, row, notices };
}

describe("one agent takes a question", () => {
  it("gives two machines of one person the same question only once", async () => {
    const { send, take } = await desk();
    const id = await send(PLAIN);
    const got = await Promise.all([take("mac-1"), take("mac-2")]), won = got.findIndex((g) => g.id);
    expect(got[won]!.id).toBe(id);
    expect(got[1 - won]).toMatchObject({ id: null, elsewhere: [id] });
    expect(await take(`mac-${2 - won}`, id)).toMatchObject({ ok: false, error: "taken" });
  });

  it("goes on with the same question after a restart, and refuses an old claim", async () => {
    const { send, take, alexAgent } = await desk();
    const id = await send(PLAIN), other = await send("Rename the export label to Save a copy");
    const first = await take("mac-1");
    expect(await take("mac-1")).toMatchObject({ id: first.id, version: first.version, again: true });
    wait(ASK_LEASE_MS + 1);
    const second = await take("mac-2");
    expect(second).toMatchObject({ id, again: false, ask: { stoppedBefore: 1 } });
    for (const act of [["ask.report", { text: "Half done" }], ["ask.handoff", { why: "pause", text: "Later" }]] as const) {
      expect(await alexAgent.act(act[0], { ask: id, runner: "mac-1", version: first.version, ...act[1] })).toMatchObject({ ok: false, error: "moved_on" });
    }
    expect(await alexAgent.act("ask.answer", { ask: id, answer: "Renamed", version: first.version })).toMatchObject({ ok: false, error: "moved_on" });
    expect(await alexAgent.act("ask.answer", { ask: id, answer: "Renamed", version: second.version })).toMatchObject({ ok: true });
    expect((await take("mac-2")).id).toBe(other);
    // The same machine, but an agent from before its claim ran out.
    const slow = await take("mac-2"); wait(ASK_LEASE_MS + 1); const fresh = await take("mac-2");
    expect(fresh.version).toBeGreaterThan(slow.version);
    expect(await alexAgent.act("ask.report", { ask: other, runner: "mac-2", version: slow.version, text: "Done" })).toMatchObject({ ok: false, error: "moved_on" });
  });

  it("keeps a question that is reported on, and lets another go on with what was said", async () => {
    const { send, take, alexAgent, sweep } = await desk();
    const id = await send(PLAIN), got = await take();
    wait(ASK_LEASE_MS - MIN);
    await alexAgent.act("ask.report", { ask: id, text: "The label is renamed, tests are left", runner: "mac-1", version: got.version });
    wait(ASK_LEASE_MS - MIN); await sweep();
    expect(await take("mac-2")).toMatchObject({ id: null });
    wait(2 * MIN); await sweep();
    expect(await take("mac-2")).toMatchObject({ id, ask: { report: { text: "The label is renamed, tests are left" }, stoppedBefore: 1 } });
  });

  it("brings a question that agents keep dropping to the person", async () => {
    const { send, take, alexAgent, queue, notices } = await desk();
    const id = await send(PLAIN);
    for (let i = 0; i < MAX_LAPSES; i++) {
      const got = await take(`mac-${i}`);
      await alexAgent.act("ask.handoff", { ask: id, why: "pause", text: "The build is broken", runner: `mac-${i}`, version: got.version });
    }
    expect(await take()).toMatchObject({ id: null, forPerson: [id] });
    expect((await queue())[0]).toMatchObject({ id, state: "person", why: ["stalled"], note: "The build is broken", tell: true });
    expect(await notices("alex-demo", "ask_person")).toHaveLength(1);
  });

  it("sends one question for a repeated send, through both doors", async () => {
    const { t, send, queue } = await desk();
    expect(await send(PLAIN)).toBe(await send(PLAIN));
    const { headers } = await createAuthedUser(t, "jordan-demo", "cli", "acme");
    const post = async () => (await (await t.fetch("/api/asks", { method: "POST", headers, body: JSON.stringify({ to: "alex-demo", text: "Rename the export label" }) })).json()).ask.askId;
    expect(await post()).toBe(await post());
    expect(await queue()).toHaveLength(2);
  });
});

describe("what needs a person", () => {
  it("knows by the words what an agent may not decide, and leaves ordinary work alone", () => {
    const why = (text: string) => personReasons({ text });
    for (const [text, code] of [["Rotate the API key of the reader app", "secret"], ["Please delete the old table", "destroy"], ["Can you merge it after lunch?", "release"], ["Email the customers about the delay", "outside"],
      ["Refund the last order please", "money"], ["Give sam access to the board", "access"], ["Can you approve the new layout?", "approval"], [`${"x ".repeat(40)}and the last thing is…`, "cut"], ["rebase?", "unclear"]] as const) expect(why(text), text).toContain(code);
    for (const text of [PLAIN, "The error message wraps on small phones, please fix it", "Which branch merged first?", "Show saved articles offline"]) expect(why(text), text).toEqual([]);
  });

  it("tells the person at once, with the whole text and what they can do, and no agent starts", async () => {
    const { send, take, queue, notices, alex } = await desk();
    const long = `Deploy the reader app. ${"It has to keep every margin as it was. ".repeat(40)}Not before Friday.`;
    const id = await send(long);
    expect(await notices("alex-demo", "ask_person")).toMatchObject([{ needsYou: true, link: expect.stringMatching(/^\/approvals\/p/) }]);
    const [q] = await queue();
    expect(q).toMatchObject({ id, state: "person", why: ["release"], tell: true, from: "jordan-demo", text: long });
    expect(q.choices.map((x: any) => x.op)).toEqual(["ask.clear", "ask.answer", "ask.answer", "ask.answer"]);
    expect(await take()).toMatchObject({ id: null, forPerson: [id] });
    expect(await take("mac-1", id)).toMatchObject({ id: null, needsPerson: true });
    expect((await alex.read("inbox.list")).approvals).toMatchObject([{ op: "ask.clear", mine: true, text: expect.stringContaining("[cut, the whole text is under Questions]") }]);
  });

  it("does not let an agent clear or finish it, only the person it was sent to", async () => {
    const { send, take, alex, jordan, alexAgent, jordanAgent, samAgent } = await desk();
    const id = await send("Merge the margins branch when it is green");
    const asked = await alexAgent.act("ask.clear", { ask: id });
    expect(asked).toMatchObject({ ok: true, asked: expect.any(String) });
    expect((await take()).id).toBeNull();
    expect(await alexAgent.act("ask.answer", { ask: id, answer: "done" })).toMatchObject({ ok: false, error: "needs_person" });
    // Nobody else sees the request, so nobody else can agree to it.
    for (const h of [jordan, jordanAgent, samAgent]) expect((await h.read("approval.list")).approvals).toEqual([]);
    expect(await jordan.act("approval.decide", { approval: asked.asked, answer: "agree" })).toMatchObject({ ok: false, error: "not_found" });
    expect(await jordan.act("ask.clear", { ask: id })).toMatchObject({ ok: false });
    expect(await alex.act("approval.decide", { approval: asked.asked, answer: "agree", note: "Only that branch" })).toMatchObject({ ok: true });
    expect(await take()).toMatchObject({ id, ask: { cleared: { by: "alex-demo", note: "Only that branch" } } });
  });

  it("lets no agent agree, and nobody else it could have gone to", async () => {
    const { t, send, take, row, alex, alexAgent, jordanAgent, samAgent } = await desk();
    const sam = await person(t, "sam"), state = async (id: string) => (await row(id)).handling;
    const own = await send("Merge the margins branch when it is green"), { approvals: [a] } = await alex.read("inbox.list");
    for (const h of [alexAgent, jordanAgent, samAgent, sam]) expect(await h.act("approval.decide", { approval: a.id, answer: "agree" }), h.actor).toMatchObject({ ok: false });
    expect(await sam.act("ask.clear", { ask: own })).toMatchObject({ ok: false, status: 404 });
    expect(await state(own)).toMatchObject({ state: "person", login: "alex-demo" });
    // Sent to everyone, but alex-demo has it: sam could have taken it, and still may not decide.
    const all = await send(PLAIN, { to: "@all" }), got = await take("mac-1", all);
    expect(await alexAgent.act("ask.handoff", { ask: all, runner: "mac-1", version: got.version, why: "approval", text: "Is this the agreed name?" })).toMatchObject({ ok: true, state: "person" });
    expect(await sam.act("ask.clear", { ask: all })).toMatchObject({ ok: false, status: 403, error: "not_yours" });
    await samAgent.act("ask.clear", { ask: all });
    for (const p of (await sam.read("inbox.list")).approvals) expect(await sam.act("approval.decide", { approval: p.id, answer: "agree" })).toMatchObject({ ok: false });
    expect(await state(all)).toMatchObject({ state: "person", login: "alex-demo" });
    expect((await state(all))!.cleared).toBeUndefined();
    expect(await alex.act("ask.clear", { ask: all })).toMatchObject({ ok: true });
    expect(await state(all)).toMatchObject({ state: "free", cleared: { by: "alex-demo" } });
  });

  it("stays open when the person refuses, and closes the request when they answer instead", async () => {
    const { send, take, alex, queue } = await desk();
    const id = await send("Merge the margins branch when it is green"), { approvals: [a] } = await alex.read("inbox.list");
    await alex.act("approval.decide", { approval: a.id, answer: "refuse", note: "Not this week" });
    expect((await take()).id).toBeNull();
    const [q] = await queue();
    expect(q).toMatchObject({ id, refused: { note: "Not this week" } }); expect(q.choices.map((x: any) => x.op)).not.toContain("ask.clear");
    const two = await send("Delete the old table");
    await alex.act("ask.answer", { ask: two, answer: "no", text: "It is still read" });
    const left = await alex.read("inbox.list");
    expect(left.approvals).toEqual([]); expect(left.asks.map((x: any) => x.id)).toEqual([id]);
    expect((await alex.read("approval.list")).approvals.find((x: any) => x.state === "refused" && x.note?.startsWith("The question was answered instead"))).toBeTruthy();
  });

  it("takes an agent's own judgement, with what it found", async () => {
    const { send, take, alexAgent, queue } = await desk();
    const id = await send("Move the button where we said"), got = await take();
    expect(await alexAgent.act("ask.handoff", { ask: id, why: "unclear", text: "Shelf or Friends? Both were named last week.", runner: "mac-1", version: got.version })).toMatchObject({ ok: true, state: "person" });
    expect((await queue())[0]).toMatchObject({ state: "person", why: ["unclear"], note: "Shelf or Friends? Both were named last week.", tell: true });
    expect((await take()).id).toBeNull();
  });

  it("puts another suggestion to whoever asked, with both texts", async () => {
    const { send, alexAgent, jordanAgent, queue, take } = await desk();
    const id = await send(PLAIN);
    await alexAgent.act("ask.answer", { ask: id, answer: "counter", text: "Text size is shorter" });
    expect(await queue(jordanAgent)).toMatchObject([{ id, state: "person", why: ["counter"], text: PLAIN, suggested: "Text size is shorter", suggestedBy: "alex-demo/claude", tell: true }]);
    expect(await queue()).toEqual([]);
    expect((await take("j", undefined, jordanAgent)).id).toBeNull();
  });
});

describe("telling a person once", () => {
  it("shows a message on one machine, and on another when the first one dies", async () => {
    const { send, queue, alexAgent } = await desk();
    const ask = await send("Deploy the reader app"), event = (await queue())[0].event;
    const told = async (runner: string, shown?: boolean) => (await alexAgent.act("ask.told", { ask, event, runner, ...(shown ? { shown } : {}) })).tell;
    expect(await told("mac-1")).toBe(true);
    expect(await told("mac-2")).toBe(false);
    expect((await queue())[0].tell).toBe(true); // reserved is not shown
    wait(TELLING_MS + 1);
    expect(await told("mac-2")).toBe(true);
    await told("mac-2", true);
    expect(await told("mac-1")).toBe(false);
    expect((await queue())[0].tell).toBe(false);
  });

  it("reminds a person who does not answer, a few times, and never drops the question", async () => {
    const { send, queue, sweep, notices, alexAgent } = await desk();
    const ask = await send("Deploy the reader app");
    for (let day = 0; day < 6; day++) {
      const [q] = await queue();
      if (q.tell) await alexAgent.act("ask.told", { ask, event: q.event, runner: "mac-1", shown: true });
      wait(24 * HOUR + MIN); await sweep(); await sweep();
    }
    expect((await notices("alex-demo", "ask_person")).length + (await notices("alex-demo", "ask_waiting")).length).toBe(3);
    expect(await queue()).toMatchObject([{ id: ask, state: "person" }]);
  });

  it("tells everyone in a team about a question to all, each once, until one has it", async () => {
    const { send, queue, take, alexAgent, samAgent } = await desk();
    const ask = await send("Deploy the reader app", { to: "@all" });
    const event = (await queue())[0].event;
    await alexAgent.act("ask.told", { ask, event, runner: "a", shown: true });
    expect((await queue())[0].tell).toBe(false); expect((await queue(samAgent))[0].tell).toBe(true);
    const free = await send(PLAIN, { to: "@all" });
    expect((await take()).id).toBe(free);
    expect((await take("s", undefined, samAgent)).id).toBeNull();
    expect((await queue(samAgent)).map((q) => q.id)).toEqual([ask]);
  });
});

describe("a question that changes hands", () => {
  it("goes back to whom it was sent when they take back another suggestion", async () => {
    for (const [text, state] of [[PLAIN, "free"], ["Merge the margins branch when it is green", "person"]] as const) {
      const { send, alex, alexAgent, jordan, queue, take, row } = await desk();
      const id = await send(text);
      await alexAgent.act("ask.answer", { ask: id, answer: "counter", text: "Next week?" });
      expect((await row(id)).handling).toMatchObject({ state: "person", login: "jordan-demo", why: ["counter"] });
      expect(await alex.act("ask.answer", { ask: id, answer: "reopen" })).toMatchObject({ ok: true, state: "open" });
      expect((await row(id)).handling).toMatchObject({ state, login: "alex-demo" });
      expect((await jordan.read("inbox.list")).approvals).toEqual([]);
      expect((await queue())[0]).toMatchObject({ id, state, tell: state === "person" });
      if (state === "person") expect(await alex.act("ask.clear", { ask: id })).toMatchObject({ ok: true });
      expect((await take()).id).toBe(id);
    }
  });

  it("asks nobody else to decide about a question to all that someone has, and shows them no note", async () => {
    const { t, send, take, alexAgent, samAgent, notices } = await desk();
    const sam = await person(t, "sam"), cards = async () => (await sam.read("approval.list")).approvals;
    const id = await send("Rename the export label to Save a copy", { to: "@all" });
    // Asked while nobody had it: a real choice, until someone else has it.
    const early = await samAgent.act("ask.clear", { ask: id });
    expect(await cards()).toHaveLength(1);
    expect((await take("mac-1", id)).id).toBe(id);
    expect(await cards()).toEqual([]);
    expect(await sam.act("approval.decide", { approval: early.asked, answer: "agree" })).toMatchObject({ ok: false, error: "not_found" });
    const two = await send(PLAIN, { to: "@all" }), got = await take("mac-2", two);
    await alexAgent.act("ask.handoff", { ask: two, runner: "mac-2", version: got.version, why: "unclear", text: "Only alex should read this" });
    const before = (await notices("sam", "approval")).length;
    expect(await samAgent.act("ask.clear", { ask: two })).toMatchObject({ ok: false, status: 404 });
    expect(await cards()).toEqual([]); expect(await notices("sam", "approval")).toHaveLength(before);
  });

  it("keeps the same words about two assignments as two questions", async () => {
    const { add, send } = await desk();
    const one = await add("Margins"), two = await add("Shelf");
    const a = await send("Is this ready to try out?", { item: one }), b = await send("Is this ready to try out?", { item: two });
    expect(b).not.toBe(a); expect(await send("Is this ready to try out?", { item: two })).toBe(b);
    expect(await send("Is this ready to try out?")).not.toBe(a);
  });
});

describe("nobody is there", () => {
  it("says so to both sides when no agent started, and an agent can still take it", async () => {
    const { send, sweep, queue, notices, take } = await desk();
    const id = await send(PLAIN);
    await sweep(); expect(await notices("alex-demo", "ask_waiting")).toHaveLength(0);
    wait(ASK_LATE_MS + 1); await sweep(); await sweep();
    expect(await notices("alex-demo", "ask_waiting")).toHaveLength(1); expect(await notices("jordan-demo", "ask_slow")).toHaveLength(1);
    expect((await queue())[0]).toMatchObject({ id, state: "free", late: true, tell: true });
    expect((await take()).id).toBe(id);
  });

  it("picks up questions from before this existed, in one message, and none is left out", async () => {
    const { t, sweep, notices, queue, take, alexAgent } = await desk();
    await t.run(async (ctx) => { for (let i = 0; i < 130; i++) await ctx.db.insert("asks", { askId: `old${i}`, fromActor: "jordan-demo/cli", fromLogin: "jordan-demo", to: "alex-demo", text: i === 0 ? "Deploy the reader app" : i === 1 ? "Fix these: 1. Shelf: add stays 2. Friends: add moves" : `Rename label number ${i}`, tenant: "acme", state: "open", createdAt: T0 - 9 * HOUR + i, updatedAt: T0 }); });
    expect(await sweep()).toMatchObject({ asks: 100 }); expect(await sweep()).toMatchObject({ asks: 30 }); expect(await sweep()).toMatchObject({ asks: 0 });
    const said = await notices("alex-demo", "ask_waiting");
    expect(said.map((n) => n.text.slice(0, 14))).toEqual(["100 questions ", "30 questions s"]);
    expect((await take()).ask.parts.map((p: any) => p.where)).toEqual(["Shelf", "Friends"]);
    const ids: string[] = []; let after: string | undefined;
    do { const r = await alexAgent.read("ask.queue", after ? { after } : {}); expect(r.total).toBe(130); ids.push(...r.asks.map((q: any) => q.id)); after = r.next; } while (after);
    expect(new Set(ids).size).toBe(130); expect(ids).toHaveLength(130);
    expect((await queue())[0]).toMatchObject({ id: "old0", state: "person", why: ["release"] });
  });

  it("brings everything to people when handling is switched off", async () => {
    const { send, alex, take, queue } = await desk();
    const id = await send(PLAIN);
    await alex.act("auto.set", { key: "asks", on: false });
    expect(await take()).toMatchObject({ ok: false, error: "automation_off" });
    expect((await queue())[0]).toMatchObject({ id, state: "person", why: ["off"], tell: true });
  });
});

describe("done means every part", () => {
  it("keeps a question with several parts open until each was shown, through every door", async () => {
    const { t, send, take, alexAgent, row } = await desk();
    const id = await send(TWO), got = await take();
    expect(got.ask).toMatchObject({ text: TWO, parts: [{ where: "Shelf", state: "missing" }, { where: "Friends", state: "missing" }] });
    const mine = { ask: id, runner: "mac-1", version: got.version };
    expect((await alexAgent.act("ask.report", { ...mine, text: "Friends has it", evidence: [friends] })).say).toContain("1 of 2 parts still needs evidence");
    for (const answer of ["done", "All finished"]) expect(await alexAgent.act("ask.answer", { ask: id, answer })).toMatchObject({ ok: false, error: "parts_unresolved", unresolved: [expect.stringContaining("Part 1 on Shelf")] });
    const { headers } = await createAuthedUser(t, "alex-demo", "web", "acme"); // a token that calls itself the web page
    const old = await t.fetch("/api/asks/reply", { method: "POST", headers, body: JSON.stringify({ askId: id, decision: "done" }) });
    expect([old.status, (await old.json()).error]).toEqual([409, "parts_unresolved"]);
    expect((await row(id)).state).toBe("open");
    // A button seen on the other screen is not proof for this one.
    await alexAgent.act("ask.report", { ...mine, text: "Both", evidence: [{ ...shelf, where: "Friends" }] });
    expect(await alexAgent.act("ask.answer", { ask: id, answer: "done" })).toMatchObject({ ok: false });
    await alexAgent.act("ask.report", { ...mine, text: "Both", evidence: [shelf] });
    expect(await alexAgent.act("ask.answer", { ask: id, answer: "done" })).toMatchObject({ ok: true, state: "done" });
    // Opened again, it needs to be shown again.
    await alexAgent.act("ask.answer", { ask: id, answer: "reopen" });
    expect((await take()).ask.parts.map((p: any) => p.state)).toEqual(["missing", "missing"]);
  });

  it("keeps the parts another agent already showed", async () => {
    const { send, take, alexAgent } = await desk();
    const id = await send(TWO), got = await take();
    await alexAgent.act("ask.report", { ask: id, runner: "mac-1", version: got.version, text: "Friends has it", evidence: [friends] });
    wait(ASK_LEASE_MS + 1);
    expect((await take("mac-2")).ask.parts.map((p: any) => p.state)).toEqual(["missing", "shown"]);
  });

  it("never answers by itself, not even when the assignment is done", async () => {
    const { send, add, alexAgent, take, sweep, row } = await desk();
    const item = await add("Rename the label"), id = await send(PLAIN, { item });
    await alexAgent.act("item.start", { id: item }); await alexAgent.act("item.done", { id: item, summary: "Renamed" });
    wait(3 * HOUR); await sweep();
    expect((await row(id)).state).toBe("open");
    expect((await take()).ask.about).toMatchObject({ id: item, state: "done", done: { kind: "said" } });
  });
});

describe("who may see and do what", () => {
  it("keeps other organizations and other people out", async () => {
    const { t, send, queue, samAgent, alexAgent, take } = await desk();
    const id = await send(PLAIN), beta = await agent(t, "alex-demo", "claude", "beta-org");
    expect(await queue(beta)).toEqual([]); expect(await queue(samAgent)).toEqual([]);
    for (const h of [beta, samAgent]) {
      expect((await take("x", undefined, h)).id).toBeNull();
      expect(await take("x", id, h)).toMatchObject({ ok: false, status: 404 });
      for (const [op, args] of [["ask.report", { version: 1, text: "x" }], ["ask.handoff", { version: 1, why: "pause", text: "x" }], ["ask.told", { event: "x" }]] as const) expect(await h.act(op, { ask: id, runner: "x", ...args })).toMatchObject({ ok: false, status: 404 });
      expect(await h.act("ask.clear", { ask: id })).toMatchObject({ ok: false, status: 404 });
    }
    // Being in the organization is not enough for a claim of someone else.
    const got = await take("mac-1");
    expect(await samAgent.act("ask.report", { ask: id, runner: "mac-1", version: got.version, text: "x" })).toMatchObject({ ok: false, status: 404 });
    expect(await alexAgent.act("ask.report", { ask: id, runner: "mac-1", version: got.version, text: "On it" })).toMatchObject({ ok: true });
  });

  it("leaves a question about a closed assignment to the person, without naming the assignment", async () => {
    const { t, add, send, take, queue } = await desk();
    const item = await add("Secret margins plan"), id = await send(PLAIN, { item });
    await t.run((ctx) => ctx.db.insert("repo_access", { tenant: "acme", repo: "reader-app", login: "alex-demo", level: "none", checkedAt: now }));
    expect(await take()).toMatchObject({ id: null, forPerson: [id] });
    const [q] = await queue();
    expect(q).toMatchObject({ state: "person", why: ["closed"] }); expect(JSON.stringify(q)).not.toContain("margins plan"); expect(JSON.stringify(q)).not.toContain(item);
  });

  it("gives the questions asked before about the same assignment, but not those between others", async () => {
    const { add, send, take, alexAgent, samAgent } = await desk();
    const item = await add("Rename the label"), one = await send("Which screen has the old label?", { item });
    await alexAgent.act("ask.answer", { ask: one, answer: "Settings, second row" });
    await send("Is it translated already?", { item, to: "jordan-demo" }, samAgent);
    await send(PLAIN, { item });
    expect((await take()).ask.earlier).toMatchObject([{ id: one, reply: "Settings, second row" }]);
  });

  it("keeps the longest question whole for whoever takes it, and in the older view says it is taken", async () => {
    const { t, send, take } = await desk();
    const text = `Rename the label.${" Keep the margin.".repeat(115)} End.`;
    expect(text.length).toBeGreaterThan(MAX_ASK_LENGTH - 50);
    const id = await send(text);
    expect((await take()).ask.text).toBe(text);
    const { headers } = await createAuthedUser(t, "alex-demo", "cli", "acme");
    expect((await (await t.fetch("/api/look?me=1&format=json", { headers })).json()).asksForYou).toMatchObject([{ askId: id, held: true, text }]);
  });
});
