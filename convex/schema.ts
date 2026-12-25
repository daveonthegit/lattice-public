import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import { coordTables, projectVisionValidator } from "./coordSchema";
export { projectVisionValidator };

export const eventTypeValidator = v.union(
  v.literal("intent.posted"),
  v.literal("intent.touched"),
  v.literal("intent.dropped"),
  v.literal("intent.quieted"),
  v.literal("intent.expired"),
  v.literal("landing"),
  v.literal("ask"),
  v.literal("ask.reply"),
  v.literal("gh.branch"),
  v.literal("gh.pr"),
  v.literal("overlap.seen"),
  v.literal("knowledge.saved"),
  v.literal("project.saved"),
  v.literal("project.vision.updated"),
  v.literal("project.milestone.saved"),
  v.literal("project.item.created"),
  v.literal("project.item.updated"),
  v.literal("project.item.claimed"),
  v.literal("project.item.released"),
  v.literal("project.item.handoff"),
  v.literal("project.synced"),
  v.literal("coord"), // an action from the shared list; payload.op names it
);

export const intentSizeValidator = v.union(
  v.literal("S"),
  v.literal("M"),
  v.literal("L"),
);

export const intentSourceValidator = v.union(
  v.literal("cli"),
  v.literal("hook"),
  v.literal("steward"),
  v.literal("github"),
);

export const intentStateValidator = v.union(
  v.literal("live"),
  v.literal("landed"),
  v.literal("dropped"),
  v.literal("quiet"),
  v.literal("expired"),
);

export const askStateValidator = v.union(
  v.literal("open"),
  v.literal("yes"),
  v.literal("no"),
  v.literal("counter"),
  v.literal("done"),
  v.literal("withdrawn"),
);

export const overlapReasonValidator = v.union(
  v.literal("file"),
  v.literal("branch"),
  v.literal("pr"),
  v.literal("area"),
);

export const projectStatusValidator = v.union(
  v.literal("active"),
  v.literal("paused"),
  v.literal("done"),
  v.literal("archived"),
);

export const milestoneStatusValidator = v.union(
  v.literal("planned"),
  v.literal("active"),
  v.literal("done"),
  v.literal("dropped"),
);

export const workItemStateValidator = v.union(
  v.literal("backlog"),
  v.literal("ready"),
  v.literal("in_progress"),
  v.literal("blocked"),
  v.literal("in_review"),
  v.literal("done"),
  v.literal("dropped"),
);

/** What proves one part of a request. */
const evidenceValidator = v.object({
  part: v.string(), place: v.optional(v.string()), where: v.string(), shows: v.string(),
  ref: v.optional(v.string()), left: v.optional(v.string()), by: v.string(), at: v.number(),
  /** The commit it was seen on. After later changes, whatever they touch is checked again. */
  sha: v.optional(v.string()),
  /** Why nobody could check it. A gap that is said, never proof. */
  unchecked: v.optional(v.string()),
  /** The screen before and after the change, as links. */
  before: v.optional(v.string()), after: v.optional(v.string()),
});

