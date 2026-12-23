// Run with: node tests/workspace.browser.mjs
// A project as the place to work, in the real app on the real rules: opening
// and choosing one, its own order, what an agent suggests, and what is known.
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
  await check("what an agent suggests changes nothing until a person agrees, and Undo takes it back", size, "/", async ({ page, agent, plan, read }) => {
    const before = await plan(), other = await plan("paywall"), items = (await read("project.plan", { project: "offline-reader" })).items;
    await agent("project.move", { id: items[6].id, to: 2, why: "Two people asked for it" });
    await page.goto(`${app.base}/p/offline-reader`); await page.locator(".planbody").first().waitFor(); assert.deepEqual(await rows(page), before);
    if (size === "phone") await button(page, /One thing here needs you/, false).click();
    const card = page.locator(".ycard"); await card.getByText("Two people asked for it").waitFor(); await button(card, "Move it").click();
    const want = [...before]; want.splice(1, 0, want.splice(6, 1)[0]);
    await until(async () => (await rows(page)).join() === want.join(), "the new order on the page"); assert.deepEqual(await plan(), want); assert.deepEqual(await plan("paywall"), other);
    await button(page, "Undo").click(); await until(async () => (await rows(page)).join() === before.join(), "the old order"); assert.deepEqual(await plan(), before);
  });
  await check("known pages say where they come from and how far to trust them", size, "/p/offline-reader/knowledge", async ({ page, read }) => {
    await page.locator(".srcs li").first().waitFor(); const known = await read("project.knowledge", { project: "offline-reader" });
    assert.equal(await page.locator(".srcs li").count(), known.pages.length); assert.equal(await page.locator(".srcs .chip1").count(), known.pages.length, "each says how far to trust it");
    await button(page, /^To check/, false).click(); await until(async () => (await page.locator(".srcs li").count()) === known.counts.check, "only what to check");
    await page.getByLabel("Ask about Offline reader").fill("How does offline reading work?"); await button(page, "Ask").click(); await page.getByRole("region", { name: "Answer" }).getByRole("link").first().waitFor();
  });
}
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
