import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import {
  internalAction,
  internalMutation,
  internalQuery,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { appendEvent } from "./lib/dbHelpers";
import {
  buildCheckRun,
  signAppJwt,
  type CheckContext,
  type ParsedGithubEvent,
} from "./lib/github";
import { normalizeLogin, normalizeRepo } from "./lib/sanitize";

const CHECK_ACTIONS = new Set([
  "opened",
  "reopened",
  "synchronize",
  "ready_for_review",
]);
const PR_TOUCH_ACTIONS = new Set([...CHECK_ACTIONS, "edited"]);

export interface CheckRequest {
  installationId: number;
  owner: string;
  repo: string;
  number: number;
  headSha: string;
  branch: string;
  author: string;
  prUrl: string;
}

async function findLiveIntent(
  ctx: { db: QueryCtx["db"] },
  login: string,
  repo: string,
  branch: string,
  prUrl?: string,
  tenant?: string,
): Promise<Doc<"intents"> | null> {
  const wantLogin = normalizeLogin(login);
  const wantTenant = tenant?.trim().toLowerCase() || undefined;
  const out: Doc<"intents">[] = [];
  for (const state of ["live", "quiet"] as const) {
    const rows = await ctx.db
      .query("intents")
      .withIndex("by_repo_state", (q) => q.eq("repo", repo).eq("state", state))
      .collect();
    out.push(...rows);
  }
  const mine = out.filter(
    (i) =>
      i.login === wantLogin &&
      !(wantTenant && i.tenant && i.tenant !== wantTenant),
  );
  return (
    mine.find((i) => i.branch === branch) ??
    (prUrl ? mine.find((i) => i.prUrl === prUrl) : undefined) ??
    null
  );
}

async function upsertActivity(
  ctx: MutationCtx,
  args: {
    repo: string;
    branch: string;
    author: string;
    pr?: string;
    matchedIntentId?: string;
    ignored?: boolean;
    tenant?: string;
    now: number;
  },
): Promise<{ created: boolean }> {
  const tenant = args.tenant?.trim().toLowerCase() || undefined;
  const rows = await ctx.db
    .query("gh_activity")
    .withIndex("by_repo_branch", (q) =>
      q.eq("repo", args.repo).eq("branch", args.branch),
    )
    .collect();
  const existing = rows.find(
    (r) =>
      normalizeLogin(r.author) === normalizeLogin(args.author) &&
      (r.tenant ?? undefined) === tenant,
  );
  if (!existing) {
    await ctx.db.insert("gh_activity", {
      repo: args.repo,
      branch: args.branch,
      pr: args.pr,
      author: args.author,
      firstSeenAt: args.now,
      matchedIntentId: args.matchedIntentId,
      ignored: args.ignored,
      tenant,
    });
    return { created: true };
  }
  if (existing.ignored && args.ignored === false) {
    // Reopened PR or recreated branch: it is new activity again.
    await ctx.db.patch(existing._id, {
      pr: args.pr ?? existing.pr,
      matchedIntentId: args.matchedIntentId,
      ignored: false,
      firstSeenAt: args.now,
    });
    return { created: false };
  }
  await ctx.db.patch(existing._id, {
    pr: args.pr ?? existing.pr,
    matchedIntentId: args.matchedIntentId ?? existing.matchedIntentId,
    ignored: args.ignored ?? existing.ignored,
  });
  return { created: false };
}

/** A deleted branch is gone whoever deleted it: ignore every row for it. */
async function ignoreBranch(
  ctx: MutationCtx,
  repo: string,
  branch: string,
  tenant?: string,
) {
  const wantTenant = tenant?.trim().toLowerCase() || undefined;
  const rows = await ctx.db
    .query("gh_activity")
    .withIndex("by_repo_branch", (q) => q.eq("repo", repo).eq("branch", branch))
    .collect();
  for (const row of rows) {
    if (wantTenant && row.tenant && row.tenant !== wantTenant) continue;
    if (!row.ignored) await ctx.db.patch(row._id, { ignored: true });
  }
}

async function touchMatched(
  ctx: MutationCtx,
  intent: Doc<"intents">,
  files: string[],
  prUrl: string | undefined,
  now: number,
) {
  await ctx.runMutation(internal.intents.touchIntent, {
    actor: intent.actor,
    login: intent.login,
    intentId: intent.intentId,
    files,
    prUrl,
    tenant: intent.tenant,
    now,
  });
}

export const processEvent = internalMutation({
  args: { event: v.any(), now: v.optional(v.number()) },
  handler: async (
    ctx,
    args,
  ): Promise<{ handled: string; check?: CheckRequest }> => {
    const now = args.now ?? Date.now();
    const ev = args.event as ParsedGithubEvent;
    const repo = normalizeRepo(ev.repo);
    const tenant = ev.owner?.trim().toLowerCase() || undefined;
    const ghActor = `${normalizeLogin(ev.author)}/github`;

    if (ev.kind === "branch") {
      if (ev.isDefaultBranch) return { handled: "ignored_default_branch" };
      const intent = await findLiveIntent(
        ctx,
        ev.author,
        repo,
        ev.branch,
        undefined,
        tenant,
      );
      const { created } = await upsertActivity(ctx, {
        repo,
        branch: ev.branch,
        author: ev.author,
        matchedIntentId: intent?.intentId,
        ignored: false,
        tenant,
        now,
      });
      if (created) {
        await appendEvent(ctx, {
          at: now,
          actor: ghActor,
          type: "gh.branch",
          tenant,
          payload: { repo, branch: ev.branch, matchedIntentId: intent?.intentId },
        });
      }
      if (intent) await touchMatched(ctx, intent, [], undefined, now);
      return { handled: intent ? "branch_matched" : "branch_unmatched" };
    }

    if (ev.kind === "push") {
      if (ev.isDefaultBranch) return { handled: "ignored_default_branch" };
      if (ev.deleted) {
        await ignoreBranch(ctx, repo, ev.branch, tenant);
        return { handled: "branch_deleted" };
      }
      const intent = await findLiveIntent(
        ctx,
        ev.author,
        repo,
        ev.branch,
        undefined,
        tenant,
      );
      const { created } = await upsertActivity(ctx, {
        repo,
        branch: ev.branch,
        author: ev.author,
        matchedIntentId: intent?.intentId,
        ignored: false,
        tenant,
        now,
      });
      if (created) {
        await appendEvent(ctx, {
          at: now,
          actor: ghActor,
          type: "gh.branch",
          tenant,
          payload: { repo, branch: ev.branch, matchedIntentId: intent?.intentId },
        });
      }
      if (intent) {
        await touchMatched(ctx, intent, ev.files, undefined, now);
        return { handled: "push_matched" };
      }
      return { handled: "push_unmatched" };
    }

    // pull_request
    const pr = `#${ev.number}`;
    if (ev.action === "closed") {
      const intent = await findLiveIntent(
        ctx,
        ev.author,
        repo,
        ev.branch,
        ev.url,
        tenant,
      );
      await upsertActivity(ctx, {
        repo,
        branch: ev.branch,
        author: ev.author,
        pr,
        matchedIntentId: intent?.intentId,
        ignored: true,
        tenant,
        now,
      });
      if (!ev.merged) return { handled: "pr_closed_unmerged" };

      const landings = await ctx.db
        .query("landings")
        .withIndex("by_repo_landedAt", (q) => q.eq("repo", repo))
        .collect();
      if (landings.some((l) => l.prUrl === ev.url)) {
        return { handled: "pr_merged_already_landed" };
      }
      await ctx.runMutation(internal.landings.recordLanding, {
        actor: intent?.actor ?? ghActor,
        login: ev.author,
        repo,
        prUrl: ev.url,
        whatExists: ev.title,
        intentId: intent?.intentId,
        tenant: tenant ?? intent?.tenant,
        mergedSha: ev.mergeSha,
        files: intent?.files,
        auto: true,
        now,
      });
      await appendEvent(ctx, {
        at: now,
        actor: ghActor,
        type: "gh.pr",
        tenant,
        payload: { repo, pr, url: ev.url, action: "merged" },
      });
      return { handled: "pr_merged_landed" };
    }

    if (!PR_TOUCH_ACTIONS.has(ev.action)) return { handled: "ignored_action" };

    const intent = await findLiveIntent(
      ctx,
      ev.author,
      repo,
      ev.branch,
      ev.url,
      tenant,
    );
    const { created } = await upsertActivity(ctx, {
      repo,
      branch: ev.branch,
      author: ev.author,
      pr,
      matchedIntentId: intent?.intentId,
      ignored: false,
      tenant,
      now,
    });
    if (created || ev.action === "opened") {
      await appendEvent(ctx, {
        at: now,
        actor: ghActor,
        type: "gh.pr",
        tenant,
        payload: {
          repo,
          pr,
          url: ev.url,
          action: ev.action,
          matchedIntentId: intent?.intentId,
        },
      });
    }
    if (intent) await touchMatched(ctx, intent, [], ev.url, now);

    const check: CheckRequest | undefined =
      CHECK_ACTIONS.has(ev.action) && ev.installationId !== undefined
        ? {
            installationId: ev.installationId,
            owner: ev.owner,
            repo,
            number: ev.number,
            headSha: ev.headSha,
            branch: ev.branch,
            author: ev.author,
            prUrl: ev.url,
          }
        : undefined;
    return { handled: intent ? "pr_matched" : "pr_unmatched", check };
  },
});

/** Cron: late-posted intents adopt branches already seen on GitHub. */
export const rematchUnannounced = internalMutation({
  args: {},
  handler: async (ctx) => {
    const rows = await ctx.db
      .query("gh_activity")
      .withIndex("by_matchedIntentId", (q) => q.eq("matchedIntentId", undefined))
      .collect();
    let matched = 0;
    for (const row of rows) {
      if (row.ignored || !row.branch) continue;
      const intent = await findLiveIntent(
        ctx,
        row.author,
        row.repo,
        row.branch,
        undefined,
        row.tenant,
      );
      if (intent) {
        await ctx.db.patch(row._id, { matchedIntentId: intent.intentId });
        matched++;
      }
    }
    return { matched };
  },
});

export const getCheckContext = internalQuery({
  args: {
    repo: v.string(),
    branch: v.string(),
    author: v.string(),
    number: v.number(),
    prUrl: v.optional(v.string()),
    tenant: v.optional(v.string()),
  },
  handler: async (ctx, args): Promise<CheckContext> => {
    const intent = await findLiveIntent(
      ctx,
      args.author,
      args.repo,
      args.branch,
      args.prUrl,
      args.tenant,
    );
    const base: CheckContext = {
      repo: args.repo,
      prNumber: args.number,
      author: args.author,
      overlaps: [],
    };
    if (!intent) return base;

    const asA = await ctx.db
      .query("overlaps")
      .withIndex("by_a", (q) => q.eq("a", intent.intentId))
      .collect();
    const asB = await ctx.db
      .query("overlaps")
      .withIndex("by_b", (q) => q.eq("b", intent.intentId))
      .collect();
    const overlaps: CheckContext["overlaps"] = [];
    for (const row of [...asA, ...asB]) {
      if (!row.active) continue;
      const other = row.a === intent.intentId ? row.b : row.a;
      const otherIntent = await ctx.db
        .query("intents")
        .withIndex("by_intentId", (q) => q.eq("intentId", other))
        .first();
      if (otherIntent && (otherIntent.tenant ?? undefined) !== (intent.tenant ?? undefined)) {
        continue;
      }
      overlaps.push({
        otherIntentId: other,
        otherLogin: otherIntent?.login,
        reason: row.reason,
        detail: row.detail,
      });
    }
    return {
      ...base,
      intent: {
        intentId: intent.intentId,
        actor: intent.actor,
        what: intent.what,
      },
      overlaps,
    };
  },
});

/**
 * Posts the `lattice` check run. Needs LATTICE_GITHUB_APP_ID and
 * LATTICE_GITHUB_APP_PRIVATE_KEY in the Convex environment; without them it
 * does nothing. Never throws: the webhook must always be answered.
 */
export const postCheck = internalAction({
  args: {
    installationId: v.number(),
    owner: v.string(),
    repo: v.string(),
    number: v.number(),
    headSha: v.string(),
    branch: v.string(),
    author: v.string(),
    prUrl: v.string(),
  },
  handler: async (
    ctx,
    args,
  ): Promise<{ posted: boolean; reason?: string }> => {
    const appId = process.env.LATTICE_GITHUB_APP_ID?.trim();
    const pem = process.env.LATTICE_GITHUB_APP_PRIVATE_KEY?.replace(/\\n/g, "\n");
    if (!appId || !pem) return { posted: false, reason: "app_not_configured" };
    if (!args.owner) return { posted: false, reason: "missing_owner" };

    try {
      const context: CheckContext = await ctx.runQuery(
        internal.github.getCheckContext,
        {
          repo: args.repo,
          branch: args.branch,
          author: args.author,
          number: args.number,
          prUrl: args.prUrl,
          tenant: args.owner.trim().toLowerCase(),
        },
      );
      const body = buildCheckRun(args.headSha, context);

      const jwt = await signAppJwt(appId, pem, Date.now());
      const gh = {
        Accept: "application/vnd.github+json",
        "User-Agent": "lattice",
        "X-GitHub-Api-Version": "2022-11-28",
      };
      const tokenRes = await fetch(
        `https://api.github.com/app/installations/${args.installationId}/access_tokens`,
        { method: "POST", headers: { ...gh, Authorization: `Bearer ${jwt}` } },
      );
      if (!tokenRes.ok) return { posted: false, reason: "token_failed" };
      const tokenJson = (await tokenRes.json()) as { token?: string };
      if (!tokenJson.token) return { posted: false, reason: "token_failed" };

      const res = await fetch(
        `https://api.github.com/repos/${encodeURIComponent(args.owner)}/${encodeURIComponent(args.repo)}/check-runs`,
        {
          method: "POST",
          headers: {
            ...gh,
            Authorization: `Bearer ${tokenJson.token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(body),
        },
      );
      return res.ok
        ? { posted: true }
        : { posted: false, reason: `check_failed_${res.status}` };
    } catch {
      return { posted: false, reason: "error" };
    }
  },
});
