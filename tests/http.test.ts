import { afterEach, describe, expect, it, vi } from "vitest";
import { sha256Hex } from "../convex/lib/ids";
import { FENCE_END, FENCE_START } from "../convex/lib/sanitize";
import { createAuthedUser, createTestBackend } from "./helpers";

describe("HTTP API endpoints", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.LATTICE_GITHUB_ORG;
    delete process.env.LATTICE_ALLOW_ANY_GITHUB_USER;
    delete process.env.LATTICE_ORG_NAME;
  });

  it("GET /api/health returns ok", async () => {
    const t = createTestBackend();
    const res = await t.fetch("/api/health", { method: "GET" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, service: "lattice" });
  });

  it("POST /api/login exchanges GitHub token after org check and stores only a hash", async () => {
    process.env.LATTICE_GITHUB_ORG = "acme-org";
    const t = createTestBackend();

    const mockFetch = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "https://api.github.com/user") {
        return new Response(
          JSON.stringify({ login: "AliceDev", name: "Alice Dev" }),
          { status: 200 },
        );
      }
      if (url === "https://api.github.com/user/memberships/orgs/acme-org") {
        return new Response(JSON.stringify({ state: "active" }), {
          status: 200,
        });
      }
      return new Response("not found", { status: 404 });
    });
    vi.stubGlobal("fetch", mockFetch);

    const ghToken = "gho_secret_never_store_me";
    const res = await t.fetch("/api/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ githubToken: ghToken, agent: "claude" }),
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      login: string;
      actor: string;
      token: string;
      tenant?: string;
      message: string;
    };
    expect(body.ok).toBe(true);
    expect(body.tenant).toBe("acme-org");
    expect(body.login).toBe("alicedev");
    expect(body.actor).toBe("alicedev/claude");
    expect(body.token).toMatch(/^lat_[0-9a-f]{64}$/);
    expect(body.message).toBe("ok alicedev");

    // Verify only the SHA-256 hash is persisted, never the raw tokens
    const expectedHash = await sha256Hex(body.token);
    const tokens = await t.run(async (ctx) => ctx.db.query("tokens").collect());
    expect(tokens).toHaveLength(1);
    expect(tokens[0]!.tokenHash).toBe(expectedHash);
    expect(JSON.stringify(tokens)).not.toContain(ghToken);
    expect(JSON.stringify(tokens)).not.toContain(body.token);

    // Token works for authenticated requests
    const lookRes = await t.fetch("/api/look?format=json", {
      method: "GET",
      headers: { Authorization: `Bearer ${body.token}` },
    });
    expect(lookRes.status).toBe(200);

    // Revoking token immediately blocks further requests
    const revokeRes = await t.fetch("/api/tokens/revoke", {
      method: "POST",
      headers: { Authorization: `Bearer ${body.token}` },
    });
    expect(revokeRes.status).toBe(200);

    const afterRevoke = await t.fetch("/api/look", {
      method: "GET",
      headers: { Authorization: `Bearer ${body.token}` },
    });
    expect(afterRevoke.status).toBe(401);
  });

  it("POST /api/login rejects invalid GitHub tokens and non-members", async () => {
    process.env.LATTICE_GITHUB_ORG = "acme-org";
    const t = createTestBackend();

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("Unauthorized", { status: 401 })),
    );
    const badTokenRes = await t.fetch("/api/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ githubToken: "bad" }),
    });
    expect(badTokenRes.status).toBe(401);

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url === "https://api.github.com/user") {
          return new Response(JSON.stringify({ login: "outsider" }), {
            status: 200,
          });
        }
        return new Response("Not Found", { status: 404 });
      }),
    );
    const nonMemberRes = await t.fetch("/api/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ githubToken: "gho_outsider" }),
    });
    expect(nonMemberRes.status).toBe(403);
  });

  it("POST /api/login fails closed with 503 when LATTICE_GITHUB_ORG is unset unless explicitly opted in", async () => {
    delete process.env.LATTICE_GITHUB_ORG;
    delete process.env.LATTICE_ALLOW_ANY_GITHUB_USER;
    const t = createTestBackend();

    const mockFetch = vi.fn(async () =>
      new Response(JSON.stringify({ login: "anyone" }), { status: 200 }),
    );
    vi.stubGlobal("fetch", mockFetch);

    const res = await t.fetch("/api/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ githubToken: "gho_anyone" }),
    });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({
      ok: false,
      error: "org_not_configured",
    });
    expect(mockFetch).not.toHaveBeenCalled();

    // Explicit local-dev opt-in allows any valid GitHub user
    process.env.LATTICE_ALLOW_ANY_GITHUB_USER = "1";
    const optInRes = await t.fetch("/api/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ githubToken: "gho_anyone" }),
    });
    expect(optInRes.status).toBe(200);
    const optInBody = (await optInRes.json()) as { ok: boolean; login: string };
    expect(optInBody.ok).toBe(true);
    expect(optInBody.login).toBe("anyone");
  });

  it("rejects unauthenticated requests on protected endpoints", async () => {
    const t = createTestBackend();
    const res = await t.fetch("/api/look", { method: "GET" });
    expect(res.status).toBe(401);
  });

  it("covers post, touch, look (text & json), land, ask, reply, and drop end-to-end", async () => {
    process.env.LATTICE_ORG_NAME = "acme";
    const t = createTestBackend();
    const alice = await createAuthedUser(t, "alice", "claude", "acme");
    const bob = await createAuthedUser(t, "bob", "codex", "acme");

    // 1. Alice posts an intent
    const post1Res = await t.fetch("/api/intents", {
      method: "POST",
      headers: alice.headers,
      body: JSON.stringify({
        repo: "api-server",
        what: "Add pagination to /v1/items",
        size: "M",
        branch: "feat/pagination",
        areas: ["api"],
        files: ["src/items.ts"],
      }),
    });
    expect(post1Res.status).toBe(200);
    const post1 = (await post1Res.json()) as {
      ok: boolean;
      created: boolean;
      intent: { intentId: string; what: string };
      message: string;
    };
    expect(post1.created).toBe(true);
    expect(post1.intent.intentId).toMatch(/^i[0-9a-z]{3}$/);
    expect(post1.message).toBe(`${post1.intent.intentId} posted`);

    // 2. Posting again for same (actor, repo, branch) updates in place
    const post1AgainRes = await t.fetch("/api/intents", {
      method: "POST",
      headers: alice.headers,
      body: JSON.stringify({
        repo: "api-server",
        what: "Add cursor pagination to /v1/items",
        size: "M",
        branch: "feat/pagination",
      }),
    });
    const post1Again = (await post1AgainRes.json()) as {
      created: boolean;
      intent: { intentId: string; what: string };
    };
    expect(post1Again.created).toBe(false);
    expect(post1Again.intent.intentId).toBe(post1.intent.intentId);
    expect(post1Again.intent.what).toBe("Add cursor pagination to /v1/items");

    // 3. Bob posts an overlapping intent on the same file
    const post2Res = await t.fetch("/api/intents", {
      method: "POST",
      headers: bob.headers,
      body: JSON.stringify({
        repo: "api-server",
        what: "Fix item sorting bug",
        size: "S",
        branch: "fix/item-sort",
        files: ["src/items.ts"],
      }),
    });
    const post2 = (await post2Res.json()) as {
      intent: { intentId: string };
      overlaps: Array<{ otherIntentId: string; reason: string; detail: string }>;
      message: string;
    };
    expect(post2.overlaps).toHaveLength(1);
    expect(post2.overlaps[0]).toMatchObject({
      otherIntentId: post1.intent.intentId,
      reason: "file",
      detail: "src/items.ts",
    });
    expect(post2.message).toContain(`!overlap ${post1.intent.intentId}`);

    // 4. Alice touches her intent with a new file
    const touchRes = await t.fetch("/api/intents/touch", {
      method: "POST",
      headers: alice.headers,
      body: JSON.stringify({
        intentId: post1.intent.intentId,
        files: ["src/cursor.ts"],
      }),
    });
    expect(touchRes.status).toBe(200);
    const touched = (await touchRes.json()) as {
      intent: { files: string[] };
      message: string;
    };
    expect(touched.intent.files).toEqual(["src/items.ts", "src/cursor.ts"]);
    expect(touched.message).toBe(`${post1.intent.intentId} touched`);

    // 5. Bob asks Alice a question
    const askRes = await t.fetch("/api/asks", {
      method: "POST",
      headers: bob.headers,
      body: JSON.stringify({
        to: "alice",
        text: "Should I rebase on feat/pagination?",
        ref: post1.intent.intentId,
      }),
    });
    expect(askRes.status).toBe(200);
    const asked = (await askRes.json()) as {
      ask: { askId: string; state: string };
      message: string;
    };
    expect(asked.ask.askId).toMatch(/^a[0-9a-z]{3}$/);
    expect(asked.message).toBe(`${asked.ask.askId} sent to alice`);

    // 6. Alice looks (text & json)
    const lookTextRes = await t.fetch("/api/look?repo=api-server", {
      method: "GET",
      headers: alice.headers,
    });
    expect(lookTextRes.status).toBe(200);
    expect(lookTextRes.headers.get("content-type")).toContain("text/plain");
    const lookText = await lookTextRes.text();
    expect(lookText.startsWith(FENCE_START)).toBe(true);
    expect(lookText.endsWith(FENCE_END)).toBe(true);
    expect(lookText).toContain("lattice acme");
    expect(lookText).toContain(post1.intent.intentId);
    expect(lookText).toContain(post2.intent.intentId);
    expect(lookText).toContain("!overlap");
    expect(lookText).toContain(asked.ask.askId);

    const lookJsonRes = await t.fetch("/api/look?all=1&format=json", {
      method: "GET",
      headers: alice.headers,
    });
    expect(lookJsonRes.status).toBe(200);
    const lookJson = (await lookJsonRes.json()) as {
      ok: boolean;
      liveCount: number;
      overlapCount: number;
      asksForYouCount: number;
    };
    expect(lookJson.ok).toBe(true);
    expect(lookJson.liveCount).toBe(2);
    expect(lookJson.overlapCount).toBe(1);
    expect(lookJson.asksForYouCount).toBe(1);

    // 7. Alice counters Bob's ask -> now Bob sees it in asksForYou
    const counterRes = await t.fetch("/api/asks/reply", {
      method: "POST",
      headers: alice.headers,
      body: JSON.stringify({
        askId: asked.ask.askId,
        decision: "counter",
        text: "Wait 10m, I am about to merge first",
      }),
    });
    expect(counterRes.status).toBe(200);
    const bobLookAfterCounter = (await (
      await t.fetch("/api/look?format=json", {
        method: "GET",
        headers: bob.headers,
      })
    ).json()) as { asksForYou: Array<{ askId: string; state: string }> };
    expect(bobLookAfterCounter.asksForYou).toHaveLength(1);
    expect(bobLookAfterCounter.asksForYou[0]).toMatchObject({
      askId: asked.ask.askId,
      state: "counter",
    });

    // Bob replies yes to the counter-offer
    const yesRes = await t.fetch("/api/asks/reply", {
      method: "POST",
      headers: bob.headers,
      body: JSON.stringify({
        askId: asked.ask.askId,
        decision: "yes",
        text: "Sounds good",
      }),
    });
    expect(yesRes.status).toBe(200);

    // 8. Alice lands her PR -> closes her intent and clears the overlap
    const landRes = await t.fetch("/api/landings", {
      method: "POST",
      headers: alice.headers,
      body: JSON.stringify({
        repo: "api-server",
        prUrl: "https://github.com/acme/api-server/pull/101",
        whatExists: "Cursor pagination on /v1/items",
        intentId: post1.intent.intentId,
      }),
    });
    expect(landRes.status).toBe(200);
    const landed = (await landRes.json()) as {
      landing: { landingId: string };
      closedIntentId: string;
      message: string;
    };
    expect(landed.closedIntentId).toBe(post1.intent.intentId);
    expect(landed.message).toBe(`${landed.landing.landingId} landed`);

    // 9. Bob drops his intent
    const dropRes = await t.fetch("/api/intents/drop", {
      method: "POST",
      headers: bob.headers,
      body: JSON.stringify({ intentId: post2.intent.intentId }),
    });
    expect(dropRes.status).toBe(200);
    const dropped = (await dropRes.json()) as {
      intent: { state: string };
      message: string;
    };
    expect(dropped.intent.state).toBe("dropped");
    expect(dropped.message).toBe(`${post2.intent.intentId} dropped`);

    // Final look shows 0 live, 0 overlaps, 1 landed today
    const finalLook = (await (
      await t.fetch("/api/look?all=1&format=json", {
        method: "GET",
        headers: alice.headers,
      })
    ).json()) as {
      liveCount: number;
      overlapCount: number;
      landedTodayCount: number;
    };
    expect(finalLook.liveCount).toBe(0);
    expect(finalLook.overlapCount).toBe(0);
    expect(finalLook.landedTodayCount).toBe(1);
  });
});
