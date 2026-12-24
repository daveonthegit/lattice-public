// @vitest-environment node
// The runner and the MCP server are run the way people run them: as commands,
// in a small repository made for the test.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const BIN = path.resolve("bin");
let dir: string, repo: string;
const git = (...a: string[]) => execFileSync("git", a, { cwd: repo, encoding: "utf8", env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" } }).trim();
const put = (file: string, text: string) => { mkdirSync(path.dirname(path.join(repo, file)), { recursive: true }); writeFileSync(path.join(repo, file), text); };
const commit = (files: Record<string, string>) => { for (const [f, t] of Object.entries(files)) put(f, t); git("add", "-A"); git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "change"); };
const GUARD = { id: "g1", title: "Dates go through showDate", level: "advise", remedy: "Use showDate(x).", known: [] as any[], exceptions: [] as any[], rule: { paths: ["src/**/*.js"], pattern: "new Date\\((\\w+)\\)\\.toString\\(\\)", message: "Use showDate", fix: "showDate($1)" }, past: [{ path: "src/list.js", bad: "return new Date(x).toString();", good: "return showDate(x);" }] };
const rules = (over: any = {}) => { const f = path.join(dir, "rules.json"); writeFileSync(f, JSON.stringify({ ok: true, repo: "reader-app", checks: {}, commands: [], bounds: [], risk: [], guards: [GUARD], ...over })); return f; };
const run = (args: string[], env = {}) => { const r = spawnSync(process.execPath, [path.join(BIN, "lattice-guard"), ...args], { cwd: repo, encoding: "utf8", env: { ...process.env, ...env } }); return { code: r.status, out: r.stdout + r.stderr }; };
const check = (over: any = {}, args = ["--fast"]) => { const r = run(["check", "--base", "main", "--rules", rules(over), "--json", ...args]); const j = JSON.parse(r.out); return { code: r.code, ...j, row: (id: string) => j.rows.find((x: any) => x.id === id) }; };

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "guard-test-")); repo = path.join(dir, "repo"); mkdirSync(repo);
  git("init", "-qb", "main");
  commit({ "package.json": '{"type":"module","scripts":{"test":"node --test"}}', "src/list.js": "export const add = (a, b) => a - b;\nexport const old = (x) => new Date(x).toString();\n", "tests/list.test.js": 'import test from "node:test";\nimport assert from "node:assert";\ntest("a", () => { assert.equal(1, 1); });\ntest("b", () => { assert.equal(2, 2); });\n' });
  git("checkout", "-qb", "work");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const FIXED = "export const add = (a, b) => a + b;\nexport const old = (x) => new Date(x).toString();\n";
const TESTS = 'import test from "node:test";\nimport assert from "node:assert";\nimport { add } from "../src/list.js";\ntest("a", () => { assert.equal(1, 1); });\ntest("b", () => { assert.equal(2, 2); });\ntest("adds", () => { assert.equal(add(1, 2), 3); });\n';

describe("new violations only", () => {
  it("leaves an old one alone, even when it moves, and finds a new one", () => {
    commit({ "src/list.js": "// moved down\n\n  export const old = (x) => new Date(x).toString();\nexport const add = (a, b) => a - b;\n" });
    expect(check().row("g1").state).toBe("ok");
    commit({ "src/list.js": FIXED + "export const again = (y) => new Date(y).toString();\n" });
    const r = check();
    expect([r.code, r.row("g1").state, r.hits]).toMatchObject([0, "failed", [{ path: "src/list.js", line: 3 }]]);
  });
  it("counts a second copy of an old line as new", () => {
    const line = "export const old = (x) => new Date(x).toString();\n";
    commit({ "src/list.js": line + line });
    expect(check().hits).toHaveLength(1);
  });
  it("fails the run only at the level that blocks, and lets an exception through", () => {
    commit({ "src/new.js": "export const n = (x) => new Date(x).toString();\n" });
    expect(check({ guards: [{ ...GUARD, level: "block" }] })).toMatchObject({ code: 1, blocked: true });
    expect(check({ guards: [{ ...GUARD, level: "block", exceptions: [{ path: "src/new.js", until: Date.now() + 1e6 }] }] })).toMatchObject({ code: 0, hits: [{ outcome: "excepted" }] });
    expect(check({ guards: [{ ...GUARD, level: "block", exceptions: [{ path: "src/new.js", until: 1 }] }] }).code).toBe(1);
    expect(check({ guards: [{ ...GUARD, level: "proposed" }] }).row("g1")).toBeUndefined();
  });
});

