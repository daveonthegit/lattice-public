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
  readAppCredentials,
  signAppJwt,
  type CheckContext,
  type ParsedGithubEvent,
} from "./lib/github";
import { automationOn, finish, getItem, notify, prRef } from "./lib/coord";
import { coverageFor, onlyGaps, some, unshown } from "./lib/coverage";
import { isClosedState } from "./lib/projects";
import { normalizeLogin, normalizeRepo, sanitizeOneLine } from "./lib/sanitize";
import type { GithubSignal, PullRequestEvent } from "./lib/github";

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
    fromGithub: true,
    now,
  });
}

// ---------------------------------------------------------------------------
// What GitHub says about a pull request, and what that means for its assignment
// ---------------------------------------------------------------------------

/** The assignment a pull request belongs to: linked by address, by announced work, or by branch. */
async function itemForPr(
  ctx: MutationCtx,
  tenant: string,
  pr: { url: string; repo: string; branch: string },
  intent: Doc<"intents"> | null,
): Promise<Doc<"work_items"> | null> {
  if (intent?.workItemId) {
    const item = await getItem(ctx, tenant, intent.workItemId);
    if (item) return item;
  }
  const inRepo = await ctx.db
    .query("work_items")
    .withIndex("by_tenant_repo", (q) => q.eq("tenant", tenant).eq("repo", pr.repo))
    .collect();
  const open = inRepo.filter((i) => !isClosedState(i.state));
  return (
    inRepo.find((i) => i.linkedPrUrls.includes(pr.url)) ??
    open.find((i) => i.branch === pr.branch) ??
    null
  );
}

async function trackPr(
  ctx: MutationCtx,
  tenant: string,
  ev: PullRequestEvent,
  intent: Doc<"intents"> | null,
  now: number,
): Promise<void> {
  const repo = normalizeRepo(ev.repo);
  const state = ev.merged ? "merged" : ev.action === "closed" ? "closed" : "open";
  const row = await ctx.db
    .query("pull_requests")
    .withIndex("by_url", (q) => q.eq("tenant", tenant).eq("url", ev.url))
    .first();
  // Deliveries can arrive late or twice: a merge is never undone by an older event.
  if (row?.state === "merged" && state !== "merged") return;
  const item = await itemForPr(ctx, tenant, { ...ev, repo }, intent);
  const facts = {
    title: ev.title,
    branch: ev.branch,
    headSha: ev.headSha,
    state,
    itemId: item?.itemId ?? row?.itemId,
    updatedAt: now,
    ...(ev.base ? { base: ev.base } : {}), ...(ev.draft !== undefined ? { draft: ev.draft } : {}),
    ...(state === "merged" ? { mergedAt: row?.mergedAt ?? now, ...(ev.mergedBy ? { mergedBy: normalizeLogin(ev.mergedBy) } : {}) } : {}),
  } as const;
  if (row) await ctx.db.patch(row._id, facts);
  else {
    await ctx.db.insert("pull_requests", {
      tenant, repo, number: ev.number, url: ev.url, author: normalizeLogin(ev.author),
      reviews: [], checks: [], openedAt: now, ...facts,
    });
  }
  if (!item || isClosedState(item.state)) return;
  const c = { tenant, login: normalizeLogin(ev.author), actor: `${normalizeLogin(ev.author)}/github`, now };
  const linked = [...new Set([...item.linkedPrUrls, ev.url])];
  if (state === "open") {
    if (!item.linkedPrUrls.includes(ev.url) || item.state === "in_progress") {
      await ctx.db.patch(item._id, {
        linkedPrUrls: linked,
        ...(item.state === "in_progress" ? { state: "in_review" as const } : {}),
        ...(item.linkedPrUrls.includes(ev.url) ? {} : { progress: { text: `Opened ${prRef(ev.url)}`, by: c.actor, at: now } }),
        updatedAt: now,
      });
    }
    return;
  }
  if (state === "closed") {
    await ctx.db.patch(item._id, {
      ...(item.state === "in_review" ? { state: "in_progress" as const } : {}),
      progress: { text: `${prRef(ev.url)} was closed without merging`, by: c.actor, at: now },
      updatedAt: now,
    });
    await notify(ctx, c, item.ownerLogin, { kind: "pr_closed", itemId: item.itemId, evenSelf: true, text: `${prRef(ev.url)} was closed without merging. “${item.title}” is still open.` });
  }
}

