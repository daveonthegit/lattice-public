import { ConvexError, v } from "convex/values";
import { onIntentTouched } from "./lib/coord";
import { internalMutation, type MutationCtx } from "./_generated/server";
import { shutRepos } from "./lib/access";
import {
  EXPIRE_AFTER_TOUCH_MS,
  MAX_WHAT_LENGTH,
  QUIET_AFTER_MS,
} from "./lib/constants";
import {
  allocateIntentId,
  appendEvent,
  deactivateOverlapsForIntent,
  ensurePersonAndActor,
  recomputeOverlapsForIntent,
} from "./lib/dbHelpers";
import {
  normalizeArea,
  normalizeFilePath,
  normalizeLogin,
  normalizeRepo,
  sanitizeOneLine,
} from "./lib/sanitize";
import { attachActivityToWorkItem } from "./projects";
import { intentSizeValidator, intentSourceValidator } from "./schema";

function dedupeStrings(items: string[]): string[] {
  return [...new Set(items.filter((s) => s.length > 0))];
}

/** Announced work in a repository this person may not see is neither shown to them nor theirs to change. */
const closed = async (ctx: MutationCtx, tenant: string | undefined, login: string, repo: string, now: number) =>
  !!tenant && (await shutRepos(ctx, { tenant, login: normalizeLogin(login), now })).has(repo);