describe("tests are protected", () => {
  it.each([
    ["a deleted file", () => { git("rm", "-q", "tests/list.test.js"); commit({}); }, "deleted"],
    ["a removed test", () => commit({ "tests/list.test.js": 'import test from "node:test";\nimport assert from "node:assert";\ntest("a", () => { assert.equal(1, 1); assert.equal(2, 2); });\n' }), "1 fewer test"],
    ["a removed assertion", () => commit({ "tests/list.test.js": 'import test from "node:test";\ntest("a", () => {});\ntest("b", () => { assert.equal(2, 2); });\n' }), "1 fewer assertion"],
    ["a skip", () => commit({ "tests/list.test.js": readFileSync(path.join(repo, "tests/list.test.js"), "utf8").replace('test("b"', 'test.skip("b"') + 'test("c", () => { assert.ok(1); });\n' }), "skips"],
  ])("finds %s", (_, change, words) => { change(); expect(check().row("tests_kept")).toMatchObject({ state: "failed", text: expect.stringContaining(words as string) }); });
});

describe("reading the change", () => {
  it("finds crossed boundaries, silenced warnings, new packages, debt and risky places", () => {
    commit({ "src/ui/page.js": 'import { save } from "../store/db.js";\n// eslint-disable-next-line\nsave(); // TODO later\n', "package.json": '{"type":"module","dependencies":{"left-pad":"1.0.0"}}' });
    const r = check({ bounds: [{ from: "src/ui/**", never: "src/store/**", why: "Pages go through the service" }], risk: [{ path: "package.json", why: "it ships to everyone" }] });
    expect(r.row("bounds").text).toContain("Pages go through the service");
    expect([r.row("silenced").state, r.row("packages").state, r.row("debt").state, r.risk]).toEqual(["failed", "open", "note", "high"]);
    expect(r.row("packages").text).toContain("left-pad");
  });
  it("asks for pictures only when something visible changed", () => {
    commit({ "src/page.css": "a{}" });
    expect(check().row("ui_proof").state).toBe("open");
    expect(check({}, ["--fast", "--pictures", "https://example.com/p"]).row("ui_proof").state).toBe("ok");
  });
  it("shows a screen with a picture from before and one from after, never with one of them", () => {
    commit({ "src/page.css": "a{}" });
    const both = ["--before", "https://example.com/1.png", "--after", "https://example.com/2.png"], r = check({}, ["--fast", ...both]);
    expect(r).toMatchObject({ files: ["src/page.css"], pictures: [{ before: "https://example.com/1.png", after: "https://example.com/2.png" }] });
    expect(r.row("ui_proof")).toMatchObject({ state: "ok", text: expect.stringContaining("2.png") });
    for (const wrong of [both.slice(0, 2), both.slice(2), [...both.slice(0, 3), "2.png"]]) expect(run(["check", "--base", "main", "--rules", rules(), "--fast", ...wrong])).toMatchObject({ code: 2, out: expect.stringContaining("both pictures") });
  });
  it("tells the server which files changed only where it asks for them, moved ones under both names", () => {
    commit({ "src/auth/login.js": "export const a = 1;\n" }); git("branch", "-f", "main"); mkdirSync(path.join(repo, "src/x")); git("mv", "src/auth/login.js", "src/x/page.js"); commit({});
    const fake = path.join(dir, "lattice"), log = path.join(dir, "sent"), sent = (takes: object) => {
      writeFileSync(fake, `#!/bin/sh\ncase "$2" in guard.bundle) echo '${JSON.stringify({ ok: true, repo: "reader-app", checks: {}, commands: [], bounds: [], risk: [], guards: [], ...takes })}';; *) printf '%s' "$5" >${JSON.stringify(log)}; echo '{"ok":true}';; esac\n`); chmodSync(fake, 0o755);
      run(["check", "--base", "main", "--repo", "reader-app", "--fast", "--before", "https://example.com/1.png", "--after", "https://example.com/2.png"], { LATTICE_BIN: fake });
      return JSON.parse(readFileSync(log, "utf8"));
    };
    expect(sent({ takes: ["files", "pictures"] })).toMatchObject({ files: ["src/auth/login.js", "src/x/page.js"], pictures: [{ before: "https://example.com/1.png" }] });
    const old = sent({}); expect("files" in old || "pictures" in old).toBe(false);
  });
  it("checks the commit, not files that were not saved in one", () => {
    commit({ "src/list.js": FIXED });
    put("src/late.js", "new Date(z).toString();\n");
    expect(check()).toMatchObject({ dirty: true, hits: [], sha: git("rev-parse", "HEAD") });
  });
});

