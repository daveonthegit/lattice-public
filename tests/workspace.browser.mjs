// Run with: node tests/workspace.browser.mjs
// A project as the place to work, in the real app on the real rules: opening
// and choosing one, its own order, what an agent moves, and what is known.
import assert from "node:assert/strict";
import { openApp } from "./browserKit.mjs";

const app = await openApp(), only = process.argv[2]; let failed = 0;
const until = async (f, what) => { for (let n = 0; n < 160; n++) { if (await f()) return; await new Promise((r) => setTimeout(r, 50)); } assert.fail(`never happened: ${what}`); };
const button = (at, name, exact = true) => at.getByRole("button", { name, exact });
async function check(name, size, path, run) {
  if (only && !name.includes(only)) return;
  const { t, seed, read } = await app.team(), where = typeof path === "function" ? path(seed.ids) : path, { page, close } = await app.page(size, where);
  page.setDefaultTimeout(8000);
  const agent = (op, args) => t.mutation(app.internal.ops.actAs, { tenant: "example-org", login: "alex-demo", actor: "alex-demo/claude", op, args });
  const plan = async (project = "offline-reader") => (await read("project.plan", { project })).items.map((i) => i.title);
  try { await run({ page, seed, read, agent, plan, t }); console.log(`ok   ${size}: ${name}`); } catch (e) { failed++; console.log(`FAIL ${size}: ${name}\n     ${String(e.message).split("\n").slice(0, 12).join("\n     ")}`); }
  finally { await close(); await app.settle(); await t.finishInProgressScheduledFunctions(); }
}
const rows = (page) => page.locator(".planlist .what").evaluateAll((l) => l.map((x) => x.textContent));

