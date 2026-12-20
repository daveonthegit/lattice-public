import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../convex/_generated/api";
import { hmacSha256Hex } from "../convex/lib/github";
import {
  parseWranglerVars,
  verifyWebBuild,
} from "../deploy/cloudflare-worker/verify-web-build.mjs";
import worker, { type WorkerEnv } from "../deploy/cloudflare-worker/worker.js";
import { createAuthedUser, createTestBackend } from "./helpers";

const SITE_URL = "https://happy-otter-123.convex.site";
const CLOUD_URL = "https://happy-otter-123.convex.cloud";
const INDEX_HTML =
  '<!doctype html><html><head><script type="module" src="/assets/index-abc123.js"></script><link rel="stylesheet" href="/assets/index-abc123.css"></head><body><div id="root"></div></body></html>';

function makeAssets(files: Record<string, { body: string; contentType: string }>) {
  return {
    fetch: vi.fn(async (input: RequestInfo | URL) => {
      const req = input instanceof Request ? input : new Request(String(input));
      const { pathname } = new URL(req.url);
      const hit = files[pathname];
      if (!hit) return new Response("Not Found", { status: 404 });
      return new Response(req.method === "HEAD" ? null : hit.body, {
        status: 200,
        headers: { "Content-Type": hit.contentType },
      });
    }),
  };
}

function makeEnv(extra: Partial<WorkerEnv> = {}): WorkerEnv {
  return {
    CONVEX_SITE_URL: SITE_URL,
    CONVEX_CLOUD_URL: CLOUD_URL,
    ASSETS: makeAssets({
      "/index.html": { body: INDEX_HTML, contentType: "text/html; charset=utf-8" },
      "/assets/index-abc123.js": {
        body: `console.log("${CLOUD_URL}");`,
        contentType: "application/javascript; charset=utf-8",
      },
      "/assets/index-abc123.css": {
        body: "body{color:#fff}",
        contentType: "text/css; charset=utf-8",
      },
      "/robots.txt": {
        body: "User-agent: *\nDisallow: /\n",
        contentType: "text/plain; charset=utf-8",
      },
    }),
    ...extra,
  };
}

/** Wires global fetch to forward Worker proxy requests straight into convex-test. */
function wireConvexBackend(t: ReturnType<typeof createTestBackend>) {
  const captured: Array<{
    url: string;
    method: string;
    headers: Headers;
    rawBytes: Uint8Array;
    cf: unknown;
  }> = [];

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit & { cf?: unknown }) => {
      const req = input instanceof Request ? input : new Request(String(input), init);
      const parsed = new URL(req.url);
      const rawBuf =
        req.method === "GET" || req.method === "HEAD"
          ? new ArrayBuffer(0)
          : await req.arrayBuffer();
      const rawBytes = new Uint8Array(rawBuf);
      captured.push({
        url: req.url,
        method: req.method,
        headers: new Headers(req.headers),
        rawBytes,
        cf: init?.cf,
      });

      const forwardHeaders = new Headers(req.headers);
      return t.fetch(`${parsed.pathname}${parsed.search}`, {
        method: req.method,
        headers: forwardHeaders,
        body:
          req.method === "GET" || req.method === "HEAD"
            ? undefined
            : new TextDecoder().decode(rawBytes),
      });
    }),
  );

  return captured;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  for (const k of [
    "LATTICE_GITHUB_ORG",
    "LATTICE_GITHUB_CLIENT_ID",
    "LATTICE_GITHUB_CLIENT_SECRET",
    "LATTICE_GITHUB_WEBHOOK_SECRET",
    "LATTICE_SETUP_TOKEN",
    "LATTICE_PUBLIC_URL",
    "LATTICE_WEB_URL",
  ]) {
    delete process.env[k];
  }
});

