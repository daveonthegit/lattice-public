// Run with: node tests/stack.browser.mjs
// The real web app in headless Chromium, on the real rules: the backend runs in
// memory (convex-test) with the invented team of convex/seedTeam.ts. Only the
// network client is replaced. Phone and desktop.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { chromium } from "playwright-core";
import { createServer } from "vite";

const root = fileURLToPath(new URL("..", import.meta.url));
Object.assign(process.env, { LATTICE_ALLOW_DEMO_SEED: "1", LATTICE_GITHUB_ORG: "example-org" });

// Reads again after every action, as a live subscription would.
const CLIENT = `
import React, { useCallback, useEffect, useState } from "react";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
const ears = new Set(); window.__sent = [];
async function call(kind, name, args) {
  const r = await fetch("/__convex", { method: "POST", body: JSON.stringify({ kind, name, args }) }).then((x) => x.json());
  if ("refused" in r) throw new ConvexError(r.refused);
  if ("broken" in r) throw new Error(r.broken);
  return r.value;
}
export function useQuery(ref, args) {
  const name = getFunctionName(ref), key = JSON.stringify([name, args]), [got, set] = useState({});
  useEffect(() => {
    if (args === "skip") return;
    let on = true; const look = () => call("query", name, args).then((value) => on && set({ key, value }), (e) => console.error(name, e.message));
    look(); ears.add(look); return () => { on = false; ears.delete(look); };
  }, [key]);
  return got.key === key ? got.value : undefined;
}
export const useMutation = (ref) => { const name = getFunctionName(ref); return useCallback(async (args) => {
  window.__sent.push(args);
  try { return await call("mutation", name, args); } finally { await Promise.all([...ears].map((l) => l())); } // as in Convex: the page has the change before the call ends
}, [name]); }; // and one function for as long as the page is open
export const useAction = (ref) => (args) => call("action", getFunctionName(ref), args);
export class ConvexReactClient {}
export const ConvexProvider = ({ children }) => children;
`;

const cache = mkdtempSync(join(tmpdir(), "lattice-stack-browser-"));
let backend;
const open = new Set(); // questions the page asked that have no answer yet
const server = await createServer({
  configFile: false, root: `${root}web`, logLevel: "error", appType: "spa", define: { "import.meta.env.DEV": "false", "import.meta.env.VITE_CONVEX_URL": JSON.stringify("http://unused.example.com") },
  server: { port: 0, host: "127.0.0.1", hmr: false, watch: null, fs: { allow: [root] } }, cacheDir: cache,
  // Every package is prepared before the first page, so none makes a page reload halfway.
  optimizeDeps: { noDiscovery: true, include: ["react", "react-dom", "react-dom/client", "react/jsx-runtime", "react/jsx-dev-runtime", "react-router-dom", "convex/server", "convex/values"] }, ssr: { noExternal: ["convex-test"] },
  plugins: [react(), {
    name: "convex-in-memory", enforce: "pre",
    resolveId: (id) => (id === "convex/react" ? "\0convex-in-memory.js" : undefined),
    load: (id) => (id === "\0convex-in-memory.js" ? CLIENT : undefined),
    configureServer(s) {
      s.middlewares.use("/__convex", async (req, res) => {
        let body = ""; for await (const c of req) body += c;
        const { kind, name, args } = JSON.parse(body), [file, fn] = name.split(":");
        const asked = backend.t[kind](backend.api[file][fn], args ?? {}).then((value) => ({ value }), (e) => (e.data !== undefined ? { refused: e.data } : { broken: String(e.message) }));
        open.add(asked); const answer = await asked; open.delete(asked);
        res.setHeader("content-type", "application/json"); res.end(JSON.stringify(answer, (_k, v) => (typeof v === "bigint" ? Number(v) : v)) );
      });
    },
  }],
});

async function launch() {
  if (process.env.CHROME_PATH) return chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
  let last;
  for (const opts of [{ channel: "chrome", headless: true }, { headless: true }]) try { return await chromium.launch(opts); } catch (e) { last = e; }
  throw last;
}

