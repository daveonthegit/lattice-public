// @vitest-environment node
// `lattice watch --work` as people run it, against the real rules: two people,
// each with a machine of their own, a connection that goes away, watchers that
// are killed, and a small script in place of an agent.
import { spawn, type ChildProcess } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createAuthedUser } from "./helpers";
import { team } from "./team";

const BIN = path.resolve("bin/lattice"), MACHINES = { desk: "alex-demo", studio: "jordan-demo" } as const;
type Machine = keyof typeof MACHINES;
let dir: string, server: Server, x: Awaited<ReturnType<typeof team>>, running: ChildProcess[];
/** What the network does: nothing gets through from these machines; or the answer to the next so many of one action is lost. */
let cut: Set<string>, lose: { op: string; left: number };

beforeEach(async () => {
  dir = mkdtempSync(path.join(tmpdir(), "work-test-")); x = await team(); running = []; cut = new Set(); lose = { op: "", left: 0 };
  let turn: Promise<unknown> = Promise.resolve();
  server = createServer((req, res) => {
    let body = ""; req.on("data", (d) => { body += d; });
    req.on("end", () => { turn = turn.then(async () => {
      const [, machine, rest] = /^\/(\w+)(\/.*)$/.exec(req.url!)!;
      if (cut.has(machine!)) return void req.socket.destroy();
      const r = await x.t.fetch(rest!, { method: req.method, headers: new Headers(req.headers as Record<string, string>), ...(body ? { body } : {}) }), text = await r.text();
      if (lose.left > 0 && body.includes(`"op":"${lose.op}"`)) { lose.left--; return void req.socket.destroy(); }
      res.statusCode = r.status; res.end(text);
    }).catch((e) => { res.statusCode = 500; res.end(String(e)); }); });
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  for (const [m, login] of Object.entries(MACHINES)) {
    const { token } = await createAuthedUser(x.t, login, "cli", "acme"); mkdirSync(path.join(dir, m));
    writeFileSync(path.join(dir, m, "acme.json"), JSON.stringify({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/${m}`, token, org: "acme", login }));
  }
});
afterEach(async () => {
  for (const p of running) if (p.exitCode === null && p.signalCode === null) { const gone = new Promise((ok) => p.on("close", ok)); p.kill("SIGTERM"); await gone; }
  server.close(); rmSync(dir, { recursive: true, force: true });
});

const start = (machine: Machine, agent: string, script: string, ...more: string[]) => {
  const file = path.join(dir, `${machine}-${agent}.sh`); writeFileSync(file, `lattice() { bash "$LATTICE_BIN" "$@"; }\ncat >>"$OUT/${machine}.got"\n${script}\n`);
  const p = spawn("bash", [BIN, "watch", "--work", `bash ${file}`, "--agent", agent, "--every", "1", ...more], { cwd: dir, env: { ...process.env, LATTICE_AGENT: "", LATTICE_ORG: "acme", LATTICE_CONFIG_DIR: path.join(dir, machine), LATTICE_CACHE_DIR: path.join(dir, machine, "cache"), LATTICE_BEAT: "1", OUT: dir, LATTICE_BIN: BIN } });
  let out = ""; p.stdout.on("data", (d) => { out += d; }); p.stderr.on("data", (d) => { out += d; });
  const over = new Promise<string>((ok) => p.on("close", () => ok(out)));
  running.push(p);
  return { p, over, get out() { return out; } };
};
const read = (f: string) => (existsSync(path.join(dir, f)) ? readFileSync(path.join(dir, f), "utf8") : "");
const got = (m: Machine) => read(`${m}.got`).trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
const say = (f: string) => appendFileSync(path.join(dir, f), "1");
const item = async (id: string) => (await x.alex.read("item.show", { id })) as any;
/** Waits for something to become true, and says what did not. */
const until = async (what: string, is: () => unknown) => { for (let n = 0; n < 300; n++) { if (await is()) return; await new Promise((ok) => setTimeout(ok, 100)); } throw new Error(`Never happened: ${what}\n${running.length} watchers`); };
/** Half an hour passes for everything that checks in. */
const lapse = () => x.t.run(async (ctx) => { for (const i of await ctx.db.query("work_items").collect()) if (i.hold) await ctx.db.patch(i._id, { hold: { ...i.hold, at: i.hold.at - 31 * 60_000, until: i.hold.until - 31 * 60_000 } }); });
const DONE = 'lattice item report "$LATTICE_ITEM" "Works" --branch "work/$LATTICE_ITEM" >/dev/null; lattice item done "$LATTICE_ITEM" "It works" >/dev/null';
const WAIT = 'while [ ! -e "$OUT/go" ]; do sleep 0.2; done';

it("starts each assignment once on two people’s machines, with the whole request, and finishes it", async () => {
  const brief = `Keep it short: ${"a long sentence about articles ".repeat(20)}`.trim(), ids = [await x.add("One", { brief }), await x.add("Two"), await x.add("Three")];
  await Promise.all([start("desk", "claude", DONE, "--once").over, start("studio", "codex", DONE, "--once").over]);
  const all = [...got("desk"), ...got("studio")];
  expect(all.map((g) => g.id).sort()).toEqual([...ids].sort());
  expect(all.find((g) => g.id === ids[0]).item.brief).toBe(brief);
  for (const id of ids) { const { item: i } = await item(id); expect(i).toMatchObject({ state: "done" }); expect(["alex-demo/claude", "jordan-demo/codex"]).toContain(`${i.owner}/${i.agent}`); }
}, 60_000);

it("goes on working without a connection, and goes on with the same work when it is back", async () => {
  const id = await x.add("One"), w = start("studio", "codex", `${WAIT}; ${DONE}`);
  await until("it started", () => got("studio").length);
  cut.add("studio"); await new Promise((ok) => setTimeout(ok, 9000)); await lapse(); // long enough for more than one check-in to fail
  expect((await item(id)).item).toMatchObject({ presence: "silent", owner: "jordan-demo" });
  cut.delete("studio");
  await until("it checked in again", async () => (await item(id)).item.presence === "reporting");
  say("go"); await until("it is done", async () => (await item(id)).item.state === "done");
  expect(got("studio")).toHaveLength(1); expect((await item(id)).item).toMatchObject({ owner: "jordan-demo", agent: "codex" });
  expect(w.out).not.toContain("Stopping");
}, 60_000);

it("stops an agent that comes back after another took over, keeps its files, and refuses what it still sends", async () => {
  const id = await x.add("One");
  const away = start("studio", "codex", `echo half >"$OUT/draft"; lattice item report "$LATTICE_ITEM" "Half of it works" --branch work/one >/dev/null; echo ready >"$OUT/said"; (while :; do sleep 0.2; echo . >>"$OUT/alive"; done) & ${WAIT}; lattice item done "$LATTICE_ITEM" "Late" >"$OUT/late" 2>&1`);
  await until("it reported", () => read("said"));
  cut.add("studio"); await lapse();
  const back = start("desk", "claude", `${WAIT}; ${DONE}`);
  await until("the other took over", () => got("desk").length);
  expect(got("desk")[0]).toMatchObject({ id, branch: "work/one-claude", resume: { lastProgress: { text: "Half of it works" }, attempts: [{ by: "jordan-demo/codex", how: "quiet", branch: "work/one" }] } });
  cut.delete("studio");
  await until("the earlier one was stopped", () => away.out.includes("Stopping the agent"));
  // Also what the agent had started in the background.
  await new Promise((ok) => setTimeout(ok, 600)); const alive = read("alive").length; await new Promise((ok) => setTimeout(ok, 900)); expect(read("alive").length).toBe(alive);
  expect(read("draft")).toBe("half\n"); expect(read("late")).toBe("");
  await until("it said that it stopped", async () => (await item(id)).requests.every((r: any) => r.state === "done"));
  expect((await item(id)).item).toMatchObject({ owner: "alex-demo", state: "in_progress", note: { by: "jordan-demo/codex" } });
  say("go"); await until("the new one finished", async () => (await item(id)).item.state === "done");
  expect(back.out).not.toContain("Stopping");
}, 60_000);

it("picks its work up again after the watcher was killed, and shuts out the agent that was left running", async () => {
  const id = await x.add("One"), script = `if mkdir "$OUT/first" 2>/dev/null; then lattice item report "$LATTICE_ITEM" "Half" --branch work/one >/dev/null; echo 1 >"$OUT/half"; ${WAIT}; lattice item done "$LATTICE_ITEM" "From the dead" >"$OUT/late" 2>&1
    else while [ ! -e "$OUT/again" ]; do sleep 0.2; done; ${DONE}; fi`;
  const first = start("studio", "codex", script), gone = new Promise((ok) => first.p.on("exit", ok));
  await until("it reported", () => read("half"));
  first.p.kill("SIGKILL"); await gone;
  start("studio", "codex", script);
  await until("the new watcher carried on", () => got("studio").length === 2);
  expect(got("studio")[1]).toMatchObject({ id, again: true, branch: "work/one" });
  say("go"); await until("the one left behind was refused", () => read("late"));
  expect(read("late")).toMatch(/has moved on since you started\. Stop here/);
  expect((await item(id)).item).toMatchObject({ state: "in_progress" });
  say("again"); await until("it is done", async () => (await item(id)).item.state === "done");
  expect((await item(id)).item.summary).toBe("It works");
}, 60_000);

it("puts the work back at once when the watcher is ended, and gives it to the next one", async () => {
  const id = await x.add("One"), first = start("studio", "codex", 'sleep 60');
  await until("it started", () => got("studio").length);
  first.p.kill("SIGTERM"); await first.over;
  expect((await item(id)).item).toMatchObject({ state: "ready", note: { text: "Its watcher was stopped." } });
  await start("desk", "claude", DONE, "--once").over;
  expect((await item(id)).item).toMatchObject({ state: "done", owner: "alex-demo" });
}, 60_000);

it("does not leave work behind when the answer that gave it was lost", async () => {
  const id = await x.add("One"); lose = { op: "work.take", left: 4 };
  start("studio", "codex", DONE);
  await until("it is done", async () => (await item(id)).item.state === "done");
  expect(got("studio")).toHaveLength(1);
  expect((await item(id)).attempts).toHaveLength(1);
}, 60_000);

it("asks a person after three runs that only ended", async () => {
  const id = await x.add("One"); start("studio", "codex", "exit 3");
  await until("it gave up", async () => (await item(id)).item.state === "blocked");
  await new Promise((ok) => setTimeout(ok, 2500));
  expect(got("studio")).toHaveLength(3);
  expect((await item(id)).attempts.map((a: any) => a.last)).toEqual(Array(3).fill("The agent stopped with an error (code 3)."));
}, 60_000);
