import { describe, expect, it } from "vitest";
import { briefly } from "../convex/lib/ops/brief";
import { personal, plainlyDiffers } from "../convex/lib/shared";
import { agent, person, team, type Hand } from "./team";

type T = Awaited<ReturnType<typeof team>>["t"];
const access = (t: T, repo: string, login: string, level: string | null, tenant = "acme") => t.run(async (ctx) => {
  for (const r of await ctx.db.query("repo_access").collect()) if (r.login === login && r.repo === repo && r.tenant === tenant) await ctx.db.delete(r._id);
  if (level) await ctx.db.insert("repo_access", { tenant, repo, login, level, checkedAt: Date.now() } as any);
});
const connect = (t: T, repo: string, tenant = "acme") => t.run((ctx) => ctx.db.insert("vault_sources", { tenant, repo, owner: "example-org", what: "code", state: "ready", claim: 0, pages: 1, held: 0, areas: [], connectedBy: "alex-demo", connectedAt: Date.now(), syncedAt: Date.now() } as any));
const page = (t: T, repo: string, path: string, more: Record<string, unknown> = {}) => t.run((ctx) => ctx.db.insert("vault_pages", { tenant: "acme", pageId: `${repo}:${path}`, repo, path, title: path, kind: "guide", lead: "How it works.", sha: "s1", changedAt: Date.now(), status: "verified", names: [], conflicts: [], codePaths: [], cites: [], citeRepos: [], held: 0, minutes: 1, roles: [], ...more } as any));
const stored = (t: T) => t.run(async (ctx) => JSON.stringify(await Promise.all((["facts", "talks", "talk_lines", "events", "notices", "op_receipts", "approvals"] as const).map((x) => ctx.db.query(x).collect()))));
const known = async (h: Hand, a: Record<string, unknown> = {}) => { const r = await h.read("fact.list", a); return { r, texts: [...r.facts, ...r.disputes.flatMap((d: any) => d.facts)].map((f: any) => f.text).sort() as string[] }; };
const LIMIT = { about: "Articles kept on a tablet", project: "reader" };

describe("a fact the team shares", () => {
  it("names who shared it and where it comes from, and reads the same to people and agents", async () => {
    const { t, alex, jordan, alexAgent, jordanAgent } = await team();
    await connect(t, "reader-app"); for (const l of ["alex-demo", "jordan-demo"]) await access(t, "reader-app", l, "write");
    await page(t, "reader-app", "docs/tablet.md");
    const r = await alexAgent.act("fact.share", { ...LIMIT, text: "A tablet keeps the last 200 articles.", pages: ["reader-app:docs/tablet.md"], links: ["https://example.com/spec?token=abc#limits"] });
    expect(r).toMatchObject({ ok: true, state: "shared" });
    for (const h of [alex, jordan, jordanAgent]) {
      const f = (await h.read("fact.list", { project: "reader" })).facts[0];
      expect(f).toMatchObject({ text: "A tablet keeps the last 200 articles.", by: "alex-demo/claude", scope: "project", standing: "source", mine: h.login === "alex-demo" });
      expect(f.sources.map((s: any) => s.id)).toEqual(["reader-app:docs/tablet.md", "https://example.com/spec#limits"]);
    }
    // What follows a question mark may be a key, and is stored nowhere.
    expect(await stored(t)).not.toContain("token=abc");
    expect((await jordan.read("project.open", { project: "reader" })).facts).toMatchObject({ total: 1, disputed: 0, top: [{ id: r.id }] });
    expect((await jordan.act("know.ask", { text: "How many articles does a tablet keep?" })).facts).toMatchObject([{ id: r.id }]);
  });

  it("holds for every project when it names none, and only for its own when it names one", async () => {
    const { alex, jordan } = await team();
    await alex.act("project.add", { id: "pay", name: "Payments", goal: "Paying takes one step" });
    await alex.act("fact.share", { text: "Releases go out on Tuesdays.", about: "Releases" });
    await alex.act("fact.share", { text: "A tablet keeps 200 articles.", ...LIMIT });
    expect((await known(jordan, { project: "pay" })).texts).toEqual(["Releases go out on Tuesdays."]);
    expect((await known(jordan, { project: "reader" })).texts).toHaveLength(2);
    expect((await known(jordan, { scope: "org" })).texts).toEqual(["Releases go out on Tuesdays."]);
    expect((await known(jordan, { q: "tuesdays" })).texts).toEqual(["Releases go out on Tuesdays."]);
  });

  it("adds a voice when someone says the same again, never a second fact", async () => {
    const { alexAgent, jordanAgent, jordan } = await team();
    const a = await alexAgent.act("fact.share", { ...LIMIT, text: "A tablet keeps 200 articles." });
    const b = await jordanAgent.act("fact.share", { ...LIMIT, text: "a tablet keeps 200 articles" });
    expect(b).toMatchObject({ id: a.id, again: true });
    const { r } = await known(jordan);
    expect(r.facts).toHaveLength(1); expect(r.facts[0].also).toEqual(["jordan-demo/codex"]);
  });

  it("says when what it rests on has changed, and counts again once a person checked it", async () => {
    const { t, alexAgent, jordan } = await team();
    await connect(t, "reader-app"); for (const l of ["alex-demo", "jordan-demo"]) await access(t, "reader-app", l, "read");
    await page(t, "reader-app", "docs/tablet.md");
    const { id } = await alexAgent.act("fact.share", { ...LIMIT, text: "A tablet keeps 200 articles.", pages: ["reader-app:docs/tablet.md"] });
    await t.run(async (ctx) => { const p = (await ctx.db.query("vault_pages").collect())[0]!; await ctx.db.patch(p._id, { sha: "s2" }); });
    expect((await known(jordan, { check: true })).r).toMatchObject({ counts: { check: 1 }, facts: [{ id, standing: "stale", why: "“docs/tablet.md” changed since." }] });
    expect(await jordan.act("fact.check", { fact: id })).toMatchObject({ ok: true });
    expect((await jordan.read("fact.show", { fact: id })).fact).toMatchObject({ standing: "checked", checkedBy: "jordan-demo" });
    await jordan.act("fact.doubt", { fact: id, why: "The new tablet has more room." });
    expect((await jordan.read("fact.show", { fact: id })).fact).toMatchObject({ standing: "doubted", why: "The new tablet has more room." });
  });

  it("stops counting as true after its date", async () => {
    const { alex } = await team();
    await alex.act("fact.share", { text: "The old address still works.", about: "Sync address", until: "2020-01-31" });
    expect((await known(alex)).r.facts[0]).toMatchObject({ standing: "stale" });
    expect(await alex.act("fact.share", { text: "It works.", about: "Sync", until: "soon" })).toMatchObject({ error: "bad_argument" });
  });
});

