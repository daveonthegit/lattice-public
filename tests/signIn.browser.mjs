// Run with: node tests/signIn.browser.mjs
// Mounts the real Callback component from web/src/pages/SignIn.tsx inside
// React.StrictMode and BrowserRouter with a stubbed Convex action to verify
// every sign-in outcome, single-shot code submission (no automatic replay),
// and sanitized privacy guarantees in a real browser.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildSync } from "esbuild";
import { chromium } from "playwright-core";

const dir = mkdtempSync(path.join(tmpdir(), "lattice-signin-"));

async function launchBrowser() {
  if (process.env.CHROME_PATH) {
    return chromium.launch({
      executablePath: process.env.CHROME_PATH,
      headless: true,
    });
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

let server;
let browser;
try {
  const mockPath = path.join(dir, "mock-convex.js");
  writeFileSync(
    mockPath,
    `
    window.__signInCalls = [];
    window.__storedSessions = [];
    export function useAction() {
      return async (args) => {
        window.__signInCalls.push(args);
        const p = new URLSearchParams(window.location.search);
        const scenario = p.get("scenario");
        if (scenario === "ok") {
          return {
            status: "ok",
            session: "lws_synthetic_session_token_for_browser_test",
            login: "alex-demo",
            expiresAt: Date.now() + 3600_000,
          };
        }
        if (scenario === "not_member") {
          return { status: "not_member", login: "octo-guest", org: "acme" };
        }
        if (scenario === "github_unreachable") {
          return { status: "error", reason: "github_unreachable" };
        }
        if (scenario === "not_configured") {
          return { status: "error", reason: "not_configured" };
        }
        if (scenario === "bad_code") {
          return { status: "error", reason: "bad_code" };
        }
        if (scenario === "connection_lost") {
          throw new Error(
            "[CONVEX A(webAuth:completeSignIn)] Connection lost while action was in flight\\n" +
            "  synthetic-secret-token synthetic-oauth-code-123 https://tenant.example.com/private"
          );
        }
        if (scenario === "fetch_failed") {
          throw new TypeError("Failed to fetch");
        }
        if (scenario === "sign_in_failed") {
          throw new Error(
            "[CONVEX A(webAuth:completeSignIn)] Server Error: synthetic-secret-token " +
            "synthetic-oauth-code-123 https://tenant.example.com/private"
          );
        }
        throw new Error("unknown synthetic scenario");
      };
    }
    export function useQuery() { return undefined; }
    export function useMutation() { return async () => ({ ok: true }); }
    `,
  );

  buildSync({
    stdin: {
      resolveDir: process.cwd(),
      loader: "tsx",
      contents: `
        import React from "react";
        import { createRoot } from "react-dom/client";
        import { BrowserRouter, Route, Routes } from "react-router-dom";
        import { Callback } from "./web/src/pages/SignIn";

        const p = new URLSearchParams(window.location.search);
        const state = p.get("expectedState");
        if (state) {
          sessionStorage.setItem("lattice.oauth-state", state);
        } else {
          sessionStorage.removeItem("lattice.oauth-state");
        }
        const cfg = { org: "acme", clientId: "Iv1.synthetic", configured: true };
        createRoot(document.getElementById("root")!).render(
          <React.StrictMode>
            <BrowserRouter>
              <Routes>
                <Route
                  path="/auth/github/callback"
                  element={
                    <Callback
                      cfg={cfg}
                      onSession={(s) => {
                        (window as unknown as { __storedSessions: string[] }).__storedSessions.push(s);
                      }}
                    />
                  }
                />
                <Route path="/" element={<div data-testid="signed-in-home">Signed in home</div>} />
              </Routes>
            </BrowserRouter>
          </React.StrictMode>
        );
      `,
    },
    alias: { "convex/react": mockPath },
    bundle: true,
    jsx: "automatic",
    define: {
      "import.meta.env.DEV": "false",
      "process.env.NODE_ENV": '"production"',
    },
    outfile: path.join(dir, "app.js"),
  });

  writeFileSync(
    path.join(dir, "index.html"),
    '<!doctype html><html><body><div id="root"></div><script src="/app.js"></script></body></html>',
  );

  server = http.createServer((req, res) => {
    const pathname = (req.url || "/").split("?")[0];
    if (pathname === "/app.js") {
      res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8" });
      res.end(readFileSync(path.join(dir, "app.js")));
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end('<!doctype html><html><body><div id="root"></div><script src="/app.js"></script></body></html>');
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  browser = await launchBrowser();

  async function runScenario(query) {
    const context = await browser.newContext();
    const page = await context.newPage();
    const consoleEntries = [];
    const errorEntries = [];
    page.on("console", (msg) => {
      const text = msg.text();
      consoleEntries.push(text);
      if (msg.type() === "error") errorEntries.push(text);
    });
    page.on("pageerror", (err) => {
      const text = String(err);
      consoleEntries.push(text);
      errorEntries.push(text);
    });
    await page.goto(`${baseUrl}/auth/github/callback?${query}`);
    await page.waitForFunction(
      () =>
        Boolean(document.querySelector('[data-testid="signed-in-home"]')) ||
        Boolean(document.querySelector(".center-card")),
    );
    const result = await page.evaluate(() => ({
      pathname: window.location.pathname,
      heading: document.querySelector(".center-card h2")?.textContent ?? null,
      body: document.body.innerText,
      backHref: document.querySelector(".center-card a.btn")?.getAttribute("href") ?? null,
      calls: window.__signInCalls,
      sessions: window.__storedSessions,
      remainingState: sessionStorage.getItem("lattice.oauth-state"),
    }));
    await context.close();
    return {
      ...result,
      consoleText: consoleEntries.join("\n"),
      errorText: errorEntries.join("\n"),
    };
  }

  // 1. Success flow preserves auth behavior and never replays the code under StrictMode.
  {
    const res = await runScenario(
      "code=synthetic-oauth-code-123&state=state-ok&expectedState=state-ok&scenario=ok",
    );
    assert.equal(res.pathname, "/");
    assert.equal(res.calls.length, 1);
    assert.equal(res.calls[0].code, "synthetic-oauth-code-123");
    assert.equal(res.calls[0].redirectUri, `${baseUrl}/auth/github/callback`);
    assert.deepEqual(res.sessions, ["lws_synthetic_session_token_for_browser_test"]);
    assert.equal(res.remainingState, null);
    assert.equal(res.errorText, "");
    assert.equal(res.consoleText.includes("lws_synthetic_session_token_for_browser_test"), false);
    assert.equal(res.consoleText.includes("synthetic-oauth-code-123"), false);
  }

  // 2. Non-member flow preserved.
  {
    const res = await runScenario(
      "code=synthetic-oauth-code-123&state=state-nm&expectedState=state-nm&scenario=not_member",
    );
    assert.equal(res.heading, "This Lattice is for acme members");
    assert.equal(res.calls.length, 1);
    assert.deepEqual(res.sessions, []);
  }

  // 3. Explicit github_unreachable keeps GitHub unreachable wording.
  {
    const res = await runScenario(
      "code=synthetic-oauth-code-123&state=state-gh&expectedState=state-gh&scenario=github_unreachable",
    );
    assert.equal(res.heading, "Sign-in did not finish");
    assert.match(res.body, /Could not reach GitHub\. Try again in a minute\./);
    assert.equal(res.backHref, "/");
    assert.equal(res.calls.length, 1);
    assert.deepEqual(res.sessions, []);
  }

  // 4. Known dropped connection (Convex inflight loss & browser fetch failure).
  for (const scenario of ["connection_lost", "fetch_failed"]) {
    const res = await runScenario(
      `code=synthetic-oauth-code-123&state=state-drop&expectedState=state-drop&scenario=${scenario}`,
    );
    assert.equal(res.heading, "Sign-in did not finish");
    assert.match(res.body, /Connection to Lattice dropped while finishing sign-in/);
    assert.doesNotMatch(res.body, /github/i);
    assert.equal(res.backHref, "/");
    assert.equal(res.calls.length, 1, "must not replay OAuth code automatically");
    assert.deepEqual(res.sessions, []);
    assert.equal(res.remainingState, null);
    for (const leak of [
      "Connection lost while action was in flight",
      "synthetic-secret-token",
      "synthetic-oauth-code-123",
      "tenant.example.com",
      "Failed to fetch",
    ]) {
      assert.equal(res.body.includes(leak), false, `DOM leaked ${leak}`);
      assert.equal(res.consoleText.includes(leak), false, `console leaked ${leak}`);
    }
  }

  // 5. Other rejected sign-in shows distinct sanitized Lattice failure wording and no leaks.
  {
    const res = await runScenario(
      "code=synthetic-oauth-code-123&state=state-fail&expectedState=state-fail&scenario=sign_in_failed",
    );
    assert.equal(res.heading, "Sign-in did not finish");
    assert.match(res.body, /Lattice could not finish signing you in/);
    assert.doesNotMatch(res.body, /Connection to Lattice dropped/i);
    assert.doesNotMatch(res.body, /github/i);
    assert.equal(res.backHref, "/");
    assert.equal(res.calls.length, 1, "must not replay OAuth code automatically");
    assert.deepEqual(res.sessions, []);
    for (const leak of [
      "Server Error",
      "synthetic-secret-token",
      "synthetic-oauth-code-123",
      "tenant.example.com",
    ]) {
      assert.equal(res.body.includes(leak), false, `DOM leaked ${leak}`);
      assert.equal(res.consoleText.includes(leak), false, `console leaked ${leak}`);
    }
  }

  // 6. Explicit bad_code, not_configured, and invalid state preserved.
  {
    const badCode = await runScenario(
      "code=synthetic-oauth-code-123&state=state-bc&expectedState=state-bc&scenario=bad_code",
    );
    assert.match(badCode.body, /That sign-in link was not valid or has already been used\./);
    assert.equal(badCode.calls.length, 1);

    const notCfg = await runScenario(
      "code=synthetic-oauth-code-123&state=state-nc&expectedState=state-nc&scenario=not_configured",
    );
    assert.match(notCfg.body, /Sign-in is not set up on this instance yet\./);
    assert.equal(notCfg.calls.length, 1);

    const badState = await runScenario(
      "code=synthetic-oauth-code-123&state=wrong-state&expectedState=right-state&scenario=ok",
    );
    assert.match(badState.body, /That sign-in link was not valid or has already been used\./);
    assert.equal(badState.calls.length, 0);
    assert.deepEqual(badState.sessions, []);
  }

  console.log("signIn.browser.mjs: ok");
} finally {
  await browser?.close();
  if (server) await new Promise((resolve) => server.close(resolve));
  rmSync(dir, { recursive: true, force: true });
}