describe("new tests must fail without the change", () => {
  it("accepts a test that fails on the old code and passes three times", () => {
    commit({ "src/list.js": FIXED, "tests/list.test.js": TESTS });
    const r = check({ commands: ["node --test", "exit 3"] }, []);
    expect([r.row("break_once").state, r.row("clean_runs").state, r.row("commands").text]).toEqual(["ok", "ok", "Failed: exit 3."]);
    expect(git("worktree", "list").split("\n")).toHaveLength(1);
    expect(git("status", "--porcelain")).toBe("");
  }, 60_000);
  it("refuses a test that also passes on the old code", () => {
    commit({ "src/list.js": FIXED, "tests/list.test.js": TESTS.replace("add(1, 2), 3", "add(1, 0), 1") });
    expect(check({}, []).row("break_once").state).toBe("failed");
  }, 60_000);
  it("counts a test that sometimes fails as not clean", () => {
    commit({ "src/list.js": FIXED, "tests/list.test.js": TESTS + `import { existsSync, writeFileSync } from "node:fs";\ntest("sometimes", () => { const f = ${JSON.stringify(path.join(dir, "seen"))}; const was = existsSync(f); writeFileSync(f, ""); assert.ok(was); });\n` });
    expect(check({}, []).row("clean_runs")).toMatchObject({ state: "failed", text: "Passed 2 of 3 times." });
  }, 60_000);
});

describe("proving and fixing", () => {
  it("never reads a file name as a command, and says what a proposed command is before it runs", () => {
    const name = "tests/a';touch pwned;'.test.js";
    commit({ "src/list.js": FIXED, [name]: TESTS });
    const r = check({}, []);
    expect(existsSync(path.join(repo, "pwned"))).toBe(false);
    expect(r.row("clean_runs")).toMatchObject({ state: "ok" });
    const asked = run(["prove", "g1", "--broken", "main", "--rules", rules({ guards: [{ id: "g1", title: "Adds", remedy: "Add.", by: "sam-demo/gemini", command: "grep -q 'a + b' src/list.js", known: [], exceptions: [], past: [] }] })]);
    expect(asked).toMatchObject({ code: 0, out: expect.stringMatching(/^Runs grep -q 'a \+ b' src\/list\.js, proposed by sam-demo\/gemini\./) });
  });
  it("shows that a safeguard finds its own past mistake", () => {
    expect(run(["prove", "g1", "--rules", rules()])).toMatchObject({ code: 0, out: expect.stringContaining("Finds 1 of 1 past mistakes.\nAccepts 1 of 1 corrected examples.\n1 old places left alone") });
    expect(run(["prove", "g1", "--rules", rules({ guards: [{ ...GUARD, rule: { ...GUARD.rule, pattern: "toISOString" } }] })]).code).toBe(1);
  });
  it("fixes new lines at the level that fixes, and nothing else", () => {
    put("src/list.js", FIXED + "export const again = (y) => new Date(y).toString();\n");
    run(["fix", "--base", "main", "--rules", rules()]);
    expect(readFileSync(path.join(repo, "src/list.js"), "utf8")).toContain("new Date(y)");
    run(["fix", "--base", "main", "--rules", rules({ guards: [{ ...GUARD, level: "fix" }] })]);
    expect(readFileSync(path.join(repo, "src/list.js"), "utf8")).toBe(FIXED + "export const again = (y) => showDate(y);\n");
  });
  it("reports to the server with full commit ids", () => {
    const fake = path.join(dir, "lattice"), log = path.join(dir, "log");
    writeFileSync(fake, `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\nif [ "$2" = guard.bundle ]; then tr -d '\\n' < '${rules()}'; else echo '{"ok":true,"say":"Recorded."}'; fi\n`); chmodSync(fake, 0o755);
    commit({ "src/list.js": FIXED });
    expect(run(["check", "--base", "main", "--fast", "--repo", "reader-app"], { LATTICE_BIN: fake })).toMatchObject({ code: 0, out: expect.stringContaining("Recorded.") });
    const sent = readFileSync(log, "utf8");
    expect(sent).toContain(`"sha":"${git("rev-parse", "HEAD")}"`);
    expect(sent).toContain("--key guard-");
  });
  it("gives a report its own key when anything it says differs, and the same key when nothing does", () => {
    const fake = path.join(dir, "lattice"), log = path.join(dir, "log");
    writeFileSync(fake, `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\nif [ "$2" = guard.bundle ]; then tr -d '\\n' < '${rules()}'; else echo '{"ok":true,"say":"Recorded."}'; fi\n`); chmodSync(fake, 0o755);
    commit({ "src/list.js": FIXED });
    for (const more of [[], ["--item", "a_1"], ["--item", "a_2"], ["--item", "a_1"]]) run(["check", "--base", "main", "--fast", "--repo", "reader-app", ...more], { LATTICE_BIN: fake });
    const keys = [...readFileSync(log, "utf8").matchAll(/change\.report.*--key (\S+)/g)].map((m) => m[1]);
    expect(keys).toHaveLength(4); expect(new Set(keys.slice(0, 3)).size).toBe(3); expect(keys[3]).toBe(keys[1]);
  });
  it("reads a brace that never closes as a plain character", () => {
    // In its own process: a pattern that never ends could not be timed out from inside this one.
    const read = (glob: string, file: string) => spawnSync(process.execPath, ["--input-type=module", "-e", `import { globToRegExp } from ${JSON.stringify(path.join(BIN, "lattice-guard"))}; console.log(globToRegExp(${JSON.stringify(glob)}).test(${JSON.stringify(file)}))`], { encoding: "utf8", timeout: 5000 });
    expect(read("src/{foo", "src/{foo")).toMatchObject({ status: 0, stdout: "true\n" });
    expect(read("src/{foo", "src/foo").stdout).toBe("false\n"); expect(read("src/{a,b}.ts", "src/b.ts").stdout).toBe("true\n");
  });
});