describe("what is not for everyone", () => {
  it("waits for its person when an agent is unsure or it looks personal, and nobody else can tell it is there", async () => {
    const { alex, jordan, alexAgent, jordanAgent } = await team();
    const unsure = await alexAgent.act("fact.share", { ...LIMIT, text: "The launch may move to spring.", unsure: "Alex said it in passing" });
    const looks = await alexAgent.act("fact.share", { text: "Sam is on sick leave until May.", about: "Who is here" });
    expect([unsure.state, looks.state]).toEqual(["held", "held"]);
    for (const h of [jordan, jordanAgent]) {
      expect((await known(h)).r).toMatchObject({ facts: [], disputes: [], counts: { all: 0, check: 0 }, total: 0 });
      expect((await h.read("project.open", { project: "reader" })).facts).toMatchObject({ total: 0, top: [] });
      expect((await h.read("inbox.list")).held).toEqual([]);
      // Exactly the answer for a fact that never was.
      for (const id of [unsure.id, "f-none"]) for (const r of [await h.read("fact.show", { fact: id }), await h.act("fact.keep", { fact: id, answer: "private" }), await h.act("fact.doubt", { fact: id, why: "Hm" })]) expect(r).toEqual({ ok: false, status: 404, error: "not_found", say: `There is no fact ${id}.` });
    }
    expect((await alex.read("inbox.list")).held.map((f: any) => f.id).sort()).toEqual([looks.id, unsure.id].sort());
    expect(await alexAgent.act("fact.keep", { fact: unsure.id, answer: "share" })).toMatchObject({ ok: false, error: "person_only" });
    expect(await alexAgent.act("fact.share", { ...LIMIT, text: "The launch may move to spring." })).toMatchObject({ again: true, state: "held" });
    expect(await alexAgent.act("fact.share", { text: "Sam is on sick leave until May.", about: "Who is here", sure: true })).toMatchObject({ ok: false, error: "person_only" });
    expect(await alex.act("fact.keep", { fact: looks.id, answer: "private" })).toMatchObject({ state: "private" });
    expect(await alexAgent.act("fact.share", { text: "Sam is on sick leave until May.", about: "Who is here" })).toMatchObject({ state: "private" });
    expect(await alex.act("fact.keep", { fact: unsure.id, answer: "share", text: "The launch date is open." })).toMatchObject({ state: "shared" });
    expect((await known(jordan)).texts).toEqual(["The launch date is open."]);
  });

  it("never puts the words of a held fact into the record, a notice or an agent’s own receipt", async () => {
    const { t, alexAgent } = await team();
    await alexAgent.act("fact.share", { ...LIMIT, text: "The launch may move to spring.", unsure: "Said in passing" }, { key: "k1" });
    const kept = await t.run(async (ctx) => JSON.stringify([await ctx.db.query("events").collect(), await ctx.db.query("notices").collect(), await ctx.db.query("op_receipts").collect()]));
    expect(kept).not.toContain("spring");
  });

  it("refuses a secret outright, and keeps nothing of it", async () => {
    const { t, alex, alexAgent } = await team(), secret = "ghp_" + "a1B2c3D4e5F6g7H8i9J0k1L2", { id } = await alex.act("talk.start", { project: "reader", text: "How do we sign in?" });
    expect(await alexAgent.act("fact.share", { ...LIMIT, text: `Use ${secret} to sign in.` })).toMatchObject({ ok: false, error: "looks_secret" });
    expect(await alexAgent.act("talk.say", { talk: id, text: `Use ${secret}` })).toMatchObject({ ok: false, error: "looks_secret" });
    expect(await alexAgent.act("talk.start", { project: "reader", text: "Hi", title: secret })).toMatchObject({ ok: false, error: "looks_secret" });
    expect(await stored(t)).not.toContain(secret);
  });

  it("keeps an agent from repeating something personal in a conversation, and lets its person choose", async () => {
    const { t, alex, alexAgent } = await team(), { id } = await alex.act("talk.start", { project: "reader", text: "Who takes the release?" });
    expect(await alexAgent.act("talk.say", { talk: id, text: "Sam is on sick leave." })).toMatchObject({ ok: false, error: "looks_private" });
    expect(await alexAgent.act("talk.say", { talk: id, text: "Sam is on sick leave.", sure: true })).toMatchObject({ ok: false, error: "person_only" });
    expect(await stored(t)).not.toContain("sick leave");
    expect(await alex.act("talk.say", { talk: id, text: "Write to alex@example.com" })).toMatchObject({ ok: false, error: "looks_private" });
    expect(await alex.act("talk.say", { talk: id, text: "Write to alex@example.com", sure: true })).toMatchObject({ ok: true });
  });

  it("leaves ordinary work sentences alone", () => {
    for (const s of ["Release 0.8.4 went out on 2030-01-31.", "Port 443 serves 10.0.0.0/8.", "Health checks run every 5 minutes.", "The job is fired by a timer.", "Pay is a separate project."]) expect([s, personal(s) ?? null]).toEqual([s, null]);
  });

  it("shows a fact only to those who may open every source, and stops with their access", async () => {
    const { t, alex, jordan } = await team();
    await connect(t, "reader-app"); for (const l of ["alex-demo", "jordan-demo"]) await access(t, "reader-app", l, "read");
    await page(t, "reader-app", "docs/tablet.md");
    const { id } = await alex.act("fact.share", { ...LIMIT, text: "A tablet keeps 200 articles.", pages: ["reader-app:docs/tablet.md"] });
    expect((await known(jordan)).texts).toHaveLength(1);
    await access(t, "reader-app", "jordan-demo", "none");
    expect((await known(jordan)).r).toMatchObject({ facts: [], counts: { all: 0 } });
    expect(await jordan.read("fact.show", { fact: id })).toMatchObject({ status: 404 });
    // Unknown is closed too: nobody asked GitHub about this person yet.
    await access(t, "reader-app", "jordan-demo", null);
    expect((await known(jordan)).texts).toEqual([]);
    expect((await jordan.act("fact.share", { ...LIMIT, text: "It keeps 300 articles.", pages: ["reader-app:docs/tablet.md"] }))).toMatchObject({ status: 404 });
  });

  it("does not hint at another answer that the reader may not open", async () => {
    const { t, alex, jordan } = await team();
    await connect(t, "vault-app"); await access(t, "vault-app", "alex-demo", "read"); await access(t, "vault-app", "jordan-demo", "none");
    await alex.act("fact.share", { ...LIMIT, text: "A tablet keeps 200 articles." });
    const closed = await alex.act("fact.share", { ...LIMIT, text: "A tablet keeps 500 articles.", repo: "vault-app" });
    expect(closed.disagrees).toHaveLength(1);
    expect((await known(alex)).r.disputes).toHaveLength(1);
    const { r } = await known(jordan);
    expect(r).toMatchObject({ disputes: [], counts: { all: 1, check: 0 }, facts: [{ standing: "said" }] });
    expect(JSON.stringify(r)).not.toContain(closed.id);
    expect(await jordan.act("fact.settle", { fact: r.facts[0].id })).toMatchObject({ ok: false, error: "no_dispute" });
  });

  it("never crosses into another organization", async () => {
    const { t, alex } = await team(), other = await person(t, "casey-demo", "example-org"), theirs = await agent(t, "casey-demo", "claude", "example-org");
    const { id } = await alex.act("fact.share", { text: "Releases go out on Tuesdays.", about: "Releases" }), talk = (await alex.act("talk.start", { project: "reader", text: "When is the next release?" })).id;
    for (const h of [other, theirs]) {
      expect((await known(h)).texts).toEqual([]);
      expect(await h.read("fact.show", { fact: id })).toMatchObject({ status: 404 });
      expect((await h.read("talk.list")).talks).toEqual([]);
      expect(await h.read("talk.show", { talk })).toMatchObject({ status: 404 });
      for (const [op, a] of [["talk.say", { talk, text: "Hi" }], ["talk.work", { talk }], ["talk.close", { talk }], ["fact.doubt", { fact: id, why: "No" }], ["fact.share", { text: "On Fridays.", about: "Releases", against: [id] }]] as const) expect([op, (await h.act(op, a)).status]).toEqual([op, 404]);
    }
    expect((await alex.read("fact.list")).facts).toHaveLength(1);
  });
});

