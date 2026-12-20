// One-time, repeatable labeling of pre-upgrade records with their organization.
//
// Lattice scopes every team feed (asks, intents, landings, GitHub activity,
// event history) by an organization label (`tenant`). Rows written before that
// scoping existed carry no label, so the scoped views hide them and replies to
// open asks return `ask_not_found`. This module stamps the single organization
// of a DEDICATED single-organization server onto those rows. Nothing else is
// changed: ids, links, replies, states, timestamps, tokens and sessions stay
// exactly as they were.
//
// Internal functions only (run with `npx convex run`, never reachable over
// HTTP). See docs/legacy-org-labeling.md for the runbook.
//
//   legacyOrgLabel:preview  (query)     read-only plan, conflicts, fingerprint
//   legacyOrgLabel:apply    (mutation)  labels rows; all-or-nothing; no-op on rerun
//   legacyOrgLabel:verify   (query)     confirms nothing is left unlabeled
//   legacyOrgLabel:revert   (mutation)  removes only the labels a manifest names
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import {
  internalMutation,
  internalQuery,
  type QueryCtx,
} from "./_generated/server";

/** Tables whose rows carry an optional organization label that we backfill. */
const LABELED_TABLES = [
  "asks",
  "intents",
  "landings",
  "gh_activity",
  "events",
] as const;
type LabeledTable = (typeof LABELED_TABLES)[number];

/** Tables that already require a label; scanned only to detect other orgs. */
const GUARD_TABLES = [
  "tokens",
  "sessions",
  "projects",
  "milestones",
  "work_items",
] as const;
type GuardTable = (typeof GUARD_TABLES)[number];

export interface Conflict {
  table: string;
  id: string;
  reason: string;
}

export interface Manifest {
  asks: string[];
  intents: string[];
  landings: string[];
  gh_activity: string[];
  events: string[];
  /** actors that gained an organization entry in `seenTenants`. */
  actors: string[];
}

export interface Analysis {
  org: string;
  /** Ready to apply: no conflicts. */
  ok: boolean;
  conflicts: Conflict[];
  /** Rows per table, how many already carry the org label, how many will get it. */
  tables: Record<
    string,
    { total: number; labeled: number; unlabeled: number }
  >;
  /** Count of actors that would gain an org entry. */
  actorsToLabel: number;
  /** Total rows (including actors) that apply would change. */
  toLabel: number;
  /** Rows left untouched on purpose: legacy tokens and sessions. */
  unlabeledCredentials: { tokens: number; sessions: number };
  fingerprint: string;
  manifest: Manifest;
}

function norm(raw: string | undefined | null): string | undefined {
  return raw?.trim().toLowerCase() || undefined;
}

/** The organization this server is dedicated to; refuses anything else. */
function requireDedicatedOrg(rawOrg: string): string {
  const org = norm(rawOrg);
  if (!org) throw new Error("org is required");
  const configured = norm(process.env.LATTICE_GITHUB_ORG);
  if (!configured) {
    throw new Error(
      "LATTICE_GITHUB_ORG is not set: this step only runs on a server dedicated to one organization",
    );
  }
  if (configured !== org) {
    throw new Error(
      `org '${org}' does not match this server's configured organization; nothing was read or changed`,
    );
  }
  return org;
}

