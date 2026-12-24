// Public queries and mutations for the web UI. Every call carries the web
// session secret; nothing here is reachable without a live session, and a
// session only exists for a verified org member (see webAuth.completeSignIn).
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import {
  mutation,
  query,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { shutRepos } from "./lib/access";
import { DAY_MS, MAX_ASK_LENGTH, UNANNOUNCED_GRACE_MS } from "./lib/constants";
import { appendEvent } from "./lib/dbHelpers";
import { knownRepos } from "./lib/ops/team";
import { renderLookText } from "./lib/lookRenderer";
import { getPageCore, listCore, searchCore, sourceUrl } from "./knowledge";
import { buildLook } from "./look";
import {
  normalizeLogin,
  normalizeRepo,
  parseActor,
  sanitizeOneLine,
} from "./lib/sanitize";
import { remember } from "./lib/remember";
import { resolveSession, type SessionState } from "./lib/session";
import {
  loadTenantActorsForLogin,
  loadTenantMembership,
} from "./lib/tenantScope";
import {
  changeItemCore,
  claimItemCore,
  createItemCore,
  exportProjectCore,
  handoffItemCore,
  listItemsCore,
  listProjectsCore,
  onboardingCore,
  participationCore,
  releaseItemCore,
  showProjectCore,
  syncProjectCore,
  updateVisionCore,
  upsertMilestoneCore,
  upsertProjectCore,
  type SyncPayloadInput,
} from "./projects";
import {
  intentSizeValidator,
  milestoneStatusValidator,
  projectStatusValidator,
  projectVisionValidator,
  workItemStateValidator,
} from "./schema";

type Viewer = Extract<SessionState, { state: "ok" }>;

function orgFor(tenant?: string): string {
  if (tenant) {
    const envGithubOrg = process.env.LATTICE_GITHUB_ORG?.trim().toLowerCase();
    const envOrgName = process.env.LATTICE_ORG_NAME?.trim();
    if (envOrgName && (!envGithubOrg || envGithubOrg === tenant)) {
      return envOrgName;
    }
    return tenant;
  }
  return process.env.LATTICE_ORG_NAME || process.env.LATTICE_GITHUB_ORG || "lattice";
}

// ---------------------------------------------------------------------------
// View shapes
// ---------------------------------------------------------------------------

export interface OverlapView {
  key: string;
  otherIntentId: string;
  otherLogin: string;
  otherAgent: string;
  otherWhat: string;
  reason: "file" | "branch" | "pr" | "area";
  detail: string;
  firstSeenAt: number;
  acked: boolean;
}

export interface IntentView {
  intentId: string;
  actor: string;
  agent: string;
  login: string;
  repo: string;
  what: string;
  size: "S" | "M" | "L";
  state: Doc<"intents">["state"];
  branch?: string;
  areas: string[];
  files: string[];
  prUrl?: string;
  source: Doc<"intents">["source"];
  task?: string;
  createdAt: number;
  touchedAt: number;
  quietAt: number;
  expiresAt: number;
  overlaps: OverlapView[];
}

export interface LandingView {
  landingId: string;
  actor: string;
  agent: string;
  login: string;
  repo: string;
  prUrl: string;
  prRef: string; // "repo#58" when the URL is a PR, else the repo
  whatExists: string;
  auto: boolean;
  intentId?: string;
  files: string[];
  landedAt: number;
}

export interface AskView {
  askId: string;
  fromActor: string;
  fromLogin: string;
  fromAgent: string;
  to: string;
  text: string;
  ref?: string;
  state: Doc<"asks">["state"];
  replyText?: string;
  counterText?: string;
  repliedBy?: string;
  createdAt: number;
  updatedAt: number;
  /** What the viewer can do with it right now. */
  viewerCan: "answer" | "settle" | "withdraw" | "none";
}

export interface UnannouncedView {
  id: string;
  repo: string;
  branch?: string;
  pr?: string;
  author: string;
  firstSeenAt: number;
  /** The person this belongs to (bots and second accounts resolved by alias). */
  owner: string;
  /** The viewer's own branch: they can post an intent for it. */
  mine: boolean;
}

function prRefOf(repo: string, prUrl: string): string {
  const m = /\/pull\/(\d+)/.exec(prUrl);
  return m ? `${repo}#${m[1]}` : repo;
}

function toLandingView(l: Doc<"landings">): LandingView {
  return {
    landingId: l.landingId,
    actor: l.actor,
    agent: parseActor(l.actor).agent,
    login: l.login,
    repo: l.repo,
    prUrl: l.prUrl,
    prRef: prRefOf(l.repo, l.prUrl),
    whatExists: l.whatExists,
    auto: l.auto,
    intentId: l.intentId,
    files: l.files,
    landedAt: l.landedAt,
  };
}

function viewerCanAct(ask: Doc<"asks">, login: string): AskView["viewerCan"] {
  if (ask.state === "open") {
    if (ask.fromLogin === login) return "withdraw";
    if (ask.to === login || ask.to === "@all") return "answer";
    return "none";
  }
  if (ask.state === "counter" && ask.fromLogin === login) return "settle";
  return "none";
}

function toAskView(a: Doc<"asks">, login: string): AskView {
  return {
    askId: a.askId,
    fromActor: a.fromActor,
    fromLogin: a.fromLogin,
    fromAgent: parseActor(a.fromActor).agent,
    to: a.to,
    text: a.text,
    ref: a.ref,
    state: a.state,
    replyText: a.replyText,
    counterText: a.counterText,
    repliedBy: a.repliedBy,
    createdAt: a.createdAt,
    updatedAt: a.updatedAt,
    viewerCan: viewerCanAct(a, login),
  };
}

/** Asks the viewer may see within their tenant: addressed to them, to @all, or sent by them. */
async function visibleAsks(
  ctx: QueryCtx,
  tenant: string,
  login: string,
): Promise<Doc<"asks">[]> {
  const out = new Map<string, Doc<"asks">>();
  for (const state of ["open", "counter"] as const) {
    for (const a of await ctx.db
      .query("asks")
      .withIndex("by_tenant_state", (q) =>
        q.eq("tenant", tenant).eq("state", state),
      )
      .collect()) {
      if (a.to === login || a.to === "@all" || a.fromLogin === login) {
        out.set(a.askId, a);
      }
    }
  }
  return [...out.values()].sort((a, b) => b.createdAt - a.createdAt);
}

// ---------------------------------------------------------------------------
// World loader: active intents and overlaps, shared by several screens
// ---------------------------------------------------------------------------

/** Whether something about a repository may be shown to this person now. */
async function openTo(ctx: QueryCtx, tenant: string, login: string) {
  const shut = await shutRepos(ctx, { tenant, login });
  return (r: { repo: string }) => !shut.has(r.repo);
}

/** Work announced in a repository that is closed to the viewer is left out, like its assignments. */
async function loadActiveIntents(
  ctx: QueryCtx,
  tenant: string,
  login: string,
): Promise<Doc<"intents">[]> {
  const live = await ctx.db
    .query("intents")
    .withIndex("by_tenant_state", (q) =>
      q.eq("tenant", tenant).eq("state", "live"),
    )
    .collect();
  const quiet = await ctx.db
    .query("intents")
    .withIndex("by_tenant_state", (q) =>
      q.eq("tenant", tenant).eq("state", "quiet"),
    )
    .collect();
  return [...live, ...quiet].filter(await openTo(ctx, tenant, login));
}

function buildIntentViews(
  intents: Doc<"intents">[],
  overlaps: Doc<"overlaps">[],
  byId: Map<string, Doc<"intents">>,
): IntentView[] {
  const perIntent = new Map<string, OverlapView[]>();
  for (const ov of overlaps) {
    for (const [self, other] of [
      [ov.a, ov.b],
      [ov.b, ov.a],
    ] as const) {
      const o = byId.get(other);
      const list = perIntent.get(self) ?? [];
      list.push({
        key: ov.overlapKey,
        otherIntentId: other,
        otherLogin: o?.login ?? "",
        otherAgent: o ? parseActor(o.actor).agent : "",
        otherWhat: o?.what ?? "",
        reason: ov.reason,
        detail: ov.detail,
        firstSeenAt: ov.firstSeenAt,
        acked: ov.ackedAt !== undefined,
      });
      perIntent.set(self, list);
    }
  }
  return intents.map((i) => ({
    intentId: i.intentId,
    actor: i.actor,
    agent: parseActor(i.actor).agent,
    login: i.login,
    repo: i.repo,
    what: i.what,
    size: i.size,
    state: i.state,
    branch: i.branch,
    areas: i.areas,
    files: i.files,
    prUrl: i.prUrl,
    source: i.source,
    task: i.task,
    createdAt: i.createdAt,
    touchedAt: i.touchedAt,
    quietAt: i.quietAt,
    expiresAt: i.expiresAt,
    overlaps: perIntent.get(i.intentId) ?? [],
  }));
}

async function loadIntentViews(
  ctx: QueryCtx,
  tenant: string,
  login: string,
): Promise<IntentView[]> {
  const intents = await loadActiveIntents(ctx, tenant, login);
  const overlaps = await ctx.db
    .query("overlaps")
    .withIndex("by_active", (q) => q.eq("active", true))
    .collect();
  const byId = new Map(intents.map((i) => [i.intentId, i]));
  // An overlap only counts while both sides are still active intents in this tenant.
  const live = overlaps.filter((o) => byId.has(o.a) && byId.has(o.b));
  return buildIntentViews(intents, live, byId);
}

async function unannouncedRows(
  ctx: QueryCtx,
  tenant: string,
  now: number,
  viewerLogin: string,
  aliases?: Map<string, string>,
): Promise<UnannouncedView[]> {
  const al =
    aliases ??
    (await loadTenantMembership(ctx, tenant, { viewerLogin, now })).aliases;
  const rows = await ctx.db
    .query("gh_activity")
    .withIndex("by_tenant", (q) => q.eq("tenant", tenant))
    .collect();
  const open = await openTo(ctx, tenant, viewerLogin);
  return rows
    .filter(
      (r) =>
        open(r) &&
        r.matchedIntentId === undefined &&
        !r.ignored &&
        now - r.firstSeenAt >= UNANNOUNCED_GRACE_MS,
    )
    .sort((a, b) => a.firstSeenAt - b.firstSeenAt)
    .map((r) => ({
      id: r._id,
      repo: r.repo,
      branch: r.branch,
      pr: r.pr,
      author: r.author,
      firstSeenAt: r.firstSeenAt,
      owner: al.get(normalizeLogin(r.author)) ?? normalizeLogin(r.author),
      mine: (al.get(normalizeLogin(r.author)) ?? normalizeLogin(r.author)) === viewerLogin,
    }));
}

type MutationResult<T> =
  | ({ ok: true } & T)
  | { ok: false; error: string };

const NOT_SIGNED_IN = { ok: false as const, error: "unauthorized" as const };

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

export const session = query({
  args: { session: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const s = await resolveSession(ctx, args.session);
    return { ...s, org: s.state === "ok" ? orgFor(s.tenant) : orgFor() };
  },
});

/** Sidebar: counts, people and repos, strictly scoped to the viewer's authenticated org. */
export const shell = query({
  args: { session: v.string() },
  handler: async (base, args) => {
    const ctx = remember(base);
    const s = await resolveSession(ctx, args.session);
    if (s.state !== "ok") return NOT_SIGNED_IN;
    const tenant = s.tenant;
    const now = Date.now();
    const intents = await loadActiveIntents(ctx, tenant, s.login);
    const live = intents.filter((i) => i.state === "live");
    const asks = await visibleAsks(ctx, tenant, s.login);
    const forYou = asks.filter(
      (a) =>
        (a.state === "open" &&
          a.fromLogin !== s.login &&
          (a.to === s.login || a.to === "@all")) ||
        (a.state === "counter" && a.fromLogin === s.login),
    );
    const membership = await loadTenantMembership(ctx, tenant, {
      viewerLogin: s.login,
      now,
    });
    const unannounced = await unannouncedRows(
      ctx,
      tenant,
      now,
      s.login,
      membership.aliases,
    );
    const liveByLogin = new Map<string, number>();
    for (const i of live) {
      liveByLogin.set(i.login, (liveByLogin.get(i.login) ?? 0) + 1);
    }
    const projectsData = await listProjectsCore(ctx, { tenant, viewerLogin: s.login });
    // The same list as `repo.list`, so the sidebar never counts other repositories than the page does.
    const repos = await knownRepos(ctx, { tenant, login: s.login, actor: `${s.login}/web`, person: true, now });
    const activeProjects = projectsData.projects.filter(
      (p) => p.status === "active" || p.status === "paused",
    );

    return {
      ok: true as const,
      org: orgFor(tenant),
      viewer: { login: s.login, name: s.name, expiresAt: s.expiresAt },
      liveCount: live.length,
      asksForYou: forYou.length,
      unannounced: unannounced.length,
      projectCount: activeProjects.length,
      projects: activeProjects.map((p) => ({
        projectId: p.projectId,
        name: p.name,
        status: p.status,
        repos: p.repos,
        open: p.counts.total - p.counts.done - p.counts.dropped,
        blocked: p.counts.blocked,
      })),
      people: [...membership.authorizedLogins]
        .map((login) => ({
          login,
          name: membership.nameOf.get(login) ?? login,
          live: liveByLogin.get(login) ?? 0,
          isYou: login === s.login,
        }))
        .sort(
          (a, b) =>
            Number(b.isYou) - Number(a.isYou) ||
            b.live - a.live ||
            a.login.localeCompare(b.login),
        ),
      repos: repos
        .map((r) => ({ name: r.repo, live: r.live }))
        .sort((a, b) => b.live - a.live || a.name.localeCompare(b.name)),
    };
  },
});

/** The first screen: who is doing what, per person, strictly scoped to the viewer's org. */
export const now = query({
  args: { session: v.string() },
  handler: async (base, args) => {
    const ctx = remember(base);
    const s = await resolveSession(ctx, args.session);
    if (s.state !== "ok") return NOT_SIGNED_IN;
    const tenant = s.tenant;
    const at = Date.now();
    const open = await openTo(ctx, tenant, s.login);

    const intents = await loadIntentViews(ctx, tenant, s.login);
    const landings = (
      await ctx.db
        .query("landings")
        .withIndex("by_tenant_landedAt", (q) =>
          q.eq("tenant", tenant).gte("landedAt", at - DAY_MS),
        )
        .order("desc")
        .collect()
    )
      .filter(open)
      .map(toLandingView);
    const membership = await loadTenantMembership(ctx, tenant, {
      viewerLogin: s.login,
      now: at,
    });
    const ownerOf = membership.ownerOf;
    const unannounced = await unannouncedRows(
      ctx,
      tenant,
      at,
      s.login,
      membership.aliases,
    );
    const asks = await visibleAsks(ctx, tenant, s.login);

    // Landings by other people in the repo since an intent began: "pull it in".
    const recentAll = await ctx.db
      .query("landings")
      .withIndex("by_tenant_landedAt", (q) =>
        q.eq("tenant", tenant).gte("landedAt", at - 7 * DAY_MS),
      )
      .collect();
    const pulls: Record<string, LandingView> = {};
    for (const i of intents.filter((x) => x.login === s.login)) {
      const hit = recentAll
        .filter(
          (l) =>
            open(l) &&
            l.repo === i.repo && l.login !== s.login && l.landedAt >= i.createdAt,
        )
        .sort((a, b) => b.landedAt - a.landedAt)[0];
      if (hit) pulls[i.intentId] = toLandingView(hit);
    }

    const logins = new Set<string>([
      ...membership.authorizedLogins,
      ...intents.map((i) => i.login),
      ...landings.map((l) => l.login),
      ...unannounced.map((u) => ownerOf(u.author)),
    ]);
    const nameOf = new Map(membership.nameOf);
    for (const login of logins) {
      if (!nameOf.has(login)) {
        const p = await ctx.db
          .query("people")
          .withIndex("by_login", (q) => q.eq("login", login))
          .first();
        if (p) nameOf.set(login, p.name);
      }
    }

    const rows = await Promise.all(
      [...logins].map(async (login) => {
        const mine = intents.filter((i) => i.login === login);
        const scopedActors = await loadTenantActorsForLogin(ctx, tenant, login);
        const agents = new Map<
          string,
          { agent: string; running: boolean; lastSeenAt: number }
        >();
        for (const a of scopedActors) {
          agents.set(a.agent, {
            agent: a.agent,
            running: false,
            lastSeenAt: a.lastSeenAt,
          });
        }
        for (const i of mine.filter((x) => x.state === "live")) {
          const a = agents.get(i.agent);
          if (a) a.running = true;
          else
            agents.set(i.agent, {
              agent: i.agent,
              running: true,
              lastSeenAt: i.touchedAt,
            });
        }
        return {
          login,
          name: nameOf.get(login) ?? login,
          isYou: login === s.login,
          agents: [...agents.values()].sort(
            (a, b) =>
              Number(b.running) - Number(a.running) ||
              a.agent.localeCompare(b.agent),
          ),
          live: mine
            .filter((i) => i.state === "live")
            .sort((a, b) => b.touchedAt - a.touchedAt),
          quiet: mine
            .filter((i) => i.state === "quiet")
            .sort((a, b) => b.touchedAt - a.touchedAt),
          landed: landings.filter((l) => l.login === login),
          unannounced: unannounced.filter((u) => ownerOf(u.author) === login),
        };
      }),
    );
    const active = rows
      .filter(
        (r) =>
          r.live.length + r.quiet.length + r.landed.length + r.unannounced.length > 0,
      )
      .sort(
        (a, b) =>
          Number(b.isYou) - Number(a.isYou) ||
          b.live.length - a.live.length ||
          a.login.localeCompare(b.login),
      );

    const overlapPairs = new Set<string>();
    for (const i of intents) {
      for (const o of i.overlaps) {
        overlapPairs.add([i.intentId, o.otherIntentId].sort().join("::"));
      }
    }
    const forYou = asks.filter(
      (a) =>
        (a.state === "open" &&
          a.fromLogin !== s.login &&
          (a.to === s.login || a.to === "@all")) ||
        (a.state === "counter" && a.fromLogin === s.login),
    );
    const waiting = asks.filter(
      (a) =>
        (a.state === "open" && a.fromLogin === s.login) ||
        (a.state === "counter" && a.fromLogin !== s.login),
    );
    const events = await ctx.db
      .query("events")
      .withIndex("by_tenant_at", (q) => q.eq("tenant", tenant))
      .order("desc")
      .first();

    return {
      ok: true as const,
      org: orgFor(tenant),
      at,
      viewer: s.login,
      lastEventAt: events?.at ?? null,
      counts: {
        live: intents.filter((i) => i.state === "live").length,
        quiet: intents.filter((i) => i.state === "quiet").length,
        landed: landings.length,
        overlaps: overlapPairs.size,
        asksForYou: forYou.length,
        unannounced: unannounced.length,
      },
      people: active,
      pulls,
      asksForYou: forYou.map((a) => toAskView(a, s.login)),
      asksWaiting: waiting.map((a) => toAskView(a, s.login)),
      empty: intents.length === 0 && landings.length === 0,
    };
  },
});

export const intent = query({
  args: { session: v.string(), intentId: v.string() },
  handler: async (ctx, args) => {
    const s = await resolveSession(ctx, args.session);
    if (s.state !== "ok") return NOT_SIGNED_IN;
    const tenant = s.tenant;
    const row = await ctx.db
      .query("intents")
      .withIndex("by_intentId", (q) => q.eq("intentId", args.intentId))
      .first();
    const open = await openTo(ctx, tenant, s.login);
    if (!row || row.tenant !== tenant || !open(row)) {
      return { ok: false as const, error: "not_found" as const };
    }

    const all = await loadActiveIntents(ctx, tenant, s.login);
    const byId = new Map(all.map((i) => [i.intentId, i]));
    byId.set(row.intentId, row);
    const rawOvRows = [
      ...(await ctx.db
        .query("overlaps")
        .withIndex("by_a", (q) => q.eq("a", row.intentId))
        .collect()),
      ...(await ctx.db
        .query("overlaps")
        .withIndex("by_b", (q) => q.eq("b", row.intentId))
        .collect()),
    ].filter((o) => o.active);
    // Other sides may no longer be active; fetch any missing within the same tenant.
    for (const o of rawOvRows) {
      for (const id of [o.a, o.b]) {
        if (!byId.has(id)) {
          const other = await ctx.db
            .query("intents")
            .withIndex("by_intentId", (q) => q.eq("intentId", id))
            .first();
          if (other && other.tenant === tenant && open(other)) byId.set(id, other);
        }
      }
    }
    const ovRows = rawOvRows.filter((o) => byId.has(o.a) && byId.has(o.b));
    const [view] = buildIntentViews([row], ovRows, byId);

    const others = (
      await ctx.db
        .query("landings")
        .withIndex("by_tenant_landedAt", (q) =>
          q.eq("tenant", tenant).gte("landedAt", row.createdAt),
        )
        .order("desc")
        .collect()
    ).filter((l) => l.repo === row.repo);
    const landedSince = others
      .filter((l) => l.login !== row.login && l.intentId !== row.intentId)
      .map(toLandingView);
    const ownLanding = others.find((l) => l.intentId === row.intentId);

    // History from the append-only log: events by this actor in this tenant that name the
    // intent, plus overlap events in this tenant that name it on either side.
    const recent = (
      await ctx.db
        .query("events")
        .withIndex("by_actor_at", (q) => q.eq("actor", row.actor))
        .order("desc")
        .take(300)
    ).filter((e) => e.tenant === tenant);
    const overlapEvents: Doc<"events">[] = [];
    for (const o of ovRows) {
      const other = byId.get(o.a === row.intentId ? o.b : o.a);
      if (!other) continue;
      for (const e of await ctx.db
        .query("events")
        .withIndex("by_actor_at", (q) => q.eq("actor", other.actor))
        .order("desc")
        .take(100)) {
        if (e.type === "overlap.seen" && e.tenant === tenant) {
          overlapEvents.push(e);
        }
      }
    }
    const history: Array<{ at: number; kind: string; text: string }> = [];
    for (const e of [...recent, ...overlapEvents]) {
      let p: Record<string, unknown> = {};
      try {
        p = JSON.parse(e.payloadJson) as Record<string, unknown>;
      } catch {
        continue;
      }
      if (e.type === "overlap.seen") {
        if (p.a !== row.intentId && p.b !== row.intentId) continue;
        const other = p.a === row.intentId ? p.b : p.a;
        history.push({
          at: e.at,
          kind: "overlap",
          text: `Overlap seen with ${String(other)} on ${String(p.detail)}`,
        });
        continue;
      }
      if (p.intentId !== row.intentId) continue;
      if (e.type === "intent.posted") {
        history.push({
          at: e.at,
          kind: "posted",
          text: `Posted by ${parseActor(e.actor).agent}${row.task ? ` · task ${row.task}` : ""}`,
        });
      } else if (e.type === "intent.touched") {
        history.push({ at: e.at, kind: "touched", text: "Touched" });
      } else if (e.type === "intent.dropped") {
        history.push({ at: e.at, kind: "dropped", text: "Dropped" });
      } else if (e.type === "intent.quieted") {
        history.push({ at: e.at, kind: "quiet", text: "Went quiet" });
      } else if (e.type === "intent.expired") {
        history.push({ at: e.at, kind: "expired", text: "Expired" });
      } else if (e.type === "landing") {
        history.push({ at: e.at, kind: "landed", text: "Landed" });
      }
    }
    history.sort((a, b) => a.at - b.at);

    return {
      ok: true as const,
      org: orgFor(tenant),
      at: Date.now(),
      viewer: s.login,
      intent: view!,
      landedSince: landedSince.slice(0, 5),
      landing: ownLanding ? toLandingView(ownLanding) : null,
      history,
    };
  },
});

export const person = query({
  args: { session: v.string(), login: v.string() },
  handler: async (base, args) => {
    const ctx = remember(base);
    const s = await resolveSession(ctx, args.session);
    if (s.state !== "ok") return NOT_SIGNED_IN;
    const tenant = s.tenant;
    const login = normalizeLogin(args.login);
    const at = Date.now();
    const membership = await loadTenantMembership(ctx, tenant, {
      viewerLogin: s.login,
      now: at,
    });
    if (!membership.authorizedLogins.has(login)) {
      return { ok: false as const, error: "not_found" as const };
    }
    const p = membership.peopleByLogin.get(login);
    if (!p) return { ok: false as const, error: "not_found" as const };

    const intents = (await loadIntentViews(ctx, tenant, s.login)).filter(
      (i) => i.login === login,
    );
    const actors = await loadTenantActorsForLogin(ctx, tenant, login);
    const landings = (
      await ctx.db
        .query("landings")
        .withIndex("by_tenant_landedAt", (q) =>
          q.eq("tenant", tenant).gte("landedAt", at - 7 * DAY_MS),
        )
        .order("desc")
        .collect()
    )
      .filter(await openTo(ctx, tenant, s.login))
      .filter((l) => l.login === login)
      .map(toLandingView);

    const agents = new Map<
      string,
      { agent: string; running: boolean; lastSeenAt: number; live: number; quiet: number }
    >();
    for (const a of actors) {
      agents.set(a.agent, {
        agent: a.agent,
        running: false,
        lastSeenAt: a.lastSeenAt,
        live: 0,
        quiet: 0,
      });
    }
    for (const i of intents) {
      const a = agents.get(i.agent) ?? {
        agent: i.agent,
        running: false,
        lastSeenAt: i.touchedAt,
        live: 0,
        quiet: 0,
      };
      if (i.state === "live") {
        a.live += 1;
        a.running = true;
      } else a.quiet += 1;
      a.lastSeenAt = Math.max(a.lastSeenAt, i.touchedAt);
      agents.set(i.agent, a);
    }
    const repos = new Set<string>([
      ...intents.map((i) => i.repo),
      ...landings.map((l) => l.repo),
    ]);
    return {
      ok: true as const,
      org: orgFor(tenant),
      at,
      viewer: s.login,
      person: { login: p.login, name: p.name, isYou: p.login === s.login },
      agents: [...agents.values()].sort(
        (a, b) => Number(b.running) - Number(a.running) || a.agent.localeCompare(b.agent),
      ),
      repoCount: repos.size,
      live: intents
        .filter((i) => i.state === "live")
        .sort((a, b) => b.touchedAt - a.touchedAt),
      quiet: intents
        .filter((i) => i.state === "quiet")
        .sort((a, b) => b.touchedAt - a.touchedAt),
      landed: landings,
    };
  },
});

export const repo = query({
  args: { session: v.string(), repo: v.string() },
  handler: async (base, args) => {
    const ctx = remember(base);
    const s = await resolveSession(ctx, args.session);
    if (s.state !== "ok") return NOT_SIGNED_IN;
    const tenant = s.tenant;
    const repo = normalizeRepo(args.repo);
    if (!(await openTo(ctx, tenant, s.login))({ repo })) {
      return { ok: false as const, error: "not_found" as const };
    }
    const at = Date.now();
    const intents = (await loadIntentViews(ctx, tenant, s.login)).filter(
      (i) => i.repo === repo,
    );
    const landings = (
      await ctx.db
        .query("landings")
        .withIndex("by_tenant_landedAt", (q) => q.eq("tenant", tenant))
        .order("desc")
        .collect()
    )
      .filter((l) => l.repo === repo)
      .slice(0, 12)
      .map(toLandingView);
    const asks = (await visibleAsks(ctx, tenant, s.login))
      .filter((a) => a.ref && a.ref.toLowerCase().includes(repo))
      .map((a) => toAskView(a, s.login));
    const overlapPairs = new Set<string>();
    for (const i of intents) {
      for (const o of i.overlaps) {
        overlapPairs.add([i.intentId, o.otherIntentId].sort().join("::"));
      }
    }
    const repoProjects = (await listProjectsCore(ctx, { tenant, viewerLogin: s.login, repo })).projects;
    const repoItems = (
      await listItemsCore(ctx, {
        tenant,
        viewerLogin: s.login,
        repo,
      })
    ).items;

    const known =
      intents.length > 0 ||
      landings.length > 0 ||
      repoProjects.length > 0 ||
      repoItems.length > 0 ||
      (
        await ctx.db
          .query("gh_activity")
          .withIndex("by_tenant", (q) => q.eq("tenant", tenant))
          .collect()
      ).some((g) => g.repo === repo);
    if (!known) return { ok: false as const, error: "not_found" as const };
    return {
      ok: true as const,
      org: orgFor(tenant),
      at,
      viewer: s.login,
      repo,
      live: intents
        .filter((i) => i.state === "live")
        .sort((a, b) => b.touchedAt - a.touchedAt),
      quiet: intents.filter((i) => i.state === "quiet"),
      people: new Set(intents.map((i) => i.login)).size,
      overlaps: overlapPairs.size,
      landings,
      asks,
      projects: repoProjects,
      workItems: repoItems,
    };
  },
});

export const asks = query({
  args: { session: v.string() },
  handler: async (base, args) => {
    const ctx = remember(base);
    const s = await resolveSession(ctx, args.session);
    if (s.state !== "ok") return NOT_SIGNED_IN;
    const tenant = s.tenant;
    const at = Date.now();
    const active = (await visibleAsks(ctx, tenant, s.login)).map((a) =>
      toAskView(a, s.login),
    );
    // Closed asks from the last 14 days within this tenant that involve the viewer.
    const closed: AskView[] = [];
    for (const state of ["yes", "no", "done", "withdrawn"] as const) {
      for (const a of await ctx.db
        .query("asks")
        .withIndex("by_tenant_state", (q) =>
          q.eq("tenant", tenant).eq("state", state),
        )
        .collect()) {
        if (
          at - a.updatedAt < 14 * DAY_MS &&
          (a.to === s.login || a.to === "@all" || a.fromLogin === s.login)
        ) {
          closed.push(toAskView(a, s.login));
        }
      }
    }
    closed.sort((a, b) => b.updatedAt - a.updatedAt);
    const membership = await loadTenantMembership(ctx, tenant, {
      viewerLogin: s.login,
      now: at,
    });
    const intents = await loadActiveIntents(ctx, tenant, s.login);
    return {
      ok: true as const,
      org: orgFor(tenant),
      at,
      viewer: s.login,
      active,
      closed,
      people: [...membership.authorizedLogins]
        .sort((a, b) => a.localeCompare(b))
        .map((login) => ({
          login,
          name: membership.nameOf.get(login) ?? login,
        })),
      myIntents: intents
        .filter((i) => i.login === s.login)
        .map((i) => ({ intentId: i.intentId, what: i.what, repo: i.repo })),
    };
  },
});

export const unannounced = query({
  args: { session: v.string() },
  handler: async (base, args) => {
    const ctx = remember(base);
    const s = await resolveSession(ctx, args.session);
    if (s.state !== "ok") return NOT_SIGNED_IN;
    const tenant = s.tenant;
    const at = Date.now();
    const membership = await loadTenantMembership(ctx, tenant, {
      viewerLogin: s.login,
      now: at,
    });
    const rows = await unannouncedRows(
      ctx,
      tenant,
      at,
      s.login,
      membership.aliases,
    );
    const all = (
      await ctx.db
        .query("gh_activity")
        .withIndex("by_tenant", (q) => q.eq("tenant", tenant))
        .collect()
    ).filter(await openTo(ctx, tenant, s.login));
    const ignoredThisWeek = all.filter(
      (r) => r.ignored && r.matchedIntentId === undefined && at - r.firstSeenAt < 7 * DAY_MS,
    ).length;
    const participation = await participationCore(ctx, {
      viewerLogin: s.login,
      tenant,
      now: at,
    });
    const names: Record<string, string> = {};
    for (const [login, name] of membership.nameOf.entries()) {
      names[login] = name;
    }
    for (const p of participation?.people ?? []) {
      if (!names[p.login]) names[p.login] = p.name;
    }
    return {
      ok: true as const,
      org: orgFor(tenant),
      at,
      viewer: s.login,
      rows,
      ignoredThisWeek,
      names,
      participation,
    };
  },
});

const KNOWLEDGE_Q_MAX = 120;

/**
 * Search over what Lattice itself knows: landings, intents, asks and the
 * indexed knowledge pages (same ranking as `lattice know search`).
 */
export const search = query({
  args: { session: v.string(), q: v.string() },
  handler: async (base, args) => {
    const ctx = remember(base);
    const s = await resolveSession(ctx, args.session);
    if (s.state !== "ok") return NOT_SIGNED_IN;
    const tenant = s.tenant;
    const q = args.q.trim().toLowerCase().slice(0, 80);
    if (q.length < 2) {
      return {
        ok: true as const,
        q,
        landings: [],
        intents: [],
        asks: [],
        knowledge: [],
        projects: [],
        workItems: [],
      };
    }
    const hit = (text: string) => text.toLowerCase().includes(q);
    const landings = (
      await ctx.db
        .query("landings")
        .withIndex("by_tenant_landedAt", (q) => q.eq("tenant", tenant))
        .order("desc")
        .take(400)
    )
      .filter(await openTo(ctx, tenant, s.login))
      .filter((l) => hit(l.whatExists) || hit(l.repo) || l.files.some(hit))
      .slice(0, 8)
      .map(toLandingView);
    const intents = (await loadIntentViews(ctx, tenant, s.login))
      .filter((i) => hit(i.what) || hit(i.repo) || i.areas.some(hit) || i.files.some(hit))
      .slice(0, 8);
    const asks = (await visibleAsks(ctx, tenant, s.login))
      .filter((a) => hit(a.text))
      .slice(0, 6)
      .map((a) => toAskView(a, s.login));
    const kn = await searchCore(ctx, { q, limit: 8 });
    const projectList = (await listProjectsCore(ctx, { tenant, viewerLogin: s.login })).projects
      .filter(
        (p) =>
          hit(p.name) ||
          hit(p.projectId) ||
          (p.summary && hit(p.summary)) ||
          p.repos.some(hit),
      )
      .slice(0, 6);
    const workItems = (
      await listItemsCore(ctx, {
        tenant,
        viewerLogin: s.login,
        includeClosed: true,
      })
    ).items
      .filter(
        (it) =>
          hit(it.title) ||
          hit(it.itemId) ||
          (it.repo && hit(it.repo)) ||
          it.labels.some(hit),
      )
      .slice(0, 8);
    return {
      ok: true as const,
      q,
      landings,
      intents,
      asks,
      knowledge: kn.hits,
      projects: projectList,
      workItems,
    };
  },
});

/** Knowledge search for the Knowledge screen: ranked hits with snippets, or a plain note. */
export const knowledgeSearch = query({
  args: { session: v.string(), q: v.string() },
  handler: async (ctx, args) => {
    const s = await resolveSession(ctx, args.session);
    if (s.state !== "ok") return NOT_SIGNED_IN;
    const q = args.q.trim().slice(0, KNOWLEDGE_Q_MAX);
    const res = await searchCore(ctx, { q, limit: 20 });
    return { ok: true as const, q, hits: res.hits, note: res.note };
  },
});

/** Every indexed page (title, kind, path; no bodies) and what the index reflects. */
export const knowledgeList = query({
  args: { session: v.string() },
  handler: async (ctx, args) => {
    const s = await resolveSession(ctx, args.session);
    if (s.state !== "ok") return NOT_SIGNED_IN;
    const list = await listCore(ctx);
    return { ok: true as const, ...list };
  },
});

/** One page to read: the Markdown text, where it came from, and its GitHub source link. */
export const knowledgePage = query({
  args: { session: v.string(), path: v.string() },
  handler: async (ctx, args) => {
    const s = await resolveSession(ctx, args.session);
    if (s.state !== "ok") return NOT_SIGNED_IN;
    const res = await getPageCore(ctx, { path: args.path.slice(0, 200) });
    if ("ambiguous" in res) return { ok: true as const, state: "ambiguous" as const, matches: res.ambiguous };
    if ("notFound" in res) return { ok: true as const, state: "notFound" as const };
    const p = res.page;
    return {
      ok: true as const,
      state: "found" as const,
      page: {
        path: p.path,
        title: p.title,
        kind: p.kind,
        sha: p.sha,
        body: p.body,
        fromRefs: p.fromRefs,
        updatedAt: p.updatedAt,
        sourceUrl: sourceUrl(p.path),
      },
    };
  },
});

/** The same data as `lattice look`, for the "As text" view. */
export const lookText = query({
  args: { session: v.string(), repo: v.optional(v.string()), me: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    const s = await resolveSession(ctx, args.session);
    if (s.state !== "ok") return NOT_SIGNED_IN;
    const data = await buildLook(ctx, {
      viewerActor: `${s.login}/web`,
      viewerLogin: s.login,
      tenant: s.tenant,
      repo: args.repo,
      all: !args.repo && !args.me,
      me: args.me,
      org: orgFor(s.tenant),
    });
    return { ok: true as const, text: renderLookText(data) };
  },
});

// ---------------------------------------------------------------------------
// Mutations
// ---------------------------------------------------------------------------

async function requireViewer(
  ctx: MutationCtx,
  secret: string,
): Promise<Viewer | null> {
  const s = await resolveSession(ctx, secret);
  return s.state === "ok" ? s : null;
}

const fail = (error: string) => ({ ok: false as const, error });

export const replyAsk = mutation({
  args: {
    session: v.string(),
    askId: v.string(),
    decision: v.union(v.literal("yes"), v.literal("no"), v.literal("counter"), v.literal("withdrawn")),
    text: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const me = await requireViewer(ctx, args.session);
    if (!me) return NOT_SIGNED_IN;
    const ask = await ctx.db
      .query("asks")
      .withIndex("by_askId", (q) => q.eq("askId", args.askId))
      .first();
    if (!ask || ask.tenant !== me.tenant) return fail("not_found");
    const can = viewerCanAct(ask, me.login);
    if (args.decision === "withdrawn") {
      if (can !== "withdraw") return fail("forbidden");
    } else if (can === "answer") {
      // yes / no / counter
    } else if (can === "settle") {
      // The asker answers a counter with yes or no.
      if (args.decision === "counter") return fail("forbidden");
    } else {
      return fail("forbidden");
    }
    if (args.decision === "counter" && !args.text?.trim()) {
      return fail("counter_needs_text");
    }
    await ctx.runMutation(internal.asks.replyAsk, {
      actor: `${me.login}/web`,
      login: me.login,
      tenant: me.tenant,
      askId: args.askId,
      decision: args.decision,
      text: args.text,
    });
    return { ok: true as const };
  },
});

export const createAsk = mutation({
  args: {
    session: v.string(),
    to: v.string(),
    text: v.string(),
    ref: v.optional(v.string()),
  },
  handler: async (ctx, args): Promise<MutationResult<{ askId: string }>> => {
    const me = await requireViewer(ctx, args.session);
    if (!me) return NOT_SIGNED_IN;
    const text = sanitizeOneLine(args.text);
    if (args.text.length > MAX_ASK_LENGTH) return fail("text_too_long"); // as sent: its lines are kept too
    if (!text) return fail("text_required");
    const toRaw = sanitizeOneLine(args.to, 64);
    if (!toRaw) return fail("to_required");
    const ask: Doc<"asks"> = await ctx.runMutation(internal.asks.createAsk, {
      actor: `${me.login}/web`,
      login: me.login,
      tenant: me.tenant,
      to: toRaw,
      text: args.text, // with its lines, so a list of things stays a list
      ref: args.ref,
    });
    return { ok: true as const, askId: ask.askId };
  },
});

export const postIntent = mutation({
  args: {
    session: v.string(),
    repo: v.string(),
    what: v.string(),
    size: v.optional(intentSizeValidator),
    branch: v.optional(v.string()),
    intentId: v.optional(v.string()),
    activityId: v.optional(v.string()),
  },
  handler: async (
    ctx,
    args,
  ): Promise<MutationResult<{ intentId: string | undefined }>> => {
    const me = await requireViewer(ctx, args.session);
    if (!me) return NOT_SIGNED_IN;
    if (args.intentId) {
      // Refine: only your own live or quiet intent in this tenant.
      const own = await ctx.db
        .query("intents")
        .withIndex("by_intentId", (q) => q.eq("intentId", args.intentId!))
        .first();
      if (!own || own.tenant !== me.tenant || !(await openTo(ctx, me.tenant, me.login))(own)) return fail("not_found");
      if (own.login !== me.login) return fail("forbidden");
      if (own.state !== "live" && own.state !== "quiet") return fail("not_active");
    }
    const posted: { intent: Doc<"intents"> } = await ctx.runMutation(
      internal.intents.postIntent,
      {
      actor: `${me.login}/web`,
      login: me.login,
      tenant: me.tenant,
      repo: args.repo,
      what: args.what,
      size: args.size,
      branch: args.branch,
      intentId: args.intentId,
      source: "cli",
      },
    );
    // Posting for an unannounced branch takes it off that list at once
    // (the cron would adopt it within minutes).
    if (args.activityId) {
      const id = ctx.db.normalizeId("gh_activity", args.activityId);
      const row = id ? await ctx.db.get(id) : null;
      if (row && row.tenant === me.tenant) {
        const membership = await loadTenantMembership(ctx, me.tenant, {
          viewerLogin: me.login,
        });
        const owner = membership.ownerOf(row.author);
        if (owner === me.login) {
          const intentId = posted.intent.intentId;
          if (intentId) await ctx.db.patch(row._id, { matchedIntentId: intentId });
        }
      }
    }
    const intentId = posted.intent.intentId;
    return { ok: true as const, intentId };
  },
});

export const dropIntent = mutation({
  args: { session: v.string(), intentId: v.string() },
  handler: async (ctx, args) => {
    const me = await requireViewer(ctx, args.session);
    if (!me) return NOT_SIGNED_IN;
    const row = await ctx.db
      .query("intents")
      .withIndex("by_intentId", (q) => q.eq("intentId", args.intentId))
      .first();
    if (!row || row.tenant !== me.tenant || !(await openTo(ctx, me.tenant, me.login))(row)) return fail("not_found");
    if (row.login !== me.login) return fail("forbidden");
    await ctx.runMutation(internal.intents.dropIntent, {
      actor: `${me.login}/web`,
      login: me.login,
      tenant: me.tenant,
      intentId: args.intentId,
    });
    return { ok: true as const };
  },
});

export const ignoreActivity = mutation({
  args: { session: v.string(), id: v.string() },
  handler: async (ctx, args) => {
    const me = await requireViewer(ctx, args.session);
    if (!me) return NOT_SIGNED_IN;
    const id = ctx.db.normalizeId("gh_activity", args.id);
    const row = id ? await ctx.db.get(id) : null;
    if (!row || row.tenant !== me.tenant || !(await openTo(ctx, me.tenant, me.login))(row)) return fail("not_found");
    // Hidden until its next push: github.processEvent clears `ignored` then.
    await ctx.db.patch(row._id, { ignored: true });
    return { ok: true as const };
  },
});

/** "We talked, carry on": both sides stop being nagged about this overlap. */
export const ackOverlap = mutation({
  args: { session: v.string(), overlapKey: v.string() },
  handler: async (ctx, args) => {
    const me = await requireViewer(ctx, args.session);
    if (!me) return NOT_SIGNED_IN;
    const ov = await ctx.db
      .query("overlaps")
      .withIndex("by_overlapKey", (q) => q.eq("overlapKey", args.overlapKey))
      .first();
    if (!ov || !(await openTo(ctx, me.tenant, me.login))(ov)) return fail("not_found");
    const sides = await Promise.all(
      [ov.a, ov.b].map((id) =>
        ctx.db
          .query("intents")
          .withIndex("by_intentId", (q) => q.eq("intentId", id))
          .first(),
      ),
    );
    if (!sides.every((i) => i && i.tenant === me.tenant)) return fail("not_found");
    if (!sides.some((i) => i?.login === me.login)) return fail("forbidden");
    const at = Date.now();
    await ctx.db.patch(ov._id, { ackedAt: at, ackedBy: me.login });
    await appendEvent(ctx, {
      at,
      actor: `${me.login}/web`,
      type: "overlap.seen",
      tenant: me.tenant,
      payload: { a: ov.a, b: ov.b, repo: ov.repo, reason: ov.reason, detail: ov.detail, acked: true },
    });
    return { ok: true as const };
  },
});

/** "Write the line" for an auto landing made from a merged PR. */
export const writeLanding = mutation({
  args: { session: v.string(), landingId: v.string(), whatExists: v.string() },
  handler: async (ctx, args) => {
    const me = await requireViewer(ctx, args.session);
    if (!me) return NOT_SIGNED_IN;
    const row = await ctx.db
      .query("landings")
      .withIndex("by_landingId", (q) => q.eq("landingId", args.landingId))
      .first();
    if (!row || row.tenant !== me.tenant || !(await openTo(ctx, me.tenant, me.login))(row)) return fail("not_found");
    if (row.login !== me.login) return fail("forbidden");
    const line = sanitizeOneLine(args.whatExists, 120);
    if (!line) return fail("text_required");
    await ctx.db.patch(row._id, { whatExists: line, auto: false });
    await appendEvent(ctx, {
      at: Date.now(),
      actor: `${me.login}/web`,
      type: "landing",
      tenant: me.tenant,
      payload: { landingId: row.landingId, repo: row.repo, edited: true },
    });
    return { ok: true as const };
  },
});

// ---------------------------------------------------------------------------
// Projects, Backlogs, Milestones & Participation (Web UI, session-gated)
// ---------------------------------------------------------------------------

export const projectsList = query({
  args: {
    session: v.string(),
    status: v.optional(v.string()),
    repo: v.optional(v.string()),
  },
  handler: async (base, args) => {
    const ctx = remember(base);
    const s = await resolveSession(ctx, args.session);
    if (s.state !== "ok") return NOT_SIGNED_IN;
    const tenant = s.tenant;
    const list = await listProjectsCore(ctx, {
      viewerLogin: s.login,
      tenant,
      status: args.status,
      repo: args.repo,
    });
    const participation = await participationCore(ctx, { tenant, viewerLogin: s.login });
    const onboarding = await onboardingCore(ctx, {
      tenant,
      actor: `${s.login}/web`,
    });
    const people = (participation?.people ?? []).map((p) => ({
      login: p.login,
      name: p.name,
    }));
    if (!people.some((p) => p.login === s.login)) {
      people.push({ login: s.login, name: s.name });
    }
    return {
      ok: true as const,
      org: orgFor(tenant),
      at: Date.now(),
      viewer: s.login,
      ...list,
      participation,
      onboarding,
      people,
    };
  },
});

export const projectDetail = query({
  args: { session: v.string(), projectId: v.string() },
  handler: async (base, args) => {
    const ctx = remember(base);
    const s = await resolveSession(ctx, args.session);
    if (s.state !== "ok") return NOT_SIGNED_IN;
    const tenant = s.tenant;
    const detail = await showProjectCore(ctx, {
      tenant,
      projectId: args.projectId,
      viewerLogin: s.login,
    });
    if (!detail) return { ok: false as const, error: "not_found" as const };
    const onboarding = await onboardingCore(ctx, {
      tenant,
      actor: `${s.login}/web`,
      projectId: detail.project.projectId,
    });
    const exported = await exportProjectCore(ctx, {
      viewerLogin: s.login,
      tenant,
      projectId: detail.project.projectId,
    });
    const people = detail.participation.people.map((p) => ({
      login: p.login,
      name: p.name,
    }));
    if (!people.some((p) => p.login === s.login)) {
      people.push({ login: s.login, name: s.name });
    }
    return {
      ok: true as const,
      org: orgFor(tenant),
      viewer: s.login,
      ...detail,
      onboarding,
      exported,
      people,
    };
  },
});

export const saveProject = mutation({
  args: {
    session: v.string(),
    projectId: v.string(),
    name: v.string(),
    summary: v.optional(v.string()),
    status: v.optional(projectStatusValidator),
    repos: v.optional(v.array(v.string())),
    lead: v.optional(v.string()),
    targetDate: v.optional(v.string()),
    vision: v.optional(projectVisionValidator),
    expectedRevision: v.optional(v.number()),
    expectedVisionRevision: v.optional(v.number()),
    createOnly: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const me = await requireViewer(ctx, args.session);
    if (!me) return NOT_SIGNED_IN;
    return upsertProjectCore(ctx, {
      tenant: me.tenant,
      actor: `${me.login}/web`,
      login: me.login,
      projectId: args.projectId,
      name: args.name,
      summary: args.summary,
      status: args.status,
      repos: args.repos,
      lead: args.lead,
      targetDate: args.targetDate,
      vision: args.vision,
      expectedRevision: args.expectedRevision,
      expectedVisionRevision: args.expectedVisionRevision,
      createOnly: args.createOnly,
    });
  },
});

export const updateProjectVision = mutation({
  args: {
    session: v.string(),
    projectId: v.string(),
    vision: projectVisionValidator,
    expectedVisionRevision: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const me = await requireViewer(ctx, args.session);
    if (!me) return NOT_SIGNED_IN;
    return updateVisionCore(ctx, {
      tenant: me.tenant,
      actor: `${me.login}/web`,
      login: me.login,
      projectId: args.projectId,
      vision: args.vision,
      expectedVisionRevision: args.expectedVisionRevision,
    });
  },
});

export const saveMilestone = mutation({
  args: {
    session: v.string(),
    projectId: v.string(),
    milestoneId: v.optional(v.string()),
    title: v.string(),
    summary: v.optional(v.string()),
    status: v.optional(milestoneStatusValidator),
    order: v.optional(v.number()),
    targetDate: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const me = await requireViewer(ctx, args.session);
    if (!me) return NOT_SIGNED_IN;
    return upsertMilestoneCore(ctx, {
      tenant: me.tenant,
      actor: `${me.login}/web`,
      login: me.login,
      projectId: args.projectId,
      milestoneId: args.milestoneId,
      title: args.title,
      summary: args.summary,
      status: args.status,
      order: args.order,
      targetDate: args.targetDate,
    });
  },
});

export const createWorkItem = mutation({
  args: {
    session: v.string(),
    projectId: v.string(),
    title: v.string(),
    description: v.optional(v.string()),
    repo: v.optional(v.string()),
    milestoneId: v.optional(v.string()),
    state: v.optional(workItemStateValidator),
    priority: v.optional(v.number()),
    size: v.optional(intentSizeValidator),
    labels: v.optional(v.array(v.string())),
    dependsOn: v.optional(v.array(v.string())),
    blockedReason: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const me = await requireViewer(ctx, args.session);
    if (!me) return NOT_SIGNED_IN;
    return createItemCore(ctx, {
      tenant: me.tenant,
      actor: `${me.login}/web`,
      login: me.login,
      projectId: args.projectId,
      title: args.title,
      description: args.description,
      repo: args.repo,
      milestoneId: args.milestoneId,
      state: args.state,
      priority: args.priority,
      size: args.size,
      labels: args.labels,
      dependsOn: args.dependsOn,
      blockedReason: args.blockedReason,
    });
  },
});

export const updateWorkItem = mutation({
  args: {
    session: v.string(),
    itemId: v.string(),
    expectedVersion: v.optional(v.number()),
    title: v.optional(v.string()),
    description: v.optional(v.union(v.string(), v.null())),
    repo: v.optional(v.union(v.string(), v.null())),
    milestoneId: v.optional(v.union(v.string(), v.null())),
    state: v.optional(workItemStateValidator),
    priority: v.optional(v.number()),
    rank: v.optional(v.number()),
    size: v.optional(v.union(intentSizeValidator, v.null())),
    labels: v.optional(v.array(v.string())),
    dependsOn: v.optional(v.array(v.string())),
    blockedReason: v.optional(v.union(v.string(), v.null())),
    completedSummary: v.optional(v.union(v.string(), v.null())),
    ownerLogin: v.optional(v.union(v.string(), v.null())),
    force: v.optional(v.boolean()),
    addPrUrls: v.optional(v.array(v.string())),
    addIntentIds: v.optional(v.array(v.string())),
    addAskIds: v.optional(v.array(v.string())),
  },
  handler: async (ctx, args) => {
    const me = await requireViewer(ctx, args.session);
    if (!me) return NOT_SIGNED_IN;
    return changeItemCore(ctx, {
      person: true,
      tenant: me.tenant,
      actor: `${me.login}/web`,
      login: me.login,
      itemId: args.itemId,
      expectedVersion: args.expectedVersion,
      title: args.title,
      description: args.description,
      repo: args.repo,
      milestoneId: args.milestoneId,
      state: args.state,
      priority: args.priority,
      rank: args.rank,
      size: args.size,
      labels: args.labels,
      dependsOn: args.dependsOn,
      blockedReason: args.blockedReason,
      completedSummary: args.completedSummary,
      ownerLogin: args.ownerLogin,
      force: args.force,
      addPrUrls: args.addPrUrls,
      addIntentIds: args.addIntentIds,
      addAskIds: args.addAskIds,
    });
  },
});

export const claimWorkItem = mutation({
  args: {
    session: v.string(),
    itemId: v.string(),
    expectedVersion: v.optional(v.number()),
    force: v.optional(v.boolean()),
    allowBlocked: v.optional(v.boolean()),
    startIntent: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const me = await requireViewer(ctx, args.session);
    if (!me) return NOT_SIGNED_IN;
    return claimItemCore(ctx, {
      person: true,
      tenant: me.tenant,
      actor: `${me.login}/web`,
      login: me.login,
      itemId: args.itemId,
      expectedVersion: args.expectedVersion,
      force: args.force,
      allowBlocked: args.allowBlocked,
      startIntent: args.startIntent,
    });
  },
});

export const releaseWorkItem = mutation({
  args: {
    session: v.string(),
    itemId: v.string(),
    nextState: v.optional(workItemStateValidator),
    blockedReason: v.optional(v.string()),
    expectedVersion: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const me = await requireViewer(ctx, args.session);
    if (!me) return NOT_SIGNED_IN;
    return releaseItemCore(ctx, {
      person: true,
      tenant: me.tenant,
      actor: `${me.login}/web`,
      login: me.login,
      itemId: args.itemId,
      nextState: args.nextState,
      blockedReason: args.blockedReason,
      expectedVersion: args.expectedVersion,
    });
  },
});

export const handoffWorkItem = mutation({
  args: {
    session: v.string(),
    itemId: v.string(),
    note: v.string(),
    to: v.optional(v.union(v.string(), v.null())),
    nextState: v.optional(workItemStateValidator),
    blockedReason: v.optional(v.string()),
    expectedVersion: v.optional(v.number()),
    force: v.optional(v.boolean()),
    addPrUrls: v.optional(v.array(v.string())),
  },
  handler: async (ctx, args) => {
    const me = await requireViewer(ctx, args.session);
    if (!me) return NOT_SIGNED_IN;
    return handoffItemCore(ctx, {
      person: true,
      tenant: me.tenant,
      actor: `${me.login}/web`,
      login: me.login,
      itemId: args.itemId,
      note: args.note,
      to: args.to,
      nextState: args.nextState,
      blockedReason: args.blockedReason,
      expectedVersion: args.expectedVersion,
      force: args.force,
      addPrUrls: args.addPrUrls,
    });
  },
});

export const importProject = mutation({
  args: {
    session: v.string(),
    payload: v.any(),
  },
  handler: async (ctx, args) => {
    const me = await requireViewer(ctx, args.session);
    if (!me) return NOT_SIGNED_IN;
    return syncProjectCore(ctx, {
      person: true,
      tenant: me.tenant,
      actor: `${me.login}/web`,
      login: me.login,
      payload: args.payload as SyncPayloadInput,
    });
  },
});