describe("two answers about one thing", () => {
  const two = async () => {
    const s = await team();
    const a = await s.alexAgent.act("fact.share", { ...LIMIT, text: "A tablet keeps the last 200 articles." }), b = await s.jordan.act("fact.share", { ...LIMIT, text: "A tablet keeps the last 500 articles." });
    return { ...s, a: a.id as string, b: b.id as string, said: b };
  };

  it("keeps both, says which to act on and why, and tells whoever shared the first", async () => {
    const { alex, jordanAgent, a, b, said } = await two();
    expect(said.disagrees).toMatchObject([{ id: a, by: "alex-demo" }]);
    const { r } = await known(jordanAgent, { project: "reader" });
    expect(r.facts).toEqual([]);
    expect(r.disputes).toMatchObject([{ because: "A person said it.", facts: [{ id: b, standing: "disputed" }, { id: a, standing: "disputed" }] }]);
    const short = briefly("fact.list", r as any)!.lines;
    expect(short[0]).toContain("use this one until it is settled"); expect(short[1]).toContain("do not act on this one");
    expect((await alex.act("know.ask", { text: "Does a tablet keep the last 200 articles?" })).facts.map((f: any) => f.id)).toEqual([b, a]);
    expect((await alex.read("inbox.list")).notices).toMatchObject([{ kind: "dispute" }]);
  });

  it("is settled by a person at once; the other answer stays in the history and can come back", async () => {
    const { alex, jordan, a, b } = await two(), done = await alex.act("fact.settle", { fact: a });
    expect((await known(jordan)).texts).toEqual(["A tablet keeps the last 200 articles."]);
    expect(await jordan.read("fact.show", { fact: a })).toMatchObject({ fact: { standing: "checked", checkedBy: "alex-demo" }, past: [{ id: b, standing: "replaced", by: "jordan-demo/web" }] });
    expect(await jordan.act("fact.settle", { fact: b })).toMatchObject({ ok: false });
    expect(await alex.act(done.undo.op, done.undo.args)).toMatchObject({ ok: true });
    expect((await known(jordan)).r.disputes).toHaveLength(1);
  });

  it("is settled by an agent with its reason, and everyone concerned hears of it and can reverse it", async () => {
    const { t, alex, jordan, samAgent, a, b } = await two(), sam = await person(t, "sam"), news = async (h: Hand) => ((await h.read("inbox.list")).notices as any[]).filter((n) => n.kind === "settled" && !n.read).map((n) => n.text);
    expect(await samAgent.act("fact.settle", { fact: b })).toMatchObject({ ok: false, error: "needs_why" }); expect((await known(alex)).r.disputes).toHaveLength(1);
    expect(await samAgent.act("fact.settle", { fact: b, why: "The release notes say 500" })).toMatchObject({ ok: true });
    expect((await known(alex)).r).toMatchObject({ disputes: [], facts: [{ id: b, standing: "vouched", says: "Checked by an agent", checkedBy: "sam/gemini", checkedWhy: "The release notes say 500" }] });
    // Its own person, and both whose answers it decided between.
    for (const h of [alex, jordan, sam]) expect(await news(h)).toEqual([expect.stringMatching(/sam’s gemini decided .*500 articles.*The release notes say 500.*open the question again/)]);
    expect(await jordan.act("fact.reopen", { fact: b, with: [a] })).toMatchObject({ ok: true });
    expect((await known(alex)).r.disputes).toHaveLength(1); expect((await alex.read("fact.show", { fact: b })).fact.checkedBy).toBeUndefined();
  });

  it("is opened again by an agent only where the person who settled it hears of it", async () => {
    const { alex, samAgent, a, b } = await two(); await alex.act("fact.settle", { fact: a });
    expect(await samAgent.act("fact.reopen", { fact: a, with: [b] })).toMatchObject({ ok: true });
    expect((await alex.read("inbox.list")).notices[0].text).toMatch(/sam’s gemini opened the question about .* again/);
  });

  it("can hold both, and then no longer counts as a disagreement", async () => {
    const { alex, jordan, a } = await two();
    await alex.act("fact.settle", { fact: a, how: "all" });
    expect((await known(jordan)).r).toMatchObject({ disputes: [], counts: { all: 2, check: 0 } });
  });

  it("brings back what an answer had replaced when that answer is withdrawn", async () => {
    const { alex, jordan, a, b } = await two();
    await jordan.act("fact.settle", { fact: b });
    await jordan.act("fact.keep", { fact: b, answer: "forget" });
    expect((await known(alex)).r).toMatchObject({ disputes: [], facts: [{ id: a }] });
  });

  it("lets nobody replace what someone else shared through an agent", async () => {
    const { samAgent, alexAgent, a, b } = await two();
    expect(await samAgent.act("fact.share", { ...LIMIT, text: "It keeps 900 articles.", replaces: [a] })).toMatchObject({ ok: false, error: "not_yours" });
    // An older version of one’s own gives way without a revival of the one before it.
    const next = await alexAgent.act("fact.share", { ...LIMIT, text: "A tablet keeps the last 250 articles.", replaces: [a] });
    expect(next.disagrees).toMatchObject([{ id: b }]);
    expect((await known(alexAgent)).texts).toEqual(["A tablet keeps the last 250 articles.", "A tablet keeps the last 500 articles."]);
  });

  it("sees another number or a “not” as another answer, and nothing subtler", () => {
    const on = (text: string, about = "Sync") => ({ text, about });
    expect(plainlyDiffers(on("Sync runs every 5 minutes"), on("Sync runs every 15 minutes"))).toBe(true);
    expect(plainlyDiffers(on("The reader waits for the network"), on("The reader does not wait for the network"))).toBe(true);
    expect(plainlyDiffers(on("Sync runs every 5 minutes"), on("Sync runs every 15 minutes", "Backups"))).toBe(false);
    expect(plainlyDiffers(on("Sync runs every 5 minutes"), on("Two phones are merged by the furthest place"))).toBe(false);
  });
});

