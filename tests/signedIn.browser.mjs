// Run with: node tests/signedIn.browser.mjs
// A person signs in once, closes the browser and comes back days later. The real
// web app and the real rules, with a browser profile on disk and a clock that jumps.
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openApp } from "./browserKit.mjs";

const HOUR = 3600_000, DAY = 24 * HOUR, realNow = Date.now, realFetch = globalThis.fetch;
let ahead = 0; Date.now = () => realNow() + ahead;
process.env.LATTICE_GITHUB_APP_ID = "1";
process.env.LATTICE_GITHUB_APP_PRIVATE_KEY = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } }).privateKey;
globalThis.fetch = async (input, init) => {
  const url = String(input);
  if (!url.startsWith("https://api.github.com/")) return realFetch(input, init);
  return new Response(JSON.stringify(url.endsWith("/installation") ? { id: 1 } : url.endsWith("/access_tokens") ? { token: "synthetic" } : { state: "active" }));
};

const app = await openApp(), profile = mkdtempSync(join(tmpdir(), "lattice-signed-in-"));
let context;
/** Opens the same browser profile again, as after closing the browser. */
async function reopen() {
  await context?.close();
  const kind = app.browser.browserType(), opts = { headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) };
  context = await (process.env.CHROME_PATH ? kind.launchPersistentContext(profile, opts) : kind.launchPersistentContext(profile, { ...opts, channel: "chrome" }).catch(() => kind.launchPersistentContext(profile, opts)));
  const page = context.pages()[0] ?? (await context.newPage()); page.setDefaultTimeout(20_000);
  await page.goto(app.base);
  return page;
}
const stored = (page) => page.evaluate(() => localStorage.getItem("lattice.session"));
const inside = (page) => page.locator(".account > button").waitFor();

try {
  const { t, seed } = await app.team();
  let page = await reopen();
  await page.getByRole("heading", { name: "Sign in to Lattice" }).waitFor();
  await page.evaluate((s) => localStorage.setItem("lattice.session", s), seed.session);
  await page.reload(); await inside(page);

  ahead = 9 * HOUR; await t.action(app.internal.sessions.checkMembers, {});
  await page.reload(); await inside(page);
  page = await reopen(); await inside(page);
  ahead = 29 * DAY; await t.action(app.internal.sessions.checkMembers, {});
  page = await reopen(); await inside(page);

  ahead = 30 * DAY + HOUR;
  page = await reopen();
  await page.getByRole("heading", { name: "Your session ended" }).waitFor();
  assert.doesNotMatch(await page.locator("body").innerText(), /8 hours/);

  // Signing out ends it here and on the server.
  ahead = 0; await page.reload(); await inside(page);
  await page.locator(".account > button").click();
  await page.getByText("Sign out", { exact: true }).click();
  await page.getByRole("heading", { name: "Sign in to Lattice" }).waitFor();
  assert.equal(await stored(page), null);
  assert.equal((await t.query(app.api.web.session, { session: seed.session })).state, "none");
  page = await reopen();
  await page.getByRole("heading", { name: "Sign in to Lattice" }).waitFor();
  console.log("signed-in browser test: ok");
} finally {
  await context?.close(); await app.stop(); rmSync(profile, { recursive: true, force: true });
}
