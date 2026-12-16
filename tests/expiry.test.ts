import { describe, expect, it } from "vitest";
import { internal } from "../convex/_generated/api";
import crons from "../convex/crons";
import {
  EXPIRE_AFTER_QUIET_MS,
  EXPIRE_AFTER_TOUCH_MS,
  QUIET_AFTER_MS,
} from "../convex/lib/constants";
import { createTestBackend } from "./helpers";

describe("36h quiet and expiry lifecycle", () => {
  it("transitions live -> quiet at 36h and quiet -> expired at 60h, deactivating overlaps", async () => {
    const t = createTestBackend();
    const t0 = 1_765_000_000_000;

    const a = await t.mutation(internal.intents.postIntent, {
      actor: "alice/cli",
      login: "alice",
      repo: "api-server",
      what: "Migrate sessions table",
      areas: ["sessions"],
      now: t0,
    });
    await t.mutation(internal.intents.postIntent, {
      actor: "bob/cli",
      login: "bob",
      repo: "api-server",
      what: "Session cleanup worker",
      areas: ["sessions"],
      now: t0 + 10 * 60 * 60 * 1000, // 10h later
    });

    // Just before 36h: still live
    const beforeQuiet = await t.mutation(internal.expiry.sweepIntents, {
      now: t0 + QUIET_AFTER_MS - 1,
    });
    expect(beforeQuiet).toEqual({ quieted: 0, expired: 0 });

    // At 36h: alice's intent becomes quiet, bob's is still live
    const atQuiet = await t.mutation(internal.expiry.sweepIntents, {
      now: t0 + QUIET_AFTER_MS,
    });
    expect(atQuiet).toEqual({ quieted: 1, expired: 0 });

    const aQuiet = await t.run(async (ctx) =>
      ctx.db
        .query("intents")
        .withIndex("by_intentId", (q) => q.eq("intentId", a.intent.intentId))
        .first(),
    );
    expect(aQuiet!.state).toBe("quiet");

    // Overlap stays active while quiet
    const overlapsWhileQuiet = await t.run(async (ctx) =>
      ctx.db
        .query("overlaps")
        .withIndex("by_active", (q) => q.eq("active", true))
        .collect(),
    );
    expect(overlapsWhileQuiet).toHaveLength(1);

    // At 60h (36h + 24h): alice's intent expires and overlap deactivates
    const atExpire = await t.mutation(internal.expiry.sweepIntents, {
      now: t0 + QUIET_AFTER_MS + EXPIRE_AFTER_QUIET_MS,
    });
    expect(atExpire.expired).toBe(1);

    const aExpired = await t.run(async (ctx) =>
      ctx.db
        .query("intents")
        .withIndex("by_intentId", (q) => q.eq("intentId", a.intent.intentId))
        .first(),
    );
    expect(aExpired!.state).toBe("expired");

    const overlapsAfterExpire = await t.run(async (ctx) =>
      ctx.db
        .query("overlaps")
        .withIndex("by_active", (q) => q.eq("active", true))
        .collect(),
    );
    expect(overlapsAfterExpire).toHaveLength(0);
  });

  it("revives a quiet intent to live when touched and resets its timers", async () => {
    const t = createTestBackend();
    const t0 = 1_765_000_000_000;

    const posted = await t.mutation(internal.intents.postIntent, {
      actor: "alice/cli",
      login: "alice",
      repo: "api-server",
      what: "Long-running migration",
      now: t0,
    });

    await t.mutation(internal.expiry.sweepIntents, {
      now: t0 + QUIET_AFTER_MS + 1000,
    });

    const tTouch = t0 + QUIET_AFTER_MS + 2 * 60 * 60 * 1000;
    const touched = await t.mutation(internal.intents.touchIntent, {
      actor: "alice/cli",
      login: "alice",
      intentId: posted.intent.intentId,
      now: tTouch,
    });
    expect(touched!.intent.state).toBe("live");
    expect(touched!.intent.quietAt).toBe(tTouch + QUIET_AFTER_MS);
    expect(touched!.intent.expiresAt).toBe(tTouch + EXPIRE_AFTER_TOUCH_MS);

    // Sweeping at original 60h mark does NOT expire the revived intent
    const sweep = await t.mutation(internal.expiry.sweepIntents, {
      now: t0 + EXPIRE_AFTER_TOUCH_MS + 1000,
    });
    expect(sweep).toEqual({ quieted: 0, expired: 0 });
  });

  it("registers the periodic expiry cron job", () => {
    expect(crons).toBeDefined();
    expect(Object.keys(crons.crons).length).toBeGreaterThanOrEqual(1);
  });
});