describe("a conversation that becomes work", () => {
  const begun = async (more: Record<string, unknown> = {}) => { const s = await team(); return { ...s, talk: (await s.alex.act("talk.start", { project: "reader", text: "Can we keep the margins after a restart?", ...more })).id as string }; };
  const plan = async (h: Hand) => (await h.read("project.plan", { project: "reader", limit: 100 })).items as any[];

  it("makes one assignment however many try at the same moment, and all of them get it", async () => {
    const { alex, alexAgent, jordanAgent, samAgent, talk } = await begun();
    const all = await Promise.all([alex, alexAgent, jordanAgent, samAgent].map((h) => h.act("talk.work", { talk, title: "Keep margins after a restart" })));
    expect(all.every((r) => r.ok)).toBe(true); expect(new Set(all.map((r) => r.id)).size).toBe(1);
    expect(all.filter((r) => !r.again)).toHaveLength(1);
    expect(await plan(alex)).toHaveLength(1);
    const { lines } = await alex.read("talk.show", { talk });
    expect(lines.filter((l: any) => l.kind === "work")).toHaveLength(1);
  });

  it("puts no question into the plan: whoever adds it says what will be there", async () => {
    const { alex, jordanAgent, talk } = await begun();
    expect(await jordanAgent.act("talk.work", { talk })).toMatchObject({ ok: false, error: "needs_title", choices: [`talk.work ${talk} "…"`] });
    expect(await plan(alex)).toEqual([]);
  });

  it("gives the work to one of two agents that pick it up together", async () => {
    const { jordan, alexAgent, jordanAgent, talk } = await begun(), { id } = await jordan.act("talk.work", { talk, title: "Keep margins after a restart" });
    const both = await Promise.all([alexAgent, jordanAgent].map((h) => h.act("item.start", { id })));
    expect(both.filter((r) => r.ok && !r.held)).toHaveLength(1);
    const view = (await jordan.read("talk.show", { talk })).talk;
    expect(view).toMatchObject({ state: "work", work: { id, state: "in_progress" } });
    expect(["alex-demo", "jordan-demo"]).toContain(view.work.owner);
  });

  it("joins work with the same name, and asks before it makes something close to what there is", async () => {
    const { alex, jordan, add, talk } = await begun();
    const id = await add("Keep margins after a restart");
    expect(await jordan.act("talk.work", { talk, title: "keep margins after a restart" })).toMatchObject({ ok: true, id, joined: true });
    const other = (await alex.act("talk.start", { project: "reader", text: "The page margins are lost when the phone restarts." })).id;
    const close = await jordan.act("talk.work", { talk: other, title: "Keep the margins after restart" });
    expect(close).toMatchObject({ ok: false, error: "looks_like", similar: [{ id }] });
    expect(await plan(alex)).toHaveLength(1);
    expect(await jordan.act("talk.work", { talk: other, join: id })).toMatchObject({ ok: true, id });
    // Two conversations, one assignment; the assignment names both.
    expect((await alex.read("item.show", { id })).talks.map((x: any) => x.id).sort()).toEqual([talk, other].sort());
  });

  it("shows the work as it stands now, through to done", async () => {
    const { alex, jordanAgent, talk } = await begun(), { id } = await jordanAgent.act("talk.work", { talk, title: "Keep margins after a restart" });
    const state = async () => { const x = (await alex.read("talk.show", { talk })).talk; return [x.state, x.work?.state, x.work?.owner ?? null]; };
    expect(await state()).toEqual(["work", "ready", null]);
    await jordanAgent.act("item.start", { id }); expect(await state()).toEqual(["work", "in_progress", "jordan-demo"]);
    await jordanAgent.act("item.done", { id, summary: "Margins are kept" });
    expect((await state())[0]).toBe("done");
    expect((await alex.read("talk.list", { project: "reader" })).talks).toEqual([]);
    expect((await alex.read("talk.list", { project: "reader", show: "closed" })).talks).toHaveLength(1);
  });

  it("can be taken apart, dropped and tracked again without a second copy in the plan", async () => {
    const { alex, jordan, talk } = await begun(), first = await jordan.act("talk.work", { talk, title: "Keep margins after a restart" });
    expect(await alex.act("talk.work", { talk, join: "w-other" })).toMatchObject({ ok: false, error: "has_work" });
    await alex.act("talk.apart", { talk });
    expect(await alex.act("talk.work", { talk, title: "Keep margins after a restart" })).toMatchObject({ ok: true, id: first.id, joined: true });
    await alex.act("item.drop", { id: first.id, why: "Not now" });
    expect((await alex.read("talk.show", { talk })).talk).toMatchObject({ state: "open" });
    const again = await alex.act("talk.work", { talk });
    expect(again.ok).toBe(true); expect(await plan(alex)).toHaveLength(1);
  });

  it("creates no question in the old list, and an agent that answers clears the wait", async () => {
    const { t, alex, jordan, jordanAgent, talk } = await begun({ to: "jordan-demo" });
    expect((await jordan.read("inbox.list")).talks).toMatchObject([{ id: talk, by: "alex-demo/web" }]);
    expect((await jordan.read("project.open", { project: "reader" })).needs).toMatchObject({ count: 1, talks: [{ id: talk }] });
    await jordanAgent.act("talk.say", { talk, text: "Yes, the size is kept the same way." });
    expect((await jordan.read("inbox.list")).talks).toEqual([]);
    expect(await t.run((ctx) => ctx.db.query("asks").collect())).toEqual([]);
    const { lines } = await alex.read("talk.show", { talk });
    expect(lines.map((l: any) => l.by)).toEqual(["jordan-demo/codex", "alex-demo/web"]);
  });

  it("keeps a conversation about closed work with those who may open it, everywhere", async () => {
    const { t, alex, jordan, jordanAgent } = await team();
    await connect(t, "vault-app"); await access(t, "vault-app", "alex-demo", "write"); await access(t, "vault-app", "jordan-demo", "none");
    const { id: item } = await alex.act("item.add", { project: "reader", title: "Rotate the store", repo: "vault-app" }), { id: talk } = await alex.act("talk.start", { project: "reader", text: "Rotating the store needs a plan.", item });
    for (const h of [jordan, jordanAgent]) {
      expect((await h.read("talk.list", { project: "reader" }))).toMatchObject({ talks: [], counts: { all: 0 } });
      expect(await h.read("talk.show", { talk })).toMatchObject({ status: 404 });
      expect(await h.act("talk.work", { talk })).toMatchObject({ status: 404 });
      expect((await h.read("project.open", { project: "reader" })).talks).toMatchObject({ total: 0 });
    }
    // An open conversation tracked as closed work tells the others nothing about that work.
    const open = (await jordan.act("talk.start", { project: "reader", text: "Is the store safe?" })).id;
    await alex.act("talk.work", { talk: open, join: item });
    const seen = await jordan.read("talk.show", { talk: open });
    expect(seen.talk.work).toBeUndefined(); expect(JSON.stringify(seen)).not.toContain(item); expect(JSON.stringify(await jordan.read("inbox.list"))).not.toContain("tracks");
    expect(await jordan.act("talk.work", { talk: open })).toMatchObject({ ok: false, error: "has_work" });
    expect(await plan(jordan)).toHaveLength(0);
  });

  it("does not carry closed words into work everyone can read", async () => {
    const { t, alex } = await team();
    await connect(t, "vault-app"); await access(t, "vault-app", "alex-demo", "write"); await connect(t, "reader-app"); await access(t, "reader-app", "alex-demo", "write");
    const { id: talk } = await alex.act("talk.start", { project: "reader", text: "Rotating the store needs a plan.", repo: "vault-app" });
    expect(await alex.act("talk.work", { talk, repo: "reader-app" })).toMatchObject({ ok: false, error: "limited" });
    expect(await alex.act("talk.work", { talk })).toMatchObject({ ok: true, work: { repo: "vault-app" } });
  });

  it("takes words back everywhere, also from the name and the news made of them", async () => {
    const { t, alex, jordan, talk } = await begun({ to: "jordan-demo" });
    const line = (await alex.read("talk.show", { talk })).lines[0].id;
    expect(await jordan.act("talk.unsay", { line })).toMatchObject({ ok: false, error: "not_yours" });
    await alex.act("talk.unsay", { line });
    expect((await jordan.read("talk.show", { talk })).lines).toMatchObject([{ gone: true, text: "" }]);
    expect(await stored(t)).not.toContain("margins");
  });

  it("closes with what came of it and opens again", async () => {
    const { alex, jordan, talk } = await begun();
    await jordan.act("talk.close", { talk, outcome: "Yes, for every page." });
    expect(await alex.act("talk.say", { talk, text: "Thanks" })).toMatchObject({ ok: false, error: "closed" });
    expect((await alex.read("talk.show", { talk })).lines[0]).toMatchObject({ kind: "closed", text: "Yes, for every page." });
    await alex.act("talk.reopen", { talk });
    expect(await alex.act("talk.say", { talk, text: "Thanks" })).toMatchObject({ ok: true });
  });

  it("goes on with a conversation someone just began instead of a second one", async () => {
    const { alex, alexAgent, talk } = await begun();
    expect(await alexAgent.act("talk.start", { project: "reader", text: "Can we keep the margins after a restart?" })).toMatchObject({ id: talk, again: true });
    expect((await alex.read("talk.list", { project: "reader" })).talks).toHaveLength(1);
  });
});

