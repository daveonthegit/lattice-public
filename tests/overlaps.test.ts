import { afterEach, describe, expect, it } from "vitest";
import { internal } from "../convex/_generated/api";
import { createTestBackend } from "./helpers";

describe("Overlap detection rules", () => {
  afterEach(() => {
    delete process.env.LATTICE_IGNORE_FILES;
  });

  it("detects overlap on shared file, ignoring lockfiles and configured ignores", async () => {
    process.env.LATTICE_IGNORE_FILES = "generated/*.ts, *.snap";
    const t = createTestBackend();

    const first = await t.mutation(internal.intents.postIntent, {
      actor: "alice/cli",
      login: "alice",
      repo: "api-server",
      what: "Update dependencies and auth handler",
      files: [
        "package-lock.json",
        "pnpm-lock.yaml",
        "Cargo.lock",
        "schema.snap",
        "src/auth.ts",
      ],
    });

    // Only shares ignored files -> no overlap
    const second = await t.mutation(internal.intents.postIntent, {
      actor: "bob/cli",
      login: "bob",
      repo: "api-server",
      what: "Bump lockfiles",
      files: ["package-lock.json", "pnpm-lock.yaml", "Cargo.lock", "schema.snap"],
    });
    expect(second.overlaps).toHaveLength(0);

    // Shares a real source file -> overlap detected
    const third = await t.mutation(internal.intents.postIntent, {
      actor: "carol/cli",
      login: "carol",
      repo: "api-server",
      what: "Refactor auth middleware",
      files: ["./src/auth.ts"],
    });
    expect(third.overlaps).toHaveLength(1);
    expect(third.overlaps[0]).toMatchObject({
      otherIntentId: first.intent.intentId,
      reason: "file",
      detail: "src/auth.ts",
      isNew: true,
    });

    // Re-touching does not duplicate the overlap row or overlap.seen event
    const retouch = await t.mutation(internal.intents.touchIntent, {
      actor: "carol/cli",
      login: "carol",
      intentId: third.intent.intentId,
      files: ["src/auth.ts"],
    });
    expect(retouch!.overlaps[0]!.isNew).toBe(false);

    const overlapRows = await t.run(async (ctx) =>
      ctx.db.query("overlaps").collect(),
    );
    expect(overlapRows).toHaveLength(1);
  });

  it("detects overlap on same branch, same PR, and same area within the same repo", async () => {
    const t = createTestBackend();

    const base = await t.mutation(internal.intents.postIntent, {
      actor: "alice/claude",
      login: "alice",
      repo: "web-app",
      what: "Checkout form redesign",
      branch: "feat/checkout",
      prUrl: "https://github.com/acme/web-app/pull/77",
      areas: ["Checkout"],
    });

    // Same branch
    const sameBranch = await t.mutation(internal.intents.postIntent, {
      actor: "bob/codex",
      login: "bob",
      repo: "web-app",
      what: "Add validation on checkout branch",
      branch: "feat/checkout",
    });
    expect(sameBranch.overlaps).toContainEqual(
      expect.objectContaining({
        otherIntentId: base.intent.intentId,
        reason: "branch",
        detail: "feat/checkout",
      }),
    );

    // Same PR
    const samePr = await t.mutation(internal.intents.postIntent, {
      actor: "carol/cli",
      login: "carol",
      repo: "web-app",
      what: "Address review comments on PR 77",
      prUrl: "https://github.com/acme/web-app/pull/77",
    });
    expect(samePr.overlaps).toContainEqual(
      expect.objectContaining({
        otherIntentId: base.intent.intentId,
        reason: "pr",
        detail: "https://github.com/acme/web-app/pull/77",
      }),
    );

    // Same area (case-insensitive)
    const sameArea = await t.mutation(internal.intents.postIntent, {
      actor: "dan/cli",
      login: "dan",
      repo: "web-app",
      what: "Checkout analytics events",
      areas: ["checkout"],
    });
    expect(sameArea.overlaps).toContainEqual(
      expect.objectContaining({
        otherIntentId: base.intent.intentId,
        reason: "area",
        detail: "checkout",
      }),
    );

    // Different repo with identical branch, PR, area, and file -> NO overlap
    const diffRepo = await t.mutation(internal.intents.postIntent, {
      actor: "eve/cli",
      login: "eve",
      repo: "mobile-app",
      what: "Mobile checkout flow",
      branch: "feat/checkout",
      areas: ["checkout"],
    });
    expect(diffRepo.overlaps).toHaveLength(0);
  });

  it("deactivates overlaps when an intent is dropped or landed", async () => {
    const t = createTestBackend();

    const a = await t.mutation(internal.intents.postIntent, {
      actor: "alice/cli",
      login: "alice",
      repo: "api-server",
      what: "Refactor billing",
      areas: ["billing"],
    });
    const b = await t.mutation(internal.intents.postIntent, {
      actor: "bob/cli",
      login: "bob",
      repo: "api-server",
      what: "Fix invoice tax",
      areas: ["billing"],
    });
    expect(b.overlaps).toHaveLength(1);

    await t.mutation(internal.intents.dropIntent, {
      actor: "alice/cli",
      login: "alice",
      intentId: a.intent.intentId,
    });

    const activeOverlaps = await t.run(async (ctx) =>
      ctx.db
        .query("overlaps")
        .withIndex("by_active", (q) => q.eq("active", true))
        .collect(),
    );
    expect(activeOverlaps).toHaveLength(0);
  });
});
