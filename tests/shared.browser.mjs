// Run with: node tests/shared.browser.mjs
// What a team knows and what it talks about, in the real app on the real
// rules: two answers and who decides, what only its person sees, and a
// conversation that becomes work once.
import assert from "node:assert/strict";
import { openApp } from "./browserKit.mjs";

const app = await openApp(), only = process.argv[2]; let failed = 0;
const until = async (f, what) => { for (let n = 0; n < 160; n++) { if (await f()) return; await new Promise((r) => setTimeout(r, 50)); } assert.fail(`never happened: ${what}`); };
const button = (at, name, exact = true) => at.getByRole("button", { name, exact });
async function check(name, size, path, run) {
  if (only && !name.includes(only)) return;
  const { t, seed, read } = await app.team(), { page, close } = await app.page(size, path);
  page.setDefaultTimeout(8000);
  const as = (actor, op, args, now) => t.mutation(app.internal.ops.actAs, { tenant: "example-org", login: actor.split("/")[0], actor, op, args, ...(now ? { now } : {}) });
  const me = (op, args) => t.mutation(app.api.ops.act, { session: seed.session, op, args });
  const sees = async (login) => JSON.stringify(await Promise.all([["fact.list", {}], ["fact.mine", {}], ["talk.list", { show: "all" }], ["project.brief", { project: "offline-reader" }], ["you.show", {}]].map(([op, args]) => t.query(app.internal.ops.readAs, { tenant: "example-org", login, actor: `${login}/codex`, op, args }))));
  const talk = async (part) => (await read("talk.list", { project: "offline-reader", show: "all" })).talks.find((x) => x.title.includes(part));
  const plan = async () => (await read("project.plan", { project: "offline-reader" })).items;
  const go = (to) => page.goto(app.base + to);
  try { await run({ page, seed, read, as, me, sees, talk, plan, t, go }); console.log(`ok   ${size}: ${name}`); } catch (e) { failed++; console.log(`FAIL ${size}: ${name}\n     ${String(e.message).split("\n").slice(0, 12).join("\n     ")}`); }
  finally { await close(); await app.settle(); await t.finishInProgressScheduledFunctions(); }
}
const KNOWN = "/p/offline-reader/knowledge", TALKS = "/p/offline-reader/talk", SECRET = "Marketing may want the launch a week later.";
const held = (as) => as("alex-demo/claude", "fact.share", { about: "Launch week", text: SECRET, project: "offline-reader", unsure: "Alex said it while thinking aloud" });