describe("who may read it stays true through every change", () => {
  const closed = async () => { const s = await team(); await connect(s.t, "vault-app"); await access(s.t, "vault-app", "alex-demo", "write"); await access(s.t, "vault-app", "jordan-demo", "none"); return s; };
  const text = "A tablet keeps the last 200 articles.", other = "A tablet keeps the last 500 articles.";

  it("tells of what an agent decided only those who may read it", async () => {
    const { alex, alexAgent, jordan } = await closed(); await jordan.act("fact.share", { ...LIMIT, text }); const b = await alex.act("fact.share", { ...LIMIT, text: other, repo: "vault-app" });
    expect(await alexAgent.act("fact.settle", { fact: b.id, why: "Measured on a tablet" })).toMatchObject({ ok: true });
    expect(JSON.stringify((await alex.read("inbox.list")).notices)).toContain("Measured on a tablet");
    for (const op of ["inbox.list", "inbox.news", "log.list"]) expect(JSON.stringify(await jordan.read(op))).not.toMatch(/500|Measured|decided/);
    expect((await known(jordan)).texts).toEqual([text]);
  });

  it("does not settle over an answer that came in meanwhile", async () => {
    const { alex, jordan, alexAgent, samAgent } = await team(), a = await alex.act("fact.share", { ...LIMIT, text }), b = await jordan.act("fact.share", { ...LIMIT, text: other });
    await samAgent.act("fact.share", { ...LIMIT, text: "A tablet keeps the last 900 articles." });
    for (const h of [alex, alexAgent]) expect(await h.act("fact.settle", { fact: a.id, shown: [a.id, b.id], why: "The plan says so" })).toMatchObject({ ok: false, error: "changed_since" });
    expect((await known(alex)).r.disputes[0].facts).toHaveLength(3);
  });

  it("keeps new words for something closed as closed as the old ones", async () => {
    const { alex, jordan } = await closed(), a = await alex.act("fact.share", { ...LIMIT, text, repo: "vault-app" });
    expect(await alex.act("fact.share", { ...LIMIT, text: other, replaces: [a.id] })).toMatchObject({ ok: true });
    expect((await known(alex)).texts).toEqual([other]); expect((await known(jordan)).texts).toEqual([]);
  });

  it("leaves the open answer standing for whoever may not read the closed one that was chosen", async () => {
    const { alex, jordan } = await closed(), a = await jordan.act("fact.share", { ...LIMIT, text }), b = await alex.act("fact.share", { ...LIMIT, text: other, repo: "vault-app" });
    const before = JSON.stringify([await jordan.read("fact.show", { fact: a.id }), (await jordan.read("fact.mine")).facts, (await known(jordan)).r.facts]).replace(/"at":\d+/g, "");
    expect(await alex.act("fact.settle", { fact: b.id })).toMatchObject({ ok: true, say: expect.stringContaining("goes on reading the other") });
    expect((await known(alex)).texts).toEqual([other]);
    expect(JSON.stringify([await jordan.read("fact.show", { fact: a.id }), (await jordan.read("fact.mine")).facts, (await known(jordan)).r.facts]).replace(/"at":\d+/g, "")).toBe(before);
    expect(JSON.stringify(await jordan.read("inbox.list"))).not.toContain("decided");
    // What is written over both is as closed as the closed one, and Jordan can still correct what stands for them.
    const next = await alex.act("fact.share", { ...LIMIT, text: "A tablet keeps the last 300 articles.", replaces: [b.id] }); expect(next.ok).toBe(true); expect((await known(jordan)).texts).toEqual([text]);
    expect(await jordan.act("fact.share", { ...LIMIT, text: "A tablet keeps the last 250 articles.", replaces: [a.id] })).toMatchObject({ ok: true });
    expect((await known(jordan)).r).toMatchObject({ disputes: [], facts: [{ text: "A tablet keeps the last 250 articles." }] }); expect((await known(alex)).r.disputes).toHaveLength(1);
  });

  it("keeps private what its person made private, also when a closed answer that had replaced it is withdrawn", async () => {
    const { alex, jordan } = await closed(), a = await jordan.act("fact.share", { ...LIMIT, text }), b = await alex.act("fact.share", { ...LIMIT, text: other, repo: "vault-app" });
    await alex.act("fact.settle", { fact: b.id });
    expect(await jordan.act("fact.keep", { fact: a.id, answer: "private" })).toMatchObject({ state: "private" });
    await alex.act("fact.keep", { fact: b.id, answer: "private" });
    expect((await known(alex)).texts).toEqual([]); expect(await alex.read("fact.show", { fact: a.id })).toMatchObject({ status: 404 });
    expect((await jordan.read("fact.mine")).facts).toMatchObject([{ id: a.id, standing: "private" }]);
  });

  it("refuses to keep something to a repository that closes nothing, however the name is written", async () => {
    const { alex, jordan } = await closed();
    for (const repo of ["vault-ap", "no-such-app"]) for (const [op, more] of [["fact.share", { ...LIMIT, text }], ["talk.start", { project: "reader", text }]] as const) expect(await alex.act(op, { ...more, repo })).toMatchObject({ ok: false, status: 404 });
    for (const [n, repo] of ["example-org/vault-app", "Vault-App"].entries()) { await alex.act("fact.share", { text: `Number ${n} is closed.`, about: `Name ${n}`, repo }); await alex.act("talk.start", { project: "reader", text: `Closed words, number ${n}`, repo }); }
    expect((await known(alex)).texts).toHaveLength(2);
    expect((await known(jordan)).texts).toEqual([]); expect((await jordan.read("talk.list")).talks).toEqual([]);
    expect(await jordan.act("fact.share", { ...LIMIT, text, repo: "vault-app" })).toMatchObject({ status: 404 });
  });

  it("does not name someone whose agent was unsure about a thing others know", async () => {
    const { alexAgent, jordan } = await team(); await jordan.act("fact.share", { ...LIMIT, text });
    await alexAgent.act("fact.share", { ...LIMIT, text, unsure: "Alex said it in confidence" });
    expect(JSON.stringify(await jordan.read("fact.list"))).not.toContain("alex-demo");
  });

  it("keeps nothing of a link that carries a key", async () => {
    const { t, alex } = await team(), secret = "ghp_" + "a1B2c3D4e5F6g7H8i9J0k1L2";
    expect(await alex.act("fact.share", { ...LIMIT, text, links: [`https://example.com/${secret}`] })).toMatchObject({ ok: false, error: "looks_secret" });
    expect(await stored(t)).not.toContain(secret);
  });
});

