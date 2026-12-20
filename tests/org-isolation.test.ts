import { execFile } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import { HOUR_MS } from "../convex/lib/constants";
import { generateToken, sha256Hex } from "../convex/lib/ids";
import { createAuthedUser, createTestBackend } from "./helpers";

const execFileAsync = promisify(execFile);
const LATTICE_BIN = resolve(process.cwd(), "bin/lattice");

type T = ReturnType<typeof createTestBackend>;

async function signInSession(
  t: T,
  login: string,
  opts: { name?: string; tenant?: string; now?: number } = {},
) {
  const secret = generateToken().replace(/^lat_/, "lws_");
  await t.mutation(internal.sessions.createSession, {
    tokenHash: await sha256Hex(secret),
    login,
    name: opts.name,
    tenant: opts.tenant,
    now: opts.now,
  });
  return secret;
}

function withTenantHeader(headers: Headers, tenant: string): Headers {
  const copy = new Headers(headers);
  copy.set("X-Lattice-Tenant", tenant);
  return copy;
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("organization isolation for legacy look, team asks, web shell/sidebar, and now views", () => {
  it("isolates two organizations, dual-org users, cross-org aliases, and unscoped/revoked records across HTTP and web", async () => {
    const t = createTestBackend();
    const now = Date.now();

    // Org 1: synth-alpha
    const alphaAlex = await createAuthedUser(t, "alex-demo", "steward", "synth-alpha");
    const alphaJordan = await createAuthedUser(t, "jordan-demo", "claude", "synth-alpha");
    const alphaRevoked = await createAuthedUser(t, "revoked-alpha", "cli", "synth-alpha");
    await t.fetch("/api/tokens/revoke", { method: "POST", headers: alphaRevoked.headers });

    // Dual-org user in both synth-alpha (alpha-agent) and synth-beta (beta-agent)
    const dualAlpha = await createAuthedUser(t, "dual-demo", "alpha-agent", "synth-alpha");
    const dualBeta = await createAuthedUser(t, "dual-demo", "beta-agent", "synth-beta");

    // Org 2: synth-beta
    const betaCasey = await createAuthedUser(t, "casey-beta", "steward", "synth-beta");
    const betaDana = await createAuthedUser(t, "dana-beta", "codex", "synth-beta");

    // Unknown membership: unscoped legacy token (tenant: undefined)
    const unscopedLegacy = await createAuthedUser(t, "orphan-demo", "cli");

    // Both orgs share short repo name "core-api" plus org-specific repos
    await t.fetch("/api/projects", {
      method: "POST",
      headers: withTenantHeader(alphaAlex.headers, "synth-alpha"),
      body: JSON.stringify({
        projectId: "alpha-launch",
        name: "Alpha Launch",
        repos: ["core-api", "mobile-app"],
      }),
    });
    await t.fetch("/api/projects", {
      method: "POST",
      headers: withTenantHeader(betaCasey.headers, "synth-beta"),
      body: JSON.stringify({
        projectId: "beta-launch",
        name: "Beta Launch",
        repos: ["core-api", "beta-web"],
      }),
    });

    // Aliases: legitimate intra-org bot alias for jordan-demo; cross-org alias collision on casey-beta
    await t.run(async (ctx) => {
      const jordanPerson = await ctx.db
        .query("people")
        .withIndex("by_login", (q) => q.eq("login", "jordan-demo"))
        .first();
      if (jordanPerson) {
        await ctx.db.patch(jordanPerson._id, {
          name: "Jordan Demo",
          aliases: ["alpha-bot"],
        });
      }
      const caseyPerson = await ctx.db
        .query("people")
        .withIndex("by_login", (q) => q.eq("login", "casey-beta"))
        .first();
      if (caseyPerson) {
        await ctx.db.patch(caseyPerson._id, {
          name: "Casey Beta",
          aliases: ["shared-bot"],
        });
      }
    });

    // --- Legitimate synth-alpha activity ---
    const alphaIntent1 = await t.mutation(internal.intents.postIntent, {
      actor: "alex-demo/steward",
      login: "alex-demo",
      tenant: "synth-alpha",
      repo: "core-api",
      what: "Alpha pagination rollout",
      branch: "feat/alpha-page",
      files: ["src/shared.ts"],
      now: now - 30 * 60_000,
    });
    const alphaIntent2 = await t.mutation(internal.intents.postIntent, {
      actor: "jordan-demo/claude",
      login: "jordan-demo",
      tenant: "synth-alpha",
      repo: "core-api",
      what: "Alpha pagination caching",
      branch: "feat/alpha-cache",
      files: ["src/shared.ts"],
      now: now - 25 * 60_000,
    });
    expect(alphaIntent2.overlaps).toHaveLength(1);
    expect(alphaIntent2.overlaps[0]!.otherIntentId).toBe(alphaIntent1.intent.intentId);

    const alphaLanding = await t.mutation(internal.landings.recordLanding, {
      actor: "jordan-demo/claude",
      login: "jordan-demo",
      tenant: "synth-alpha",
      repo: "mobile-app",
      prUrl: "https://github.com/acme-corp/mobile-app/pull/12",
      whatExists: "Alpha offline feed cache",
      now: now - 20 * 60_000,
    });
    const alphaDirectAsk = await t.mutation(internal.asks.createAsk, {
      actor: "jordan-demo/claude",
      login: "jordan-demo",
      tenant: "synth-alpha",
      to: "alex-demo",
      text: "Alpha review core-api pagination?",
      ref: alphaIntent1.intent.intentId,
      now: now - 15 * 60_000,
    });
    const alphaAllAsk = await t.mutation(internal.asks.createAsk, {
      actor: "jordan-demo/claude",
      login: "jordan-demo",
      tenant: "synth-alpha",
      to: "@all",
      text: "Alpha team sync before release?",
      now: now - 14 * 60_000,
    });
    await t.mutation(internal.github.processEvent, {
      now: now - 2 * HOUR_MS,
      event: {
        kind: "branch",
        owner: "synth-alpha",
        repo: "mobile-app",
        branch: "feat/alpha-bot-branch",
        author: "alpha-bot",
        isDefaultBranch: false,
      },
    });
    await t.mutation(internal.github.processEvent, {
      now: now - 2 * HOUR_MS,
      event: {
        kind: "branch",
        owner: "synth-alpha",
        repo: "mobile-app",
        branch: "feat/shared-bot-alpha",
        author: "shared-bot",
        isDefaultBranch: false,
      },
    });

    // --- Cross-org synth-beta activity (including SAME repo "core-api" & SAME file "src/shared.ts") ---
    const betaIntent = await t.mutation(internal.intents.postIntent, {
      actor: "casey-beta/steward",
      login: "casey-beta",
      tenant: "synth-beta",
      repo: "core-api",
      what: "Beta confidential billing engine",
      branch: "feat/beta-billing",
      files: ["src/shared.ts"],
      now: now - 5 * 60_000,
    });
    // Must NEVER overlap with synth-alpha's intents on core-api/src/shared.ts
    expect(betaIntent.overlaps).toHaveLength(0);

    const betaDualIntent = await t.mutation(internal.intents.postIntent, {
      actor: "dual-demo/beta-agent",
      login: "dual-demo",
      tenant: "synth-beta",
      repo: "beta-web",
      what: "Dual user beta-only confidential task",
      branch: "feat/dual-beta",
      files: ["src/beta.ts"],
      now: now - 4 * 60_000,
    });
    const betaOverlapIntent = await t.mutation(internal.intents.postIntent, {
      actor: "dana-beta/codex",
      login: "dana-beta",
      tenant: "synth-beta",
      repo: "beta-web",
      what: "Beta web partner secret",
      branch: "feat/beta-partner",
      files: ["src/beta.ts"],
      now: now - 3 * 60_000,
    });
    expect(betaOverlapIntent.overlaps).toHaveLength(1);

    const betaLanding = await t.mutation(internal.landings.recordLanding, {
      actor: "casey-beta/steward",
      login: "casey-beta",
      tenant: "synth-beta",
      repo: "beta-web",
      prUrl: "https://github.com/beta-org/beta-web/pull/99",
      whatExists: "Beta confidential ledger",
      now: now - 2 * 60_000,
    });
    const betaAllAsk = await t.mutation(internal.asks.createAsk, {
      actor: "casey-beta/steward",
      login: "casey-beta",
      tenant: "synth-beta",
      to: "@all",
      text: "Beta secret org-wide decision needed",
      now: now + 60_000,
    });
    const betaDirectToAlex = await t.mutation(internal.asks.createAsk, {
      actor: "casey-beta/steward",
      login: "casey-beta",
      tenant: "synth-beta",
      to: "alex-demo",
      text: "Beta direct ask targeting same login",
      now: now + 65_000,
    });
    await t.mutation(internal.github.processEvent, {
      now: now - 2 * HOUR_MS,
      event: {
        kind: "branch",
        owner: "synth-beta",
        repo: "beta-web",
        branch: "feat/beta-unannounced",
        author: "dana-beta",
        isDefaultBranch: false,
      },
    });
    const betaGhId = await t.run(async (ctx) => {
      const row = (
        await ctx.db
          .query("gh_activity")
          .withIndex("by_tenant", (q) => q.eq("tenant", "synth-beta"))
          .collect()
      )[0]!;
      return row._id;
    });

    // --- Unscoped / orphan records (tenant: undefined) with NEWER timestamps ---
    const orphanIntent = await t.mutation(internal.intents.postIntent, {
      actor: "orphan-demo/cli",
      login: "orphan-demo",
      repo: "orphan-repo",
      what: "Orphan unscoped secret work",
      files: ["src/shared.ts"],
      now: now - 30_000,
    });
    expect(orphanIntent.overlaps).toHaveLength(0);
    await t.mutation(internal.landings.recordLanding, {
      actor: "orphan-demo/cli",
      login: "orphan-demo",
      repo: "orphan-repo",
      prUrl: "https://github.com/example-org/orphan-repo/pull/7",
      whatExists: "Orphan unscoped landing",
      now: now - 20_000,
    });
    const orphanAsk = await t.mutation(internal.asks.createAsk, {
      actor: "orphan-demo/cli",
      login: "orphan-demo",
      to: "@all",
      text: "Orphan unscoped broadcast ask",
      now: now + 70_000,
    });
    await t.run(async (ctx) => {
      await ctx.db.insert("gh_activity", {
        repo: "orphan-repo",
        branch: "feat/orphan-gh",
        author: "orphan-demo",
        firstSeenAt: now - 2 * HOUR_MS,
      });
      await ctx.db.insert("actors", {
        actorId: "dual-demo/mystery",
        login: "dual-demo",
        agent: "mystery",
        lastSeenAt: now,
      });
    });

    // -----------------------------------------------------------------------
    // 1. HTTP GET /api/look (JSON & Text) for synth-alpha
    // -----------------------------------------------------------------------
    const alphaLookJsonRes = await t.fetch("/api/look?all=1&format=json", {
      method: "GET",
      headers: withTenantHeader(alphaAlex.headers, "synth-alpha"),
    });
    expect(alphaLookJsonRes.status).toBe(200);
    const alphaLook = (await alphaLookJsonRes.json()) as any;
    expect(alphaLook.ok).toBe(true);
    expect(alphaLook.org).toBe("synth-alpha");
    expect(alphaLook.liveCount).toBe(2);
    expect(alphaLook.landedTodayCount).toBe(1);
    expect(alphaLook.overlapCount).toBe(1);
    expect(alphaLook.asksForYouCount).toBe(2);
    expect(alphaLook.intents.map((i: any) => i.intentId).sort()).toEqual(
      [alphaIntent1.intent.intentId, alphaIntent2.intent.intentId].sort(),
    );
    expect(alphaLook.landedToday.map((l: any) => l.landingId)).toEqual([
      alphaLanding.landing.landingId,
    ]);
    expect(alphaLook.unannounced.map((u: any) => u.branch).sort()).toEqual([
      "feat/alpha-bot-branch",
      "feat/shared-bot-alpha",
    ]);
    expect(alphaLook.asksForYou.map((a: any) => a.askId).sort()).toEqual(
      [alphaDirectAsk.askId, alphaAllAsk.askId].sort(),
    );
    const alphaLookSerialized = JSON.stringify(alphaLook);
    for (const forbidden of [
      "casey-beta",
      "dana-beta",
      "beta-web",
      "beta-agent",
      "Beta confidential",
      "Beta secret",
      "Beta direct",
      "orphan-demo",
      "orphan-repo",
      "Orphan unscoped",
      "revoked-alpha",
      betaAllAsk.askId,
      betaDirectToAlex.askId,
      orphanAsk.askId,
    ]) {
      expect(alphaLookSerialized).not.toContain(forbidden);
    }

    const alphaLookTextRes = await t.fetch("/api/look?all=1", {
      method: "GET",
      headers: withTenantHeader(alphaAlex.headers, "synth-alpha"),
    });
    expect(alphaLookTextRes.status).toBe(200);
    const alphaLookText = await alphaLookTextRes.text();
    expect(alphaLookText).toContain("lattice synth-alpha");
    expect(alphaLookText).toContain("Alpha pagination rollout");
    expect(alphaLookText).toContain(alphaDirectAsk.askId);
    expect(alphaLookText).not.toContain("casey-beta");
    expect(alphaLookText).not.toContain("orphan-demo");
    expect(alphaLookText).not.toContain("Beta secret");

    // Dual-org user in synth-alpha sees zero beta work; in synth-beta sees ONLY beta work
    const dualAlphaLook = (await (
      await t.fetch("/api/look?all=1&format=json", {
        method: "GET",
        headers: withTenantHeader(dualAlpha.headers, "synth-alpha"),
      })
    ).json()) as any;
    expect(dualAlphaLook.liveCount).toBe(2);
    expect(JSON.stringify(dualAlphaLook)).not.toContain("beta-web");
    expect(JSON.stringify(dualAlphaLook)).not.toContain("beta-agent");

    const dualBetaLook = (await (
      await t.fetch("/api/look?all=1&format=json", {
        method: "GET",
        headers: withTenantHeader(dualBeta.headers, "synth-beta"),
      })
    ).json()) as any;
    expect(dualBetaLook.org).toBe("synth-beta");
    expect(dualBetaLook.liveCount).toBe(3);
    expect(dualBetaLook.landedTodayCount).toBe(1);
    expect(dualBetaLook.overlapCount).toBe(1);
    expect(dualBetaLook.asksForYou.map((a: any) => a.askId)).toEqual([betaAllAsk.askId]);
    expect(JSON.stringify(dualBetaLook)).not.toContain("alex-demo");
    expect(JSON.stringify(dualBetaLook)).not.toContain("Alpha pagination");
    expect(JSON.stringify(dualBetaLook)).not.toContain("orphan-demo");

    // -----------------------------------------------------------------------
    // 2. HTTP Cross-org, Unknown Membership (Unscoped), & Revoked Auth Guards
    // -----------------------------------------------------------------------
    // Cross-org ask reply, intent touch, intent drop -> 404 with zero mutations
    for (const targetAskId of [betaAllAsk.askId, orphanAsk.askId]) {
      const r = await t.fetch("/api/asks/reply", {
        method: "POST",
        headers: withTenantHeader(alphaAlex.headers, "synth-alpha"),
        body: JSON.stringify({ askId: targetAskId, decision: "yes" }),
      });
      expect(r.status).toBe(404);
    }
    for (const targetIntentId of [betaIntent.intent.intentId, orphanIntent.intent.intentId]) {
      const touchR = await t.fetch("/api/intents/touch", {
        method: "POST",
        headers: withTenantHeader(alphaAlex.headers, "synth-alpha"),
        body: JSON.stringify({ intentId: targetIntentId, files: ["src/tamper.ts"] }),
      });
      expect(touchR.status).toBe(404);
      const dropR = await t.fetch("/api/intents/drop", {
        method: "POST",
        headers: withTenantHeader(alphaAlex.headers, "synth-alpha"),
        body: JSON.stringify({ intentId: targetIntentId }),
      });
      expect(dropR.status).toBe(404);
    }
    // Verify beta ask & intent remain untouched
    const betaAskRow = await t.run((ctx) =>
      ctx.db
        .query("asks")
        .withIndex("by_askId", (q) => q.eq("askId", betaAllAsk.askId))
        .first(),
    );
    expect(betaAskRow!.state).toBe("open");
    const betaIntentRow = await t.run((ctx) =>
      ctx.db
        .query("intents")
        .withIndex("by_intentId", (q) => q.eq("intentId", betaIntent.intent.intentId))
        .first(),
    );
    expect(betaIntentRow!.state).toBe("live");
    expect(betaIntentRow!.files).not.toContain("src/tamper.ts");

    // Mismatched tenant header -> 403 tenant_mismatch
    const mismatchRes = await t.fetch("/api/look?all=1&format=json", {
      method: "GET",
      headers: withTenantHeader(betaCasey.headers, "synth-alpha"),
    });
    expect(mismatchRes.status).toBe(403);
    expect(((await mismatchRes.json()) as any).error).toBe("tenant_mismatch");

    // Unknown membership: unscoped legacy token -> 403 tenant_required on look, asks, reply, touch, drop
    for (const [method, path, body] of [
      ["GET", "/api/look?all=1&format=json", undefined],
      ["POST", "/api/asks", { to: "@all", text: "unscoped ask" }],
      ["POST", "/api/asks/reply", { askId: orphanAsk.askId, decision: "yes" }],
      ["POST", "/api/intents/touch", { intentId: orphanIntent.intent.intentId }],
      ["POST", "/api/intents/drop", { intentId: orphanIntent.intent.intentId }],
    ] as const) {
      const res = await t.fetch(path, {
        method,
        headers: unscopedLegacy.headers,
        body: body ? JSON.stringify(body) : undefined,
      });
      expect(res.status, `${method} ${path}`).toBe(403);
      expect(((await res.json()) as any).error).toBe("tenant_required");
    }

    // Revoked token -> 401 unauthorized
    const revokedRes = await t.fetch("/api/look?all=1&format=json", {
      method: "GET",
      headers: alphaRevoked.headers,
    });
    expect(revokedRes.status).toBe(401);

    // -----------------------------------------------------------------------
    // 3. Web Shell/Sidebar, Now, Asks, Unannounced, Person, Repo, Intent, Search, LookText
    // -----------------------------------------------------------------------
    const alphaSession = await signInSession(t, "alex-demo", {
      name: "Alex Demo",
      tenant: "synth-alpha",
      now,
    });
    const betaSession = await signInSession(t, "casey-beta", {
      name: "Casey Beta",
      tenant: "synth-beta",
      now,
    });
    const unscopedSession = await signInSession(t, "orphan-demo", {
      name: "Orphan Demo",
      now,
    });

    // Unscoped web session (unknown membership) is rejected everywhere
    expect((await t.query(api.web.session, { session: unscopedSession })).state).toBe("none");
    expect(await t.query(api.web.shell, { session: unscopedSession })).toEqual({
      ok: false,
      error: "unauthorized",
    });
    expect(await t.query(api.web.now, { session: unscopedSession })).toEqual({
      ok: false,
      error: "unauthorized",
    });

    // When LATTICE_GITHUB_ORG=synth-alpha, a synth-beta web session is also rejected
    vi.stubEnv("LATTICE_GITHUB_ORG", "synth-alpha");
    expect((await t.query(api.web.session, { session: betaSession })).state).toBe("none");
    expect(await t.query(api.web.shell, { session: betaSession })).toEqual({
      ok: false,
      error: "unauthorized",
    });

    // web.shell for synth-alpha
    const shell = await t.query(api.web.shell, { session: alphaSession });
    if (!shell.ok) throw new Error("expected alpha shell ok");
    expect(shell.org).toBe("synth-alpha");
    expect(shell.liveCount).toBe(2);
    expect(shell.asksForYou).toBe(2);
    expect(shell.unannounced).toBe(2);
    expect(shell.people.map((p) => p.login).sort()).toEqual([
      "alex-demo",
      "dual-demo",
      "jordan-demo",
    ]);
    expect(shell.people.find((p) => p.login === "dual-demo")!.live).toBe(0);
    expect(shell.repos.map((r) => r.name).sort()).toEqual(["core-api", "mobile-app"]);
    expect(shell.repos.find((r) => r.name === "core-api")!.live).toBe(2);
    const shellJson = JSON.stringify(shell);
    for (const forbidden of ["casey-beta", "dana-beta", "orphan-demo", "revoked-alpha", "beta-web", "orphan-repo"]) {
      expect(shellJson).not.toContain(forbidden);
    }

    // web.now for synth-alpha
    const nowView = await t.query(api.web.now, { session: alphaSession });
    if (!nowView.ok) throw new Error("expected alpha now ok");
    expect(nowView.org).toBe("synth-alpha");
    expect(nowView.counts).toEqual({
      live: 2,
      quiet: 0,
      landed: 1,
      overlaps: 1,
      asksForYou: 2,
      unannounced: 2,
    });
    // lastEventAt must NOT reflect the newer beta/orphan events (+60s/+70s)
    expect(nowView.lastEventAt).not.toBeNull();
    expect(nowView.lastEventAt!).toBeLessThan(now + 60_000);
    expect(nowView.asksForYou.map((a) => a.askId).sort()).toEqual(
      [alphaDirectAsk.askId, alphaAllAsk.askId].sort(),
    );
    // Intra-org bot alias ("alpha-bot") maps to jordan-demo; cross-org alias ("shared-bot") does NOT map to casey-beta
    expect(nowView.people.map((p) => p.login).sort()).toEqual([
      "alex-demo",
      "jordan-demo",
      "shared-bot",
    ]);
    const nowJson = JSON.stringify(nowView);
    for (const forbidden of [
      "casey-beta",
      "dana-beta",
      "beta-web",
      "beta-agent",
      "mystery",
      "Beta confidential",
      "Beta secret",
      "orphan-demo",
      "orphan-repo",
      "Orphan unscoped",
      "revoked-alpha",
    ]) {
      expect(nowJson).not.toContain(forbidden);
    }

    // web.asks, web.unannounced, web.person, web.repo, web.intent, web.search, web.lookText
    const asksView = await t.query(api.web.asks, { session: alphaSession });
    if (!asksView.ok) throw new Error("expected asks ok");
    expect(asksView.active.map((a) => a.askId).sort()).toEqual(
      [alphaDirectAsk.askId, alphaAllAsk.askId].sort(),
    );
    expect(asksView.people.map((p) => p.login).sort()).toEqual([
      "alex-demo",
      "dual-demo",
      "jordan-demo",
    ]);

    const unannView = await t.query(api.web.unannounced, { session: alphaSession });
    if (!unannView.ok) throw new Error("expected unannounced ok");
    expect(unannView.rows.map((r) => r.branch).sort()).toEqual([
      "feat/alpha-bot-branch",
      "feat/shared-bot-alpha",
    ]);
    expect(unannView.rows.find((r) => r.branch === "feat/alpha-bot-branch")!.owner).toBe(
      "jordan-demo",
    );
    expect(unannView.rows.find((r) => r.branch === "feat/shared-bot-alpha")!.owner).toBe(
      "shared-bot",
    );
    expect(unannView.names).not.toHaveProperty("casey-beta");
    expect(unannView.names).not.toHaveProperty("orphan-demo");

    // web.person: rejects cross-org, orphan, revoked; isolates dual-org agents
    expect(await t.query(api.web.person, { session: alphaSession, login: "casey-beta" })).toEqual({
      ok: false,
      error: "not_found",
    });
    expect(await t.query(api.web.person, { session: alphaSession, login: "orphan-demo" })).toEqual({
      ok: false,
      error: "not_found",
    });
    expect(await t.query(api.web.person, { session: alphaSession, login: "revoked-alpha" })).toEqual(
      { ok: false, error: "not_found" },
    );
    const dualPerson = await t.query(api.web.person, {
      session: alphaSession,
      login: "dual-demo",
    });
    if (!dualPerson.ok) throw new Error("expected dual-demo ok in synth-alpha");
    expect(dualPerson.agents.map((a) => a.agent)).toEqual(["alpha-agent"]);
    expect(dualPerson.live).toHaveLength(0);
    expect(dualPerson.landed).toHaveLength(0);

    // web.repo: rejects cross-org/orphan repos; isolates shared repo name "core-api"
    expect(await t.query(api.web.repo, { session: alphaSession, repo: "beta-web" })).toEqual({
      ok: false,
      error: "not_found",
    });
    expect(await t.query(api.web.repo, { session: alphaSession, repo: "orphan-repo" })).toEqual({
      ok: false,
      error: "not_found",
    });
    const coreRepo = await t.query(api.web.repo, { session: alphaSession, repo: "core-api" });
    if (!coreRepo.ok) throw new Error("expected core-api ok");
    expect(coreRepo.live).toHaveLength(2);
    expect(JSON.stringify(coreRepo)).not.toContain("casey-beta");

    // web.intent: rejects cross-org/orphan intentId
    expect(
      await t.query(api.web.intent, {
        session: alphaSession,
        intentId: betaIntent.intent.intentId,
      }),
    ).toEqual({ ok: false, error: "not_found" });
    expect(
      await t.query(api.web.intent, {
        session: alphaSession,
        intentId: orphanIntent.intent.intentId,
      }),
    ).toEqual({ ok: false, error: "not_found" });

    // web.search: zero cross-org/orphan hits
    const searchBeta = await t.query(api.web.search, {
      session: alphaSession,
      q: "confidential",
    });
    if (!searchBeta.ok) throw new Error("expected search ok");
    expect(searchBeta.intents).toHaveLength(0);
    expect(searchBeta.landings).toHaveLength(0);
    expect(searchBeta.asks).toHaveLength(0);
    const searchOrphan = await t.query(api.web.search, {
      session: alphaSession,
      q: "orphan",
    });
    if (!searchOrphan.ok) throw new Error("expected search ok");
    expect(searchOrphan.intents).toHaveLength(0);
    expect(searchOrphan.landings).toHaveLength(0);
    expect(searchOrphan.asks).toHaveLength(0);

    // web.lookText: strictly synth-alpha
    const lookText = await t.query(api.web.lookText, { session: alphaSession });
    if (!lookText.ok) throw new Error("expected lookText ok");
    expect(lookText.text).toContain("lattice synth-alpha");
    expect(lookText.text).not.toContain("casey-beta");
    expect(lookText.text).not.toContain("orphan-demo");

    // Cross-org web mutations fail closed with not_found
    expect(
      await t.mutation(api.web.replyAsk, {
        session: alphaSession,
        askId: betaAllAsk.askId,
        decision: "yes",
      }),
    ).toEqual({ ok: false, error: "not_found" });
    expect(
      await t.mutation(api.web.dropIntent, {
        session: alphaSession,
        intentId: betaDualIntent.intent.intentId,
      }),
    ).toEqual({ ok: false, error: "not_found" });
    expect(
      await t.mutation(api.web.ignoreActivity, {
        session: alphaSession,
        id: betaGhId,
      }),
    ).toEqual({ ok: false, error: "not_found" });
    expect(
      await t.mutation(api.web.writeLanding, {
        session: alphaSession,
        landingId: betaLanding.landing.landingId,
        whatExists: "hijacked",
      }),
    ).toEqual({ ok: false, error: "not_found" });

    // showProjectCore linkedAsks excludes cross-org/unscoped ask IDs
    const alphaItem = ((await (
      await t.fetch("/api/projects/items", {
        method: "POST",
        headers: withTenantHeader(alphaAlex.headers, "synth-alpha"),
        body: JSON.stringify({
          projectId: "alpha-launch",
          title: "Alpha linked ask check",
          linkedAskIds: [alphaDirectAsk.askId, betaAllAsk.askId, orphanAsk.askId],
        }),
      })
    ).json()) as any).item;
    expect(alphaItem.itemId).toBeTruthy();
    const projectShow = (await (
      await t.fetch("/api/projects/show?project=alpha-launch", {
        method: "GET",
        headers: withTenantHeader(alphaAlex.headers, "synth-alpha"),
      })
    ).json()) as any;
    expect(projectShow.linkedAsks.map((a: any) => a.askId)).toEqual([alphaDirectAsk.askId]);
  });

  it("excludes unscoped, orphan, and revoked records even on a single-organization backend", async () => {
    const t = createTestBackend();
    const now = Date.now();
    vi.stubEnv("LATTICE_GITHUB_ORG", "solo-org");

    const soloAlice = await createAuthedUser(t, "solo-alice", "steward", "solo-org");
    const soloRevoked = await createAuthedUser(t, "revoked-solo", "cli", "solo-org");
    await t.fetch("/api/tokens/revoke", { method: "POST", headers: soloRevoked.headers });
    const legacyUnscoped = await createAuthedUser(t, "legacy-demo", "cli");

    await t.mutation(internal.intents.postIntent, {
      actor: "solo-alice/steward",
      login: "solo-alice",
      tenant: "solo-org",
      repo: "solo-api",
      what: "Solo org real task",
      now: now - 10 * 60_000,
    });

    // Unscoped / orphan records on the SAME single-org backend (no fallback allowed)
    await t.mutation(internal.intents.postIntent, {
      actor: "legacy-demo/cli",
      login: "legacy-demo",
      repo: "solo-api",
      what: "Legacy unscoped task",
      now: now - 5 * 60_000,
    });
    await t.mutation(internal.asks.createAsk, {
      actor: "legacy-demo/cli",
      login: "legacy-demo",
      to: "@all",
      text: "Legacy unscoped broadcast",
      now: now - 4 * 60_000,
    });
    await t.run(async (ctx) => {
      await ctx.db.insert("people", {
        login: "orphan-person",
        name: "Orphan Person",
        aliases: [],
        kind: "human",
      });
      await ctx.db.insert("gh_activity", {
        repo: "orphan-repo",
        branch: "feat/orphan",
        author: "orphan-person",
        firstSeenAt: now - 2 * HOUR_MS,
      });
    });

    // HTTP /api/look for solo-alice excludes all unscoped/orphan/revoked rows
    const lookRes = await t.fetch("/api/look?all=1&format=json", {
      method: "GET",
      headers: withTenantHeader(soloAlice.headers, "solo-org"),
    });
    expect(lookRes.status).toBe(200);
    const look = (await lookRes.json()) as any;
    expect(look.liveCount).toBe(1);
    expect(look.asksForYouCount).toBe(0);
    expect(look.unannounced).toHaveLength(0);
    expect(JSON.stringify(look)).not.toContain("legacy-demo");
    expect(JSON.stringify(look)).not.toContain("orphan-person");
    expect(JSON.stringify(look)).not.toContain("revoked-solo");

    // Unscoped caller gets 403 tenant_required
    const legacyLookRes = await t.fetch("/api/look?all=1&format=json", {
      method: "GET",
      headers: legacyUnscoped.headers,
    });
    expect(legacyLookRes.status).toBe(403);
    expect(((await legacyLookRes.json()) as any).error).toBe("tenant_required");

    // Web shell & now exclude all unscoped/orphan/revoked rows
    const soloSession = await signInSession(t, "solo-alice", {
      name: "Solo Alice",
      tenant: "solo-org",
      now,
    });
    const shell = await t.query(api.web.shell, { session: soloSession });
    if (!shell.ok) throw new Error("expected solo shell ok");
    expect(shell.liveCount).toBe(1);
    expect(shell.asksForYou).toBe(0);
    expect(shell.unannounced).toBe(0);
    expect(shell.people.map((p) => p.login)).toEqual(["solo-alice"]);
    expect(shell.repos.map((r) => r.name)).toEqual(["solo-api"]);

    const nowView = await t.query(api.web.now, { session: soloSession });
    if (!nowView.ok) throw new Error("expected solo now ok");
    expect(nowView.counts.live).toBe(1);
    expect(nowView.counts.asksForYou).toBe(0);
    expect(nowView.counts.unannounced).toBe(0);
    expect(nowView.people.map((p) => p.login)).toEqual(["solo-alice"]);
  });

  it("preserves legitimate same-team look, asks, counters, overlaps, pulls, and web workflows", async () => {
    const t = createTestBackend();
    const now = Date.now();
    vi.stubEnv("LATTICE_GITHUB_ORG", "synth-alpha");

    const alex = await createAuthedUser(t, "alex-demo", "steward", "synth-alpha");
    const jordan = await createAuthedUser(t, "jordan-demo", "claude", "synth-alpha");

    const i1 = (await (
      await t.fetch("/api/intents", {
        method: "POST",
        headers: withTenantHeader(alex.headers, "synth-alpha"),
        body: JSON.stringify({
          repo: "core-api",
          what: "Add search rate limit",
          branch: "feat/rate-limit",
          files: ["src/search.ts"],
        }),
      })
    ).json()) as any;
    const i2 = (await (
      await t.fetch("/api/intents", {
        method: "POST",
        headers: withTenantHeader(jordan.headers, "synth-alpha"),
        body: JSON.stringify({
          repo: "core-api",
          what: "Tune search ranking",
          branch: "feat/ranking",
          files: ["src/search.ts"],
        }),
      })
    ).json()) as any;
    expect(i2.overlaps).toHaveLength(1);
    expect(i2.overlaps[0].otherIntentId).toBe(i1.intent.intentId);

    const askRes = await t.fetch("/api/asks", {
      method: "POST",
      headers: withTenantHeader(jordan.headers, "synth-alpha"),
      body: JSON.stringify({
        to: "@all",
        text: "Hold search deploys until ranking lands?",
      }),
    });
    expect(askRes.status).toBe(200);
    const { ask } = (await askRes.json()) as any;
    expect(ask.tenant).toBe("synth-alpha");

    // Alex sees the @all ask via GET /api/look and counters via POST /api/asks/reply
    const alexLook = (await (
      await t.fetch("/api/look?all=1&format=json", {
        method: "GET",
        headers: withTenantHeader(alex.headers, "synth-alpha"),
      })
    ).json()) as any;
    expect(alexLook.liveCount).toBe(2);
    expect(alexLook.overlapCount).toBe(1);
    expect(alexLook.asksForYou.map((a: any) => a.askId)).toEqual([ask.askId]);

    const counterRes = await t.fetch("/api/asks/reply", {
      method: "POST",
      headers: withTenantHeader(alex.headers, "synth-alpha"),
      body: JSON.stringify({
        askId: ask.askId,
        decision: "counter",
        text: "Rate limit merges first in 15m",
      }),
    });
    expect(counterRes.status).toBe(200);

    // Jordan sees the counter in GET /api/look and in web.now
    const jordanLook = (await (
      await t.fetch("/api/look?all=1&format=json", {
        method: "GET",
        headers: withTenantHeader(jordan.headers, "synth-alpha"),
      })
    ).json()) as any;
    expect(jordanLook.asksForYou).toHaveLength(1);
    expect(jordanLook.asksForYou[0]).toMatchObject({
      askId: ask.askId,
      state: "counter",
      counterText: "Rate limit merges first in 15m",
    });

    const jordanSession = await signInSession(t, "jordan-demo", {
      name: "Jordan Demo",
      tenant: "synth-alpha",
      now,
    });
    const nowView = await t.query(api.web.now, { session: jordanSession });
    if (!nowView.ok) throw new Error("expected jordan now ok");
    expect(nowView.counts.live).toBe(2);
    expect(nowView.counts.overlaps).toBe(1);
    expect(nowView.counts.asksForYou).toBe(1);
    expect(nowView.asksForYou[0]!.viewerCan).toBe("settle");

    // Jordan settles the counter via web UI
    expect(
      await t.mutation(api.web.replyAsk, {
        session: jordanSession,
        askId: ask.askId,
        decision: "yes",
        text: "Sounds good",
      }),
    ).toEqual({ ok: true });

    const afterSettle = await t.query(api.web.asks, { session: jordanSession });
    if (!afterSettle.ok) throw new Error("expected asks ok");
    expect(afterSettle.active).toHaveLength(0);
    expect(afterSettle.closed.map((a) => a.askId)).toContain(ask.askId);
  });

  it("isolates independent CLI (bin/lattice) and orchestrator syncDetailed across two-org, single-org, and unknown membership", async () => {
    const startBridge = async (backend: T) => {
      const server = createServer(async (req, res) => {
        try {
          const chunks: Buffer[] = [];
          for await (const chunk of req) chunks.push(Buffer.from(chunk));
          const body = chunks.length > 0 ? Buffer.concat(chunks) : undefined;
          const headers = new Headers();
          for (const [k, v] of Object.entries(req.headers)) {
            if (typeof v === "string") headers.set(k, v);
            else if (Array.isArray(v)) headers.set(k, v.join(", "));
          }
          const resp = await backend.fetch(req.url || "/", {
            method: req.method || "GET",
            headers,
            body: req.method === "GET" || req.method === "HEAD" ? undefined : body,
          });
          res.statusCode = resp.status;
          resp.headers.forEach((val, key) => res.setHeader(key, val));
          res.end(Buffer.from(await resp.arrayBuffer()));
        } catch (err) {
          res.statusCode = 500;
          res.end(String(err));
        }
      });
      await new Promise<void>((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
      const addr = server.address();
      if (!addr || typeof addr === "string") throw new Error("bridge failed to bind");
      return {
        url: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise<void>((resolveClose) => server.close(() => resolveClose())),
      };
    };

    const makeCliEnv = (
      baseDir: string,
      org: string,
      url: string,
      token: string,
      login: string,
      agent = "cli",
    ) => {
      const cfgDir = join(baseDir, `cfg-${org}-${login}-${agent}`);
      const cacheDir = join(baseDir, `cache-${org}-${login}-${agent}`);
      const repoDir = join(baseDir, `repo-${org}-${login}-${agent}`);
      mkdirSync(cfgDir, { recursive: true, mode: 0o700 });
      mkdirSync(cacheDir, { recursive: true });
      mkdirSync(repoDir, { recursive: true });
      writeFileSync(
        join(cfgDir, `${org}.json`),
        JSON.stringify({ url, token, org, login }),
        { mode: 0o600 },
      );
      return { cfgDir, cacheDir, repoDir };
    };

    const runCli = async (
      args: string[],
      opts: { cwd: string; cfgDir: string; cacheDir: string; org: string; agent?: string },
    ) => {
      try {
        const { stdout, stderr } = await execFileAsync(LATTICE_BIN, args, {
          cwd: opts.cwd,
          env: {
            ...process.env,
            LATTICE_CONFIG_DIR: opts.cfgDir,
            LATTICE_CACHE_DIR: opts.cacheDir,
            LATTICE_ORG: opts.org,
            LATTICE_AGENT: opts.agent ?? "cli",
          },
          encoding: "utf8",
        });
        return { code: 0, stdout, stderr };
      } catch (err: unknown) {
        const e = err as { code?: number; stdout?: string; stderr?: string };
        return {
          code: typeof e.code === "number" ? e.code : 1,
          stdout: String(e.stdout ?? ""),
          stderr: String(e.stderr ?? ""),
        };
      }
    };

    // Mirrors orchestrator syncDetailed ask retention (open/counter asks with empty ref or project-linked ref)
    const filterIncomingAsks = (
      asksForYou: Array<{ askId: string; ref?: string; state: string; fromLogin: string; text: string }>,
      linkedIntentIds: Set<string>,
      linkedItemIds: Set<string>,
    ) =>
      asksForYou.filter((a) => {
        if (a.state !== "open" && a.state !== "counter") return false;
        if (!a.ref || a.ref.trim() === "") return true;
        return linkedIntentIds.has(a.ref) || linkedItemIds.has(a.ref);
      });

    const workDir = mkdtempSync(join(tmpdir(), "lattice-org-cli-"));
    const twoOrg = createTestBackend();
    const twoOrgBridge = await startBridge(twoOrg);
    const singleOrg = createTestBackend();
    const singleOrgBridge = await startBridge(singleOrg);
    const now = Date.now();

    try {
      // --- Two-org fixture ---
      const alphaAlex = await createAuthedUser(twoOrg, "alex-demo", "steward", "synth-alpha");
      await createAuthedUser(twoOrg, "jordan-demo", "claude", "synth-alpha");
      const betaCasey = await createAuthedUser(twoOrg, "casey-beta", "steward", "synth-beta");
      await createAuthedUser(twoOrg, "dual-demo", "beta-agent", "synth-beta");
      const unscoped = await createAuthedUser(twoOrg, "orphan-demo", "cli");

      await twoOrg.fetch("/api/projects", {
        method: "POST",
        headers: withTenantHeader(alphaAlex.headers, "synth-alpha"),
        body: JSON.stringify({ projectId: "alpha-proj", name: "Alpha Project", repos: ["core-api"] }),
      });
      await twoOrg.mutation(internal.intents.postIntent, {
        actor: "alex-demo/steward",
        login: "alex-demo",
        tenant: "synth-alpha",
        repo: "core-api",
        what: "Alpha CLI visible task",
        now: now - 10 * 60_000,
      });
      await twoOrg.mutation(internal.asks.createAsk, {
        actor: "jordan-demo/claude",
        login: "jordan-demo",
        tenant: "synth-alpha",
        to: "@all",
        text: "Alpha org-wide review",
        now: now - 8 * 60_000,
      });
      await twoOrg.mutation(internal.intents.postIntent, {
        actor: "casey-beta/steward",
        login: "casey-beta",
        tenant: "synth-beta",
        repo: "beta-web",
        what: "Beta confidential secret",
        now: now - 6 * 60_000,
      });
      await twoOrg.mutation(internal.asks.createAsk, {
        actor: "casey-beta/steward",
        login: "casey-beta",
        tenant: "synth-beta",
        to: "@all",
        text: "Beta secret org-wide decision needed",
        now: now - 5 * 60_000,
      });
      await twoOrg.mutation(internal.asks.createAsk, {
        actor: "orphan-demo/cli",
        login: "orphan-demo",
        to: "@all",
        text: "Orphan unscoped broadcast",
        now: now - 4 * 60_000,
      });
      await twoOrg.mutation(internal.github.processEvent, {
        now: now - 2 * HOUR_MS,
        event: {
          kind: "branch",
          owner: "synth-beta",
          repo: "beta-web",
          branch: "feat/beta-unann",
          author: "casey-beta",
          isDefaultBranch: false,
        },
      });

      const alphaEnv = makeCliEnv(
        workDir,
        "synth-alpha",
        twoOrgBridge.url,
        alphaAlex.token,
        "alex-demo",
        "claude",
      );
      const cliJson = await runCli(["look", "--all", "--json"], {
        cwd: alphaEnv.repoDir,
        cfgDir: alphaEnv.cfgDir,
        cacheDir: alphaEnv.cacheDir,
        org: "synth-alpha",
        agent: "claude",
      });
      expect(cliJson.code, cliJson.stderr).toBe(0);
      const cliParsed = JSON.parse(cliJson.stdout) as any;
      expect(cliParsed.ok).toBe(true);
      expect(cliParsed.liveCount).toBe(1);
      expect(cliParsed.asksForYouCount).toBe(1);
      expect(cliParsed.unannounced).toHaveLength(0);
      expect(cliJson.stdout).not.toContain("casey-beta");
      expect(cliJson.stdout).not.toContain("Beta secret");
      expect(cliJson.stdout).not.toContain("orphan-demo");

      // Unknown membership via CLI -> tenant_required, zero leaks
      const unscopedEnv = makeCliEnv(
        workDir,
        "synth-alpha",
        twoOrgBridge.url,
        unscoped.token,
        "orphan-demo",
      );
      const unscopedCli = await runCli(["look", "--all", "--json"], {
        cwd: unscopedEnv.repoDir,
        cfgDir: unscopedEnv.cfgDir,
        cacheDir: unscopedEnv.cacheDir,
        org: "synth-alpha",
      });
      expect(unscopedCli.code).toBe(1);
      expect(unscopedCli.stderr).toContain("tenant_required");

      // Cross-org token mismatch via CLI -> tenant_mismatch, zero leaks
      const mismatchEnv = makeCliEnv(
        workDir,
        "synth-alpha",
        twoOrgBridge.url,
        betaCasey.token,
        "casey-beta",
      );
      const mismatchCli = await runCli(["look", "--all", "--json"], {
        cwd: mismatchEnv.repoDir,
        cfgDir: mismatchEnv.cfgDir,
        cacheDir: mismatchEnv.cacheDir,
        org: "synth-alpha",
      });
      expect(mismatchCli.code).toBe(1);
      expect(mismatchCli.stderr).toContain("tenant_mismatch");

      // Orchestrator syncDetailed HTTP sequence -> zero cross-org/unscoped incomingRequests
      const syncHeaders = {
        Authorization: `Bearer ${alphaAlex.token}`,
        "X-Lattice-Agent": "steward",
        "X-Lattice-Tenant": "synth-alpha",
      };
      const showBody = (await (
        await fetch(`${twoOrgBridge.url}/api/projects/show?project=alpha-proj`, {
          headers: syncHeaders,
        })
      ).json()) as any;
      const lookBody = (await (
        await fetch(`${twoOrgBridge.url}/api/look?all=1&format=json`, {
          headers: syncHeaders,
        })
      ).json()) as any;
      const incoming = filterIncomingAsks(
        lookBody.asksForYou,
        new Set((showBody.linkedIntents ?? []).map((i: any) => i.intentId)),
        new Set((showBody.items ?? []).map((i: any) => i.itemId)),
      );
      expect(incoming).toHaveLength(1);
      expect(incoming[0]!.fromLogin).toBe("jordan-demo");
      expect(incoming[0]!.text).toBe("Alpha org-wide review");
      expect(JSON.stringify(incoming)).not.toContain("Beta secret");
      expect(JSON.stringify(incoming)).not.toContain("Orphan unscoped");

      // --- Single-org fixture with orphan/unscoped records ---
      const soloAlice = await createAuthedUser(singleOrg, "solo-alice", "steward", "solo-org");
      await singleOrg.mutation(internal.intents.postIntent, {
        actor: "solo-alice/steward",
        login: "solo-alice",
        tenant: "solo-org",
        repo: "solo-api",
        what: "Solo CLI task",
        now: now - 10 * 60_000,
      });
      await singleOrg.mutation(internal.asks.createAsk, {
        actor: "orphan-demo/cli",
        login: "orphan-demo",
        to: "@all",
        text: "Single-org orphan broadcast",
        now: now - 5 * 60_000,
      });

      const soloEnv = makeCliEnv(
        workDir,
        "solo-org",
        singleOrgBridge.url,
        soloAlice.token,
        "solo-alice",
      );
      const soloCli = await runCli(["look", "--all", "--json"], {
        cwd: soloEnv.repoDir,
        cfgDir: soloEnv.cfgDir,
        cacheDir: soloEnv.cacheDir,
        org: "solo-org",
      });
      expect(soloCli.code, soloCli.stderr).toBe(0);
      const soloParsed = JSON.parse(soloCli.stdout) as any;
      expect(soloParsed.liveCount).toBe(1);
      expect(soloParsed.asksForYouCount).toBe(0);
      expect(soloCli.stdout).not.toContain("orphan-demo");
      expect(soloCli.stdout).not.toContain("Single-org orphan broadcast");
    } finally {
      await twoOrgBridge.close();
      await singleOrgBridge.close();
      rmSync(workDir, { recursive: true, force: true });
    }
  });
});