describe("Cloudflare Worker SPA, deep links, auth callback, and security/cache boundaries", () => {
  it("serves SPA HTML with strict CSP and no-cache/CDN-no-store for root and all deep links across board, lattice, and staging hosts", async () => {
    const env = makeEnv();
    const hosts = [
      "https://board.example.com",
      "https://lattice.example.com",
      "https://lattice-proxy-staging.example.workers.dev",
    ];
    const paths = [
      "/",
      "/asks",
      "/i/i7f3",
      "/people/alice",
      "/repos/acme-kb",
      "/repos/example.com",
      "/unannounced",
      "/knowledge",
      "/text",
      "/unknown/deep/link",
    ];

    for (const host of hosts) {
      for (const p of paths) {
        const res = await worker.fetch(new Request(`${host}${p}`), env);
        expect(res.status, `${host}${p}`).toBe(200);
        expect(res.headers.get("content-type")).toContain("text/html");
        expect(res.headers.get("cache-control")).toBe("no-cache");
        expect(res.headers.get("cdn-cache-control")).toBe("no-store");
        expect(res.headers.get("x-frame-options")).toBe("DENY");
        expect(res.headers.get("x-content-type-options")).toBe("nosniff");
        expect(res.headers.get("referrer-policy")).toBe("no-referrer");
        expect(res.headers.get("x-robots-tag")).toBe("noindex, nofollow");
        expect(res.headers.get("strict-transport-security")).toBe("max-age=31536000");

        const csp = res.headers.get("content-security-policy") ?? "";
        expect(csp).toContain("script-src 'self'");
        expect(csp).toContain("frame-ancestors 'none'");
        expect(csp).toContain(
          `connect-src 'self' ${CLOUD_URL} wss://happy-otter-123.convex.cloud`,
        );

        expect(await res.text()).toBe(INDEX_HTML);
      }
    }
  });

  it("serves /auth/github/callback as SPA HTML with no-store and no-referrer to protect OAuth code/state", async () => {
    const env = makeEnv();
    const res = await worker.fetch(
      new Request("https://board.example.com/auth/github/callback?code=gh_abc&state=s_123"),
      env,
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("cdn-cache-control")).toBe("no-store");
    expect(res.headers.get("pragma")).toBe("no-cache");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    expect(res.headers.get("content-security-policy")).toContain("script-src 'self'");
    expect(await res.text()).toBe(INDEX_HTML);

    const headRes = await worker.fetch(
      new Request("https://board.example.com/auth/github/callback?code=gh_abc", {
        method: "HEAD",
      }),
      env,
    );
    expect(headRes.status).toBe(200);
    expect(headRes.headers.get("cache-control")).toBe("no-store");
    expect(await headRes.text()).toBe("");
  });

  it("serves hashed /assets/* with 1y immutable cache and returns 404 (never index.html) for missing assets", async () => {
    const env = makeEnv();
    const hit = await worker.fetch(
      new Request("https://board.example.com/assets/index-abc123.js"),
      env,
    );
    expect(hit.status).toBe(200);
    expect(hit.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(hit.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await hit.text()).toContain(CLOUD_URL);

    const miss = await worker.fetch(
      new Request("https://board.example.com/assets/stale-chunk.js"),
      env,
    );
    expect(miss.status).toBe(404);
    expect(miss.headers.get("cache-control")).toBe("no-store");
    expect(miss.headers.get("cdn-cache-control")).toBe("no-store");
    expect(miss.headers.get("content-type")).toContain("text/plain");
    expect(await miss.text()).not.toContain("<html");
  });

  it("serves robots.txt directly and rejects non-GET/HEAD methods on UI routes with 405", async () => {
    const env = makeEnv();
    const robots = await worker.fetch(new Request("https://board.example.com/robots.txt"), env);
    expect(robots.status).toBe(200);
    expect(await robots.text()).toContain("Disallow: /");

    for (const method of ["POST", "PUT", "DELETE"]) {
      const res = await worker.fetch(
        new Request("https://board.example.com/asks", { method }),
        env,
      );
      expect(res.status).toBe(405);
      expect(res.headers.get("allow")).toBe("GET, HEAD");
      expect(res.headers.get("cache-control")).toBe("no-store");
    }
  });

  it("fails closed with 503 when CONVEX_SITE_URL or ASSETS binding is missing", async () => {
    const noSite = await worker.fetch(
      new Request("https://board.example.com/api/health"),
      { ASSETS: makeEnv().ASSETS },
    );
    expect(noSite.status).toBe(503);
    expect(noSite.headers.get("cache-control")).toBe("no-store");
    expect(await noSite.json()).toEqual({
      ok: false,
      error: "convex_site_url_not_configured",
    });

    const noAssets = await worker.fetch(new Request("https://board.example.com/"), {
      CONVEX_SITE_URL: SITE_URL,
    });
    expect(noAssets.status).toBe(503);
    expect(noAssets.headers.get("cache-control")).toBe("no-store");
  });
});

describe("API and GitHub proxy compatibility and webhook byte preservation", () => {
  it("proxies /api/* verbatim to Convex on both lattice.example.com and board.example.com with no-store", async () => {
    const t = createTestBackend();
    const { token } = await createAuthedUser(t, "alice", "cli", "acme");
    const captured = wireConvexBackend(t);
    const env = makeEnv();

    // Existing CLI hostname: lattice.example.com
    const health = await worker.fetch(
      new Request("https://lattice.example.com/api/health"),
      env,
    );
    expect(health.status).toBe(200);
    expect(health.headers.get("cache-control")).toBe("no-store");
    expect(health.headers.get("cdn-cache-control")).toBe("no-store");
    expect(await health.json()).toEqual({ ok: true, service: "lattice" });
    expect(captured[0]!.url).toBe(`${SITE_URL}/api/health`);
    expect(captured[0]!.cf).toEqual({ cacheTtl: 0, cacheEverything: false });

    // Authenticated POST on board.example.com + GET with query string on lattice.example.com
    const post = await worker.fetch(
      new Request("https://board.example.com/api/intents", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          "X-Lattice-Agent": "codex",
          Host: "board.example.com",
        },
        body: JSON.stringify({ repo: "acme-kb", what: "Cut over board web hosting" }),
      }),
      env,
    );
    expect(post.status).toBe(200);
    expect(post.headers.get("cache-control")).toBe("no-store");
    expect(captured[1]!.headers.get("host")).toBeNull();
    expect(captured[1]!.headers.get("x-lattice-agent")).toBe("codex");

    const look = await worker.fetch(
      new Request("https://lattice.example.com/api/look?repo=acme-kb&format=json", {
        headers: { Authorization: `Bearer ${token}` },
      }),
      env,
    );
    expect(look.status).toBe(200);
    expect(look.headers.get("cache-control")).toBe("no-store");
    const lookBody = (await look.json()) as { ok: boolean; liveCount: number };
    expect(lookBody.ok).toBe(true);
    expect(lookBody.liveCount).toBe(1);
    expect(captured[2]!.url).toBe(`${SITE_URL}/api/look?repo=acme-kb&format=json`);
  });

  it("never falls back to SPA index.html for /api or /api/unknown", async () => {
    const t = createTestBackend();
    wireConvexBackend(t);
    const env = makeEnv();

    for (const p of ["/api", "/api/does-not-exist"]) {
      const res = await worker.fetch(new Request(`https://board.example.com${p}`), env);
      expect(res.status).not.toBe(200);
      expect(await res.text()).not.toContain(INDEX_HTML);
    }
  });

  it("preserves exact raw webhook bytes across Worker -> Convex so X-Hub-Signature-256 verifies on both hostnames", async () => {
    const secret = "whsec_hosting_test";
    process.env.LATTICE_GITHUB_WEBHOOK_SECRET = secret;
    const t = createTestBackend();
    const captured = wireConvexBackend(t);
    const env = makeEnv();

    // Intentionally non-canonical JSON: unusual key order, extra whitespace, UTF-8 multibyte text, trailing newline.
    const rawPayload =
      '{\n  "sender": {"login": "alice"},   "ref_type": "branch", "ref": "feat/café—résumé",\n  "repository": {"owner": {"login": "acme"}, "default_branch": "main", "name": "acme-kb"}\n}  \n';
    const expectedBytes = new TextEncoder().encode(rawPayload);
    const sig = "sha256=" + (await hmacSha256Hex(secret, rawPayload));

    for (const host of ["https://lattice.example.com", "https://board.example.com"]) {
      const res = await worker.fetch(
        new Request(`${host}/github/webhook`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-GitHub-Event": "create",
            "X-GitHub-Delivery": "deliv-1",
            "X-Hub-Signature-256": sig,
          },
          body: rawPayload,
        }),
        env,
      );
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(await res.json()).toMatchObject({ ok: true, handled: "branch_unmatched" });
    }

    const recorded = await t.run((ctx) => ctx.db.query("gh_activity").collect());
    expect(recorded).toHaveLength(1);
    expect(recorded[0]!.branch).toBe("feat/café—résumé");

    expect(captured).toHaveLength(2);
    expect(captured[0]!.rawBytes).toEqual(expectedBytes);
    expect(captured[1]!.rawBytes).toEqual(expectedBytes);
    expect(captured[0]!.headers.get("x-hub-signature-256")).toBe(sig);

    // A single-byte change with the old signature must be rejected by Convex.
    const tampered = await worker.fetch(
      new Request("https://lattice.example.com/github/webhook", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-GitHub-Event": "create",
          "X-Hub-Signature-256": sig,
        },
        body: rawPayload + " ",
      }),
      env,
    );
    expect(tampered.status).toBe(401);
    expect(await tampered.json()).toEqual({ ok: false, error: "invalid_signature" });
  });

  it("proxies /github/setup with LATTICE_WEB_URL callback and without blocking GitHub manifest form POST via SPA CSP", async () => {
    process.env.LATTICE_SETUP_TOKEN = "setup_tok_123";
    process.env.LATTICE_GITHUB_ORG = "acme";
    process.env.LATTICE_PUBLIC_URL = "https://lattice.example.com";
    process.env.LATTICE_WEB_URL = "https://board.example.com";
    const t = createTestBackend();
    wireConvexBackend(t);
    const env = makeEnv();

    const res = await worker.fetch(
      new Request("https://lattice.example.com/github/setup?token=setup_tok_123"),
      env,
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("content-security-policy")).toBeNull();

    const html = await res.text();
    expect(html).toContain("https://board.example.com/auth/github/callback");
    expect(html).toContain("https://lattice.example.com/github/webhook");
  });
});

