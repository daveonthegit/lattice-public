import { v } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import {
  internalMutation,
  internalQuery,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { UNANNOUNCED_GRACE_MS } from "./lib/constants";
import { coverageFor } from "./lib/coverage";
import {
  allocateIntentId,
  allocateMilestoneId,
  allocateWorkItemId,
  appendEvent,
  ensurePersonAndActor,
  recomputeOverlapsForIntent,
} from "./lib/dbHelpers";
import { EXPIRE_AFTER_TOUCH_MS, QUIET_AFTER_MS } from "./lib/constants";
import {
  classifyParticipation,
  compareWorkItems,
  COVERAGE_NOTE,
  findUnsupportedFields,
  hasDependencyCycle,
  isClosedState,
  isMilestoneStatus,
  isProjectStatus,
  isWorkItemState,
  MILESTONE_STATUSES,
  normalizeDescription,
  normalizeExternalKey,
  normalizeIdList,
  normalizeLabels,
  normalizeLead,
  normalizePriority,
  normalizeRepos,
  normalizeSlug,
  normalizeTargetDate,
  normalizeUrlList,
  normalizeVisionInput,
  PARTICIPATION_STATUSES,
  priorityLabel,
  PROJECT_CONTRACT_VERSION,
  PROJECT_SCHEMA_REVISION,
  PROJECT_STATUSES,
  RECENT_AGENT_WINDOW_MS,
  WORK_ITEM_STATES,
  type MilestoneStatus,
  type ParticipationStatus,
  type ProjectStatus,
  type ProjectVision,
  type WorkItemState,
} from "./lib/projects";
import { isRun, isStale, reachable, runOf, type Claim } from "./lib/claims";
import { activeProjects, closeTo, endAttempt, keepPlan, openStack, tenantItems } from "./lib/coord";
import { shutRepos } from "./lib/access";
import {
  normalizeLogin,
  normalizeRepo,
  parseActor,
  sanitizeOneLine,
} from "./lib/sanitize";
import { goalChanged } from "./lib/goals";
import {
  intentSizeValidator,
  milestoneStatusValidator,
  projectStatusValidator,
  projectVisionValidator,
  workItemStateValidator,
} from "./schema";

export function defaultWebTenant(): string {
  return (
    process.env.LATTICE_GITHUB_ORG?.trim() ||
    process.env.LATTICE_ORG_NAME?.trim() ||
    "lattice"
  ).toLowerCase();
}

export interface ProjectCounts {
  total: number;
  backlog: number;
  ready: number;
  inProgress: number;
  blocked: number;
  inReview: number;
  done: number;
  dropped: number;
  unassigned: number;
  claimable: number;
}

export interface WorkItemView {
  itemId: string;
  projectId: string;
  milestoneId?: string;
  repo?: string;
  title: string;
  description?: string;
  state: WorkItemState;
  priority: number;
  priorityLabel: string;
  rank: number;
  size?: "S" | "M" | "L";
  labels: string[];
  ownerLogin?: string;
  ownerActor?: string;
  claimedAt?: number;
  claimLeaseUntil?: number;
  claimVersion: number;
  blockedReason?: string;
  dependsOn: string[];
  unmetDependencies: string[];
  isBlocked: boolean;
  isClaimable: boolean;
  linkedIntentIds: string[];
  linkedAskIds: string[];
  linkedPrUrls: string[];
  linkedLandingIds: string[];
  externalKey?: string;
  externalRef?: string;
  completedAt?: number;
  completedBy?: string;
  completedSummary?: string;
  handoffNote?: string;
  handoffBy?: string;
  handoffTo?: string;
  handoffAt?: number;
  createdBy: string;
  updatedBy: string;
  createdAt: number;
  updatedAt: number;
}

export interface MilestoneView {
  milestoneId: string;
  projectId: string;
  title: string;
  summary?: string;
  status: MilestoneStatus;
  order: number;
  targetDate?: string;
  totalCount: number;
  doneCount: number;
  inProgressCount: number;
  blockedCount: number;
  readyCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface ProjectSummaryView {
  projectId: string;
  name: string;
  summary?: string;
  status: ProjectStatus;
  repos: string[];
  lead?: string;
  targetDate?: string;
  projectRevision: number;
  vision?: ProjectVision;
  visionRevision: number;
  visionUpdatedAt?: number;
  visionUpdatedBy?: string;
  counts: ProjectCounts;
  createdBy: string;
  updatedBy: string;
  createdAt: number;
  updatedAt: number;
}

export interface ParticipationPersonView {
  login: string;
  name: string;
  status: ParticipationStatus;
  activityCertainty: "observed" | "unknown";
  summary: string;
  liveIntents: number;
  quietIntents: number;
  claimedItems: number;
  unannouncedCount: number;
  unannouncedSample: Array<{
    repo: string;
    branch?: string;
    pr?: string;
    firstSeenAt: number;
  }>;
  recentAgents: Array<{
    agent: string;
    lastSeenAt: number;
    recent: boolean;
    liveIntents: number;
  }>;
  lastLatticeAt: number | null;
  lastGithubAt: number | null;
  onboardingHint: string;
}

export interface ParticipationView {
  contract: string;
  tenant: string;
  scope: string;
  projectId?: string;
  at: number;
  coverageNote: string;
  unannouncedCount: number;
  repos: Array<{
    repo: string;
    hasIntents: boolean;
    hasLandings: boolean;
    hasGhActivity: boolean;
    unannouncedCount: number;
    webhookCoverage: "observed" | "unknown";
  }>;
  people: ParticipationPersonView[];
}

/** Without a viewer nobody is allowed in: every repository GitHub decides about is closed. */
const viewerOf = (a: { viewerLogin?: string }) => normalizeLogin(a.viewerLogin ?? "");
const inRepo = (shut: Set<string>) => (r: { repo?: string }) => !!r.repo && shut.has(r.repo);

/** What the viewer may see of `rows`. Work in a closed repository still holds other work up, but is not named. */
function enrichItems(rows: Doc<"work_items">[], shut: Set<string>): WorkItemView[] {
  const closed = new Set(rows.filter(inRepo(shut)).map((r) => r.itemId));
  const named = (ids: string[]) => ids.filter((id) => !closed.has(id));
  const stateById = new Map(rows.map((r) => [r.itemId, r.state]));
  return rows
    .filter((r) => !closed.has(r.itemId))
    .sort(compareWorkItems)
    .map((r) => {
      const unmetDependencies = r.dependsOn.filter(
        (dep) => stateById.get(dep) !== "done",
      );
      const isBlocked = r.state === "blocked" || unmetDependencies.length > 0;
      const isClaimable =
        !r.ownerLogin &&
        !r.ownerActor &&
        (r.state === "ready" || r.state === "backlog") &&
        unmetDependencies.length === 0;
      return {
        itemId: r.itemId,
        projectId: r.projectId,
        milestoneId: r.milestoneId,
        repo: r.repo,
        title: r.title,
        description: r.description,
        state: r.state,
        priority: r.priority,
        priorityLabel: priorityLabel(r.priority),
        rank: r.rank,
        size: r.size,
        labels: r.labels,
        ownerLogin: r.ownerLogin,
        ownerActor: r.ownerActor,
        claimedAt: r.claimedAt,
        claimLeaseUntil: r.claimLeaseUntil,
        claimVersion: r.claimVersion,
        blockedReason: r.blockedReason,
        dependsOn: named(r.dependsOn),
        unmetDependencies: named(unmetDependencies),
        isBlocked,
        isClaimable,
        linkedIntentIds: r.linkedIntentIds,
        linkedAskIds: r.linkedAskIds,
        linkedPrUrls: r.linkedPrUrls,
        linkedLandingIds: r.linkedLandingIds,
        externalKey: r.externalKey,
        externalRef: r.externalRef,
        completedAt: r.completedAt,
        completedBy: r.completedBy,
        completedSummary: r.completedSummary,
        handoffNote: r.handoffNote,
        handoffBy: r.handoffBy,
        handoffTo: r.handoffTo,
        handoffAt: r.handoffAt,
        createdBy: r.createdBy,
        updatedBy: r.updatedBy,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
      };
    });
}

function summarizeCounts(items: WorkItemView[]): ProjectCounts {
  const counts: ProjectCounts = {
    total: items.length,
    backlog: 0,
    ready: 0,
    inProgress: 0,
    blocked: 0,
    inReview: 0,
    done: 0,
    dropped: 0,
    unassigned: 0,
    claimable: 0,
  };
  for (const it of items) {
    if (it.state === "backlog") counts.backlog += 1;
    else if (it.state === "ready") counts.ready += 1;
    else if (it.state === "in_progress") counts.inProgress += 1;
    else if (it.state === "blocked") counts.blocked += 1;
    else if (it.state === "in_review") counts.inReview += 1;
    else if (it.state === "done") counts.done += 1;
    else if (it.state === "dropped") counts.dropped += 1;
    if (!isClosedState(it.state)) {
      if (it.isBlocked && it.state !== "blocked") counts.blocked += 1;
      if (!it.ownerLogin) counts.unassigned += 1;
      if (it.isClaimable) counts.claimable += 1;
    }
  }
  return counts;
}

function toProjectSummary(
  p: Doc<"projects">,
  items: WorkItemView[],
): ProjectSummaryView {
  return {
    projectId: p.projectId,
    name: p.name,
    summary: p.summary,
    status: p.status,
    repos: p.repos,
    lead: p.lead,
    targetDate: p.targetDate,
    projectRevision: p.projectRevision ?? 1,
    vision: p.vision,
    visionRevision: p.visionRevision ?? (p.vision ? 1 : 0),
    visionUpdatedAt: p.visionUpdatedAt,
    visionUpdatedBy: p.visionUpdatedBy,
    counts: summarizeCounts(items),
    createdBy: p.createdBy,
    updatedBy: p.updatedBy,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
  };
}

function toMilestoneViews(
  milestones: Doc<"milestones">[],
  items: WorkItemView[],
): MilestoneView[] {
  return [...milestones]
    .sort((a, b) => a.order - b.order || a.createdAt - b.createdAt)
    .map((m) => {
      const mItems = items.filter((it) => it.milestoneId === m.milestoneId);
      return {
        milestoneId: m.milestoneId,
        projectId: m.projectId,
        title: m.title,
        summary: m.summary,
        status: m.status,
        order: m.order,
        targetDate: m.targetDate,
        totalCount: mItems.length,
        doneCount: mItems.filter((it) => it.state === "done").length,
        inProgressCount: mItems.filter(
          (it) => it.state === "in_progress" || it.state === "in_review",
        ).length,
        blockedCount: mItems.filter((it) => !isClosedState(it.state) && it.isBlocked).length,
        readyCount: mItems.filter((it) => it.isClaimable).length,
        createdAt: m.createdAt,
        updatedAt: m.updatedAt,
      };
    });
}

// ---------------------------------------------------------------------------
// Core query functions (shared by HTTP API and Web UI)
// ---------------------------------------------------------------------------

export function capabilitiesCore(args: { tenant: string; actor: string }) {
  return {
    contract: PROJECT_CONTRACT_VERSION,
    supportedContracts: [PROJECT_CONTRACT_VERSION],
    schemaRevision: PROJECT_SCHEMA_REVISION,
    tenant: args.tenant.trim().toLowerCase(),
    actor: args.actor,
    capabilities: {
      vision: true,
      visionRevisionProtection: true,
      strictUnknownFields: true,
      optimisticConcurrency: true,
      atomicClaim: true,
      handoff: true,
      portableSync: true,
      participation: true,
      onboarding: true,
    },
    endpoints: {
      capabilities: "/api/projects/capabilities",
      listProjects: "/api/projects",
      upsertProject: "/api/projects",
      showProject: "/api/projects/show",
      getVision: "/api/projects/vision",
      updateVision: "/api/projects/vision",
      upsertMilestone: "/api/projects/milestones",
      listItems: "/api/projects/items",
      createItem: "/api/projects/items",
      changeItem: "/api/projects/items/change",
      claimItem: "/api/projects/items/claim",
      releaseItem: "/api/projects/items/release",
      handoffItem: "/api/projects/items/handoff",
      syncProject: "/api/projects/sync",
      exportProject: "/api/projects/export",
      participation: "/api/projects/participation",
      onboarding: "/api/projects/onboarding",
    },
    enums: {
      projectStatus: [...PROJECT_STATUSES],
      milestoneStatus: [...MILESTONE_STATUSES],
      itemState: [...WORK_ITEM_STATES],
      priority: [0, 1, 2, 3],
      participationStatus: [...PARTICIPATION_STATUSES],
    },
  };
}

export async function getVisionCore(
  ctx: QueryCtx,
  args: { tenant: string; projectId: string },
) {
  const tenant = args.tenant.trim().toLowerCase();
  const slug = normalizeSlug(args.projectId) ?? args.projectId.toLowerCase();
  const project = await ctx.db
    .query("projects")
    .withIndex("by_tenant_projectId", (q) =>
      q.eq("tenant", tenant).eq("projectId", slug),
    )
    .first();
  if (!project) return null;
  return {
    contract: PROJECT_CONTRACT_VERSION,
    tenant,
    projectId: project.projectId,
    name: project.name,
    projectRevision: project.projectRevision ?? 1,
    vision: project.vision,
    visionRevision: project.visionRevision ?? (project.vision ? 1 : 0),
    visionUpdatedAt: project.visionUpdatedAt,
    visionUpdatedBy: project.visionUpdatedBy,
  };
}

export async function listProjectsCore(
  ctx: QueryCtx,
  args: { tenant: string; viewerLogin?: string; status?: string; repo?: string },
) {
  const tenant = args.tenant.trim().toLowerCase();
  const statusFilter =
    args.status && isProjectStatus(args.status) ? args.status : undefined;
  const repoFilter = args.repo ? normalizeRepo(args.repo) : undefined;

  const projects = statusFilter
    ? await ctx.db
        .query("projects")
        .withIndex("by_tenant_status", (q) =>
          q.eq("tenant", tenant).eq("status", statusFilter),
        )
        .collect()
    : (
        await ctx.db
          .query("projects")
          .withIndex("by_tenant_projectId", (q) => q.eq("tenant", tenant))
          .collect()
      );

  const filtered = repoFilter
    ? projects.filter((p) => p.repos.includes(repoFilter))
    : projects;

  const allItems = await ctx.db
    .query("work_items")
    .withIndex("by_tenant_project", (q) => q.eq("tenant", tenant))
    .collect();
  const enrichedAll = enrichItems(allItems, await shutRepos(ctx, { tenant, login: viewerOf(args) }));

  const itemsByProject = new Map<string, WorkItemView[]>();
  for (const it of enrichedAll) {
    const list = itemsByProject.get(it.projectId) ?? [];
    list.push(it);
    itemsByProject.set(it.projectId, list);
  }

  const summaries = filtered
    .map((p) => toProjectSummary(p, itemsByProject.get(p.projectId) ?? []))
    .sort((a, b) => b.updatedAt - a.updatedAt || a.projectId.localeCompare(b.projectId));

  return {
    contract: PROJECT_CONTRACT_VERSION,
    tenant,
    projects: summaries,
  };
}

export async function listItemsCore(
  ctx: QueryCtx,
  args: {
    tenant: string;
    viewerLogin: string;
    projectId?: string;
    milestoneId?: string;
    repo?: string;
    states?: string[];
    owner?: string;
    claimable?: boolean;
    blocked?: boolean;
    includeClosed?: boolean;
  },
) {
  const tenant = args.tenant.trim().toLowerCase();
  const viewerLogin = normalizeLogin(args.viewerLogin);
  const projectSlug = args.projectId ? normalizeSlug(args.projectId) ?? args.projectId.toLowerCase() : undefined;

  const allTenantItems = await ctx.db
    .query("work_items")
    .withIndex("by_tenant_project", (q) =>
      projectSlug ? q.eq("tenant", tenant).eq("projectId", projectSlug) : q.eq("tenant", tenant),
    )
    .collect();

  // Need full tenant dependency map if cross-project dependencies exist.
  const depRows = projectSlug
    ? await ctx.db
        .query("work_items")
        .withIndex("by_tenant_project", (q) => q.eq("tenant", tenant))
        .collect()
    : allTenantItems;
  const enrichedAll = enrichItems(depRows, await shutRepos(ctx, { tenant, login: viewerLogin }));
  let items = projectSlug
    ? enrichedAll.filter((it) => it.projectId === projectSlug)
    : enrichedAll;

  if (args.milestoneId) {
    const ms = args.milestoneId.trim().toLowerCase();
    items = items.filter((it) => it.milestoneId === ms);
  }
  if (args.repo) {
    const repo = normalizeRepo(args.repo);
    items = items.filter((it) => it.repo === repo);
  }
  const stateSet =
    args.states && args.states.length > 0
      ? new Set(args.states.filter((s) => isWorkItemState(s)))
      : null;
  if (stateSet && stateSet.size > 0) {
    items = items.filter((it) => stateSet.has(it.state));
  } else if (!args.includeClosed) {
    items = items.filter((it) => !isClosedState(it.state));
  }
  if (args.owner) {
    const o = args.owner.trim().toLowerCase();
    if (o === "unassigned") {
      items = items.filter((it) => !it.ownerLogin);
    } else if (o === "me") {
      items = items.filter((it) => it.ownerLogin === viewerLogin);
    } else {
      items = items.filter((it) => it.ownerLogin === normalizeLogin(o));
    }
  }
  if (args.claimable) {
    items = items.filter((it) => it.isClaimable);
  }
  if (args.blocked) {
    items = items.filter((it) => !isClosedState(it.state) && it.isBlocked);
  }

  return {
    contract: PROJECT_CONTRACT_VERSION,
    tenant,
    items,
  };
}

export async function participationCore(
  ctx: QueryCtx,
  args: { tenant: string; viewerLogin?: string; projectId?: string; now?: number },
): Promise<ParticipationView | null> {
  const tenant = args.tenant.trim().toLowerCase();
  const now = args.now ?? Date.now();

  const tenantProjects = await ctx.db
    .query("projects")
    .withIndex("by_tenant_projectId", (q) => q.eq("tenant", tenant))
    .collect();

  let project: Doc<"projects"> | null = null;
  if (args.projectId) {
    const slug = normalizeSlug(args.projectId) ?? args.projectId.toLowerCase();
    project = tenantProjects.find((p) => p.projectId === slug) ?? null;
    if (!project) return null;
  }

  const allTenantItems = await ctx.db
    .query("work_items")
    .withIndex("by_tenant_project", (q) => q.eq("tenant", tenant))
    .collect();
  const shut = await shutRepos(ctx, { tenant, login: viewerOf(args), now });
  const openItems = allTenantItems.filter((it) => !inRepo(shut)(it));
  const tenantItems = project
    ? openItems.filter((it) => it.projectId === project.projectId)
    : openItems;

  const tenantMilestones = await ctx.db
    .query("milestones")
    .withIndex("by_tenant_project", (q) => q.eq("tenant", tenant))
    .collect();

  const tenantTokens = (
    await ctx.db
      .query("tokens")
      .withIndex("by_tenant", (q) => q.eq("tenant", tenant))
      .collect()
  ).filter((tok) => tok.revokedAt === undefined);

  const tenantSessions = (
    await ctx.db
      .query("sessions")
      .withIndex("by_tenant", (q) => q.eq("tenant", tenant))
      .collect()
  ).filter((sess) => sess.revokedAt === undefined);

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
  const activeIntents = [...liveIntents, ...quietIntents].filter((r) => !shut.has(r.repo));

  const landings = (
    await ctx.db
      .query("landings")
      .withIndex("by_tenant_landedAt", (q) => q.eq("tenant", tenant))
      .order("desc")
      .take(200)
  ).filter((r) => !shut.has(r.repo));

  const ghRows = (
    await ctx.db
      .query("gh_activity")
      .withIndex("by_tenant", (q) => q.eq("tenant", tenant))
      .collect()
  ).filter((r) => !shut.has(r.repo));
  const openUnannouncedAll = ghRows.filter(
    (r) =>
      r.matchedIntentId === undefined &&
      !r.ignored &&
      now - r.firstSeenAt >= UNANNOUNCED_GRACE_MS,
  );

  // Build authorized membership strictly from tenant-scoped records.
  // Never fall back to unscoped people/actors/activity regardless of tenant count.
  const authorizedLogins = new Set<string>();
  const addLogin = (raw?: string) => {
    if (!raw) return;
    const normalized = normalizeLogin(raw);
    if (normalized) authorizedLogins.add(normalized);
  };
  const addActorLogin = (rawActor?: string) => {
    if (!rawActor) return;
    addLogin(parseActor(rawActor).login);
  };

  for (const tok of tenantTokens) addLogin(tok.login);
  for (const sess of tenantSessions) addLogin(sess.login);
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
  for (const it of allTenantItems) {
    addLogin(it.ownerLogin);
    if (it.handoffTo && it.handoffTo !== "unassigned") addLogin(it.handoffTo);
    addActorLogin(it.createdBy);
    addActorLogin(it.updatedBy);
    addActorLogin(it.completedBy);
    addActorLogin(it.handoffBy);
  }
  for (const i of activeIntents) addLogin(i.login);
  for (const l of landings) addLogin(l.login);

  // Resolve aliases strictly within authorized org members (drop ambiguous aliases).
  const peopleByLogin = new Map<string, Doc<"people">>();
  const aliasCandidates = new Map<string, Set<string>>();
  for (const login of authorizedLogins) {
    const p = await ctx.db
      .query("people")
      .withIndex("by_login", (q) => q.eq("login", login))
      .first();
    if (!p) continue;
    peopleByLogin.set(login, p);
    for (const a of p.aliases) {
      const norm = normalizeLogin(a);
      if (!norm) continue;
      const set = aliasCandidates.get(norm) ?? new Set<string>();
      set.add(login);
      aliasCandidates.set(norm, set);
    }
  }
  const aliases = new Map<string, string>();
  for (const [alias, logins] of aliasCandidates.entries()) {
    if (logins.size === 1) aliases.set(alias, [...logins][0]!);
  }
  const ownerOf = (author: string) =>
    aliases.get(normalizeLogin(author)) ?? normalizeLogin(author);

  const repoSet = new Set<string>();
  if (project) {
    for (const r of project.repos) repoSet.add(r);
    for (const it of tenantItems) if (it.repo) repoSet.add(it.repo);
  } else {
    for (const p of tenantProjects) {
      for (const r of p.repos) repoSet.add(r);
    }
    for (const i of activeIntents) repoSet.add(i.repo);
    for (const l of landings) repoSet.add(l.repo);
    for (const g of ghRows) repoSet.add(g.repo);
    for (const it of tenantItems) if (it.repo) repoSet.add(it.repo);
  }

  const scopedIntents = project
    ? activeIntents.filter((i) => repoSet.has(i.repo))
    : activeIntents;
  const scopedUnannounced = project
    ? openUnannouncedAll.filter((r) => repoSet.has(r.repo))
    : openUnannouncedAll;

  const repos = [...repoSet]
    .sort((a, b) => a.localeCompare(b))
    .map((repo) => {
      const hasIntents = activeIntents.some((i) => i.repo === repo);
      const hasLandings = landings.some((l) => l.repo === repo);
      const repoGh = ghRows.filter((g) => g.repo === repo);
      const unannouncedCount = openUnannouncedAll.filter((g) => g.repo === repo).length;
      return {
        repo,
        hasIntents,
        hasLandings,
        hasGhActivity: repoGh.length > 0,
        unannouncedCount,
        webhookCoverage: (repoGh.length > 0 ? "observed" : "unknown") as
          | "observed"
          | "unknown",
      };
    });

  const loginSet = new Set<string>(authorizedLogins);
  for (const i of scopedIntents) loginSet.add(i.login);
  for (const u of scopedUnannounced) loginSet.add(ownerOf(u.author));
  for (const it of tenantItems) if (it.ownerLogin) loginSet.add(it.ownerLogin);
  if (project?.lead) loginSet.add(project.lead);

  // Load display names and tenant-scoped actor timestamps only for loginSet.
  const nameOf = new Map<string, string>();
  const tenantActorsByLogin = new Map<
    string,
    Array<{ agent: string; lastSeenAt: number }>
  >();
  for (const login of loginSet) {
    const person =
      peopleByLogin.get(login) ??
      (await ctx.db
        .query("people")
        .withIndex("by_login", (q) => q.eq("login", login))
        .first());
    if (person) nameOf.set(login, person.name);

    const rawActors = await ctx.db
      .query("actors")
      .withIndex("by_login", (q) => q.eq("login", login))
      .collect();
    const scopedActors: Array<{ agent: string; lastSeenAt: number }> = [];
    for (const a of rawActors) {
      if (a.agent === "web") continue;
      const seen = a.seenTenants?.find((entry) => entry.tenant === tenant);
      if (!seen) continue;
      scopedActors.push({ agent: a.agent, lastSeenAt: seen.lastSeenAt });
    }
    tenantActorsByLogin.set(login, scopedActors);
  }

  const peopleViews: ParticipationPersonView[] = [...loginSet]
    .map((login) => {
      const personActors = tenantActorsByLogin.get(login) ?? [];
      const personIntents = scopedIntents.filter((i) => i.login === login);
      const liveCount = personIntents.filter((i) => i.state === "live").length;
      const quietCount = personIntents.filter((i) => i.state === "quiet").length;
      const claimedItems = tenantItems.filter(
        (it) => !isClosedState(it.state) && it.ownerLogin === login,
      ).length;
      const personUnannounced = scopedUnannounced.filter(
        (u) => ownerOf(u.author) === login,
      );
      const personGh = ghRows.filter(
        (g) => ownerOf(g.author) === login && (!project || repoSet.has(g.repo)),
      );

      const agentMap = new Map<
        string,
        { agent: string; lastSeenAt: number; recent: boolean; liveIntents: number }
      >();
      for (const a of personActors) {
        agentMap.set(a.agent, {
          agent: a.agent,
          lastSeenAt: a.lastSeenAt,
          recent: now - a.lastSeenAt <= RECENT_AGENT_WINDOW_MS,
          liveIntents: 0,
        });
      }
      for (const i of personIntents) {
        const ag = parseActor(i.actor).agent;
        if (ag === "web") continue;
        const cur = agentMap.get(ag) ?? {
          agent: ag,
          lastSeenAt: i.touchedAt,
          recent: now - i.touchedAt <= RECENT_AGENT_WINDOW_MS,
          liveIntents: 0,
        };
        if (i.state === "live") cur.liveIntents += 1;
        cur.lastSeenAt = Math.max(cur.lastSeenAt, i.touchedAt);
        cur.recent = cur.recent || now - cur.lastSeenAt <= RECENT_AGENT_WINDOW_MS;
        agentMap.set(ag, cur);
      }

      const recentAgents = [...agentMap.values()].sort(
        (a, b) => b.lastSeenAt - a.lastSeenAt || a.agent.localeCompare(b.agent),
      );
      const recentAgentCount = recentAgents.filter((a) => a.recent).length;
      const lastLatticeAt =
        recentAgents.length > 0
          ? Math.max(...recentAgents.map((a) => a.lastSeenAt))
          : null;
      const lastGithubAt =
        personGh.length > 0
          ? Math.max(...personGh.map((g) => g.firstSeenAt))
          : null;

      const classified = classifyParticipation({
        login,
        liveIntents: liveCount,
        claimedItems,
        unannouncedCount: personUnannounced.length,
        recentAgentCount,
        everSeenInLattice: recentAgents.length > 0,
      });

      const onboardingHint =
        classified.status === "unannounced_work"
          ? `Has ${personUnannounced.length} unannounced GitHub ${personUnannounced.length === 1 ? "branch" : "branches"} — run: lattice init && lattice hooks install`
          : classified.status === "never_seen_in_lattice"
            ? `No agent seen yet — run: lattice login --org ${tenant} && lattice init`
            : classified.status === "no_recent_signal"
              ? "Verify hooks with: lattice doctor (or ask before assuming idle)"
              : "Connected and reporting";

      return {
        login,
        name: nameOf.get(login) ?? login,
        status: classified.status,
        activityCertainty: classified.activityCertainty,
        summary: classified.summary,
        liveIntents: liveCount,
        quietIntents: quietCount,
        claimedItems,
        unannouncedCount: personUnannounced.length,
        unannouncedSample: personUnannounced.slice(0, 3).map((u) => ({
          repo: u.repo,
          branch: u.branch,
          pr: u.pr,
          firstSeenAt: u.firstSeenAt,
        })),
        recentAgents,
        lastLatticeAt,
        lastGithubAt,
        onboardingHint,
      };
    })
    .sort((a, b) => {
      const rank = (s: ParticipationStatus) =>
        s === "unannounced_work"
          ? 0
          : s === "never_seen_in_lattice"
            ? 1
            : s === "no_recent_signal"
              ? 2
              : 3;
      return rank(a.status) - rank(b.status) || a.login.localeCompare(b.login);
    });

  return {
    contract: PROJECT_CONTRACT_VERSION,
    tenant,
    scope: project ? `project:${project.projectId}` : `org:${tenant}`,
    projectId: project?.projectId,
    at: now,
    coverageNote: COVERAGE_NOTE,
    unannouncedCount: scopedUnannounced.length,
    repos,
    people: peopleViews,
  };
}

export async function showProjectCore(
  ctx: QueryCtx,
  args: { tenant: string; projectId: string; viewerLogin: string; now?: number },
) {
  const tenant = args.tenant.trim().toLowerCase();
  const slug = normalizeSlug(args.projectId) ?? args.projectId.toLowerCase();
  const viewerLogin = normalizeLogin(args.viewerLogin);
  const now = args.now ?? Date.now();

  const project = await ctx.db
    .query("projects")
    .withIndex("by_tenant_projectId", (q) =>
      q.eq("tenant", tenant).eq("projectId", slug),
    )
    .first();
  if (!project) return null;

  const milestonesRaw = await ctx.db
    .query("milestones")
    .withIndex("by_tenant_project", (q) =>
      q.eq("tenant", tenant).eq("projectId", project.projectId),
    )
    .collect();

  const allTenantItems = await ctx.db
    .query("work_items")
    .withIndex("by_tenant_project", (q) => q.eq("tenant", tenant))
    .collect();
  const shut = await shutRepos(ctx, { tenant, login: viewerLogin, now });
  const enrichedAll = enrichItems(allTenantItems, shut);
  const items = enrichedAll.filter((it) => it.projectId === project.projectId);

  const milestones = toMilestoneViews(milestonesRaw, items);
  const summary = toProjectSummary(project, items);

  const completedHistory = items
    .filter((it) => it.state === "done")
    .sort((a, b) => (b.completedAt ?? b.updatedAt) - (a.completedAt ?? a.updatedAt));

  // Resolve linked intents, asks (respecting visibility!), and landings.
  const intentIds = new Set(items.flatMap((it) => it.linkedIntentIds));
  const askIds = new Set(items.flatMap((it) => it.linkedAskIds));
  const landingIds = new Set(items.flatMap((it) => it.linkedLandingIds));

  const linkedIntents: Array<{
    intentId: string;
    repo: string;
    what: string;
    actor: string;
    login: string;
    state: string;
    branch?: string;
    prUrl?: string;
    touchedAt: number;
  }> = [];
  for (const id of intentIds) {
    const row = await ctx.db
      .query("intents")
      .withIndex("by_intentId", (q) => q.eq("intentId", id))
      .first();
    if (row && row.tenant === tenant && !shut.has(row.repo)) {
      linkedIntents.push({
        intentId: row.intentId,
        repo: row.repo,
        what: row.what,
        actor: row.actor,
        login: row.login,
        state: row.state,
        branch: row.branch,
        prUrl: row.prUrl,
        touchedAt: row.touchedAt,
      });
    }
  }

  const linkedAsks: Array<{
    askId: string;
    fromActor: string;
    to: string;
    text: string;
    state: string;
    updatedAt: number;
  }> = [];
  for (const id of askIds) {
    const row = await ctx.db
      .query("asks")
      .withIndex("by_askId", (q) => q.eq("askId", id))
      .first();
    if (
      row &&
      row.tenant === tenant &&
      (row.to === "@all" || row.to === viewerLogin || row.fromLogin === viewerLogin)
    ) {
      linkedAsks.push({
        askId: row.askId,
        fromActor: row.fromActor,
        to: row.to,
        text: row.text,
        state: row.state,
        updatedAt: row.updatedAt,
      });
    }
  }

  const linkedLandings: Array<{
    landingId: string;
    repo: string;
    prUrl: string;
    whatExists: string;
    actor: string;
    landedAt: number;
  }> = [];
  for (const id of landingIds) {
    const row = await ctx.db
      .query("landings")
      .withIndex("by_landingId", (q) => q.eq("landingId", id))
      .first();
    if (row && row.tenant === tenant && !shut.has(row.repo)) {
      linkedLandings.push({
        landingId: row.landingId,
        repo: row.repo,
        prUrl: row.prUrl,
        whatExists: row.whatExists,
        actor: row.actor,
        landedAt: row.landedAt,
      });
    }
  }

  const participation = (await participationCore(ctx, {
    tenant,
    projectId: project.projectId,
    viewerLogin,
    now,
  }))!;

  const recentHandoffs = items
    .filter((it) => Boolean(it.handoffAt && it.handoffNote))
    .sort((a, b) => (b.handoffAt ?? 0) - (a.handoffAt ?? 0))
    .slice(0, 12)
    .map((it) => ({
      itemId: it.itemId,
      title: it.title,
      repo: it.repo,
      state: it.state,
      priority: it.priority,
      priorityLabel: it.priorityLabel,
      fromActor: it.handoffBy ?? it.updatedBy,
      to: it.handoffTo ?? "unassigned",
      note: it.handoffNote!,
      at: it.handoffAt!,
      isClaimable: it.isClaimable,
      claimVersion: it.claimVersion,
    }));

  return {
    contract: PROJECT_CONTRACT_VERSION,
    schemaRevision: PROJECT_SCHEMA_REVISION,
    tenant,
    at: now,
    project: summary,
    milestones,
    items,
    completedHistory,
    recentHandoffs,
    linkedIntents,
    linkedAsks,
    linkedLandings,
    participation,
  };
}

export async function exportProjectCore(
  ctx: QueryCtx,
  args: { tenant: string; projectId: string; viewerLogin?: string },
) {
  const tenant = args.tenant.trim().toLowerCase();
  const slug = normalizeSlug(args.projectId) ?? args.projectId.toLowerCase();
  const project = await ctx.db
    .query("projects")
    .withIndex("by_tenant_projectId", (q) =>
      q.eq("tenant", tenant).eq("projectId", slug),
    )
    .first();
  if (!project) return null;

  const milestones = (
    await ctx.db
      .query("milestones")
      .withIndex("by_tenant_project", (q) =>
        q.eq("tenant", tenant).eq("projectId", project.projectId),
      )
      .collect()
  ).sort((a, b) => a.order - b.order || a.createdAt - b.createdAt);

  const shut = await shutRepos(ctx, { tenant, login: viewerOf(args) });
  const all = await ctx.db
    .query("work_items")
    .withIndex("by_tenant_project", (q) => q.eq("tenant", tenant))
    .collect();
  const closed = new Set(all.filter(inRepo(shut)).map((it) => it.itemId));
  const items = all
    .filter((it) => it.projectId === project.projectId && !closed.has(it.itemId))
    .sort(compareWorkItems);

  const keyByItemId = new Map(
    items.map((it) => [it.itemId, it.externalKey ?? it.itemId]),
  );

  return {
    schemaVersion: PROJECT_CONTRACT_VERSION,
    project: {
      projectId: project.projectId,
      name: project.name,
      summary: project.summary,
      status: project.status,
      repos: project.repos,
      lead: project.lead,
      targetDate: project.targetDate,
      vision: project.vision,
    },
    milestones: milestones.map((m) => ({
      milestoneId: m.milestoneId,
      title: m.title,
      summary: m.summary,
      status: m.status,
      order: m.order,
      targetDate: m.targetDate,
    })),
    items: items.map((it) => ({
      itemId: it.itemId,
      externalKey: it.externalKey,
      externalRef: it.externalRef,
      title: it.title,
      description: it.description,
      repo: it.repo,
      milestoneId: it.milestoneId,
      state: it.state,
      priority: it.priority,
      rank: it.rank,
      size: it.size,
      labels: it.labels,
      dependsOn: it.dependsOn.filter((dep) => !closed.has(dep)).map((dep) => keyByItemId.get(dep) ?? dep),
      ownerLogin: it.ownerLogin,
      blockedReason: it.blockedReason,
      completedSummary: it.completedSummary,
      handoffNote: it.handoffNote,
      linkedPrUrls: it.linkedPrUrls,
      linkedIntentIds: it.linkedIntentIds,
      linkedAskIds: it.linkedAskIds,
    })),
  };
}

export async function onboardingCore(
  ctx: QueryCtx,
  args: { tenant: string; actor: string; projectId?: string; baseUrl?: string },
) {
  const tenant = args.tenant.trim().toLowerCase();
  const baseUrl = args.baseUrl || "https://<deployment>.convex.site";
  let project: Doc<"projects"> | null = null;
  if (args.projectId) {
    const slug = normalizeSlug(args.projectId) ?? args.projectId.toLowerCase();
    project = await ctx.db
      .query("projects")
      .withIndex("by_tenant_projectId", (q) =>
        q.eq("tenant", tenant).eq("projectId", slug),
      )
      .first();
  }

  const projectSlug = project?.projectId ?? "<project-slug>";
  const steps = [
    {
      label: "1. Authenticate CLI (one-time per org)",
      command: `lattice login --url ${baseUrl} --org ${tenant}`,
    },
    {
      label: "2. Install agent & git hooks in repo checkout",
      command: "lattice init && lattice hooks install",
    },
    {
      label: "3. Verify local setup & org routing",
      command: "lattice doctor",
    },
    {
      label: "4. Inspect claimable backlog items",
      command: project
        ? `lattice item list --project ${project.projectId} --ready --json`
        : "lattice item list --ready --json",
    },
    {
      label: "5. Claim a task atomically (and optionally post live intent)",
      command: "lattice item claim <itemId> --start --json",
    },
    {
      label: "6. Check team coverage & unannounced work",
      command: project
        ? `lattice project participation ${project.projectId}`
        : "lattice project participation",
    },
  ];

  return {
    contract: PROJECT_CONTRACT_VERSION,
    tenant,
    actor: args.actor,
    projectId: project?.projectId,
    projectName: project?.name,
    repos: project?.repos ?? [],
    steps,
    agentHeaders: {
      authorization: "Bearer <lattice_token>",
      agent: "X-Lattice-Agent: <steward|claude|codex|cli>",
      tenant: `X-Lattice-Tenant: ${tenant}`,
    },
    endpoints: {
      listProjects: "/api/projects",
      showProject: `/api/projects/show?project=${projectSlug}`,
      listItems: "/api/projects/items?claimable=1",
      claimItem: "/api/projects/items/claim",
      changeItem: "/api/projects/items/change",
      releaseItem: "/api/projects/items/release",
      syncProject: "/api/projects/sync",
      participation: "/api/projects/participation",
    },
  };
}

// ---------------------------------------------------------------------------
// Core mutation functions (shared by HTTP API and Web UI)
// ---------------------------------------------------------------------------

export type ProjectMutationError = {
  ok: false;
  status: number;
  error: string;
  [key: string]: unknown;
};

export async function upsertProjectCore(
  ctx: MutationCtx,
  args: {
    tenant: string;
    actor: string;
    login: string;
    projectId: string;
    name: string;
    summary?: string;
    status?: ProjectStatus;
    repos?: string[];
    lead?: string;
    targetDate?: string;
    vision?: ProjectVision;
    expectedRevision?: number;
    expectedVisionRevision?: number;
    createOnly?: boolean;
    now?: number;
  },
) {
  const now = args.now ?? Date.now();
  const tenant = args.tenant.trim().toLowerCase();
  const login = normalizeLogin(args.login);
  const slug = normalizeSlug(args.projectId);
  if (!slug) {
    return { ok: false as const, status: 400, error: "invalid_project_id" };
  }
  const name = sanitizeOneLine(args.name, 120);
  if (!name) {
    return { ok: false as const, status: 400, error: "name_required" };
  }
  const status = args.status ?? "active";
  if (!isProjectStatus(status)) {
    return { ok: false as const, status: 400, error: "invalid_status" };
  }
  const targetDate = normalizeTargetDate(args.targetDate);
  if (targetDate === null) {
    return { ok: false as const, status: 400, error: "invalid_target_date" };
  }
  const visNorm = normalizeVisionInput(args.vision, "vision");
  if (visNorm.unsupportedFields.length > 0) {
    return {
      ok: false as const,
      status: 400,
      error: "unsupported_fields",
      unsupportedFields: visNorm.unsupportedFields,
    };
  }
  if (visNorm.invalid) {
    return { ok: false as const, status: 400, error: "invalid_vision" };
  }
  const summary = normalizeDescription(args.summary);
  const repos = normalizeRepos(args.repos);
  const lead = normalizeLead(args.lead);

  await ensurePersonAndActor(ctx, { login, actor: args.actor, now, tenant });

  const existing = await ctx.db
    .query("projects")
    .withIndex("by_tenant_projectId", (q) =>
      q.eq("tenant", tenant).eq("projectId", slug),
    )
    .first();

  if (existing) {
    if (args.createOnly) {
      return { ok: false as const, status: 409, error: "already_exists" };
    }
    const curProjectRev = existing.projectRevision ?? 1;
    const curVisionRev = existing.visionRevision ?? (existing.vision ? 1 : 0);
    if (
      args.expectedRevision !== undefined &&
      curProjectRev !== args.expectedRevision
    ) {
      return {
        ok: false as const,
        status: 409,
        error: "revision_conflict",
        projectRevision: curProjectRev,
      };
    }
    if (
      args.expectedVisionRevision !== undefined &&
      curVisionRev !== args.expectedVisionRevision
    ) {
      return {
        ok: false as const,
        status: 409,
        error: "vision_revision_conflict",
        visionRevision: curVisionRev,
        vision: existing.vision,
      };
    }
    const nextVisionRev =
      args.vision !== undefined ? curVisionRev + 1 : curVisionRev;
    await ctx.db.patch(existing._id, {
      name,
      summary: args.summary !== undefined ? summary : existing.summary,
      status: args.status ?? existing.status,
      repos: args.repos !== undefined ? repos : existing.repos,
      lead: args.lead !== undefined ? lead : existing.lead,
      targetDate: args.targetDate !== undefined ? targetDate : existing.targetDate,
      projectRevision: curProjectRev + 1,
      vision: args.vision !== undefined ? visNorm.vision : existing.vision,
      visionRevision: nextVisionRev,
      visionUpdatedAt: args.vision !== undefined ? now : existing.visionUpdatedAt,
      visionUpdatedBy: args.vision !== undefined ? args.actor : existing.visionUpdatedBy,
      updatedBy: args.actor,
      updatedAt: now,
    });
    const updated = (await ctx.db.get(existing._id))!;
    await goalChanged(ctx, { tenant, login, actor: args.actor, now }, existing);
    await appendEvent(ctx, {
      at: now,
      actor: args.actor,
      type: "project.saved",
      tenant,
      payload: {
        tenant,
        projectId: slug,
        created: false,
        status: updated.status,
        projectRevision: updated.projectRevision,
      },
    });
    const items = enrichItems(
      await ctx.db
        .query("work_items")
        .withIndex("by_tenant_project", (q) =>
          q.eq("tenant", tenant).eq("projectId", slug),
        )
        .collect(),
      await shutRepos(ctx, { tenant, login, now }),
    );
    return {
      ok: true as const,
      status: 200,
      created: false,
      project: toProjectSummary(updated, items),
      message: `${slug} updated`,
    };
  }

  const hasVision = args.vision !== undefined;
  const id = await ctx.db.insert("projects", {
    tenant,
    projectId: slug,
    name,
    summary,
    status,
    repos,
    lead,
    targetDate,
    projectRevision: 1,
    vision: hasVision ? visNorm.vision : undefined,
    visionRevision: hasVision ? 1 : 0,
    visionUpdatedAt: hasVision ? now : undefined,
    visionUpdatedBy: hasVision ? args.actor : undefined,
    createdBy: args.actor,
    updatedBy: args.actor,
    createdAt: now,
    updatedAt: now,
  });
  const created = (await ctx.db.get(id))!;
  await appendEvent(ctx, {
    at: now,
    actor: args.actor,
    type: "project.saved",
    tenant,
    payload: { tenant, projectId: slug, created: true, repos, hasVision },
  });
  return {
    ok: true as const,
    status: 200,
    created: true,
    project: toProjectSummary(created, []),
    message: `${slug} created`,
  };
}

export async function updateVisionCore(
  ctx: MutationCtx,
  args: {
    tenant: string;
    actor: string;
    login: string;
    projectId: string;
    vision: ProjectVision;
    expectedVisionRevision?: number;
    /** Why the goal is another one now. Everyone it concerns reads it. */
    why?: string;
    now?: number;
  },
) {
  const now = args.now ?? Date.now();
  const tenant = args.tenant.trim().toLowerCase();
  const login = normalizeLogin(args.login);
  const slug = normalizeSlug(args.projectId);
  if (!slug) {
    return { ok: false as const, status: 400, error: "invalid_project_id" };
  }
  const project = await ctx.db
    .query("projects")
    .withIndex("by_tenant_projectId", (q) =>
      q.eq("tenant", tenant).eq("projectId", slug),
    )
    .first();
  if (!project) {
    return { ok: false as const, status: 404, error: "not_found" };
  }

  const visNorm = normalizeVisionInput(args.vision, "vision");
  if (visNorm.unsupportedFields.length > 0) {
    return {
      ok: false as const,
      status: 400,
      error: "unsupported_fields",
      unsupportedFields: visNorm.unsupportedFields,
    };
  }
  if (visNorm.invalid || !visNorm.vision) {
    return { ok: false as const, status: 400, error: "project_id_and_vision_required" };
  }

  const curVisionRev = project.visionRevision ?? (project.vision ? 1 : 0);
  if (
    args.expectedVisionRevision !== undefined &&
    curVisionRev !== args.expectedVisionRevision
  ) {
    return {
      ok: false as const,
      status: 409,
      error: "vision_revision_conflict",
      visionRevision: curVisionRev,
      vision: project.vision,
      visionUpdatedBy: project.visionUpdatedBy,
      visionUpdatedAt: project.visionUpdatedAt,
    };
  }

  await ensurePersonAndActor(ctx, { login, actor: args.actor, now, tenant });

  const nextVisionRev = curVisionRev + 1;
  const nextProjectRev = (project.projectRevision ?? 1) + 1;
  await ctx.db.patch(project._id, {
    vision: visNorm.vision,
    visionRevision: nextVisionRev,
    visionUpdatedAt: now,
    visionUpdatedBy: args.actor,
    projectRevision: nextProjectRev,
    updatedBy: args.actor,
    updatedAt: now,
  });

  await appendEvent(ctx, {
    at: now,
    actor: args.actor,
    type: "project.vision.updated",
    tenant,
    payload: {
      tenant,
      projectId: slug,
      visionRevision: nextVisionRev,
      summary: visNorm.vision.summary,
    },
  });
  await goalChanged(ctx, { tenant, login, actor: args.actor, now }, project, { why: args.why });

  return {
    ok: true as const,
    status: 200,
    contract: PROJECT_CONTRACT_VERSION,
    projectId: slug,
    projectRevision: nextProjectRev,
    vision: visNorm.vision,
    visionRevision: nextVisionRev,
    visionUpdatedAt: now,
    visionUpdatedBy: args.actor,
    message: `${slug} vision updated (rev ${nextVisionRev})`,
  };
}

export async function upsertMilestoneCore(
  ctx: MutationCtx,
  args: {
    tenant: string;
    actor: string;
    login: string;
    projectId: string;
    milestoneId?: string;
    title: string;
    summary?: string;
    status?: MilestoneStatus;
    order?: number;
    targetDate?: string;
    now?: number;
  },
) {
  const now = args.now ?? Date.now();
  const tenant = args.tenant.trim().toLowerCase();
  const login = normalizeLogin(args.login);
  const projectSlug = normalizeSlug(args.projectId);
  if (!projectSlug) {
    return { ok: false as const, status: 400, error: "invalid_project_id" };
  }
  const project = await ctx.db
    .query("projects")
    .withIndex("by_tenant_projectId", (q) =>
      q.eq("tenant", tenant).eq("projectId", projectSlug),
    )
    .first();
  if (!project) {
    return { ok: false as const, status: 404, error: "project_not_found" };
  }
  const title = sanitizeOneLine(args.title, 120);
  if (!title) {
    return { ok: false as const, status: 400, error: "title_required" };
  }
  const status = args.status ?? "planned";
  if (!isMilestoneStatus(status)) {
    return { ok: false as const, status: 400, error: "invalid_status" };
  }
  const targetDate = normalizeTargetDate(args.targetDate);
  if (targetDate === null) {
    return { ok: false as const, status: 400, error: "invalid_target_date" };
  }

  let milestoneId: string;
  if (args.milestoneId) {
    const slug = normalizeSlug(args.milestoneId);
    if (!slug) {
      return { ok: false as const, status: 400, error: "invalid_milestone_id" };
    }
    milestoneId = slug;
  } else {
    milestoneId = await allocateMilestoneId(ctx, tenant, projectSlug);
  }

  await ensurePersonAndActor(ctx, { login, actor: args.actor, now, tenant });

  const existing = await ctx.db
    .query("milestones")
    .withIndex("by_tenant_project_milestoneId", (q) =>
      q
        .eq("tenant", tenant)
        .eq("projectId", projectSlug)
        .eq("milestoneId", milestoneId),
    )
    .first();

  const summary = normalizeDescription(args.summary);

  if (existing) {
    await ctx.db.patch(existing._id, {
      title,
      summary: args.summary !== undefined ? summary : existing.summary,
      status: args.status ?? existing.status,
      order: args.order !== undefined ? args.order : existing.order,
      targetDate: args.targetDate !== undefined ? targetDate : existing.targetDate,
      updatedBy: args.actor,
      updatedAt: now,
    });
    const updated = (await ctx.db.get(existing._id))!;
    await ctx.db.patch(project._id, { updatedAt: now, updatedBy: args.actor });
    await appendEvent(ctx, {
      at: now,
      actor: args.actor,
      type: "project.milestone.saved",
      tenant,
      payload: { tenant, projectId: projectSlug, milestoneId, created: false },
    });
    const items = enrichItems(
      await ctx.db
        .query("work_items")
        .withIndex("by_tenant_project", (q) =>
          q.eq("tenant", tenant).eq("projectId", projectSlug),
        )
        .collect(),
      await shutRepos(ctx, { tenant, login: args.login, now }),
    );
    const [view] = toMilestoneViews([updated], items);
    return {
      ok: true as const,
      status: 200,
      created: false,
      milestone: view!,
      message: `${projectSlug}/${milestoneId} updated`,
    };
  }

  const siblings = await ctx.db
    .query("milestones")
    .withIndex("by_tenant_project", (q) =>
      q.eq("tenant", tenant).eq("projectId", projectSlug),
    )
    .collect();
  const nextOrder =
    args.order !== undefined
      ? args.order
      : siblings.reduce((mx, m) => Math.max(mx, m.order), 0) + 1;

  const id = await ctx.db.insert("milestones", {
    tenant,
    projectId: projectSlug,
    milestoneId,
    title,
    summary,
    status,
    order: nextOrder,
    targetDate,
    createdBy: args.actor,
    updatedBy: args.actor,
    createdAt: now,
    updatedAt: now,
  });
  const created = (await ctx.db.get(id))!;
  await ctx.db.patch(project._id, { updatedAt: now, updatedBy: args.actor });
  await appendEvent(ctx, {
    at: now,
    actor: args.actor,
    type: "project.milestone.saved",
    tenant,
    payload: { tenant, projectId: projectSlug, milestoneId, created: true },
  });
  const [view] = toMilestoneViews([created], []);
  return {
    ok: true as const,
    status: 200,
    created: true,
    milestone: view!,
    message: `${projectSlug}/${milestoneId} created`,
  };
}

async function buildDepGraph(ctx: MutationCtx, tenant: string) {
  const all = await ctx.db
    .query("work_items")
    .withIndex("by_tenant_project", (q) => q.eq("tenant", tenant))
    .collect();
  const byId = new Map(all.map((r) => [r.itemId, r]));
  const graph = new Map(all.map((r) => [r.itemId, r.dependsOn]));
  return { all, byId, graph };
}

export async function createItemCore(
  ctx: MutationCtx,
  args: {
    tenant: string;
    actor: string;
    login: string;
    projectId: string;
    title: string;
    description?: string;
    repo?: string;
    milestoneId?: string;
    state?: WorkItemState;
    priority?: number | string;
    rank?: number;
    size?: "S" | "M" | "L";
    labels?: string[];
    dependsOn?: string[];
    externalKey?: string;
    externalRef?: string;
    blockedReason?: string;
    linkedPrUrls?: string[];
    linkedIntentIds?: string[];
    linkedAskIds?: string[];
    now?: number;
  },
) {
  const now = args.now ?? Date.now();
  const tenant = args.tenant.trim().toLowerCase();
  const login = normalizeLogin(args.login);
  const projectSlug = normalizeSlug(args.projectId);
  if (!projectSlug) {
    return { ok: false as const, status: 400, error: "invalid_project_id" };
  }

  const project = await ctx.db
    .query("projects")
    .withIndex("by_tenant_projectId", (q) =>
      q.eq("tenant", tenant).eq("projectId", projectSlug),
    )
    .first();
  if (!project) {
    return { ok: false as const, status: 404, error: "project_not_found" };
  }

  const shut = await shutRepos(ctx, { tenant, login, now });
  if (args.repo && shut.has(normalizeRepo(args.repo))) {
    return { ok: false as const, status: 404, error: "repo_not_open" };
  }
  const externalKey = normalizeExternalKey(args.externalKey);
  if (externalKey) {
    const prior = await ctx.db
      .query("work_items")
      .withIndex("by_tenant_project_externalKey", (q) =>
        q
          .eq("tenant", tenant)
          .eq("projectId", projectSlug)
          .eq("externalKey", externalKey),
      )
      .first();
    // The key is taken, by work the caller may not know about.
    if (prior && inRepo(shut)(prior)) {
      return { ok: false as const, status: 409, error: "external_key_in_use" };
    }
    if (prior) {
      const { all } = await buildDepGraph(ctx, tenant);
      const view = enrichItems(all, shut).find((x) => x.itemId === prior.itemId)!;
      return {
        ok: true as const,
        status: 200,
        created: false,
        item: view,
        message: `${prior.itemId} already exists`,
      };
    }
  }

  const title = sanitizeOneLine(args.title, 160);
  if (!title) {
    return { ok: false as const, status: 400, error: "title_required" };
  }
  const priority = normalizePriority(args.priority);
  if (priority === null) {
    return { ok: false as const, status: 400, error: "invalid_priority" };
  }
  const state = args.state ?? "backlog";
  if (!isWorkItemState(state)) {
    return { ok: false as const, status: 400, error: "invalid_state" };
  }

  let milestoneId: string | undefined;
  if (args.milestoneId) {
    const msSlug = normalizeSlug(args.milestoneId);
    if (!msSlug) {
      return { ok: false as const, status: 400, error: "invalid_milestone_id" };
    }
    const ms = await ctx.db
      .query("milestones")
      .withIndex("by_tenant_project_milestoneId", (q) =>
        q.eq("tenant", tenant).eq("projectId", projectSlug).eq("milestoneId", msSlug),
      )
      .first();
    if (!ms) {
      return { ok: false as const, status: 400, error: "milestone_not_found" };
    }
    milestoneId = ms.milestoneId;
  }

  const { all, byId } = await buildDepGraph(ctx, tenant);
  const dependsOn = normalizeIdList(args.dependsOn);
  for (const depId of dependsOn) {
    if (!byId.has(depId) || inRepo(shut)(byId.get(depId)!)) {
      return {
        ok: false as const,
        status: 400,
        error: "dependency_not_found",
        dependency: depId,
      };
    }
  }

  await ensurePersonAndActor(ctx, { login, actor: args.actor, now, tenant });

  const projectItems = all.filter((r) => r.projectId === projectSlug);
  const rank =
    args.rank !== undefined
      ? args.rank
      : projectItems.reduce((mx, r) => Math.max(mx, r.rank), 0) + 100;
  const repo = args.repo ? normalizeRepo(args.repo) : undefined;
  const itemId = await allocateWorkItemId(ctx);
  const completedAt = state === "done" ? now : undefined;
  const completedBy = state === "done" ? args.actor : undefined;

  const docId = await ctx.db.insert("work_items", {
    tenant,
    itemId,
    projectId: projectSlug,
    milestoneId,
    repo,
    title,
    description: normalizeDescription(args.description),
    state,
    priority,
    rank,
    size: args.size,
    labels: normalizeLabels(args.labels),
    claimVersion: 1,
    blockedReason: args.blockedReason
      ? sanitizeOneLine(args.blockedReason, 240)
      : undefined,
    dependsOn,
    linkedIntentIds: normalizeIdList(args.linkedIntentIds),
    linkedAskIds: normalizeIdList(args.linkedAskIds),
    linkedPrUrls: normalizeUrlList(args.linkedPrUrls),
    linkedLandingIds: [],
    externalKey,
    externalRef: args.externalRef ? sanitizeOneLine(args.externalRef, 160) : undefined,
    completedAt,
    completedBy,
    createdBy: args.actor,
    updatedBy: args.actor,
    createdAt: now,
    updatedAt: now,
  });

  if (repo && !project.repos.includes(repo)) {
    await ctx.db.patch(project._id, {
      repos: [...project.repos, repo],
      updatedAt: now,
      updatedBy: args.actor,
    });
  } else {
    await ctx.db.patch(project._id, { updatedAt: now, updatedBy: args.actor });
  }

  const created = (await ctx.db.get(docId))!;
  await appendEvent(ctx, {
    at: now,
    actor: args.actor,
    type: "project.item.created",
    tenant,
    payload: {
      tenant,
      projectId: projectSlug,
      itemId,
      priority,
      state,
      externalKey,
    },
  });

  const view = enrichItems([...all, created], shut).find((x) => x.itemId === itemId)!;
  return {
    ok: true as const,
    status: 200,
    created: true,
    item: view,
    message: `${itemId} created (${priorityLabel(priority)} ${state})`,
  };
}

/**
 * The older doors keep the same rule as the shared actions: a run that started
 * by itself is not moved or closed by a session that only shares its name, and
 * whatever a run still sends after the work moved on is refused.
 */
function refuseForRun(item: Doc<"work_items">, c: { login: string; now: number; claim?: Claim; person?: boolean; force?: boolean }, moves: boolean) {
  const run = runOf(item), no = (error: string) => ({ ok: false as const, status: 409, error, ownerLogin: item.ownerLogin, ownerActor: item.ownerActor, claimVersion: item.claimVersion });
  if (isStale(item, c)) return no("moved_on");
  if (!run || !moves || c.person || isRun(run, item, c) || !reachable(run, c.now)) return null;
  // Its own person may move it on purpose. Anyone else asks first: lattice item request.
  return c.force && item.ownerLogin === c.login ? null : no("still_working");
}

export async function changeItemCore(
  ctx: MutationCtx,
  args: {
    tenant: string;
    actor: string;
    login: string;
    itemId: string;
    claim?: Claim;
    expectedVersion?: number;
    title?: string;
    description?: string | null;
    repo?: string | null;
    milestoneId?: string | null;
    state?: WorkItemState;
    priority?: number | string;
    rank?: number;
    size?: "S" | "M" | "L" | null;
    labels?: string[];
    dependsOn?: string[];
    blockedReason?: string | null;
    completedSummary?: string | null;
    ownerLogin?: string | null;
    force?: boolean;
    addPrUrls?: string[];
    addIntentIds?: string[];
    addAskIds?: string[];
    addLandingIds?: string[];
    externalRef?: string | null;
    /** A signed-in person, who may close it on their own judgement. */
    person?: boolean;
    now?: number;
  },
) {
  const now = args.now ?? Date.now();
  const tenant = args.tenant.trim().toLowerCase();
  const login = normalizeLogin(args.login);

  const item = await ctx.db
    .query("work_items")
    .withIndex("by_itemId", (q) => q.eq("itemId", args.itemId))
    .first();
  const shut = await shutRepos(ctx, { tenant, login, now });
  if (!item || item.tenant !== tenant || inRepo(shut)(item)) {
    return { ok: false as const, status: 404, error: "not_found" };
  }

  if (
    args.expectedVersion !== undefined &&
    item.claimVersion !== args.expectedVersion
  ) {
    const { all } = await buildDepGraph(ctx, tenant);
    const view = enrichItems(all, shut).find((x) => x.itemId === item.itemId)!;
    return {
      ok: false as const,
      status: 409,
      error: "version_conflict",
      claimVersion: item.claimVersion,
      item: view,
    };
  }

  // Ownership protection: closing or reassigning another owner's claimed item requires force: true.
  const ownedByOther = Boolean(item.ownerLogin && item.ownerLogin !== login);
  const changingOwner =
    args.ownerLogin !== undefined &&
    (args.ownerLogin === null
      ? item.ownerLogin !== undefined
      : normalizeLogin(args.ownerLogin) !== item.ownerLogin);
  const closingByOther =
    args.state !== undefined &&
    isClosedState(args.state) &&
    !isClosedState(item.state);

  if (ownedByOther && (changingOwner || closingByOther) && !args.force) {
    return {
      ok: false as const,
      status: 403,
      error: "not_owner",
      ownerLogin: item.ownerLogin,
      ownerActor: item.ownerActor,
    };
  }

  const busy = refuseForRun(item, { ...args, login, now }, changingOwner || (args.state !== undefined && args.state !== item.state));
  if (busy) return busy;

  if (args.repo && shut.has(normalizeRepo(args.repo))) {
    return { ok: false as const, status: 404, error: "repo_not_open" };
  }

  const nextState = args.state ?? item.state;
  if (!isWorkItemState(nextState)) {
    return { ok: false as const, status: 400, error: "invalid_state" };
  }
  if (nextState === "done" && item.state !== "done" && !args.person) {
    const description = args.description === undefined ? item.description : normalizeDescription(args.description ?? undefined);
    const { unresolved } = await coverageFor(ctx, { ...item, title: args.title ?? item.title, description });
    if (unresolved.length) {
      return { ok: false as const, status: 409, error: "parts_unresolved", unresolved };
    }
  }

  let nextPriority = item.priority;
  if (args.priority !== undefined) {
    const p = normalizePriority(args.priority);
    if (p === null) {
      return { ok: false as const, status: 400, error: "invalid_priority" };
    }
    nextPriority = p;
  }

  let nextTitle = item.title;
  if (args.title !== undefined) {
    const cleaned = sanitizeOneLine(args.title, 160);
    if (!cleaned) {
      return { ok: false as const, status: 400, error: "title_required" };
    }
    nextTitle = cleaned;
  }

  let nextMilestoneId = item.milestoneId;
  if (args.milestoneId !== undefined) {
    if (args.milestoneId === null || args.milestoneId === "" || args.milestoneId === "none") {
      nextMilestoneId = undefined;
    } else {
      const msSlug = normalizeSlug(args.milestoneId);
      if (!msSlug) {
        return { ok: false as const, status: 400, error: "invalid_milestone_id" };
      }
      const ms = await ctx.db
        .query("milestones")
        .withIndex("by_tenant_project_milestoneId", (q) =>
          q
            .eq("tenant", tenant)
            .eq("projectId", item.projectId)
            .eq("milestoneId", msSlug),
        )
        .first();
      if (!ms) {
        return { ok: false as const, status: 400, error: "milestone_not_found" };
      }
      nextMilestoneId = ms.milestoneId;
    }
  }

  const { all, byId, graph } = await buildDepGraph(ctx, tenant);
  let nextDeps = item.dependsOn;
  if (args.dependsOn !== undefined) {
    const hidden = item.dependsOn.filter((id) => byId.has(id) && inRepo(shut)(byId.get(id)!));
    nextDeps = normalizeIdList(args.dependsOn);
    for (const depId of nextDeps) {
      if (!byId.has(depId) || inRepo(shut)(byId.get(depId)!)) {
        return {
          ok: false as const,
          status: 400,
          error: "dependency_not_found",
          dependency: depId,
        };
      }
    }
    // The caller was never told of these, so leaving them out does not remove them.
    nextDeps = [...nextDeps, ...hidden];
    if (hasDependencyCycle(item.itemId, nextDeps, graph)) {
      return { ok: false as const, status: 400, error: "dependency_cycle" };
    }
  }

  await ensurePersonAndActor(ctx, { login, actor: args.actor, now, tenant });

  let nextOwnerLogin = item.ownerLogin;
  let nextOwnerActor = item.ownerActor;
  let nextClaimedAt = item.claimedAt;
  let nextClaimLeaseUntil = item.claimLeaseUntil;
  if (args.ownerLogin !== undefined) {
    if (args.ownerLogin === null || args.ownerLogin === "" || args.ownerLogin === "unassigned") {
      nextOwnerLogin = undefined;
      nextOwnerActor = undefined;
      nextClaimedAt = undefined;
      nextClaimLeaseUntil = undefined;
    } else {
      const targetLogin = normalizeLogin(args.ownerLogin);
      nextOwnerLogin = targetLogin;
      nextOwnerActor =
        targetLogin === login ? args.actor : `${targetLogin}/assigned`;
      nextClaimedAt = now;
      nextClaimLeaseUntil = undefined;
    }
  }

  let nextCompletedAt = item.completedAt;
  let nextCompletedBy = item.completedBy;
  if (nextState === "done" && item.state !== "done") {
    nextCompletedAt = now;
    nextCompletedBy = args.actor;
  } else if (nextState !== "done" && item.state === "done") {
    nextCompletedAt = undefined;
    nextCompletedBy = undefined;
  }

  const nextRepo =
    args.repo === undefined
      ? item.repo
      : args.repo === null || args.repo === "" || args.repo === "none"
        ? undefined
        : normalizeRepo(args.repo);

  const nextPrUrls = normalizeUrlList([
    ...item.linkedPrUrls,
    ...(args.addPrUrls ?? []),
  ]);
  const nextIntentIds = normalizeIdList([
    ...item.linkedIntentIds,
    ...(args.addIntentIds ?? []),
  ]);
  const nextAskIds = normalizeIdList([
    ...item.linkedAskIds,
    ...(args.addAskIds ?? []),
  ]);
  const nextLandingIds = normalizeIdList([
    ...item.linkedLandingIds,
    ...(args.addLandingIds ?? []),
  ]);

  if (nextOwnerActor !== item.ownerActor || (isClosedState(nextState) && !isClosedState(item.state))) await endAttempt(ctx, { tenant, login, actor: args.actor, now }, item, { how: nextState === "done" ? "finished" : "moved", to: nextOwnerActor !== item.ownerActor ? nextOwnerActor : undefined });
  // A new priority sorts the list of the team. The project keeps the order its people see.
  if (nextPriority !== item.priority || (args.rank !== undefined && args.rank !== item.rank)) await keepPlan(ctx, tenant, item.projectId);
  await ctx.db.patch(item._id, {
    title: nextTitle,
    description:
      args.description === undefined
        ? item.description
        : args.description === null
          ? undefined
          : normalizeDescription(args.description),
    repo: nextRepo,
    milestoneId: nextMilestoneId,
    state: nextState,
    priority: nextPriority,
    rank: args.rank !== undefined ? args.rank : item.rank,
    size: args.size === undefined ? item.size : args.size === null ? undefined : args.size,
    labels: args.labels !== undefined ? normalizeLabels(args.labels) : item.labels,
    dependsOn: nextDeps,
    blockedReason:
      args.blockedReason === undefined
        ? nextState !== "blocked"
          ? undefined
          : item.blockedReason
        : args.blockedReason === null
          ? undefined
          : sanitizeOneLine(args.blockedReason, 240),
    completedSummary:
      args.completedSummary === undefined
        ? item.completedSummary
        : args.completedSummary === null
          ? undefined
          : sanitizeOneLine(args.completedSummary, 240),
    // Opened again: what was shown before has to be shown again.
    ...(item.state === "done" && nextState !== "done" ? { evidence: undefined } : {}),
    ownerLogin: nextOwnerLogin,
    ownerActor: nextOwnerActor,
    ...(nextOwnerActor !== item.ownerActor ? { byHand: undefined } : {}),
    ...(item.state === "blocked" && nextState !== "blocked" ? { tries: undefined } : {}),
    claimedAt: nextClaimedAt,
    claimLeaseUntil: nextClaimLeaseUntil,
    claimVersion: item.claimVersion + 1,
    completedAt: nextCompletedAt,
    completedBy: nextCompletedBy,
    linkedPrUrls: nextPrUrls,
    linkedIntentIds: nextIntentIds,
    linkedAskIds: nextAskIds,
    linkedLandingIds: nextLandingIds,
    externalRef:
      args.externalRef === undefined
        ? item.externalRef
        : args.externalRef === null
          ? undefined
          : sanitizeOneLine(args.externalRef, 160),
    updatedBy: args.actor,
    updatedAt: now,
  });

  const updated = (await ctx.db.get(item._id))!;
  await appendEvent(ctx, {
    at: now,
    actor: args.actor,
    type: "project.item.updated",
    tenant,
    payload: {
      tenant,
      projectId: item.projectId,
      itemId: item.itemId,
      state: updated.state,
      priority: updated.priority,
      ownerLogin: updated.ownerLogin,
      claimVersion: updated.claimVersion,
    },
  });

  const nextAll = all.map((r) => (r._id === updated._id ? updated : r));
  const view = enrichItems(nextAll, shut).find((x) => x.itemId === item.itemId)!;
  return {
    ok: true as const,
    status: 200,
    item: view,
    message: `${item.itemId} updated (${priorityLabel(updated.priority)} ${updated.state})`,
  };
}

export async function claimItemCore(
  ctx: MutationCtx,
  args: {
    tenant: string;
    actor: string;
    login: string;
    itemId: string;
    claim?: Claim;
    /** A signed-in person, who may always move work. */
    person?: boolean;
    expectedVersion?: number;
    force?: boolean;
    allowBlocked?: boolean;
    leaseMinutes?: number;
    startIntent?: boolean;
    branch?: string;
    repo?: string;
    now?: number;
  },
) {
  const now = args.now ?? Date.now();
  const tenant = args.tenant.trim().toLowerCase();
  const login = normalizeLogin(args.login);

  const item = await ctx.db
    .query("work_items")
    .withIndex("by_itemId", (q) => q.eq("itemId", args.itemId))
    .first();
  const shut = await shutRepos(ctx, { tenant, login, now });
  if (!item || item.tenant !== tenant || inRepo(shut)(item)) {
    return { ok: false as const, status: 404, error: "not_found" };
  }

  const { all, byId } = await buildDepGraph(ctx, tenant);
  const currentView = enrichItems(all, shut).find((x) => x.itemId === item.itemId)!;

  if (isClosedState(item.state)) {
    return {
      ok: false as const,
      status: 409,
      error: "item_closed",
      state: item.state,
      item: currentView,
    };
  }

  if (
    args.expectedVersion !== undefined &&
    item.claimVersion !== args.expectedVersion
  ) {
    return {
      ok: false as const,
      status: 409,
      error: "version_conflict",
      claimVersion: item.claimVersion,
      item: currentView,
    };
  }

  const busy = refuseForRun(item, { ...args, login, now }, true);
  if (busy) return { ...busy, item: currentView };

  // Same-actor idempotent replay.
  if (item.ownerActor === args.actor) {
    await ensurePersonAndActor(ctx, { login, actor: args.actor, now, tenant });
    return {
      ok: true as const,
      status: 200,
      claimed: true,
      alreadyOwned: true,
      item: currentView,
      message: `${item.itemId} already claimed by ${args.actor}`,
    };
  }

  // Pending named handoff: allow the named recipient to accept from their
  // normal authenticated CLI/agent without force, while preserving all other
  // competing-claim, ownership, version, and dependency guards.
  const isPendingNamedHandoffForCaller =
    item.ownerLogin === login &&
    item.ownerActor === `${login}/handoff` &&
    item.handoffTo === login;

  // Competing actor guard.
  if ((item.ownerActor || item.ownerLogin) && !isPendingNamedHandoffForCaller) {
    if (!args.force) {
      return {
        ok: false as const,
        status: 409,
        error: "already_claimed",
        ownerLogin: item.ownerLogin,
        ownerActor: item.ownerActor,
        claimedAt: item.claimedAt,
        claimVersion: item.claimVersion,
        item: currentView,
      };
    }
    if (args.expectedVersion === undefined) {
      return {
        ok: false as const,
        status: 400,
        error: "expected_version_required_for_force",
        claimVersion: item.claimVersion,
      };
    }
  }

  // The view leaves out closed work, which holds this up all the same.
  if (item.dependsOn.some((depId) => byId.get(depId)?.state !== "done") && !args.allowBlocked) {
    return {
      ok: false as const,
      status: 409,
      error: "unmet_dependencies",
      unmetDependencies: currentView.unmetDependencies,
      item: currentView,
    };
  }

  await ensurePersonAndActor(ctx, { login, actor: args.actor, now, tenant });

  const nextState: WorkItemState =
    item.state === "backlog" || item.state === "ready"
      ? "in_progress"
      : item.state;
  const leaseUntil =
    args.leaseMinutes && args.leaseMinutes > 0
      ? now + Math.min(args.leaseMinutes, 7 * 24 * 60) * 60_000
      : undefined;

  let startedIntent: Doc<"intents"> | undefined;
  let nextLinkedIntentIds = item.linkedIntentIds;
  if (args.startIntent) {
    const project = await ctx.db
      .query("projects")
      .withIndex("by_tenant_projectId", (q) =>
        q.eq("tenant", tenant).eq("projectId", item.projectId),
      )
      .first();
    const repo =
      (args.repo ? normalizeRepo(args.repo) : undefined) ??
      item.repo ??
      project?.repos[0];
    if (repo) {
      const intentId = await allocateIntentId(ctx);
      const branch = args.branch ? sanitizeOneLine(args.branch, 120) : undefined;
      const what = sanitizeOneLine(item.title, 120);
      const source =
        parseActor(args.actor).agent === "steward" ? "steward" : "cli";
      const intentDocId = await ctx.db.insert("intents", {
        intentId,
        actor: args.actor,
        login,
        repo,
        areas: item.labels,
        what,
        size: item.size ?? "M",
        branch,
        files: [],
        task: item.externalKey ?? item.itemId,
        workItemId: item.itemId,
        tenant,
        source,
        state: "live",
        createdAt: now,
        touchedAt: now,
        quietAt: now + QUIET_AFTER_MS,
        expiresAt: now + EXPIRE_AFTER_TOUCH_MS,
      });
      startedIntent = (await ctx.db.get(intentDocId))!;
      await appendEvent(ctx, {
        at: now,
        actor: args.actor,
        type: "intent.posted",
        tenant,
        payload: {
          intentId,
          repo,
          what,
          size: startedIntent.size,
          branch,
          workItemId: item.itemId,
          source,
          refreshed: false,
        },
      });
      await recomputeOverlapsForIntent(ctx, startedIntent, now);
      nextLinkedIntentIds = normalizeIdList([...item.linkedIntentIds, intentId]);
    }
  }

  await endAttempt(ctx, { tenant, login, actor: args.actor, now }, item, { how: "moved", to: args.actor });
  await ctx.db.patch(item._id, {
    ownerLogin: login,
    ownerActor: args.actor,
    byHand: undefined,
    claimedAt: now,
    claimLeaseUntil: leaseUntil,
    claimVersion: item.claimVersion + 1,
    state: nextState,
    linkedIntentIds: nextLinkedIntentIds,
    updatedBy: args.actor,
    updatedAt: now,
  });

  const updated = (await ctx.db.get(item._id))!;
  await appendEvent(ctx, {
    at: now,
    actor: args.actor,
    type: "project.item.claimed",
    tenant,
    payload: {
      tenant,
      projectId: item.projectId,
      itemId: item.itemId,
      previousOwner: item.ownerActor,
      forced: Boolean(args.force && item.ownerActor && !isPendingNamedHandoffForCaller),
      claimVersion: updated.claimVersion,
      intentId: startedIntent?.intentId,
    },
  });

  const nextAll = all.map((r) => (r._id === updated._id ? updated : r));
  const view = enrichItems(nextAll, shut).find((x) => x.itemId === item.itemId)!;
  return {
    ok: true as const,
    status: 200,
    claimed: true,
    alreadyOwned: false,
    item: view,
    intent: startedIntent,
    message: startedIntent
      ? `${item.itemId} claimed by ${args.actor} (intent ${startedIntent.intentId})`
      : `${item.itemId} claimed by ${args.actor}`,
  };
}

export async function releaseItemCore(
  ctx: MutationCtx,
  args: {
    tenant: string;
    actor: string;
    login: string;
    itemId: string;
    claim?: Claim;
    /** A signed-in person, who may always move work. */
    person?: boolean;
    nextState?: WorkItemState;
    blockedReason?: string;
    expectedVersion?: number;
    now?: number;
  },
) {
  const now = args.now ?? Date.now();
  const tenant = args.tenant.trim().toLowerCase();
  const login = normalizeLogin(args.login);

  const item = await ctx.db
    .query("work_items")
    .withIndex("by_itemId", (q) => q.eq("itemId", args.itemId))
    .first();
  const shut = await shutRepos(ctx, { tenant, login, now });
  if (!item || item.tenant !== tenant || inRepo(shut)(item)) {
    return { ok: false as const, status: 404, error: "not_found" };
  }

  const { all } = await buildDepGraph(ctx, tenant);
  const currentView = enrichItems(all, shut).find((x) => x.itemId === item.itemId)!;

  if (
    args.expectedVersion !== undefined &&
    item.claimVersion !== args.expectedVersion
  ) {
    return {
      ok: false as const,
      status: 409,
      error: "version_conflict",
      claimVersion: item.claimVersion,
      item: currentView,
    };
  }

  if (!item.ownerLogin && !item.ownerActor) {
    return {
      ok: true as const,
      status: 200,
      released: false,
      item: currentView,
      message: `${item.itemId} is already unassigned`,
    };
  }

  if (item.ownerLogin !== login) {
    return {
      ok: false as const,
      status: 403,
      error: "not_owner",
      ownerLogin: item.ownerLogin,
      ownerActor: item.ownerActor,
    };
  }

  const busy = refuseForRun(item, { ...args, login, now }, true);
  if (busy) return busy;

  const nextState = args.nextState ?? "ready";
  if (
    nextState !== "backlog" &&
    nextState !== "ready" &&
    nextState !== "blocked"
  ) {
    return { ok: false as const, status: 400, error: "invalid_release_state" };
  }

  await ensurePersonAndActor(ctx, { login, actor: args.actor, now, tenant });

  await endAttempt(ctx, { tenant, login, actor: args.actor, now }, item, { how: "stopped" });
  await ctx.db.patch(item._id, {
    ownerLogin: undefined,
    ownerActor: undefined,
    byHand: undefined,
    ...(item.state === "blocked" && nextState !== "blocked" ? { tries: undefined } : {}),
    claimedAt: undefined,
    claimLeaseUntil: undefined,
    claimVersion: item.claimVersion + 1,
    state: nextState,
    blockedReason:
      nextState === "blocked" && args.blockedReason
        ? sanitizeOneLine(args.blockedReason, 240)
        : nextState === "blocked"
          ? item.blockedReason
          : undefined,
    updatedBy: args.actor,
    updatedAt: now,
  });

  const updated = (await ctx.db.get(item._id))!;
  await appendEvent(ctx, {
    at: now,
    actor: args.actor,
    type: "project.item.released",
    tenant,
    payload: {
      tenant,
      projectId: item.projectId,
      itemId: item.itemId,
      nextState,
      claimVersion: updated.claimVersion,
    },
  });

  const nextAll = all.map((r) => (r._id === updated._id ? updated : r));
  const view = enrichItems(nextAll, shut).find((x) => x.itemId === item.itemId)!;
  return {
    ok: true as const,
    status: 200,
    released: true,
    item: view,
    message: `${item.itemId} released (${nextState})`,
  };
}

export async function handoffItemCore(
  ctx: MutationCtx,
  args: {
    tenant: string;
    actor: string;
    login: string;
    itemId: string;
    claim?: Claim;
    /** A signed-in person, who may always move work. */
    person?: boolean;
    note: string;
    to?: string | null;
    nextState?: WorkItemState;
    blockedReason?: string;
    expectedVersion?: number;
    force?: boolean;
    addPrUrls?: string[];
    addIntentIds?: string[];
    addAskIds?: string[];
    now?: number;
  },
) {
  const now = args.now ?? Date.now();
  const tenant = args.tenant.trim().toLowerCase();
  const login = normalizeLogin(args.login);
  const note = sanitizeOneLine(args.note, 400);
  if (!note) {
    return { ok: false as const, status: 400, error: "note_required" };
  }

  const item = await ctx.db
    .query("work_items")
    .withIndex("by_itemId", (q) => q.eq("itemId", args.itemId))
    .first();
  const shut = await shutRepos(ctx, { tenant, login, now });
  if (!item || item.tenant !== tenant || inRepo(shut)(item)) {
    return { ok: false as const, status: 404, error: "not_found" };
  }

  const { all } = await buildDepGraph(ctx, tenant);
  const currentView = enrichItems(all, shut).find((x) => x.itemId === item.itemId)!;

  if (isClosedState(item.state)) {
    return {
      ok: false as const,
      status: 409,
      error: "item_closed",
      state: item.state,
      item: currentView,
    };
  }

  if (
    args.expectedVersion !== undefined &&
    item.claimVersion !== args.expectedVersion
  ) {
    return {
      ok: false as const,
      status: 409,
      error: "version_conflict",
      claimVersion: item.claimVersion,
      item: currentView,
    };
  }

  if (item.ownerLogin && item.ownerLogin !== login) {
    if (!args.force) {
      return {
        ok: false as const,
        status: 403,
        error: "not_owner",
        ownerLogin: item.ownerLogin,
        ownerActor: item.ownerActor,
      };
    }
    if (args.expectedVersion === undefined) {
      return {
        ok: false as const,
        status: 400,
        error: "expected_version_required_for_force",
        claimVersion: item.claimVersion,
      };
    }
  }

  const busy = refuseForRun(item, { ...args, login, now }, true);
  if (busy) return busy;

  const rawTo = args.to?.trim();
  const toUnassigned =
    !rawTo || rawTo.toLowerCase() === "unassigned";
  const targetLogin = toUnassigned ? undefined : normalizeLogin(rawTo!);
  const nextState: WorkItemState =
    args.nextState ??
    (toUnassigned
      ? "ready"
      : item.state === "backlog" || item.state === "ready"
        ? "in_progress"
        : item.state);
  if (!isWorkItemState(nextState) || isClosedState(nextState)) {
    return { ok: false as const, status: 400, error: "invalid_state" };
  }

  await ensurePersonAndActor(ctx, { login, actor: args.actor, now, tenant });

  await endAttempt(ctx, { tenant, login, actor: args.actor, now }, item, { how: "handed", last: note });
  await ctx.db.patch(item._id, {
    ownerLogin: targetLogin,
    ownerActor: targetLogin ? `${targetLogin}/handoff` : undefined,
    byHand: undefined,
    ...(item.state === "blocked" && nextState !== "blocked" ? { tries: undefined } : {}),
    claimedAt: targetLogin ? now : undefined,
    claimLeaseUntil: undefined,
    state: nextState,
    blockedReason:
      nextState === "blocked" && args.blockedReason
        ? sanitizeOneLine(args.blockedReason, 240)
        : nextState === "blocked"
          ? item.blockedReason
          : undefined,
    handoffNote: note,
    handoffBy: args.actor,
    handoffTo: targetLogin ?? "unassigned",
    handoffAt: now,
    linkedPrUrls: normalizeUrlList([
      ...item.linkedPrUrls,
      ...(args.addPrUrls ?? []),
    ]),
    linkedIntentIds: normalizeIdList([
      ...item.linkedIntentIds,
      ...(args.addIntentIds ?? []),
    ]),
    linkedAskIds: normalizeIdList([
      ...item.linkedAskIds,
      ...(args.addAskIds ?? []),
    ]),
    claimVersion: item.claimVersion + 1,
    updatedBy: args.actor,
    updatedAt: now,
  });

  const updated = (await ctx.db.get(item._id))!;
  await appendEvent(ctx, {
    at: now,
    actor: args.actor,
    type: "project.item.handoff",
    tenant,
    payload: {
      tenant,
      projectId: item.projectId,
      itemId: item.itemId,
      to: targetLogin ?? "unassigned",
      nextState,
      note,
      claimVersion: updated.claimVersion,
    },
  });

  const nextAll = all.map((r) => (r._id === updated._id ? updated : r));
  const view = enrichItems(nextAll, shut).find((x) => x.itemId === item.itemId)!;
  return {
    ok: true as const,
    status: 200,
    item: view,
    handoff: {
      itemId: item.itemId,
      fromActor: args.actor,
      to: targetLogin ?? "unassigned",
      note,
      at: now,
    },
    message: `${item.itemId} handed off to ${targetLogin ?? "unassigned"} (${nextState})`,
  };
}

export interface SyncPayloadInput {
  schemaVersion: string;
  dryRun?: boolean;
  mode?: "upsert" | "create_only";
  forceOwners?: boolean;
  expectedRevision?: number;
  expectedVisionRevision?: number;
  project: {
    projectId: string;
    name: string;
    summary?: string;
    status?: ProjectStatus;
    repos?: string[];
    lead?: string;
    targetDate?: string;
    vision?: ProjectVision;
  };
  milestones?: Array<{
    milestoneId: string;
    title: string;
    summary?: string;
    status?: MilestoneStatus;
    order?: number;
    targetDate?: string;
  }>;
  items?: Array<{
    itemId?: string;
    externalKey?: string;
    externalRef?: string;
    title: string;
    description?: string;
    repo?: string;
    milestoneId?: string;
    state?: WorkItemState;
    priority?: number | string;
    rank?: number;
    size?: "S" | "M" | "L";
    labels?: string[];
    dependsOn?: string[];
    ownerLogin?: string;
    blockedReason?: string;
    completedSummary?: string;
    handoffNote?: string;
    linkedPrUrls?: string[];
    linkedIntentIds?: string[];
    linkedAskIds?: string[];
  }>;
}

const SYNC_TOP_KEYS = new Set([
  "schemaVersion",
  "dryRun",
  "mode",
  "forceOwners",
  "expectedRevision",
  "expectedVisionRevision",
  "project",
  "milestones",
  "items",
]);
const SYNC_PROJECT_KEYS = new Set([
  "projectId",
  "name",
  "summary",
  "status",
  "repos",
  "lead",
  "targetDate",
  "vision",
]);
const SYNC_MILESTONE_KEYS = new Set([
  "milestoneId",
  "title",
  "summary",
  "status",
  "order",
  "targetDate",
]);
const SYNC_ITEM_KEYS = new Set([
  "itemId",
  "externalKey",
  "externalRef",
  "title",
  "description",
  "repo",
  "milestoneId",
  "state",
  "priority",
  "rank",
  "size",
  "labels",
  "dependsOn",
  "ownerLogin",
  "blockedReason",
  "completedSummary",
  "handoffNote",
  "linkedPrUrls",
  "linkedIntentIds",
  "linkedAskIds",
]);

export async function syncProjectCore(
  ctx: MutationCtx,
  args: {
    tenant: string;
    actor: string;
    login: string;
    payload: SyncPayloadInput;
    person?: boolean;
    now?: number;
  },
) {
  const now = args.now ?? Date.now();
  const tenant = args.tenant.trim().toLowerCase();
  const login = normalizeLogin(args.login);
  const payload = args.payload;

  if (payload.schemaVersion !== PROJECT_CONTRACT_VERSION) {
    return {
      ok: false as const,
      status: 400,
      error: "unsupported_schema_version",
      expected: PROJECT_CONTRACT_VERSION,
    };
  }
  // Strict unknown-field validation across the full portable sync payload.
  const unsupported: string[] = [
    ...findUnsupportedFields(payload as unknown as Record<string, unknown>, SYNC_TOP_KEYS),
    ...findUnsupportedFields(
      payload.project as unknown as Record<string, unknown>,
      SYNC_PROJECT_KEYS,
      "project",
    ),
  ];
  const visNorm = normalizeVisionInput(payload.project.vision, "project.vision");
  unsupported.push(...visNorm.unsupportedFields);
  for (let i = 0; i < (payload.milestones ?? []).length; i++) {
    unsupported.push(
      ...findUnsupportedFields(
        payload.milestones![i] as unknown as Record<string, unknown>,
        SYNC_MILESTONE_KEYS,
        `milestones[${i}]`,
      ),
    );
  }
  for (let i = 0; i < (payload.items ?? []).length; i++) {
    unsupported.push(
      ...findUnsupportedFields(
        payload.items![i] as unknown as Record<string, unknown>,
        SYNC_ITEM_KEYS,
        `items[${i}]`,
      ),
    );
  }
  if (unsupported.length > 0) {
    return {
      ok: false as const,
      status: 400,
      error: "unsupported_fields",
      unsupportedFields: unsupported,
    };
  }
  if (visNorm.invalid) {
    return { ok: false as const, status: 400, error: "invalid_vision" };
  }
  const mode = payload.mode ?? "upsert";
  if (mode !== "upsert" && mode !== "create_only") {
    return { ok: false as const, status: 400, error: "invalid_mode" };
  }
  const dryRun = payload.dryRun === true;

  const projectSlug = normalizeSlug(payload.project.projectId);
  if (!projectSlug) {
    return { ok: false as const, status: 400, error: "invalid_project_id" };
  }
  const projectName = sanitizeOneLine(payload.project.name, 120);
  if (!projectName) {
    return { ok: false as const, status: 400, error: "name_required" };
  }
  const projectStatus = payload.project.status ?? "active";
  if (!isProjectStatus(projectStatus)) {
    return { ok: false as const, status: 400, error: "invalid_status" };
  }
  const projectTargetDate = normalizeTargetDate(payload.project.targetDate);
  if (projectTargetDate === null) {
    return { ok: false as const, status: 400, error: "invalid_target_date" };
  }

  const milestonesIn = payload.milestones ?? [];
  const itemsIn = payload.items ?? [];

  // Validate milestones up-front
  const milestoneIdsInPayload = new Set<string>();
  for (const m of milestonesIn) {
    const msSlug = normalizeSlug(m.milestoneId);
    if (!msSlug) {
      return { ok: false as const, status: 400, error: "invalid_milestone_id" };
    }
    if (!sanitizeOneLine(m.title, 120)) {
      return { ok: false as const, status: 400, error: "title_required" };
    }
    if (m.status && !isMilestoneStatus(m.status)) {
      return { ok: false as const, status: 400, error: "invalid_status" };
    }
    if (normalizeTargetDate(m.targetDate) === null) {
      return { ok: false as const, status: 400, error: "invalid_target_date" };
    }
    milestoneIdsInPayload.add(msSlug);
  }

  const existingProject = await ctx.db
    .query("projects")
    .withIndex("by_tenant_projectId", (q) =>
      q.eq("tenant", tenant).eq("projectId", projectSlug),
    )
    .first();
  if (existingProject) {
    const curProjRev = existingProject.projectRevision ?? 1;
    const curVisRev = existingProject.visionRevision ?? (existingProject.vision ? 1 : 0);
    if (
      payload.expectedRevision !== undefined &&
      curProjRev !== payload.expectedRevision
    ) {
      return {
        ok: false as const,
        status: 409,
        error: "revision_conflict",
        projectRevision: curProjRev,
      };
    }
    if (
      payload.expectedVisionRevision !== undefined &&
      curVisRev !== payload.expectedVisionRevision
    ) {
      return {
        ok: false as const,
        status: 409,
        error: "vision_revision_conflict",
        visionRevision: curVisRev,
        vision: existingProject.vision,
      };
    }
  }
  const existingMilestones = await ctx.db
    .query("milestones")
    .withIndex("by_tenant_project", (q) =>
      q.eq("tenant", tenant).eq("projectId", projectSlug),
    )
    .collect();
  const existingMilestoneSet = new Set(existingMilestones.map((m) => m.milestoneId));

  const allTenantItems = await ctx.db
    .query("work_items")
    .withIndex("by_tenant_project", (q) => q.eq("tenant", tenant))
    .collect();
  const shut = await shutRepos(ctx, { tenant, login, now });
  const projectItems = allTenantItems.filter((r) => r.projectId === projectSlug);
  const existingByItemId = new Map(allTenantItems.map((r) => [r.itemId, r]));
  const existingByExternalKey = new Map<string, Doc<"work_items">>();
  for (const r of projectItems) {
    if (r.externalKey) existingByExternalKey.set(r.externalKey, r);
  }

  // Validate items up-front
  for (const it of itemsIn) {
    if (!sanitizeOneLine(it.title, 160)) {
      return { ok: false as const, status: 400, error: "title_required" };
    }
    if (normalizePriority(it.priority) === null) {
      return { ok: false as const, status: 400, error: "invalid_priority" };
    }
    if (it.state && !isWorkItemState(it.state)) {
      return { ok: false as const, status: 400, error: "invalid_state" };
    }
    if (it.milestoneId) {
      const msSlug = normalizeSlug(it.milestoneId);
      if (
        !msSlug ||
        (!milestoneIdsInPayload.has(msSlug) && !existingMilestoneSet.has(msSlug))
      ) {
        return { ok: false as const, status: 400, error: "milestone_not_found" };
      }
    }
  }

  const summary = {
    projectCreated: !existingProject,
    milestonesCreated: 0,
    milestonesUpdated: 0,
    itemsCreated: 0,
    itemsUpdated: 0,
    itemsSkipped: 0,
  };
  const itemMap: Record<string, string> = {};

  // Pre-compute dry-run or real mapping (key -> itemId)
  const plannedEntries: Array<{
    input: NonNullable<SyncPayloadInput["items"]>[number];
    existing: Doc<"work_items"> | null;
    resolvedItemId: string;
    key: string;
  }> = [];

  for (let idx = 0; idx < itemsIn.length; idx++) {
    const it = itemsIn[idx]!;
    const extKey = normalizeExternalKey(it.externalKey);
    const matched =
      (it.itemId &&
        existingByItemId.get(it.itemId)?.projectId === projectSlug &&
        existingByItemId.get(it.itemId)) ||
      (extKey && existingByExternalKey.get(extKey)) ||
      null;
    const key = extKey ?? it.itemId ?? `item-${idx}`;
    if (it.repo && shut.has(normalizeRepo(it.repo))) {
      return { ok: false as const, status: 404, error: "repo_not_open", item: key };
    }
    if (matched && inRepo(shut)(matched)) {
      return { ok: false as const, status: 409, error: "external_key_in_use", item: key };
    }
    const resolvedItemId = matched
      ? matched.itemId
      : dryRun
        ? `dry_${idx + 1}`
        : await allocateWorkItemId(ctx);
    itemMap[key] = resolvedItemId;
    if (it.itemId) itemMap[it.itemId] = resolvedItemId;
    if (extKey) itemMap[extKey] = resolvedItemId;
    plannedEntries.push({ input: it, existing: matched, resolvedItemId, key });
  }

  // Validate dependencies & cycles using the merged graph before writing anything
  const mergedGraph = new Map<string, string[]>();
  for (const r of allTenantItems) mergedGraph.set(r.itemId, r.dependsOn);
  const resolvedDepsByItemId = new Map<string, string[]>();
  const knownItemIds = new Set([
    ...allTenantItems.filter((r) => !inRepo(shut)(r)).map((r) => r.itemId),
    ...plannedEntries.map((e) => e.resolvedItemId),
  ]);

  for (const entry of plannedEntries) {
    if (entry.existing && mode === "create_only") {
      resolvedDepsByItemId.set(entry.resolvedItemId, entry.existing.dependsOn);
      continue;
    }
    const rawDeps = entry.input.dependsOn;
    if (rawDeps === undefined) {
      resolvedDepsByItemId.set(
        entry.resolvedItemId,
        entry.existing?.dependsOn ?? [],
      );
      continue;
    }
    const resolved: string[] = [];
    for (const ref of normalizeIdList(rawDeps)) {
      const target =
        itemMap[ref] ??
        [existingByExternalKey.get(ref)].find((r) => r && !inRepo(shut)(r))?.itemId ??
        (knownItemIds.has(ref) ? ref : null);
      if (!target) {
        return {
          ok: false as const,
          status: 400,
          error: "dependency_not_found",
          dependency: ref,
        };
      }
      resolved.push(target);
    }
    // What it waits for in a closed repository was never shown to the caller, so it stays.
    const hidden = (entry.existing?.dependsOn ?? []).filter((id) => existingByItemId.has(id) && inRepo(shut)(existingByItemId.get(id)!));
    const deduped = [...new Set([...resolved, ...hidden])];
    mergedGraph.set(entry.resolvedItemId, deduped);
    resolvedDepsByItemId.set(entry.resolvedItemId, deduped);
  }

  for (const entry of plannedEntries) {
    const deps = resolvedDepsByItemId.get(entry.resolvedItemId) ?? [];
    if (hasDependencyCycle(entry.resolvedItemId, deps, mergedGraph)) {
      return {
        ok: false as const,
        status: 400,
        error: "dependency_cycle",
        item: entry.key,
      };
    }
  }

  // "Done" in a synced file does not stand in for evidence: those stay as they are, and are named.
  const heldOpen: string[] = [];
  if (mode === "upsert" && !args.person) {
    for (const { existing: cur, input } of plannedEntries) {
      if (!cur || input.state !== "done" || cur.state === "done") continue;
      const description = input.description !== undefined ? normalizeDescription(input.description) : cur.description;
      if ((await coverageFor(ctx, { ...cur, title: input.title, description })).unresolved.length) heldOpen.push(cur.itemId);
    }
  }
  const held = heldOpen.length ? { heldOpen } : {};
  const heldText = heldOpen.length ? `; still open, parts unresolved: ${heldOpen.join(", ")}` : "";

  // Compute milestone summary counts
  for (const m of milestonesIn) {
    const msSlug = normalizeSlug(m.milestoneId)!;
    if (existingMilestoneSet.has(msSlug)) {
      if (mode === "upsert") summary.milestonesUpdated += 1;
    } else {
      summary.milestonesCreated += 1;
    }
  }
  for (const entry of plannedEntries) {
    if (entry.existing) {
      if (mode === "create_only") summary.itemsSkipped += 1;
      else summary.itemsUpdated += 1;
    } else {
      summary.itemsCreated += 1;
    }
  }

  if (dryRun) {
    return {
      ok: true as const,
      status: 200,
      contract: PROJECT_CONTRACT_VERSION,
      dryRun: true,
      projectId: projectSlug,
      summary,
      itemMap,
      ...held,
      message: `dry-run ${projectSlug}: +${summary.itemsCreated} ~${summary.itemsUpdated} =${summary.itemsSkipped}${heldText}`,
    };
  }

  await ensurePersonAndActor(ctx, { login, actor: args.actor, now, tenant });

  // 1. Upsert project
  const repos = normalizeRepos([
    ...(payload.project.repos ?? []),
    ...itemsIn.map((i) => i.repo).filter((r): r is string => Boolean(r)),
  ]);
  if (existingProject) {
    if (mode === "upsert") {
      const curProjRev = existingProject.projectRevision ?? 1;
      const curVisRev = existingProject.visionRevision ?? (existingProject.vision ? 1 : 0);
      const updatingVision = payload.project.vision !== undefined;
      await ctx.db.patch(existingProject._id, {
        name: projectName,
        summary:
          payload.project.summary !== undefined
            ? normalizeDescription(payload.project.summary)
            : existingProject.summary,
        status: payload.project.status ?? existingProject.status,
        repos:
          payload.project.repos !== undefined
            ? repos
            : normalizeRepos([...existingProject.repos, ...repos]),
        lead:
          payload.project.lead !== undefined
            ? normalizeLead(payload.project.lead)
            : existingProject.lead,
        targetDate:
          payload.project.targetDate !== undefined
            ? projectTargetDate
            : existingProject.targetDate,
        projectRevision: curProjRev + 1,
        vision: updatingVision ? visNorm.vision : existingProject.vision,
        visionRevision: updatingVision ? curVisRev + 1 : curVisRev,
        visionUpdatedAt: updatingVision ? now : existingProject.visionUpdatedAt,
        visionUpdatedBy: updatingVision ? args.actor : existingProject.visionUpdatedBy,
        updatedBy: args.actor,
        updatedAt: now,
      });
      await goalChanged(ctx, { tenant, login, actor: args.actor, now }, existingProject);
    }
  } else {
    const hasVision = payload.project.vision !== undefined;
    await ctx.db.insert("projects", {
      tenant,
      projectId: projectSlug,
      name: projectName,
      summary: normalizeDescription(payload.project.summary),
      status: projectStatus,
      repos,
      lead: normalizeLead(payload.project.lead),
      targetDate: projectTargetDate,
      projectRevision: 1,
      vision: hasVision ? visNorm.vision : undefined,
      visionRevision: hasVision ? 1 : 0,
      visionUpdatedAt: hasVision ? now : undefined,
      visionUpdatedBy: hasVision ? args.actor : undefined,
      createdBy: args.actor,
      updatedBy: args.actor,
      createdAt: now,
      updatedAt: now,
    });
  }

  // 2. Upsert milestones
  for (let i = 0; i < milestonesIn.length; i++) {
    const m = milestonesIn[i]!;
    const msSlug = normalizeSlug(m.milestoneId)!;
    const existingMs = existingMilestones.find((x) => x.milestoneId === msSlug);
    const msTarget = normalizeTargetDate(m.targetDate) ?? undefined;
    if (existingMs) {
      if (mode === "upsert") {
        await ctx.db.patch(existingMs._id, {
          title: sanitizeOneLine(m.title, 120),
          summary:
            m.summary !== undefined
              ? normalizeDescription(m.summary)
              : existingMs.summary,
          status: m.status ?? existingMs.status,
          order: m.order !== undefined ? m.order : existingMs.order,
          targetDate: m.targetDate !== undefined ? msTarget : existingMs.targetDate,
          updatedBy: args.actor,
          updatedAt: now,
        });
      }
    } else {
      await ctx.db.insert("milestones", {
        tenant,
        projectId: projectSlug,
        milestoneId: msSlug,
        title: sanitizeOneLine(m.title, 120),
        summary: normalizeDescription(m.summary),
        status: m.status ?? "planned",
        order: m.order ?? i + 1,
        targetDate: msTarget,
        createdBy: args.actor,
        updatedBy: args.actor,
        createdAt: now,
        updatedAt: now,
      });
    }
  }

  // 3. Upsert items (preserving active claims by other actors unless forceOwners: true)
  let nextRank =
    projectItems.reduce((mx, r) => Math.max(mx, r.rank), 0) + 100;
  if (mode !== "create_only" && plannedEntries.some(({ input: it, existing: cur }) => cur && ((it.priority !== undefined && normalizePriority(it.priority) !== cur.priority) || (it.rank !== undefined && it.rank !== cur.rank)))) await keepPlan(ctx, tenant, projectSlug);
  for (const entry of plannedEntries) {
    const it = entry.input;
    const extKey = normalizeExternalKey(it.externalKey);
    const priority = normalizePriority(it.priority)!;
    const deps = resolvedDepsByItemId.get(entry.resolvedItemId) ?? [];
    const msId = it.milestoneId ? normalizeSlug(it.milestoneId) ?? undefined : undefined;
    const repo = it.repo ? normalizeRepo(it.repo) : undefined;

    if (entry.existing) {
      if (mode === "create_only") continue;
      const cur = entry.existing;
      // A plan from outside never moves work from an agent that is on it right now.
      const keepActiveClaim =
        reachable(runOf(cur), now) ||
        (Boolean(cur.ownerActor && cur.ownerActor !== args.actor) &&
        !payload.forceOwners);
      const nextState = keepActiveClaim || heldOpen.includes(cur.itemId)
        ? cur.state
        : it.state ?? cur.state;
      const nextOwnerLogin = keepActiveClaim
        ? cur.ownerLogin
        : it.ownerLogin !== undefined
          ? normalizeLogin(it.ownerLogin) || undefined
          : cur.ownerLogin;
      const nextOwnerActor = keepActiveClaim
        ? cur.ownerActor
        : nextOwnerLogin !== cur.ownerLogin
          ? nextOwnerLogin
            ? `${nextOwnerLogin}/synced`
            : undefined
          : cur.ownerActor;

      await ctx.db.patch(cur._id, {
        title: sanitizeOneLine(it.title, 160),
        description:
          it.description !== undefined
            ? normalizeDescription(it.description)
            : cur.description,
        repo: it.repo !== undefined ? repo : cur.repo,
        milestoneId: it.milestoneId !== undefined ? msId : cur.milestoneId,
        state: nextState,
        priority: it.priority !== undefined ? priority : cur.priority,
        rank: it.rank !== undefined ? it.rank : cur.rank,
        size: it.size !== undefined ? it.size : cur.size,
        labels: it.labels !== undefined ? normalizeLabels(it.labels) : cur.labels,
        dependsOn: deps,
        ownerLogin: nextOwnerLogin,
        ownerActor: nextOwnerActor,
        ...(nextOwnerActor !== cur.ownerActor ? { byHand: undefined } : {}),
        blockedReason:
          it.blockedReason !== undefined
            ? sanitizeOneLine(it.blockedReason, 240)
            : cur.blockedReason,
        completedSummary:
          it.completedSummary !== undefined
            ? sanitizeOneLine(it.completedSummary, 240)
            : cur.completedSummary,
        completedAt:
          nextState === "done"
            ? cur.completedAt ?? now
            : undefined,
        completedBy:
          nextState === "done"
            ? cur.completedBy ?? args.actor
            : undefined,
        linkedPrUrls: normalizeUrlList([
          ...cur.linkedPrUrls,
          ...(it.linkedPrUrls ?? []),
        ]),
        linkedIntentIds: normalizeIdList([
          ...cur.linkedIntentIds,
          ...(it.linkedIntentIds ?? []),
        ]),
        linkedAskIds: normalizeIdList([
          ...cur.linkedAskIds,
          ...(it.linkedAskIds ?? []),
        ]),
        externalRef:
          it.externalRef !== undefined
            ? sanitizeOneLine(it.externalRef, 160)
            : cur.externalRef,
        claimVersion: cur.claimVersion + 1,
        updatedBy: args.actor,
        updatedAt: now,
      });
    } else {
      const state: WorkItemState = it.state ?? "backlog";
      const ownerLogin = it.ownerLogin
        ? normalizeLogin(it.ownerLogin)
        : undefined;
      await ctx.db.insert("work_items", {
        tenant,
        itemId: entry.resolvedItemId,
        projectId: projectSlug,
        milestoneId: msId,
        repo,
        title: sanitizeOneLine(it.title, 160),
        description: normalizeDescription(it.description),
        state,
        priority,
        rank: it.rank !== undefined ? it.rank : nextRank,
        size: it.size,
        labels: normalizeLabels(it.labels),
        ownerLogin,
        ownerActor: ownerLogin ? `${ownerLogin}/synced` : undefined,
        claimedAt: ownerLogin ? now : undefined,
        claimVersion: 1,
        blockedReason: it.blockedReason
          ? sanitizeOneLine(it.blockedReason, 240)
          : undefined,
        dependsOn: deps,
        linkedIntentIds: normalizeIdList(it.linkedIntentIds),
        linkedAskIds: normalizeIdList(it.linkedAskIds),
        linkedPrUrls: normalizeUrlList(it.linkedPrUrls),
        linkedLandingIds: [],
        externalKey: extKey,
        externalRef: it.externalRef
          ? sanitizeOneLine(it.externalRef, 160)
          : undefined,
        completedAt: state === "done" ? now : undefined,
        completedBy: state === "done" ? args.actor : undefined,
        completedSummary: it.completedSummary
          ? sanitizeOneLine(it.completedSummary, 240)
          : undefined,
        createdBy: args.actor,
        updatedBy: args.actor,
        createdAt: now,
        updatedAt: now,
      });
      nextRank += 100;
    }
  }

  await appendEvent(ctx, {
    at: now,
    actor: args.actor,
    type: "project.synced",
    tenant,
    payload: {
      tenant,
      projectId: projectSlug,
      mode,
      ...summary,
    },
  });

  const finalProject = (await ctx.db
    .query("projects")
    .withIndex("by_tenant_projectId", (q) =>
      q.eq("tenant", tenant).eq("projectId", projectSlug),
    )
    .first())!;
  const finalItems = enrichItems(
    await ctx.db
      .query("work_items")
      .withIndex("by_tenant_project", (q) =>
        q.eq("tenant", tenant).eq("projectId", projectSlug),
      )
      .collect(),
    shut,
  );

  return {
    ok: true as const,
    status: 200,
    contract: PROJECT_CONTRACT_VERSION,
    dryRun: false,
    project: toProjectSummary(finalProject, finalItems),
    summary,
    itemMap,
    ...held,
    message: `synced ${projectSlug}: +${summary.itemsCreated} ~${summary.itemsUpdated} =${summary.itemsSkipped}${heldText}`,
  };
}

/** Called from intents.postIntent / landings.recordLanding when workItemId is supplied. */
export async function attachActivityToWorkItem(
  ctx: MutationCtx,
  args: {
    workItemId: string;
    tenant?: string;
    /** Who asked. Left out when GitHub reports it. */
    login?: string;
    intentId?: string;
    landingId?: string;
    prUrl?: string;
    actor: string;
    now: number;
  },
) {
  const item = await ctx.db
    .query("work_items")
    .withIndex("by_itemId", (q) => q.eq("itemId", args.workItemId))
    .first();
  if (!item) return;
  if (!args.tenant || item.tenant !== args.tenant.trim().toLowerCase()) return;
  if (args.login !== undefined && inRepo(await shutRepos(ctx, { tenant: item.tenant, login: normalizeLogin(args.login), now: args.now }))(item)) return;

  const nextIntents = args.intentId
    ? normalizeIdList([...item.linkedIntentIds, args.intentId])
    : item.linkedIntentIds;
  const nextLandings = args.landingId
    ? normalizeIdList([...item.linkedLandingIds, args.landingId])
    : item.linkedLandingIds;
  const nextPrs = args.prUrl
    ? normalizeUrlList([...item.linkedPrUrls, args.prUrl])
    : item.linkedPrUrls;

  await ctx.db.patch(item._id, {
    linkedIntentIds: nextIntents,
    linkedLandingIds: nextLandings,
    linkedPrUrls: nextPrs,
    updatedBy: args.actor,
    updatedAt: args.now,
  });
}

// ---------------------------------------------------------------------------
// Internal Convex queries & mutations (called by convex/http.ts)
// ---------------------------------------------------------------------------

export const getCapabilities = internalQuery({
  args: { tenant: v.string(), actor: v.string() },
  handler: async (_ctx, args) => capabilitiesCore(args),
});

export const getVision = internalQuery({
  args: { tenant: v.string(), projectId: v.string() },
  handler: async (ctx, args) => getVisionCore(ctx, args),
});

export const listProjects = internalQuery({
  args: {
    tenant: v.string(),
    viewerLogin: v.optional(v.string()),
    status: v.optional(v.string()),
    repo: v.optional(v.string()),
  },
  handler: async (ctx, args) => listProjectsCore(ctx, args),
});

export const showProject = internalQuery({
  args: {
    tenant: v.string(),
    projectId: v.string(),
    viewerLogin: v.string(),
    now: v.optional(v.number()),
  },
  handler: async (ctx, args) => showProjectCore(ctx, args),
});

export const listItems = internalQuery({
  args: {
    tenant: v.string(),
    viewerLogin: v.string(),
    projectId: v.optional(v.string()),
    milestoneId: v.optional(v.string()),
    repo: v.optional(v.string()),
    states: v.optional(v.array(v.string())),
    owner: v.optional(v.string()),
    claimable: v.optional(v.boolean()),
    blocked: v.optional(v.boolean()),
    includeClosed: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => listItemsCore(ctx, args),
});

export const exportProject = internalQuery({
  args: {
    tenant: v.string(),
    projectId: v.string(),
    viewerLogin: v.optional(v.string()),
  },
  handler: async (ctx, args) => exportProjectCore(ctx, args),
});

export const getParticipation = internalQuery({
  args: {
    tenant: v.string(),
    projectId: v.optional(v.string()),
    viewerLogin: v.optional(v.string()),
    now: v.optional(v.number()),
  },
  handler: async (ctx, args) => participationCore(ctx, args),
});

export const getOnboarding = internalQuery({
  args: {
    tenant: v.string(),
    actor: v.string(),
    projectId: v.optional(v.string()),
    baseUrl: v.optional(v.string()),
  },
  handler: async (ctx, args) => onboardingCore(ctx, args),
});

export const upsertProject = internalMutation({
  args: {
    tenant: v.string(),
    actor: v.string(),
    login: v.string(),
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
    now: v.optional(v.number()),
  },
  handler: async (ctx, args) => upsertProjectCore(ctx, args),
});

export const updateVision = internalMutation({
  args: {
    tenant: v.string(),
    actor: v.string(),
    login: v.string(),
    projectId: v.string(),
    vision: projectVisionValidator,
    expectedVisionRevision: v.optional(v.number()),
    why: v.optional(v.string()),
    now: v.optional(v.number()),
  },
  handler: async (ctx, args) => updateVisionCore(ctx, args),
});

export const upsertMilestone = internalMutation({
  args: {
    tenant: v.string(),
    actor: v.string(),
    login: v.string(),
    projectId: v.string(),
    milestoneId: v.optional(v.string()),
    title: v.string(),
    summary: v.optional(v.string()),
    status: v.optional(milestoneStatusValidator),
    order: v.optional(v.number()),
    targetDate: v.optional(v.string()),
    now: v.optional(v.number()),
  },
  handler: async (ctx, args) => upsertMilestoneCore(ctx, args),
});

export const createItem = internalMutation({
  args: {
    tenant: v.string(),
    actor: v.string(),
    login: v.string(),
    projectId: v.string(),
    title: v.string(),
    description: v.optional(v.string()),
    repo: v.optional(v.string()),
    milestoneId: v.optional(v.string()),
    state: v.optional(workItemStateValidator),
    priority: v.optional(v.union(v.number(), v.string())),
    rank: v.optional(v.number()),
    size: v.optional(intentSizeValidator),
    labels: v.optional(v.array(v.string())),
    dependsOn: v.optional(v.array(v.string())),
    externalKey: v.optional(v.string()),
    externalRef: v.optional(v.string()),
    blockedReason: v.optional(v.string()),
    linkedPrUrls: v.optional(v.array(v.string())),
    linkedIntentIds: v.optional(v.array(v.string())),
    linkedAskIds: v.optional(v.array(v.string())),
    now: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const r = await createItemCore(ctx, args);
    if (!r.ok || !r.created) return r;
    // The same warning a person gets while typing: where it stands, and what it may repeat.
    const shut = await shutRepos(ctx, args);
    const stack = openStack(await tenantItems(ctx, args.tenant), await activeProjects(ctx, args.tenant)).filter((i) => !i.repo || !shut.has(i.repo));
    const at = stack.findIndex((i) => i.itemId === r.item.itemId) + 1, item = stack[at - 1], id = r.item.itemId;
    const similar = item ? closeTo(item, stack).map((x) => ({ id: x.item.itemId, title: x.item.title, owner: x.item.ownerLogin, n: stack.indexOf(x.item) + 1 })) : [], s = similar[0];
    return { ...r, similar, message: `${id} created${at ? `, #${at} on the list` : ""}${s ? `\nIt looks like #${s.n} “${s.title}”${s.owner ? `, with ${s.owner}` : ""}.\n  same work:      lattice item merge ${id} ${s.id}\n  different work: lattice item distinct ${id} ${s.id}` : ""}` };
  },
});

export const changeItem = internalMutation({
  args: {
    tenant: v.string(),
    actor: v.string(),
    login: v.string(),
    itemId: v.string(),
    claim: v.optional(v.object({ item: v.string(), n: v.number() })),
    expectedVersion: v.optional(v.number()),
    title: v.optional(v.string()),
    description: v.optional(v.union(v.string(), v.null())),
    repo: v.optional(v.union(v.string(), v.null())),
    milestoneId: v.optional(v.union(v.string(), v.null())),
    state: v.optional(workItemStateValidator),
    priority: v.optional(v.union(v.number(), v.string())),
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
    addLandingIds: v.optional(v.array(v.string())),
    externalRef: v.optional(v.union(v.string(), v.null())),
    now: v.optional(v.number()),
  },
  handler: async (ctx, args) => changeItemCore(ctx, args),
});

export const claimItem = internalMutation({
  args: {
    tenant: v.string(),
    actor: v.string(),
    login: v.string(),
    itemId: v.string(),
    claim: v.optional(v.object({ item: v.string(), n: v.number() })),
    expectedVersion: v.optional(v.number()),
    force: v.optional(v.boolean()),
    allowBlocked: v.optional(v.boolean()),
    leaseMinutes: v.optional(v.number()),
    startIntent: v.optional(v.boolean()),
    branch: v.optional(v.string()),
    repo: v.optional(v.string()),
    now: v.optional(v.number()),
  },
  handler: async (ctx, args) => claimItemCore(ctx, args),
});

export const releaseItem = internalMutation({
  args: {
    tenant: v.string(),
    actor: v.string(),
    login: v.string(),
    itemId: v.string(),
    claim: v.optional(v.object({ item: v.string(), n: v.number() })),
    nextState: v.optional(workItemStateValidator),
    blockedReason: v.optional(v.string()),
    expectedVersion: v.optional(v.number()),
    now: v.optional(v.number()),
  },
  handler: async (ctx, args) => releaseItemCore(ctx, args),
});

export const handoffItem = internalMutation({
  args: {
    tenant: v.string(),
    actor: v.string(),
    login: v.string(),
    itemId: v.string(),
    claim: v.optional(v.object({ item: v.string(), n: v.number() })),
    note: v.string(),
    to: v.optional(v.union(v.string(), v.null())),
    nextState: v.optional(workItemStateValidator),
    blockedReason: v.optional(v.string()),
    expectedVersion: v.optional(v.number()),
    force: v.optional(v.boolean()),
    addPrUrls: v.optional(v.array(v.string())),
    addIntentIds: v.optional(v.array(v.string())),
    addAskIds: v.optional(v.array(v.string())),
    now: v.optional(v.number()),
  },
  handler: async (ctx, args) => handoffItemCore(ctx, args),
});

export const syncProject = internalMutation({
  args: {
    tenant: v.string(),
    actor: v.string(),
    login: v.string(),
    payload: v.any(),
    now: v.optional(v.number()),
  },
  handler: async (ctx, args) =>
    syncProjectCore(ctx, {
      tenant: args.tenant,
      actor: args.actor,
      login: args.login,
      payload: args.payload as SyncPayloadInput,
      now: args.now,
    }),
});