/** After a merge: the assignment is done, unless it has another open pull request or a part nobody showed. */
async function finishMerged(ctx: MutationCtx, tenant: string, ev: PullRequestEvent, now: number): Promise<void> {
  const row = await ctx.db
    .query("pull_requests")
    .withIndex("by_url", (q) => q.eq("tenant", tenant).eq("url", ev.url))
    .first();
  const item = row?.itemId ? await getItem(ctx, tenant, row.itemId) : null;
  if (!item || !(await automationOn(ctx, tenant, "close"))) return;
  for (const url of item.linkedPrUrls) {
    const other = await ctx.db
      .query("pull_requests")
      .withIndex("by_url", (q) => q.eq("tenant", tenant).eq("url", url))
      .first();
    if (other?.state === "open") return;
  }
  if (!item.linkedPrUrls.includes(ev.url)) {
    await ctx.db.patch(item._id, { linkedPrUrls: [...item.linkedPrUrls, ev.url] });
  }
  const fresh = (await getItem(ctx, tenant, item.itemId))!;
  const covered = await coverageFor(ctx, fresh), known = row?.cleared?.sha === ev.headSha ? row.cleared : undefined;
  // Somebody who was told what nobody could check, and allowed it all the same, has decided about that too. The gap stays in sight.
  const accepted = known?.under === "person" && onlyGaps(covered);
  if (covered.unresolved.length && !accepted && !isClosedState(fresh.state)) {
    const what = unshown(covered) ? `${some(unshown(covered), covered.parts.length)} unresolved` : "the request is unresolved";
    const c = { tenant, login: normalizeLogin(ev.author), actor: `${normalizeLogin(ev.author)}/github`, now }, text = `${prRef(ev.url)} merged; ${what}`;
    if (fresh.progress?.text === text) return; // the same delivery again
    await ctx.db.patch(fresh._id, { ...(fresh.state === "in_review" ? { state: "in_progress" as const } : {}), progress: { text, by: c.actor, at: now }, updatedAt: now });
    await notify(ctx, c, fresh.ownerLogin, { kind: "unresolved", itemId: fresh.itemId, needsYou: true, evenSelf: true, text: `${prRef(ev.url)} merged, but “${sanitizeOneLine(fresh.title, 60)}” stays open: ${what}. See lattice item show ${fresh.itemId}, then item done with evidence.` });
    return;
  }
  await finish(ctx, { tenant, login: "lattice", actor: "lattice/auto", now }, fresh, { kind: "merged", ref: ev.url, ...(known ? { under: known.under, allowedBy: known.allowedBy } : {}) }, ev.title);
}

/** Reviews and check results, kept against the exact revision they are about. */
export const recordSignal = internalMutation({
  args: { signal: v.any(), now: v.optional(v.number()) },
  handler: async (ctx, args): Promise<{ handled: string }> => {
    const now = args.now ?? Date.now();
    const s = args.signal as GithubSignal;
    const tenant = s.owner.trim().toLowerCase();
    if (!tenant) return { handled: "ignored" };
    if (s.kind === "access") {
      await ctx.runMutation(internal.vaultSync.accessChanged, { tenant, repo: s.repo && normalizeRepo(s.repo), login: s.login });
      // Whoever left the organization loses the web session now, not at the next hourly round.
      if (s.login && !s.repo && readAppCredentials(process.env)) await ctx.scheduler.runAfter(0, internal.sessions.checkMembers, { login: s.login });
      return { handled: "access_checked" };
    }
    if (s.kind === "installed") {
      await ctx.runMutation(internal.vaultSync.onInstalled, { tenant });
      return { handled: "repositories_checked" };
    }
    const repo = normalizeRepo(s.repo);
    const rows = await ctx.db
      .query("pull_requests")
      .withIndex("by_repo", (q) => q.eq("tenant", tenant).eq("repo", repo))
      .collect();
    if (s.kind === "review") {
      const pr = rows.find((r) => r.url === s.url);
      if (!pr) return { handled: "review_unmatched" };
      const by = normalizeLogin(s.by);
      if (pr.reviews.some((r) => r.by === by && r.sha === s.sha && r.state === s.state)) return { handled: "review_known" };
      await ctx.db.patch(pr._id, { reviews: [...pr.reviews, { by, sha: s.sha, state: s.state, at: now }].slice(-60), updatedAt: now });
      const item = pr.itemId ? await getItem(ctx, tenant, pr.itemId) : null;
      if (item && by !== pr.author && s.state !== "commented") {
        await notify(ctx, { tenant, login: by, actor: `${by}/github`, now }, item.ownerLogin, {
          kind: "review", itemId: item.itemId, needsYou: s.state === "changes_requested",
          text: `${by} ${s.state === "approved" ? "approved" : "asked for changes on"} ${prRef(pr.url)}.`,
        });
      }
      return { handled: "review_recorded" };
    }
    const hit = rows.filter((r) => r.headSha === s.sha);
    for (const pr of hit) {
      await ctx.db.patch(pr._id, {
        checks: [...pr.checks.filter((k) => !(k.name === s.name && k.sha === s.sha)), { name: s.name, sha: s.sha, conclusion: s.conclusion, at: now }].slice(-60),
        updatedAt: now,
      });
    }
    return { handled: hit.length ? "check_recorded" : "check_unmatched" };
  },
});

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
      if (tenant) await trackPr(ctx, tenant, ev, intent, now);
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
        if (tenant) await finishMerged(ctx, tenant, ev, now);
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
        fromGithub: true,
        now,
      });
      await appendEvent(ctx, {
        at: now,
        actor: ghActor,
        type: "gh.pr",
        tenant,
        payload: { repo, pr, url: ev.url, action: "merged" },
      });
      if (tenant) await finishMerged(ctx, tenant, ev, now);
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
    if (tenant) await trackPr(ctx, tenant, ev, intent, now);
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
