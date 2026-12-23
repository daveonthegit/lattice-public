// The real pages with a large workspace: 135 repositories, more than 1,100
// assignments, long names, long questions, repeated records. This is a gate: a
// page that grows with the team, hides a way to the rest, or lets someone answer
// a question they have not seen whole, fails here. See docs/publishing.md.
import assert from "node:assert/strict";
import { openApp } from "./browserKit.mjs";

const app = await openApp(), { CUT_ASK, LARGE, LONG_ASK, plantLarge, REPEATED, repoName } = await app.load("/../tests/large.ts"), { t, read } = await app.team((t) => plantLarge(t));
/** Every record a group could touch, as it is stored. */
const stored = () => t.run(async (ctx) => Object.fromEntries(await Promise.all(["work_items", "events", "asks", "notices", "gh_activity"].map(async (x) => [x, await ctx.db.query(x).collect()]))));
const before = await stored();
const only = process.argv[2]; let failed = 0;
async function check(name, size, path, run) {
  if (only && !name.includes(only)) return;
  const { page, close } = await app.page(size, path);
  try { await ready(page); await run(page); console.log(`ok   ${size}: ${name}`); } catch (e) { failed++; console.log(`FAIL ${size}: ${name}\n     ${String(e.message).split("\n").slice(0, 12).join("\n     ")}`); } finally { await close(); await app.settle(); }
}
const ready = async (page) => { await page.locator("main").first().waitFor(); await page.waitForFunction(() => document.querySelector("main h1, main h2") && !document.querySelector(".waiting, .sk"), null, { timeout: 60_000 }); };
const until = async (f, what) => { for (let n = 0; n < 400; n++) { if (await f()) return; await new Promise((r) => setTimeout(r, 50)); } assert.fail(`never happened: ${what}`); };
const button = (at, name, exact = true) => at.getByRole("button", { name, exact });
const texts = (at) => at.evaluateAll((l) => l.map((x) => x.textContent.trim()));
const inView = (page, sel) => page.locator(sel).evaluateAll((l) => l.filter((x) => { const b = x.getBoundingClientRect(); return !(b.height > 0 && b.top >= 0 && b.bottom <= innerHeight); }).map((x) => x.textContent.trim()));

// ---- nothing grows with the team ----------------------------------------------

const PAGES = ["/", "/asks", "/activity", "/activity?days=0", "/projects", "/projects/large-0", "/projects/large-0/manage", "/p/large-0", "/p/large-0/knowledge", "/p/large-0/people", "/backlogs", "/knowledge", "/knowledge/pages", "/knowledge/map", "/knowledge/changes", "/knowledge/history", "/knowledge/sources", "/unannounced", "/people", "/people/sam-demo", "/repos", `/repos/${repoName(7)}`, "/done", "/safeguards", "/safeguards/repos", "/safeguards/changes", "/automations", "/approvals", "/text", "/a/x0000"];
for (const size of ["desktop", "phone"]) for (const path of PAGES) await check(`${path} stays bounded and fits`, size, path, async (page) => {
  assert.doesNotMatch(await page.locator("main").first().innerText(), /There is no page here|not found|could not be shown/i, "the page is not there");
  const m = await page.evaluate((own) => ({ tall: document.documentElement.scrollHeight, many: document.querySelectorAll("*").length, wide: document.documentElement.scrollWidth - own, out: [...document.querySelectorAll("main *")].filter((x) => { const b = x.getBoundingClientRect(); return b.width > 0 && b.right > own + 1 && !x.closest(".subnav, .tabs, .scroll, svg, .tbl, pre, .diagram, .textview"); }).slice(0, 3).map((x) => `${x.tagName}.${x.className}`) }), page.viewportSize().width);
  assert.ok(m.tall < (size === "phone" ? 16_000 : 9_000), `the page is ${m.tall} pixels tall`);
  assert.ok(m.many < 4_000, `the page has ${m.many} elements`);
  assert.ok(m.wide <= 0, `the page is ${m.wide} pixels too wide`); assert.deepEqual(m.out, [], "something runs out of the page");
});

// ---- finding the way ------------------------------------------------------------