describe("a disagreement ends only when someone settles it", () => {
  const LINES = ["A tablet keeps the last 200 articles.", "A tablet keeps the last 500 articles.", "A tablet keeps the last 900 articles."];
  const facts = async (n: number) => { const s = await team(), ids: string[] = []; for (const [k, h] of [s.alexAgent, s.jordanAgent, s.samAgent].slice(0, n).entries()) ids.push((await h.act("fact.share", { ...LIMIT, text: LINES[k] })).id); return { ...s, ids }; };
  const count = async (h: Hand) => (await known(h)).r.disputes.map((d: any) => d.facts.length);

  it("goes on with an agent’s new words, and is there again when those are taken back", async () => {
    const { alex, alexAgent, ids } = await facts(2);
    const next = await alexAgent.act("fact.share", { ...LIMIT, text: "Tablets have room for a week of reading.", replaces: [ids[0]], adds: true });
    expect(await count(alex)).toEqual([2]);
    await alexAgent.act("fact.keep", { fact: next.id, answer: "private" });
    expect(await count(alex)).toEqual([2]); expect((await known(alex)).texts).toEqual(LINES.slice(0, 2));
  });

  it("is open again between the others when the answer that was chosen is withdrawn", async () => {
    const { alex, alexAgent, ids } = await facts(3);
    await alex.act("fact.settle", { fact: ids[0] }); expect(await count(alex)).toEqual([]);
    await alexAgent.act("fact.keep", { fact: ids[0], answer: "private" });
    expect(await count(alex)).toEqual([2]); expect((await known(alex)).texts).toEqual(LINES.slice(1));
    await alex.act("fact.keep", { fact: ids[0], answer: "share" }); expect(await count(alex)).toEqual([3]);
  });

  it("leaves everyone with an answer when two people decide without seeing the same ones", async () => {
    const { t, alex, jordan } = await team(); await connect(t, "vault-app"); await access(t, "vault-app", "alex-demo", "write"); await access(t, "vault-app", "jordan-demo", "none");
    const say = (h: Hand, n: number, more = {}) => h.act("fact.share", { ...LIMIT, text: `A tablet keeps the last ${n} articles.`, ...more }), a = await say(jordan, 200), b = await say(alex, 500, { repo: "vault-app" }); await alex.act("fact.settle", { fact: b.id });
    await say(jordan, 900); expect(await count(jordan)).toEqual([2]);
    // Alex takes over Jordan’s new words. They stand for the old ones too, which Jordan can no longer choose over them.
    await say(alex, 900, { replaces: [b.id] }); expect(await jordan.act("fact.settle", { fact: a.id })).toMatchObject({ ok: false });
    for (const h of [alex, jordan]) expect(await known(h)).toMatchObject({ texts: ["A tablet keeps the last 900 articles."], r: { disputes: [] } });
  });

  it("is over for someone too who could not see one of the answers that were decided between", async () => {
    const { t, alex, jordan } = await team(); await connect(t, "vault-app"); await access(t, "vault-app", "alex-demo", "write"); await access(t, "vault-app", "jordan-demo", "none");
    const say = (h: Hand, n: number, more = {}) => h.act("fact.share", { ...LIMIT, text: `A tablet keeps the last ${n} articles.`, ...more }), a = await say(jordan, 200), b = await say(alex, 500, { repo: "vault-app" }); await alex.act("fact.settle", { fact: b.id });
    await say(jordan, 900); const f = await say(alex, 950); expect((await alex.act("fact.settle", { fact: f.id })).ok).toBe(true);
    expect(await known(jordan)).toMatchObject({ texts: ["A tablet keeps the last 950 articles."], r: { disputes: [] } });
    expect((await jordan.read("fact.show", { fact: f.id })).past.map((x: any) => x.id)).toContain(a.id);
    // Words that gave way can still be taken back by whoever said them, and nothing comes back because of it.
    expect(await jordan.act("fact.keep", { fact: a.id, answer: "forget" })).toMatchObject({ ok: true }); expect((await known(alex)).texts).toEqual(["A tablet keeps the last 950 articles."]);
    expect(await alex.read("fact.show", { fact: a.id })).toMatchObject({ status: 404 });
  });

  it("lets no agent change what stands without the people concerned hearing of it", async () => {
    const { alex, alexAgent, jordan } = await team(), text = (n: number) => `A tablet keeps the last ${n} articles.`, a = await alex.act("fact.share", { ...LIMIT, text: text(200) }), b = await jordan.act("fact.share", { ...LIMIT, text: text(500) });
    // Taking its own back and sharing it as an addition is still a disagreement.
    await alexAgent.act("fact.keep", { fact: a.id, answer: "private" }); expect((await alex.read("inbox.list")).notices[0].text).toMatch(/alex-demo’s claude took back what you shared about/); expect(JSON.stringify(await jordan.read("inbox.list"))).not.toContain("took back"); const again = await alexAgent.act("fact.share", { ...LIMIT, text: "A tablet always keeps the last 200 articles.", adds: true });
    expect(again.disagrees).toMatchObject([{ id: b.id }]); expect(await count(alex)).toEqual([2]);
    expect(await alexAgent.act("fact.check", { fact: again.id, why: "I read it" })).toMatchObject({ ok: false, error: "disputed" });
    // Writing over what a person decided is told to them.
    await jordan.act("fact.settle", { fact: again.id }); const next = await alexAgent.act("fact.share", { ...LIMIT, text: text(700), replaces: [again.id] }); expect(next.ok).toBe(true);
    for (const h of [jordan, alex]) expect((await h.read("inbox.list")).notices.map((n: any) => n.text)).toContainEqual(expect.stringMatching(/alex-demo’s claude wrote new words .*jordan-demo had checked.*700/));
    expect(await jordan.act("fact.reopen", { fact: next.id, with: [again.id] })).toMatchObject({ ok: true });
  });

  it("lets an agent confirm a fact quietly, but not take a doubt away quietly, and never as a person’s word", async () => {
    const { alex, alexAgent, jordan, samAgent } = await team(), { id } = await alexAgent.act("fact.share", { ...LIMIT, text: "A tablet keeps the last 200 articles." }), about = async (h: Hand) => ((await h.read("inbox.list")).notices as any[]).filter((n) => n.kind === "checked").map((n) => n.text);
    expect(await samAgent.act("fact.check", { fact: id })).toMatchObject({ ok: true }); expect(await about(alex)).toEqual([]);
    expect((await alex.read("fact.show", { fact: id })).fact).toMatchObject({ standing: "vouched", checkedBy: "sam/gemini" });
    await jordan.act("fact.doubt", { fact: id, why: "The new tablet has less room" });
    expect(await samAgent.act("fact.check", { fact: id })).toMatchObject({ ok: false, error: "needs_why" });
    expect(await samAgent.act("fact.check", { fact: id, why: "I counted them on the new one" })).toMatchObject({ ok: true });
    for (const h of [alex, jordan]) expect(await about(h)).toEqual([expect.stringMatching(/less room.*I counted them/)]);
    // What a person confirmed stays theirs.
    await jordan.act("fact.check", { fact: id }); await samAgent.act("fact.check", { fact: id }); expect((await alex.read("fact.show", { fact: id })).fact).toMatchObject({ standing: "checked", checkedBy: "jordan-demo" });
  });

  it("goes on with whoever was not asked when words that are there already take the place of others", async () => {
    const { alex, jordan } = await team(), said = "A tablet keeps two hundred articles."; await jordan.act("fact.share", { ...LIMIT, text: said });
    const b = await alex.act("fact.share", { ...LIMIT, text: "A tablet keeps the last 300 articles." }); await jordan.act("fact.share", { ...LIMIT, text: "A tablet keeps the last 500 articles." });
    await alex.act("fact.share", { ...LIMIT, text: said, replaces: [b.id] });
    expect(await count(alex)).toEqual([2]); expect((await known(alex)).texts).toEqual(["A tablet keeps the last 500 articles.", said]);
  });

  it("remembers what a held fact disagrees with until its person shares it", async () => {
    const { alex, alexAgent, jordan, ids } = await facts(1), next = await alexAgent.act("fact.share", { text: "Old tablets forget everything overnight.", about: "Storage", project: "reader", against: [ids[0]], unsure: "Overheard" });
    expect(await count(jordan)).toEqual([]);
    await alex.act("fact.keep", { fact: next.id, answer: "share" }); expect(await count(jordan)).toEqual([2]);
  });

  it("does not take two statements about different projects for two answers", async () => {
    const { alex, alexAgent, ids } = await facts(1); await alex.act("project.add", { id: "pay", name: "Payments", goal: "Paying takes one step" });
    expect(await alexAgent.act("fact.share", { text: "Pages load at once.", about: "Speed", project: "pay", against: [ids[0]] })).toMatchObject({ ok: false, error: "other_project" });
  });
});

