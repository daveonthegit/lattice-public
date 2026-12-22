import { v } from "convex/values";
import { internalMutation } from "./_generated/server";
import { shutRepos } from "./lib/access";
import { MAX_WHAT_LENGTH } from "./lib/constants";
import {
  allocateLandingId,
  appendEvent,
  deactivateOverlapsForIntent,
  ensurePersonAndActor,
} from "./lib/dbHelpers";
import { attachActivityToWorkItem } from "./projects";
import {
  normalizeFilePath,
  normalizeLogin,
  normalizeRepo,
  sanitizeOneLine,
} from "./lib/sanitize";

export const recordLanding = internalMutation({
  args: {
    actor: v.string(),
    login: v.string(),
    repo: v.string(),
    prUrl: v.string(),
    whatExists: v.string(),
    intentId: v.optional(v.string()),
    workItemId: v.optional(v.string()),
    tenant: v.optional(v.string()),
    mergedSha: v.optional(v.string()),
    files: v.optional(v.array(v.string())),
    auto: v.optional(v.boolean()),
    /** GitHub reports it, so nobody's access is asked for. */
    fromGithub: v.optional(v.boolean()),
    now: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const now = args.now ?? Date.now();
    const login = normalizeLogin(args.login);
    const repo = normalizeRepo(args.repo);
    const prUrl = sanitizeOneLine(args.prUrl, 240);
    const whatExists = sanitizeOneLine(args.whatExists, MAX_WHAT_LENGTH);
    if (!repo) throw new Error("repo is required");
    if (!prUrl) throw new Error("prUrl is required");
    if (!whatExists) throw new Error("whatExists is required");

    const mergedSha = args.mergedSha
      ? sanitizeOneLine(args.mergedSha, 64)
      : undefined;
    const files = [
      ...new Set(
        (args.files ?? [])
          .map(normalizeFilePath)
          .filter((f) => f.length > 0),
      ),
    ];
    const auto = args.auto ?? false;
    const requestedTenant = args.tenant?.trim().toLowerCase() || undefined;

    // Close matching intent if specified or uniquely matched by actor+repo+prUrl
    let closedIntentId: string | undefined;
    let targetIntent = null;
    if (args.intentId) {
      const candidate = await ctx.db
        .query("intents")
        .withIndex("by_intentId", (q) => q.eq("intentId", args.intentId!))
        .first();
      if (
        candidate &&
        ((candidate.tenant ?? undefined) === requestedTenant ||
          (auto && requestedTenant !== undefined && candidate.tenant === undefined)) &&
        (args.fromGithub || !requestedTenant || !(await shutRepos(ctx, { tenant: requestedTenant, login, now })).has(candidate.repo))
      ) {
        targetIntent = candidate;
      }
    } else {
      const liveInRepo = await ctx.db
        .query("intents")
        .withIndex("by_repo_state", (q) =>
          q.eq("repo", repo).eq("state", "live"),
        )
        .collect();
      const mine = liveInRepo.filter(
        (i) =>
          i.actor === args.actor &&
          (i.tenant ?? undefined) === requestedTenant,
      );
      targetIntent =
        mine.find((i) => i.prUrl === prUrl) ??
        (mine.length === 1 ? mine[0]! : null);
    }

    const tenant = requestedTenant ?? targetIntent?.tenant;
    await ensurePersonAndActor(ctx, { login, actor: args.actor, now, tenant });

    if (
      targetIntent &&
      (targetIntent.state === "live" || targetIntent.state === "quiet")
    ) {
      await ctx.db.patch(targetIntent._id, {
        state: "landed",
        prUrl: targetIntent.prUrl ?? prUrl,
        touchedAt: now,
      });
      await deactivateOverlapsForIntent(ctx, targetIntent.intentId);
      closedIntentId = targetIntent.intentId;
    }

    const landingId = await allocateLandingId(ctx);
    const workItemId =
      (args.workItemId ? sanitizeOneLine(args.workItemId, 40) : undefined) ??
      targetIntent?.workItemId;
    const docId = await ctx.db.insert("landings", {
      landingId,
      actor: args.actor,
      login,
      repo,
      prUrl,
      mergedSha,
      whatExists,
      intentId: closedIntentId ?? args.intentId,
      workItemId,
      tenant,
      files,
      auto,
      landedAt: now,
    });

    const landing = (await ctx.db.get(docId))!;
    if (workItemId) {
      await attachActivityToWorkItem(ctx, {
        workItemId,
        tenant,
        login: args.fromGithub ? undefined : login,
        landingId,
        prUrl,
        actor: args.actor,
        now,
      });
    }
    await appendEvent(ctx, {
      at: now,
      actor: args.actor,
      type: "landing",
      tenant,
      payload: {
        landingId,
        repo,
        prUrl,
        mergedSha,
        whatExists,
        intentId: landing.intentId,
        files,
        auto,
      },
    });

    return { landing, closedIntentId };
  },
});