for (const height of [900, 600]) await check(`every page and the account are in reach at ${height} pixels, and what is open is marked once`, "desktop", `/repos/${repoName(7)}`, async (page) => {
  await page.setViewportSize({ width: 1440, height }); await page.locator(".side a.sub").waitFor();
  assert.deepEqual(await inView(page, ".side > a, .side > .search, .side .acct"), [], "in the sidebar, but out of view");
  assert.ok(await page.locator(".side a").count() < 20, "the sidebar lists the whole workspace");
  const on = page.locator(".side a[aria-current]"); assert.equal(await on.count(), 1); assert.equal(await on.textContent(), repoName(7));
  assert.match(await page.locator('.side a[href="/repos"]').textContent(), new RegExp(`${(await read("repo.list")).known}$`));
});
await check("More holds the long lists as pages of their own", "phone", "/", async (page) => {
  await button(page, "More").tap(); const sheet = page.locator(".sheet"); await sheet.waitFor();
  assert.ok(await sheet.locator("a").count() < 14, "the sheet lists the whole workspace");
  await sheet.getByRole("link", { name: /^Repositories/ }).tap(); await page.getByRole("heading", { name: /^Repositories/ }).waitFor();
});
await check("a repository is found by typing, and all of them by the keyboard", "desktop", "/repos", async (page) => {
  const rows = page.locator(".index li"), total = (await read("repo.list")).total; assert.equal(await rows.count(), 50);
  await page.locator(".moreline button").focus(); await page.keyboard.press("Enter"); await until(async () => (await rows.count()) === total, "every repository");
  const names = await texts(rows.locator("b")); assert.equal(new Set(names).size, total); assert.deepEqual(names, [...names].sort());
  await until(() => page.evaluate(() => document.activeElement?.closest(".moreline") !== null), "the keyboard stays where the button was");
  assert.match(await page.locator(".moreline").innerText(), new RegExp(`All ${total} repositories`));
  const box = page.getByRole("searchbox", { name: "Search repositories" }); await box.fill("legacy clients"); await until(async () => (await rows.count()) === 1, "one match");
  assert.match(page.url(), /q=legacy/); await box.fill("zzqqxx"); await page.getByText("Nothing matches “zzqqxx”").waitFor(); await button(page, "Clear the search", true).first().click(); await until(async () => (await rows.count()) >= 50, "the list again");
});
await check("the list of work goes on without a gap, and keeps every place", "desktop", "/", async (page) => {
  const rows = page.locator(".srow"); assert.equal(await rows.count(), 50); await page.locator(".moreline button").first().click(); await until(async () => (await rows.count()) === 150, "the next part");
  assert.deepEqual(await texts(page.locator(".srow .rank")), Array.from({ length: 150 }, (_, n) => String(n + 1)));
  assert.ok(await page.locator(".done-today li").count() <= 5, "finished work fills the page"); assert.match(await page.locator(".done-today").innerText(), /\d+/); await page.locator('.done-today a[href="/done"]').waitFor();
});

// ---- questions --------------------------------------------------------------------

for (const size of ["desktop", "phone"]) {
  await check("a long question is read to its end before it can be answered", size, "/asks", async (page) => {
    const q = page.locator("#q-lq0"), open = button(q, "Read all of it"); await open.waitFor();
    assert.equal(await q.getByRole("textbox").count() + await button(q, "Yes").count(), 0, "it can be answered unread");
    await open.focus(); await page.keyboard.press("Enter"); await button(q, "Show less").waitFor();
    assert.equal(await q.locator(".words").textContent(), LONG_ASK);
    const hidden = await q.locator(".words").evaluate((e) => e.scrollHeight - e.clientHeight); assert.ok(hidden <= 1, "some of it is cut off");
    assert.ok(await button(q, "Yes").count() + await q.getByRole("textbox").count() > 0, "there is no way to answer");
    assert.equal(await q.locator(".words a").count(), 9, "addresses can be pressed");
  });
  await check("the same on Now, where the card is small", size, "/", async (page) => {
    if (size === "phone") await page.getByRole("button", { name: /^Show: Should the nightly import/ }).tap();
    const card = page.locator(".ycard", { hasText: "Should the nightly import" }); await button(card, "Read all of it").click();
    assert.equal(await card.locator(".words").textContent(), LONG_ASK); await button(card, "Copy").waitFor();
    assert.deepEqual(await card.locator(".words a").evaluateAll((l) => [...new Set(l.map((x) => getComputedStyle(x).display))]), ["inline"], "an address breaks its sentence apart");
  });
}
await check("a question whose end was lost says so, and asks for the rest before an answer", "desktop", "/asks", async (page) => {
  const q = page.locator("#q-lq1"); await q.getByText("The end of this was not saved.").waitFor(); assert.equal(await q.locator(".words").first().textContent(), CUT_ASK);
  assert.equal(await button(q, "Yes").count(), 0); await button(q, "Answer anyway").click(); assert.ok(await button(q, "Yes").count() + await q.getByRole("textbox").count() > 0);
});

