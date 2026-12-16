import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import {
  internalAction,
  internalMutation,
  internalQuery,
  type QueryCtx,
} from "./_generated/server";
import { appendEvent } from "./lib/dbHelpers";
import {
  GH_HEADERS,
  getInstallationToken,
  readAppCredentials,
} from "./lib/github";
import {
  CANDIDATES_PER_TERM,
  KNOWLEDGE_KINDS,
  MAX_DOC_BYTES,
  MAX_RESULTS,
  MAX_STORED_BYTES,
  MAX_SYNC_BYTES,
  MAX_SYNC_PAGES,
  buildNewPage,
  lintDocs,
  makeSnippet,
  normalizeKind,
  parsePage,
  parseSearchQuery,
  readInstanceConfig,
  scoreDoc,
  storedBytes,
  validatePagePath,
  type InstanceConfig,
  type KnowledgeKind,
  type LintReport,
  type SearchHit,
} from "./lib/knowledge";

const pageValidator = v.object({
  path: v.string(),
  title: v.string(),
  kind: v.string(),
  body: v.string(),
  searchText: v.string(),
  fromRefs: v.array(v.string()),
  links: v.array(v.object({ href: v.string(), line: v.number() })),
  sha: v.string(),
});

const MAX_ADD_BYTES = 100_000;

function knowledgeDir(): string {
  return readInstanceConfig(process.env)?.dir ?? "knowledge";
}

// ---------------------------------------------------------------------------
// Index writes: begin -> stage (bounded batches) -> publish
//
// A sync claims a generation number, writes its pages under it, and only the
// final publish makes them visible (one patch of knowledge_sync.gen). A failed
// or superseded sync therefore leaves the previous index exactly as it was,
// and only the newest claim may stage or publish.
// ---------------------------------------------------------------------------

type DbCtx = { db: QueryCtx["db"] };

type Row = Doc<"knowledge">;
function isVisible(r: Row, published: number): boolean {
  return r.gen <= published && (r.goneAt === undefined || r.goneAt > published);
}

async function publishedGen(ctx: DbCtx): Promise<number> {
  return (await ctx.db.query("knowledge_sync").first())?.gen ?? 0;
}

export const getIndexedShas = internalQuery({
  args: {},
  handler: async (ctx): Promise<{ path: string; sha: string; bytes: number }[]> => {
    const P = await publishedGen(ctx);
    const rows = await ctx.db.query("knowledge").collect();
    return rows
      .filter((r) => isVisible(r, P))
      .map((r) => ({ path: r.path, sha: r.sha, bytes: storedBytes(r) }));
  },
});

/** Claims the next generation and discards anything an older, unfinished sync staged. */
export const beginSync = internalMutation({
  args: { repo: v.string() },
  handler: async (ctx, args): Promise<{ claim: number }> => {
    let sync = await ctx.db
      .query("knowledge_sync")
      .withIndex("by_repo", (q) => q.eq("repo", args.repo))
      .first();
    if (!sync) {
      const id = await ctx.db.insert("knowledge_sync", {
        repo: args.repo,
        headSha: "",
        syncedAt: 0,
        pages: 0,
        gen: 0,
        claim: 0,
      });
      sync = (await ctx.db.get(id))!;
    }
    const P = sync.gen;
    for (const r of await ctx.db.query("knowledge").collect()) {
      if (r.gen > P) await ctx.db.delete(r._id);
      else if (r.goneAt !== undefined && r.goneAt > P) {
        await ctx.db.patch(r._id, { goneAt: undefined });
      }
    }
    const claim = sync.claim + 1;
    await ctx.db.patch(sync._id, { claim });
    return { claim };
  },
});