describe("GitHub web sign-in path for board.example.com, staging, and lattice.example.com", () => {
  it("completes sign-in with board.example.com redirectUri for acme members and refuses non-members", async () => {
    vi.stubEnv("LATTICE_GITHUB_ORG", "acme");
    vi.stubEnv("LATTICE_GITHUB_CLIENT_ID", "Iv1.example");
    vi.stubEnv("LATTICE_GITHUB_CLIENT_SECRET", "gh_secret_test");

    const t = createTestBackend();
    const tokenRequests: Array<Record<string, unknown>> = [];

    const stubOAuth = (member: boolean, login: string) => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          if (url === "https://github.com/login/oauth/access_token") {
            tokenRequests.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
            return new Response(JSON.stringify({ access_token: "ghu_live" }), { status: 200 });
          }
          if (url === "https://api.github.com/user") {
            return new Response(JSON.stringify({ login, name: login }), { status: 200 });
          }
          if (url === "https://api.github.com/user/memberships/orgs/acme") {
            return member
              ? new Response(JSON.stringify({ state: "active" }), { status: 200 })
              : new Response("{}", { status: 404 });
          }
          if (url.includes("/orgs/acme/members/")) {
            return new Response(null, { status: member ? 204 : 404 });
          }
          return new Response("{}", { status: 404 });
        }),
      );
    };

    const cfg = await t.query(api.webAuth.publicConfig, {});
    expect(cfg).toEqual({
      org: "acme",
      clientId: "Iv1.example",
      configured: true,
    });

    stubOAuth(true, "morgan");
    const boardRedirect = "https://board.example.com/auth/github/callback";
    const okRes = await t.action(api.webAuth.completeSignIn, {
      code: "code_board",
      redirectUri: boardRedirect,
    });
    if (okRes.status !== "ok") throw new Error(`expected ok, got ${okRes.status}`);
    expect(tokenRequests[0]).toMatchObject({
      client_id: "Iv1.example",
      code: "code_board",
      redirect_uri: boardRedirect,
    });

    const shell = await t.query(api.web.shell, { session: okRes.session });
    expect(shell.ok).toBe(true);

    // Staging callback redirectUri also works identically.
    const stagingRedirect = "https://lattice-proxy-staging.example.workers.dev/auth/github/callback";
    const stagingRes = await t.action(api.webAuth.completeSignIn, {
      code: "code_staging",
      redirectUri: stagingRedirect,
    });
    expect(stagingRes.status).toBe("ok");
    expect(tokenRequests[1]).toMatchObject({ redirect_uri: stagingRedirect });

    // Non-member on board.example.com is refused with no session created.
    stubOAuth(false, "external-user");
    const denied = await t.action(api.webAuth.completeSignIn, {
      code: "code_denied",
      redirectUri: boardRedirect,
    });
    expect(denied).toEqual({
      status: "not_member",
      login: "external-user",
      org: "acme",
    });
  });
});