export const postIntent = internalMutation({
  args: {
    actor: v.string(),
    login: v.string(),
    repo: v.string(),
    what: v.string(),
    size: v.optional(intentSizeValidator),
    areas: v.optional(v.array(v.string())),
    branch: v.optional(v.string()),
    files: v.optional(v.array(v.string())),
    prUrl: v.optional(v.string()),
    task: v.optional(v.string()),
    workItemId: v.optional(v.string()),
    source: v.optional(intentSourceValidator),
    intentId: v.optional(v.string()),
    tenant: v.optional(v.string()),
    now: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const now = args.now ?? Date.now();
    const login = normalizeLogin(args.login);
    const tenant = args.tenant ? args.tenant.trim().toLowerCase() : undefined;
    const repo = normalizeRepo(args.repo);
    const what = sanitizeOneLine(args.what, MAX_WHAT_LENGTH);
    if (!repo) throw new Error("repo is required");
    if (!what) throw new Error("what is required");

    const size = args.size ?? "M";
    const source = args.source ?? "cli";
    const branch = args.branch ? sanitizeOneLine(args.branch, 120) : undefined;
    const prUrl = args.prUrl ? sanitizeOneLine(args.prUrl, 200) : undefined;
    const task = args.task ? sanitizeOneLine(args.task, 80) : undefined;
    const workItemId = args.workItemId
      ? sanitizeOneLine(args.workItemId, 40)
      : undefined;
    const areas = dedupeStrings((args.areas ?? []).map(normalizeArea));
    const files = dedupeStrings((args.files ?? []).map(normalizeFilePath));

    // Steward intents are idempotent per (tenant, task): a retry or a second
    // delivery replays the stored intent and changes nothing, whatever state
    // it has reached. Convex serializes mutations, so concurrent deliveries
    // see one winner. Detached scouts (no branch) are covered the same way.
    if (source === "steward") {
      if (!tenant) throw new Error("tenant is required for steward intents");
      if (!task) throw new Error("task is required for steward intents");
      if (args.intentId) {
        throw new Error("intentId is not allowed for steward intents");
      }
      const prior = (
        await ctx.db
          .query("intents")
          .withIndex("by_tenant_task", (q) =>
            q.eq("tenant", tenant).eq("task", task),
          )
          .collect()
      ).find((c) => c.source === "steward");
      if (prior) {
        if (await closed(ctx, tenant, login, prior.repo, now)) throw new ConvexError({ error: "intent_not_found" });
        return {
          intent: prior,
          overlaps: [] as Awaited<
            ReturnType<typeof recomputeOverlapsForIntent>
          >,
          created: false,
        };
      }
    }

    await ensurePersonAndActor(ctx, { login, actor: args.actor, now, tenant });

    // Upsert if updating an explicit intentId, or an active (live/quiet) intent
    // for the same (actor, repo, branch).
    let existing = null;
    if (args.intentId) {
      existing = await ctx.db
        .query("intents")
        .withIndex("by_intentId", (q) => q.eq("intentId", args.intentId!))
        .first();
      // Never update another tenant's (or mismatched-scope) intent through an explicit id.
      if (existing && (existing.tenant ?? undefined) !== tenant) {
        throw new Error("intent belongs to another tenant");
      }
      if (existing && (await closed(ctx, tenant, login, existing.repo, now))) throw new ConvexError({ error: "intent_not_found" });
    } else if (branch !== undefined && source !== "steward") {
      // Branch refresh is for ordinary posts. A steward key miss always creates
      // a new row, and ordinary posts never refresh a steward row (its task key
      // must stay), nor another tenant's.
      const candidates = await ctx.db
        .query("intents")
        .withIndex("by_actor_repo_branch", (q) =>
          q.eq("actor", args.actor).eq("repo", repo).eq("branch", branch),
        )
        .collect();
      existing =
        candidates.find(
          (c) =>
            (c.state === "live" || c.state === "quiet") &&
            c.source !== "steward" &&
            (c.tenant ?? undefined) === tenant,
        ) ?? null;
    }

    const quietAt = now + QUIET_AFTER_MS;
    const expiresAt = now + EXPIRE_AFTER_TOUCH_MS;

    if (existing && (existing.state === "live" || existing.state === "quiet")) {
      const mergedFiles =
        files.length > 0 ? dedupeStrings([...existing.files, ...files]) : existing.files;
      const nextAreas = args.areas !== undefined ? areas : existing.areas;
      await ctx.db.patch(existing._id, {
        what,
        size: args.size ?? existing.size,
        areas: nextAreas,
        branch: branch ?? existing.branch,
        files: mergedFiles,
        prUrl: prUrl ?? existing.prUrl,
        // A steward row keeps its task key and source through any refresh.
        task: existing.source === "steward" ? existing.task : (task ?? existing.task),
        workItemId: workItemId ?? existing.workItemId,
        source: existing.source === "steward" ? "steward" : source,
        state: "live",
        touchedAt: now,
        quietAt,
        expiresAt,
      });

      const updated = (await ctx.db.get(existing._id))!;
      await appendEvent(ctx, {
        at: now,
        actor: args.actor,
        type: "intent.posted",
        tenant,
        payload: {
          intentId: updated.intentId,
          repo,
          what,
          size: updated.size,
          areas: updated.areas,
          branch: updated.branch,
          files: updated.files,
          prUrl: updated.prUrl,
          task: updated.task,
          source,
          refreshed: true,
        },
      });

      const overlaps = await recomputeOverlapsForIntent(ctx, updated, now);
      if (updated.workItemId) {
        await attachActivityToWorkItem(ctx, {
          workItemId: updated.workItemId,
          tenant,
          login,
          intentId: updated.intentId,
          prUrl: updated.prUrl,
          actor: args.actor,
          now,
        });
      }
      return { intent: updated, overlaps: (await closed(ctx, tenant, login, repo, now)) ? [] : overlaps, created: false };
    }

    const intentId = await allocateIntentId(ctx);
    const docId = await ctx.db.insert("intents", {
      intentId,
      actor: args.actor,
      login,
      repo,
      areas,
      what,
      size,
      branch,
      files,
      prUrl,
      task,
      workItemId,
      tenant,
      source,
      state: "live",
      createdAt: now,
      touchedAt: now,
      quietAt,
      expiresAt,
    });

    const createdDoc = (await ctx.db.get(docId))!;
    await appendEvent(ctx, {
      at: now,
      actor: args.actor,
      type: "intent.posted",
      tenant,
      payload: {
        intentId,
        repo,
        what,
        size,
        areas,
        branch,
        files,
        prUrl,
        task,
        source,
        refreshed: false,
      },
    });

    const overlaps = await recomputeOverlapsForIntent(ctx, createdDoc, now);
    if (workItemId) {
      await attachActivityToWorkItem(ctx, {
        workItemId,
        tenant,
        login,
        intentId,
        prUrl,
        actor: args.actor,
        now,
      });
    }
    return { intent: createdDoc, overlaps: (await closed(ctx, tenant, login, repo, now)) ? [] : overlaps, created: true };
  },
});

