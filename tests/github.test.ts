import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { internal } from "../convex/_generated/api";
import {
  buildAppManifest,
  buildCheckRun,
  hmacSha256Hex,
  parseGithubEvent,
  signAppJwt,
  verifyWebhookSignature,
  type CheckContext,
} from "../convex/lib/github";
import { generateKeyPairSync } from "node:crypto";
import { createAuthedUser, createTestBackend } from "./helpers";

const SECRET = "whsec_test";

function repoPayload(extra: Record<string, unknown> = {}) {
  return {
    repository: {
      name: "api-server",
      default_branch: "main",
      owner: { login: "acme" },
    },
    installation: { id: 77 },
    ...extra,
  };
}

const fixtures = {
  create: (branch: string, login: string) => ({
    event: "create",
    body: repoPayload({
      ref: branch,
      ref_type: "branch",
      sender: { login },
    }),
  }),
  push: (branch: string, login: string, files: string[]) => ({
    event: "push",
    body: repoPayload({
      ref: `refs/heads/${branch}`,
      deleted: false,
      sender: { login },
      commits: [{ added: files.slice(0, 1), modified: files.slice(1), removed: [] }],
    }),
  }),
  pr: (
    action: string,
    n: number,
    branch: string,
    login: string,
    opts: { merged?: boolean; title?: string } = {},
  ) => ({
    event: "pull_request",
    body: repoPayload({
      action,
      sender: { login },
      pull_request: {
        number: n,
        html_url: `https://github.com/acme/api-server/pull/${n}`,
        title: opts.title ?? "Add pagination",
        user: { login },
        head: { ref: branch, sha: "abc123" },
        merged: opts.merged ?? false,
        merge_commit_sha: opts.merged ? "mergesha1" : null,
      },
    }),
  }),
};

async function deliver(
  t: ReturnType<typeof createTestBackend>,
  fx: { event: string; body: unknown },
  opts: { secret?: string | null; tamper?: boolean } = {},
) {
  const raw = JSON.stringify(fx.body);
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "x-github-event": fx.event,
  };
  if (opts.secret !== null) {
    headers["x-hub-signature-256"] =
      "sha256=" + (await hmacSha256Hex(opts.secret ?? SECRET, raw));
  }
  return t.fetch("/github/webhook", {
    method: "POST",
    headers,
    body: opts.tamper ? raw + " " : raw,
  });
}

async function postIntent(
  t: ReturnType<typeof createTestBackend>,
  login: string,
  branch: string,
  extra: Record<string, unknown> = {},
) {
  return t.mutation(internal.intents.postIntent, {
    actor: `${login}/claude`,
    login,
    repo: "api-server",
    what: `work on ${branch}`,
    branch,
    ...extra,
  });
}

