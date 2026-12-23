import { v } from "convex/values";
import { internalQuery, type QueryCtx } from "./_generated/server";
import { DAY_MS, UNANNOUNCED_GRACE_MS } from "./lib/constants";
import { shutRepos } from "./lib/access";
import { handlingOf, held } from "./lib/asks";
import type { LookAsk, LookData, LookIntent } from "./lib/lookRenderer";
import { normalizeLogin, normalizeRepo } from "./lib/sanitize";
import { requireTenant } from "./lib/tenantScope";

export interface LookArgs {
  viewerActor: string;
  viewerLogin: string;
  tenant: string;
  repo?: string;
  all?: boolean;
  me?: boolean;
  now?: number;
  org?: string;
}

/** Builds the `look` data set strictly scoped to `args.tenant`. Shared by the CLI endpoint and the web UI. */
export async function buildLook(
  ctx: QueryCtx,
  args: LookArgs,
): Promise<LookData> {
  const now = args.now ?? Date.now();
  const viewerLogin = normalizeLogin(args.viewerLogin);
  const tenant = requireTenant(args.tenant);
  const repoFilter = args.repo ? normalizeRepo(args.repo) : undefined;
  const org = args.org || tenant;

  const liveIntents = await ctx.db
    .query("intents")
    .withIndex("by_tenant_state", (q) =>
      q.eq("tenant", tenant).eq("state", "live"),
    )
    .collect();
  const quietIntents = await ctx.db
    .query("intents")
    .withIndex("by_tenant_state", (q) =>
      q.eq("tenant", tenant).eq("state", "quiet"),
    )
    .collect();
  const shut = await shutRepos(ctx, { tenant, login: viewerLogin, now });
  const allActiveIntents = [...liveIntents, ...quietIntents].filter((i) => !shut.has(i.repo));
  const activeIntentIds = new Set(allActiveIntents.map((i) => i.intentId));

  // Active overlaps map: only include overlaps where both intents belong to this tenant.
  const activeOverlaps = (
    await ctx.db
      .query("overlaps")
      .withIndex("by_active", (q) => q.eq("active", true))
      .collect()
  ).filter((ov) => activeIntentIds.has(ov.a) && activeIntentIds.has(ov.b));

  const overlapsByIntent = new Map<
    string,
    Array<{
      otherIntentId: string;
      reason: "file" | "branch" | "pr" | "area";
      detail: string;
    }>
  >();
  const uniqueOverlapPairs = new Set<string>();

  for (const ov of activeOverlaps) {
    uniqueOverlapPairs.add(`${ov.a}::${ov.b}`);
    const listA = overlapsByIntent.get(ov.a) ?? [];
    listA.push({
      otherIntentId: ov.b,
      reason: ov.reason,
      detail: ov.detail,
    });
    overlapsByIntent.set(ov.a, listA);

    const listB = overlapsByIntent.get(ov.b) ?? [];
    listB.push({
      otherIntentId: ov.a,
      reason: ov.reason,
      detail: ov.detail,
    });
    overlapsByIntent.set(ov.b, listB);
  }

  // Filter intents according to --me / --all / --repo
  let filteredIntents = allActiveIntents;
  if (args.me) {
    filteredIntents = allActiveIntents.filter((i) => i.login === viewerLogin);
  } else if (!args.all && repoFilter) {
    // Current repo in full, plus one-line-per-person summary from other repos
    const inRepo = allActiveIntents.filter((i) => i.repo === repoFilter);
    const seenLogins = new Set(inRepo.map((i) => i.login));
    const others = allActiveIntents
      .filter((i) => i.repo !== repoFilter)
      .sort((a, b) => b.touchedAt - a.touchedAt);
    const summaryPerPerson = [];
    for (const item of others) {
      if (!seenLogins.has(item.login)) {
        seenLogins.add(item.login);
        summaryPerPerson.push(item);
      }
    }
    filteredIntents = [...inRepo, ...summaryPerPerson];
  }

  const intents: LookIntent[] = filteredIntents.map((i) => ({
    intentId: i.intentId,
    actor: i.actor,
    login: i.login,
    repo: i.repo,
    what: i.what,
    size: i.size,
    state: i.state,
    branch: i.branch,
    areas: i.areas,
    files: i.files,
    createdAt: i.createdAt,
    touchedAt: i.touchedAt,
    overlaps: overlapsByIntent.get(i.intentId) ?? [],
  }));

  // Landed today (last 24 hours), strictly within tenant
  const since = now - DAY_MS;
  const recentLandings = (
    await ctx.db
      .query("landings")
      .withIndex("by_tenant_landedAt", (q) =>
        q.eq("tenant", tenant).gte("landedAt", since),
      )
      .order("desc")
      .collect()
  ).filter((l) => !shut.has(l.repo));

  const filteredLandings = args.me
    ? recentLandings.filter((l) => l.login === viewerLogin)
    : !args.all && repoFilter
      ? recentLandings.filter((l) => l.repo === repoFilter)
      : recentLandings;

  const landedToday = filteredLandings.map((l) => ({
    landingId: l.landingId,
    actor: l.actor,
    login: l.login,
    repo: l.repo,
    prUrl: l.prUrl,
    whatExists: l.whatExists,
    auto: l.auto,
    landedAt: l.landedAt,
  }));

  // Unannounced gh_activity past 15-minute grace, strictly within tenant
  const ghRows = await ctx.db
    .query("gh_activity")
    .withIndex("by_tenant", (q) => q.eq("tenant", tenant))
    .collect();

  const unannounced = ghRows
    .filter((row) => {
      if (row.matchedIntentId !== undefined) return false;
      if (row.ignored || shut.has(row.repo)) return false;
      if (now - row.firstSeenAt < UNANNOUNCED_GRACE_MS) return false;
      if (args.me && normalizeLogin(row.author) !== viewerLogin) return false;
      if (!args.all && repoFilter && row.repo !== repoFilter) return false;
      return true;
    })
    .sort((a, b) => a.firstSeenAt - b.firstSeenAt)
    .map((row) => ({
      repo: row.repo,
      branch: row.branch,
      pr: row.pr,
      author: row.author,
      firstSeenAt: row.firstSeenAt,
    }));

  // Asks for viewer strictly within tenant: open asks addressed to viewer or @all, plus countered asks from viewer
  const openToMe = await ctx.db
    .query("asks")
    .withIndex("by_tenant_to_state", (q) =>
      q.eq("tenant", tenant).eq("to", viewerLogin).eq("state", "open"),
    )
    .collect();
  const openToAll = await ctx.db
    .query("asks")
    .withIndex("by_tenant_to_state", (q) =>
      q.eq("tenant", tenant).eq("to", "@all").eq("state", "open"),
    )
    .collect();
  const counteredFromMe = await ctx.db
    .query("asks")
    .withIndex("by_tenant_fromLogin_state", (q) =>
      q.eq("tenant", tenant).eq("fromLogin", viewerLogin).eq("state", "counter"),
    )
    .collect();

  const askMap = new Map<string, LookAsk>();
  for (const a of [...openToMe, ...openToAll, ...counteredFromMe]) {
    askMap.set(a.askId, {
      askId: a.askId,
      fromActor: a.fromActor,
      fromLogin: a.fromLogin,
      to: a.to,
      text: a.text,
      state: a.state,
      counterText: a.counterText,
      repliedBy: a.repliedBy,
      ref: a.ref,
      createdAt: a.createdAt,
      ...(a.state === "open" && held(handlingOf(a), now) ? { held: true } : {}),
    });
  }
  const asksForYou = [...askMap.values()].sort(
    (a, b) => a.createdAt - b.createdAt,
  );

  return {
    org,
    now,
    viewerActor: args.viewerActor,
    viewerLogin,
    repoFilter,
    liveCount: allActiveIntents.filter((i) => i.state === "live").length,
    landedTodayCount: recentLandings.length,
    overlapCount: uniqueOverlapPairs.size,
    asksForYouCount: asksForYou.length,
    intents,
    landedToday,
    unannounced,
    asksForYou,
  };
}

export const getLook = internalQuery({
  args: {
    viewerActor: v.string(),
    viewerLogin: v.string(),
    tenant: v.string(),
    repo: v.optional(v.string()),
    all: v.optional(v.boolean()),
    me: v.optional(v.boolean()),
    now: v.optional(v.number()),
    org: v.optional(v.string()),
  },
  handler: async (ctx, args): Promise<LookData> => buildLook(ctx, args),
});
