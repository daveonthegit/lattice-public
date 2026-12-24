// Run with: node tests/merging.browser.mjs
// What stands between finished work and its merge, as a person sees it: which
// proof is missing, who may decide, and the rules of one project. GitHub is
// only simulated, and nothing is merged anywhere.
import assert from "node:assert/strict";
import { openApp } from "./browserKit.mjs";

const app = await openApp(), only = process.argv[2], A = "a".repeat(40), B = "b".repeat(40), URL = "https://github.com/example-org/reader-app/pull/64"; let failed = 0;
const until = async (f, what) => { for (let n = 0; n < 160; n++) { if (await f()) return; await new Promise((r) => setTimeout(r, 50)); } assert.fail(`never happened: ${what}`); };
const button = (at, name, exact = true) => at.getByRole("button", { name, exact });
async function check(name, size, path, run) {
  if (only && !name.includes(only)) return;
  const { t, seed, read } = await app.team(), id = seed.ids.margins, claude = "alex-demo/claude";
  const as = async (actor, op, args) => { const r = await t.mutation(app.internal.ops.actAs, { tenant: "example-org", login: actor.split("/")[0], actor, op, args }).catch((e) => (typeof e.data === "string" ? JSON.parse(e.data) : e.data)); return r; };
  const ok = async (r) => { const got = await r; assert.ok(got.ok, got.say); return got; };
  const me = (op, args) => ok(t.mutation(app.api.ops.act, { session: seed.session, op, args }));
  const github = {
    pr: (action, headSha = A, more = {}) => t.mutation(app.internal.github.processEvent, { event: { kind: "pr", action, owner: "example-org", repo: "reader-app", number: 64, url: URL, title: "Keep your margins", branch: "work/margins", author: "alex-demo", headSha, merged: false, base: "main", ...more } }),
    check: (name, conclusion = "success", sha = A) => t.mutation(app.internal.github.recordSignal, { signal: { kind: "check", owner: "example-org", repo: "reader-app", sha, name, conclusion } }),
  };
  /** One part shown with pictures, one that nobody could check, everything else in order. */
  const ready = async (last = { part: 2, unchecked: "No tablet here to try it on" }) => {
    await me("item.edit", { id, brief: "- Settings: the margins stay after a restart\n- Tablet: a page opens with them" });
    await github.pr("opened");
    await ok(as(claude, "item.report", { id, text: "Margins are kept", commit: A, pr: URL, evidence: [{ part: 1, where: "Settings", shows: "Still wide after a restart", before: "https://example.com/before.png", after: "https://example.com/after.png" }, last] }));
    await ok(as(claude, "change.report", { repo: "reader-app", sha: A, base: "0".repeat(40), item: id, risk: "normal", files: ["src/reader/Page.tsx"], rows: ["tests_kept", "silenced", "commands", "break_once", "clean_runs", "bounds"].map((k) => ({ id: k, state: "ok", text: `${k} is in order.` })) }));
    await ok(as("jordan-demo/codex", "change.review", { repo: "reader-app", sha: A, verdict: "pass", note: "Read both settings" }));
    await github.check("lattice-safeguards"); await github.check("test");
  };
  const { page, close } = await app.page(size, "/people"); page.setDefaultTimeout(8000);
  const go = (to) => page.goto(app.base + to.replace("$id", id)), live = () => page.evaluate(() => window.__live()), rules = async () => (await read("project.open", { project: "offline-reader" })).project.merging;
  try { await run({ t, page, id, claude, as, ok, me, read, github, ready, go, live, rules, open: () => go(path) }); console.log(`ok   ${size}: ${name}`); } catch (e) { failed++; console.log(`FAIL ${size}: ${name}\n     ${String(e.message).split("\n").slice(0, 12).join("\n     ")}`); }
  finally { await close(); await app.settle(); await t.finishInProgressScheduledFunctions(); }
}
const line = (page, id) => page.locator(`.merging [data-line="${id}"]`);
const touchable = async (at) => { for (const b of await at.all()) { const r = await b.boundingBox(); assert.ok(r.height >= 44, `large enough to touch: ${await b.innerText()} is ${r.height}`); } };

