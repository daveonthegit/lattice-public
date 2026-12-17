import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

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

export default defineSchema({
  // Append-only event log. Never edited or deleted.
  events: defineTable({
    at: v.number(),
    actor: v.string(),
    type: eventTypeValidator,
    payloadJson: v.string(),
  })
    .index("by_at", ["at"])
    .index("by_type_at", ["type", "at"])
    .index("by_actor_at", ["actor", "at"]),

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
    .index("by_login", ["login"]),

  // Web sessions (8 h, the GitHub App user-token lifetime). Only a SHA-256
  // hash of the session secret is stored; the GitHub user token is never kept.
  sessions: defineTable({
    tokenHash: v.string(),
    login: v.string(),
    createdAt: v.number(),
    expiresAt: v.number(),
    revokedAt: v.optional(v.number()),
  })
    .index("by_tokenHash", ["tokenHash"])
    .index("by_login", ["login"]),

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
    .index("by_tenant_task", ["tenant", "task"]),

  landings: defineTable({
    landingId: v.string(), // 4-char id, e.g. l3k9
    actor: v.string(),
    login: v.string(),
    repo: v.string(),
    prUrl: v.string(),
    mergedSha: v.optional(v.string()),
    whatExists: v.string(),
    intentId: v.optional(v.string()),
    files: v.array(v.string()),
    auto: v.boolean(),
    landedAt: v.number(),
  })
    .index("by_landingId", ["landingId"])
    .index("by_landedAt", ["landedAt"])
    .index("by_repo_landedAt", ["repo", "landedAt"])
    .index("by_intentId", ["intentId"]),

  asks: defineTable({
    askId: v.string(), // 4-char id, e.g. a12x
    fromActor: v.string(),
    fromLogin: v.string(),
    to: v.string(), // login or "@all"
    text: v.string(),
    ref: v.optional(v.string()),
    state: askStateValidator,
    replyText: v.optional(v.string()),
    counterText: v.optional(v.string()),
    repliedBy: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_askId", ["askId"])
    .index("by_state", ["state"])
    .index("by_to_state", ["to", "state"])
    .index("by_fromLogin_state", ["fromLogin", "state"]),

  gh_activity: defineTable({
    repo: v.string(),
    branch: v.optional(v.string()),
    pr: v.optional(v.string()),
    author: v.string(),
    firstSeenAt: v.number(),
    matchedIntentId: v.optional(v.string()),
    ignored: v.optional(v.boolean()),
  })
    .index("by_repo", ["repo"])
    .index("by_matchedIntentId", ["matchedIntentId"])
    .index("by_repo_branch", ["repo", "branch"]),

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
});