describe("wrangler.toml and frontend production build verification", () => {
  it("configures production board+lattice routes, static assets, and isolated staging environment", () => {
    const tomlPath = path.resolve(
      process.cwd(),
      "deploy/cloudflare-worker/wrangler.toml",
    );
    const toml = fs.readFileSync(tomlPath, "utf8");

    expect(toml).toMatch(/^workers_dev\s*=\s*false/m);
    expect(toml).toMatch(/directory\s*=\s*"\.\.\/\.\.\/web\/dist"/);
    expect(toml).toMatch(/binding\s*=\s*"ASSETS"/);
    expect(toml).toMatch(/html_handling\s*=\s*"none"/);
    expect(toml).toMatch(/not_found_handling\s*=\s*"none"/);
    expect(toml).toMatch(/run_worker_first\s*=\s*true/);
    expect(toml).toMatch(/pattern\s*=\s*"board\.example\.com"/);
    expect(toml).toMatch(/pattern\s*=\s*"lattice\.example\.com"/);

    // Staging must explicitly clear routes so Wrangler cannot inherit production domains.
    const stagingSection = toml.slice(toml.indexOf("[env.staging]"));
    expect(stagingSection).toMatch(/workers_dev\s*=\s*true/);
    expect(stagingSection).toMatch(/^routes\s*=\s*\[\]/m);

    expect(parseWranglerVars(toml, "production")).toEqual({
      CONVEX_SITE_URL: SITE_URL,
      CONVEX_CLOUD_URL: CLOUD_URL,
    });
    expect(parseWranglerVars(toml, "staging")).toEqual({
      CONVEX_SITE_URL: SITE_URL,
      CONVEX_CLOUD_URL: CLOUD_URL,
    });
  });

  it("verifyWebBuild accepts a valid production dist and rejects misconfigured backends, relative assets, and secret leaks", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lattice-verify-"));
    try {
      const writeDist = (opts: {
        indexHtml?: string;
        jsBody?: string;
        cssBody?: string;
        robots?: string | null;
      }) => {
        fs.rmSync(tmp, { recursive: true, force: true });
        fs.mkdirSync(path.join(tmp, "assets"), { recursive: true });
        fs.writeFileSync(path.join(tmp, "index.html"), opts.indexHtml ?? INDEX_HTML);
        fs.writeFileSync(
          path.join(tmp, "assets", "index-abc123.js"),
          opts.jsBody ?? `const u="${CLOUD_URL}";`,
        );
        if (opts.cssBody !== undefined) {
          fs.writeFileSync(path.join(tmp, "assets", "index-abc123.css"), opts.cssBody);
        } else {
          fs.writeFileSync(path.join(tmp, "assets", "index-abc123.css"), "body{}");
        }
        if (opts.robots !== null) {
          fs.writeFileSync(
            path.join(tmp, "robots.txt"),
            opts.robots ?? "User-agent: *\nDisallow: /\n",
          );
        }
      };

      // Valid build matches wrangler.toml
      writeDist({});
      expect(verifyWebBuild({ distDir: tmp }).ok).toBe(true);

      // Rejects wrong backend URL (e.g. stale dev .env.local)
      writeDist({ jsBody: 'const u="https://dev-other-123.convex.cloud";' });
      const wrongUrl = verifyWebBuild({ distDir: tmp });
      expect(wrongUrl.ok).toBe(false);
      expect(wrongUrl.errors.join("\n")).toContain("dev-other-123.convex.cloud");

      // Rejects .convex.site passed as VITE_CONVEX_URL
      writeDist({ jsBody: `const u="${SITE_URL}";` });
      const siteInsteadOfCloud = verifyWebBuild({
        distDir: tmp,
        expectedConvexUrl: SITE_URL,
        wranglerPath: null,
      });
      expect(siteInsteadOfCloud.ok).toBe(false);
      expect(siteInsteadOfCloud.errors.join("\n")).toContain(".convex.cloud");

      // Rejects localhost URL baked into bundle
      writeDist({ jsBody: `const u="${CLOUD_URL}",d="http://127.0.0.1:3210";` });
      const localLeak = verifyWebBuild({ distDir: tmp });
      expect(localLeak.ok).toBe(false);
      expect(localLeak.errors.join("\n")).toContain("127.0.0.1:3210");

      // Rejects relative asset URLs that break deep links
      writeDist({
        indexHtml:
          '<!doctype html><html><head><script src="./assets/index-abc123.js"></script><link rel="stylesheet" href="/assets/index-abc123.css"></head></html>',
      });
      const relAsset = verifyWebBuild({ distDir: tmp });
      expect(relAsset.ok).toBe(false);
      expect(relAsset.errors.join("\n")).toContain("root-relative");

      // Rejects leaked secret marker
      writeDist({
        jsBody: `const u="${CLOUD_URL}",s="LATTICE_GITHUB_CLIENT_SECRET";`,
      });
      const secretLeak = verifyWebBuild({ distDir: tmp });
      expect(secretLeak.ok).toBe(false);
      expect(secretLeak.errors.join("\n")).toContain("LATTICE_GITHUB_CLIENT_SECRET");

      // Rejects missing robots.txt
      writeDist({ robots: null });
      const noRobots = verifyWebBuild({ distDir: tmp });
      expect(noRobots.ok).toBe(false);
      expect(noRobots.errors.join("\n")).toContain("robots.txt");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