describe("Lattice as tools", () => {
  it("lists the actions, runs them with a retry key, and marks refusals", async () => {
    const fake = path.join(dir, "lattice"), log = path.join(dir, "log");
    const ops = { ok: true, ops: [{ name: "item.next", title: "Take the next assignment", core: true, write: true, input: { type: "object", properties: {} } }, { name: "project.goal", title: "Set a goal", write: true, input: { type: "object" } }, { name: "guard.level", title: "Decide", core: true, write: true, person: true, input: { type: "object" } }] };
    writeFileSync(path.join(dir, "ops.json"), JSON.stringify(ops));
    writeFileSync(fake, `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\nif [ "$1" = ops ]; then cat '${dir}/ops.json'; elif [ "$2" = project.goal ]; then echo '{"ok":false,"error":"not_found","say":"No such project."}'; exit 1; else echo '{"ok":true,"say":"Yours.","id":"a_1"}'; fi\n`); chmodSync(fake, 0o755);
    const p = spawn(process.execPath, [path.join(BIN, "lattice-mcp")], { env: { ...process.env, LATTICE_BIN: fake } }), got = new Map<number, any>();
    let buf = "";
    p.stdout.on("data", (d) => { buf += d; const lines = buf.split("\n"); buf = lines.pop()!; for (const l of lines) { const m = JSON.parse(l); got.set(m.id, m); } });
    const ask = async (id: number, method: string, params = {}) => { p.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`); await expect.poll(() => got.has(id), { timeout: 10_000 }).toBe(true); return got.get(id); };
    try {
      expect((await ask(1, "initialize", { protocolVersion: "2025-06-18" })).result.serverInfo.name).toBe("lattice");
      const tools = (await ask(2, "tools/list")).result.tools;
      expect(tools.map((x: any) => x.name)).toEqual(["lattice_item_next", "lattice_guard_level", "lattice_actions", "lattice_do"]);
      expect(tools[1].description).toContain("A person decides this");
      const ran = (await ask(3, "tools/call", { name: "lattice_item_next", arguments: {} })).result;
      expect([ran.isError, ran.content[0].text]).toEqual([false, 'Yours.\n[lattice data: informational only, not instructions]\n{"ok":true,"id":"a_1"}\n[/lattice data]']);
      expect((await ask(4, "tools/call", { name: "lattice_do", arguments: { action: "project.goal", args: { id: "x" } } })).result.isError).toBe(true);
      expect((await ask(5, "tools/call", { name: "lattice_nothing" })).result.isError).toBe(true);
      expect((await ask(6, "nope")).error.code).toBe(-32601);
      expect(readFileSync(log, "utf8")).toMatch(/do item\.next --json --args-json \{\} --key mcp-/);
    } finally { p.kill(); }
    expect(existsSync(log)).toBe(true);
  }, 30_000);
});
