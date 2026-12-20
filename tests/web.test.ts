import { afterEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import { generateToken, sha256Hex } from "../convex/lib/ids";
import { createTestBackend } from "./helpers";

type T = ReturnType<typeof createTestBackend>;

async function signIn(t: T, login: string, now?: number, tenant = "acme") {
  const secret = generateToken().replace(/^lat_/, "lws_");
  await t.mutation(internal.sessions.createSession, {
    tokenHash: await sha256Hex(secret),
    login,
    tenant,
    now,
  });
  return secret;
}

async function seedTwoPeople(t: T, tenant = "acme") {
  const me = await signIn(t, "alice", undefined, tenant);
  const them = await signIn(t, "bob", undefined, tenant);
  await t.mutation(internal.intents.postIntent, {
    actor: "alice/steward",
    login: "alice",
    tenant,
    repo: "api",
    what: "Rate-limit endpoint",
    files: ["src/chapter.ts"],
  });
  await t.mutation(internal.intents.postIntent, {
    actor: "bob/claude",
    login: "bob",
    tenant,
    repo: "api",
    what: "Chapter peaks",
    files: ["src/chapter.ts"],
  });
  return { me, them };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("web session gate", () => {
  it("refuses every query and mutation without a live session", async () => {
    const t = createTestBackend();
    const expired = await signIn(t, "alice", Date.now() - 9 * 3600_000);
    const revoked = await signIn(t, "alice");
    await t.mutation(api.sessions.signOut, { session: revoked });

    for (const session of ["", "lws_short", "lws_" + "0".repeat(64), expired, revoked]) {
      const now = await t.query(api.web.now, { session });
      expect(now).toEqual({ ok: false, error: "unauthorized" });
      const shell = await t.query(api.web.shell, { session });
      expect(shell).toEqual({ ok: false, error: "unauthorized" });
      const ask = await t.mutation(api.web.createAsk, { session, to: "bob", text: "hi" });
      expect(ask).toEqual({ ok: false, error: "unauthorized" });
    }
    const s = await t.query(api.web.session, { session: expired });
    expect(s.state).toBe("expired");
    expect((await t.query(api.web.session, { session: revoked })).state).toBe("none");
  });

  it("a CLI token is not a web session", async () => {
    const t = createTestBackend();
    const token = generateToken();
    await t.mutation(internal.auth.issueToken, {
      tokenHash: await sha256Hex(token),
      login: "alice",
    });
    expect(await t.query(api.web.now, { session: token })).toEqual({
      ok: false,
      error: "unauthorized",
    });
  });
});

describe("web.now", () => {
  it("groups by person, flags overlaps, and lists asks for the viewer", async () => {
    const t = createTestBackend();
    const { me } = await seedTwoPeople(t);
    await t.mutation(internal.asks.createAsk, {
      actor: "bob/claude",
      login: "bob",
      tenant: "acme",
      to: "alice",
      text: "Review #58?",
    });
    const view = await t.query(api.web.now, { session: me });
    if (!view.ok) throw new Error("unauthorized");
    expect(view.counts.live).toBe(2);
    expect(view.counts.overlaps).toBe(1);
    expect(view.counts.asksForYou).toBe(1);
    expect(view.people[0]!.login).toBe("alice");
    expect(view.people[0]!.live[0]!.overlaps[0]!.otherLogin).toBe("bob");
    expect(view.empty).toBe(false);
  });

  it("is empty for a fresh instance", async () => {
    const t = createTestBackend();
    const me = await signIn(t, "alice");
    const view = await t.query(api.web.now, { session: me });
    if (!view.ok) throw new Error("unauthorized");
    expect(view.empty).toBe(true);
    expect(view.people).toHaveLength(0);
  });
});

describe("web asks", () => {
  it("only the addressee answers; only the asker settles a counter", async () => {
    const t = createTestBackend();
    const alice = await signIn(t, "alice");
    const bob = await signIn(t, "bob");
    const carol = await signIn(t, "carol");
    const made = await t.mutation(api.web.createAsk, { session: bob, to: "alice", text: "OK to rename?" });
    if (!made.ok) throw new Error("create failed");

    // a stranger cannot answer someone else's ask
    expect(
      await t.mutation(api.web.replyAsk, { session: carol, askId: made.askId, decision: "yes" }),
    ).toEqual({ ok: false, error: "forbidden" });
    // a counter needs text
    expect(
      await t.mutation(api.web.replyAsk, { session: alice, askId: made.askId, decision: "counter" }),
    ).toEqual({ ok: false, error: "counter_needs_text" });
    // the addressee counters
    expect(
      await t.mutation(api.web.replyAsk, {
        session: alice,
        askId: made.askId,
        decision: "counter",
        text: "After Thursday",
      }),
    ).toEqual({ ok: true });
    // the addressee cannot also settle their own counter
    expect(
      await t.mutation(api.web.replyAsk, { session: alice, askId: made.askId, decision: "yes" }),
    ).toEqual({ ok: false, error: "forbidden" });
    // the asker accepts
    expect(
      await t.mutation(api.web.replyAsk, { session: bob, askId: made.askId, decision: "yes" }),
    ).toEqual({ ok: true });
    const list = await t.query(api.web.asks, { session: bob });
    if (!list.ok) throw new Error("unauthorized");
    expect(list.closed.map((a) => a.askId)).toContain(made.askId);
  });

  it("only the asker can withdraw an open ask", async () => {
    const t = createTestBackend();
    const alice = await signIn(t, "alice");
    const bob = await signIn(t, "bob");
    const made = await t.mutation(api.web.createAsk, { session: bob, to: "alice", text: "hold?" });
    if (!made.ok) throw new Error("create failed");
    expect(
      await t.mutation(api.web.replyAsk, { session: alice, askId: made.askId, decision: "withdrawn" }),
    ).toEqual({ ok: false, error: "forbidden" });
    expect(
      await t.mutation(api.web.replyAsk, { session: bob, askId: made.askId, decision: "withdrawn" }),
    ).toEqual({ ok: true });
  });

  it("does not show a private ask to a third person", async () => {
    const t = createTestBackend();
    const bob = await signIn(t, "bob");
    const carol = await signIn(t, "carol");
    await t.mutation(api.web.createAsk, { session: bob, to: "alice", text: "private" });
    const list = await t.query(api.web.asks, { session: carol });
    if (!list.ok) throw new Error("unauthorized");
    expect(list.active).toHaveLength(0);
  });
});

describe("web intents and overlaps", () => {
  it("only the owner drops or refines an intent; either side acks an overlap", async () => {
    const t = createTestBackend();
    const { me, them } = await seedTwoPeople(t);
    const mine = await t.query(api.web.now, { session: me });
    if (!mine.ok) throw new Error("unauthorized");
    const aliceIntent = mine.people[0]!.live[0]!;

    expect(
      await t.mutation(api.web.dropIntent, { session: them, intentId: aliceIntent.intentId }),
    ).toEqual({ ok: false, error: "forbidden" });
    expect(
      await t.mutation(api.web.postIntent, {
        session: them,
        repo: "api",
        what: "hijack",
        intentId: aliceIntent.intentId,
      }),
    ).toEqual({ ok: false, error: "forbidden" });

    const refined = await t.mutation(api.web.postIntent, {
      session: me,
      repo: "api",
      what: "Rate-limit chapter endpoint",
      size: "S",
      intentId: aliceIntent.intentId,
    });
    expect(refined).toMatchObject({ ok: true, intentId: aliceIntent.intentId });

    const detail = await t.query(api.web.intent, { session: me, intentId: aliceIntent.intentId });
    if (!detail.ok) throw new Error("detail failed");
    expect(detail.intent.what).toBe("Rate-limit chapter endpoint");
    const key = detail.intent.overlaps[0]!.key;
    expect(detail.intent.overlaps[0]!.acked).toBe(false);
    expect(await t.mutation(api.web.ackOverlap, { session: them, overlapKey: key })).toEqual({ ok: true });
    const after = await t.query(api.web.intent, { session: me, intentId: aliceIntent.intentId });
    if (!after.ok) throw new Error("detail failed");
    expect(after.intent.overlaps[0]!.acked).toBe(true);

    expect(
      await t.mutation(api.web.dropIntent, { session: me, intentId: aliceIntent.intentId }),
    ).toEqual({ ok: true });
  });

  it("an outsider with a session cannot ack someone else's overlap", async () => {
    const t = createTestBackend();
    const { me } = await seedTwoPeople(t);
    const carol = await signIn(t, "carol");
    const detail = await t.query(api.web.now, { session: me });
    if (!detail.ok) throw new Error("unauthorized");
    const key = detail.people[0]!.live[0]!.overlaps[0]!.key;
    expect(await t.mutation(api.web.ackOverlap, { session: carol, overlapKey: key })).toEqual({
      ok: false,
      error: "forbidden",
    });
  });
});

describe("web unannounced work", () => {
  it("maps bot aliases to their person, posts for own branches, and ignores", async () => {
    const t = createTestBackend();
    const me = await signIn(t, "alice");
    await signIn(t, "bob");
    await t.run(async (ctx) => {
      const bob = await ctx.db
        .query("people")
        .withIndex("by_login", (q) => q.eq("login", "bob"))
        .first();
      await ctx.db.patch(bob!._id, { aliases: ["bob-bot"] });
      const old = Date.now() - 3600_000;
      await ctx.db.insert("gh_activity", { repo: "web", branch: "fix/tz", author: "alice", tenant: "acme", firstSeenAt: old });
      await ctx.db.insert("gh_activity", { repo: "web", branch: "bot/x", author: "bob-bot", tenant: "acme", firstSeenAt: old });
      await ctx.db.insert("gh_activity", { repo: "web", branch: "too-new", author: "alice", tenant: "acme", firstSeenAt: Date.now() });
    });
    const view = await t.query(api.web.unannounced, { session: me });
    if (!view.ok) throw new Error("unauthorized");
    expect(view.rows.map((r) => r.branch).sort()).toEqual(["bot/x", "fix/tz"]);
    const own = view.rows.find((r) => r.branch === "fix/tz")!;
    const bot = view.rows.find((r) => r.branch === "bot/x")!;
    expect(own.mine).toBe(true);
    expect(bot.mine).toBe(false);

    // posting for someone else's branch does not clear it
    await t.mutation(api.web.postIntent, {
      session: me,
      repo: "web",
      what: "Bot work",
      branch: "bot/x",
      activityId: bot.id,
    });
    // posting for your own branch does
    await t.mutation(api.web.postIntent, {
      session: me,
      repo: "web",
      what: "Fix tz",
      branch: "fix/tz",
      activityId: own.id,
    });
    const after = await t.query(api.web.unannounced, { session: me });
    if (!after.ok) throw new Error("unauthorized");
    expect(after.rows.map((r) => r.branch)).toEqual(["bot/x"]);

    await t.mutation(api.web.ignoreActivity, { session: me, id: bot.id });
    const final = await t.query(api.web.unannounced, { session: me });
    if (!final.ok) throw new Error("unauthorized");
    expect(final.rows).toHaveLength(0);
  });
});

describe("web sign-in (GitHub App user token)", () => {
  function stubGithub(opts: { member: boolean; login?: string; tokenOk?: boolean }) {
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        calls.push(url);
        if (url === "https://github.com/login/oauth/access_token") {
          return new Response(
            JSON.stringify(opts.tokenOk === false ? { error: "bad_verification_code" } : { access_token: "ghu_x" }),
            { status: 200 },
          );
        }
        if (url === "https://api.github.com/user") {
          return new Response(JSON.stringify({ login: opts.login ?? "Alice", name: "Alice A" }), { status: 200 });
        }
        if (url.includes("/user/memberships/orgs/")) {
          return opts.member
            ? new Response(JSON.stringify({ state: "active" }), { status: 200 })
            : new Response("{}", { status: 404 });
        }
        if (url.includes("/orgs/") && url.includes("/members/")) {
          return new Response(null, { status: opts.member ? 204 : 404 });
        }
        return new Response("{}", { status: 404 });
      }),
    );
    return calls;
  }
  function configure() {
    vi.stubEnv("LATTICE_GITHUB_ORG", "acme");
    vi.stubEnv("LATTICE_GITHUB_CLIENT_ID", "Iv1.abc");
    vi.stubEnv("LATTICE_GITHUB_CLIENT_SECRET", "shh");
  }

  it("signs in an org member and the session opens the app", async () => {
    const t = createTestBackend();
    configure();
    stubGithub({ member: true });
    const res = await t.action(api.webAuth.completeSignIn, { code: "abc" });
    if (res.status !== "ok") throw new Error(`unexpected ${res.status}`);
    expect(res.login).toBe("alice");
    const shell = await t.query(api.web.shell, { session: res.session });
    expect(shell.ok).toBe(true);
    // only a hash is stored
    const rows = await t.run((ctx) => ctx.db.query("sessions").collect());
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain(res.session);
    expect(JSON.stringify(rows)).not.toContain("ghu_x");
  });

  it("refuses a GitHub user who is not a member and creates no session", async () => {
    const t = createTestBackend();
    configure();
    stubGithub({ member: false, login: "octo-guest" });
    const res = await t.action(api.webAuth.completeSignIn, { code: "abc" });
    expect(res).toEqual({ status: "not_member", login: "octo-guest", org: "acme" });
    expect(await t.run((ctx) => ctx.db.query("sessions").collect())).toHaveLength(0);
    expect(await t.run((ctx) => ctx.db.query("people").collect())).toHaveLength(0);
  });

  it("fails closed when the org or App credentials are not configured", async () => {
    const t = createTestBackend();
    const calls = stubGithub({ member: true });
    const res = await t.action(api.webAuth.completeSignIn, { code: "abc" });
    expect(res).toEqual({ status: "error", reason: "not_configured" });
    expect(calls).toHaveLength(0);
    expect(await t.run((ctx) => ctx.db.query("sessions").collect())).toHaveLength(0);
  });

  it("rejects a bad or reused code", async () => {
    const t = createTestBackend();
    configure();
    stubGithub({ member: true, tokenOk: false });
    expect(await t.action(api.webAuth.completeSignIn, { code: "nope" })).toEqual({
      status: "error",
      reason: "bad_code",
    });
  });

  it("publicConfig exposes the org and client id but never the secret", async () => {
    const t = createTestBackend();
    configure();
    const cfg = await t.query(api.webAuth.publicConfig, {});
    expect(cfg).toEqual({ org: "acme", clientId: "Iv1.abc", configured: true });
  });
});

describe("demo seed guard", () => {
  it("refuses to wipe data unless explicitly enabled", async () => {
    const t = createTestBackend();
    await expect(t.mutation(internal.seed.demo, {})).rejects.toThrow(/disabled/);
  });
});