/** Stages pages under `claim`; throws "superseded" if a newer sync has begun. */
export const stagePages = internalMutation({
  args: {
    repo: v.string(),
    claim: v.number(),
    pages: v.array(pageValidator),
    now: v.optional(v.number()),
  },
  handler: async (ctx, args): Promise<{ staged: number }> => {
    const sync = await ctx.db
      .query("knowledge_sync")
      .withIndex("by_repo", (q) => q.eq("repo", args.repo))
      .first();
    if (!sync || sync.claim !== args.claim) throw new Error("superseded");
    const now = args.now ?? Date.now();
    let staged = 0;
    for (const page of args.pages) {
      const rows = await ctx.db
        .query("knowledge")
        .withIndex("by_path", (q) => q.eq("path", page.path))
        .collect();
      const live = rows.find((r) => isVisible(r, sync.gen));
      if (live && live.sha === page.sha) continue;
      await ctx.db.insert("knowledge", { ...page, gen: args.claim, updatedAt: now });
      if (live) await ctx.db.patch(live._id, { goneAt: args.claim });
      staged++;
    }
    return { staged };
  },
});

/**
 * Makes the staged generation visible in one write. With `keep`, pages not
 * listed are removed (only pass it for a complete, untruncated tree).
 */
export const publishSync = internalMutation({
  args: {
    repo: v.string(),
    claim: v.number(),
    headSha: v.optional(v.string()),
    keep: v.optional(v.array(v.string())),
    actor: v.string(),
    now: v.optional(v.number()),
  },
  handler: async (ctx, args): Promise<{ changed: number; removed: number }> => {
    const sync = await ctx.db
      .query("knowledge_sync")
      .withIndex("by_repo", (q) => q.eq("repo", args.repo))
      .first();
    if (!sync || sync.claim !== args.claim) throw new Error("superseded");
    const now = args.now ?? Date.now();
    const P = sync.gen;
    const rows = await ctx.db.query("knowledge").collect();
    const staged = rows.filter((r) => r.gen === args.claim);
    for (const r of staged) {
      await appendEvent(ctx, {
        at: now,
        actor: args.actor,
        type: "knowledge.saved",
        payload: { path: r.path, sha: r.sha, kind: r.kind },
      });
    }
    const removedIds = new Set<string>();
    if (args.keep) {
      const keep = new Set(args.keep);
      for (const r of rows) {
        if (!isVisible(r, P) || keep.has(r.path)) continue;
        removedIds.add(r._id);
        await appendEvent(ctx, {
          at: now,
          actor: args.actor,
          type: "knowledge.saved",
          payload: { path: r.path, removed: true },
        });
      }
    }
    // Rows replaced or removed by this generation are garbage once it is published.
    let live = 0;
    for (const r of rows) {
      const replaced = r.goneAt !== undefined && r.goneAt <= args.claim;
      if (replaced || removedIds.has(r._id)) await ctx.db.delete(r._id);
      else live++;
    }
    const removed = removedIds.size;
    await ctx.db.patch(sync._id, {
      gen: args.claim,
      headSha: args.headSha ?? sync.headSha,
      syncedAt: now,
      pages: live,
    });
    return { changed: staged.length, removed };
  },
});

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

