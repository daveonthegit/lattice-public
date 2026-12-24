// The real web app in headless Chromium against the in-memory backend, for the
// large-workspace suite and for taking pictures of it. Only the network client
// is replaced.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { chromium } from "playwright-core";
import { createServer } from "vite";

export const root = fileURLToPath(new URL("..", import.meta.url));
Object.assign(process.env, { LATTICE_ALLOW_DEMO_SEED: "1", LATTICE_GITHUB_ORG: "example-org" });

// Reads again after every action, as a live subscription would.
const CLIENT = `
import React, { useCallback, useEffect, useState } from "react";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
const ears = new Set(); window.__sent = [];
window.__live = () => Promise.all([...ears].map((l) => l())); // what someone else did meanwhile reaches the page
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


export const SIZES = { desktop: { width: 1440, height: 900 }, phone: { width: 390, height: 844 } };

/** Starts the app. `plant` fills the invented team's workspace before the first page. */
export async function openApp() {
  const load = (path) => server.ssrLoadModule(path);
  const { createTestBackend } = await load("/../tests/helpers.ts"), { api, internal } = await load("/../convex/_generated/api.js");
  await server.listen();
  const base = `http://127.0.0.1:${server.httpServer.address().port}`, browser = await launch(), errors = [];
  return {
    base, browser, errors, load, api, internal,
    /** One backend for as many pages as wanted. */
    async team(plant) {
      const t = createTestBackend(), seed = await t.action(internal.seedTeam.team, {});
      await plant?.(t);
      backend = { t, api, seed };
      return { t, seed, read: (op, args = {}) => t.query(api.ops.read, { session: seed.session, op, args }) };
    },
    async page(size, path = "/", session = backend.seed.session) {
      const phone = size === "phone", context = await browser.newContext({ viewport: SIZES[size], isMobile: phone, hasTouch: phone, reducedMotion: "reduce", permissions: [] });
      await context.addInitScript((s) => localStorage.setItem("lattice.session", s), session);
      const page = await context.newPage(); page.setDefaultTimeout(20_000);
      page.on("pageerror", (e) => errors.push(e.message)); page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
      await page.goto(base + path);
      return { page, close: () => context.close() };
    },
    settle: async () => { while (open.size) await Promise.all(open); },
    async stop() { await browser.close(); await server.close(); rmSync(cache, { recursive: true, force: true }); },
  };
}
