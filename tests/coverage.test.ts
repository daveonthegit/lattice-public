// A request that asks for several things is done when each of them was shown,
// in the place it was asked for. Names and work here are made up.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { api, internal } from "../convex/_generated/api";
import { MAX_ASK_LENGTH, MAX_DESCRIPTION } from "../convex/lib/constants";
import { partsOf } from "../convex/lib/coverage";
import { hmacSha256Hex } from "../convex/lib/github";
import { renderLookText } from "../convex/lib/lookRenderer";
import { briefly } from "../convex/lib/ops/brief";
import { createAuthedUser } from "./helpers";
import { team } from "./team";

const TWO = "- Shelf: the add button stays in reach while scrolling\n- Friends: the add button moves into the tab bar";
const shelf = { part: 1, where: "Shelf", shows: "The add button stays above the tab bar at the end of the list" };
const friends = { part: 2, where: "Friends", shows: "The tab bar has the add button" };

describe("what a brief asks for", () => {
  const list = (brief?: string, title = "Keep add in reach") => partsOf(title, brief).map((p) => (p.where ? [p.where, p.text] : p.text));

  it("leaves one thing as one thing", () => {
    for (const brief of [undefined, "", "The button stays in reach.\nIt never covers the last row.", "- Only this", "Steps:\n1. Open the shelf\n2. Scroll\n\nExpected: the button stays"]) expect(list(brief)).toEqual([]);
  });

  it("reads lists, details under an entry, headings and named screens", () => {
    expect(list(TWO)).toEqual([["Shelf", "Shelf: the add button stays in reach while scrolling"], ["Friends", "Friends: the add button moves into the tab bar"]]);
    expect(list("1. Saves the page\n   also when offline\n   - and says so\n2. [ ] Opens it again")).toEqual(["Saves the page also when offline and says so", "Opens it again"]);
    // The same words under two headings are two things.
    expect(list("Shelf:\n- add stays in reach\n\n## Friends\n- add stays in reach")).toEqual(["Shelf — add stays in reach", "Friends — add stays in reach"]);
    expect(list("Steps:\n- open it\n- scroll\nScreens: Shelf, Friends")).toEqual([["Shelf", "Keep add in reach"], ["Friends", "Keep add in reach"]]);
    expect(list("ID: 7 | Screen: Shelf\nExpected: it stays")).toEqual([["Shelf", "Keep add in reach"]]);
    expect(list("Screen: Shelf\n- add stays\nScreen: Friends\n- add moves")).toEqual([["Shelf", "add stays"], ["Friends", "add moves"]]);
    expect(list("Screens: Shelf, Friends\n- add stays")).toHaveLength(2);
  });
});