/** Shared by the CLI endpoint and the member-only web queries (convex/web.ts). */
export async function searchCore(
  ctx: DbCtx,
  args: { q: string; limit?: number },
): Promise<{ hits: SearchHit[]; note?: string }> {
  {
    const pq = parseSearchQuery(args.q);
    const max = Math.min(Math.max(Math.floor(args.limit ?? 10), 1), MAX_RESULTS);
    if (pq.unknownKind) {
      return {
        hits: [],
        note: `unknown kind "${pq.unknownKind}" (kinds: ${KNOWLEDGE_KINDS.join(", ")})`,
      };
    }
    if (pq.terms.length === 0 && !pq.kind && pq.inPrefix === undefined) {
      return { hits: [], note: "give search words, kind:<kind> or in:<folder>" };
    }

    const P = await publishedGen(ctx);
    let docs: Doc<"knowledge">[];
    const scores = new Map<string, number>();
    if (pq.terms.length === 0) {
      docs = pq.kind
        ? await ctx.db
            .query("knowledge")
            .withIndex("by_kind", (q) => q.eq("kind", pq.kind!))
            .collect()
        : await ctx.db.query("knowledge").collect();
      docs = docs.filter((r) => isVisible(r, P));
    } else {
      // One search per term, then every term must match: Convex's search
      // ranks with OR semantics, and "all my words" is what a lookup means.
      let acc: Map<string, Doc<"knowledge">> | null = null;
      for (const term of pq.terms) {
        const rows = await ctx.db
          .query("knowledge")
          .withSearchIndex("search_text", (q) => {
            const base = q.search("searchText", term);
            return pq.kind ? base.eq("kind", pq.kind) : base;
          })
          .take(CANDIDATES_PER_TERM);
        const next = new Map<string, Doc<"knowledge">>();
        for (const r of rows) {
          if (!isVisible(r, P)) continue;
          if (acc === null || acc.has(r._id)) next.set(r._id, r);
        }
        acc = next;
        if (acc.size === 0) break;
      }
      docs = [...(acc?.values() ?? [])];
    }

    const prefix = pq.inPrefix;
    const hits = docs
      .filter(
        (d) =>
          prefix === undefined ||
          d.path === prefix ||
          d.path === `${prefix}.md` ||
          d.path.startsWith(`${prefix}/`),
      )
      .map((d) => {
        const score = pq.terms.length ? scoreDoc(d, pq.terms) : 0;
        if (score !== null) scores.set(d.path, score);
        return { d, score };
      })
      .filter((x): x is { d: Doc<"knowledge">; score: number } => x.score !== null)
      .sort((a, b) => b.score - a.score || a.d.path.localeCompare(b.d.path))
      .slice(0, max)
      .map(
        ({ d }): SearchHit => ({
          path: d.path,
          title: d.title,
          kind: d.kind,
          snippet: pq.terms.length ? makeSnippet(d.body, pq.terms) : "",
        }),
      );
    if (hits.length === 0) {
      if (P === 0) {
        return {
          hits,
          note: "knowledge index is empty (is the instance repo configured and the App installed?)",
        };
      }
    }
    return { hits };
  }
}

export const search = internalQuery({
  args: { q: v.string(), limit: v.optional(v.number()) },
  handler: async (ctx, args): Promise<{ hits: SearchHit[]; note?: string }> =>
    searchCore(ctx, args),
});

export type PageLookup =
  | { page: Doc<"knowledge"> }
  | { ambiguous: string[] }
  | { notFound: true };

export async function getPageCore(ctx: DbCtx, args: { path: string }): Promise<PageLookup> {
  {
    const dir = knowledgeDir();
    let want = args.path.trim().replace(/\\/g, "/").replace(/^\.?\/+/, "");
    if (want.startsWith(`${dir}/`)) want = want.slice(dir.length + 1);
    if (!want) return { notFound: true };
    const P = await publishedGen(ctx);
    for (const candidate of [want, want.endsWith(".md") ? null : `${want}.md`]) {
      if (!candidate) continue;
      const hit = (
        await ctx.db
          .query("knowledge")
          .withIndex("by_path", (q) => q.eq("path", candidate))
          .collect()
      ).find((r) => isVisible(r, P));
      if (hit) return { page: hit };
    }
    // Loose match: a unique page whose path ends with what was typed.
    const all = (await ctx.db.query("knowledge").collect()).filter((r) => isVisible(r, P));
    const tail = want.replace(/\.md$/, "");
    const matches = all.filter((d) => {
      const bare = d.path.replace(/\.md$/, "");
      return bare === tail || bare.endsWith(`/${tail}`) || bare.split("/").pop() === tail;
    });
    if (matches.length === 1) return { page: matches[0]! };
    if (matches.length > 1) return { ambiguous: matches.map((m) => m.path).sort() };
    return { notFound: true };
  }
}

export const getPage = internalQuery({
  args: { path: v.string() },
  handler: async (ctx, args): Promise<PageLookup> => getPageCore(ctx, args),
});

/** Every visible page (no bodies) plus what the index reflects, for the web browse view. */
export async function listCore(ctx: DbCtx): Promise<{
  pages: { path: string; title: string; kind: string }[];
  headSha?: string;
  syncedAt?: number;
}> {
  const sync = await ctx.db.query("knowledge_sync").first();
  const P = sync?.gen ?? 0;
  const rows = (await ctx.db.query("knowledge").collect()).filter((r) => isVisible(r, P));
  return {
    pages: rows
      .map((r) => ({ path: r.path, title: r.title, kind: r.kind }))
      .sort((a, b) => a.path.localeCompare(b.path)),
    headSha: sync?.headSha || undefined,
    syncedAt: sync?.syncedAt || undefined,
  };
}

