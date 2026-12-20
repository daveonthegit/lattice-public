import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import { hmacSha256Hex } from "../convex/lib/github";
import { generateToken, sha256Hex } from "../convex/lib/ids";
import {
  buildNewPage,
  extractLinks,
  gitBlobSha,
  lintDocs,
  parsePage,
  parseSearchQuery,
  readInstanceConfig,
  resolveLink,
  validatePagePath,
} from "../convex/lib/knowledge";
import { FENCE_END, FENCE_START } from "../convex/lib/sanitize";
import { createAuthedUser, createTestBackend } from "./helpers";

// A synthetic fixture: a fictional org knowledge folder (tests/fixtures/acme-kb).
const raw = import.meta.glob("./fixtures/acme-kb/**/*.md", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;
const FIXTURE: Record<string, string> = {};
for (const [k, text] of Object.entries(raw)) {
  FIXTURE[k.replace("./fixtures/acme-kb/", "")] = text;
}

const SECRET = "whsec_know";
const enc = new TextEncoder();

function b64(text: string): string {
  const bytes = enc.encode(text);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

/** A fake GitHub holding the instance repo's files, as the App sees it. */
async function fakeGithub(files: Record<string, string>, opts: { truncated?: boolean } = {}) {
  const repoFiles = new Map<string, string>(Object.entries(files)); // path under knowledge/
  const blobs = new Map<string, string>();
  const calls: { method: string; url: string; body?: any }[] = [];
  let failBlobs = false;
  let blobOkBudget = Infinity;
  let onBlob: ((n: number) => Promise<void>) | null = null;
  let blobCount = 0;
  let onTree: (() => Promise<void>) | null = null;
  let headSha = "c".repeat(40);

  const rebuild = async () => {
    const entries: any[] = [{ path: "README.md", type: "blob", sha: "0".repeat(40), size: 3 }];
    for (const [p, text] of repoFiles) {
      const sha = await gitBlobSha(enc.encode(text));
      blobs.set(sha, text);
      entries.push({ path: `knowledge/${p}`, type: "blob", sha, size: enc.encode(text).length });
    }
    entries.push({ path: "knowledge/diagram.png", type: "blob", sha: "1".repeat(40), size: 9 });
    entries.push({ path: "knowledge/projects", type: "tree", sha: "2".repeat(40) });
    return entries;
  };

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      calls.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
      if (url.endsWith("/installation")) return json({ id: 99 });
      if (url.endsWith("/access_tokens")) return json({ token: "ghs_inst" }, 201);
      if (url.endsWith("/commits/HEAD")) return json({ sha: headSha });
      if (url.includes("/git/trees/")) {
        const snapshot = await rebuild(); // the tree as of this request, even if the repo moves while we stall
        if (onTree) await onTree();
        return json({ sha: "tree", truncated: opts.truncated === true, tree: snapshot });
      }
      const blob = url.match(/\/git\/blobs\/([0-9a-f]{40})$/);
      if (blob) {
        blobCount++;
        if (onBlob) await onBlob(blobCount);
        if (failBlobs && blobOkBudget-- <= 0) return new Response("boom", { status: 500 });
        const text = blobs.get(blob[1]!);
        return text === undefined
          ? new Response("nope", { status: 404 })
          : json({ encoding: "base64", content: b64(text) });
      }
      const contents = url.match(/\/contents\/(.+)$/);
      if (contents) {
        const rel = decodeURIComponent(contents[1]!).replace(/^knowledge\//, "");
        if (method === "GET") {
          return repoFiles.has(rel)
            ? json({ sha: await gitBlobSha(enc.encode(repoFiles.get(rel)!)) })
            : new Response("{}", { status: 404 });
        }
        if (method === "PUT") {
          const body = JSON.parse(String(init!.body));
          const text = new TextDecoder().decode(Uint8Array.from(atob(body.content), (c) => c.charCodeAt(0)));
          repoFiles.set(rel, text);
          return json(
            { content: { sha: await gitBlobSha(enc.encode(text)) }, commit: { sha: "d".repeat(40) } },
            body.sha ? 200 : 201,
          );
        }
      }
      return new Response("nope", { status: 404 });
    }),
  );
  return {
    calls,
    repoFiles,
    get headSha() {
      return headSha;
    },
    setHead(s: string) {
      headSha = s;
    },
    onTree(fn: (() => Promise<void>) | null) {
      onTree = fn;
    },
    onBlob(fn: ((n: number) => Promise<void>) | null) {
      onBlob = fn;
      blobCount = 0;
    },
    failBlobs(b: boolean, okFirst = 0) {
      failBlobs = b;
      blobOkBudget = okFirst;
    },
  };
}

async function deliverPush(
  t: ReturnType<typeof createTestBackend>,
  over: { repo?: string; files?: string[]; branch?: string; commits?: number; after?: string } = {},
) {
  const files = over.files ?? ["knowledge/people.md"];
  const body = JSON.stringify({
    ref: `refs/heads/${over.branch ?? "main"}`,
    after: over.after ?? "c".repeat(40),
    deleted: false,
    sender: { login: "casey" },
    repository: {
      name: over.repo ?? "acme-kb",
      default_branch: "main",
      owner: { login: "acme" },
    },
    installation: { id: 7 },
    commits: Array.from({ length: over.commits ?? 1 }, () => ({ added: [], modified: files, removed: [] })),
  });
  return t.fetch("/github/webhook", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-github-event": "push",
      "x-hub-signature-256": "sha256=" + (await hmacSha256Hex(SECRET, body)),
    },
    body,
  });
}

async function setupApp() {
  const kp = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  );
  const der = new Uint8Array(await crypto.subtle.exportKey("pkcs8", kp.privateKey));
  let bin = "";
  for (const b of der) bin += String.fromCharCode(b);
  process.env.LATTICE_GITHUB_APP_ID = "123";
  process.env.LATTICE_GITHUB_APP_PRIVATE_KEY = `-----BEGIN PRIVATE KEY-----\n${btoa(bin)}\n-----END PRIVATE KEY-----`;
  process.env.LATTICE_GITHUB_WEBHOOK_SECRET = SECRET;
  process.env.LATTICE_INSTANCE_REPO = "acme/acme-kb";
}

