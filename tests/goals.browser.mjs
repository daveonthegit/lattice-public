// Run with: node tests/goals.browser.mjs
// The goal of a project changes while someone looks at another page, at the
// project, or at nothing: who is told, what it says, and one step back.
import assert from "node:assert/strict";
import { openApp } from "./browserKit.mjs";

const app = await openApp(), only = process.argv[2]; let failed = 0;
const until = async (f, what) => { for (let n = 0; n < 160; n++) { if (await f()) return; await new Promise((r) => setTimeout(r, 50)); } assert.fail(`never happened: ${what}`); };
const button = (at, name, exact = true) => at.getByRole("button", { name, exact });
const OLD = "People can read on a train with no signal, and never lose their place", NEW = "Articles stay readable for a whole weekend without a connection", WHY = "Readers travel for whole weekends";
async function check(name, size, path, run) {
  if (only && !name.includes(only)) return;
  const { t, read } = await app.team(), { page, close } = await app.page(size, path);
  page.setDefaultTimeout(8000);
  const as = (actor, op, args) => t.mutation(app.internal.ops.actAs, { tenant: "example-org", login: actor.split("/")[0], actor, op, args });
  const plan = async () => (await read("project.plan", { project: "offline-reader" })).items.map((i) => i.title), goal = async () => (await read("project.open", { project: "offline-reader" })).project;
  /** What an agent does with a new goal: it says why, and which of its changes follow from it. */
  const change = async () => {
    const { revision } = await as("jordan-demo/codex", "project.goal", { project: "offline-reader", goal: NEW, why: WHY, revision: (await goal()).goalNumber }), items = (await read("project.plan", { project: "offline-reader" })).items;
    await as("jordan-demo/codex", "project.move", { id: items[6].id, to: 2, goal: revision, why: "A weekend needs this first", follows: revision });
    const made = await as("jordan-demo/codex", "item.add", { title: "Keep a weekend of articles", project: "offline-reader", brief: "Forty articles open", follows: revision });
    await page.evaluate(() => window.__live()); // the page hears of it without being opened again
    return { revision, moved: items[6], made: made.id };
  };
  try { await run({ page, read, as, plan, goal, change }); console.log(`ok   ${size}: ${name}`); } catch (e) { failed++; console.log(`FAIL ${size}: ${name}\n     ${String(e.message).split("\n").slice(0, 12).join("\n     ")}`); }
  finally { await close(); await app.settle(); await t.finishInProgressScheduledFunctions(); }
}