let browser, failed = 0;
const errors = [];
try {
  const { createTestBackend } = await server.ssrLoadModule("/../tests/helpers.ts");
  const { api, internal } = await server.ssrLoadModule("/../convex/_generated/api.js");
  const fresh = async () => { const t = createTestBackend(); const seed = await t.action(internal.seedTeam.team, {}); backend = { t, api, seed }; return seed; };
  await server.listen();
  const base = `http://127.0.0.1:${server.httpServer.address().port}`;
  browser = await launch();

  async function start(size, path = "/") {
    const seed = await fresh(), phone = size === "phone";
    const context = await browser.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 }, isMobile: phone, hasTouch: phone, reducedMotion: "reduce" });
    await context.addInitScript((s) => localStorage.setItem("lattice.session", s), seed.session);
    const page = await context.newPage(); page.setDefaultTimeout(8000);
    page.on("pageerror", (e) => errors.push(e.message)); page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    await page.goto(base + (typeof path === "function" ? path(seed.ids) : path));
    return { page, seed, close: () => context.close(), read: (op, args = {}) => backend.t.query(api.ops.read, { session: seed.session, op, args }) };
  }
  async function check(name, size, path, run) {
    const x = await start(size, path);
    try { await run(x); console.log(`ok   ${size}: ${name}`); } catch (e) { failed++; console.log(`FAIL ${size}: ${name}\n     ${String(e.message).split("\n").slice(0, 12).join("\n     ")}`); } finally {
      await x.close();
      // The in-memory backend is one for the process: let this team finish before the next one starts.
      while (open.size) await Promise.all(open);
      await backend.t.finishInProgressScheduledFunctions();
    }
  }
  const titles = async (read) => (await read("stack.list")).items.map((i) => i.title);

  const until = async (f, what) => { for (let n = 0; n < 80; n++) { if (await f()) return; await new Promise((r) => setTimeout(r, 50)); } assert.fail(`never happened: ${what}`); };
  const button = (page, name, exact = true) => page.getByRole("button", { name, exact });

  // ---- the ranked list -------------------------------------------------------

  await check("a dragged assignment moves for everyone, and Undo puts it back", "desktop", "/", async ({ page, read }) => {
    await page.locator(".srow").nth(4).waitFor();
    const before = await titles(read), box = await page.locator(".grip").nth(4).boundingBox(), top = await page.locator(".srow").nth(1).boundingBox();
    await page.mouse.move(box.x + 8, box.y + 12); await page.mouse.down(); await page.mouse.move(box.x + 8, top.y + 4, { steps: 10 }); await page.mouse.up();
    const want = [...before]; want.splice(1, 0, want.splice(4, 1)[0]);
    await until(async () => (await titles(read)).join() === want.join(), "the new order");
    assert.equal(await page.locator(".srow .what").nth(1).textContent(), before[4]);
    await button(page, "Undo").click();
    await until(async () => (await titles(read)).join() === before.join(), "the old order");
  });
  await check("the arrow keys move an assignment and keep the focus on it", "desktop", "/", async ({ page, read }) => {
    const grip = page.locator(".grip").nth(3); await grip.waitFor();
    const before = await titles(read); await grip.focus(); await page.keyboard.press("ArrowUp");
    await until(async () => (await titles(read))[2] === before[3], "one place up");
    await until(async () => (await page.evaluate(() => document.activeElement.getAttribute("aria-label"))).startsWith(before[3]), "focus on the moved row");
    const title = await page.locator(".srow .what").nth(2).textContent(); await button(page, "Undo").click();
    await until(async () => (await titles(read)).join() === before.join(), "the old order"); await page.waitForTimeout(700);
    assert.equal(await page.evaluate(() => document.activeElement?.closest(".srow")?.querySelector(".what")?.textContent), title, "undo gives the focus back to the row");
  });
  await check("opening and closing an assignment leaves the list where it was", "desktop", "/", async ({ page }) => {
    const row = page.locator(".srow .sbody").nth(9); await row.waitFor(); await page.evaluate(() => scrollTo(0, 400));
    const at = await page.evaluate(() => scrollY); assert.ok(at > 100, "the page scrolls");
    await row.click(); await page.locator(".dtitle").waitFor(); await page.waitForTimeout(300);
    assert.equal(await page.evaluate(() => scrollY), at); assert.equal(await page.locator(".side a[aria-current]").first().innerText().then((t) => t.startsWith("Now")), true);
    assert.ok((await page.locator(".barcta").boundingBox()).y >= 0, "New assignment stays in reach");
    await page.getByRole("button", { name: "Close", exact: true }).click(); await page.waitForTimeout(300);
    assert.equal(await page.evaluate(() => scrollY), at);
  });
  for (const size of ["desktop", "phone"]) {
    await check("a press on the handle moves an assignment without a drag", size, "/", async ({ page, read }) => {
      const grip = page.locator(".grip").nth(3); await grip.waitFor(); const before = await titles(read);
      await (size === "phone" ? grip.tap() : grip.click()); await page.getByRole("button", { name: /^Move up to #/ }).click();
      await until(async () => (await titles(read))[2] === before[3], "one place up");
    });
    await check("adding work points out what is already there, then goes to the end", size, "/", async ({ page, read }) => {
      await page.locator(".barcta").click(); await page.locator("#n-title").fill("Fetch articles in the background");
      await page.getByText("This looks like work already on the list").waitFor();
      await page.locator("#n-title").fill("Show how long an article takes to read"); await page.getByText("This looks like work already on the list").waitFor({ state: "detached" });
      await page.locator("dialog select").first().selectOption({ label: "Offline reader" }); await button(page, "Add it", false).click();
      await until(async () => (await titles(read)).at(-1) === "Show how long an article takes to read", "the new assignment at the end");
    });
    await check("a free assignment can be taken from its page", size, (ids) => `/a/${ids.missing}`, async ({ page, read, seed }) => {
      await button(page, "Take it").click();
      await until(async () => (await read("item.show", { id: seed.ids.missing })).item.owner === "alex-demo", "the new owner");
    });
    await check("someone else's work can be taken over without asking them", size, (ids) => `/a/${ids.flash}`, async ({ page, read, seed }) => {
      assert.equal((await read("item.show", { id: seed.ids.flash })).item.owner, "sam-demo");
      await button(page, "Take over").click(); await page.locator(".modeform button[type=submit], .modeform .btn.primary").first().click();
      await until(async () => (await read("item.show", { id: seed.ids.flash })).item.owner === "alex-demo", "the new owner");
      assert.equal((await read("item.show", { id: seed.ids.flash })).item.earlier.actor, "sam-demo/gemini");
    });

    await check("whoever takes over by hand sees what to start from, and the message covers nothing", size, (ids) => `/a/${ids.flash}`, async ({ page }) => {
      await button(page, "Take over").click(); await page.waitForTimeout(400); await page.evaluate(() => scrollTo(0, 250)); await page.locator(".modeform .btn.primary").first().click();
      const card = page.locator(".note-card", { hasText: "Continue from what exists" }); await card.waitFor();
      await page.waitForTimeout(500); // the page has come to rest
      assert.ok((await page.locator(".dtitle").boundingBox()).y >= 0, "reading starts at the top of the assignment");
      assert.equal(await page.locator(".note-card", { hasText: "has not confirmed" }).count(), 1); assert.equal(await page.getByText("Not confirmed yet.").count(), 0);
      assert.match(await card.innerText(), /last commit on\s+work\/flash, not main/); assert.match(await card.innerText(), /src\/paywall\/gate\.ts/);
      const box = async (sel) => page.locator(sel).first().boundingBox(), toast = await box(".toast"), keep = await box(size === "phone" ? ".backbtn" : ".barcta");
      assert.ok(toast.y >= keep.y + keep.height || toast.y + toast.height <= keep.y || toast.x + toast.width <= keep.x, "the message is not over the way back");
      if (size === "desktop") assert.ok(toast.y + toast.height <= (await box(".bar")).y + (await box(".bar")).height, "the message covers nothing on the page");
      assert.match(await page.locator(".note-card", { hasText: "Start your agent" }).innerText(), /You can start now, but leave gate\.ts alone/);
      assert.ok(toast.x >= 0 && toast.x + toast.width <= page.viewportSize().width, "the message fits");
      assert.equal(await page.locator(".detail .note-card", { hasText: "gemini" }).count(), 1, "one card about the earlier agent");
    });
    await check("a takeover can be undone while the earlier agent has not stopped, and the focus stays in the assignment", size, (ids) => `/a/${ids.flash}`, async ({ page, read, seed }) => {
      await button(page, "Take over").click(); await page.locator(".modeform .btn.primary").first().click();
      const item = async () => (await read("item.show", { id: seed.ids.flash })).item;
      await until(async () => (await item()).owner === "alex-demo", "the new owner");
      await until(async () => page.evaluate(() => document.activeElement?.classList.contains("dtitle")), "the focus on the title");
      const warn = await page.getByText("may still be working on this").boundingBox(), copy = await page.locator(".detail .copyline").boundingBox();
      assert.ok(warn.y < copy.y, "the file to leave alone is said before the words to copy");
      assert.ok(warn.y + warn.height < (size === "desktop" ? page.viewportSize().height : (await page.locator(".toast").boundingBox()).y), "and it is in view, not under the message");
      if (size === "phone") assert.ok(copy.y + copy.height <= (await page.locator(".toast").boundingBox()).y, "the words to copy are above the message");
      assert.ok((await button(page, "It has stopped").boundingBox()).y > copy.y, "what can be said later stands after what to do now");
      await page.locator(".toast").getByRole("button", { name: "Undo" }).click();
      await until(async () => (await item()).owner === "sam-demo", "the earlier owner"); assert.equal((await item()).branch, "work/flash"); assert.equal((await item()).agent, "gemini");
    });
    await check("the new owner can say that the earlier agent stopped, and is told what can start", size, (ids) => `/a/${ids.flash}`, async ({ page, read, seed }) => {
      await button(page, "Take over").click(); await page.locator(".modeform .btn.primary").first().click();
      await page.getByText("may not be pushed yet").waitFor(); await button(page, "It has stopped").click(); await page.getByText("may still be working on this").waitFor({ state: "detached" });
      await page.locator(".facts.pick", { hasText: "The last commit on work/flash, not main" }).getByText("work/flash-alex-demo").waitFor();
      await until(async () => !(await read("item.show", { id: seed.ids.flash })).item.earlier, "the earlier agent is gone");
      await page.getByText("may still be working on this").waitFor({ state: "detached" });
      // An open menu is never under a message.
      await button(page, "More actions").click(); assert.equal(await page.locator(".toasts").evaluate((e) => getComputedStyle(e).visibility), "hidden");
      await page.getByRole("menuitem", { name: "Drop it" }).click(); await page.locator(".modeform").getByText("Drop it").first().waitFor();
    });
    await check("search puts the closest name first, by kind", size, "/", async ({ page }) => {
      await (size === "phone" ? button(page, "Search or jump to") : page.getByText("Search or jump to").first()).click();
      const box = page.getByRole("dialog").getByRole("textbox"), first = async (q) => { await box.fill(q); await page.locator(".found").waitFor(); await until(async () => (await page.locator(".found").count()) && !(await page.locator(".palette .sk").count()), "results"); await page.waitForTimeout(400); return [await page.locator(".found h3").first().innerText(), await page.locator(".found .kitem .t").first().innerText()]; };
      assert.deepEqual(await first("sam"), ["Go to", "Sam"]); assert.deepEqual(await first("offline reader"), ["Go to", "Offline reader"]);
      assert.deepEqual(await first("showDate"), ["Safeguards", "Dates are shown with showDate"]); assert.deepEqual(await first("automatic"), ["Go to", "What happens by itself"]);
      assert.deepEqual(await first("your place"), ["Work", "Keep your place on two phones"]);
      await box.fill("offline"); await page.waitForTimeout(700); const groups = await page.locator(".found h3").allInnerTexts();
      assert.ok(groups.indexOf("Knowledge") < groups.indexOf("Related work"), groups.join()); await box.fill("offline reader"); await page.waitForTimeout(700); await page.keyboard.press("Enter");
      await page.waitForURL("**/projects/offline-reader");
    });
    if (size === "phone") await check("the keyboard stays in the sheet that asks, and goes back when it closes", size, "/knowledge/page/reader-app%3Adocs%2Foffline.md", async ({ page }) => {
      await page.locator(".asktop").click(); const sheet = page.locator(".spanel"); await sheet.getByLabel("Your question").fill("Why does the furthest position win?"); await page.keyboard.press("Enter");
      await button(sheet, "Ask something else").waitFor();
      for (let n = 0; n < 12; n++) { await page.keyboard.press(n < 8 ? "Tab" : "Shift+Tab"); assert.ok(await sheet.evaluate((e) => e.contains(document.activeElement)), `after ${n + 1} presses`); }
      await button(sheet, "Close").click(); await until(async () => page.evaluate(() => document.activeElement?.classList.contains("asktop")), "the focus back on Ask");
    });
    await check("a message does not push the list down", size, "/", async ({ page }) => {
      const gap = () => page.evaluate(() => { const y = document.querySelector(".phone-you"); return y ? parseFloat(getComputedStyle(y).paddingBottom) : 0; });
      const before = await gap(); await page.getByLabel("Your answer").first().fill("Name it"); await button(page, "Send").first().click(); await page.locator(".toast").waitFor(); assert.equal(await gap(), before);
    });
    await check("the words of a note lead to where they stand", size, "/knowledge/page/reader-app%3Adocs%2Foffline.md", async ({ page }) => {
      await page.locator(".mnotes .picked").first().click(); await until(async () => page.evaluate(() => document.activeElement?.closest(".rbody") && document.activeElement.textContent.includes("furthest position wins")), "the passage has the focus");
      await until(async () => page.evaluate(() => { const b = document.activeElement.getBoundingClientRect(); return b.top > 0 && b.bottom < innerHeight; }), "the passage is in view");
    });
    await check("a missing page has a heading and the right way back", size, "/safeguards/nope", async ({ page }) => {
      await page.getByRole("heading", { level: 1, name: "This safeguard cannot be shown" }).waitFor(); await page.getByRole("link", { name: "Back to Safeguards" }).click(); await page.waitForURL("**/safeguards");
    });
    await check("a project does not count unproved work as finished without saying so", size, "/projects", async ({ page }) => {
      await page.locator(".pcard", { hasText: "Offline" }).getByText("2 of 11 reported done, 0 proved").waitFor(); await page.getByText("1 of 4 milestones reported reached").waitFor(); await page.getByText(/days? left, none done|Due today, none done/).waitFor();
    });
    await check("every started assignment says what already works", size, "/", async ({ page }) => {
      await page.locator(".srow .did").first().waitFor(); assert.equal(await page.locator(".srow .did").nth(1).isVisible(), true);
      assert.equal(await page.locator(".srow", { hasText: "Decide about the paywall" }).getByText("The answer is known before the page is drawn").isVisible(), true);
    });
    await check("a milestone that was only said to be reached does not look proved", size, "/projects/offline-reader", async ({ page }) => {
      const first = page.locator(".stone").first(); await first.getByText("Reported reached, awaiting proof").waitFor();
      assert.deepEqual(await first.locator(".pbar i").evaluateAll((all) => all.map((i) => i.style.width)), ["0%", "100%"]);
    });
    await check("the evidence is one press from the decision", size, "/safeguards", async ({ page }) => {
      await page.getByText("A double tap acts twice").waitFor();
      await page.getByText("Pages never talk to the network").first().click(); await page.locator("#evidence summary").click();
      await button(page, "See them").click(); await page.getByText("The saved list asked the network itself").waitFor();
      const b = await page.locator("#evidence").boundingBox(); assert.ok(b.y >= 0 && b.y < page.viewportSize().height, "the evidence is in view");
    });
    await check("a long form keeps its buttons and its way out in view", size, "/", async ({ page }) => {
      await page.locator(".barcta").click(); await page.locator(".newitem summary").click(); await page.waitForTimeout(200);
      const high = page.viewportSize().height;
      for (const b of [button(page, "Add it", false), page.locator("dialog").getByRole("button", { name: "Close", exact: true })]) { const x = await b.boundingBox(); assert.ok(x.y >= 0 && x.y + x.height <= high, "in view"); }
      await page.locator("dialog").getByRole("button", { name: "Close", exact: true }).click(); await page.locator("dialog").waitFor({ state: "detached" });
    });
    await check("a request for an exception is decided from Safeguards", size, "/safeguards", async ({ page, read }) => {
      const card = page.locator(".ycard", { hasText: "Dates are shown with showDate" }); await card.waitFor();
      await card.getByRole("link", { name: "See the safeguard" }).click();
      const allow = page.locator(".decide").getByRole("button", { name: /^Allow for/ }); await allow.waitFor();
      const b = await allow.boundingBox(); assert.ok(b.y + b.height < page.viewportSize().height, "the decision is on the first screen");
      await allow.click(); await until(async () => (await read("inbox.list")).exceptions.length === 0, "the decision");
    });
    await check("an unfinished form says what is missing at the field, and suggests the project of similar work", size, "/", async ({ page }) => {
      await page.locator(".barcta").click(); await page.locator("#n-title").fill("Something nobody has planned"); await button(page, "Add it", false).click();
      await page.locator(".fline", { has: page.locator("#n-project") }).getByRole("alert").waitFor();
      assert.equal(await page.evaluate(() => document.activeElement.id), "n-project");
      await page.locator("#n-title").fill("Keep cover pictures on the phone too"); await page.getByText("Same as #").waitFor();
      assert.equal(await page.locator("#n-project option:checked").innerText(), "Offline reader");
      if (size === "phone") for (const width of [320, 390]) { await page.setViewportSize({ width, height: 700 }); assert.ok((await page.locator("#n-project").boundingBox()).width > 200, `the project has room for its name at ${width}`); assert.ok((await page.locator("#n-size").boundingBox()).height < 30, `the word Size stays whole at ${width}`); }
    });
    await check("a safeguard is decided at the top of its page, and the decision can be taken back", size, "/safeguards", async ({ page, read }) => {
      await page.getByText("Pages never talk to the network").first().click(); const start = button(page.locator(".decide"), "Start counting"); await start.waitFor();
      assert.equal(await button(page, "Start counting").count(), 1, "in one place only");
      // Beside the evidence on a wide screen; after it on a phone, where the top says where to go.
      if (size === "phone") { assert.ok((await start.boundingBox()).y > (await page.getByText("Accepts 2 of 2 corrected versions").boundingBox()).y, "the evidence comes first"); await button(page, "Go to the decision").click(); await page.waitForTimeout(300); }
      const b = await start.boundingBox(); assert.ok(b.y >= 0 && b.y + b.height < page.viewportSize().height, "the decision is in view"); assert.equal(await page.locator(".subnav [aria-current]").innerText(), "Rules");
      const level = async () => (await read("guard.list")).guards.find((g) => g.title === "Pages never talk to the network").level;
      await start.click(); await until(async () => (await level()) === "observe", "it counts");
      await page.getByRole("button", { name: "Undo" }).click(); await until(async () => (await level()) === "proposed", "it waits again");
    });

    // ---- what needs this person ------------------------------------------------

    await check("the menu of an assignment is in view for every assignment", size, "/", async ({ page, read }) => {
      const high = page.viewportSize().height;
      for (const i of (await read("stack.list")).items) {
        await page.goto(base + `/a/${i.id}`); await button(page, "More actions").click(); const m = await page.locator(".detail .menu").boundingBox(), side = await page.locator(".panelside").boundingBox();
        assert.ok(m.y >= 0 && m.y + m.height <= high, `#${i.n} from top to bottom`); assert.ok(m.x >= side.x && m.x + m.width <= page.viewportSize().width, `#${i.n} from side to side`);
      }
    });
    await check("a question can be answered on the assignment it is about", size, "/", async ({ page, read }) => {
      const id = (await read("inbox.list")).asks[0].about.id; await page.goto(base + `/a/${id}`);
      const card = page.locator(".detail .ycard.ask"); await card.getByLabel("Your answer").fill("Name the price"); await card.getByRole("button", { name: "Send", exact: true }).click();
      await until(async () => (await read("inbox.list")).asks.length === 0, "the answer"); await card.waitFor({ state: "detached" });
    });
    await check("work that waits for its owner to start an agent is on their list", size, (ids) => `/a/${ids.flash}`, async ({ page }) => {
      const badge = async () => Number((await page.locator(size === "phone" ? ".tabbar" : ".rail, aside").first().getByRole("link", { name: /^Now/ }).innerText()).replace(/\D/g, ""));
      await button(page, "Take over").waitFor(); const before = await badge();
      await button(page, "Take over").click(); await page.locator(".modeform .btn.primary").first().click(); await until(async () => (await badge()) === before + 1, "one more thing for this person");
      await page.goto(base + "/"); const card = page.locator(".cwrap", { hasText: "Decide about the paywall" }); await card.waitFor(); if (await card.locator(".cover").count()) await card.locator(".cover").click();
      await card.getByRole("link", { name: "Start your agent" }).click(); await page.locator(".detail").getByText("Tell it this").waitFor();
    });
    await check("Escape closes an answer, and the keyboard goes back to where it was asked", size, "/knowledge/page/reader-app%3Adocs%2Foffline.md", async ({ page }) => {
      const ask = page.locator(size === "phone" ? ".asktop" : ".askline.slim"); await ask.click(); await page.getByLabel("Your question").fill("Why does the furthest position win?"); await page.keyboard.press("Enter");
      await page.getByRole("region", { name: "Answer" }).waitFor(); await page.keyboard.press("Escape"); await page.locator(".spanel").waitFor({ state: "detached" });
      await until(async () => ask.evaluate((e) => e === document.activeElement), "the focus on Ask");
      await page.locator(".barcta").click(); await page.getByRole("dialog").waitFor(); await page.keyboard.press("Escape"); await until(async () => page.locator(".barcta").evaluate((e) => e === document.activeElement), "the focus on New assignment");
    });
    await check("an assignment closes to the page it was opened from", size, "/projects/offline-reader", async ({ page, seed }) => {
      const open = () => page.locator("#held-up").getByRole("link", { name: /Fetch new articles/ }).click();
      await open(); await page.waitForURL(`**/a/${seed.ids.fetch}`); await button(page, "Back to Offline reader").click(); await page.waitForURL("**/projects/offline-reader");
      await until(async () => page.evaluate((id) => document.activeElement?.getAttribute("href") === `/a/${id}`, seed.ids.fetch), "the focus on what was opened");
      await open(); await page.locator(".detail .dtitle").waitFor(); await page.keyboard.press("Escape"); await page.waitForURL("**/projects/offline-reader");
      // Opened from the list, it closes to the list.
      await page.goto(base + "/"); await page.locator(`#i-${seed.ids.fetch}`).click(); await page.locator(".detail .dtitle").waitFor(); await page.keyboard.press("Escape"); await page.waitForURL(base + "/");
    });
    await check("the bar is the path to a page, and leads back up", size, "/projects/offline-reader", async ({ page }) => {
      const bar = page.locator(".bar .crumb"); await bar.getByText("Offline reader").waitFor(); await bar.getByRole("link", { name: "Projects" }).click(); await page.waitForURL("**/projects");
      await page.goto(base + "/people/jordan-demo"); await bar.getByText("Jordan").waitFor(); assert.match(await bar.innerText(), /People/);
    });
    await check("undoing a long move brings the row back into view and marks it", size, "/", async ({ page, read }) => {
      const id = (await read("stack.list")).items[9].id, row = page.locator(`[data-id="${id}"]`); await row.locator(".grip").click(); await button(page, "Move to the top").click();
      await until(async () => (await read("stack.list")).items[0].id === id, "it is first"); await page.waitForTimeout(1800); assert.equal(await page.locator(".justmoved").count(), 0); await page.evaluate(() => scrollTo(0, 0));
      await page.locator(".toast").getByRole("button", { name: "Undo" }).click(); await page.locator(`.justmoved[data-id="${id}"]`).waitFor(); await page.waitForTimeout(200);
      const at = await row.boundingBox(), say = await page.locator(".toast").boundingBox(), high = page.viewportSize().height;
      assert.ok(at.y >= 0 && at.y + at.height <= (size === "phone" ? say.y : high), "the row is in view");
    });
    await check("taking power from a blocking safeguard says first that the way back is longer", size, "/safeguards", async ({ page, read }) => {
      const level = async () => (await read("guard.list")).guards.find((g) => g.title === "Dates are shown with showDate").level;
      await page.getByRole("link", { name: /^Dates are shown/ }).first().click(); await button(page, "Only count…").click(); await page.getByText("There is no way straight back").waitFor(); assert.equal(await level(), "block");
      const box = page.locator(".ladder .modeform"); assert.ok(await box.evaluate((e) => e === document.activeElement), "the keyboard is in the question"); await page.waitForTimeout(200); const q = await box.boundingBox(); assert.ok(q.y >= 0 && q.y + q.height <= page.viewportSize().height, "the whole question is in view");
      await button(page, "Cancel").click(); await button(page, "Only advise…").click(); await page.getByText("no longer fails the check, and agents are only told").waitFor(); assert.equal(await level(), "block", "nothing ended yet"); await button(page, "Cancel").click(); await button(page, "Only count…").click();
      await button(page, "Only count").click(); await until(async () => (await level()) === "observe", "it counts"); await until(async () => page.evaluate(() => document.activeElement?.tagName === "H1"), "the keyboard goes on from the page's name");
      // Each step up is offered in its own row.
      await button(page.locator(".ladder"), "Let it advise").click(); await until(async () => (await level()) === "advise", "it advises");
    });
    await check("a row says all that works, and does not repeat that it waits for you", size, "/", async ({ page, seed }) => {
      const cut = page.locator(`[data-id="${seed.ids.pages}"] .did .cut`); await cut.waitFor(); assert.ok(await cut.evaluate((e) => e.scrollHeight <= e.clientHeight + 1), "the whole report is in sight");
      const asked = page.locator(".srow", { hasText: "Waits for your answer" }); await asked.waitFor(); assert.equal(await asked.locator(".youtag").count(), 0);
    });
    await check("small links take a finger, and a proposed safeguard says what to do with it", size, "/knowledge/page/reader-app%3Adocs%2Foffline.md", async ({ page }) => {
      const links = page.locator("section", { hasText: "Work it helps with" }).last().locator(".ilink"); await links.first().waitFor();
      if (size === "phone") for (const a of await links.all()) assert.ok((await a.boundingBox()).height >= 40, "room for a finger");
      await button(page, /^Overview/).click(); await page.locator("article code", { hasText: "src/store/articles.ts" }).first().waitFor();
      await page.goto(base + "/safeguards"); const card = page.locator(".ycard.link", { hasText: "Pages never talk to the network" }); await card.getByText("Proposed").waitFor(); await card.getByText("See the evidence and decide").waitFor();
      await page.goto(base + "/"); await page.locator(".grip").nth(3).click(); await button(page, "Move up to #3").waitFor(); await button(page, "Move down to #5").waitFor();
      if (size === "phone") { await button(page.locator(".movemenu"), "Cancel").click(); await page.locator(".movemenu").waitFor({ state: "detached" }); }
    });
    await check("a search with a slip still finds, and one with no result goes on with the words", size, "/", async ({ page }) => {
      const search = async (q) => { await page.keyboard.press("/"); await page.getByRole("dialog").getByLabel("Search or jump to").fill(q); };
      await page.locator(".srow").first().waitFor(); await search("ofline"); await page.getByRole("dialog").getByRole("link", { name: /Offline reader/ }).waitFor(); await page.keyboard.press("Escape");
      await search("zebra crossing"); await page.getByRole("dialog").getByRole("link", { name: /Ask a teammate/ }).waitFor(); await page.getByRole("dialog").getByRole("button", { name: /Add it as an assignment/ }).click();
      await until(async () => (await page.locator("#n-title").inputValue()) === "zebra crossing", "the words in the form");
      // Silence would read as "nothing like it".
      await page.locator("#n-title").fill("Keep reading position across devices"); await page.getByText("Only words are compared").waitFor();
      const foot = await page.locator(".mfoot").boundingBox(); assert.ok((await page.locator(".mfoot").getByText("It goes to the end of the list").boundingBox()).y > foot.y, "what happens next stands with the button");
    });
    await check("a milestone nobody proved does not look finished", size, "/projects/offline-reader", async ({ page }) => {
      await page.locator(".stone.unproved").first().getByText("2 reported, 0 proved").waitFor();
    });
    await check("silent work is not counted as held up", size, "/projects/offline-reader", async ({ page }) => {
      const held = page.locator("#held-up"), quiet = page.locator("#check-in"); await held.getByText("Fetch new articles in the background").waitFor(); await quiet.getByText("Correct the widget after a time-zone change").waitFor();
      assert.equal(await held.locator("li").count(), 1); assert.equal(await quiet.locator("li").count(), 1);
    });
    await check("a question about selected words keeps them, whichever button opens it", size, "/knowledge/page/reader-app%3Adocs%2Foffline.md", async ({ page }) => {
      await page.locator(".rbody p", { hasText: "losing your place is worse" }).waitFor();
      await page.evaluate(() => { const x = [...document.querySelectorAll(".rbody p")].find((q) => q.textContent.includes("losing your place is worse")), r = document.createRange(); if (innerWidth > 800) x.scrollIntoView({ block: "center" }); r.selectNodeContents(x); getSelection().removeAllRanges(); getSelection().addRange(r); });
      await page.locator(".selbar").waitFor(); await page.locator(size === "phone" ? ".asktop" : ".askline.slim").click();
      await page.locator(".spanel .picked", { hasText: "losing your place is worse" }).waitFor(); await button(page, "Why?").waitFor();
    });
    await check("letting a safeguard block shows first what that does", size, "/safeguards", async ({ page, read }) => {
      const level = async () => (await read("guard.list")).guards.find((g) => g.title === "Pages never talk to the network").level;
      await page.getByText("Pages never talk to the network").first().click();
      await button(page.locator(".decide"), "Start counting").click(); await button(page.locator(".decide"), "Let it advise").click(); await until(async () => (await level()) === "advise", "it advises");
      assert.equal(await page.locator(".decide").getByRole("button", { name: /block/i }).count(), 0, "nothing in that place goes further");
      await button(page, "See what that does").click(); await button(page, "Let it block…").click(); await page.getByText("fails the check until it is corrected or excepted").waitFor(); assert.equal(await level(), "advise");
      await button(page, "Let it block").click(); await until(async () => (await level()) === "block", "it blocks");
    });

    await check("a question is answered once and leaves the page", size, "/", async ({ page, read }) => {
      const you = page.locator(size === "phone" ? ".phone-you" : ".panelside"); await you.getByText("Should the paywall name the price").waitFor();
      // Yes says nothing when the question offers a choice: it takes words.
      assert.equal(await you.getByRole("button", { name: "Yes", exact: true }).count(), 0);
      await you.getByLabel("Your answer").fill("Name the price"); await you.getByRole("button", { name: "Send", exact: true }).click();
      await until(async () => (await read("inbox.list")).asks.length === 0, "the answer");
      await you.getByText("Should the paywall name the price").waitFor({ state: "detached" });
      assert.equal(await page.evaluate(() => window.__sent.filter((x) => x.op === "ask.answer").length), 1);
      await until(async () => page.evaluate(() => document.activeElement?.matches(".cwrap.on")), "the focus on the next card");
      await page.getByRole("button", { name: "Undo" }).click(); await you.getByText("Should the paywall name the price").waitFor();
    });
    await check("a person decides what an agent asked, with its reason in view", size, "/", async ({ page, read }) => {
      const you = page.locator(size === "phone" ? ".phone-you" : ".panelside"), card = you.locator(".cwrap", { hasText: "start counting" }); await card.waitFor();
      if (!(await card.getByRole("button", { name: "Start counting", exact: true }).isVisible())) await card.locator(".cover").click();
      await card.getByText("The sync client is easy to find by name").waitFor();
      const level = async () => (await read("guard.list")).guards.find((g) => g.title === "Pages never talk to the network").level;
      assert.equal(await level(), "proposed"); await card.getByRole("button", { name: "Start counting", exact: true }).click();
      await until(async () => (await level()) === "observe", "the safeguard counts");
    });

    // ---- reading ---------------------------------------------------------------

    await check("selected words can be asked about, and the reason comes with its page", size, "/knowledge/page/reader-app%3Adocs%2Foffline.md", async ({ page }) => {
      await page.locator(".rbody").getByText("losing your place is worse").first().waitFor();
      await page.evaluate(() => { const p = [...document.querySelectorAll(".rbody p")].find((x) => x.textContent.includes("losing your place is worse")), r = document.createRange(); p.scrollIntoView({ block: "center" }); r.selectNodeContents(p); getSelection().removeAllRanges(); getSelection().addRange(r); });
      await button(page, "Ask about this").click(); await button(page, "Why?").click();
      const answer = page.getByRole("region", { name: "Answer" }); await answer.getByText("because losing your place").waitFor();
      await answer.getByRole("link").first().click();
      await page.getByRole("heading", { name: "What happens to your place between two phones", level: 1 }).waitFor();
    });
    await check("a link into the technical version opens that version", size, "/knowledge/page/article%3Awhat-happens-to-your-place-between-two-phones#contract-with-the-service", async ({ page }) => {
      await page.getByRole("heading", { name: "Contract with the service" }).waitFor();
      assert.equal(await page.getByRole("button", { name: /^Technical/ }).getAttribute("aria-pressed"), "true");
    });
  }

  for (const width of [320, 390, 1280, 1440]) await check(`the repository of every row is readable in full at ${width}, also when the row needs you`, width < 700 ? "phone" : "desktop", (ids) => `/a/${ids.flash}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 }); await button(page, "Take over").click(); await page.locator(".modeform .btn.primary").first().click(); await page.locator(".detail").getByText("Tell it this").waitFor(); await page.goto(base + "/"); await page.locator(".srow").first().waitFor();
    const cut = await page.locator(".srow .where .mono").evaluateAll((all) => all.filter((e) => { const b = e.getBoundingClientRect(), w = e.parentElement.getBoundingClientRect(); return !b.width || e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== "inline" || b.right > w.right + 1; }).map((e) => e.textContent));
    assert.deepEqual(cut, []); assert.ok(await page.locator(".srow .where .mono").count() > 5);
    const ring = page.locator(".ring:visible").first(); if (await ring.count()) assert.match(await ring.evaluate((e) => getComputedStyle(e).maskImage || getComputedStyle(e).webkitMaskImage), /closest-side.*%/);
  });
  await check("the pages of the menu end at one edge", "desktop", "/projects", async ({ page }) => {
    const ends = new Set(); for (const p of ["/projects", "/projects/offline-reader", "/knowledge", "/knowledge/map", "/knowledge/changes", "/knowledge/history", "/knowledge/sources", "/knowledge/page/reader-app%3Adocs%2Foffline.md", "/safeguards", "/safeguards/results", "/activity", "/asks", "/start"]) { await page.goto(base + p); await page.locator("main h1").first().waitFor(); ends.add(await page.evaluate(() => Math.round(document.querySelector("main").getBoundingClientRect().right))); }
    assert.equal(ends.size, 1, [...ends].join());
  });

  // ---- every page, three widths ------------------------------------------------

  const PAGES = ["/", (ids) => `/a/${ids.margins}`, "/projects", "/projects/offline-reader", "/projects/offline-reader/manage", "/backlogs", "/asks", "/activity", "/unannounced", "/people/jordan-demo", "/people/alex-demo", "/repos/reader-app", "/knowledge", "/knowledge/page/reader-app%3Adocs%2Foffline.md", "/knowledge/map", "/knowledge/changes", "/knowledge/history", "/knowledge/sources", "/knowledge/guides", "/knowledge?q=how%20does%20offline%20work", "/safeguards", "/safeguards/repos/reader-app", "/safeguards/results", "/safeguards/changes", "/automations", "/start", "/signins"];
  for (const width of [320, 390, 820, 1100, 1440]) await check(`every page fits ${width} pixels and names itself once`, width < 700 ? "phone" : "desktop", "/", async ({ page, seed }) => {
    await page.setViewportSize({ width, height: 800 });
    const wrong = [];
    for (const p of PAGES) {
      const path = typeof p === "function" ? p(seed.ids) : p;
      await page.goto(base + path); await page.locator("h1:visible").first().waitFor({ timeout: 8000 }).catch(() => wrong.push(`${path}: no heading`)); await page.waitForTimeout(150);
      const x = await page.evaluate(() => ({ over: document.documentElement.scrollWidth - document.documentElement.clientWidth, h1: [...document.querySelectorAll("h1")].filter((h) => h.offsetParent).length,
        tiny: innerWidth < 700 ? [...document.querySelectorAll("main button, main select, main a.btn, nav a")].filter((e) => e.offsetParent && e.getBoundingClientRect().height < 24).map((e) => `${e.className || e.tagName} ${Math.round(e.getBoundingClientRect().height)}`).slice(0, 3) : [] }));
      if (x.over > 0) wrong.push(`${path}: ${x.over} pixels too wide`); if (x.h1 !== 1) wrong.push(`${path}: ${x.h1} main headings`); if (x.tiny.length) wrong.push(`${path}: hard to touch: ${x.tiny.join(", ")}`);
    }
    assert.deepEqual(wrong, []);
  });
  await check("a project's progress stops before its date at every width", "desktop", "/projects", async ({ page }) => {
    for (const width of [390, 1100, 1200, 1280, 1366, 1440]) {
      await page.setViewportSize({ width, height: 800 }); await page.locator(".pcard").first().waitFor();
      const met = await page.evaluate(() => [...document.querySelectorAll(".pcard")].flatMap((c) => {
        const parts = [...c.querySelectorAll(".ptext, .pend > *")].map((e) => [e.textContent, e.getBoundingClientRect()]).filter(([t]) => t.trim());
        return parts.flatMap(([a, x], i) => parts.slice(i + 1).filter(([, y]) => x.left < y.right - 1 && y.left < x.right - 1 && x.top < y.bottom - 1 && y.top < x.bottom - 1).map(([b]) => `${a} / ${b}`));
      }));
      assert.deepEqual(met, [], `at ${width}`);
      const bars = await page.evaluate(() => [...document.querySelectorAll(".pcard .pbar")].map((e) => Math.round(e.getBoundingClientRect().width)));
      assert.equal(new Set(bars).size, 1, `the bars can be compared at ${width}: ${bars}`); assert.ok(bars[0] > 100);
    }
  });
  await check("choosing a repository on the map brings what is inside it into view", "phone", "/knowledge/map", async ({ page }) => {
    const about = page.locator(".mapin"); await about.waitFor();
    assert.ok(await about.evaluate((e) => e.getBoundingClientRect().top > innerHeight * 0.6), "it starts out of sight");
    await page.locator(".mapbox").getByRole("button", { name: /sync-service/ }).click();
    await page.waitForFunction(() => { const e = document.querySelector(".mapin"); return /sync-service/.test(e.querySelector("h2").textContent) && e.getBoundingClientRect().top < innerHeight * 0.5; });
  });
  await check("finished work keeps the name it has in the plan", "desktop", "/projects/offline-reader", async ({ page }) => {
    const row = page.locator("#finished li").filter({ hasText: "Keep articles in one database" });
    await row.waitFor(); assert.match(await row.innerText(), /200 articles open in 15 ms/);
  });
  await check("taking over says beforehand where the work goes on and what may be missing", "desktop", (ids) => `/a/${ids.flash}`, async ({ page }) => {
    await button(page, "Take over").click();
    await page.getByText("You go on from work/flash, on a branch of your own. What gemini has not pushed is not there yet.").waitFor();
  });
  await check("similar work says what it waits for, and a count is not read as part of a word", "desktop", "/", async ({ page }) => {
    await page.getByRole("heading", { name: "For you 3", exact: true }).waitFor();
    await button(page, "New assignment", false).first().click(); await page.locator("#n-title").fill("Fetch new articles in the background");
    assert.match(await page.locator(".alike button").first().innerText(), /Free · waits for #1/);
    await button(page, "Add it anyway", false).click(); await page.locator(".detail .dtitle").waitFor(); await page.getByText("Any agent can take it").first().waitFor();
    assert.equal(await page.getByText("may be the same work").count(), 0, "whoever answered is not asked again");
  });
  for (const size of ["desktop", "phone"]) await check("code left out of a shorter version opens where it is, and another version keeps the place", size, "/knowledge/page/reader-app%3Adocs%2Foffline.md", async ({ page }) => {
    const more = page.getByRole("button", { name: /see Technical/ }).first(); await more.waitFor(); await more.scrollIntoViewIfNeeded();
    const under = () => page.evaluate(() => { const hs = [...document.querySelectorAll(".rbody h2, .rbody h3")]; return (hs.filter((h) => h.getBoundingClientRect().top < 160).at(-1) ?? hs[0]).id; });
    await page.evaluate(() => scrollBy(0, 250)); await page.waitForTimeout(200); const was = await under(); assert.ok(await page.evaluate(() => scrollY > 300));
    await more.click(); await page.locator(".rbody pre").first().waitFor(); await page.waitForTimeout(200);
    assert.equal(await under(), was, "the same section");
    // What stands above a later section has another length in each version.
    const to = (name) => page.evaluate((n) => [...document.querySelectorAll(".rtools .filters button")].find((x) => x.textContent.startsWith(n)).click(), name);
    const last = await page.evaluate(() => { const h = [...document.querySelectorAll(".rbody h2, .rbody h3")].at(-2); h.scrollIntoView(); return h.id; }); await page.waitForTimeout(200);
    const top = () => page.evaluate((id) => Math.round(document.getElementById(id).getBoundingClientRect().top), last), before = await top();
    await to("Detailed"); await more.waitFor({ state: "attached" }); await page.waitForTimeout(200);
    assert.ok(Math.abs(await top() - before) < 30, `the section stays: ${before} became ${await top()}`);
    await to("Overview"); await page.waitForFunction(() => !document.querySelector(".rbody .deeper")); await page.waitForTimeout(200);
    const y = await top(); assert.ok(y >= 0 && y < page.viewportSize().height, `the same section is still in view: ${y}`);
  });
  await check("More holds every page the tabs do not", "phone", "/", async ({ page }) => {
    await button(page, "More").click(); await page.getByRole("dialog").getByRole("link", { name: "Questions" }).click();
    await page.getByRole("heading", { name: "Questions", level: 1 }).waitFor(); assert.equal(await page.locator("dialog[open]").count(), 0);
  });

  // ---- a new organization -------------------------------------------------------

  for (const size of ["desktop", "phone"]) await check("the first person in an empty organization gets to a first assignment", size, "/", async ({ page }) => {
    backend = { ...backend, t: createTestBackend() };
    const { session } = await backend.t.mutation(internal.seed.empty, { login: "alex-demo" });
    await page.evaluate((s) => localStorage.setItem("lattice.session", s), session);
    await page.context().addInitScript((s) => localStorage.setItem("lattice.session", s), session);
    await page.goto(`${base}/start`); await page.getByText("Connect a repository").first().waitFor();
    assert.equal(await page.evaluate(() => document.querySelector("main").scrollWidth - document.querySelector("main").clientWidth), 0, "the setup command does not widen the page");
    assert.equal(await page.locator(".connect code").textContent(), `lattice login --url ${base} --org example-org\nlattice init`, "the setup command signs in to the address the page is open on");
    await page.goto(base); await button(page, "Add an assignment").click();
    const form = page.getByRole("dialog"); await form.getByRole("textbox").first().fill("Store articles for offline reading");
    await form.getByLabel("First project").fill("Offline Reader"); await page.keyboard.press("Enter");
    await page.getByRole("heading", { name: "Store articles for offline reading" }).first().waitFor();
    const seen = await backend.t.query(api.ops.read, { session, op: "stack.list", args: {} });
    assert.deepEqual(seen.items.map((i) => [i.title, i.projectId]), [["Store articles for offline reading", "offline-reader"]]);
  });
} finally {
  await browser?.close(); await server.close(); rmSync(cache, { recursive: true, force: true });
}
if (errors.length) { console.log(`FAIL the console was not clean:\n     ${[...new Set(errors)].slice(0, 8).join("\n     ")}`); failed++; }
process.exit(failed ? 1 : 0);