for (const size of ["desktop", "phone"]) {
  await check("two answers stand side by side with their sources, one is chosen, and Undo brings both back", size, KNOWN, async ({ page, read }) => {
    const two = page.locator(".dispute", { hasText: "Articles on a tablet" }); await two.waitFor(); await button(two, /someone has to decide/, false).click();
    const said = await two.innerText(); for (const w of ["Used for now", "Not used for now", "How offline reading works", "example.com/plans/tablet", "Sam’s gemini", "Jordan’s codex"]) assert.ok(said.includes(w), `it does not say “${w}”`);
    assert.equal(await button(two, /^Use this answer/, false).count(), 2);
    await button(two, /^Use this answer: A tablet keeps the last 500/, false).click(); await two.waitFor({ state: "detached" });
    const fact = page.locator(".fact", { hasText: "A tablet keeps the last 500" }); await fact.getByText("Checked by you").waitFor();
    await fact.locator(".facttext").click(); await fact.getByRole("heading", { name: "What it replaced" }).waitFor(); assert.match(await fact.innerText(), /the last 200 articles, the same as a phone/, "the other answer is gone");
    await button(page, "Undo").click(); await two.waitFor(); await button(two, /^Use this answer/, false).first().waitFor(); assert.equal((await read("fact.list", { project: "offline-reader" })).disputes.length, 1);
  });
  await check("what an agent decided is on the first page of its person, with the reason, and is reversed there", size, "/", async ({ page, as, read, go }) => {
    const use = (await read("fact.list", { project: "offline-reader" })).disputes[0].facts.find((f) => f.text.includes("500")), why = "The tablet plan was changed last week";
    assert.ok((await as("sam-demo/gemini", "fact.settle", { fact: use.id, why })).ok); assert.equal((await read("fact.list", { project: "offline-reader" })).disputes.length, 0);
    await as("alex-demo/claude", "fact.reopen", { fact: use.id, with: (await read("fact.show", { fact: use.id })).past.map((f) => f.id) }); assert.ok((await as("alex-demo/claude", "fact.settle", { fact: use.id, why })).ok);
    await go("/work"); if (size === "phone") await button(page, /^What changed/, false).click(); await page.getByRole("link", { name: /claude decided about “Articles on a tablet”.*changed last week/ }).first().click();
    const fact = page.locator(`#fact-${use.id}.open`); await fact.waitFor(); const said = await fact.innerText(); assert.match(said, /Checked by [^\n]*claude/); assert.ok(!/Checked by you\b/.test(said), "it reads as if a person had checked it"); assert.ok(said.includes(why), "the reason is missing");
    await button(fact, "Open the question again").click(); const two = page.locator(".dispute", { hasText: "Articles on a tablet" }); await two.waitFor(); assert.equal((await read("fact.list", { project: "offline-reader" })).disputes[0].facts.length, 2);
  });
  await check("what an agent was unsure about is seen by its person alone, and kept private it stays that way", size, "/", async ({ page, as, sees, go, read }) => {
    assert.ok((await held(as)).ok); assert.ok(!(await sees("jordan-demo")).includes("Marketing"), "shared before anyone agreed");
    await go(KNOWN); const card = page.locator(".heldfact"); await card.getByText("Only you can see this").waitFor(); await button(card, "Keep private").click(); await card.waitFor({ state: "detached" });
    assert.ok(!(await sees("jordan-demo")).includes("Marketing")); assert.ok(!JSON.stringify(await read("fact.list", { project: "offline-reader" })).includes("Marketing"));
    const again = await held(as); assert.match(again.say, /keeps this private/, "the agent asks a second time");
  });
  await check("the same is shared in other words, and only those words are seen", size, "/", async ({ page, as, sees, go }) => {
    await held(as); await go(KNOWN); const card = page.locator(".heldfact"); await button(card, "Edit").click();
    await card.getByLabel("What everyone may read").fill("The shop needs up to a week to look at a release."); await button(card, "Share these words").click(); await card.waitFor({ state: "detached" });
    await page.locator(".fact", { hasText: "The shop needs up to a week" }).waitFor(); const seen = await sees("jordan-demo"); assert.ok(seen.includes("up to a week")); assert.ok(!seen.includes("Marketing"), "the first words are seen");
  });
  await check("a person writes down what is true, and what looks personal is asked about first", size, KNOWN, async ({ page, read }) => {
    await button(page, "Add a fact").click(); await page.getByLabel("What is true?").fill("Jordan is on sick leave until March."); await page.getByLabel("What is it about?").fill("Reviews"); await button(page, "Share").click();
    await page.getByRole("alert").waitFor(); await button(page, "Share it anyway").waitFor(); assert.ok(!JSON.stringify(await read("fact.list")).includes("sick leave"));
    await page.getByLabel("What is true?").fill("Two people look at every release."); await page.getByLabel(/Where does it say so/).fill("https://example.com/handbook/review?key=abc"); await button(page, "Share").click();
    const fact = page.locator(".fact", { hasText: "Two people look at every release." }); await fact.waitFor(); assert.equal(await fact.getByRole("link", { name: "example.com/handbook/review" }).getAttribute("href"), "https://example.com/handbook/review", "the key went along");
  });
  await check("a conversation becomes one assignment, whoever presses second", size, TALKS, async ({ page, plan, as, talk }) => {
    const before = (await plan()).length; await page.getByRole("link", { name: /Should the list say how old it is/ }).click(); await page.getByRole("heading", { name: "Should the list say how old it is?" }).waitFor();
    await button(page, "Turn into work").click(); await page.getByLabel("What should exist when it is done?").fill("The list says when it was last fetched"); await button(page, "Add to the plan").click();
    const work = page.locator(".tracked"); await work.waitFor(); assert.match(await work.innerText(), /The list says when it was last fetched/); assert.equal((await plan()).length, before + 1);
    const { id } = await talk("how old"), items = await plan(), mine = items.find((i) => i.title.includes("last fetched")), second = await as("sam-demo/gemini", "talk.work", { talk: id, title: "Show the age of the list" });
    assert.deepEqual([second.ok, second.again, second.id], [true, true, mine.id]); assert.equal((await plan()).length, before + 1, "a second assignment");
    await as("jordan-demo/codex", "item.start", { id: mine.id }); await page.reload(); await work.getByText("Jordan’s codex").waitFor(); assert.match(await work.innerText(), /In progress/);
    await work.click(); await page.getByRole("heading", { name: "Where it came from" }).waitFor(); await page.locator(".detail").getByRole("link", { name: /Should the list say how old it is/ }).waitFor();
  });
  await check("work that is in the plan already is joined, not added again", size, TALKS, async ({ page, plan, talk }) => {
    const before = await plan(), like = before.find((i) => i.title === "Keep cover pictures on the phone"); await page.getByRole("link", { name: /Do we keep the pictures/ }).click(); await page.locator(".talkby").getByText("Waits for Jordan.").waitFor(); await button(page, "Turn into work").click();
    assert.equal(await page.getByLabel("What should exist when it is done?").inputValue(), "", "the question itself would go into the plan"); await page.getByLabel("What should exist when it is done?").fill("Keep cover pictures on phone"); await button(page, "Add to the plan").click();
    await button(page.getByRole("region", { name: "Work like this" }), /^Join “Keep cover pictures/, false).click(); await page.locator(".tracked").getByText(like.title).waitFor();
    assert.equal((await plan()).length, before.length); assert.equal((await talk("pictures")).work.id, like.id);
    await button(page, "Unlink from this work").click(); await page.locator(".tracked").waitFor({ state: "detached" }); await button(page, "Undo").click(); await page.locator(".tracked").waitFor();
  });
  await check("a question for someone is on their first page, and the answer goes into the conversation", size, "/", async ({ page, as, talk, go }) => {
    const { id } = await talk("how old"); await as("sam-demo/gemini", "talk.say", { talk: id, text: "Alex, always or only without a signal?", to: "alex-demo" });
    await go(`${TALKS}/${id}`); await page.locator(".talkby").getByText("Waits for you.").waitFor();
    await go("/work"); if (size === "phone") await button(page, /always or only without a signal/, false).click(); const card = page.locator(".talkcard", { hasText: "always or only without a signal" }); await card.waitFor();
    await card.getByLabel("Your answer").fill("Only without a signal."); await button(card, "Send").click(); await card.waitFor({ state: "detached" }); assert.equal((await talk("how old")).waitsFor, undefined);
    await go(`${TALKS}/${id}`); await page.locator(".script").getByText("Only without a signal.", { exact: true }).waitFor();
  });
}
await check("a conversation is begun, answered, taken back and closed from the keyboard", "desktop", TALKS, async ({ page, talk }) => {
  await page.getByLabel("Ask or tell everyone on Offline reader").fill("Does the widget need a signal?"); await page.keyboard.press("Enter"); await page.waitForURL("**/talk/t*"); await page.getByRole("heading", { name: "Does the widget need a signal?" }).waitFor();
  await page.getByLabel("Say something").fill("First line"); await page.keyboard.press("Shift+Enter"); await page.keyboard.type("Second line"); await page.keyboard.press("Enter");
  const last = page.locator(".script li", { hasText: "Second line" }); await last.waitFor(); assert.equal(await page.evaluate(() => document.activeElement.tagName), "TEXTAREA", "the next words cannot be typed at once");
  await button(last, /^Take back/, false).focus(); await page.keyboard.press("Enter"); await button(last, "Take it back").waitFor(); await page.keyboard.press("Enter"); await page.locator(".script").getByText("Taken back", { exact: true }).waitFor(); assert.ok(!(await page.locator(".script").innerText()).includes("Second line"));
  await button(page, "Close conversation").click(); await page.getByLabel(/What came of it/).fill("It does not."); await page.keyboard.press("Enter"); await page.getByText("Closed by you").waitFor(); assert.equal((await talk("widget need")).state, "closed");
  await button(page, "Open it again").click(); await page.getByLabel("Say something").waitFor(); await button(page, "Turn into work").click(); await page.keyboard.press("Escape"); await button(page, "Turn into work").waitFor(); assert.match(page.url(), /\/talk\/t/, "Escape left the conversation");
});
await check("a link opens the fact it is about, also when another took its place", "desktop", KNOWN, async ({ page, read, me, go }) => {
  const all = await read("fact.list", { project: "offline-reader" }), one = all.facts.find((f) => f.about === "Battery"); await go(`${KNOWN}?fact=${one.id}`); await page.locator(`#fact-${one.id}.open`).waitFor();
  const [use, other] = all.disputes[0].facts; assert.ok((await me("fact.settle", { fact: use.id })).ok); await go(`${KNOWN}?fact=${other.id}`); await page.locator(".onefact").getByText(other.text).waitFor();
  await go(`${KNOWN}?fact=fnothere`); await page.getByText("There is no fact fnothere").waitFor(); await go(`${TALKS}/tnothere`); await page.getByRole("heading", { name: "This conversation cannot be shown" }).waitFor();
});
for (const [size, path] of [["desktop", KNOWN], ["phone", KNOWN], ["desktop", "/knowledge/facts"]]) await check(`the news of an agent’s decision opens a fact far down the list on ${path}`, size, "/", async ({ page, as, read, go }) => {
  const day = 864e5, now = Date.now(), WORDS = ["", "A page holds fifty lines.", "Old covers are deleted.", "Every error has a number.", "Prices come from the shop.", "Names are never shortened.", "Links open outside.", "Drafts stay local.", "Dates follow the reader."], say = (n, about, ago) => as("alex-demo/claude", "fact.share", { about, text: WORDS[n] ?? `Part ${n} is kept.`, project: "offline-reader" }, now - ago);
  // Eight about one thing, the oldest of them decided by an agent, below twenty newer topics.
  const { id } = await say(1, "Rules", 40 * day), other = await as("jordan-demo/codex", "fact.share", { about: "Rules", text: "A page holds eighty lines.", against: [id], project: "offline-reader" }, now - 41 * day);
  assert.ok((await as("alex-demo/claude", "fact.settle", { fact: id, why: "The contract says so" })).ok); for (let n = 2; n < 9; n++) await say(n, "Rules", (39 - n) * day);
  for (let n = 20; n < 40; n++) await say(n, `Topic ${n}`, 60_000 * n);
  const all = (await read("fact.list", { project: "offline-reader" })).facts, topics = [...new Set(all.map((f) => f.about))]; assert.ok(topics.indexOf("Rules") >= 14 && all.some((f) => f.id === id), "it is not far enough down");
  await go(`${path}?fact=${id}`); const fact = page.locator(`#fact-${id}.open`); await fact.waitFor(); await page.waitForTimeout(300); assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll("[id^=fact-]")].map((e) => e.id).filter((x, n, l) => l.indexOf(x) !== n)), [], "one id is there twice");
  const at = await fact.boundingBox(); assert.ok(at.y > -at.height && at.y < 900, `it is out of sight at ${at.y}`); await fact.getByText("The contract says so").waitFor();
  await button(fact, "Open the question again").click(); await page.locator(".dispute.open", { hasText: "Rules" }).waitFor(); assert.ok((await read("fact.list", { project: "offline-reader" })).disputes.some((d) => d.facts.some((f) => f.id === other.id)));
});
await check("with nothing known and nothing said, the pages say how it begins", "phone", KNOWN, async ({ page, t, go }) => {
  await t.run(async (c) => { for (const table of ["facts", "talks", "talk_lines"]) for (const x of await c.db.query(table).collect()) await c.db.delete(x._id); });
  await go(KNOWN); await page.getByRole("heading", { name: "Nothing yet" }).waitFor(); await go(TALKS); await page.getByRole("heading", { name: "No open conversation" }).waitFor(); await go("/knowledge/facts"); await page.getByRole("heading", { name: "Nothing yet" }).waitFor();
});

