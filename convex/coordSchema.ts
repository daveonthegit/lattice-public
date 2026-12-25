// Tables behind the shared action list (convex/lib/ops). Every row is scoped to
// one organization by `tenant`; nothing here is ever read without it.
import { defineTable } from "convex/server";
import { v } from "convex/values";

export const pageStatusValidator = v.union(
  v.literal("verified"), // the text matches its source at the commit shown, or a person checked it
  v.literal("inferred"), // worked out by Lattice from files, not written by anyone
  v.literal("proposed"), // written by an agent, not yet checked by a person
  v.literal("stale"), // the code or sources it describes have moved on
  v.literal("superseded"), // replaced by a newer page
);

export const guardLevelValidator = v.union(
  v.literal("proposed"),
  v.literal("observe"),
  v.literal("advise"),
  v.literal("fix"),
  v.literal("block"),
  v.literal("retired"),
);

export const requestKindValidator = v.union(
  v.literal("stop"), // the work moved on without you: stop, push, say what is left
  v.literal("leave_file"), // leave one file to another assignment
  v.literal("settle"), // two versions of one file exist: pick how to settle it
  v.literal("rebase"), // the other version merged: rebase and settle the file
  v.literal("hand_over"), // someone else would like to carry on: hand it over, or say why not
);

export const projectVisionValidator = v.object({
  summary: v.optional(v.string()),
  purpose: v.optional(v.string()),
  audience: v.optional(v.string()),
  goals: v.optional(v.array(v.string())),
  principles: v.optional(v.array(v.string())),
  nonGoals: v.optional(v.array(v.string())),
  successMeasures: v.optional(v.array(v.string())),
});

