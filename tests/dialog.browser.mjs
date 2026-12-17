// Run with node tests/dialog.browser.mjs. Mount the real shell and reply controls
// with no backend or session storage. Chrome/Chromium supplies native Tab and Escape.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { buildSync } from "esbuild";
import { chromium } from "playwright-core";

const dir = mkdtempSync(join(tmpdir(), "lattice-dialog-"));

async function launchBrowser() {
  if (process.env.CHROME_PATH) {
    return chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
  }
  const attempts = [
    { channel: "chrome", headless: true },
    { channel: "chrome-beta", headless: true },
    { headless: true },
  ];
  let lastError;
  for (const opts of attempts) {
    try {
      return await chromium.launch(opts);
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError;
}

let browser;
try {
  writeFileSync(
    join(dir, "mock.js"),
    `
    window.replies = [];
    export const useQuery = () => undefined;
    export const useMutation = () => async args => {
      window.replies.push(args.askId + "/" + args.decision);
      return { ok: true };
    };
  `,
  );
  buildSync({
    stdin: {
      resolveDir: process.cwd(),
      loader: "tsx",
      contents: `
        import { createRoot } from "react-dom/client";
        import { MemoryRouter } from "react-router-dom";
        import { Shell } from "./web/src/Shell";
        import { AnswerBar } from "./web/src/AskParts";
        createRoot(document.querySelector("main")).render(<MemoryRouter>
          <Shell session="test" org="test" viewer="me" onSignOut={() => {}}>
            <AnswerBar a={{askId:"one", viewerCan:"answer"}} />
            <AnswerBar a={{askId:"two", viewerCan:"settle"}} />
          </Shell>
        </MemoryRouter>);`,
    },
    alias: { "convex/react": join(dir, "mock.js") },
    bundle: true,
    jsx: "automatic",
    outfile: join(dir, "app.js"),
  });
  const pagePath = join(dir, "index.html");
  writeFileSync(pagePath, '<main></main><script src="app.js"></script>');

  browser = await launchBrowser();
  const page = await browser.newPage();
  const press = async (...keys) => {
    for (const key of keys) await page.keyboard.press(key);
  };
  const check = async (expr) => {
    const ok = await page.evaluate((code) => Boolean(eval(code)), expr);
    assert.equal(ok, true, expr);
  };

  await page.goto(pathToFileURL(pagePath).href);
  await page.getByRole("button", { name: /Counter/ }).waitFor();
  await page.evaluate(() =>
    document.querySelectorAll(".answer")[1].querySelector("button").focus(),
  );
  await press("p", "Tab", "Tab", "y");
  await check(
    'document.querySelector(".sizepick").contains(document.activeElement) && !window.replies.length',
  );
  await press("Shift+Tab", "Shift+Tab", "Shift+Tab");
  await check('document.activeElement.closest(".modal")');
  await press("Control+k", "n", "Escape");
  await check(
    '!document.querySelector(".modal") && !window.replies.length && document.querySelectorAll(".answer")[1].contains(document.activeElement)',
  );
  await press("Control+k", "Tab", "y", "Escape");
  await check("!window.replies.length");
  await page.evaluate(() =>
    document.activeElement.dispatchEvent(
      new KeyboardEvent("keydown", { key: "y", repeat: true, bubbles: true }),
    ),
  );
  await press("y");
  await check('window.replies.join() === "two/yes"');
  console.log("Dialog isolation, focus return and focused replies passed");
} finally {
  if (browser) await browser.close();
  rmSync(dir, { recursive: true, force: true });
}