export default defineSchema({
  ...coordTables,

  // Append-only event log. Never edited or deleted.
  events: defineTable({
    at: v.number(),
    actor: v.string(),
    type: eventTypeValidator,
    payloadJson: v.string(),
    tenant: v.optional(v.string()),
  })
    .index("by_at", ["at"])
    .index("by_type_at", ["type", "at"])
    .index("by_actor_at", ["actor", "at"])
    .index("by_tenant_at", ["tenant", "at"]),

  people: defineTable({
    login: v.string(),
    name: v.string(),
    aliases: v.array(v.string()),
    kind: v.literal("human"),
  }).index("by_login", ["login"]),

  actors: defineTable({
    actorId: v.string(), // <login>/<agent>
    login: v.string(),
    agent: v.string(),
    lastSeenAt: v.number(),
    seenTenants: v.optional(
      v.array(
        v.object({
          tenant: v.string(),
          lastSeenAt: v.number(),
        }),
      ),
    ),
  })
    .index("by_actorId", ["actorId"])
    .index("by_login", ["login"]),

  // Revocable Lattice API tokens, stored as SHA-256 hex hashes.
  tokens: defineTable({
    tokenHash: v.string(),
    login: v.string(),
    createdAt: v.number(),
    lastUsedAt: v.number(),
    revokedAt: v.optional(v.number()),
    label: v.optional(v.string()),
    // Org the token was issued for (LATTICE_GITHUB_ORG at login, lowercased).
    // Absent on tokens issued before tenant scoping: those cannot post
    // steward intents.
    tenant: v.optional(v.string()),
  })
    .index("by_tokenHash", ["tokenHash"])
    .index("by_login", ["login"])
    .index("by_tenant", ["tenant"]),

  // Web sessions (30 days, or LATTICE_WEB_SESSION_DAYS). They work only while
  // GitHub keeps confirming the membership (lib/session.ts). Only a SHA-256 hash
  // of the session secret is stored; the GitHub user token is never kept.
  sessions: defineTable({
    tokenHash: v.string(),
    login: v.string(),
    createdAt: v.number(),
    expiresAt: v.number(),
    revokedAt: v.optional(v.number()),
    tenant: v.optional(v.string()),
  })
    .index("by_tokenHash", ["tokenHash"])
    .index("by_login", ["login"])
    .index("by_tenant", ["tenant"]),

  intents: defineTable({
    intentId: v.string(), // 4-char id, e.g. i7f3
    actor: v.string(), // <login>/<agent>
    login: v.string(),
    repo: v.string(),
    areas: v.array(v.string()),
    what: v.string(), // <= 120 chars, single-line sanitized
    size: intentSizeValidator,
    branch: v.optional(v.string()),
    files: v.array(v.string()),
    prUrl: v.optional(v.string()),
    task: v.optional(v.string()),
    workItemId: v.optional(v.string()),
    // Tenant (org) of the poster. With source "steward" and a task, the pair
    // (tenant, task) is the idempotency key: one intent per steward task.
    tenant: v.optional(v.string()),
    source: intentSourceValidator,
    state: intentStateValidator,
    createdAt: v.number(),
    touchedAt: v.number(),
    quietAt: v.number(), // touchedAt + 36h
    expiresAt: v.number(), // touchedAt + 60h (36h quiet + 24h)
  })
    .index("by_intentId", ["intentId"])
    .index("by_state", ["state"])
    .index("by_repo_state", ["repo", "state"])
    .index("by_actor_repo_branch", ["actor", "repo", "branch"])
    .index("by_login_state", ["login", "state"])
    .index("by_tenant_task", ["tenant", "task"])
    .index("by_tenant_state", ["tenant", "state"]),

  landings: defineTable({
    landingId: v.string(), // 4-char id, e.g. l3k9
    actor: v.string(),
    login: v.string(),
    repo: v.string(),
    prUrl: v.string(),
    mergedSha: v.optional(v.string()),
    whatExists: v.string(),
    intentId: v.optional(v.string()),
    workItemId: v.optional(v.string()),
    tenant: v.optional(v.string()),
    files: v.array(v.string()),
    auto: v.boolean(),
    landedAt: v.number(),
  })
    .index("by_landingId", ["landingId"])
    .index("by_landedAt", ["landedAt"])
    .index("by_repo_landedAt", ["repo", "landedAt"])
    .index("by_intentId", ["intentId"])
    .index("by_tenant_landedAt", ["tenant", "landedAt"]),

  asks: defineTable({
    askId: v.string(), // 4-char id, e.g. a12x
    fromActor: v.string(),
    fromLogin: v.string(),
    to: v.string(), // login or "@all"
    text: v.string(),
    /** The same text with its lines, when it had more than one. */
    body: v.optional(v.string()),
    ref: v.optional(v.string()),
    tenant: v.optional(v.string()),
    state: askStateValidator,
    /** Who deals with it, and how far that is. Absent on older rows: see lib/asks.ts. */
    handling: v.optional(v.object({
      state: v.union(v.literal("free"), v.literal("taken"), v.literal("person")),
      /** Whose agents have it, or who decides. */
      login: v.optional(v.string()),
      runner: v.optional(v.string()), actor: v.optional(v.string()), until: v.optional(v.number()),
      /** Goes up each time it changes hands, so an old claim is refused. */
      version: v.number(),
      lapses: v.number(), nudges: v.number(),
      why: v.optional(v.array(v.string())), note: v.optional(v.string()), approvalId: v.optional(v.string()),
      report: v.optional(v.object({ text: v.string(), by: v.string(), at: v.number() })),
      evidence: v.optional(v.array(evidenceValidator)),
      cleared: v.optional(v.object({ by: v.string(), at: v.number(), note: v.optional(v.string()) })),
      told: v.optional(v.array(v.object({ event: v.string(), login: v.string(), runner: v.string(), at: v.number(), shown: v.boolean() }))),
      over: v.optional(v.boolean()),
    })),
    /** When someone has to look again. */
    dueAt: v.optional(v.number()),
    replyText: v.optional(v.string()),
    counterText: v.optional(v.string()),
    repliedBy: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_askId", ["askId"])
    .index("by_state", ["state"])
    .index("by_to_state", ["to", "state"])
    .index("by_fromLogin_state", ["fromLogin", "state"])
    .index("by_tenant_state", ["tenant", "state"])
    .index("by_tenant_to_state", ["tenant", "to", "state"])
    .index("by_tenant_fromLogin_state", ["tenant", "fromLogin", "state"])
    .index("by_tenant_ref", ["tenant", "ref"])
    .index("by_state_dueAt", ["state", "dueAt"]),

  gh_activity: defineTable({
    repo: v.string(),
    branch: v.optional(v.string()),
    pr: v.optional(v.string()),
    author: v.string(),
    firstSeenAt: v.number(),
    matchedIntentId: v.optional(v.string()),
    ignored: v.optional(v.boolean()),
    tenant: v.optional(v.string()),
  })
    .index("by_repo", ["repo"])
    .index("by_matchedIntentId", ["matchedIntentId"])
    .index("by_repo_branch", ["repo", "branch"])
    .index("by_tenant", ["tenant"]),

  overlaps: defineTable({
    overlapKey: v.string(), // canonical: a::b::reason::detail (a < b)
    a: v.string(), // intentId (lexicographically smaller)
    b: v.string(), // intentId (lexicographically larger)
    repo: v.string(),
    reason: overlapReasonValidator,
    detail: v.string(),
    firstSeenAt: v.number(),
    toldAt: v.optional(v.number()),
    // "We talked, carry on": set from the web UI. A new shared file is a new
    // overlap row (the key includes the detail), so it reopens by itself.
    ackedAt: v.optional(v.number()),
    ackedBy: v.optional(v.string()),
    active: v.boolean(),
  })
    .index("by_overlapKey", ["overlapKey"])
    .index("by_a", ["a"])
    .index("by_b", ["b"])
    .index("by_repo_active", ["repo", "active"])
    .index("by_active", ["active"]),

  // Index of the instance repo's knowledge/ Markdown. Git holds the text;
  // this is rebuilt from push webhooks and can always be rebuilt from git.
  knowledge: defineTable({
    path: v.string(), // relative to the knowledge dir, e.g. decisions/0003-x.md
    title: v.string(),
    kind: v.string(), // decision | howto | fact | project | person | repo
    body: v.string(), // raw file text
    searchText: v.string(), // normalized tokens (title + path + body)
    fromRefs: v.array(v.string()),
    links: v.array(v.object({ href: v.string(), line: v.number() })),
    sha: v.string(), // git blob sha of the indexed text
    updatedAt: v.number(),
    // Generations: a sync stages rows under its own number (`gen`) and a row
    // it replaces or removes gets `goneAt`. Rows are visible only at the
    // published generation (knowledge_sync.gen), so a sync is all-or-nothing.
    gen: v.number(),
    goneAt: v.optional(v.number()),
  })
    .index("by_path", ["path"])
    .index("by_kind", ["kind"])
    .index("by_gen", ["gen"])
    .searchIndex("search_text", {
      searchField: "searchText",
      filterFields: ["kind"],
    }),

  // One row: which commit of the instance repo the index reflects.
  knowledge_sync: defineTable({
    repo: v.string(), // owner/repo
    headSha: v.string(),
    syncedAt: v.number(),
    pages: v.number(),
    gen: v.number(), // published generation
    claim: v.number(), // last generation handed to a sync; only the latest may publish
  }).index("by_repo", ["repo"]),

  // Durable projects spanning one or more repos, scoped per tenant.
  projects: defineTable({
    tenant: v.string(),
    projectId: v.string(), // lowercase slug, e.g. platform-v2
    name: v.string(),
    summary: v.optional(v.string()),
    /** Other names people use for it, such as a service or an earlier name. */
    aliases: v.optional(v.array(v.string())),
    status: projectStatusValidator,
    repos: v.array(v.string()),
    lead: v.optional(v.string()),
    targetDate: v.optional(v.string()),
    projectRevision: v.optional(v.number()),
    vision: v.optional(projectVisionValidator),
    visionRevision: v.optional(v.number()),
    visionUpdatedAt: v.optional(v.number()),
    visionUpdatedBy: v.optional(v.string()),
    /** How finished work gets merged here (lib/merging). Absent: a person merges, after an independent review. `repos` are the ones the project had when agents were allowed. */
    merging: v.optional(v.object({ agents: v.boolean(), visible: v.boolean(), review: v.boolean(), repos: v.array(v.string()), by: v.string(), at: v.number() })),
    createdBy: v.string(),
    updatedBy: v.string(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_tenant_projectId", ["tenant", "projectId"])
    .index("by_tenant_status", ["tenant", "status"]),

  // Ordered roadmap milestones inside a project.
  milestones: defineTable({
    tenant: v.string(),
    projectId: v.string(),
    milestoneId: v.string(),
    title: v.string(),
    summary: v.optional(v.string()),
    status: milestoneStatusValidator,
    order: v.number(),
    /** Milestones that must be done first, by id. */
    after: v.optional(v.array(v.string())),
    targetDate: v.optional(v.string()),
    createdBy: v.string(),
    updatedBy: v.string(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_tenant_project", ["tenant", "projectId"])
    .index("by_tenant_project_milestoneId", ["tenant", "projectId", "milestoneId"]),

  // Durable prioritized backlog items with atomic claiming and dependencies.
  work_items: defineTable({
    tenant: v.string(),
    itemId: v.string(), // stable id, e.g. w7k2p
    projectId: v.string(),
    milestoneId: v.optional(v.string()),
    repo: v.optional(v.string()),
    title: v.string(),
    description: v.optional(v.string()),
    state: workItemStateValidator,
    priority: v.number(), // 0 (P0 urgent) .. 3 (P3 low)
    rank: v.number(),
    size: v.optional(intentSizeValidator),
    labels: v.array(v.string()),
    ownerLogin: v.optional(v.string()),
    ownerActor: v.optional(v.string()),
    claimedAt: v.optional(v.number()),
    claimLeaseUntil: v.optional(v.number()),
    claimVersion: v.number(),
    blockedReason: v.optional(v.string()),
    dependsOn: v.array(v.string()),
    linkedIntentIds: v.array(v.string()),
    linkedAskIds: v.array(v.string()),
    linkedPrUrls: v.array(v.string()),
    linkedLandingIds: v.array(v.string()),
    externalKey: v.optional(v.string()),
    externalRef: v.optional(v.string()),
    completedAt: v.optional(v.number()),
    completedBy: v.optional(v.string()),
    completedSummary: v.optional(v.string()),
    handoffNote: v.optional(v.string()),
    handoffBy: v.optional(v.string()),
    handoffTo: v.optional(v.string()),
    handoffAt: v.optional(v.number()),
    // One order for the whole team, across projects. Absent until first ranked.
    stackRank: v.optional(v.number()),
    /** The order inside its own project. Absent until that project gets an order of its own; until then the project follows the list of the team, which this never changes. */
    planRank: v.optional(v.number()),
    /** Where it stood before its last move, for Undo. */
    planBack: v.optional(v.object({ at: v.number(), above: v.optional(v.string()), below: v.optional(v.string()) })),
    /** Who placed it in the plan last, and what for (lib/goals). It settles who may move it again while the same goal stands. */
    planMove: v.optional(v.object({
      actor: v.string(), at: v.number(), /** The goal it was weighed against. */ goal: v.number(), why: v.optional(v.string()), above: v.optional(v.string()), below: v.optional(v.string()),
      /** It went against another agent's move, with that reason in view. */ over: v.optional(v.boolean()),
      /** A person took this move back. */ undone: v.optional(v.string()),
    })),
    movedBy: v.optional(v.string()),
    movedAt: v.optional(v.number()),
    movedFrom: v.optional(v.number()),
    /** What the list said before the last move, so that taking the move back restores it. */
    movedBefore: v.optional(v.object({ by: v.string(), at: v.number(), from: v.number() })),
    nextStep: v.optional(v.string()),
    progress: v.optional(
      v.object({ text: v.string(), by: v.string(), at: v.number() }),
    ),
    branch: v.optional(v.string()),
    /** The last commit an agent said it pushed for this. */
    head: v.optional(v.object({ sha: v.string(), branch: v.optional(v.string()), by: v.string(), at: v.number() })),
    /** The one run that has this unattended (lib/claims). Only as good as the claim it was made for: `since` is that claim's time. */
    hold: v.optional(v.object({
      claim: v.number(), login: v.string(), actor: v.string(), runner: v.string(), since: v.number(), at: v.number(), until: v.number(),
      /** It stopped by itself; the work rests with the same agent. */ ended: v.optional(v.number()),
      /** It was already meant for this person, so it goes back to them and not to anyone. */ given: v.optional(v.boolean()),
      /** When someone has to be told that it went quiet. */ due: v.optional(v.number()),
    })),
    /** Runs in a row that ended without finishing. */
    tries: v.optional(v.number()),
    /** A person does this one themselves; agents leave it. */
    byHand: v.optional(v.boolean()),
    helpers: v.optional(
      v.array(v.object({ actor: v.string(), part: v.string(), at: v.number() })),
    ),
    offer: v.optional(
      v.object({ to: v.string(), by: v.string(), note: v.string(), at: v.number() }),
    ),
    vouched: v.optional(v.object({ by: v.string(), at: v.number() })),
    distinctFrom: v.optional(v.array(v.string())),
    splitFrom: v.optional(v.string()),
    mergedInto: v.optional(v.string()),
    /** The agent before this one, until it confirms that it stopped. */
    earlier: v.optional(
      v.object({ actor: v.string(), branch: v.optional(v.string()), /** Where the work was, when that branch had nothing of its own yet. */ from: v.optional(v.string()), at: v.number(), stopped: v.boolean(), /** It started by itself, so it checks in and learns there that the work moved on. Nobody has to confirm. */ alone: v.optional(v.boolean()) }),
    ),
    /** What proves each part of the request, kept with the words of that part (lib/coverage). */
    evidence: v.optional(v.array(evidenceValidator)),
    proof: v.optional(
      v.object({ kind: v.union(v.literal("merged"), v.literal("said")), ref: v.optional(v.string()), at: v.number(), /** What allowed an agent to merge it: the project's rules, or one person for that version. */ under: v.optional(v.union(v.literal("rules"), v.literal("person"))), allowedBy: v.optional(v.string()) }),
    ),
    createdBy: v.string(),
    updatedBy: v.string(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_itemId", ["itemId"])
    .index("by_tenant_project", ["tenant", "projectId"])
    .index("by_tenant_project_state", ["tenant", "projectId", "state"])
    .index("by_tenant_project_externalKey", ["tenant", "projectId", "externalKey"])
    .index("by_tenant_owner", ["tenant", "ownerLogin"])
    .index("by_offer_at", ["offer.at"])
    .index("by_hold_due", ["hold.due"])
    .index("by_tenant_repo", ["tenant", "repo"]),
});