/** GitHub URL of a page in the instance repo (default branch), or undefined when none is configured. */
export function sourceUrl(path: string): string | undefined {
  const cfg = readInstanceConfig(process.env);
  if (!cfg) return undefined;
  return `https://github.com/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/blob/HEAD/${encodePath(`${cfg.dir}/${path}`)}`;
}

export const lint = internalQuery({
  args: {},
  handler: async (
    ctx,
  ): Promise<{ report: LintReport; indexedSha?: string; syncedAt?: number }> => {
    const sync = await ctx.db.query("knowledge_sync").first();
    const P = sync?.gen ?? 0;
    const rows = (await ctx.db.query("knowledge").collect()).filter((r) => isVisible(r, P));
    const report = lintDocs(rows.map((r) => ({ path: r.path, links: r.links })));
    return { report, indexedSha: sync?.headSha, syncedAt: sync?.syncedAt };
  },
});

// ---------------------------------------------------------------------------
// GitHub: indexing
// ---------------------------------------------------------------------------

function ghRepoUrl(cfg: InstanceConfig, rest: string): string {
  return `https://api.github.com/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}${rest}`;
}

function encodePath(p: string): string {
  return p.split("/").map(encodeURIComponent).join("/");
}

async function ghJson<T>(url: string, token: string): Promise<T> {
  const res = await fetch(url, {
    headers: { ...GH_HEADERS, Authorization: `Bearer ${token}` },
  });
  if (!res.ok) throw new Error(`github_${res.status}`);
  return (await res.json()) as T;
}