for (const size of ["desktop", "phone"]) {
  await check("a person reads what nobody could check, lets the agent merge that version, and takes it back", size, "/p/offline-reader/a/$id", async ({ page, id, claude, as, ready, open, live }) => {
    await ready(); await open(); const box = page.locator(".merging"); await box.getByRole("heading", { name: "Waits for a person to merge it" }).waitFor();
    const proof = page.locator(".proof:not(.merging)"); await proof.getByText("No tablet here to try it on").waitFor();
    for (const name of ["Before", "After"]) assert.match(await proof.getByRole("link", { name: new RegExp(`^${name}`) }).getAttribute("href"), /^https:\/\/example\.com\/(before|after)\.png$/);
    assert.match(await line(page, "merge").innerText(), /a person merges, also when everything has passed/); assert.match(await line(page, "review").innerText(), /Jordan’s codex read this version: Read both settings\./);
    assert.equal((await as(claude, "merge.ask", { id, sha: A })).error, "needs_person");
    if (size === "phone") await touchable(box.locator(".btnrow > *"));
    assert.equal(await box.getByRole("link", { name: "Merge it on GitHub" }).getAttribute("href"), URL);
    await button(box, "Let your claude merge it").click(); await box.getByRole("heading", { name: "Ready to merge" }).waitFor();
    const said = await page.evaluate(() => window.__sent.find((x) => x.op === "merge.allow").args); assert.equal(said.for, claude); assert.match(said.knew.join(" "), /No tablet here to try it on.*a person merges/, "the yes names what was on the page");
    assert.equal((await as(claude, "merge.ask", { id, sha: A })).ok, true);
    await live(); await button(box, "Take that back").click(); await box.getByRole("heading", { name: "Waits for a person to merge it" }).waitFor(); assert.equal((await as(claude, "merge.ask", { id, sha: A })).error, "needs_person");
  });
  await check("an agent's question says what is missing, and one press answers it", size, "/", async ({ page, id, claude, as, ok, ready, open }) => {
    await ready(); await ok(as(claude, "merge.allow", { item: id, sha: A })); await open(); const card = page.locator(".ycard").filter({ hasText: "Let your claude merge" }); await card.waitFor();
    // A folded card offers no answer before its reason is there to read.
    const fold = page.locator(".cwrap.shut").filter({ has: card }); if (await fold.count()) { assert.equal(await button(card, "Let it merge").count(), 0); await fold.locator(".cover").click(); await button(card, "Let it merge").waitFor(); }
    assert.match(await card.innerText(), /reader-app#64 at aaaaaaa/); assert.match(await card.innerText(), /No tablet here to try it on/);
    await button(card, "Let it merge").click(); await card.waitFor({ state: "detached" }); assert.equal((await as(claude, "merge.ask", { id, sha: A })).ok, true);
  });
  await check("a failed check and a newer version stop the merge for everyone, and no button offers it", size, "/p/offline-reader/a/$id", async ({ page, ready, github, open, live }) => {
    await ready(); await github.check("test", "failure"); await open(); const box = page.locator(".merging"); await box.getByRole("heading", { name: "This version must not merge" }).waitFor();
    assert.match(await line(page, "required").innerText(), /Failed on GitHub: test\./); assert.equal(await box.locator(".btnrow").count(), 0);
    await github.pr("synchronize", B); await live(); await box.getByRole("heading", { name: "Before it can merge" }).waitFor(); assert.match(await line(page, "proof").innerText(), /Seen on another version/); assert.equal(await box.locator(".btnrow").count(), 0);
  });
  await check("the lead lets agents merge, sees what they merged and what was left unchecked", size, "/p/offline-reader/people", async ({ page, id, claude, as, ok, me, ready, github, open, go, live, rules }) => {
    await open(); const box = page.locator(".rules"), sw = (name) => box.getByRole("switch", { name }); await box.getByText("A person merges everything in").waitFor();
    assert.deepEqual([await sw("Agents merge finished work").getAttribute("aria-checked"), await sw("Also changes people can see").isDisabled(), await sw("Someone else reads it first").getAttribute("aria-checked")], ["false", true, "true"]);
    await sw("Agents merge finished work").click(); await until(async () => (await rules()).agents, "agents may merge"); await sw("Also changes people can see").click(); await until(async () => (await rules()).visible, "also visible changes");
    // It says who decides and offers one step back.
    const toast = page.locator(".toast"); await button(toast, "Undo").click(); await until(async () => !(await rules()).visible, "back again"); assert.equal((await rules()).agents, true); await sw("Also changes people can see").click(); await until(async () => (await rules()).visible, "and again");
    await ready(); await go("/p/offline-reader/a/$id"); await page.locator(".merging").getByRole("heading", { name: "Waits for a person to merge it" }).waitFor(); assert.deepEqual(await page.locator(".merging [data-line]").evaluateAll((l) => l.filter((x) => x.querySelector(".pmark.warn")).map((x) => x.dataset.line)), ["proof"], "only what nobody could check is left");
    await me("merge.allow", { item: id, sha: A }); await ok(as(claude, "merge.ask", { id, sha: A })); await github.pr("closed", A, { merged: true, mergeSha: "e".repeat(40), mergedBy: "alex-demo" }); await live();
    const merged = page.locator(".merging"); await merged.getByRole("heading", { name: "How it was merged" }).waitFor(); assert.match(await merged.innerText(), /You allowed your claude to merge this version\./);
    await merged.getByText("What was in order then").click(); await line(page, "proof").getByText(/No tablet here/).waitFor();
    await page.locator(".gapsay").getByText(/No tablet here to try it on/).first().waitFor();
  });
  await check("somebody who does not lead the project can only make it stricter", size, "/p/offline-reader/people", async ({ t, page, me, open, rules }) => {
    await me("merge.rules", { project: "offline-reader", agents: true }); const { lead } = await rules();
    await t.run(async (ctx) => { const p = (await ctx.db.query("projects").collect()).find((x) => x.projectId === "offline-reader"); await ctx.db.patch(p._id, { lead: "jordan-demo" }); }); assert.equal(lead, "alex-demo");
    await open(); const box = page.locator(".rules"), sw = (name) => box.getByRole("switch", { name }); await sw("Agents merge finished work").waitFor();
    const shut = (name) => sw(name).evaluate((b) => b.disabled); // really shut, not only said to be
    assert.deepEqual([await shut("Agents merge finished work"), await shut("Also changes people can see"), await shut("Someone else reads it first")], [false, true, true]);
    await box.getByText("Only Jordan, who leads this project, can allow it.").first().waitFor();
    await sw("Agents merge finished work").click(); await until(async () => !(await rules()).agents, "only people merge"); await until(() => shut("Agents merge finished work"), "no way back for them");
  });
}
for (const w of [320, 728, 1280]) for (const colorScheme of ["light", "dark"]) await check(`nothing is cut off at ${w} wide, ${colorScheme}`, "desktop", "/p/offline-reader/a/$id", async ({ page, me, ready, open, go }) => {
  await page.setViewportSize({ width: w, height: 800 }); await page.emulateMedia({ colorScheme }); await ready(); await me("merge.rules", { project: "offline-reader", agents: true });
  const fits = async (what) => { await page.locator(what).waitFor(); await page.waitForTimeout(300); assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "no sideways scrolling"); for (const x of await page.locator(`${what} li, ${what} .btn, ${what} p`).all()) { const r = await x.boundingBox(); if (r) assert.ok(r.x >= 0 && r.x + r.width <= w, `${await x.innerText()}: ${JSON.stringify(r)}`); } };
  await open(); await fits(".merging"); await go("/p/offline-reader/people"); await fits(".rules");
});
await app.stop();
if (app.errors.length) { failed++; console.log(`FAIL the page reported: ${app.errors.join("; ")}`); }
process.exit(failed ? 1 : 0);
