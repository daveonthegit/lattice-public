// Run with: node tests/handoff.browser.mjs
// Work that starts, stops and changes hands while nobody is watching, as a
// person sees it: what will start it, whether its agent can be reached, who had
// it before, and what a person can do about it.
import assert from "node:assert/strict";
import { plantAlone } from "./alone.mjs";
import { openApp } from "./browserKit.mjs";

const app = await openApp(), only = process.argv[2]; let failed = 0;
const until = async (f, what) => { for (let n = 0; n < 160; n++) { if (await f()) return; await new Promise((r) => setTimeout(r, 50)); } assert.fail(`never happened: ${what}`); };
const button = (at, name, exact = true) => at.getByRole("button", { name, exact });
async function check(name, size, open, run) {
  if (only && !name.includes(only)) return;
  const { t, seed, read } = await app.team(), planted = await plantAlone(app, { t, seed }), at = `/p/offline-reader${open ? `/a/${seed.ids[open]}` : ""}`, { page, close } = await app.page(size, "/activity");
  page.setDefaultTimeout(8000);
  const show = async (id) => read("item.show", { id: seed.ids[id] });
  try { await run({ page, seed, read, show, t, ...planted, go: async (path = at) => { await page.goto(app.base + path); await page.locator("h1:visible").first().waitFor(); await page.waitForFunction(() => !document.querySelector(".waiting")); } }); console.log(`ok   ${size}: ${name}`); } catch (e) { failed++; console.log(`FAIL ${size}: ${name}\n     ${String(e.message).split("\n").slice(0, 12).join("\n     ")}`); }
  finally { await close(); await app.settle(); await t.finishInProgressScheduledFunctions(); }
}