export const touchIntent = internalMutation({
  args: {
    actor: v.string(),
    login: v.string(),
    intentId: v.optional(v.string()),
    repo: v.optional(v.string()),
    branch: v.optional(v.string()),
    files: v.optional(v.array(v.string())),
    areas: v.optional(v.array(v.string())),
    prUrl: v.optional(v.string()),
    what: v.optional(v.string()),
    size: v.optional(intentSizeValidator),
    tenant: v.optional(v.string()),
    /** GitHub reports it, so nobody's access is asked for. */
    fromGithub: v.optional(v.boolean()),
    /** The claim of the running agent that pushed. */
    claim: v.optional(v.object({ item: v.string(), n: v.number() })),
    now: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const now = args.now ?? Date.now();
    const tenant = args.tenant?.trim().toLowerCase() || undefined;
    await ensurePersonAndActor(ctx, {
      login: args.login,
      actor: args.actor,
      now,
      tenant,
    });

    let target = null;
    if (args.intentId) {
      target = await ctx.db
        .query("intents")
        .withIndex("by_intentId", (q) => q.eq("intentId", args.intentId!))
        .first();
      if (target && (target.tenant ?? undefined) !== tenant) {
        target = null;
      }
      if (target && !args.fromGithub && (await closed(ctx, tenant, args.login, target.repo, now))) {
        target = null;
      }
    } else if (args.repo && args.branch) {
      const repo = normalizeRepo(args.repo);
      const branch = sanitizeOneLine(args.branch, 120);
      const candidates = await ctx.db
        .query("intents")
        .withIndex("by_actor_repo_branch", (q) =>
          q.eq("actor", args.actor).eq("repo", repo).eq("branch", branch),
        )
        .collect();
      target =
        candidates.find(
          (c) =>
            (c.state === "live" || c.state === "quiet") &&
            (c.tenant ?? undefined) === tenant,
        ) ?? null;
    }

    if (!target) {
      return null;
    }
    if (target.state !== "live" && target.state !== "quiet") {
      throw new Error(`Intent ${target.intentId} is ${target.state} and cannot be touched`);
    }

    const addedFiles = (args.files ?? []).map(normalizeFilePath);
    const mergedFiles =
      addedFiles.length > 0
        ? dedupeStrings([...target.files, ...addedFiles])
        : target.files;
    const nextAreas =
      args.areas !== undefined
        ? dedupeStrings(args.areas.map(normalizeArea))
        : target.areas;
    const nextWhat = args.what
      ? sanitizeOneLine(args.what, MAX_WHAT_LENGTH)
      : target.what;
    const nextPrUrl = args.prUrl
      ? sanitizeOneLine(args.prUrl, 200)
      : target.prUrl;

    await ctx.db.patch(target._id, {
      state: "live",
      files: mergedFiles,
      areas: nextAreas,
      what: nextWhat,
      size: args.size ?? target.size,
      prUrl: nextPrUrl,
      touchedAt: now,
      quietAt: now + QUIET_AFTER_MS,
      expiresAt: now + EXPIRE_AFTER_TOUCH_MS,
    });

    const updated = (await ctx.db.get(target._id))!;
    await appendEvent(ctx, {
      at: now,
      actor: args.actor,
      type: "intent.touched",
      tenant: updated.tenant,
      payload: {
        intentId: updated.intentId,
        filesAdded: addedFiles,
        prUrl: updated.prUrl,
      },
    });

    const overlaps = await recomputeOverlapsForIntent(ctx, updated, now);
    // The assignment this work belongs to learns the same facts.
    await onIntentTouched(ctx, {
      tenant: updated.tenant,
      itemId: updated.workItemId,
      repo: updated.repo,
      actor: updated.actor,
      login: updated.login,
      files: addedFiles,
      branch: updated.branch,
      prUrl: updated.prUrl,
      now,
      claim: args.claim,
      seen: args.fromGithub,
    });
    return { intent: updated, overlaps: (await closed(ctx, tenant, args.login, updated.repo, now)) ? [] : overlaps };
  },
});

export const dropIntent = internalMutation({
  args: {
    actor: v.string(),
    login: v.string(),
    intentId: v.string(),
    tenant: v.optional(v.string()),
    now: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const now = args.now ?? Date.now();
    const tenant = args.tenant?.trim().toLowerCase() || undefined;
    await ensurePersonAndActor(ctx, {
      login: args.login,
      actor: args.actor,
      now,
      tenant,
    });

    const target = await ctx.db
      .query("intents")
      .withIndex("by_intentId", (q) => q.eq("intentId", args.intentId))
      .first();

    if (!target || (target.tenant ?? undefined) !== tenant || (await closed(ctx, tenant, args.login, target.repo, now))) {
      return null;
    }

    if (target.state !== "dropped") {
      await ctx.db.patch(target._id, {
        state: "dropped",
        touchedAt: now,
      });
      await deactivateOverlapsForIntent(ctx, target.intentId);
      await appendEvent(ctx, {
        at: now,
        actor: args.actor,
        type: "intent.dropped",
        tenant: target.tenant,
        payload: {
          intentId: target.intentId,
          repo: target.repo,
        },
      });
    }

    return (await ctx.db.get(target._id))!;
  },
});