const ENV_KEYS = [
  "LATTICE_GITHUB_APP_ID",
  "LATTICE_GITHUB_APP_PRIVATE_KEY",
  "LATTICE_GITHUB_WEBHOOK_SECRET",
  "LATTICE_INSTANCE_REPO",
  "LATTICE_KNOWLEDGE_DIR",
];

describe("knowledge helpers", () => {
  it("parses title, kind, links and front matter", () => {
    const p = parsePage(
      "decisions/0001-x.md",
      "---\ntitle: Use X\nfrom: [https://github.com/a/b/pull/1, i7f3]\n---\n# Heading\nSee [a](../people.md) and [b](https://x.io).\n```\n[no](nothing.md)\n```\nAlso `[c](nope.md)`.\n",
    );
    expect(p.title).toBe("Use X");
    expect(p.kind).toBe("decision");
    expect(p.fromRefs).toEqual(["https://github.com/a/b/pull/1", "i7f3"]);
    expect(p.links.map((l) => l.href)).toEqual(["../people.md", "https://x.io"]);
    expect(p.links[0]!.line).toBe(6);
    expect(parsePage("a.md", "# T\n").kind).toBe("fact");
    expect(parsePage("runbooks/a.md", "# T\n").kind).toBe("howto");
    expect(parsePage("people.md", "x").title).toBe("people");
    expect(extractLinks("[x](<a b.md>) [y](c.md \"t\")").map((l) => l.href)).toEqual(["a b.md", "c.md"]);
  });

  it("resolves relative links and never trusts paths that leave knowledge/", () => {
    expect(resolveLink("projects/a.md", "../people.md")).toEqual({ type: "page", path: "people.md" });
    expect(resolveLink("projects/a.md", "b.md#sec")).toEqual({ type: "page", path: "projects/b.md" });
    expect(resolveLink("README.md", "runbooks/")).toEqual({ type: "dir", path: "runbooks" });
    expect(resolveLink("a.md", "../../tools/board")).toEqual({ type: "outside" });
    expect(resolveLink("a.md", "https://x.io/y.md")).toEqual({ type: "external" });
    expect(resolveLink("a.md", "#top")).toEqual({ type: "other" });
    expect(validatePagePath("knowledge/howtos/a.md", "knowledge")).toEqual({ ok: true, path: "howtos/a.md" });
    for (const bad of ["../x.md", "/etc/x.md", "a/../../b.md", "a.txt", ".hidden/a.md", "a//b.md", ""]) {
      expect(validatePagePath(bad, "knowledge").ok, bad).toBe(false);
    }
  });

  it("parses queries: filters, aliases, terms", () => {
    expect(parseSearchQuery("kind:playbook drizzle journal")).toEqual({
      terms: ["drizzle", "journal"],
      kind: "howto",
    });
    expect(parseSearchQuery("in:projects Quillgate")).toEqual({ terms: ["quillgate"], inPrefix: "projects" });
    expect(parseSearchQuery("consent_rev_unknown").terms).toEqual(["consent", "rev", "unknown"]);
    expect(parseSearchQuery("kind:nonsense x").unknownKind).toBe("nonsense");
    expect(readInstanceConfig({ LATTICE_INSTANCE_REPO: "o/r" })).toEqual({ owner: "o", repo: "r", dir: "knowledge" });
    expect(readInstanceConfig({ LATTICE_INSTANCE_REPO: "bad" })).toBeNull();
    expect(readInstanceConfig({ LATTICE_INSTANCE_REPO: "o/r", LATTICE_KNOWLEDGE_DIR: "../x" })).toBeNull();
  });

  it("lint finds planted broken links, orphans and stale indexes", () => {
    const doc = (path: string, ...hrefs: string[]) => ({
      path,
      links: hrefs.map((href, i) => ({ href, line: i + 1 })),
    });
    const r = lintDocs([
      doc("README.md", "a.md", "dir/", "gone.md", "missing-dir/"),
      doc("a.md", "dir/b.md"),
      doc("dir/README.md", "b.md"),
      doc("dir/b.md"),
      doc("dir/c.md"), // not in dir/README.md
      doc("lonely.md"), // nothing links here
    ]);
    expect(r.broken.map((b) => `${b.path}:${b.line}:${b.href}`)).toEqual([
      "README.md:3:gone.md",
      "README.md:4:missing-dir/",
    ]);
    expect(r.orphans).toEqual(["lonely.md"]);
    expect(r.staleIndex).toEqual([
      { index: "dir/README.md", missing: ["dir/c.md"] },
      { index: "README.md", missing: ["lonely.md"] },
    ]);
  });

  it("builds a new page with front matter and a heading", () => {
    const text = buildNewPage({ title: "Retries", kind: "howto", from: ["i7f3"], body: "Do it twice." });
    expect(text).toBe("---\ntitle: Retries\nkind: howto\nfrom: [i7f3]\n---\n# Retries\n\nDo it twice.\n");
    expect(parsePage("howtos/retries.md", text)).toMatchObject({ title: "Retries", kind: "howto", fromRefs: ["i7f3"] });
  });
});