describe("GitHub webhook receiver", () => {
  beforeEach(() => {
    process.env.LATTICE_GITHUB_WEBHOOK_SECRET = SECRET;
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    for (const k of [
      "LATTICE_GITHUB_WEBHOOK_SECRET",
      "LATTICE_GITHUB_APP_ID",
      "LATTICE_GITHUB_APP_PRIVATE_KEY",
      "LATTICE_SETUP_TOKEN",
      "LATTICE_GITHUB_ORG",
    ]) {
      delete process.env[k];
    }
  });

  describe("signature", () => {
    it("refuses missing, wrong, tampered and unconfigured", async () => {
      const t = createTestBackend();
      const fx = fixtures.create("feat/x", "alice");
      expect((await deliver(t, fx, { secret: null })).status).toBe(401);
      expect((await deliver(t, fx, { secret: "wrong" })).status).toBe(401);
      expect((await deliver(t, fx, { tamper: true })).status).toBe(401);
      delete process.env.LATTICE_GITHUB_WEBHOOK_SECRET;
      expect((await deliver(t, fx)).status).toBe(503);
      process.env.LATTICE_GITHUB_WEBHOOK_SECRET = SECRET;
      // nothing was recorded by any refused delivery
      const rows = await t.run((ctx) => ctx.db.query("gh_activity").collect());
      expect(rows).toHaveLength(0);
    });

    it("accepts a correct signature and ping", async () => {
      const t = createTestBackend();
      const res = await deliver(t, { event: "ping", body: { zen: "hi" } });
      expect(res.status).toBe(200);
    });

    it("verifyWebhookSignature rejects bad prefixes and empty secret", async () => {
      const sig = await hmacSha256Hex(SECRET, "x");
      expect(await verifyWebhookSignature(SECRET, "x", `sha256=${sig}`)).toBe(true);
      expect(await verifyWebhookSignature(SECRET, "x", sig)).toBe(false);
      expect(await verifyWebhookSignature("", "x", `sha256=${sig}`)).toBe(false);
      expect(await verifyWebhookSignature(SECRET, "x", null)).toBe(false);
    });
  });

  describe("branches and pushes", () => {
    it("matches a new branch to a live intent by author, repo and branch", async () => {
      const t = createTestBackend();
      const { intent } = await postIntent(t, "alice", "feat/a");
      await deliver(t, fixtures.create("feat/a", "Alice"));
      const rows = await t.run((ctx) => ctx.db.query("gh_activity").collect());
      expect(rows).toHaveLength(1);
      expect(rows[0]!.matchedIntentId).toBe(intent.intentId);
    });

    it("does not match another author's intent on the same branch name", async () => {
      const t = createTestBackend();
      await postIntent(t, "alice", "feat/a");
      await deliver(t, fixtures.create("feat/a", "bob"));
      const rows = await t.run((ctx) => ctx.db.query("gh_activity").collect());
      expect(rows[0]!.matchedIntentId).toBeUndefined();
    });

    it("shows unmatched branches as unannounced only after the 15 minute grace", async () => {
      const t = createTestBackend();
      const bob = await createAuthedUser(t, "bob", "cli", "acme");
      await deliver(t, fixtures.create("feat/ghost", "carol"));
      const lookNow = await t.fetch("/api/look?all=1", { headers: bob.headers });
      expect(await lookNow.text()).not.toContain("carol");

      const rows = await t.run((ctx) => ctx.db.query("gh_activity").collect());
      await t.run(async (ctx) => {
        await ctx.db.patch(rows[0]!._id, { firstSeenAt: Date.now() - 16 * 60 * 1000 });
      });
      const look = await t.fetch("/api/look?all=1", { headers: bob.headers });
      const text = await look.text();
      expect(text).toContain("unannounced");
      expect(text).toContain("carol");
      expect(text).toContain("feat/ghost");
    });

    it("ignores tags, default-branch pushes and deleted branches leave unannounced", async () => {
      const t = createTestBackend();
      await deliver(t, {
        event: "create",
        body: repoPayload({ ref: "v1", ref_type: "tag", sender: { login: "a" } }),
      });
      await deliver(t, fixtures.push("main", "alice", ["a.ts"]));
      expect(await t.run((ctx) => ctx.db.query("gh_activity").collect())).toHaveLength(0);

      await deliver(t, fixtures.push("feat/z", "alice", ["a.ts"]));
      await deliver(t, {
        event: "push",
        body: repoPayload({
          ref: "refs/heads/feat/z",
          deleted: true,
          sender: { login: "alice" },
          commits: [],
        }),
      });
      const rows = await t.run((ctx) => ctx.db.query("gh_activity").collect());
      expect(rows).toHaveLength(1);
      expect(rows[0]!.ignored).toBe(true);
    });

    it("push files feed overlap detection between two intents", async () => {
      const t = createTestBackend();
      const a = await postIntent(t, "alice", "feat/a");
      const b = await postIntent(t, "bob", "feat/b");
      expect(b.overlaps).toHaveLength(0);
      await deliver(t, fixtures.push("feat/a", "alice", ["src/shared.ts", "a.ts"]));
      await deliver(t, fixtures.push("feat/b", "bob", ["b.ts", "src/shared.ts"]));
      const overlaps = await t.run((ctx) =>
        ctx.db.query("overlaps").withIndex("by_active", (q) => q.eq("active", true)).collect(),
      );
      expect(overlaps).toHaveLength(1);
      expect(overlaps[0]).toMatchObject({ reason: "file", detail: "src/shared.ts" });
      const intents = await t.run((ctx) => ctx.db.query("intents").collect());
      expect(intents.find((i) => i.intentId === a.intent.intentId)!.files).toContain(
        "src/shared.ts",
      );
    });
  });

  describe("pull requests", () => {
    it("opened PR matches the intent and attaches its URL", async () => {
      const t = createTestBackend();
      const { intent } = await postIntent(t, "alice", "feat/a");
      const res = await deliver(t, fixtures.pr("opened", 5, "feat/a", "alice"));
      expect((await res.json()).handled).toBe("pr_matched");
      const after = await t.run((ctx) => ctx.db.query("intents").collect());
      expect(after.find((i) => i.intentId === intent.intentId)!.prUrl).toBe(
        "https://github.com/acme/api-server/pull/5",
      );
      const rows = await t.run((ctx) => ctx.db.query("gh_activity").collect());
      expect(rows[0]).toMatchObject({ pr: "#5", matchedIntentId: intent.intentId });
    });

    it("merged PR closes its intent and creates an auto landing from the title", async () => {
      const t = createTestBackend();
      const { intent } = await postIntent(t, "alice", "feat/a");
      await deliver(t, fixtures.pr("opened", 5, "feat/a", "alice"));
      const res = await deliver(
        t,
        fixtures.pr("closed", 5, "feat/a", "alice", { merged: true, title: "Add pagination" }),
      );
      expect((await res.json()).handled).toBe("pr_merged_landed");
      const landings = await t.run((ctx) => ctx.db.query("landings").collect());
      expect(landings).toHaveLength(1);
      expect(landings[0]).toMatchObject({
        auto: true,
        whatExists: "Add pagination",
        intentId: intent.intentId,
        mergedSha: "mergesha1",
        actor: "alice/claude",
      });
      const after = await t.run((ctx) => ctx.db.query("intents").collect());
      expect(after[0]!.state).toBe("landed");
      const act = await t.run((ctx) => ctx.db.query("gh_activity").collect());
      expect(act[0]!.ignored).toBe(true);

      // replay is idempotent
      const again = await deliver(
        t,
        fixtures.pr("closed", 5, "feat/a", "alice", { merged: true }),
      );
      expect((await again.json()).handled).toBe("pr_merged_already_landed");
      expect(await t.run((ctx) => ctx.db.query("landings").collect())).toHaveLength(1);
    });

    it("merged PR without an intent still lands as alice/github", async () => {
      const t = createTestBackend();
      await deliver(t, fixtures.pr("closed", 9, "feat/q", "dave", { merged: true }));
      const landings = await t.run((ctx) => ctx.db.query("landings").collect());
      expect(landings[0]).toMatchObject({ auto: true, actor: "dave/github" });
    });

    it("closed-unmerged PR lands nothing and is not unannounced", async () => {
      const t = createTestBackend();
      await deliver(t, fixtures.pr("opened", 3, "feat/n", "erin"));
      await deliver(t, fixtures.pr("closed", 3, "feat/n", "erin"));
      expect(await t.run((ctx) => ctx.db.query("landings").collect())).toHaveLength(0);
      const act = await t.run((ctx) => ctx.db.query("gh_activity").collect());
      expect(act[0]!.ignored).toBe(true);
    });

    it("rematch cron adopts a branch whose intent was posted late", async () => {
      const t = createTestBackend();
      await deliver(t, fixtures.create("feat/late", "alice"));
      const { intent } = await postIntent(t, "alice", "feat/late");
      await t.mutation(internal.github.rematchUnannounced, {});
      const rows = await t.run((ctx) => ctx.db.query("gh_activity").collect());
      expect(rows[0]!.matchedIntentId).toBe(intent.intentId);
    });
  });

  describe("review fixes", () => {
    it("a branch deleted by someone else leaves unannounced, and recreation returns", async () => {
      const t = createTestBackend();
      await deliver(t, fixtures.push("feat/x", "alice", ["a.ts"]));
      await deliver(t, {
        event: "push",
        body: repoPayload({
          ref: "refs/heads/feat/x",
          deleted: true,
          sender: { login: "bob" },
          commits: [],
        }),
      });
      let rows = await t.run((ctx) => ctx.db.query("gh_activity").collect());
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ author: "alice", ignored: true });
      await deliver(t, fixtures.create("feat/x", "alice"));
      rows = await t.run((ctx) => ctx.db.query("gh_activity").collect());
      expect(rows[0]!.ignored).toBe(false);
    });

    it("a reopened PR is unannounced again with a fresh clock", async () => {
      const t = createTestBackend();
      await deliver(t, fixtures.pr("opened", 3, "feat/n", "erin"));
      await deliver(t, fixtures.pr("closed", 3, "feat/n", "erin"));
      await t.run(async (ctx) => {
        const r = (await ctx.db.query("gh_activity").collect())[0]!;
        await ctx.db.patch(r._id, { firstSeenAt: 1 });
      });
      await deliver(t, fixtures.pr("reopened", 3, "feat/n", "erin"));
      const row = (await t.run((ctx) => ctx.db.query("gh_activity").collect()))[0]!;
      expect(row.ignored).toBe(false);
      expect(row.firstSeenAt).toBeGreaterThan(1);
    });

    it("check finds an intent matched by PR URL when the branch differs", async () => {
      process.env.LATTICE_GITHUB_APP_ID = "1";
      const kp = await crypto.subtle.generateKey(
        { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
        true,
        ["sign"],
      );
      const der = new Uint8Array(await crypto.subtle.exportKey("pkcs8", kp.privateKey));
      let bin = "";
      for (const b of der) bin += String.fromCharCode(b);
      process.env.LATTICE_GITHUB_APP_PRIVATE_KEY = `-----BEGIN PRIVATE KEY-----\n${btoa(bin)}\n-----END PRIVATE KEY-----`;
      const bodies: any[] = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
          const url = String(input);
          if (url.endsWith("/access_tokens")) return new Response(JSON.stringify({ token: "x" }), { status: 201 });
          bodies.push(JSON.parse(String(init!.body)));
          return new Response("{}", { status: 201 });
        }),
      );
      const t = createTestBackend();
      const { intent } = await postIntent(t, "alice", "other-branch", {
        prUrl: "https://github.com/acme/api-server/pull/5",
      });
      await deliver(t, fixtures.pr("opened", 5, "feat/a", "alice"));
      expect(bodies[0].output.summary).toContain(intent.intentId);
    });
  });

  describe("check run", () => {
    let privateKeyPem: string;
    beforeEach(async () => {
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
      privateKeyPem = `-----BEGIN PRIVATE KEY-----\n${btoa(bin)}\n-----END PRIVATE KEY-----`;
      process.env.LATTICE_GITHUB_APP_ID = "123";
      process.env.LATTICE_GITHUB_APP_PRIVATE_KEY = privateKeyPem;
    });

    function mockGithub(checkStatus = 201) {
      const calls: Array<{ url: string; body?: any }> = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
          const url = typeof input === "string" ? input : input.toString();
          calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
          if (url.endsWith("/access_tokens")) {
            return new Response(JSON.stringify({ token: "ghs_x" }), { status: 201 });
          }
          if (url.endsWith("/check-runs")) {
            return new Response("{}", { status: checkStatus });
          }
          return new Response("nope", { status: 404 });
        }),
      );
      return calls;
    }

    it("posts a neutral `lattice` check with intent, overlaps and ask hint", async () => {
      const t = createTestBackend();
      const calls = mockGithub();
      const a = await postIntent(t, "alice", "feat/a", { files: ["src/shared.ts"] });
      await postIntent(t, "bob", "feat/b", { files: ["src/shared.ts"] });
      const res = await deliver(t, fixtures.pr("opened", 5, "feat/a", "alice"));
      const json = await res.json();
      expect(json.check).toEqual({ posted: true });
      const check = calls.find((c) => c.url.endsWith("/repos/acme/api-server/check-runs"))!;
      expect(check.body).toMatchObject({
        name: "lattice",
        head_sha: "abc123",
        status: "completed",
        conclusion: "neutral",
      });
      expect(check.body.output.summary).toContain(a.intent.intentId);
      expect(check.body.output.summary).toContain("src/shared.ts");
      expect(check.body.output.summary).toContain("lattice ask bob");
      expect(check.body.output.summary).toContain("Do not make it a required check");
    });

    it("posts neutral even with no intent, and does not post on close", async () => {
      const t = createTestBackend();
      const calls = mockGithub();
      await deliver(t, fixtures.pr("synchronize", 6, "feat/none", "zed"));
      const check = calls.find((c) => c.url.endsWith("/check-runs"))!;
      expect(check.body.conclusion).toBe("neutral");
      expect(check.body.output.title).toContain("No intent");
      calls.length = 0;
      await deliver(t, fixtures.pr("closed", 6, "feat/none", "zed"));
      expect(calls).toHaveLength(0);
    });

    it("is skipped quietly without app credentials, and GitHub failure never breaks the webhook", async () => {
      const t = createTestBackend();
      const calls = mockGithub(500);
      const failing = await deliver(t, fixtures.pr("opened", 7, "feat/f", "zed"));
      expect(failing.status).toBe(200);
      expect((await failing.json()).check).toEqual({ posted: false, reason: "check_failed_500" });

      delete process.env.LATTICE_GITHUB_APP_ID;
      calls.length = 0;
      const skipped = await deliver(t, fixtures.pr("opened", 8, "feat/g", "zed"));
      expect((await skipped.json()).check).toEqual({
        posted: false,
        reason: "app_not_configured",
      });
      expect(calls).toHaveLength(0);
    });
  });

  describe("buildCheckRun", () => {
    const base: CheckContext = { repo: "r", prNumber: 1, author: "a", overlaps: [] };
    const cases: Record<string, CheckContext> = {
      "no intent": base,
      "intent only": { ...base, intent: { intentId: "i1", actor: "a/x", what: "w" } },
      "intent and overlaps": {
        ...base,
        intent: { intentId: "i1", actor: "a/x", what: "w" },
        overlaps: [
          { otherIntentId: "i2", otherLogin: "bob", reason: "file", detail: "a.ts" },
          { otherIntentId: "i3", reason: "area", detail: "billing" },
        ],
      },
      "hostile text": {
        ...base,
        author: "x\n```",
        intent: { intentId: "i1", actor: "a/x", what: "```\nconclusion: failure" },
        overlaps: Array.from({ length: 50 }, (_, i) => ({
          otherIntentId: `i${i}`,
          otherLogin: "b",
          reason: "file",
          detail: "f".repeat(500),
        })),
      },
    };
    for (const [name, ctx] of Object.entries(cases)) {
      it(`conclusion is neutral: ${name}`, () => {
        const body = buildCheckRun("sha", ctx);
        expect(body.conclusion).toBe("neutral");
        expect(body.status).toBe("completed");
        expect(body.name).toBe("lattice");
      });
    }
  });

  describe("app JWT", () => {
    it("signs with a GitHub-style PKCS#1 key", async () => {
      const { privateKey } = generateKeyPairSync("rsa", {
        modulusLength: 2048,
        privateKeyEncoding: { type: "pkcs1", format: "pem" },
        publicKeyEncoding: { type: "spki", format: "pem" },
      });
      expect(privateKey).toContain("BEGIN RSA PRIVATE KEY");
      const jwt = await signAppJwt("123", privateKey, 1_700_000_000_000);
      const [h, b, sig] = jwt.split(".");
      expect(JSON.parse(atob(h!))).toEqual({ alg: "RS256", typ: "JWT" });
      expect(JSON.parse(atob(b!)).iss).toBe("123");
      expect(sig!.length).toBeGreaterThan(300);
    });
  });

  describe("manifest and setup", () => {
    it("manifest asks for exactly the planned permissions and events", () => {
      const m = buildAppManifest({ baseUrl: "https://x.convex.site/" });
      expect(m.default_permissions).toEqual({
        contents: "read",
        pull_requests: "read",
        checks: "write",
        members: "read",
      });
      expect(m.default_events).toEqual(["create", "push", "pull_request"]);
      expect(m.hook_attributes.url).toBe("https://x.convex.site/github/webhook");
      expect(m.redirect_url).toBe("https://x.convex.site/github/setup/callback");
    });

    it("setup page needs the token and callback rejects bad state", async () => {
      const t = createTestBackend();
      expect((await t.fetch("/github/setup")).status).toBe(503);
      process.env.LATTICE_SETUP_TOKEN = "s3cret";
      expect((await t.fetch("/github/setup?token=nope")).status).toBe(403);
      const ok = await t.fetch("/github/setup?token=s3cret");
      expect(ok.status).toBe(200);
      const html = await ok.text();
      expect(html).toContain("github.com/settings/apps/new?state=");
      expect(html).toContain("&quot;checks&quot;:&quot;write&quot;");
      expect((await t.fetch("/github/setup/callback?code=c&state=bad")).status).toBe(400);
    });

    it("callback exchanges the code and shows credentials without storing them", async () => {
      process.env.LATTICE_SETUP_TOKEN = "s3cret";
      const t = createTestBackend();
      const page = await (await t.fetch("/github/setup?token=s3cret")).text();
      const state = decodeURIComponent(/state=([^"&]+)/.exec(page)![1]!);
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: string | URL | Request) => {
          expect(String(input)).toBe("https://api.github.com/app-manifests/CODE/conversions");
          return new Response(
            JSON.stringify({ id: 42, slug: "lattice", pem: "PEM\nLINES", webhook_secret: "whs" }),
            { status: 201 },
          );
        }),
      );
      const res = await t.fetch(
        `/github/setup/callback?code=CODE&state=${encodeURIComponent(state)}`,
      );
      expect(res.status).toBe(200);
      const body = await res.text();
      expect(body).toContain("LATTICE_GITHUB_APP_ID=42");
      expect(body).toContain("LATTICE_GITHUB_WEBHOOK_SECRET=whs");
      expect(body).toContain("PEM\\nLINES");
      expect(res.headers.get("cache-control")).toBe("no-store");
    });
  });

  describe("parseGithubEvent", () => {
    it("ignores unknown events and malformed payloads", () => {
      expect(parseGithubEvent("issues", repoPayload())).toBeNull();
      expect(parseGithubEvent("push", { ref: "refs/tags/v1" })).toBeNull();
      expect(parseGithubEvent("pull_request", repoPayload({ action: "opened" }))).toBeNull();
    });
  });
});