describe("closing a request with several parts", () => {
  async function two(brief = TWO) {
    const x = await team(), id = await x.add("Keep add in reach", { brief });
    const started = await x.alexAgent.act("item.start", { id });
    const done = (evidence?: unknown[]) => x.alexAgent.act("item.done", { id, summary: "Add is in the tab bar", ...(evidence ? { evidence } : {}) });
    const state = async () => (await x.alexAgent.read("item.show", { id })).item.state;
    return { ...x, id, started, done, state };
  }

  it("does not take a shared control seen on one screen as proof of the other", async () => {
    const { started, done, state, alexAgent, id } = await two();
    expect(started.parts.map((p: any) => [p.n, p.where, p.state])).toEqual([[1, "Shelf", "missing"], [2, "Friends", "missing"]]);
    expect(await done()).toMatchObject({ ok: false, error: "parts_unresolved" });
    // The button was looked at on Friends only, and offered for both parts.
    const no = await done([{ ...shelf, where: "Friends" }, friends]);
    expect(no).toMatchObject({ ok: false, error: "parts_unresolved", parts: [{ state: "wrong_place" }, { state: "shown" }] });
    expect(no.unresolved).toEqual(["Part 1 on Shelf (“Shelf: the add button stays in reach while scrolling”) was shown on “Friends”, which is not where it was asked for."]);
    expect(await state()).toBe("in_progress");
    // One part shown is not the whole.
    expect((await alexAgent.act("item.report", { id, text: "Friends has it", evidence: [friends] })).say).toBe("Reported. 1 of 2 parts still needs evidence.");
    expect((await done()).unresolved).toEqual([expect.stringMatching(/^Part 1 on Shelf .* has no evidence\.$/)]);
    expect(await done([shelf])).toMatchObject({ ok: true, proof: "said" });
    expect(await state()).toBe("done");
  });

  it("keeps partial and ambiguous evidence unresolved", async () => {
    const { done } = await two();
    expect((await done([{ ...shelf, left: "covers the last row" }, friends])).parts[0].state).toBe("partial");
    expect((await done([{ ...shelf, where: "Shelf and Friends" }, friends])).parts[0].state).toBe("unclear");
    const plain = await two("- the add button stays in reach on the shelf\n- the last row is never covered");
    expect((await plain.done([{ part: 1, where: "Friends", shows: "It stays" }, { part: 2, where: "last row", shows: "It is free" }])).parts.map((p: any) => p.state)).toEqual(["unclear", "shown"]);
    expect(await plain.done([{ part: 1, where: "Shelf", shows: "It stays" }, { part: 2, where: "last row", shows: "It is free" }])).toMatchObject({ ok: true });
  });

  it("refuses evidence it cannot place", async () => {
    const { done, alexAgent, add } = await two();
    for (const e of [{ ...shelf, part: 3 }, { part: 1, where: "Shelf" }, { part: 1, where: "–", shows: "It" }, { ...shelf, sure: "yes" }, { ...shelf, shows: 4 }, { ...shelf, shows: "x".repeat(281) }]) expect(await done([e])).toMatchObject({ ok: false, error: "bad_evidence" });
    const one = await add("Make the button blue");
    await alexAgent.act("item.start", { id: one });
    expect(await alexAgent.act("item.report", { id: one, text: "Blue", evidence: [shelf] })).toMatchObject({ ok: false, error: "bad_evidence" });
  });

  it("forgets evidence for words that changed, and all of it when opened again", async () => {
    const { done, alexAgent, id } = await two();
    await alexAgent.act("item.report", { id, text: "Both", evidence: [shelf, friends] });
    await alexAgent.act("item.edit", { id, brief: TWO.replace("while scrolling", "with the keyboard open") });
    expect((await done()).parts.map((p: any) => p.state)).toEqual(["missing", "shown"]);
    expect(await done([shelf])).toMatchObject({ ok: true });
    await alexAgent.act("item.reopen", { id, why: "It moved again" }); await alexAgent.act("item.start", { id });
    expect((await done()).unresolved).toHaveLength(2);
  });

  it("waits for open questions, and shows the ones the reader is part of", async () => {
    const { done, jordanAgent, alexAgent, samAgent, id } = await two();
    const ask = (await jordanAgent.act("ask.send", { to: "alex-demo", text: "Also when the list is empty?", item: id })).id;
    expect((await alexAgent.read("item.context", { id })).followUps).toMatchObject([{ id: ask, state: "open", text: "Also when the list is empty?" }]);
    expect((await samAgent.read("item.show", { id })).followUps).toBeUndefined();
    expect((await done([shelf, friends])).unresolved).toEqual([`Question ${ask} about it is still open.`]);
    await alexAgent.act("ask.answer", { ask, answer: "Yes, then too" });
    expect(await done([shelf, friends])).toMatchObject({ ok: true });
  });

  it("lets a person close it on their own judgement, and says what was left", async () => {
    const { alex, id } = await two();
    const r = await alex.act("item.done", { id, summary: "Good enough" });
    expect(r).toMatchObject({ ok: true, unresolved: [expect.stringContaining("Part 1 on Shelf"), expect.any(String)] }); expect(r.say).toContain("You closed it with 2 points unresolved.");
  });

  it("asks the same of the older update and of a synced file", async () => {
    const { t, alexAgent, id, state } = await two();
    const { headers } = await createAuthedUser(t, "alex-demo", "claude", "acme");
    const post = async (path: string, body: unknown) => { const r = await t.fetch(path, { method: "POST", headers, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
    const change = (more = {}) => post("/api/projects/items/change", { itemId: id, state: "done", ...more });
    expect(await change({ completedSummary: "Done" })).toMatchObject({ status: 409, body: { error: "parts_unresolved", unresolved: [expect.any(String), expect.any(String)] } });
    const file = { schemaVersion: "lattice-project/1", project: { projectId: "reader", name: "Reader" }, items: [{ itemId: id, title: "Keep add in reach", state: "done" }] };
    for (const dryRun of [true, false]) expect(await post("/api/projects/sync", { ...file, dryRun })).toMatchObject({ status: 200, body: { heldOpen: [id] } });
    expect(await state()).toBe("in_progress");
    await alexAgent.act("item.report", { id, text: "Both", evidence: [shelf, friends] });
    expect((await change()).status).toBe(200);
    expect(await state()).toBe("done");
    // Opened again the older way, it needs evidence again.
    await post("/api/projects/items/change", { itemId: id, state: "in_progress" });
    expect((await change()).body.unresolved).toHaveLength(2);
  });
});

describe("a merge", () => {
  beforeEach(() => { process.env.LATTICE_GITHUB_WEBHOOK_SECRET = "whsec_test"; });
  afterEach(() => { delete process.env.LATTICE_GITHUB_WEBHOOK_SECRET; });

  async function merge(brief: string | undefined, evidence?: unknown[]) {
    const x = await team(), id = await x.add("Keep add in reach", brief ? { brief } : {}), sha = "a".repeat(40);
    await x.alexAgent.act("item.start", { id, branch: "feat/add" });
    if (evidence) await x.alexAgent.act("item.report", { id, text: "Works", evidence });
    const pr = async (action: string, merged = false) => {
      const body = JSON.stringify({ repository: { name: "reader-app", default_branch: "main", owner: { login: "acme" } }, action, pull_request: { number: 7, html_url: "https://github.com/acme/reader-app/pull/7", title: "Shared tab bar action", merged, merge_commit_sha: merged ? sha : null, user: { login: "alex-demo" }, head: { ref: "feat/add", sha } } });
      await x.t.fetch("/github/webhook", { method: "POST", headers: { "x-github-event": "pull_request", "x-hub-signature-256": `sha256=${await hmacSha256Hex("whsec_test", body)}` }, body });
    };
    await pr("opened");
    return { ...x, id, pr, show: async () => (await x.alexAgent.read("item.show", { id })).item };
  }

  it("does not finish a request whose parts were not all shown", async () => {
    const { pr, show, alexAgent, alex, id } = await merge(TWO, [friends]);
    expect((await alexAgent.act("item.done", { id, summary: "Moved" })).say).toContain("once every part has evidence. Part 1 on Shelf");
    await pr("closed", true); await pr("closed", true);
    expect(await show()).toMatchObject({ state: "in_progress", progress: { text: "reader-app#7 merged; 1 of 2 parts unresolved" } });
    expect((await alex.read("inbox.list")).notices.filter((n: any) => n.kind === "unresolved")).toHaveLength(1);
    expect(await alexAgent.act("item.done", { id, summary: "Both", evidence: [shelf] })).toMatchObject({ ok: true, proof: "merged" });
  });

  it("still finishes one thing by itself, and several that were all shown", async () => {
    for (const [brief, evidence] of [[undefined], ["The button stays in reach."], [TWO, [shelf, friends]]] as const) {
      const x = await merge(brief, evidence && [...evidence]);
      await x.pr("closed", true);
      expect(await x.show()).toMatchObject({ state: "done", proof: { kind: "merged" } });
    }
  });
});

describe("text that does not fit", () => {
  it("keeps one thing simple: no evidence, no new words", async () => {
    const { add, alexAgent } = await team();
    const id = await add("Make the button blue");
    const started = await alexAgent.act("item.start", { id });
    for (const k of ["parts", "unresolved", "followUps", "evidenceNeeded"]) expect(started[k]).toBeUndefined();
    expect((await alexAgent.act("item.report", { id, text: "Blue" })).say).toBe("Reported.");
    expect((await alexAgent.act("item.done", { id, summary: "Blue" })).say).toBe("“Make the button blue” is done. Nothing merged was found, so it shows as reported, not proved.");
    const prose = await add("Make the text larger", { brief: "Larger on every page." });
    await alexAgent.act("item.start", { id: prose });
    expect((await alexAgent.act("item.done", { id: prose, summary: "Larger" })).say).toContain("nothing was checked one by one");
  });

  it("does not close a request that was cut when it was saved", async () => {
    const { t, add, alexAgent } = await team();
    const { headers } = await createAuthedUser(t, "alex-demo", "claude", "acme");
    const id = await add("Long request");
    await t.fetch("/api/projects/items/change", { method: "POST", headers, body: JSON.stringify({ itemId: id, description: `${"word ".repeat(MAX_DESCRIPTION / 5)}and also on Friends` }) });
    await alexAgent.act("item.start", { id });
    expect(await alexAgent.act("item.done", { id, summary: "Done" })).toMatchObject({ ok: false, error: "parts_unresolved", unresolved: [expect.stringContaining("was cut when it was saved")] });
    // Folding two long ones together must not lose the end without a word either.
    const [a, b] = [await add("One", { brief: "a".repeat(3000) }), await add("Two", { brief: "b".repeat(3000) })];
    await alexAgent.act("item.merge", { id: b, into: a }); await alexAgent.act("item.start", { id: a });
    expect(await alexAgent.act("item.done", { id: a, summary: "Done" })).toMatchObject({ ok: false, error: "parts_unresolved" });
  });

  it("says in the short answer that text was cut, and lists every part", async () => {
    const { add, alexAgent } = await team();
    const id = await add("Keep add in reach", { brief: `${"Why this matters. ".repeat(40)}\n${TWO}` });
    const lines = briefly("item.show", (await alexAgent.read("item.show", { id })) as never)!.lines;
    expect(lines.find((l) => l.startsWith("done means"))).toMatch(new RegExp(`… \\[cut; read all of it first: lattice item show ${id} --json\\]$`));
    expect(lines.filter((l) => l.startsWith("part "))).toEqual(["part 1, no evidence yet, on Shelf: Shelf: the add button stays in reach while scrolling", "part 2, no evidence yet, on Friends: Friends: the add button moves into the tab bar"]);
  });

  it("keeps a long question whole, refuses one it cannot keep, and marks a cut line", async () => {
    const { t, alex, jordanAgent } = await team();
    const { headers } = await createAuthedUser(t, "alex-demo", "claude", "acme");
    const text = `${"Shelf needs the add button. ".repeat(12)}Friends too.`;
    const post = (body: unknown) => t.fetch("/api/asks", { method: "POST", headers, body: JSON.stringify(body) });
    expect((await (await post({ to: "jordan-demo", text })).json()).ask.text).toBe(text);
    expect((await post({ to: "jordan-demo", text: "x".repeat(MAX_ASK_LENGTH + 1) })).status).toBe(400);
    expect(await t.mutation(api.web.createAsk, { session: alex.session, to: "jordan-demo", text: "x".repeat(MAX_ASK_LENGTH + 1) })).toMatchObject({ ok: false, error: "text_too_long" });
    expect(await t.mutation(api.web.createAsk, { session: alex.session, to: "jordan-demo", text: `a${"\n".repeat(MAX_ASK_LENGTH)}b` })).toMatchObject({ ok: false, error: "text_too_long" });
    expect((await jordanAgent.read("ask.list")).asks[0].text).toBe(text);
    const look = async () => renderLookText(await t.query(internal.look.getLook, { viewerActor: "jordan-demo/codex", viewerLogin: "jordan-demo", tenant: "acme" }));
    expect(await look()).toContain("… is cut, read all first: lattice ask list --json");
  });
});