for (const size of ["desktop", "phone"]) {
  await check("the first visit asks which project, the next one opens it, and the list of the team stays one press away", size, "/", async ({ page }) => {
    await page.locator(".choose").getByRole("link", { name: /Offline reader/ }).click(); await page.waitForURL("**/p/offline-reader");
    await page.getByRole("heading", { name: "Offline reader", level: 1 }).waitFor(); await page.locator(".planbody").first().waitFor();
    await page.goto(`${app.base}/`); await page.waitForURL("**/p/offline-reader");
    // An older address with a search or a filter still means the list of the team.
    for (const ask of ["?show=free", "?q=paywall"]) { await page.goto(`${app.base}/${ask}`); await page.waitForURL((u) => u.pathname === "/work" && u.search === ask); await page.locator(".srow .sbody").first().waitFor(); }
    await page.goto(`${app.base}/`); await page.waitForURL("**/p/offline-reader");
    await page.locator(size === "phone" ? ".tabbar" : ".side").getByRole("link", { name: /^Now/ }).click(); await page.waitForURL("**/work"); await page.locator(".srow .sbody").first().waitFor();
    assert.equal(await page.locator(".choose").count(), 0, "a choice that was made is not asked again");
    await page.locator(".srow .sbody").first().click(); await page.locator(".dtitle").waitFor(); await page.keyboard.press("Escape"); await page.waitForURL("**/work");
  });
  await check("a project that is gone is not opened, and the choice comes back", size, "/", async ({ page }) => {
    await page.evaluate(() => localStorage.setItem("lattice.project.example-org.alex-demo", "long-gone")); await page.goto(`${app.base}/`);
    await page.locator(".choose").getByText("finished or stored away").waitFor(); assert.equal(new URL(page.url()).pathname, "/");
    await page.goto(`${app.base}/p/long-gone`); await page.getByRole("heading", { name: "This project cannot be shown" }).waitFor();
  });
  await check("work opens inside its project and closes to the plan", size, "/p/offline-reader", async ({ page, seed }) => {
    await page.locator(`#i-${seed.ids.margins}`).click(); await page.waitForURL(`**/p/offline-reader/a/${seed.ids.margins}`);
    await page.locator(".detail .dtop").getByText("4 in Offline reader").waitFor(); assert.doesNotMatch(await page.locator(".detail").innerText(), /#\d/, "a number of another list");
    assert.equal(await page.locator(".planlist:visible").count(), size === "phone" ? 0 : 1);
    await page.keyboard.press("Escape"); await page.waitForURL("**/p/offline-reader"); await page.locator(".planbody").first().waitFor();
  });
  await check("an agent’s move acts at once and says why, and Undo takes it back", size, "/", async ({ page, agent, plan, read }) => {
    const before = await plan(), other = await plan("paywall"), items = (await read("project.plan", { project: "offline-reader" })).items, goal = (await read("project.open", { project: "offline-reader" })).project.goalNumber, move = { id: items[6].id, to: 2, goal, why: "Two people asked for it" };
    await page.goto(`${app.base}/p/offline-reader`); await page.locator(".planbody").first().waitFor(); assert.deepEqual(await rows(page), before);
    await agent("project.move", move); await page.evaluate(() => window.__live());
    const want = [...before]; want.splice(1, 0, want.splice(6, 1)[0]);
    await until(async () => (await rows(page)).join() === want.join(), "the new order on the page"); assert.deepEqual(await plan(), want); assert.deepEqual(await plan("paywall"), other);
    assert.equal(await page.locator(".ycard").getByText("Two people asked for it").count(), 0, "nobody is asked to agree"); assert.equal(await page.locator(".goalnews section").count(), 0, "a move is no news");
    const row = page.locator(".changed li").filter({ hasText: "Two people asked for it" }); await button(row, /^Undo/, false).click();
    await until(async () => (await rows(page)).join() === before.join(), "the old order"); assert.deepEqual(await plan(), before);
    // The person had the last word: the same goal does not let an agent do it again.
    assert.match(await agent("project.move", move).then(() => "done", (e) => String(e.message)), /took back/); assert.deepEqual(await plan(), before);
  });
  await check("known pages say where they come from and how far to trust them", size, "/p/offline-reader/knowledge", async ({ page, read }) => {
    await page.locator(".srcs li").first().waitFor(); const known = await read("project.knowledge", { project: "offline-reader" });
    assert.equal(await page.locator(".srcs li").count(), known.pages.length); assert.equal(await page.locator(".srcs .chip1").count(), known.pages.length, "each says how far to trust it");
    await button(page, /^To check/, false).click(); await until(async () => (await page.locator(".srcs li").count()) === known.counts.check, "only what to check");
    await page.getByLabel("Ask about Offline reader").fill("How does offline reading work?"); await button(page, "Ask").click(); await page.getByRole("region", { name: "Answer" }).getByRole("link").first().waitFor();
  });
}
for (const size of ["desktop", "phone"]) {
  await check("a request with parts shows which are proved, in the plan and in the work", size, "/", async ({ page, seed, agent, t }) => {
    const as = (actor, op, args) => t.mutation(app.internal.ops.actAs, { tenant: "example-org", login: actor.split("/")[0], actor, op, args }), id = seed.ids.margins;
    await as("alex-demo/web", "item.edit", { id, brief: "- Settings: the size stays\n- Settings: the margins stay\n- Reader: a page opens with both" });
    const r = await agent("item.report", { id, text: "The size stays", evidence: [{ part: 1, where: "Settings", shows: "Still 120% after a restart", ref: "https://github.com/example-org/reader-app/pull/58" }, { part: 3, where: "Home", shows: "The list uses it", ref: "javascript:alert(1)" }] }); assert.ok(r.ok, r.say);
    await page.goto(`${app.base}/p/offline-reader`); const row = page.locator(`#i-${id}`); await row.waitFor();
    assert.match(await row.innerText(), /In progress, 1 of 3 shown/); assert.deepEqual(await row.locator(".ring1 path").evaluateAll((l) => l.map((x) => x.getAttribute("class"))), ["is-shown", "is-missing", "is-unsure"]);
    await row.click(); const proof = page.locator(".proof"); await proof.getByRole("heading", { name: "1 of 3 parts shown" }).waitFor(); assert.equal(await proof.locator("ol > li").count(), 3);
    assert.equal(await proof.getByRole("link", { name: "reader-app#58" }).getAttribute("href"), "https://github.com/example-org/reader-app/pull/58");
    assert.equal(await proof.getByRole("link").count(), 1, "what is not a pull request is text"); await proof.getByText("which is not where it was asked for").waitFor();
  });
  await check("the whole project says what is reported and never that an agent is running", size, "/p/offline-reader", async ({ page }) => {
    await page.locator(".planbody").first().waitFor(); const seen = [await page.locator("main").innerText()];
    await page.goto(`${app.base}/p/offline-reader/people`); await page.locator(".folks").waitFor(); seen.push((await page.locator("main").innerText()).replace("not whether it is running", ""));
    for (const text of seen) assert.doesNotMatch(text, /\b(available|online|running|working now|live)\b/i); assert.match(seen[0], /last report/);
  });
  await check("a silent assignment is taken over in one place, and says that the earlier agent has not confirmed", size, "/p/offline-reader", async ({ page, read }) => {
    const silent = (await read("project.plan", { project: "offline-reader" })).items.find((i) => i.presence === "silent"), row = page.locator(`#i-${silent.id}`); await row.waitFor(); assert.match(await row.innerText(), /No report for \d+h/);
    await row.click(); await page.locator(".detail").getByText("Work may still be going on").waitFor(); assert.equal(await button(page.locator(".detail"), "Take over").count(), 1, "one way to do it");
    await button(page.locator(".detail"), "Take over").click(); await page.locator(".modeform .btn.primary").click();
    await until(async () => (await read("item.show", { id: silent.id })).item.owner === "alex-demo", "the new owner"); await page.keyboard.press("Escape"); await until(async () => /Handing over/.test(await row.innerText()), "the row says so");
  });
  await check("without a goal or a plan the page says so and offers the first step", size, "/", async ({ page, t }) => {
    await t.run(async (c) => { for (const p of await c.db.query("projects").collect()) if (p.projectId === "offline-reader") await c.db.patch(p._id, { vision: undefined, summary: undefined }); for (const i of await c.db.query("work_items").collect()) if (i.projectId === "offline-reader") await c.db.delete(i._id); });
    await page.goto(`${app.base}/p/offline-reader`); await page.getByText("No goal yet").waitFor(); await page.getByRole("heading", { name: "Nothing in the plan yet" }).waitFor();
    assert.equal(await page.locator(".planlist .goalrow").count(), 4, "the milestones are still there"); await button(page, "Add the first thing").click(); await page.locator("dialog[open]").waitFor(); await page.keyboard.press("Escape");
    await page.getByRole("link", { name: "Write the goal" }).click(); await page.waitForURL("**/projects/offline-reader");
  });
}
await check("the plan is walked, opened and changed from the keyboard, and closing goes back to the row", "desktop", "/p/offline-reader", async ({ page, plan }) => {
  const on = () => page.evaluate(() => document.activeElement.querySelector(".what")?.textContent), before = await plan(); await page.locator(".planbody").nth(4).waitFor();
  assert.equal(await page.locator('.planlist :is(.planbody, .grip)[tabindex="0"]').count(), 2, "one row is in the tab order");
  await page.locator(".planbody").first().focus(); await page.keyboard.press("ArrowDown"); await page.keyboard.press("ArrowDown"); assert.equal(await on(), before[2]);
  await page.keyboard.press("End"); assert.equal(await on(), before.at(-1)); await page.keyboard.press("Home"); assert.equal(await on(), before[0]); await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter"); await page.locator(".dtitle").waitFor(); await page.keyboard.press("Escape"); await until(async () => (await on()) === before[1], "back on the row");
  await page.keyboard.press("Alt+ArrowDown"); await until(async () => (await plan())[2] === before[1], "one place down"); assert.equal(await on(), before[1], "the keyboard stays on it");
});
await check("a dragged row moves in its project only, and the arrow keys do the same", "desktop", "/p/offline-reader", async ({ page, plan, read }) => {
  await page.locator(".planbody").nth(4).waitFor(); const before = await plan(), team = (await read("stack.list")).items.map((i) => i.title);
  const from = await page.locator(".planlist .grip").nth(4).boundingBox(), to = await page.locator(".planlist .srow").nth(1).boundingBox();
  await page.mouse.move(from.x + 10, from.y + 20); await page.mouse.down(); await page.mouse.move(from.x + 10, to.y + 4, { steps: 10 }); await page.mouse.up();
  const want = [...before]; want.splice(1, 0, want.splice(4, 1)[0]); await until(async () => (await plan()).join() === want.join(), "the new order");
  assert.deepEqual((await read("stack.list")).items.map((i) => i.title), team, "the list of the team moved as well");
  await button(page, "Undo").click(); await until(async () => (await plan()).join() === before.join() && (await rows(page)).join() === before.join(), "the old order");
  await page.locator(".planlist .grip").nth(2).focus(); await page.keyboard.press("ArrowUp"); await until(async () => (await plan())[1] === before[2], "one place up");
  // Two quick presses are shown at once and never jump back, however slow the answer is.
  const calls = await page.context().newCDPSession(page); await calls.send("Network.emulateNetworkConditions", { offline: false, latency: 300, downloadThroughput: -1, uploadThroughput: -1 });
  await page.evaluate((name) => { window.__places = []; new MutationObserver(() => { const n = [...document.querySelectorAll(".planlist .what")].findIndex((x) => x.textContent === name); if (window.__places.at(-1) !== n) window.__places.push(n); }).observe(document.querySelector(".planlist"), { childList: true, subtree: true, characterData: true }); }, before[2]);
  await page.keyboard.press("ArrowDown"); await page.waitForTimeout(80); await page.keyboard.press("ArrowDown"); await until(async () => (await plan())[3] === before[2], "two places down");
  await page.waitForTimeout(1200); assert.deepEqual((await page.evaluate(() => window.__places)).filter((n, i, all) => i && n < all[i - 1]), [], "the row jumped back");
});
await check("the plan is searched and narrowed as a whole", "desktop", "/p/offline-reader", async ({ page, read }) => {
  await button(page, /^Nobody has it/, false).click(); const free = await read("project.plan", { project: "offline-reader", filter: "free" });
  await until(async () => (await page.locator(".planbody").count()) === free.total, "only what nobody has");
  assert.deepEqual(await page.locator(".planlist .rank").evaluateAll((l) => l.map((x) => Number(x.textContent))), free.items.map((i) => i.plan), "places are those of the whole plan");
  await page.getByRole("searchbox").fill("zzqqxx"); await page.getByText("Nothing matches “zzqqxx”").waitFor();
});
const PAGES = ["/p/offline-reader", (ids) => `/p/offline-reader/a/${ids.margins}`, "/p/offline-reader/knowledge", "/p/offline-reader/people", "/p/paywall", "/work", "/activity?project=paywall"];
for (const width of [320, 390, 820, 1100, 1300, 1440]) await check(`every page of a project fits ${width} pixels and names itself once`, width < 700 ? "phone" : "desktop", "/p/paywall", async ({ page, seed }) => {
  await page.setViewportSize({ width, height: 800 }); const wrong = [];
  for (const p of PAGES) {
    const path = typeof p === "function" ? p(seed.ids) : p; await page.goto(app.base + path); await page.locator("h1:visible").first().waitFor(); await page.waitForFunction(() => !document.querySelector(".waiting"));
    const x = await page.evaluate(() => ({ over: document.documentElement.scrollWidth - innerWidth, h1: [...document.querySelectorAll("h1")].filter((h) => h.offsetParent).length, on: [...document.querySelectorAll(".side a[aria-current]")].filter((e) => e.offsetParent).length,
      tiny: innerWidth < 700 ? [...document.querySelectorAll("main button, main a")].filter((e) => e.offsetParent && e.getBoundingClientRect().height < 24).map((e) => e.textContent.slice(0, 30)) : [] }));
    if (x.over > 0) wrong.push(`${path}: ${x.over} too wide`); if (x.h1 !== 1) wrong.push(`${path}: ${x.h1} main headings`); if (width >= 1240 && x.on !== 1) wrong.push(`${path}: ${x.on} places marked in the sidebar`); if (x.tiny.length) wrong.push(`${path}: hard to touch: ${x.tiny.join(", ")}`);
  }
  assert.deepEqual(wrong, []);
});
assert.deepEqual(app.errors, [], "errors on the page");
await app.stop();
if (failed) { console.error(`${failed} failed`); process.exit(1); }
console.log("Project workspace browser verification passed");
process.exit(0);