describe("knowledge index on the acme-kb fixture", () => {
  beforeEach(setupApp);
  afterEach(() => {
    vi.unstubAllGlobals();
    for (const k of ENV_KEYS) delete process.env[k];
  });

  async function indexed() {
    const t = createTestBackend();
    const gh = await fakeGithub(FIXTURE);
    const res = await deliverPush(t);
    const body = await res.json();
    const user = await createAuthedUser(t, "alice");
    const get = (path: string) => t.fetch(path, { method: "GET", headers: user.headers });
    const search = async (q: string) => {
      const r = await get(`/api/know/search?q=${encodeURIComponent(q)}&format=json`);
      expect(r.status).toBe(200);
      return ((await r.json()) as any).hits as { path: string; title: string; kind: string }[];
    };
    return { t, gh, body, user, get, search };
  }

  it("has all 55 pages of the fixture", () => {
    expect(Object.keys(FIXTURE)).toHaveLength(55);
  });

  it("indexes knowledge/ on a push webhook and skips non-Markdown and other folders", async () => {
    const { t, body, gh } = await indexed();
    expect(body.knowledge).toMatchObject({ ok: true, changed: 55, removed: 0, pages: 55 });
    const rows = await t.run((ctx) => ctx.db.query("knowledge").collect());
    expect(rows).toHaveLength(55);
    expect(rows.find((r) => r.path === "decisions/0003-steward-rename.md")).toMatchObject({
      kind: "decision",
      title: "0003: Morgan's agent posts as [Morgan's Steward]",
    });
    // GitHub was asked for the tree once and each blob once, with the installation token.
    expect(gh.calls.filter((c) => c.url.includes("/git/trees/"))).toHaveLength(1);
    expect(gh.calls.filter((c) => c.url.includes("/git/blobs/"))).toHaveLength(55);
    const events = await t.run((ctx) => ctx.db.query("events").collect());
    expect(events.filter((e) => e.type === "knowledge.saved")).toHaveLength(55);
    const sync = await t.run((ctx) => ctx.db.query("knowledge_sync").collect());
    expect(sync[0]).toMatchObject({ repo: "acme/acme-kb", headSha: "c".repeat(40), pages: 55 });
  });

  // The 8 lookups from the legacy index report.
  // The legacy tool kept one index per board; Lattice has one index, so `in:repos` is
  // `kind:project` here, and playbooks are Lattice's `howto` kind
  // (`kind:playbook` is accepted as an alias, and used below as typed).
  const LOOKUPS: { name: string; origin: string; query: string; expect: string[]; exact?: boolean }[] = [
    {
      name: "KB: PUT replaces the whole offer",
      origin: "brain search PUT replaces the whole offer",
      query: "PUT replaces the whole offer",
      expect: ["projects/offer-bridge.md", "vendors.md"],
    },
    {
      name: "KB: kind:decision steward",
      origin: "kind:decision steward",
      query: "kind:decision steward",
      expect: [
        "decisions/0003-steward-rename.md",
        "decisions/0002-index-fyi-only.md",
        "decisions/0004-push-notifications-on.md",
      ],
    },
    {
      name: "KB: kind:playbook drizzle journal",
      origin: "kind:playbook drizzle journal",
      query: "kind:playbook drizzle journal",
      expect: ["runbooks/migrations.md"],
    },
    {
      name: "KB: in:repos Quillgate",
      origin: "in:repos Quillgate",
      query: "kind:project Quillgate",
      expect: ["projects/loan-tool-alpha.md", "projects/loan-embed-beta.md"],
    },
    {
      name: "CORE: trustProxy",
      origin: "trustProxy",
      query: "trustProxy",
      expect: ["projects/core-api.md"],
    },
    {
      name: "INTAKE: consent_rev_unknown",
      origin: "consent_rev_unknown",
      query: "consent_rev_unknown",
      expect: ["runbooks/intake-oncall.md", "runbooks/intake-setup.md"],
    },
    {
      name: "INTAKE: kind:playbook intake_go_live",
      origin: "kind:playbook intake_go_live",
      query: "kind:playbook intake_go_live",
      expect: ["runbooks/intake-setup.md"],
    },
    {
      name: "LP: autoAssignDomains",
      origin: "autoAssignDomains",
      query: "autoAssignDomains",
      expect: ["projects/sample-lp.md"],
    },
  ];

  it("finds all 8 lookups", async () => {
    const { search } = await indexed();
    expect(LOOKUPS).toHaveLength(8);
    for (const l of LOOKUPS) {
      const paths = (await search(l.query)).map((h) => h.path);
      for (const want of l.expect) expect(paths, `${l.name}: ${want} in ${paths.join(", ")}`).toContain(want);
    }
    // Rank, not just presence: the page a lookup is about comes first.
    expect((await search("trustProxy"))[0]!.path).toBe("projects/core-api.md");
    expect((await search("kind:decision steward"))[0]!.path).toBe("decisions/0003-steward-rename.md");
    // Filters narrow: every hit of a kind: query has that kind; in: narrows to the folder.
    expect((await search("kind:decision steward")).every((h) => h.kind === "decision")).toBe(true);
    expect((await search("in:runbooks consent_rev_unknown")).map((h) => h.path).sort()).toEqual([
      "runbooks/intake-oncall.md",
      "runbooks/intake-setup.md",
    ]);
    // Words that are not on a page find nothing, and every word must match.
    expect(await search("trustProxy zzzznotthere")).toEqual([]);
    expect(await search("kind:decision trustProxy")).toEqual([]);
  });

  it("returns fenced text for people and agents, one line per hit, without control characters", async () => {
    const { get } = await indexed();
    const res = await get("/api/know/search?q=" + encodeURIComponent("kind:decision steward"));
    const text = await res.text();
    expect(text.startsWith(FENCE_START)).toBe(true);
    expect(text).toContain(FENCE_END);
    expect(text).toContain("decisions/0003-steward-rename.md  [decision]");
    expect(text).toMatch(/\| 3 results/);
    expect(text).not.toMatch(/[\u0000-\u0008\u000B-\u001F]/);
  });

  it("shows a page by exact path, knowledge/ prefix, or unique short name", async () => {
    const { get } = await indexed();
    for (const p of ["decisions/0003-steward-rename.md", "knowledge/decisions/0003-steward-rename.md", "0003-steward-rename"]) {
      const res = await get(`/api/know/show?path=${encodeURIComponent(p)}`);
      expect(res.status, p).toBe(200);
      const text = await res.text();
      expect(text).toContain("knowledge/decisions/0003-steward-rename.md | decision");
      expect(text).toContain("`[Morgan's Steward]`");
      expect(text.trimEnd().endsWith(FENCE_END)).toBe(true);
    }
    expect(await (await get("/api/know/show?path=README")).text()).toContain("knowledge/README.md |"); // exact beats loose
    expect((await get("/api/know/show?path=projects/README")).status).toBe(200);
    expect((await get("/api/know/show?path=nothing-here.md")).status).toBe(404);
    expect((await get("/api/know/show")).status).toBe(400);
  });

  it("lint reports 0 broken links on the fixture", async () => {
    const { get } = await indexed();
    const res = await get("/api/know/lint?format=json");
    const j = (await res.json()) as any;
    expect(j.report.pages).toBe(55);
    expect(j.report.links).toBeGreaterThan(50);
    expect(j.report.broken).toEqual([]);
    expect(j.indexedSha).toBe("c".repeat(40));
    const text = await (await get("/api/know/lint")).text();
    expect(text).toContain("broken 0");
    // The acme-kb pages are also fully linked: no orphans, no stale index page.
    expect(j.report.orphans).toEqual([]);
    expect(j.report.staleIndex).toEqual([]);
  });

  it("lint catches a broken link planted in the fixture", async () => {
    const t = createTestBackend();
    await fakeGithub({
      ...FIXTURE,
      "people.md": FIXTURE["people.md"] + "\nSee [gone](projects/not-a-page.md) and [gone dir](nowhere/).\n",
    });
    await deliverPush(t);
    const user = await createAuthedUser(t, "alice");
    const j = (await (await t.fetch("/api/know/lint?format=json", { method: "GET", headers: user.headers })).json()) as any;
    expect(j.report.broken.map((b: any) => `${b.path}:${b.href}`).sort()).toEqual([
      "people.md:nowhere/",
      "people.md:projects/not-a-page.md",
    ]);
  });

  it("a later push updates changed pages, drops removed ones and leaves the rest alone", async () => {
    const { t, gh } = await indexed();
    gh.repoFiles.set("people.md", FIXTURE["people.md"] + "\nNewcomer zorblax joined.\n");
    gh.repoFiles.delete("vendors.md");
    gh.calls.length = 0;
    const body = await (await deliverPush(t, { files: ["knowledge/people.md", "knowledge/vendors.md"], after: "e".repeat(40) })).json();
    expect(body.knowledge).toMatchObject({ ok: true, changed: 1, removed: 1, pages: 54 });
    expect(gh.calls.filter((c) => c.url.includes("/git/blobs/"))).toHaveLength(1);
    const user = await createAuthedUser(t, "alice");
    const s = async (q: string) =>
      ((await (await t.fetch(`/api/know/search?q=${q}&format=json`, { method: "GET", headers: user.headers })).json()) as any).hits;
    expect((await s("zorblax")).map((h: any) => h.path)).toEqual(["people.md"]);
    expect((await s("tallybox")).map((h: any) => h.path)).not.toContain("vendors.md");
  });

  it("does nothing for other repos, other branches, and pushes that do not touch knowledge/", async () => {
    const t = createTestBackend();
    const gh = await fakeGithub(FIXTURE);
    const other = await (await deliverPush(t, { repo: "api-server" })).json();
    expect(other.knowledge).toEqual({ ok: false, reason: "not_instance_repo" });
    const feat = await (await deliverPush(t, { branch: "feat/x" })).json();
    expect(feat.knowledge).toBeUndefined();
    const code = await (await deliverPush(t, { files: ["src/index.ts"] })).json();
    expect(code.knowledge).toEqual({ ok: false, reason: "no_knowledge_changes" });
    expect(gh.calls).toHaveLength(0);
    expect(await t.run((ctx) => ctx.db.query("knowledge").collect())).toHaveLength(0);
  });

  it("a GitHub failure never fails the webhook and leaves the index as it was", async () => {
    const { t, gh } = await indexed();
    gh.repoFiles.set("people.md", "# changed\n");
    gh.failBlobs(true);
    const res = await deliverPush(t, { after: "f".repeat(40) });
    expect(res.status).toBe(200);
    expect((await res.json()).knowledge).toEqual({ ok: false, reason: "github_500" });
    const row = await t.run((ctx) => ctx.db.query("knowledge").collect());
    expect(row).toHaveLength(55);
    expect(row.find((r) => r.path === "people.md")!.body).toBe(FIXTURE["people.md"]);
  });

  const visiblePaths = async (t: ReturnType<typeof createTestBackend>) =>
    (await t.query(internal.knowledge.getIndexedShas, {})).map((r) => r.path).sort();
  const bigPage = (n: number) => `# p${n}\n` + `word${n} `.repeat(30_000);

  it("a fetch failing after earlier batches were staged publishes nothing (no mixed index)", async () => {
    const t = createTestBackend();
    const gh = await fakeGithub({ "a.md": "# a\n", "b.md": "# b\n" });
    await deliverPush(t);
    for (let i = 0; i < 9; i++) gh.repoFiles.set(`p${i}.md`, bigPage(i));
    gh.failBlobs(true, 8); // first batch of 8 is staged, the 9th blob request returns 500
    gh.setHead("f".repeat(40));
    const res = await (await deliverPush(t, { files: ["knowledge/p0.md"] })).json();
    expect(res.knowledge.ok).toBe(false);
    expect(await visiblePaths(t)).toEqual(["a.md", "b.md"]);
    const sync = await t.run((ctx) => ctx.db.query("knowledge_sync").collect());
    expect(sync[0]!.headSha).toBe("c".repeat(40));
    // The next push stages afresh (clearing the leftovers) and publishes everything.
    gh.failBlobs(false);
    const ok = await (await deliverPush(t, { files: ["knowledge/p0.md"] })).json();
    expect(ok.knowledge).toMatchObject({ ok: true, changed: 9 });
    expect((await visiblePaths(t)).length).toBe(11);
    expect(await t.run((ctx) => ctx.db.query("knowledge").collect())).toHaveLength(11); // no garbage rows
  });

  it("a later write failing after an earlier batch was staged leaves the old index", async () => {
    const t = createTestBackend();
    const gh = await fakeGithub({ "a.md": "# a\n" });
    await deliverPush(t);
    for (let i = 0; i < 9; i++) gh.repoFiles.set(`p${i}.md`, bigPage(i));
    // While the 2nd batch is being fetched, a newer sync begins: the 2nd stage write is refused.
    gh.onBlob(async (n) => {
      if (n === 9) await t.mutation(internal.knowledge.beginSync, { repo: "acme/acme-kb" });
    });
    const res = await (await deliverPush(t, { files: ["knowledge/p0.md"] })).json();
    expect(res.knowledge).toEqual({ ok: false, reason: "superseded" });
    expect(await visiblePaths(t)).toEqual(["a.md"]);
  });

  it("a sync that resolved an older head cannot publish after a newer sync claims first", async () => {
    const t = createTestBackend();
    const gh = await fakeGithub({ "a.md": "# a\n" });
    await deliverPush(t, { after: "a".repeat(40) });
    let fired = false;
    // Sync A has resolved HEAD=A; its tree request stalls while push B lands and fully syncs.
    gh.onTree(async () => {
      if (fired) return;
      fired = true;
      gh.repoFiles.set("a.md", "# a v2\n");
      gh.repoFiles.set("b.md", "# b\n");
      gh.setHead("b".repeat(40));
      await deliverPush(t, { after: "b".repeat(40) });
    });
    // A's tree response is the snapshot taken when it asked, i.e. before B.
    const resA = await (await deliverPush(t, { after: "a".repeat(40) })).json();
    expect(resA.knowledge).toEqual({ ok: false, reason: "superseded" });
    const rows = await t.run((ctx) => ctx.db.query("knowledge").collect());
    expect(rows.map((r) => r.path).sort()).toEqual(["a.md", "b.md"]);
    expect(rows.find((r) => r.path === "a.md")!.body).toBe("# a v2\n");
    const sync = await t.run((ctx) => ctx.db.query("knowledge_sync").collect());
    expect(sync[0]!.headSha).toBe("b".repeat(40));
  });

  it("a webhook sync overtaken by the know-add reconcile still ends with every page indexed", async () => {
    const t = createTestBackend();
    const gh = await fakeGithub({ "a.md": "# a\n", "b.md": "# b\n" });
    gh.onBlob(async (n) => {
      if (n !== 1) return;
      gh.onBlob(null);
      // The webhook's sync is mid-fetch when know add's reconcile (a full sync) runs.
      await t.action(internal.knowledge.syncInstance, { actor: "casey/claude" });
    });
    const hook = await (await deliverPush(t, { files: ["knowledge/b.md"] })).json();
    expect(hook.knowledge).toEqual({ ok: false, reason: "superseded" });
    expect(await visiblePaths(t)).toEqual(["a.md", "b.md"]);
  });

  it("know add leaves pages that were already in git but not yet indexed indexed too", async () => {
    const t = createTestBackend();
    await fakeGithub({ "a.md": "# a already in git\n" });
    const user = await createAuthedUser(t, "casey", "claude");
    const res = await t.fetch("/api/know/add", {
      method: "POST",
      headers: user.headers,
      body: JSON.stringify({ path: "b.md", body: "new page" }),
    });
    expect(res.status).toBe(201);
    expect(await visiblePaths(t)).toEqual(["a.md", "b.md"]);
  });

  describe.each([
    { name: "ASCII", href: (seed: number, k: number) => Array.from({ length: 143 }, (_, i) => String.fromCharCode(97 + ((i * 7 + seed + k) % 26))).join("") + (k % 10) },
    // 48 CJK letters = 144 UTF-8 bytes but only 48 UTF-16 units: string.length would undercount 3x.
    { name: "multibyte", href: (seed: number, k: number) => Array.from({ length: 48 }, (_, i) => String.fromCharCode(0x4e00 + ((i * 7 + seed + k * 13) % 5000))).join("") },
  ])("read budget ($name links)", ({ href }) => {
    it("refuses a sync whose live plus staged rows would exceed the read budget, and recovers", async () => {
      const t = createTestBackend();
      const linkPage = (n: number, version: number) =>
        `# p${n}\n` + Array.from({ length: 1000 }, (_, k) => `[a](${href(k + n * 3 + version * 11, k)})`).join("") + "\n";
      const build = (version: number) =>
        Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`p${i}.md`, linkPage(i, version)]));
      const gh = await fakeGithub(build(1));
      expect((await (await deliverPush(t)).json()).knowledge).toMatchObject({ ok: true, changed: 20 });
      // Every page changes: two generations would not be readable in one transaction.
      for (const [k, v] of Object.entries(build(2))) gh.repoFiles.set(k, v);
      gh.setHead("e".repeat(40));
      const res = await (await deliverPush(t, { after: "e".repeat(40) })).json();
      expect(res.knowledge).toEqual({ ok: false, reason: "knowledge_too_large" });
      expect(await visiblePaths(t)).toHaveLength(20);
      const sync = await t.run((ctx) => ctx.db.query("knowledge_sync").collect());
      expect(sync[0]!.headSha).toBe("c".repeat(40));
      // Recovery: the next sync (repo back to the first content) clears the leftovers and publishes.
      for (const [k, v] of Object.entries(build(1))) gh.repoFiles.set(k, v);
      const ok = await (await deliverPush(t, { after: "f".repeat(40) })).json();
      expect(ok.knowledge).toMatchObject({ ok: true, changed: 0 });
      expect(await t.run((ctx) => ctx.db.query("knowledge").collect())).toHaveLength(20);
    });
  });

  it("an older in-flight sync cannot publish over a newer one that finished first", async () => {
    const t = createTestBackend();
    const gh = await fakeGithub({ "a.md": "# a\n" });
    await deliverPush(t, { after: "a".repeat(40) });
    for (let i = 0; i < 9; i++) gh.repoFiles.set(`p${i}.md`, bigPage(i));
    let fired = false;
    gh.onBlob(async (n) => {
      if (n !== 9 || fired) return;
      fired = true;
      // Sync A is mid-fetch. Push B lands and its sync completes first.
      gh.repoFiles.set("a.md", "# a v2\n");
      gh.repoFiles.set("b.md", "# b\n");
      gh.setHead("b".repeat(40));
      await deliverPush(t, { after: "b".repeat(40) });
    });
    const resA = await (await deliverPush(t, { files: ["knowledge/p0.md"], after: "a".repeat(40) })).json();
    expect(resA.knowledge).toEqual({ ok: false, reason: "superseded" });
    const rows = await t.run((ctx) => ctx.db.query("knowledge").collect());
    expect(rows.map((r) => r.path).sort()).toEqual(["a.md", "b.md", ...Array.from({ length: 9 }, (_, i) => `p${i}.md`)].sort());
    expect(rows.find((r) => r.path === "a.md")!.body).toBe("# a v2\n");
    const sync = await t.run((ctx) => ctx.db.query("knowledge_sync").collect());
    expect(sync[0]!.headSha).toBe("b".repeat(40));
  });

  it("refuses to index a knowledge folder too large to read back in one query", async () => {
    const t = createTestBackend();
    const gh = await fakeGithub(Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`p${i}.md`, `# p${i}\n` + "x ".repeat(75_000)])));
    const res = await (await deliverPush(t)).json();
    expect(res.knowledge).toEqual({ ok: false, reason: "knowledge_too_large" });
    expect(gh.calls.filter((c) => c.url.includes("/git/blobs/"))).toHaveLength(0);
  });

  it("a redelivered push for an older commit does not roll the index back", async () => {
    const t = createTestBackend();
    const gh = await fakeGithub({ "a.md": "# a\n" });
    await deliverPush(t, { after: "a".repeat(40) }); // commit A
    gh.repoFiles.set("b.md", "# b newer\n"); // commit B adds a page
    gh.repoFiles.set("a.md", "# a v2\n");
    gh.setHead("b".repeat(40));
    await deliverPush(t, { after: "b".repeat(40) });
    // GitHub redelivers A's signed push; the repo head is still B.
    const again = await (await deliverPush(t, { after: "a".repeat(40) })).json();
    expect(again.knowledge).toMatchObject({ ok: true, changed: 0, removed: 0 });
    const rows = await t.run((ctx) => ctx.db.query("knowledge").collect());
    expect(rows.map((r) => r.path).sort()).toEqual(["a.md", "b.md"]);
    expect(rows.find((r) => r.path === "a.md")!.body).toBe("# a v2\n");
    const sync = await t.run((ctx) => ctx.db.query("knowledge_sync").collect());
    expect(sync[0]!.headSha).toBe("b".repeat(40));
  });

  it("does not prune pages when GitHub truncates the tree", async () => {
    const t = createTestBackend();
    await fakeGithub(FIXTURE);
    await deliverPush(t);
    vi.unstubAllGlobals();
    const { ["people.md"]: _gone, ...rest } = FIXTURE; // GitHub's partial tree omits people.md
    await fakeGithub(rest, { truncated: true });
    const body = await (await deliverPush(t, { commits: 25, after: "e".repeat(40) })).json();
    expect(body.knowledge).toMatchObject({ ok: true, removed: 0, reason: "tree_truncated" });
    expect(await t.run((ctx) => ctx.db.query("knowledge").collect())).toHaveLength(55);
  });

  it("skips quietly when the instance repo or the App is not configured", async () => {
    const t = createTestBackend();
    const gh = await fakeGithub(FIXTURE);
    delete process.env.LATTICE_GITHUB_APP_ID;
    expect((await (await deliverPush(t)).json()).knowledge).toEqual({ ok: false, reason: "app_not_configured" });
    delete process.env.LATTICE_INSTANCE_REPO;
    expect((await (await deliverPush(t)).json()).knowledge).toEqual({ ok: false, reason: "instance_not_configured" });
    expect(gh.calls).toHaveLength(0);
  });
});