for (const size of ["desktop", "phone"]) {
  await check("a new goal is told on any page with its reason, and one step takes it back with what followed", size, "/work", async ({ page, plan, goal, change }) => {
    await page.locator(".srow .sbody").first().waitFor(); const before = await plan(), card = page.locator(".goalnews section"); assert.equal(await card.count(), 0);
    await change(); await card.getByText(NEW).waitFor(); assert.match(await card.innerText(), new RegExp(`Jordan’s codex, just now: ${WHY}\\.`));
    assert.equal(await page.locator(".goalnews").getAttribute("role"), "status", "it is read aloud and takes no focus"); assert.ok(!(await card.evaluate((x) => x.contains(document.activeElement))));
    if (size === "phone") for (const b of await card.locator("button, a").all()) { const r = await b.boundingBox(); assert.ok(r.height >= 44 && r.width >= 44, "large enough to touch"); }
    await button(card, "Undo").click(); await until(async () => (await goal()).goal === OLD, "the old goal"); assert.deepEqual(await plan(), before); await card.waitFor({ state: "detached" });
    // Undo can itself be undone, and brings all of it again.
    const toast = page.locator(".toast"); await toast.getByText("2 changes went back with it").waitFor(); await button(toast, "Undo").click(); await until(async () => (await goal()).goal === NEW, "the new goal again"); assert.equal((await plan()).length, before.length + 1);
    await page.waitForTimeout(400); assert.equal(await card.count(), 0, "what this person did is no news to them");
  });
  await check("the news stays until it was read, and is then gone everywhere", size, "/work", async ({ page, read, change }) => {
    await page.locator(".srow .sbody").first().waitFor(); await change(); const card = page.locator(".goalnews section"); await card.waitFor();
    await page.goto(`${app.base}/knowledge`); await card.waitFor(); await button(card, "I have read it").click(); await card.waitFor({ state: "detached" });
    await until(async () => !(await read("inbox.list")).goals.length, "it is read"); await page.reload(); await page.locator("h1").first().waitFor(); await page.waitForTimeout(400); assert.equal(await card.count(), 0);
  });
  await check("the page of the project says it in place, with what followed, and no card covers it", size, "/p/offline-reader", async ({ page, read, plan, change }) => {
    const aim = page.locator(".purpose .aim"), before = await plan(); await aim.getByText(OLD).waitFor();
    await change(); await aim.getByText(NEW).waitFor(); await page.locator(".aimwhy").getByText(`Jordan’s codex changed this just now: ${WHY}.`).waitFor();
    await until(async () => !(await read("inbox.list")).goals.length, "seen here is read"); assert.equal(await page.locator(".goalnews section").count(), 0);
    await button(page, "2 changes followed").click(); const more = page.locator(".followed"); await more.getByText(OLD).waitFor(); assert.deepEqual(await more.locator("li small").allInnerTexts(), ["Moved", "Added"]);
    await button(page.locator(".purpose"), "Undo").click(); await aim.getByText(OLD).waitFor(); assert.deepEqual(await plan(), before); await page.locator(".aimwhy").getByText("You put this goal back just now.").waitFor();
    assert.equal(await page.evaluate(() => document.activeElement?.textContent), "Use the new goal", "the keyboard stays where it was");
    await button(page.locator(".purpose"), "Use the new goal").click(); await aim.getByText(NEW).waitFor(); await until(async () => (await plan()).length === before.length + 1, "what followed is there again");
  });
  await check("work somebody started stays when the goal goes back, and the page says so", size, "/p/offline-reader", async ({ page, as, plan, change }) => {
    const { made } = await change(); await as("sam-demo/gemini", "item.start", { id: made });
    const box = page.locator(".purpose"); await box.getByText(NEW).waitFor(); await button(box, "Undo").click(); await box.getByText(OLD).waitFor();
    await box.getByText("Keep a weekend of articles stays, because somebody has started on it.").waitFor(); assert.ok((await plan()).includes("Keep a weekend of articles"));
  });
  await check("a goal that kept its words says that something else changed, and offers no old goal", size, "/p/offline-reader", async ({ page, as, goal }) => {
    await as("jordan-demo/codex", "project.goal", { project: "offline-reader", goal: OLD, notGoals: ["Video"], why: "Audio is wanted after all", revision: (await goal()).goalNumber }); await page.evaluate(() => window.__live());
    await page.locator(".aimwhy").getByText("Jordan’s codex changed what this includes just now: Audio is wanted after all.").waitFor(); assert.equal(await page.locator(".aimacts button").count(), 1, "only Undo");
  });
  await check("whoever changes the goal by hand says why, and its story is kept", size, "/projects/offline-reader", async ({ page, goal, read }) => {
    await button(page, "Change the goal").click(); await page.getByLabel("What is true when it is finished").fill(NEW); await button(page, "Save the goal").click();
    await page.getByRole("alert").getByText("Fill in “Why it changes”.").waitFor(); assert.equal((await goal()).goal, OLD);
    await page.getByLabel("Why it changes").fill(WHY); await button(page, "Save the goal").click(); await until(async () => (await goal()).goal === NEW, "the new goal");
    await page.locator(".aimwhy").getByText(`You changed this just now: ${WHY}.`).waitFor(); await page.getByText("How the goal changed").click(); await page.locator(".oldgoals").getByText(OLD).waitFor(); assert.equal((await read("goal.list", { project: "offline-reader" })).changes[0].why, WHY);
  });
}
for (const [what, w] of [["320 wide", 320], ["728 wide", 728], ["1280 wide", 1280]]) await check(`nothing is cut off at ${what}`, "desktop", "/work", async ({ page, change }) => {
  await page.setViewportSize({ width: w, height: 800 }); await change(); const card = page.locator(".goalnews section"); await card.waitFor(); await page.waitForTimeout(400);
  const r = await card.boundingBox(); assert.ok(r.x >= 0 && r.x + r.width <= w && r.y >= 0, JSON.stringify(r));
  await card.getByRole("link", { name: "See the plan" }).click(); await page.locator(".aimacts").waitFor(); await button(page, "2 changes followed").click(); await page.waitForTimeout(300);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "no sideways scrolling");
});
await app.stop();
if (app.errors.length) { failed++; console.log(`FAIL the page reported: ${app.errors.join("; ")}`); }
process.exit(failed ? 1 : 0);