/** Order-independent 32-bit FNV-1a over sorted strings. */
function fingerprintOf(parts: string[]): string {
  let h = 0x811c9dc5;
  for (const s of [...parts].sort()) {
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    h ^= 0xff;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

function labelConflict(
  table: string,
  id: string,
  tenant: string | undefined,
  org: string,
  out: Conflict[],
): "unlabeled" | "labeled" | "bad" {
  if (tenant === undefined) return "unlabeled";
  if (tenant === org) return "labeled";
  if (norm(tenant) === org) {
    out.push({
      table,
      id,
      reason: `label '${tenant}' is not in canonical lowercase form`,
    });
  } else if (tenant.trim() === "") {
    out.push({ table, id, reason: "blank label" });
  } else {
    out.push({
      table,
      id,
      reason: `belongs to a different organization ('${tenant}')`,
    });
  }
  return "bad";
}

export async function analyze(ctx: QueryCtx, rawOrg: string): Promise<Analysis> {
  const org = requireDedicatedOrg(rawOrg);
  const conflicts: Conflict[] = [];
  const tables: Analysis["tables"] = {};
  const manifest: Manifest = {
    asks: [],
    intents: [],
    landings: [],
    gh_activity: [],
    events: [],
    actors: [],
  };

  const rows = {
    asks: await ctx.db.query("asks").collect(),
    intents: await ctx.db.query("intents").collect(),
    landings: await ctx.db.query("landings").collect(),
    gh_activity: await ctx.db.query("gh_activity").collect(),
    events: await ctx.db.query("events").collect(),
  } as const;

  for (const table of LABELED_TABLES) {
    const stats = { total: 0, labeled: 0, unlabeled: 0 };
    for (const row of rows[table] as Array<{ _id: Id<LabeledTable>; tenant?: string }>) {
      stats.total++;
      const kind = labelConflict(table, row._id, row.tenant, org, conflicts);
      if (kind === "unlabeled") {
        stats.unlabeled++;
        manifest[table].push(row._id);
      } else if (kind === "labeled") {
        stats.labeled++;
      }
    }
    tables[table] = stats;
  }

  // Already-labeled tables: only look for other organizations.
  let unlabeledTokens = 0;
  let unlabeledSessions = 0;
  for (const table of GUARD_TABLES) {
    const all = (await ctx.db.query(table).collect()) as Array<{
      _id: Id<GuardTable>;
      tenant?: string;
    }>;
    let labeled = 0;
    for (const row of all) {
      const kind = labelConflict(table, row._id, row.tenant, org, conflicts);
      if (kind === "labeled") labeled++;
      if (kind === "unlabeled") {
        if (table === "tokens") unlabeledTokens++;
        else if (table === "sessions") unlabeledSessions++;
        else {
          conflicts.push({ table, id: row._id, reason: "missing label" });
        }
      }
    }
    tables[table] = {
      total: all.length,
      labeled,
      unlabeled: all.length - labeled,
    };
  }

  // Actors: additive per-org presence entries.
  const actors = await ctx.db.query("actors").collect();
  let actorsLabeled = 0;
  for (const a of actors) {
    const seen = a.seenTenants ?? [];
    const others = seen.filter((s) => s.tenant !== org);
    for (const s of others) {
      conflicts.push({
        table: "actors",
        id: a._id,
        reason: `presence recorded for a different organization ('${s.tenant}')`,
      });
    }
    if (seen.some((s) => s.tenant === org)) actorsLabeled++;
    else manifest.actors.push(a._id);
  }
  tables.actors = {
    total: actors.length,
    labeled: actorsLabeled,
    unlabeled: actors.length - actorsLabeled,
  };

  // Ids must be unique, or a link could resolve to more than one record.
  const dup = (table: string, ids: string[], rowIds: string[]) => {
    const seen = new Map<string, string>();
    ids.forEach((id, i) => {
      const prev = seen.get(id);
      if (prev) {
        conflicts.push({ table, id: rowIds[i]!, reason: `duplicate id '${id}' (also ${prev})` });
      } else seen.set(id, rowIds[i]!);
    });
  };
  dup("asks", rows.asks.map((r) => r.askId), rows.asks.map((r) => r._id));
  dup("intents", rows.intents.map((r) => r.intentId), rows.intents.map((r) => r._id));
  dup("landings", rows.landings.map((r) => r.landingId), rows.landings.map((r) => r._id));

  // Links must resolve (and, via the label checks above, stay in this org).
  const intentIds = new Set(rows.intents.map((r) => r.intentId));
  const workItemIds = new Set(
    (await ctx.db.query("work_items").collect()).map((r) => r.itemId),
  );
  const unresolved = (
    table: string,
    id: string,
    field: string,
    value: string | undefined,
    known: Set<string>,
  ) => {
    if (value !== undefined && !known.has(value)) {
      conflicts.push({
        table,
        id,
        reason: `${field} '${value}' does not resolve to a record on this server`,
      });
    }
  };
  for (const i of rows.intents) {
    unresolved("intents", i._id, "workItemId", i.workItemId, workItemIds);
  }
  for (const l of rows.landings) {
    unresolved("landings", l._id, "intentId", l.intentId, intentIds);
    unresolved("landings", l._id, "workItemId", l.workItemId, workItemIds);
  }
  for (const g of rows.gh_activity) {
    unresolved("gh_activity", g._id, "matchedIntentId", g.matchedIntentId, intentIds);
  }

  // Steward intents are idempotent per (org, task): labeling must not make two
  // distinct rows collide on that key.
  const taskOwners = new Map<string, string>();
  for (const i of rows.intents) {
    if (i.source !== "steward" || !i.task) continue;
    if (i.tenant !== undefined && i.tenant !== org) continue;
    const prev = taskOwners.get(i.task);
    if (prev) {
      conflicts.push({
        table: "intents",
        id: i._id,
        reason: `steward task '${i.task}' would collide with intent ${prev} once labeled`,
      });
    } else taskOwners.set(i.task, i._id);
  }

  const toLabel =
    LABELED_TABLES.reduce((n, t) => n + manifest[t].length, 0) +
    manifest.actors.length;
  const fingerprint = fingerprintOf([
    org,
    ...LABELED_TABLES.flatMap((t) => manifest[t].map((id) => `${t}:${id}`)),
    ...manifest.actors.map((id) => `actors:${id}`),
    ...conflicts.map((c) => `conflict:${c.table}:${c.id}:${c.reason}`),
  ]);

  return {
    org,
    ok: conflicts.length === 0,
    conflicts,
    tables,
    actorsToLabel: manifest.actors.length,
    toLabel,
    unlabeledCredentials: { tokens: unlabeledTokens, sessions: unlabeledSessions },
    fingerprint,
    manifest,
  };
}

function summarize(a: Analysis, includeManifest: boolean) {
  const { manifest, ...rest } = a;
  return includeManifest ? { ...rest, manifest } : rest;
}

export const preview = internalQuery({
  args: { org: v.string() },
  handler: async (ctx, args) => summarize(await analyze(ctx, args.org), false),
});

export const verify = internalQuery({
  args: { org: v.string() },
  handler: async (ctx, args) => {
    const a = await analyze(ctx, args.org);
    return {
      ...summarize(a, false),
      /** True only when the plan is conflict-free and nothing is left to label. */
      verified: a.ok && a.toLabel === 0,
    };
  },
});

export const apply = internalMutation({
  args: {
    org: v.string(),
    /** `fingerprint` from the preview you reviewed; apply refuses if the store changed. */
    expectedFingerprint: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const a = await analyze(ctx, args.org);
    if (!a.ok) {
      throw new Error(
        `refusing to label: ${a.conflicts.length} conflicting record(s); nothing was changed. Run preview for the list.`,
      );
    }
    if (a.toLabel === 0) {
      // Rerun or empty store: nothing to do.
      return { changed: 0, org: a.org, noop: true, manifest: a.manifest };
    }
    if (!args.expectedFingerprint) {
      throw new Error(
        "expectedFingerprint is required: run preview and pass its fingerprint",
      );
    }
    if (args.expectedFingerprint !== a.fingerprint) {
      throw new Error(
        "the store changed since the preview (fingerprint mismatch); nothing was changed. Run preview again",
      );
    }

    for (const table of LABELED_TABLES) {
      for (const id of a.manifest[table]) {
        // Only the label changes; every other field is left as it was.
        await ctx.db.patch(id as Id<typeof table>, { tenant: a.org });
      }
    }
    for (const id of a.manifest.actors) {
      const actor = (await ctx.db.get(id as Id<"actors">)) as Doc<"actors">;
      await ctx.db.patch(actor._id, {
        seenTenants: [
          ...(actor.seenTenants ?? []),
          { tenant: a.org, lastSeenAt: actor.lastSeenAt },
        ],
      });
    }

    // Same transaction: if anything is still unlabeled the whole thing rolls back.
    const after = await analyze(ctx, a.org);
    if (!after.ok || after.toLabel !== 0) {
      throw new Error("post-label verification failed; rolled back");
    }
    return { changed: a.toLabel, org: a.org, noop: false, manifest: a.manifest };
  },
});

const manifestValidator = v.object({
  asks: v.array(v.string()),
  intents: v.array(v.string()),
  landings: v.array(v.string()),
  gh_activity: v.array(v.string()),
  events: v.array(v.string()),
  actors: v.array(v.string()),
});

/**
 * Recovery: remove the label from exactly the rows an `apply` manifest lists,
 * and only where it still equals `org`. Use before traffic resumes; after that,
 * restore from a backup instead (see the runbook).
 */
export const revert = internalMutation({
  args: { org: v.string(), manifest: manifestValidator },
  handler: async (ctx, args) => {
    const org = requireDedicatedOrg(args.org);
    let changed = 0;
    for (const table of LABELED_TABLES) {
      for (const id of args.manifest[table]) {
        const row = (await ctx.db.get(id as Id<typeof table>)) as
          | { _id: Id<typeof table>; tenant?: string }
          | null;
        if (!row || row.tenant !== org) continue;
        await ctx.db.patch(row._id, { tenant: undefined });
        changed++;
      }
    }
    for (const id of args.manifest.actors) {
      const actor = await ctx.db.get(id as Id<"actors">);
      if (!actor?.seenTenants?.some((s) => s.tenant === org)) continue;
      const rest = actor.seenTenants.filter((s) => s.tenant !== org);
      await ctx.db.patch(actor._id, {
        seenTenants: rest.length > 0 ? rest : undefined,
      });
      changed++;
    }
    return { changed, org };
  },
});