describe("know add", () => {
  beforeEach(setupApp);
  afterEach(() => {
    vi.unstubAllGlobals();
    for (const k of ENV_KEYS) delete process.env[k];
  });

  async function setup() {
    const t = createTestBackend();
    const gh = await fakeGithub({ "README.md": "# Home\n" });
    const user = await createAuthedUser(t, "casey", "claude");
    const add = (body: unknown) =>
      t.fetch("/api/know/add", { method: "POST", headers: user.headers, body: JSON.stringify(body) });
    return { t, gh, user, add };
  }

  it("commits the page as the App, names the actor in the message, and indexes it at once", async () => {
    const { t, gh, user, add } = await setup();
    const res = await add({
      path: "howtos/retries.md",
      title: "Retrying flaky deploys",
      kind: "howto",
      from: ["https://github.com/acme/acme-kb/pull/9"],
      body: "Run the deploy twice; the second run is idempotent.",
    });
    expect(res.status).toBe(201);
    const j = (await res.json()) as any;
    expect(j).toMatchObject({ ok: true, path: "howtos/retries.md" });
    expect(j.message).toBe("added knowledge/howtos/retries.md (commit ddddddd)");

    const put = gh.calls.find((c) => c.method === "PUT")!;
    expect(put.url).toBe("https://api.github.com/repos/acme/acme-kb/contents/knowledge/howtos/retries.md");
    expect(put.body.message).toBe("knowledge: add knowledge/howtos/retries.md (by casey/claude)");
    expect(put.body.sha).toBeUndefined();
    expect(gh.repoFiles.get("howtos/retries.md")).toContain("title: Retrying flaky deploys");
    // The token used is the installation token, looked up for the instance repo.
    expect(gh.calls.some((c) => c.url.endsWith("/repos/acme/acme-kb/installation"))).toBe(true);

    const hit = (await (await t.fetch("/api/know/search?q=idempotent&format=json", { method: "GET", headers: user.headers })).json()) as any;
    expect(hit.hits[0]).toMatchObject({ path: "howtos/retries.md", kind: "howto", title: "Retrying flaky deploys" });
    const events = await t.run((ctx) => ctx.db.query("events").collect());
    expect(events.find((e) => e.type === "knowledge.saved")).toMatchObject({ actor: "casey/claude" });

    // The push webhook that follows finds the same blob sha and changes nothing.
    const hook = await (await deliverPush(t, { files: ["knowledge/howtos/retries.md"] })).json();
    expect(hook.knowledge).toMatchObject({ ok: true, changed: 0 });
    // know add reconciled the whole repo, so the page that was already in git is indexed too.
    expect(await t.run((ctx) => ctx.db.query("knowledge").collect()).then((r) => r.map((x) => x.path).sort())).toEqual([
      "README.md",
      "howtos/retries.md",
    ]);
  });

  it("refuses to replace an existing page unless asked, and then updates it", async () => {
    const { gh, add } = await setup();
    const first = { path: "facts/a.md", body: "one" };
    expect((await add(first)).status).toBe(201);
    const dup = await add({ ...first, body: "two" });
    expect(dup.status).toBe(409);
    expect(((await dup.json()) as any).error).toBe("exists");
    expect(gh.repoFiles.get("facts/a.md")).toContain("one");
    const upd = await add({ ...first, body: "two", overwrite: true });
    expect(upd.status).toBe(200);
    expect(gh.repoFiles.get("facts/a.md")).toContain("two");
    const put = gh.calls.filter((c) => c.method === "PUT").at(-1)!;
    expect(put.body.message).toContain("knowledge: update knowledge/facts/a.md (by casey/claude)");
    expect(put.body.sha).toMatch(/^[0-9a-f]{40}$/);
  });

  it("show refuses an ambiguous short name and lists the candidates", async () => {
    const { t, user, add } = await setup();
    await add({ path: "facts/dup.md", body: "a" });
    await add({ path: "howtos/dup.md", body: "b" });
    const res = await t.fetch("/api/know/show?path=dup", { method: "GET", headers: user.headers });
    expect(res.status).toBe(409);
    expect(((await res.json()) as any).matches).toEqual(["facts/dup.md", "howtos/dup.md"]);
  });

  it("rejects bad paths, kinds, empty and oversized bodies before touching GitHub", async () => {
    const { gh, add } = await setup();
    for (const path of ["../x.md", "/abs.md", "notes.txt", "a/../../b.md", ".git/x.md"]) {
      expect((await add({ path, body: "x" })).status, path).toBe(400);
    }
    expect((await add({ path: "a.md", body: "x", kind: "bogus" })).status).toBe(400);
    expect((await add({ path: "a.md", body: "   " })).status).toBe(400);
    expect((await add({ path: "a.md" })).status).toBe(400);
    expect((await add({ path: "a.md", body: "x".repeat(100_001) })).status).toBe(413);
    expect(gh.calls).toHaveLength(0);
  });

  it("needs a token, and says so plainly when the App or instance is not configured", async () => {
    const { t, add } = await setup();
    const anon = await t.fetch("/api/know/add", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: "a.md", body: "x" }),
    });
    expect(anon.status).toBe(401);
    for (const p of ["/api/know/search?q=x", "/api/know/show?path=a.md", "/api/know/lint"]) {
      expect((await t.fetch(p, { method: "GET" })).status, p).toBe(401);
    }
    delete process.env.LATTICE_GITHUB_APP_ID;
    const res = await add({ path: "a.md", body: "x" });
    expect(res.status).toBe(503);
    expect(((await res.json()) as any).error).toBe("app_not_configured");
  });

  it("search says the index is empty instead of failing", async () => {
    const t = createTestBackend();
    const user = await createAuthedUser(t, "alice");
    const j = (await (await t.fetch("/api/know/search?q=anything&format=json", { method: "GET", headers: user.headers })).json()) as any;
    expect(j.hits).toEqual([]);
    expect(j.note).toContain("index is empty");
  });
});