function decodeBase64Utf8(b64: string): Uint8Array {
  const bin = atob(b64.replace(/\s+/g, ""));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function encodeBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

export interface SyncResult {
  ok: boolean;
  reason?: string;
  changed?: number;
  removed?: number;
  pages?: number;
  headSha?: string;
}

async function syncFromTree(
  ctx: { runQuery: any; runMutation: any },
  cfg: InstanceConfig,
  token: string,
  actor: string,
): Promise<SyncResult> {
  // Always index the repo's current default-branch head, whatever commit the
  // webhook named: a late or redelivered push for an older commit then just
  // re-indexes today's state instead of rolling the index back.
  // Claim first: only the newest claim may publish, so a sync that resolved an
  // older head before a newer sync started can never overwrite it.
  const repo = `${cfg.owner}/${cfg.repo}`;
  const { claim } = await ctx.runMutation(internal.knowledge.beginSync, { repo });
  const head = await ghJson<{ sha?: string }>(ghRepoUrl(cfg, "/commits/HEAD"), token);
  if (!head.sha) throw new Error("no_head");
  const headSha = head.sha;
  const treeRef = headSha;
  const tree = await ghJson<{
    sha?: string;
    truncated?: boolean;
    tree: { path: string; type: string; sha: string; size?: number }[];
  }>(ghRepoUrl(cfg, `/git/trees/${encodeURIComponent(treeRef)}?recursive=1`), token);

  const wanted: { rel: string; sha: string }[] = [];
  let totalBytes = 0;
  for (const e of tree.tree) {
    if (e.type !== "blob" || !e.path.startsWith(`${cfg.dir}/`) || !e.path.endsWith(".md")) continue;
    if ((e.size ?? 0) > MAX_DOC_BYTES) continue;
    const ok = validatePagePath(e.path, cfg.dir);
    if (ok.ok) {
      wanted.push({ rel: ok.path, sha: e.sha });
      totalBytes += e.size ?? 0;
    }
  }
  // The index must be readable in one Convex query (16 MiB), so refuse to start rather than half-index.
  if (wanted.length > MAX_SYNC_PAGES || totalBytes > MAX_SYNC_BYTES) {
    return { ok: false, reason: "knowledge_too_large" };
  }
  const indexedRows: { path: string; sha: string; bytes: number }[] = await ctx.runQuery(
    internal.knowledge.getIndexedShas,
    {},
  );
  const indexed = new Map<string, string>(indexedRows.map((r) => [r.path, r.sha]));
  const todo = wanted.filter((w) => indexed.get(w.rel) !== w.sha);
  let storedTotal = indexedRows.reduce((n, r) => n + r.bytes, 0);

  // Fetch and stage in bounded batches. Nothing is visible until publishSync,
  // so a failed fetch or write, or a newer sync taking over, leaves the old index.
  for (let i = 0; i < todo.length; i += 8) {
    const pages = await Promise.all(
      todo.slice(i, i + 8).map(async (w) => {
        const blob = await ghJson<{ content: string; encoding: string }>(
          ghRepoUrl(cfg, `/git/blobs/${w.sha}`),
          token,
        );
        if (blob.encoding !== "base64") throw new Error("blob_encoding");
        const text = new TextDecoder().decode(decodeBase64Utf8(blob.content));
        return toPage(w.rel, text, w.sha);
      }),
    );
    // Live plus staged rows are all read by publish and cleanup: stay inside Convex's read budget.
    storedTotal += pages.reduce((n, p) => n + storedBytes(p), 0);
    if (storedTotal > MAX_STORED_BYTES) throw new Error("knowledge_too_large");
    await ctx.runMutation(internal.knowledge.stagePages, { repo, claim, pages });
  }

  // Pruning on a truncated tree would delete pages that merely did not fit.
  const complete = tree.truncated !== true;
  const fin = await ctx.runMutation(internal.knowledge.publishSync, {
    repo,
    claim,
    headSha,
    keep: complete ? wanted.map((w) => w.rel) : undefined,
    actor,
  });
  return {
    ok: true,
    changed: fin.changed,
    removed: fin.removed,
    pages: wanted.length,
    headSha,
    reason: complete ? undefined : "tree_truncated",
  };
}

function toPage(rel: string, text: string, sha: string) {
  const parsed = parsePage(rel, text);
  return {
    path: rel,
    title: parsed.title,
    kind: parsed.kind,
    body: text,
    searchText: parsed.searchText,
    fromRefs: parsed.fromRefs,
    links: parsed.links,
    sha,
  };
}

/**
 * Brings the index in line with the instance repo at `headSha` (or HEAD).
 * Never throws: a failed sync leaves the index as it was.
 * Also runnable by hand: `npx convex run knowledge:syncInstance '{}'`.
 */
export const syncInstance = internalAction({
  args: {
    installationId: v.optional(v.number()),
    actor: v.optional(v.string()),
  },
  handler: async (ctx, args): Promise<SyncResult> => {
    const cfg = readInstanceConfig(process.env);
    if (!cfg) return { ok: false, reason: "instance_not_configured" };
    const creds = readAppCredentials(process.env);
    if (!creds) return { ok: false, reason: "app_not_configured" };
    try {
      const token = await getInstallationToken(
        creds,
        { owner: cfg.owner, repo: cfg.repo, installationId: args.installationId },
        Date.now(),
      );
      if (!token) return { ok: false, reason: "token_failed" };
      return await syncFromTree(ctx, cfg, token, args.actor ?? "lattice/github");
    } catch (e) {
      return { ok: false, reason: e instanceof Error ? e.message : "error" };
    }
  },
});

/** Webhook hook: only default-branch pushes to the instance repo that touch knowledge/. */
export const onPush = internalAction({
  args: {
    owner: v.string(),
    repo: v.string(),
    author: v.string(),
    after: v.optional(v.string()),
    installationId: v.optional(v.number()),
    files: v.array(v.string()),
    commitCount: v.number(),
  },
  handler: async (ctx, args): Promise<SyncResult> => {
    const cfg = readInstanceConfig(process.env);
    if (!cfg) return { ok: false, reason: "instance_not_configured" };
    if (
      cfg.owner.toLowerCase() !== args.owner.toLowerCase() ||
      cfg.repo.toLowerCase() !== args.repo.toLowerCase()
    ) {
      return { ok: false, reason: "not_instance_repo" };
    }
    // GitHub lists at most 20 commits; with none listed or the cap hit we cannot
    // tell what changed, so re-sync (a no-op when every sha already matches).
    const listed = args.commitCount > 0 && args.commitCount < 20;
    if (listed && !args.files.some((f) => f.startsWith(`${cfg.dir}/`))) {
      return { ok: false, reason: "no_knowledge_changes" };
    }
    return await ctx.runAction(internal.knowledge.syncInstance, {
      installationId: args.installationId,
      actor: `${args.author.toLowerCase()}/github`,
    });
  },
});

// ---------------------------------------------------------------------------
// GitHub: know add (commit as the App)
// ---------------------------------------------------------------------------

export interface AddResult {
  ok: boolean;
  status: number;
  error?: string;
  message?: string;
  path?: string;
  commit?: string;
}

export const addPage = internalAction({
  args: {
    actor: v.string(),
    path: v.string(),
    body: v.string(),
    title: v.optional(v.string()),
    kind: v.optional(v.string()),
    from: v.optional(v.array(v.string())),
    overwrite: v.optional(v.boolean()),
  },
  handler: async (ctx, args): Promise<AddResult> => {
    const cfg = readInstanceConfig(process.env);
    if (!cfg) return { ok: false, status: 503, error: "instance_not_configured" };
    const creds = readAppCredentials(process.env);
    if (!creds) return { ok: false, status: 503, error: "app_not_configured" };

    const p = validatePagePath(args.path, cfg.dir);
    if (!p.ok) return { ok: false, status: 400, error: p.error };
    let kind: KnowledgeKind | undefined;
    if (args.kind) {
      kind = normalizeKind(args.kind);
      if (!kind) return { ok: false, status: 400, error: "bad_kind" };
    }
    if (!args.body.trim()) return { ok: false, status: 400, error: "body_required" };
    const text = buildNewPage({ title: args.title, kind, from: args.from, body: args.body });
    const bytes = new TextEncoder().encode(text);
    if (bytes.length > MAX_ADD_BYTES) return { ok: false, status: 413, error: "too_large" };

    try {
      const token = await getInstallationToken(
        creds,
        { owner: cfg.owner, repo: cfg.repo },
        Date.now(),
      );
      if (!token) return { ok: false, status: 502, error: "token_failed" };
      const contentsUrl = ghRepoUrl(cfg, `/contents/${encodePath(`${cfg.dir}/${p.path}`)}`);
      const headers = { ...GH_HEADERS, Authorization: `Bearer ${token}` };

      const existing = await fetch(contentsUrl, { headers });
      let existingSha: string | undefined;
      if (existing.ok) {
        const j = (await existing.json()) as { sha?: unknown };
        if (typeof j.sha === "string") existingSha = j.sha;
        if (!args.overwrite) {
          return { ok: false, status: 409, error: "exists", path: p.path };
        }
      } else if (existing.status !== 404) {
        return { ok: false, status: 502, error: `github_${existing.status}` };
      }

      const verb = existingSha ? "update" : "add";
      const put = await fetch(contentsUrl, {
        method: "PUT",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({
          message: `knowledge: ${verb} ${cfg.dir}/${p.path} (by ${args.actor})`,
          content: encodeBase64(bytes),
          ...(existingSha ? { sha: existingSha } : {}),
        }),
      });
      if (!put.ok) {
        return {
          ok: false,
          status: put.status === 409 || put.status === 422 ? 409 : 502,
          error: put.status === 409 || put.status === 422 ? "conflict" : `github_${put.status}`,
        };
      }
      const out = (await put.json()) as {
        content?: { sha?: string };
        commit?: { sha?: string };
      };
      // Index it now; the push webhook later finds the same sha and does nothing.
      // The commit is made. Reconcile through the same full sync of the current
      // head (it supersedes any webhook sync in flight, and covers what that one
      // would have indexed), so nothing is lost whichever order they arrive in.
      await ctx.runAction(internal.knowledge.syncInstance, { actor: args.actor });
      const commit = out.commit?.sha ?? "";
      return {
        ok: true,
        status: existingSha ? 200 : 201,
        path: p.path,
        commit,
        message: `${verb === "add" ? "added" : "updated"} ${cfg.dir}/${p.path}${commit ? ` (commit ${commit.slice(0, 7)})` : ""}`,
      };
    } catch {
      return { ok: false, status: 502, error: "github_unreachable" };
    }
  },
});