const LONG = "Donaudampfschifffahrtselektrizitätenhauptbetriebswerkbauunterbeamtengesellschaft";
for (const width of [320, 360, 390, 728, 1024, 1300, 1440]) await check(`long words, many answers and many conversations fit ${width} pixels`, width < 760 ? "phone" : "desktop", "/", async ({ page, as, go, talk, read }) => {
  await page.setViewportSize({ width, height: 800 }); await held(as); const battery = await talk("battery"), loose = (await talk("how old")).id;
  for (let n = 0; n < 4; n++) { await as("jordan-demo/codex", "fact.share", { about: `Limit ${n}`, text: `A request may take ${n + 1} seconds.`, project: "offline-reader" }); await as("sam-demo/gemini", "fact.share", { about: `Limit ${n}`, text: `A request may take ${n + 20} seconds.`, project: "offline-reader", links: [`https://example.com/${LONG}/${LONG}`] }); }
  for (let n = 0; n < 30; n++) await as("jordan-demo/codex", "fact.share", { about: n % 5 ? `Part ${n}` : LONG.slice(0, 58), text: `Part number ${n} is kept for ${n} weeks. ${n % 7 ? "" : LONG}`, project: n % 3 ? "offline-reader" : "paywall" });
  for (let n = 0; n < 34; n++) await as("jordan-demo/codex", "talk.start", { project: "offline-reader", title: `Topic ${n} ${n % 6 ? "about storage" : LONG.slice(0, 70)}`, text: `Words number ${n}. ${LONG} https://example.com/${LONG}` });
  const { id } = battery; for (let n = 0; n < 40; n++) await as(n % 3 ? "sam-demo/gemini" : "jordan-demo/web", "talk.say", { talk: id, text: n % 9 ? `Answer ${n}` : `${LONG} ${"many words ".repeat(120)}\n\n\`\`\`\n${LONG}${LONG}\n\`\`\`` });
  const one = (await read("fact.list", { project: "offline-reader" })).facts[0].id, wrong = [];
  for (const path of ["/p/offline-reader", KNOWN, `${KNOWN}?fact=${one}`, TALKS, `${TALKS}/${id}`, `${TALKS}/${loose}`, "/knowledge", "/knowledge/facts", "/work"]) {
    await go(path); await page.locator("h1:visible").first().waitFor(); await page.waitForFunction(() => !document.querySelector(".waiting"));
    // The window of a phone grows with a page that is too wide, so the width that was asked for is the measure.
    const x = await page.evaluate((width) => ({ over: Math.max(document.documentElement.scrollWidth, innerWidth) - width, h1: [...document.querySelectorAll("h1")].filter((h) => h.offsetParent).length,
      cut: [...document.querySelectorAll(".known *, .talk1 *, .talks *, .latest *")].filter((e) => e.offsetParent && !e.closest("pre, .subnav") && e.getBoundingClientRect().width > 1 && e.getBoundingClientRect().right > width + 1).map((e) => e.className || e.tagName).slice(0, 3),
      small: [...document.querySelectorAll("main *")].filter((e) => e.offsetParent && [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()) && parseFloat(getComputedStyle(e).fontSize) < 11).length,
      tiny: innerWidth < 760 ? [...document.querySelectorAll("main button, main a")].filter((e) => e.offsetParent && e.getBoundingClientRect().height < 24).map((e) => e.textContent.slice(0, 30)) : [],
      mixed: [...document.querySelectorAll(".knownhead")].filter((e) => { const box = (el) => { const g = document.createRange(); g.selectNodeContents(el); return g.getBoundingClientRect(); }, a = e.querySelector("h1, h2"), b = e.querySelector(".knownacts"); if (!a || !b?.firstChild) return false; const [p, q] = [box(a), box(b)]; return p.right > q.left && p.bottom > q.top && p.top < q.bottom; }).length }), width);
    if (x.over > 0) wrong.push(`${path}: ${x.over} too wide`); if (x.h1 !== 1) wrong.push(`${path}: ${x.h1} main headings`); if (x.cut.length) wrong.push(`${path}: outside: ${x.cut}`); if (x.mixed) wrong.push(`${path}: the heading and its buttons stand on each other`); if (x.small) wrong.push(`${path}: ${x.small} below 11px`); if (x.tiny.length) wrong.push(`${path}: hard to touch: ${x.tiny.slice(0, 5).join(", ")}`);
  }
  // The newest words are in view when a long one opens, above the field, and the work stays on top.
  await go(`${TALKS}/${id}`); await page.locator(".script li").last().waitFor(); await page.waitForTimeout(200);
  const at = await page.evaluate(() => { const b = (s) => { const r = document.querySelector(s).getBoundingClientRect(); return [Math.round(r.top), Math.round(r.bottom)]; }, l = [...document.querySelectorAll(".script li")].at(-1).getBoundingClientRect(); return { last: Math.round(l.top), box: b(".saybox"), work: b(".tracked"), tabs: document.querySelector(".tabbar")?.offsetParent !== null ? b(".tabbar")[0] : innerHeight }; });
  if (at.box[1] > at.tabs + 1 || at.box[0] < 300) wrong.push(`the field stands at ${at.box}, the tabs at ${at.tabs}`); if (at.work[0] < 0 || at.work[0] > 120) wrong.push(`the work stands at ${at.work}`); if (at.last > 800) wrong.push(`the newest words are out of sight at ${at.last}`);
  if (process.env.SHOTS) for (const [n, p] of [["talk", `${TALKS}/${id}`], ["loose", `${TALKS}/${loose}`], ["known", KNOWN], ["talks", TALKS], ["facts", "/knowledge/facts"]]) { await go(p); await page.waitForTimeout(500); await page.screenshot({ path: `${process.env.SHOTS}/long-${n}-${width}.png` }); }
  assert.deepEqual(wrong, []);
});
assert.deepEqual(app.errors, [], "errors on the page");
await app.stop();
if (failed) { console.error(`${failed} failed`); process.exit(1); }
console.log("Shared knowledge and conversations browser verification passed");
process.exit(0);
