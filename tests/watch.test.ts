// @vitest-environment node
// `lattice watch` as a person runs it, against the real rules: two machines,
// each with its own folder, and commands in place of an agent and a message.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createAuthedUser } from "./helpers";
import { team } from "./team";

const BIN = path.resolve("bin/lattice");
let dir: string, server: Server, x: Awaited<ReturnType<typeof team>>;

beforeEach(async () => {
  dir = mkdtempSync(path.join(tmpdir(), "watch-test-")); x = await team();
  // One request at a time: the in-memory backend is one process, where Convex would retry a conflict.
  let turn: Promise<unknown> = Promise.resolve();
  server = createServer((req, res) => {
    let body = ""; req.on("data", (d) => { body += d; });
    req.on("end", () => { turn = turn.then(async () => {
      const r = await x.t.fetch(req.url!, { method: req.method, headers: new Headers(req.headers as Record<string, string>), ...(body ? { body } : {}) });
      res.statusCode = r.status; res.end(await r.text());
    }).catch((e) => { res.statusCode = 500; res.end(String(e)); }); });
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  for (const m of ["one", "two"]) {
    const { token } = await createAuthedUser(x.t, "alex-demo", "cli", "acme"); mkdirSync(path.join(dir, m));
    writeFileSync(path.join(dir, m, "acme.json"), JSON.stringify({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, token, org: "acme", login: "alex-demo" }));
  }
});
afterEach(() => { server.close(); rmSync(dir, { recursive: true, force: true }); });

const watch = (machine: string, run: string, tell: string) => new Promise<string>((ok) => {
  const p = spawn("bash", [BIN, "watch", "--once", "--do", run, "--tell", tell], { cwd: dir, env: { ...process.env, LATTICE_ORG: "acme", LATTICE_CONFIG_DIR: path.join(dir, machine), LATTICE_CACHE_DIR: path.join(dir, machine, "cache"), LATTICE_AGENT: "watch", OUT: dir, LATTICE_BIN: BIN } });
  let out = ""; p.stdout.on("data", (d) => { out += d; }); p.stderr.on("data", (d) => { out += d; }); p.on("close", () => ok(out));
});
const lines = (f: string) => (existsSync(path.join(dir, f)) ? readFileSync(path.join(dir, f), "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []);
// The agent signs in under a name of its own, as real ones do.
const ANSWER = 'cat >>"$OUT/did"; LATTICE_AGENT=claude bash "$LATTICE_BIN" ask answer "$LATTICE_ASK" "Renamed it" --version "$LATTICE_ASK_VERSION" >/dev/null';
const send = async (text: string) => (await x.jordanAgent.act("ask.send", { to: "alex-demo", text })).id as string;
const states = async () => Object.fromEntries((await x.t.run((ctx) => ctx.db.query("asks").collect())).map((a) => [a.askId, a.state]));

it("does each question once on two machines, tells the person once, and tells the asker the answer", async () => {
  const a = await send("Rename the settings label"), b = await send("Rename the export label"), c = await send("Deploy the reader app after lunch");
  await Promise.all(["one", "two"].map((m) => watch(m, ANSWER, 'cat >>"$OUT/told"')));
  expect(lines("did").map((l) => l.ask.id).sort()).toEqual([a, b].sort());
  expect(lines("told")).toMatchObject([{ id: c, text: "Deploy the reader app after lunch", why: ["release"], choices: expect.arrayContaining([expect.objectContaining({ op: "ask.clear" })]) }]);
  expect(await states()).toEqual({ [a]: "done", [b]: "done", [c]: "open" });
  expect((await x.jordanAgent.act("inbox.hear")).news.filter((n: any) => n.text.includes("Renamed it"))).toHaveLength(2);
  await watch("two", ANSWER, 'cat >>"$OUT/told"');
  expect(lines("did")).toHaveLength(2); expect(lines("told")).toHaveLength(1);
}, 60_000);

it("brings a question to the person when the command only ends, and never closes it", async () => {
  const id = await send("Rename the settings label");
  const out = await watch("one", "cat >/dev/null", 'cat >>"$OUT/told"');
  expect(out).toContain("was not answered");
  expect(lines("told")).toMatchObject([{ id, state: "person", why: ["blocked"], note: expect.stringContaining("ended without an answer") }]);
  expect(await states()).toEqual({ [id]: "open" });
}, 60_000);
