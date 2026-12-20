import type { Doc } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { generateScopedId, generateShortId } from "./ids";
import { findOverlapMatches, makeOverlapKey } from "./overlaps";
import { normalizeLogin, parseActor, sanitizeOneLine } from "./sanitize";

export type EventType = Doc<"events">["type"];

export async function appendEvent(
  ctx: MutationCtx,
  args: {
    at: number;
    actor: string;
    type: EventType;
    payload: Record<string, unknown>;
    tenant?: string;
  },
): Promise<void> {
  const tenant = args.tenant?.trim().toLowerCase() || undefined;
  await ctx.db.insert("events", {
    at: args.at,
    actor: args.actor,
    type: args.type,
    payloadJson: JSON.stringify(args.payload),
    ...(tenant ? { tenant } : {}),
  });
}

export async function ensurePersonAndActor(
  ctx: MutationCtx,
  args: {
    login: string;
    name?: string;
    actor: string;
    now: number;
    tenant?: string;
  },
): Promise<void> {
  const login = normalizeLogin(args.login);
  const tenant = args.tenant?.trim().toLowerCase() || undefined;
  const existingPerson = await ctx.db
    .query("people")
    .withIndex("by_login", (q) => q.eq("login", login))
    .first();

  if (!existingPerson) {
    await ctx.db.insert("people", {
      login,
      name: sanitizeOneLine(args.name || login, 80),
      aliases: [],
      kind: "human",
    });
  } else if (args.name && existingPerson.name === login) {
    await ctx.db.patch(existingPerson._id, {
      name: sanitizeOneLine(args.name, 80),
    });
  }

  const { agent } = parseActor(args.actor);
  const existingActor = await ctx.db
    .query("actors")
    .withIndex("by_actorId", (q) => q.eq("actorId", args.actor))
    .first();

  if (!existingActor) {
    await ctx.db.insert("actors", {
      actorId: args.actor,
      login,
      agent,
      lastSeenAt: args.now,
      seenTenants: tenant ? [{ tenant, lastSeenAt: args.now }] : undefined,
    });
  } else {
    const patch: {
      lastSeenAt: number;
      seenTenants?: Array<{ tenant: string; lastSeenAt: number }>;
    } = {
      lastSeenAt: Math.max(existingActor.lastSeenAt, args.now),
    };
    if (tenant) {
      const prev = existingActor.seenTenants ?? [];
      const idx = prev.findIndex((entry) => entry.tenant === tenant);
      if (idx === -1) {
        patch.seenTenants = [...prev, { tenant, lastSeenAt: args.now }];
      } else {
        patch.seenTenants = prev.map((entry, i) =>
          i === idx
            ? { tenant, lastSeenAt: Math.max(entry.lastSeenAt, args.now) }
            : entry,
        );
      }
    }
    await ctx.db.patch(existingActor._id, patch);
  }
}

export async function allocateIntentId(ctx: MutationCtx): Promise<string> {
  for (let i = 0; i < 32; i++) {
    const candidate = generateShortId("i");
    const existing = await ctx.db
      .query("intents")
      .withIndex("by_intentId", (q) => q.eq("intentId", candidate))
      .first();
    if (!existing) return candidate;
  }
  throw new Error("Failed to allocate unique intent ID");
}

export async function allocateLandingId(ctx: MutationCtx): Promise<string> {
  for (let i = 0; i < 32; i++) {
    const candidate = generateShortId("l");
    const existing = await ctx.db
      .query("landings")
      .withIndex("by_landingId", (q) => q.eq("landingId", candidate))
      .first();
    if (!existing) return candidate;
  }
  throw new Error("Failed to allocate unique landing ID");
}

export async function allocateAskId(ctx: MutationCtx): Promise<string> {
  for (let i = 0; i < 32; i++) {
    const candidate = generateShortId("a");
    const existing = await ctx.db
      .query("asks")
      .withIndex("by_askId", (q) => q.eq("askId", candidate))
      .first();
    if (!existing) return candidate;
  }
  throw new Error("Failed to allocate unique ask ID");
}

export async function allocateWorkItemId(ctx: MutationCtx): Promise<string> {
  for (let i = 0; i < 64; i++) {
    const candidate = generateScopedId("w");
    const existing = await ctx.db
      .query("work_items")
      .withIndex("by_itemId", (q) => q.eq("itemId", candidate))
      .first();
    if (!existing) return candidate;
  }
  throw new Error("Failed to allocate unique work item ID");
}