export const coordTables = {
  // Agents that can start work without their person, and when each last checked in.
  runners: defineTable({
    tenant: v.string(),
    login: v.string(),
    actor: v.string(),
    runner: v.string(), // one fixed name for each machine and agent
    projects: v.array(v.string()), // only these; empty means all
    at: v.number(),
    until: v.number(), // past this it cannot be reached
    itemId: v.optional(v.string()),
  }).index("by_runner", ["tenant", "login", "runner"]),

  // Every goal a project had, who changed it and why. The last row is the goal that stands.
  goal_changes: defineTable({
    tenant: v.string(),
    projectId: v.string(),
    revision: v.number(), // the number of the goal this change made
    actor: v.string(),
    login: v.string(),
    at: v.number(),
    why: v.optional(v.string()),
    fromBy: v.optional(v.string()), // who had written the goal before
    fromText: v.optional(v.string()),
    toText: v.optional(v.string()),
    from: v.optional(projectVisionValidator),
    to: v.optional(projectVisionValidator),
    undoes: v.optional(v.number()), // it took this change back
    undoneBy: v.optional(v.string()),
    undoneAt: v.optional(v.number()),
  }).index("by_project", ["tenant", "projectId", "revision"]),

  // What a change of the goal caused, one row for each thing, so that taking the goal back takes exactly this back.
  goal_effects: defineTable({
    tenant: v.string(),
    projectId: v.string(),
    revision: v.number(),
    itemId: v.optional(v.string()),
    milestoneId: v.optional(v.string()),
    field: v.string(), // made, state, place, order, or the name of one field
    before: v.optional(v.string()), // JSON
    after: v.optional(v.string()),
    actor: v.string(),
    at: v.number(),
  }).index("by_change", ["tenant", "projectId", "revision"]),

  // Who had an assignment before, how that ended and what was left. Never changed into a success afterwards.
  attempts: defineTable({
    tenant: v.string(),
    itemId: v.string(),
    login: v.string(),
    actor: v.string(),
    runner: v.optional(v.string()),
    startedAt: v.number(),
    endedAt: v.number(),
    how: v.union(
      v.literal("finished"), // it reported the work ready, blocked or done
      v.literal("handed"), // it gave the work to someone
      v.literal("stopped"), // it ended without finishing
      v.literal("quiet"), // it could not be reached any more
      v.literal("moved"), // someone else took it while it was there
    ),
    why: v.optional(v.string()),
    toActor: v.optional(v.string()),
    movedAt: v.optional(v.number()),
    branch: v.optional(v.string()),
    sha: v.optional(v.string()),
    last: v.optional(v.string()),
  }).index("by_item", ["tenant", "itemId", "endedAt"]),

  // A retry with the same key returns the first answer instead of acting twice.
  op_receipts: defineTable({
    tenant: v.string(),
    actor: v.string(),
    key: v.string(),
    op: v.string(),
    argsHash: v.string(),
    resultJson: v.string(),
    at: v.number(),
  })
    .index("by_key", ["tenant", "actor", "key"])
    .index("by_at", ["at"]),

  // Which assignment holds which file. A path ending in "/" covers a folder.
  item_files: defineTable({
    tenant: v.string(),
    repo: v.string(),
    path: v.string(),
    itemId: v.string(),
    // planned: listed before anyone started · holding: may change it ·
    // waiting: leaves it until `waitsFor` is done · released: finished with it
    state: v.union(
      v.literal("planned"),
      v.literal("holding"),
      v.literal("waiting"),
      v.literal("released"),
    ),
    waitsFor: v.optional(v.string()),
    editedAt: v.optional(v.number()),
    unplanned: v.optional(v.boolean()),
    /** Assignment ids a person or agent agreed may change this file too. */
    sharedWith: v.array(v.string()),
    at: v.number(),
    by: v.string(),
  })
    .index("by_item", ["tenant", "itemId"])
    .index("by_repo_state", ["tenant", "repo", "state"]),

  // Something one agent or person was asked to do, and whether they confirmed it.
  coord_requests: defineTable({
    tenant: v.string(),
    requestId: v.string(),
    kind: requestKindValidator,
    itemId: v.string(),
    otherItemId: v.optional(v.string()),
    path: v.optional(v.string()),
    toLogin: v.string(),
    toActor: v.optional(v.string()),
    fromActor: v.string(),
    fromLogin: v.string(),
    text: v.string(),
    state: v.union(
      v.literal("open"),
      v.literal("done"),
      v.literal("cannot"),
      v.literal("withdrawn"),
    ),
    lateAt: v.optional(v.number()),
    dueAt: v.number(),
    answer: v.optional(v.string()),
    answeredBy: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_requestId", ["tenant", "requestId"])
    .index("by_to", ["tenant", "toLogin", "state"])
    .index("by_item", ["tenant", "itemId"])
    .index("by_state_due", ["state", "dueAt"]),

  // What a person (and their agents) should know. Reading never blocks anyone.
  notices: defineTable({
    tenant: v.string(),
    login: v.string(),
    kind: v.string(),
    text: v.string(),
    itemId: v.optional(v.string()),
    link: v.optional(v.string()),
    needsYou: v.boolean(),
    actor: v.string(),
    at: v.number(),
    readAt: v.optional(v.number()),
    toldAgentAt: v.optional(v.number()),
    showing: v.optional(v.object({ by: v.string(), until: v.number() })), // a machine is showing it to the person now
    shownAt: v.optional(v.number()),
  })
    .index("by_login", ["tenant", "login", "at"])
    .index("by_unread", ["tenant", "login", "readAt"]),

  // An agent asked for something only a person decides. Approving it runs the
  // same action as that person, with that person's own permissions.
  approvals: defineTable({
    tenant: v.string(),
    approvalId: v.string(),
    op: v.string(),
    argsJson: v.string(),
    text: v.string(),
    why: v.optional(v.string()),
    link: v.optional(v.string()),
    byActor: v.string(),
    byLogin: v.string(),
    state: v.union(v.literal("open"), v.literal("agreed"), v.literal("refused")),
    decidedBy: v.optional(v.string()),
    note: v.optional(v.string()),
    at: v.number(),
    decidedAt: v.optional(v.number()),
  })
    .index("by_approvalId", ["tenant", "approvalId"])
    .index("by_state", ["tenant", "state", "at"])
    .index("by_state_op", ["tenant", "state", "op", "argsJson"]),

  automations: defineTable({
    tenant: v.string(),
    key: v.string(),
    on: v.boolean(),
    by: v.string(),
    at: v.number(),
  }).index("by_key", ["tenant", "key"]),

  // Who can open which repository, as GitHub last answered. No row, or an old
  // one, means no: knowledge, safeguards and assignments fail closed.
  repo_access: defineTable({
    tenant: v.string(),
    repo: v.string(),
    login: v.string(),
    level: v.union(
      v.literal("none"),
      v.literal("read"),
      v.literal("write"),
      v.literal("maintain"),
      v.literal("admin"),
    ),
    checkedAt: v.number(),
  })
    .index("by_login", ["tenant", "login"])
    .index("by_repo", ["tenant", "repo"])
    .index("by_level_checkedAt", ["level", "checkedAt"]),

  // What GitHub reported about access, in order. An answer that was asked for
  // before such a report may be older than it, and is not kept (vaultSync.setAccess).
  access_changes: defineTable({
    tenant: v.string(),
    n: v.number(), // counts up by one for each report about this organization
    /** Absent: every repository, or everyone. */
    repo: v.optional(v.string()),
    login: v.optional(v.string()),
    at: v.number(),
  }).index("by_n", ["tenant", "n"]),

  // Everyone in an organization, for the hourly round. Finding them reads every
  // assignment, so that is done a few times a day (vaultSync.accessPlan).
  rosters: defineTable({ tenant: v.string(), logins: v.array(v.string()), at: v.number() }).index("by_tenant", ["tenant"]),

  // When a sign-in was last used, a repository last looked at, and a person with a
  // web session last confirmed by GitHub as a member. Kept apart from
  // the rows they are about: almost every page reads those, and would load again
  // each time an agent calls or nothing new was found.
  stamps: defineTable({
    tenant: v.string(), // "" for a sign-in without an organization
    kind: v.union(v.literal("token"), v.literal("source"), v.literal("member")),
    ref: v.string(), // the id of the sign-in, the name of the repository, or the login
    at: v.number(),
  }).index("by_ref", ["tenant", "kind", "ref"]),

  // What GitHub says about a pull request, tied to exact revisions.
  pull_requests: defineTable({
    tenant: v.string(),
    repo: v.string(),
    number: v.number(),
    url: v.string(),
    title: v.string(),
    author: v.string(),
    branch: v.string(),
    headSha: v.string(),
    state: v.union(v.literal("open"), v.literal("merged"), v.literal("closed")),
    itemId: v.optional(v.string()),
    reviews: v.array(
      v.object({ by: v.string(), sha: v.string(), state: v.string(), at: v.number() }),
    ),
    checks: v.array(
      v.object({ name: v.string(), sha: v.string(), conclusion: v.string(), at: v.number() }),
    ),
    openedAt: v.number(),
    updatedAt: v.number(),
    mergedAt: v.optional(v.number()),
    mergedBy: v.optional(v.string()),
    draft: v.optional(v.boolean()),
    /** The branch it goes into. */
    base: v.optional(v.string()),
    /** Lattice said that an agent may merge exactly this version. */
    cleared: v.optional(v.object({ sha: v.string(), by: v.string(), at: v.number(), under: v.union(v.literal("rules"), v.literal("person")), allowedBy: v.string(), lines: v.array(v.object({ id: v.string(), name: v.string(), state: v.string(), text: v.string() })) })),
    /** One person allowed exactly this version, for the agent that had the work then, knowing what a person has to decide (`knew`). */
    allowed: v.optional(v.object({ sha: v.string(), by: v.string(), at: v.number(), for: v.string(), knew: v.array(v.string()) })),
  })
    .index("by_url", ["tenant", "url"])
    .index("by_item", ["tenant", "itemId"])
    .index("by_repo", ["tenant", "repo", "updatedAt"]),

  // ---- knowledge ----------------------------------------------------------
  vault_sources: defineTable({
    tenant: v.string(),
    repo: v.string(),
    owner: v.string(),
    what: v.optional(v.string()),
    /** Folder to read, for a repository that holds only knowledge. */
    dir: v.optional(v.string()),
    state: v.union(
      v.literal("waiting"),
      v.literal("reading"),
      v.literal("ready"),
      v.literal("failed"),
      v.literal("disconnected"),
    ),
    headSha: v.optional(v.string()),
    syncedAt: v.optional(v.number()),
    startedAt: v.optional(v.number()),
    claim: v.number(),
    error: v.optional(v.string()),
    pages: v.number(),
    held: v.number(),
    areas: v.array(v.object({ path: v.string(), files: v.number() })),
    connectedBy: v.string(),
    connectedAt: v.number(),
  })
    .index("by_repo", ["tenant", "repo"])
    .index("by_state", ["state"]),

  vault_pages: defineTable({
    tenant: v.string(),
    pageId: v.string(), // <repo>:<path>, or article:<slug>
    repo: v.string(), // "" for an article drawn from several repositories
    path: v.string(),
    title: v.string(),
    kind: v.string(), // setup | commands | architecture | conventions | owners | decision | guide | handbook | lesson | article
    lead: v.string(),
    sha: v.string(),
    commit: v.optional(v.string()),
    changedAt: v.number(),
    status: pageStatusValidator,
    why: v.optional(v.string()),
    /** What the source itself says, before age, flags and changed sources count. */
    base: v.optional(v.object({ status: pageStatusValidator, why: v.optional(v.string()) })),
    flagged: v.optional(v.string()),
    /** Versions and tools the page names, compared with what the code needs. */
    facts: v.optional(v.array(v.object({ key: v.string(), value: v.string(), sure: v.boolean() }))),
    /** Names in the text that may be other repositories: how the map finds links. */
    names: v.optional(v.array(v.string())),
    conflicts: v.array(v.object({ pageId: v.string(), why: v.string() })),
    supersededBy: v.optional(v.string()),
    /** Code the page describes, and what each path looked like when it was written. */
    codePaths: v.array(v.object({ path: v.string(), sha: v.optional(v.string()), now: v.optional(v.string()) })),
    /** Everything an article was drawn from. A reader must be able to open all of it. */
    cites: v.array(v.object({ pageId: v.string(), sha: v.string() })),
    citeRepos: v.array(v.string()),
    held: v.number(),
    minutes: v.number(),
    roles: v.array(v.string()),
    projectId: v.optional(v.string()),
    by: v.optional(v.string()),
    checkedBy: v.optional(v.string()),
    checkedAt: v.optional(v.number()),
  })
    .index("by_pageId", ["tenant", "pageId"])
    .index("by_repo", ["tenant", "repo"])
    .index("by_changedAt", ["tenant", "changedAt"]),

  // The words of a page, apart from its facts, so a list never loads them.
  vault_texts: defineTable({
    tenant: v.string(),
    pageId: v.string(),
    /** An article's middle depth; a repository page is cut from its own text. */
    detail: v.optional(v.string()),
    body: v.string(),
    searchText: v.string(),
  })
    .index("by_pageId", ["tenant", "pageId"])
    .searchIndex("search_text", { searchField: "searchText", filterFields: ["tenant"] }),

  vault_reads: defineTable({
    tenant: v.string(),
    login: v.string(),
    pageId: v.string(),
    sha: v.string(),
    progress: v.number(), // 0..1
    finishedAt: v.optional(v.number()),
    bookmarkedAt: v.optional(v.number()),
    at: v.number(),
  }).index("by_login", ["tenant", "login", "pageId"]),

  vault_notes: defineTable({
    tenant: v.string(),
    login: v.string(),
    pageId: v.string(),
    quote: v.string(),
    section: v.optional(v.string()),
    text: v.string(),
    shared: v.boolean(),
    at: v.number(),
  }).index("by_page", ["tenant", "pageId"]),

  vault_questions: defineTable({
    tenant: v.string(),
    questionId: v.string(),
    login: v.string(),
    pageId: v.optional(v.string()),
    quote: v.optional(v.string()),
    text: v.string(),
    /** Passages found at once, each from a page the asker could open then. */
    found: v.array(v.object({ pageId: v.string(), section: v.string(), text: v.string() })),
    answer: v.optional(v.string()),
    answerCites: v.array(v.string()),
    answeredBy: v.optional(v.string()),
    answeredAt: v.optional(v.number()),
    at: v.number(),
  })
    .index("by_questionId", ["tenant", "questionId"])
    .index("by_login", ["tenant", "login", "at"]),

  // How a person uses Lattice: role, first-day progress, last visit.
  profiles: defineTable({
    tenant: v.string(),
    login: v.string(),
    role: v.optional(v.string()),
    startedAt: v.number(),
    lastVisitAt: v.number(),
    /** Time of the visit before this one: "since you were last here". */
    prevVisitAt: v.number(),
    hiddenStart: v.optional(v.boolean()),
  }).index("by_login", ["tenant", "login"]),

  // ---- safeguards ---------------------------------------------------------
  corrections: defineTable({
    tenant: v.string(),
    correctionId: v.string(),
    repo: v.string(),
    ref: v.string(), // the pull request or commit where it was corrected
    sha: v.optional(v.string()),
    path: v.optional(v.string()),
    said: v.string(),
    bad: v.optional(v.string()),
    good: v.optional(v.string()),
    cause: v.string(), // short key; the same mistake has the same key
    kind: v.union(v.literal("correction"), v.literal("regression")),
    by: v.string(), // who corrected it
    madeBy: v.optional(v.string()), // the agent that made the mistake
    itemId: v.optional(v.string()),
    at: v.number(),
    fixedAt: v.optional(v.number()),
  })
    .index("by_correctionId", ["tenant", "correctionId"])
    .index("by_cause", ["tenant", "cause"])
    .index("by_at", ["tenant", "at"]),

  guards: defineTable({
    tenant: v.string(),
    guardId: v.string(),
    title: v.string(),
    repos: v.array(v.string()),
    cause: v.string(),
    correctionIds: v.array(v.string()),
    rootCause: v.string(),
    method: v.string(), // architecture | type | lint | test | formal | doc
    ladder: v.array(v.object({ method: v.string(), verdict: v.string(), why: v.string() })),
    /** What the runner looks for. Absent for guards that live as a type or a test. */
    rule: v.optional(
      v.object({
        paths: v.array(v.string()),
        pattern: v.string(),
        message: v.string(),
        fix: v.optional(v.string()), // replacement; only when one answer is right
      }),
    ),
    command: v.optional(v.string()), // a type check or test that must pass
    remedy: v.string(),
    pageId: v.optional(v.string()),
    level: guardLevelValidator,
    trial: v.optional(
      v.object({
        caughtPast: v.number(),
        totalPast: v.number(),
        passedFixed: v.number(),
        totalFixed: v.number(),
        known: v.number(),
        falseAlarms: v.number(),
        scanned: v.number(),
        newStopped: v.boolean(),
        brokeOnce: v.boolean(),
        cleanRuns: v.number(),
        by: v.string(),
        sha: v.string(),
        at: v.number(),
      }),
    ),
    history: v.array(v.object({ by: v.string(), text: v.string(), at: v.number() })),
    startedAt: v.optional(v.number()),
    proposedBy: v.string(),
    at: v.number(),
  })
    .index("by_guardId", ["tenant", "guardId"])
    .index("by_level", ["tenant", "level"]),

  // Places that already broke the rule when it started. The list only shrinks.
  guard_known: defineTable({
    tenant: v.string(),
    guardId: v.string(),
    repo: v.string(),
    path: v.string(),
    print: v.string(), // fingerprint of the line, so moving it is not a new violation
    at: v.number(),
    goneAt: v.optional(v.number()),
  }).index("by_guard", ["tenant", "guardId", "repo"]),

  guard_hits: defineTable({
    tenant: v.string(),
    guardId: v.string(),
    repo: v.string(),
    sha: v.string(),
    path: v.string(),
    line: v.number(),
    print: v.string(),
    outcome: v.union(
      v.literal("counted"),
      v.literal("advised"),
      v.literal("fixed"),
      v.literal("blocked"),
      v.literal("excepted"),
    ),
    wrong: v.optional(v.object({ by: v.string(), why: v.string(), at: v.number() })),
    actor: v.string(),
    at: v.number(),
  })
    .index("by_guard", ["tenant", "guardId", "at"])
    .index("by_at", ["tenant", "at"]),

  guard_exceptions: defineTable({
    tenant: v.string(),
    exceptionId: v.string(),
    guardId: v.string(),
    repo: v.string(),
    path: v.string(),
    why: v.string(),
    until: v.number(),
    by: v.string(),
    state: v.union(v.literal("asked"), v.literal("agreed"), v.literal("refused")),
    decidedBy: v.optional(v.string()),
    decidedAt: v.optional(v.number()),
    at: v.number(),
  })
    .index("by_exceptionId", ["tenant", "exceptionId"])
    .index("by_guard", ["tenant", "guardId"]),

  // What a repository expects. `repo` is "" for the organization's own defaults.
  repo_profiles: defineTable({
    tenant: v.string(),
    repo: v.string(),
    levels: v.array(v.object({ id: v.string(), level: guardLevelValidator })),
    commands: v.array(v.string()),
    bounds: v.array(v.object({ from: v.string(), never: v.string(), why: v.string() })),
    risk: v.array(v.object({ path: v.string(), why: v.string() })),
    debt: v.array(v.string()),
    /** Whether GitHub refuses a merge without the Lattice check, as last read. */
    required: v.optional(v.boolean()),
    requiredCheckedAt: v.optional(v.number()),
    /** Every check GitHub requires on one branch, as last read. Absent: not known, which is not the same as none. */
    requiredChecks: v.optional(v.object({ branch: v.string(), names: v.array(v.string()), at: v.number() })),
    updatedBy: v.string(),
    updatedAt: v.number(),
  }).index("by_repo", ["tenant", "repo"]),

  // What was checked on one exact revision.
  change_checks: defineTable({
    tenant: v.string(),
    repo: v.string(),
    sha: v.string(),
    base: v.string(),
    itemId: v.optional(v.string()),
    risk: v.union(v.literal("low"), v.literal("normal"), v.literal("high")),
    rows: v.array(
      v.object({
        id: v.string(),
        state: v.union(v.literal("ok"), v.literal("open"), v.literal("failed"), v.literal("note")),
        text: v.string(),
        level: guardLevelValidator,
      }),
    ),
    blocked: v.boolean(),
    /** What in it only a person decides (lib/merging), from the files it changes. Absent: the files were not reported. */
    kept: v.optional(v.array(v.string())),
    /** It changes what people see. */
    visible: v.optional(v.boolean()),
    pictures: v.optional(v.array(v.object({ where: v.optional(v.string()), before: v.string(), after: v.string() }))),
    by: v.string(),
    at: v.number(),
    reviews: v.array(
      v.object({
        by: v.string(),
        login: v.string(),
        person: v.boolean(),
        verdict: v.union(v.literal("pass"), v.literal("changes")),
        note: v.string(),
        at: v.number(),
      }),
    ),
  })
    .index("by_sha", ["tenant", "repo", "sha"])
    .index("by_item", ["tenant", "itemId"])
    .index("by_at", ["tenant", "at"]),

  // One thing the team knows, in a sentence, with where it comes from. What an
  // agent is unsure about, or what looks personal, is "held": only the person it
  // acts for can see it, until they share it or keep it to themselves.
  facts: defineTable({
    tenant: v.string(),
    factId: v.string(),
    /** Empty for what holds everywhere in the organization. */
    projectId: v.optional(v.string()),
    about: v.string(),
    text: v.string(),
    state: v.union(v.literal("held"), v.literal("private"), v.literal("shared"), v.literal("replaced")),
    heldWhy: v.optional(v.string()),
    /** The person it is credited to, and the hand that wrote it: `<login>/<agent>`. */
    login: v.string(),
    by: v.string(),
    at: v.number(),
    /** Others who said the same thing. */
    also: v.array(v.object({ by: v.string(), at: v.number() })),
    sources: v.array(v.object({ kind: v.union(v.literal("page"), v.literal("link"), v.literal("item"), v.literal("talk")), ref: v.string(), title: v.string(), sha: v.optional(v.string()) })),
    /** Repositories of its pages: only a fresh yes from GitHub to every one of them opens it. */
    citeRepos: v.array(v.string()),
    /** Repositories of its assignments and conversations: closed like the work in them. */
    repos: v.array(v.string()),
    /** Shared facts that say something else about the same thing. Both stay until it is settled. */
    rivals: v.array(v.string()),
    /** Facts that someone said hold beside this one. */
    beside: v.array(v.string()),
    replacedBy: v.optional(v.string()),
    until: v.optional(v.number()),
    /** A person's login, or `<login>/<agent>`: what an agent confirmed never reads as a person's word. */
    checkedBy: v.optional(v.string()),
    checkedAt: v.optional(v.number()),
    checkedWhy: v.optional(v.string()),
    doubt: v.optional(v.object({ by: v.string(), why: v.string(), at: v.number() })),
  })
    .index("by_factId", ["tenant", "factId"])
    .index("by_state", ["tenant", "state"])
    .index("by_login", ["tenant", "login"]),

  // A conversation of a project, for people and agents together. It needs no
  // assignment; when it turns into work, it belongs to exactly one.
  talks: defineTable({
    tenant: v.string(),
    talkId: v.string(),
    projectId: v.string(),
    title: v.string(),
    login: v.string(),
    by: v.string(),
    at: v.number(),
    lastAt: v.number(),
    lines: v.number(),
    people: v.array(v.string()),
    /** Only for those who may open these repositories. */
    repos: v.array(v.string()),
    waitsFor: v.optional(v.string()),
    /** The line that asked for them. */
    waitsSince: v.optional(v.string()),
    itemId: v.optional(v.string()),
    workBy: v.optional(v.string()),
    workAt: v.optional(v.number()),
    closedBy: v.optional(v.string()),
    closedAt: v.optional(v.number()),
  })
    .index("by_talkId", ["tenant", "talkId"])
    .index("by_project", ["tenant", "projectId", "lastAt"])
    .index("by_item", ["tenant", "itemId"])
    .index("by_waitsFor", ["tenant", "waitsFor"]),

  talk_lines: defineTable({
    tenant: v.string(),
    talkId: v.string(),
    lineId: v.string(),
    kind: v.union(v.literal("said"), v.literal("work"), v.literal("apart"), v.literal("closed"), v.literal("opened")),
    by: v.string(),
    text: v.string(),
    itemId: v.optional(v.string()),
    /** Taken back by whoever said it. The words are gone, not only hidden. */
    gone: v.optional(v.boolean()),
    /** The question this answered, open again if the answer is taken back. */
    answers: v.optional(v.string()),
    at: v.number(),
  })
    .index("by_talk", ["tenant", "talkId", "at"])
    .index("by_lineId", ["tenant", "lineId"]),
};
