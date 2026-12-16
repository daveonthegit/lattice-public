import { describe, expect, it } from "vitest";
import { internal } from "../convex/_generated/api";
import { EXPIRE_AFTER_TOUCH_MS, QUIET_AFTER_MS } from "../convex/lib/constants";
import { createTestBackend } from "./helpers";

describe("Convex schema and append-only event log", () => {
  it("stores and indexes documents across all live-state tables", async () => {
    const t = createTestBackend();
    const now = 1_765_000_000_000;

    await t.run(async (ctx) => {
      await ctx.db.insert("people", {
        login: "alice",
        name: "Alice Example",
        aliases: ["ali"],
        kind: "human",
      });
      await ctx.db.insert("actors", {
        actorId: "alice/claude",
        login: "alice",
        agent: "claude",
        lastSeenAt: now,
      });
      await ctx.db.insert("tokens", {
        tokenHash: "abc123",
        login: "alice",
        createdAt: now,
        lastUsedAt: now,
      });
      await ctx.db.insert("intents", {
        intentId: "i1a2",
        actor: "alice/claude",
        login: "alice",
        repo: "api-server",
        areas: ["auth"],
        what: "Add token rotation",
        size: "M",
        branch: "feat/token-rotation",
        files: ["src/auth.ts"],
        source: "cli",
        state: "live",
        createdAt: now,
        touchedAt: now,
        quietAt: now + QUIET_AFTER_MS,
        expiresAt: now + EXPIRE_AFTER_TOUCH_MS,
      });
      await ctx.db.insert("landings", {
        landingId: "l1b2",
        actor: "alice/claude",
        login: "alice",
        repo: "api-server",
        prUrl: "https://github.com/acme/api-server/pull/42",
        whatExists: "Token rotation endpoint",
        intentId: "i1a2",
        files: ["src/auth.ts"],
        auto: false,
        landedAt: now,
      });
      await ctx.db.insert("asks", {
        askId: "a1c2",
        fromActor: "alice/claude",
        fromLogin: "alice",
        to: "bob",
        text: "Can you review PR #42?",
        state: "open",
        createdAt: now,
        updatedAt: now,
      });
      await ctx.db.insert("gh_activity", {
        repo: "web-app",
        branch: "feat/landing-page",
        author: "carol",
        firstSeenAt: now,
      });
      await ctx.db.insert("overlaps", {
        overlapKey: "i1a2::i9z9::file::src/auth.ts",
        a: "i1a2",
        b: "i9z9",
        repo: "api-server",
        reason: "file",
        detail: "src/auth.ts",
        firstSeenAt: now,
        toldAt: now,
        active: true,
      });
      await ctx.db.insert("events", {
        at: now,
        actor: "alice/claude",
        type: "intent.posted",
        payloadJson: JSON.stringify({ intentId: "i1a2" }),
      });

      expect(
        await ctx.db
          .query("people")
          .withIndex("by_login", (q) => q.eq("login", "alice"))
          .first(),
      ).toMatchObject({ login: "alice", kind: "human" });

      expect(
        await ctx.db
          .query("intents")
          .withIndex("by_repo_state", (q) =>
            q.eq("repo", "api-server").eq("state", "live"),
          )
          .collect(),
      ).toHaveLength(1);

      expect(
        await ctx.db
          .query("gh_activity")
          .withIndex("by_matchedIntentId", (q) =>
            q.eq("matchedIntentId", undefined),
          )
          .collect(),
      ).toHaveLength(1);
    });
  });

  it("appends immutable events for every state transition", async () => {
    const t = createTestBackend();
    const now = 1_765_000_000_000;

    const posted = await t.mutation(internal.intents.postIntent, {
      actor: "alice/cli",
      login: "alice",
      repo: "api-server",
      what: "Rate limit endpoint",
      size: "S",
      branch: "feat/rate-limit",
      now,
    });

    await t.mutation(internal.intents.touchIntent, {
      actor: "alice/cli",
      login: "alice",
      intentId: posted.intent.intentId,
      files: ["src/rateLimit.ts"],
      now: now + 60_000,
    });

    const ask = await t.mutation(internal.asks.createAsk, {
      actor: "alice/cli",
      login: "alice",
      to: "bob",
      text: "Check rate limit defaults?",
      ref: posted.intent.intentId,
      now: now + 120_000,
    });

    await t.mutation(internal.asks.replyAsk, {
      actor: "bob/cli",
      login: "bob",
      askId: ask.askId,
      decision: "yes",
      text: "Looks good",
      now: now + 180_000,
    });

    await t.mutation(internal.landings.recordLanding, {
      actor: "alice/cli",
      login: "alice",
      repo: "api-server",
      prUrl: "https://github.com/acme/api-server/pull/10",
      whatExists: "Per-IP rate limiter on /v1/search",
      intentId: posted.intent.intentId,
      now: now + 240_000,
    });

    const events = await t.run(async (ctx) =>
      ctx.db.query("events").withIndex("by_at").collect(),
    );
    expect(events.map((e) => e.type)).toEqual([
      "intent.posted",
      "intent.touched",
      "ask",
      "ask.reply",
      "landing",
    ]);
  });
});