for (const size of ["desktop", "phone"]) {
  await check("the plan says what starts each thing, what checks in and what stands still", size, "", async ({ page, seed, go }) => {
    await go(); const row = (id) => page.locator(`#i-${seed.ids[id]}`).innerText();
    assert.match(await row("missing"), /Waiting\s+for Sam’s gemini, last seen 3h ago/);
    assert.match(await row("covers"), /In progress, 2 of 3 shown[\s\S]*Jordan’s codex[\s\S]*checked in 2m ago/); assert.equal(await page.locator(`#i-${seed.ids.covers} .there`).count(), 1);
    assert.match(await row("clean"), /Blocked\s+Agents started this 3 times and none finished it/);
    // An agent that does not check in is never shown as if it did.
    assert.match(await row("margins"), /last report 35m ago/); assert.equal(await page.locator(`#i-${seed.ids.margins} .there`).count(), 0);
    const all = await page.locator("main").innerText(); assert.match(all, /gemini, away, last seen 3h ago|One thing here needs you/); assert.doesNotMatch(all, /was asked to stop/, "nobody has to confirm for an agent that checks in");
  });
  await check("work that was taken over says who had it, why it moved and what they left", size, "covers", async ({ page, go }) => {
    await go(); const holder = page.locator(".holder"); await holder.getByText("Jordan’s codex has this").waitFor();
    assert.match(await holder.innerText(), /Started by itself, checked in 2m ago\./); assert.match(await holder.innerText(), /Jordan’s codex took this over from your claude (at \d\d:\d\d|on \d+ \w+)\. Your claude was not reachable\. It stops when it checks in next\./);
    await page.locator(".proof").getByText("before the last commit").waitFor(); await page.getByText("Who had it before", { exact: true }).click();
    const tries = page.locator(".tries li"); assert.equal(await tries.count(), 1); assert.match(await tries.innerText(), /Your claude[\s\S]*Could not be reached any more[\s\S]*Last: The cover on the article page is kept[\s\S]*work\/covers at 4f1c9a2/);
  });
  await check("a person asks for it first, and the working agent keeps it until it answers", size, "covers", async ({ page, go, show, as, claims }) => {
    await go(); const detail = page.locator(".detail"); await button(detail, "Ask for it").click(); await page.getByLabel("Why you should have it").fill("I know this part"); await page.locator(".modeform .btn.primary").click();
    await detail.getByText("You asked for this").waitFor(); assert.match(await detail.innerText(), /Jordan’s codex keeps it until there is an answer/);
    const { item, requests } = await show("covers"), wanted = requests.find((r) => r.kind === "hand_over"); assert.equal(item.owner, "jordan-demo"); assert.equal(wanted.state, "open");
    await as("jordan-demo/codex", "request.answer", { request: wanted.id, answer: "done", note: "Pushed; only the setting is left" }, 0, claims.covers);
    await go(); await button(detail, "Accept").click(); await until(async () => (await show("covers")).item.owner === "alex-demo", "the new owner");
  });
  await check("a person takes it over at once, and what the earlier run still sends is refused", size, "covers", async ({ page, go, show, as, claims }) => {
    await go(); await button(page.locator(".detail"), "Take over now").click(); await page.locator(".modeform").getByText("stops when it checks in next").waitFor(); await page.locator(".modeform .btn.primary").click();
    await until(async () => (await show("covers")).item.owner === "alex-demo", "the new owner");
    await assert.rejects(as("jordan-demo/codex", "item.report", { id: (await show("covers")).item.id, text: "Too late" }, 0, claims.covers), /Stop here/);
    const { item, attempts } = await show("covers"); assert.equal(item.progress.text, "The list keeps its small covers too"); assert.deepEqual(attempts.map((a) => a.how), ["moved", "quiet"]);
    await page.locator(".holder").getByText(/You took this over from Jordan’s codex/).waitFor();
  });
  await check("what agents could not finish waits for a decision, and tries again only after one", size, "", async ({ page, go, show, seed }) => {
    await go(); if (size === "phone") await button(page, /One thing here needs you/, false).click();
    const card = page.locator(".ycard"); await card.getByText("Agents tried, none finished").waitFor(); await card.getByRole("link", { name: "Decide" }).click(); await page.waitForURL(`**/a/${seed.ids.clean}`);
    await page.getByText("Agents tried 3 times and none finished it").waitFor(); await page.getByText("Who had it before", { exact: true }).click(); assert.equal(await page.locator(".tries li").count(), 3); await page.locator(".tries").getByText("Not clear which articles count as old.").first().waitFor();
    assert.equal((await show("clean")).item.state, "blocked"); await button(page, "Let an agent try again").click(); await until(async () => (await show("clean")).item.state === "ready", "it can start again");
    await until(async () => !(await button(page, "Let an agent try again").count()), "the decision is made once");
  });
  await check("work of mine that starts by itself asks nothing of me, and I can do it by hand", size, "clean", async ({ page, go, show, seed, as, t }) => {
    await as("alex-demo/web", "item.unwait", { id: seed.ids.clean }); await as("alex-demo/web", "item.give", { id: seed.ids.clean, to: "me" });
    await t.run(async (c) => { for (const r of await c.db.query("runners").collect()) if (r.login === "alex-demo") await c.db.patch(r._id, { at: Date.now(), until: Date.now() + 300_000, itemId: undefined }); });
    await go(); await page.locator(".holder").getByText("Your claude is there and starts it by itself.").waitFor(); await page.getByText("Nothing to do here").waitFor(); assert.equal(await page.locator(".copyline:visible").count(), 0, "no command to paste");
    await button(page, "I do it myself").click(); await page.locator(".holder").getByText("You do this without an agent").waitFor(); assert.equal((await show("clean")).item.byHand, true);
    await button(page, "Let an agent do it").click(); await page.getByText("Nothing to do here").waitFor();
  });
  await check("someone asks for what my agent works on, and I decide", size, "clean", async ({ page, go, show, seed, as, take, t }) => {
    await as("alex-demo/web", "item.unwait", { id: seed.ids.clean }); await as("alex-demo/web", "item.give", { id: seed.ids.clean, to: "me" }); await as("alex-demo/web", "item.move", { id: seed.ids.clean, to: 1 });
    const mine = await take("alex-demo/claude", "desk-1001-claude", ["offline-reader"], 0); assert.equal(mine.id, seed.ids.clean);
    await as("sam-demo/web", "item.request", { id: seed.ids.clean, why: "I wrote the store" });
    await go(); const card = page.locator(".ycard"); await card.getByText("asks for this work").waitFor(); await card.getByText("I wrote the store", { exact: true }).waitFor(); await button(card, "Keep it").click();
    await page.getByLabel("Why do you keep it?").fill("Nearly done"); await button(card, "Send").click(); await until(async () => (await show("clean")).requests.find((r) => r.kind === "hand_over")?.state === "cannot", "the answer");
    assert.equal((await show("clean")).item.owner, "alex-demo"); void t;
  });
}
for (const width of [320, 390, 728, 1280, 1440]) for (const scheme of ["light", "dark"]) await check(`every new state fits ${width} pixels in ${scheme}`, width < 760 ? "phone" : "desktop", "", async ({ page, seed, go }) => {
  await page.setViewportSize({ width, height: 800 }); await page.emulateMedia({ colorScheme: scheme }); const wrong = [];
  for (const path of ["", ...["missing", "covers", "clean"].map((id) => `/a/${seed.ids[id]}`), "/people"]) {
    await go(`/p/offline-reader${path}`); await page.evaluate(() => document.querySelectorAll("details").forEach((d) => { d.open = true; }));
    const x = await page.evaluate(() => {
      // How much the colour of a text stands out from what is behind it.
      const rgb = (s) => (s.match(/[\d.]+/g) ?? []).map(Number), light = (c) => { const [r, g, b] = c.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
      const behind = (e) => { for (let n = e; n; n = n.parentElement) { const c = rgb(getComputedStyle(n).backgroundColor); if (c.length === 3 || c[3] === 1) return c.slice(0, 3); } return [255, 255, 255]; };
      const pale = [...document.querySelectorAll(".holder p, .tookover span, .tries :is(b, time, p, small), .standing b, .note-card p, .folkagent span, .keepready p")].filter((e) => e.offsetParent && e.textContent.trim()).filter((e) => { const a = light(rgb(getComputedStyle(e).color).slice(0, 3)), b = light(behind(e)); return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) < 4.5; }).map((e) => e.textContent.slice(0, 30));
      return { over: document.documentElement.scrollWidth - innerWidth, pale, small: innerWidth < 760 ? [...document.querySelectorAll(".detail .btn, .detail summary")].filter((e) => e.offsetParent && e.getBoundingClientRect().height < 44).map((e) => `${e.textContent.slice(0, 24)} ${e.getBoundingClientRect().height}`) : [] };
    });
    if (x.over > 0) wrong.push(`${path}: ${x.over} too wide`); if (x.pale.length) wrong.push(`${path}: hard to read: ${x.pale.join(" | ")}`); if (x.small.length) wrong.push(`${path}: hard to touch: ${x.small.join(" | ")}`);
  }
  assert.deepEqual(wrong, []);
});
assert.deepEqual(app.errors, [], "errors on the page");
await app.stop();
if (failed) { console.error(`${failed} failed`); process.exit(1); }
console.log("Handoff browser verification passed");
process.exit(0);
