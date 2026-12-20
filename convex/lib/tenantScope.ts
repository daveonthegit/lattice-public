import type { Doc } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { DAY_MS } from "./constants";
import { normalizeLogin, parseActor } from "./sanitize";

export function normalizeTenant(raw?: string | null): string | undefined {
  return raw?.trim().toLowerCase() || undefined;
}

export function requireTenant(raw?: string | null): string {
  const tenant = normalizeTenant(raw);
  if (!tenant) throw new Error("tenant is required");
  return tenant;
}

export interface TenantMembership {
  authorizedLogins: Set<string>;
  peopleByLogin: Map<string, Doc<"people">>;
  nameOf: Map<string, string>;
  aliases: Map<string, string>;
  ownerOf: (author: string) => string;
}

/**
 * Resolves organization membership, display names, and unambiguous aliases
 * strictly from tenant-scoped records. Never reads unscoped rows or other
 * organizations' records regardless of tenant count.
 */
export async function loadTenantMembership(
  ctx: QueryCtx,
  rawTenant: string,
  opts: {
    viewerLogin?: string;
    extraLogins?: Iterable<string>;
    now?: number;
  } = {},
): Promise<TenantMembership> {
  const tenant = requireTenant(rawTenant);
  const now = opts.now ?? Date.now();

  const [
    tenantTokens,
    tenantSessions,
    tenantProjects,
    tenantMilestones,
    tenantItems,
    liveIntents,
    quietIntents,
    recentLandings,
    openAsks,
    counterAsks,
  ] = await Promise.all([
    ctx.db
      .query("tokens")
      .withIndex("by_tenant", (q) => q.eq("tenant", tenant))
      .collect(),
    ctx.db
      .query("sessions")
      .withIndex("by_tenant", (q) => q.eq("tenant", tenant))
      .collect(),
    ctx.db
      .query("projects")
      .withIndex("by_tenant_projectId", (q) => q.eq("tenant", tenant))
      .collect(),
    ctx.db
      .query("milestones")
      .withIndex("by_tenant_project", (q) => q.eq("tenant", tenant))
      .collect(),
    ctx.db
      .query("work_items")
      .withIndex("by_tenant_project", (q) => q.eq("tenant", tenant))
      .collect(),
    ctx.db
      .query("intents")
      .withIndex("by_tenant_state", (q) =>
        q.eq("tenant", tenant).eq("state", "live"),
      )
      .collect(),
    ctx.db
      .query("intents")
      .withIndex("by_tenant_state", (q) =>
        q.eq("tenant", tenant).eq("state", "quiet"),
      )
      .collect(),
    ctx.db
      .query("landings")
      .withIndex("by_tenant_landedAt", (q) =>
        q.eq("tenant", tenant).gte("landedAt", now - 7 * DAY_MS),
      )
      .order("desc")
      .take(200),
    ctx.db
      .query("asks")
      .withIndex("by_tenant_state", (q) =>
        q.eq("tenant", tenant).eq("state", "open"),
      )
      .collect(),
    ctx.db
      .query("asks")
      .withIndex("by_tenant_state", (q) =>
        q.eq("tenant", tenant).eq("state", "counter"),
      )
      .collect(),
  ]);

  const authorizedLogins = new Set<string>();
  const addLogin = (raw?: string) => {
    if (!raw || raw === "@all") return;
    const normalized = normalizeLogin(raw);
    if (normalized) authorizedLogins.add(normalized);
  };
  const addActorLogin = (rawActor?: string) => {
    if (!rawActor) return;
    addLogin(parseActor(rawActor).login);
  };

  if (opts.viewerLogin) addLogin(opts.viewerLogin);
  for (const tok of tenantTokens) {
    if (tok.revokedAt === undefined) addLogin(tok.login);
  }
  for (const sess of tenantSessions) {
    if (sess.revokedAt === undefined) addLogin(sess.login);
  }
  for (const p of tenantProjects) {
    addLogin(p.lead);
    addActorLogin(p.createdBy);
    addActorLogin(p.updatedBy);
    addActorLogin(p.visionUpdatedBy);
  }
  for (const m of tenantMilestones) {
    addActorLogin(m.createdBy);
    addActorLogin(m.updatedBy);
  }
  for (const it of tenantItems) {
    addLogin(it.ownerLogin);
    if (it.handoffTo && it.handoffTo !== "unassigned") addLogin(it.handoffTo);
    addActorLogin(it.createdBy);
    addActorLogin(it.updatedBy);
    addActorLogin(it.completedBy);
    addActorLogin(it.handoffBy);
  }
  for (const i of [...liveIntents, ...quietIntents]) addLogin(i.login);
  for (const l of recentLandings) addLogin(l.login);
  for (const a of [...openAsks, ...counterAsks]) {
    addLogin(a.fromLogin);
    if (a.to !== "@all") addLogin(a.to);
    addActorLogin(a.repliedBy);
  }

  const peopleByLogin = new Map<string, Doc<"people">>();
  const nameOf = new Map<string, string>();
  const aliasCandidates = new Map<string, Set<string>>();

  for (const login of authorizedLogins) {
    const p = await ctx.db
      .query("people")
      .withIndex("by_login", (q) => q.eq("login", login))
      .first();
    if (!p) continue;
    peopleByLogin.set(login, p);
    nameOf.set(login, p.name);
    for (const alias of p.aliases) {
      const norm = normalizeLogin(alias);
      if (!norm) continue;
      const set = aliasCandidates.get(norm) ?? new Set<string>();
      set.add(login);
      aliasCandidates.set(norm, set);
    }
  }

  if (opts.extraLogins) {
    for (const raw of opts.extraLogins) {
      const login = normalizeLogin(raw);
      if (!login || peopleByLogin.has(login)) continue;
      const p = await ctx.db
        .query("people")
        .withIndex("by_login", (q) => q.eq("login", login))
        .first();
      if (p) {
        peopleByLogin.set(login, p);
        nameOf.set(login, p.name);
      }
    }
  }

  const aliases = new Map<string, string>();
  for (const [alias, logins] of aliasCandidates.entries()) {
    if (logins.size === 1) aliases.set(alias, [...logins][0]!);
  }

  const ownerOf = (author: string) =>
    aliases.get(normalizeLogin(author)) ?? normalizeLogin(author);

  return {
    authorizedLogins,
    peopleByLogin,
    nameOf,
    aliases,
    ownerOf,
  };
}

/**
 * Loads non-web agents observed specifically for `login` inside `tenant`,
 * using the tenant-scoped lastSeenAt timestamp.
 */
export async function loadTenantActorsForLogin(
  ctx: QueryCtx,
  rawTenant: string,
  rawLogin: string,
): Promise<Array<{ agent: string; lastSeenAt: number }>> {
  const tenant = requireTenant(rawTenant);
  const login = normalizeLogin(rawLogin);
  const rawActors = await ctx.db
    .query("actors")
    .withIndex("by_login", (q) => q.eq("login", login))
    .collect();
  const scoped: Array<{ agent: string; lastSeenAt: number }> = [];
  for (const a of rawActors) {
    if (a.agent === "web") continue;
    const seen = a.seenTenants?.find((entry) => entry.tenant === tenant);
    if (!seen) continue;
    scoped.push({ agent: a.agent, lastSeenAt: seen.lastSeenAt });
  }
  return scoped;
}