export async function allocateMilestoneId(
  ctx: MutationCtx,
  tenant: string,
  projectId: string,
): Promise<string> {
  for (let i = 0; i < 64; i++) {
    const candidate = generateScopedId("m");
    const existing = await ctx.db
      .query("milestones")
      .withIndex("by_tenant_project_milestoneId", (q) =>
        q.eq("tenant", tenant).eq("projectId", projectId).eq("milestoneId", candidate),
      )
      .first();
    if (!existing) return candidate;
  }
  throw new Error("Failed to allocate unique milestone ID");
}

export function getExtraIgnoredFiles(): string[] {
  const raw = process.env.LATTICE_IGNORE_FILES;
  if (!raw) return [];
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export interface ActiveOverlapSummary {
  otherIntentId: string;
  reason: "file" | "branch" | "pr" | "area";
  detail: string;
  isNew: boolean;
}

export async function recomputeOverlapsForIntent(
  ctx: MutationCtx,
  intent: Doc<"intents">,
  now: number,
  extraIgnores: string[] = getExtraIgnoredFiles(),
): Promise<ActiveOverlapSummary[]> {
  if (intent.state !== "live" && intent.state !== "quiet") {
    await deactivateOverlapsForIntent(ctx, intent.intentId);
    return [];
  }

  const livePeers = await ctx.db
    .query("intents")
    .withIndex("by_repo_state", (q) =>
      q.eq("repo", intent.repo).eq("state", "live"),
    )
    .collect();
  const quietPeers = await ctx.db
    .query("intents")
    .withIndex("by_repo_state", (q) =>
      q.eq("repo", intent.repo).eq("state", "quiet"),
    )
    .collect();

  const peers = [...livePeers, ...quietPeers].filter(
    (p) =>
      p.intentId !== intent.intentId &&
      (p.tenant ?? undefined) === (intent.tenant ?? undefined),
  );

  const currentKeys = new Set<string>();
  const summaries: ActiveOverlapSummary[] = [];

  for (const peer of peers) {
    const matches = findOverlapMatches(intent, peer, extraIgnores);
    for (const match of matches) {
      const { overlapKey, a, b } = makeOverlapKey(
        intent.intentId,
        peer.intentId,
        match.reason,
        match.detail,
      );
      currentKeys.add(overlapKey);

      const existing = await ctx.db
        .query("overlaps")
        .withIndex("by_overlapKey", (q) => q.eq("overlapKey", overlapKey))
        .first();

      let isNew = false;
      if (!existing) {
        isNew = true;
        await ctx.db.insert("overlaps", {
          overlapKey,
          a,
          b,
          repo: intent.repo,
          reason: match.reason,
          detail: match.detail,
          firstSeenAt: now,
          toldAt: now,
          active: true,
        });
        await appendEvent(ctx, {
          at: now,
          actor: intent.actor,
          type: "overlap.seen",
          tenant: intent.tenant,
          payload: {
            a,
            b,
            repo: intent.repo,
            reason: match.reason,
            detail: match.detail,
          },
        });
      } else if (!existing.active) {
        await ctx.db.patch(existing._id, { active: true });
      }

      summaries.push({
        otherIntentId: peer.intentId,
        reason: match.reason,
        detail: match.detail,
        isNew,
      });
    }
  }

  // Deactivate stale overlaps for this intent that no longer match
  const asA = await ctx.db
    .query("overlaps")
    .withIndex("by_a", (q) => q.eq("a", intent.intentId))
    .collect();
  const asB = await ctx.db
    .query("overlaps")
    .withIndex("by_b", (q) => q.eq("b", intent.intentId))
    .collect();

  for (const row of [...asA, ...asB]) {
    if (row.active && !currentKeys.has(row.overlapKey)) {
      await ctx.db.patch(row._id, { active: false });
    }
  }

  return summaries;
}

export async function deactivateOverlapsForIntent(
  ctx: MutationCtx,
  intentId: string,
): Promise<void> {
  const asA = await ctx.db
    .query("overlaps")
    .withIndex("by_a", (q) => q.eq("a", intentId))
    .collect();
  const asB = await ctx.db
    .query("overlaps")
    .withIndex("by_b", (q) => q.eq("b", intentId))
    .collect();

  for (const row of [...asA, ...asB]) {
    if (row.active) {
      await ctx.db.patch(row._id, { active: false });
    }
  }
}