describe("web knowledge (member-only browse, search, read)", () => {
  beforeEach(setupApp);
  afterEach(() => {
    vi.unstubAllGlobals();
    for (const k of ENV_KEYS) delete process.env[k];
  });

  async function webIndexed() {
    const t = createTestBackend();
    // Two pages sharing a short name, to exercise "ambiguous".
    await fakeGithub({ ...FIXTURE, "howtos/dup.md": "# Dup one\n", "facts/dup.md": "# Dup two\n" });
    await deliverPush(t);
    const secret = generateToken().replace(/^lat_/, "lws_");
    await t.mutation(internal.sessions.createSession, { tokenHash: await sha256Hex(secret), login: "alice", tenant: "acme" });
    const cli = await createAuthedUser(t, "alice");
    const cliSearch = async (q: string) =>
      (((await (await t.fetch(`/api/know/search?q=${encodeURIComponent(q)}&format=json`, { method: "GET", headers: cli.headers })).json()) as any).hits as { path: string }[]).map((h) => h.path);
    return { t, secret, cliSearch };
  }

  const QUERIES = [
    "PUT replaces the whole offer",
    "kind:decision steward",
    "kind:playbook drizzle journal",
    "in:runbooks consent_rev_unknown",
    "trustProxy",
    "lattice",
    "zzzznotthere",
  ];

  it("lists every source page with the same title and kind the CLI index has, without bodies", async () => {
    const { t, secret } = await webIndexed();
    const list = await t.query(api.web.knowledgeList, { session: secret });
    if (!list.ok) throw new Error("denied");
    expect(list.pages.map((p) => p.path).sort()).toEqual([...Object.keys(FIXTURE), "howtos/dup.md", "facts/dup.md"].sort());
    expect(list.pages).toHaveLength(57); // 55 source pages plus the two duplicates added above
    expect(list.pages.find((p) => p.path === "decisions/0007-adopt-lattice.md")).toMatchObject({ kind: "decision" });
    expect(list.headSha).toBe("c".repeat(40));
    expect(JSON.stringify(list)).not.toContain("searchText");
    expect(Object.keys(list.pages[0]!).sort()).toEqual(["kind", "path", "title"]);
  });

  it("searches with the same hits, order and filters as lattice know search", async () => {
    const { t, secret, cliSearch } = await webIndexed();
    for (const q of QUERIES) {
      const web = await t.query(api.web.knowledgeSearch, { session: secret, q });
      if (!web.ok) throw new Error("denied");
      expect(web.hits.map((h) => h.path), q).toEqual(await cliSearch(q));
    }
    const hit = await t.query(api.web.knowledgeSearch, { session: secret, q: "trustProxy" });
    expect(hit.ok && hit.hits[0]).toMatchObject({ path: "projects/core-api.md" });
    expect(hit.ok && hit.hits[0]!.snippet).toContain("trustProxy");
    const none = await t.query(api.web.knowledgeSearch, { session: secret, q: "zzzznotthere" });
    expect(none.ok && none.hits).toEqual([]);
    const bad = await t.query(api.web.knowledgeSearch, { session: secret, q: "kind:nonsense" });
    expect(bad.ok && bad.note).toContain("unknown kind");
  });

  it("global search returns knowledge pages alongside intents", async () => {
    const { t, secret } = await webIndexed();
    const r = await t.query(api.web.search, { session: secret, q: "steward" });
    if (!r.ok) throw new Error("denied");
    expect(r.knowledge.length).toBeGreaterThan(0);
    expect(r.knowledge.map((h) => h.path)).toContain("decisions/0003-steward-rename.md");
    const short = await t.query(api.web.search, { session: secret, q: "s" });
    expect(short.ok && short.knowledge).toEqual([]);
  });

  it("reads a page: exact text, source link, short names, ambiguity and not-found", async () => {
    const { t, secret } = await webIndexed();
    const res = await t.query(api.web.knowledgePage, { session: secret, path: "decisions/0007-adopt-lattice.md" });
    if (!res.ok || res.state !== "found") throw new Error("not found");
    expect(res.page.body).toBe(FIXTURE["decisions/0007-adopt-lattice.md"]);
    expect(res.page.sha).toBe(await gitBlobSha(enc.encode(FIXTURE["decisions/0007-adopt-lattice.md"]!)));
    expect(res.page.sourceUrl).toBe("https://github.com/acme/acme-kb/blob/HEAD/knowledge/decisions/0007-adopt-lattice.md");
    for (const p of ["knowledge/decisions/0003-steward-rename.md", "0003-steward-rename"]) {
      const r = await t.query(api.web.knowledgePage, { session: secret, path: p });
      expect(r.ok && r.state, p).toBe("found");
    }
    const exact = await t.query(api.web.knowledgePage, { session: secret, path: "README" });
    expect(exact.ok && exact.state).toBe("found"); // exact README.md beats the loose match, as in the CLI
    const amb = await t.query(api.web.knowledgePage, { session: secret, path: "dup" });
    expect(amb).toEqual({ ok: true, state: "ambiguous", matches: ["facts/dup.md", "howtos/dup.md"] });
    const none = await t.query(api.web.knowledgePage, { session: secret, path: "nothing-here.md" });
    expect(none).toEqual({ ok: true, state: "notFound" });
    const traversal = await t.query(api.web.knowledgePage, { session: secret, path: "../../etc/passwd" });
    expect(traversal.ok && traversal.state).toBe("notFound");
  });

  it("refuses all of it without a live member session, including a CLI token", async () => {
    const { t, secret } = await webIndexed();
    const cli = await createAuthedUser(t, "alice");
    const expired = generateToken().replace(/^lat_/, "lws_");
    await t.mutation(internal.sessions.createSession, { tokenHash: await sha256Hex(expired), login: "alice", tenant: "acme", now: Date.now() - 9 * 3600_000 });
    await t.mutation(api.sessions.signOut, { session: secret });
    for (const session of ["", "lws_short", "lws_" + "0".repeat(64), expired, secret, cli.token]) {
      const denied = { ok: false, error: "unauthorized" };
      expect(await t.query(api.web.knowledgeList, { session }), session).toEqual(denied);
      expect(await t.query(api.web.knowledgeSearch, { session, q: "steward" })).toEqual(denied);
      expect(await t.query(api.web.knowledgePage, { session, path: "people.md" })).toEqual(denied);
      expect(await t.query(api.web.search, { session, q: "steward" })).toEqual(denied);
    }
  });

  it("never returns credentials, and says so plainly when no instance repo is configured", async () => {
    const { t, secret } = await webIndexed();
    const all = JSON.stringify([
      await t.query(api.web.knowledgeList, { session: secret }),
      await t.query(api.web.knowledgeSearch, { session: secret, q: "lattice" }),
      await t.query(api.web.knowledgePage, { session: secret, path: "people.md" }),
      await t.query(api.web.search, { session: secret, q: "lattice" }),
    ]);
    for (const secretValue of [process.env.LATTICE_GITHUB_APP_PRIVATE_KEY!, SECRET, "ghs_inst", "PRIVATE KEY"]) {
      expect(all).not.toContain(secretValue);
    }
    delete process.env.LATTICE_INSTANCE_REPO;
    const page = await t.query(api.web.knowledgePage, { session: secret, path: "people.md" });
    expect(page.ok && page.state === "found" && page.page.sourceUrl).toBeUndefined();

    const empty = createTestBackend();
    const s2 = generateToken().replace(/^lat_/, "lws_");
    await empty.mutation(internal.sessions.createSession, { tokenHash: await sha256Hex(s2), login: "alice", tenant: "acme" });
    expect(await empty.query(api.web.knowledgeList, { session: s2 })).toMatchObject({ ok: true, pages: [] });
    const s = await empty.query(api.web.knowledgeSearch, { session: s2, q: "anything" });
    expect(s.ok && s.note).toContain("index is empty");
  });
});