describe("one conversation, one assignment", () => {
  const begun = async () => { const s = await team(); return { ...s, talk: (await s.alex.act("talk.start", { project: "reader", text: "Can we keep the margins after a restart?" })).id as string }; };
  const open = async (h: Hand) => ((await h.read("project.plan", { project: "reader", limit: 100 })).items as any[]).map((i) => i.id);

  it("follows its work when that is folded into another", async () => {
    const { alex, add, talk } = await begun(), stays = await add("Keep every reading setting"), { id } = await alex.act("talk.work", { talk, title: "Keep margins after a restart" });
    expect(await alex.act("item.merge", { id, into: stays })).toMatchObject({ ok: true });
    expect(await alex.act("talk.work", { talk })).toMatchObject({ ok: true, again: true, id: stays }); expect(await open(alex)).toEqual([stays]);
  });

  it("opens its dropped work again instead of making a second one", async () => {
    const { alex, talk } = await begun(), { id } = await alex.act("talk.work", { talk, title: "Keep margins after a restart" }); await alex.act("item.drop", { id, why: "Not now" });
    expect(await alex.act("talk.work", { talk, title: "Margins survive a restart" })).toMatchObject({ ok: true, id, work: { title: "Margins survive a restart", state: "ready" } });
    expect(await open(alex)).toEqual([id]); expect(await alex.act("item.reopen", { id, why: "Yes" })).toMatchObject({ ok: false, error: "not_closed" });
  });

  it("opens its first work again, also after it belonged to other work", async () => {
    const { alex, add, talk } = await begun(), { id } = await alex.act("talk.work", { talk, title: "Keep margins after a restart" }); await alex.act("item.drop", { id, why: "Not now" });
    const other = await add("Keep every reading setting"); await alex.act("talk.work", { talk, join: other }); await alex.act("item.drop", { id: other, why: "Not now" });
    expect(await alex.act("talk.work", { talk, title: "Keep margins after a restart" })).toMatchObject({ ok: true, id }); expect(await open(alex)).toEqual([id]); expect((await alex.read("talk.show", { talk })).talk.work.id).toBe(id);
  });

  it("leaves no trace of a closed conversation in work that others can open", async () => {
    const { t, alex, jordan, add } = await begun(); await connect(t, "vault-app"); await access(t, "vault-app", "alex-demo", "write"); await access(t, "vault-app", "jordan-demo", "none");
    const id = await add("Keep every reading setting"), talk = (await alex.act("talk.start", { project: "reader", text: "The store has a hole.", repo: "vault-app" })).id;
    expect(await alex.act("talk.work", { talk, join: id })).toMatchObject({ ok: true });
    for (const r of [await jordan.read("item.show", { id }), await jordan.read("log.list"), await jordan.read("inbox.list")]) expect(JSON.stringify(r)).not.toMatch(/conversation here|hole|talk\.work/);
    // Two repositories have readers that no single assignment has.
    await connect(t, "sync-app"); await access(t, "sync-app", "alex-demo", "write"); await access(t, "sync-app", "jordan-demo", "write");
    const { id: item } = await alex.act("item.add", { project: "reader", title: "Rotate the store", repo: "sync-app" }), both = (await alex.act("talk.start", { project: "reader", text: "The hole is in two places.", repo: "vault-app", item })).id; await alex.act("talk.apart", { talk: both });
    expect(await alex.act("talk.work", { talk: both, repo: "sync-app" })).toMatchObject({ ok: false, error: "limited" });
  });

  it("keeps a question waiting until it is answered, in the words it was asked", async () => {
    const { alex, jordan, jordanAgent, samAgent, talk } = await begun(), waits = async () => (await jordan.read("inbox.list")).talks.map((x: any) => x.text);
    await alex.act("talk.say", { talk, text: "Jordan, which phones?", to: "jordan-demo" }); await samAgent.act("talk.say", { talk, text: "I wonder as well." }); await alex.act("talk.work", { talk, title: "Keep margins after a restart" });
    expect(await waits()).toEqual(["Jordan, which phones?"]);
    const { line } = await jordanAgent.act("talk.say", { talk, text: "All of them." }); expect(await waits()).toEqual([]);
    await jordan.act("talk.unsay", { line }); expect(await waits()).toEqual(["Jordan, which phones?"]);
  });

  it("does not wait for someone who cannot read it", async () => {
    const { t, alex } = await begun(); await connect(t, "vault-app"); await access(t, "vault-app", "alex-demo", "write");
    expect(await alex.act("talk.start", { project: "reader", text: "Is the store safe?", repo: "vault-app", to: "jordan-demo" })).toMatchObject({ ok: false, error: "cannot_read" });
  });

  it("closes news about the work with the work", async () => {
    const { t, alex, jordan, talk } = await begun(); await jordan.act("talk.say", { talk, text: "Yes" }); await connect(t, "reader-app"); for (const l of ["alex-demo", "jordan-demo"]) await access(t, "reader-app", l, "write");
    await alex.act("talk.work", { talk, title: "Keep margins after a restart", repo: "reader-app" }); const news = async () => JSON.stringify((await jordan.read("inbox.list")).notices);
    expect(await news()).toContain("tracks “Can we keep the margins after a restart?” as work"); await access(t, "reader-app", "jordan-demo", "none"); expect(await news()).not.toContain("tracks");
  });

  it("does not count news about something closed when news is marked as read", async () => {
    const { t, alex, jordan } = await team(); await connect(t, "vault-app"); await access(t, "vault-app", "alex-demo", "write"); await access(t, "vault-app", "jordan-demo", "none");
    await jordan.act("fact.share", { ...LIMIT, text: "A tablet keeps the last 200 articles." }); await alex.act("fact.share", { ...LIMIT, text: "A tablet keeps the last 500 articles.", repo: "vault-app" });
    expect(await jordan.act("inbox.seen", {})).toMatchObject({ seen: 0, say: "Nothing new." });
  });

  it("reads who may see it once, however much news there is", async () => {
    const { t, alex, jordan, talk } = await begun(); await jordan.act("talk.say", { talk, text: "Yes" });
    for (let n = 0; n < 12; n++) await alex.act("talk.say", { talk, text: `Number ${n}` });
    const { reads } = await t.run(async (ctx) => {
      let reads = 0; const db = new Proxy(ctx.db, { get: (o, k) => (k === "query" ? (name: string) => { if (name === "repo_access") reads++; return (o as any).query(name); } : (o as any)[k]) });
      const { needsYou } = await import("../convex/lib/ops/people"); const r = await needsYou({ ...ctx, db } as any, { tenant: "acme", login: "jordan-demo", actor: "jordan-demo/web", person: true, now: Date.now() });
      expect(r.notices.length).toBeGreaterThan(10); return { reads };
    });
    expect(reads).toBeLessThan(12);
  });
});