// ---- repeated entries, each still there ----------------------------------------------

await check("a batch is one row that opens to every original and closes again", "desktop", "/activity", async (page) => {
  const row = page.locator(".logl > li.bulk", { hasText: "Sam" }).filter({ hasText: `marked ${REPEATED.batch} assignments done` }), show = button(row, `Show all ${REPEATED.batch}`); await show.waitFor();
  assert.equal(await row.count(), 1); assert.equal(await show.getAttribute("aria-expanded"), "false"); await show.focus(); await page.keyboard.press("Enter");
  assert.equal(await row.locator(".each li").count(), REPEATED.batch); assert.equal(new Set(await row.locator(".each a").evaluateAll((l) => l.map((a) => a.getAttribute("href")))).size, REPEATED.batch);
  await page.getByText("Stopped: the import needs a decision").waitFor(); assert.equal(await page.locator(".bulk", { hasText: "changed the details of 3 assignments" }).count(), 2, "the report splits the changes around it");
  await button(page, "Load older").click(); await until(async () => (await page.locator(".logl > li").count()) > 60, "older entries"); assert.equal(await row.locator(".each li").count(), REPEATED.batch, "it stays open");
  await button(row, "Show less").click(); assert.equal(await row.locator(".each").count(), 0);
  await page.getByRole("searchbox", { name: "Search activity" }).fill("needs a decision"); await until(async () => (await page.locator(".logl > li").count()) === 1, "the one report");
});
await check("one question to two people is one card with both of them on it", "desktop", "/asks", async (page) => {
  const card = page.locator("#q-lg0"); await card.waitFor(); assert.equal(await page.getByText("May the old import be switched off on Friday?").filter({ visible: true }).count(), 1);
  const who = card.locator(".each > li"); assert.equal(await who.count(), 2); assert.match(await who.nth(0).innerText(), /Jordan[\s\S]*No answer yet/); assert.match(await who.nth(1).innerText(), /Sam[\s\S]*Yes\. Nobody uses it now/);
  assert.equal(await button(card, "Take it back from Jordan").count(), 1); assert.equal(await card.getByRole("button", { name: /^Take it back/ }).count(), 1, "only what is still open can be taken back");
});
for (const size of ["desktop", "phone"]) await check("branches that only carry pictures are behind one line, each with its actions", size, "/unannounced", async (page) => {
  const fold = page.locator("details.fold", { hasText: "Screenshot branches" }), line = fold.locator("summary"); await line.waitFor();
  assert.match(await page.locator("h1").innerText(), new RegExp(String((await read("branch.list")).total))); assert.match(await line.innerText(), new RegExp(String(REPEATED.shots)));
  assert.equal(await page.getByText(/^pr-screenshots-/).filter({ visible: true }).count(), 0); await line.focus(); await page.keyboard.press("Enter");
  const rows = fold.locator(".loose-l > li"); await until(async () => (await rows.count()) === REPEATED.shots, "all of them"); assert.equal(await button(fold, "Hide").count(), REPEATED.shots); assert.equal(await fold.locator(".loose-l .field").count(), REPEATED.shots); assert.equal(await fold.locator("h3").count(), 4);
});
await check("many repositories read in a row are one line of news", "desktop", "/", async (page) => {
  const g = page.locator(".ngroup button"); await g.first().waitFor(); const n = Number(/Read (\d+) repositories/.exec(await g.first().innerText())[1]); assert.ok(n >= REPEATED.sources); await g.first().focus(); await page.keyboard.press("Enter"); assert.equal(await page.locator(".ngroup li").count(), n); assert.equal(await g.first().getAttribute("aria-expanded"), "true");
});

// ---- choosing one out of many ------------------------------------------------------------

for (const size of ["desktop", "phone"]) await check("a new assignment can name any repository and any assignment to wait for", size, "/repos", async (page) => {
  await page.locator(".barcta").click(); const box = page.locator("dialog"); await box.locator("#n-title").fill("Write the closing report of the year"); await box.locator("summary").click();
  await box.locator("#n-repo").click(); await page.keyboard.type("legacy clients"); await until(async () => (await box.locator(".pickbox [role=option]").count()) === 1, "one repository"); await page.keyboard.press("Escape"); assert.equal(await box.count(), 1, "Escape closes the choices, not the form"); assert.equal(await box.locator(".pickbox [role=option]").count(), 0);
  await box.locator("#n-repo").click(); await page.keyboard.type("legacy clients"); await until(async () => (await box.locator(".pickbox [role=option]").count()) === 1, "one repository"); await page.keyboard.press("Enter"); assert.equal(await box.locator("#n-repo").inputValue(), repoName(7));
  await box.locator("#n-after").click(); await page.keyboard.type(`step ${LARGE.open - 1}`); await until(async () => /step 639/.test((await texts(box.locator(".pickbox [role=option]")))[0] ?? ""), "the assignment far down the list"); await box.locator(".pickbox [role=option]").first().click();
  assert.match(await box.locator("#n-after").innerText(), /step 639/); assert.equal(await box.locator("#n-title").inputValue(), "Write the closing report of the year");
  assert.ok(await box.locator(".modal").evaluate((e) => e.scrollWidth <= e.clientWidth), "the form fits");
});

if (!only) { try { assert.deepEqual(await stored(), before); console.log("ok   looking at everything, opening and closing groups changed no record"); } catch { failed++; console.log("FAIL a record changed by looking at it"); } }

// ---- changes, last, because they change it for everyone after them -----------------------------

await check("asking for the lost end of a question sends one, and taking one back leaves the other person’s answer", "desktop", "/asks", async (page) => {
  await button(page.locator("#q-lq1"), "Ask Sam for the rest").click(); await page.getByText("Sam was asked for the rest").waitFor();
  assert.equal((await read("ask.list", { side: "waiting" })).asks.filter((a) => a.to === "sam-demo" && a.text.includes("arrived without its end")).length, 1); assert.equal((await read("ask.show", { ask: "lq1" })).ask.state, "open");
  await button(page, "Take it back from Jordan").click(); await until(async () => (await read("ask.show", { ask: "lg0" })).ask.state === "withdrawn", "taken back"); assert.equal((await read("ask.show", { ask: "lg1" })).ask.state, "yes");
});
await t.run(async (ctx) => {
  const now = Date.now(), tenant = "example-org", said = { approvalId: "plong", op: "ask.clear", argsJson: JSON.stringify({ ask: "lp0" }), text: "May an agent carry out this question from jordan-demo? “Should the nightly import… [cut, the whole text is under Questions]”", why: "A person decides because it is about merging, releasing or production.", link: "/asks" };
  await ctx.db.insert("asks", { askId: "lp0", fromActor: "jordan-demo/codex", fromLogin: "jordan-demo", to: "alex-demo", text: LONG_ASK, tenant, state: "open", createdAt: now, updatedAt: now, handling: { state: "person", login: "alex-demo", version: 1, lapses: 0, nudges: 1, why: ["release"], approvalId: "plong" } });
  await ctx.db.insert("approvals", { tenant, ...said, byActor: "jordan-demo/codex", byLogin: "alex-demo", state: "open", at: now });
});
for (const size of ["desktop", "phone"]) await check("letting an agent carry out a long question needs all of it read, at the address the news leads to", size, "/approvals/plong", async (page) => {
  const card = page.locator(".ycard"); await button(card, "Read all of it").waitFor(); assert.equal(await card.count(), 1); assert.equal(await button(card, "Let an agent do it").count(), 0, "it can be agreed to unread");
  await button(card, "Read all of it").click(); assert.equal(await card.locator(".words").textContent(), LONG_ASK); await button(card, "Let an agent do it").waitFor(); await button(card, "Refuse").waitFor();
});
await check("a row far down moves by its place in the whole list", "desktop", "/", async (page) => {
  await page.locator(".moreline button").first().click(); await until(async () => (await page.locator(".srow").count()) === 150, "the next part");
  const title = await page.locator(".srow .what").nth(99).textContent(); await page.locator(".grip").nth(99).focus(); await page.keyboard.press("ArrowUp");
  await until(async () => (await read("stack.list", { limit: 200 })).items[98].title === title, "place 99");
});

const unknown = [...new Set(app.errors)].filter((e) => !/404|favicon/.test(e)); if (unknown.length) { failed++; console.log("FAIL console:", unknown.slice(0, 5)); }
await app.stop(); console.log(failed ? `${failed} failed` : "Large workspace browser verification passed"); process.exit(failed ? 1 : 0);
