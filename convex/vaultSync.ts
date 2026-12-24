// Reading connected repositories into knowledge, and asking GitHub who may open
// them. Only changed files are fetched. A second run at the same commit does
// nothing, and a slow run that was overtaken cannot publish over a newer one.
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { internalAction, internalMutation, internalQuery, type ActionCtx, type MutationCtx } from "./_generated/server";
import { ACCESS_TTL_MS, atLeast, type Level } from "./lib/access";
import { automationOn, notify } from "./lib/coord";
import { HOUR_MS } from "./lib/constants";
import { GH_HEADERS, getInstallationToken, readAppCredentials, signAppJwt } from "./lib/github";
import { normalizeLogin, normalizeRepo } from "./lib/sanitize";
import { loadTenantMembership } from "./lib/tenantScope";
import { areasOf, commandsPage, conflictsAmong, MAX_PAGE_BYTES, MAX_PAGES_PER_REPO, mayRead, pageFrom, restate, type Draft } from "./lib/vault";

const target = { tenant: v.string(), repo: v.string() };
const level = v.union(v.literal("none"), v.literal("read"), v.literal("write"), v.literal("maintain"), v.literal("admin"));

// ---- storage ------------------------------------------------------------------

export const begin = internalMutation({
  args: { ...target, now: v.optional(v.number()) },
  handler: async (ctx, a) => {
    const s = await sourceOf(ctx, a.tenant, a.repo);
    if (!s || s.state === "disconnected") return null;
    const claim = s.claim + 1;
    await ctx.db.patch(s._id, { state: "reading", startedAt: a.now ?? Date.now(), claim, error: undefined });
    const pages = await ctx.db.query("vault_pages").withIndex("by_repo", (q) => q.eq("tenant", a.tenant).eq("repo", a.repo)).collect();
    return { owner: s.owner, dir: s.dir, headSha: s.syncedAt ? s.headSha : undefined, connectedBy: s.connectedBy, claim, known: pages.filter((p) => p.path).map((p) => ({ path: p.path, sha: p.sha, code: p.codePaths.map((c) => c.path) })) };
  },
});

const sourceOf = (ctx: { db: MutationCtx["db"] }, tenant: string, repo: string) =>
  ctx.db.query("vault_sources").withIndex("by_repo", (q) => q.eq("tenant", tenant).eq("repo", repo)).first();

const draft = v.object({
  pageId: v.string(), path: v.string(), title: v.string(), kind: v.string(), lead: v.string(), body: v.string(), searchText: v.string(), minutes: v.number(), held: v.number(),
  status: v.union(v.literal("verified"), v.literal("inferred"), v.literal("proposed"), v.literal("stale"), v.literal("superseded")), why: v.optional(v.string()), replacedBy: v.optional(v.string()), roles: v.array(v.string()),
  facts: v.array(v.object({ key: v.string(), value: v.string(), sure: v.boolean() })), names: v.array(v.string()), codePaths: v.array(v.object({ path: v.string(), sha: v.optional(v.string()) })),
  sha: v.string(), commit: v.optional(v.string()), changedAt: v.number(),
});

/** Stores a few pages. Safe to repeat: the same page at the same revision is the same row. */
export const put = internalMutation({
  args: { ...target, claim: v.number(), pages: v.array(draft) },
  handler: async (ctx, a) => {
    const s = await sourceOf(ctx, a.tenant, a.repo);
    if (!s || s.claim !== a.claim || s.state !== "reading") return { ok: false };
    for (const { body, searchText, replacedBy, status, why, ...facts } of a.pages) {
      const row = { ...facts, repo: a.repo, status, why, base: { status, why }, supersededBy: replacedBy && `${a.repo}:${replacedBy}`, conflicts: [], cites: [], citeRepos: [], flagged: undefined, checkedBy: undefined, checkedAt: undefined };
      const old = await ctx.db.query("vault_pages").withIndex("by_pageId", (q) => q.eq("tenant", a.tenant).eq("pageId", facts.pageId)).first();
      if (old) await ctx.db.patch(old._id, row); else await ctx.db.insert("vault_pages", { tenant: a.tenant, ...row });
      const text = await ctx.db.query("vault_texts").withIndex("by_pageId", (q) => q.eq("tenant", a.tenant).eq("pageId", facts.pageId)).first();
      if (text) await ctx.db.patch(text._id, { body, searchText }); else await ctx.db.insert("vault_texts", { tenant: a.tenant, pageId: facts.pageId, body, searchText });
    }
    return { ok: true };
  },
});

export const finish = internalMutation({
  args: { ...target, claim: v.number(), headSha: v.string(), paths: v.array(v.string()), code: v.array(v.object({ path: v.string(), sha: v.string() })), areas: v.array(v.object({ path: v.string(), files: v.number() })), required: v.optional(v.boolean()), checks: v.optional(v.object({ branch: v.string(), names: v.optional(v.array(v.string())) })), now: v.optional(v.number()) },
  handler: async (ctx, a) => {
    const now = a.now ?? Date.now(), s = await sourceOf(ctx, a.tenant, a.repo);
    if (!s || s.claim !== a.claim || s.state !== "reading") return { ok: false as const };
    const keep = new Set(a.paths), shas = new Map(a.code.map((c) => [c.path, c.sha]));
    let own = await ctx.db.query("vault_pages").withIndex("by_repo", (q) => q.eq("tenant", a.tenant).eq("repo", a.repo)).collect();
    for (const p of own) if (p.path && !keep.has(p.path)) await dropPage(ctx, p);
    own = own.filter((p) => !p.path || keep.has(p.path));
    const clash = conflictsAmong(own);
    for (const p of own.filter((x) => x.path)) {
      // A decision may name its successor by number only: find the page that is meant.
      const by = p.supersededBy && !own.some((o) => o.pageId === p.supersededBy) ? own.find((o) => o.kind === "decision" && o !== p && o.path.includes(p.supersededBy!.split(":")[1]!))?.pageId : p.supersededBy;
      const codePaths = p.codePaths.map((c) => ({ ...c, now: shas.get(c.path) ?? "gone" }));
      await ctx.db.patch(p._id, { codePaths, supersededBy: by, conflicts: clash.flatMap((x) => (x.a === p.pageId ? [{ pageId: x.b, why: x.why }] : [])), ...restate({ ...p, codePaths }, () => null) });
    }
    const changed = await restateArticles(ctx, a.tenant);
    await ctx.db.patch(s._id, { state: "ready", headSha: a.headSha, syncedAt: now, error: undefined, pages: own.filter((p) => p.path).length, held: own.reduce((n, p) => n + p.held, 0), areas: a.areas });
    if (a.required !== undefined || a.checks) await setRequired(ctx, a.tenant, a.repo, a.required, now, a.checks);
    if (!s.syncedAt) await notify(ctx, { tenant: a.tenant, login: "lattice", actor: "lattice/auto", now }, s.connectedBy, { kind: "source", link: "/knowledge", text: `Read ${own.length} pages from ${a.repo}.` });
    return { ok: true as const, pages: own.length, changed };
  },
});

async function dropPage(ctx: MutationCtx, p: Doc<"vault_pages">) {
  const text = await ctx.db.query("vault_texts").withIndex("by_pageId", (q) => q.eq("tenant", p.tenant).eq("pageId", p.pageId)).first();
  if (text) await ctx.db.delete(text._id);
  // Notes quote the page, so they go with it.
  for (const n of await ctx.db.query("vault_notes").withIndex("by_page", (q) => q.eq("tenant", p.tenant).eq("pageId", p.pageId)).collect()) await ctx.db.delete(n._id);
  await ctx.db.delete(p._id);
}

/** An article is only as current as what it was drawn from. */
async function restateArticles(ctx: MutationCtx, tenant: string): Promise<number> {
  const articles = (await ctx.db.query("vault_pages").withIndex("by_repo", (q) => q.eq("tenant", tenant).eq("repo", "")).collect());
  let changed = 0;
  for (const p of articles) {
    const now = new Map(await Promise.all(p.cites.map(async (c) => [c.pageId, await ctx.db.query("vault_pages").withIndex("by_pageId", (q) => q.eq("tenant", tenant).eq("pageId", c.pageId)).first()] as const)));
    const next = restate({ ...p, base: p.base ?? { status: "proposed", why: "Written by an agent or teammate and not checked yet." } }, (id) => now.get(id) ?? null);
    if (next.status !== p.status || next.why !== p.why) { await ctx.db.patch(p._id, { status: next.status, why: next.why }); changed++; }
  }
  return changed;
}

async function setRequired(ctx: MutationCtx, tenant: string, repo: string, required: boolean | undefined, now: number, checks?: { branch: string; names?: string[] }) {
  const p = await ctx.db.query("repo_profiles").withIndex("by_repo", (q) => q.eq("tenant", tenant).eq("repo", repo)).first();
  // A list that could not be read is unknown. The old one is not kept: it may have grown.
  const facts = { ...(required !== undefined ? { required, requiredCheckedAt: now } : {}), ...(checks ? { requiredChecks: checks.names && { branch: checks.branch, names: checks.names, at: now } } : {}) };
  if (p) await ctx.db.patch(p._id, facts);
  else await ctx.db.insert("repo_profiles", { tenant, repo, levels: [], commands: [], bounds: [], risk: [], debt: [], ...facts, updatedBy: "lattice/auto", updatedAt: now });
}

export const failed = internalMutation({
  args: { ...target, claim: v.number(), error: v.string(), closed: v.optional(v.boolean()) },
  handler: async (ctx, a) => {
    const s = await sourceOf(ctx, a.tenant, a.repo);
    if (!s || s.claim !== a.claim || s.state === "disconnected") return;
    // What was read before stays readable; only the newest attempt failed.
    await ctx.db.patch(s._id, { state: s.syncedAt && !a.closed ? "ready" : "failed", error: a.error });
  },
});

/** Removes everything a repository gave, a part at a time. */
export const forget = internalMutation({
  args: target,
  handler: async (ctx, a): Promise<void> => {
    const s = await sourceOf(ctx, a.tenant, a.repo);
    if (s && s.state !== "disconnected") return; // connected again meanwhile
    const pages = await ctx.db.query("vault_pages").withIndex("by_repo", (q) => q.eq("tenant", a.tenant).eq("repo", a.repo)).take(50);
    for (const p of pages) await dropPage(ctx, p);
    if (pages.length === 50) { await ctx.scheduler.runAfter(0, internal.vaultSync.forget, a); return; }
    const from = (id: string) => id.startsWith(`${a.repo}:`);
    for (const q of await ctx.db.query("vault_questions").withIndex("by_login", (x) => x.eq("tenant", a.tenant)).take(2000)) {
      if (q.found.some((f) => from(f.pageId)) || q.answerCites.some(from) || (q.pageId && from(q.pageId))) await ctx.db.delete(q._id);
    }
    // Who may open the repository is kept, and still asked: its assignments stay closed to everyone else.
    await restateArticles(ctx, a.tenant);
  },
});

export const setAccess = internalMutation({
  args: { tenant: v.string(), rows: v.array(v.object({ repo: v.string(), login: v.string(), level })), now: v.optional(v.number()) },
  handler: async (ctx, a) => {
    const checkedAt = a.now ?? Date.now();
    for (const r of a.rows) {
      const login = normalizeLogin(r.login);
      const old = (await ctx.db.query("repo_access").withIndex("by_login", (q) => q.eq("tenant", a.tenant).eq("login", login)).collect()).find((x) => x.repo === r.repo);
      if (old) await ctx.db.patch(old._id, { level: r.level, checkedAt });
      else await ctx.db.insert("repo_access", { tenant: a.tenant, repo: r.repo, login, level: r.level, checkedAt });
    }
  },
});

/** GitHub said something about access changed: forget what we knew, then ask again. */
export const accessChanged = internalMutation({
  args: { tenant: v.string(), repo: v.optional(v.string()), login: v.optional(v.string()) },
  handler: async (ctx, a) => {
    const login = a.login && normalizeLogin(a.login);
    const rows = login ? await ctx.db.query("repo_access").withIndex("by_login", (q) => q.eq("tenant", a.tenant).eq("login", login)).collect()
      : a.repo ? await ctx.db.query("repo_access").withIndex("by_repo", (q) => q.eq("tenant", a.tenant).eq("repo", a.repo!)).collect()
        : await ctx.db.query("repo_access").withIndex("by_repo", (q) => q.eq("tenant", a.tenant)).collect();
    for (const r of rows) if ((!a.repo || r.repo === a.repo) && r.level !== "none") await ctx.db.delete(r._id);
    await ctx.scheduler.runAfter(0, internal.vaultSync.refreshAccess, { tenant: a.tenant, login, repo: a.repo });
  },
});

export const accessPlan = internalQuery({
  args: { tenant: v.string(), login: v.optional(v.string()), repo: v.optional(v.string()) },
  handler: async (ctx, a) => {
    const sources = (await ctx.db.query("vault_sources").withIndex("by_repo", (q) => q.eq("tenant", a.tenant)).collect()).filter((s) => !a.repo || s.repo === a.repo);
    const logins = a.login ? [normalizeLogin(a.login)] : [...(await loadTenantMembership(ctx, a.tenant)).authorizedLogins].filter((l) => l !== "lattice");
    return { repos: sources.map((s) => ({ owner: s.owner, repo: s.repo })), logins };
  },
});

export const tenants = internalQuery({
  args: {},
  handler: async (ctx) => [...new Set((await ctx.db.query("vault_sources").collect()).map((s) => s.tenant))],
});

export const connectAll = internalMutation({
  args: { tenant: v.string(), login: v.string(), repos: v.array(v.object({ owner: v.string(), repo: v.string(), what: v.optional(v.string()) })), now: v.optional(v.number()) },
  handler: async (ctx, a) => {
    let n = 0;
    for (const r of a.repos) {
      if (await sourceOf(ctx, a.tenant, r.repo)) continue; // connected, or removed on purpose
      await ctx.db.insert("vault_sources", { tenant: a.tenant, repo: r.repo, owner: r.owner, what: r.what, state: "waiting", claim: 0, pages: 0, held: 0, areas: [], connectedBy: normalizeLogin(a.login), connectedAt: a.now ?? Date.now() });
      await ctx.scheduler.runAfter(1500 * n++, internal.vaultSync.syncRepo, { tenant: a.tenant, repo: r.repo });
    }
    return { added: n };
  },
});

/** A push to the default branch, when keeping knowledge current is on. */
export const onPush = internalMutation({
  args: target,
  handler: async (ctx, a) => {
    const s = await sourceOf(ctx, a.tenant, a.repo);
    if (!s || s.state === "disconnected" || !(await automationOn(ctx, a.tenant, "vault"))) return { read: false };
    await ctx.scheduler.runAfter(0, internal.vaultSync.syncRepo, a);
    return { read: true };
  },
});

export const onInstalled = internalMutation({
  args: { tenant: v.string() },
  handler: async (ctx, a) => {
    // New repositories follow only a team that already chose to connect some.
    const some = (await ctx.db.query("vault_sources").withIndex("by_repo", (q) => q.eq("tenant", a.tenant)).collect()).find((s) => s.state !== "disconnected");
    if (some && (await automationOn(ctx, a.tenant, "vault"))) await ctx.scheduler.runAfter(0, internal.vaultSync.discover, { tenant: a.tenant, login: some.connectedBy });
  },
});

// ---- GitHub ---------------------------------------------------------------------

class GitHubError extends Error { constructor(readonly status: number, readonly say: string) { super(say); } }
function client(token: string) {
  return async function get(path: string): Promise<any> {
    const r = await fetch(`https://api.github.com${path}`, { headers: { ...GH_HEADERS, Authorization: `Bearer ${token}` } });
    if (!r.ok) throw new GitHubError(r.status, r.status === 404 ? "GitHub did not find it." : r.status === 403 || r.status === 429 ? "GitHub refused for now, often because too much was asked. It is tried again later." : `GitHub answered ${r.status}.`);
    return r.json();
  };
}
type Get = ReturnType<typeof client>;
const at = (owner: string, repo: string) => `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;

async function levelOf(get: Get, owner: string, repo: string, login: string): Promise<Level> {
  try {
    const p = await get(`${at(owner, repo)}/collaborators/${encodeURIComponent(login)}/permission`);
    const role = String(p.role_name ?? p.permission ?? "none");
    return role === "admin" || role === "maintain" || role === "write" ? role : p.permission === "admin" || p.permission === "write" ? p.permission : p.permission === "read" ? "read" : "none";
  } catch (e) { if (e instanceof GitHubError && e.status === 404) return "none"; throw e; }
}

function decode(base64: string): string {
  const bytes = Uint8Array.from(atob(base64.replace(/\s/g, "")), (ch) => ch.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

/** Every check GitHub waits for before a merge into this branch: from its protection and from the rules of the repository. Undefined when either could not be read. */
async function requiredNames(get: Get, repo: string, name: string, branch: any): Promise<string[] | undefined> {
  const status = branch.protection?.required_status_checks;
  if (branch.protected !== false && !status) return undefined;
  try {
    const rules = await get(`${repo}/rules/branches/${encodeURIComponent(name)}?per_page=100`);
    if (!Array.isArray(rules) || rules.length >= 100) return undefined;
    const ruled = rules.filter((r: any) => r?.type === "required_status_checks").flatMap((r: any) => r.parameters?.required_status_checks ?? []);
    return [...new Set([...(status?.contexts ?? []), ...(status?.checks ?? []).map((x: any) => x.context), ...ruled.map((x: any) => x.context)].map(String))].slice(0, 100);
  } catch (e) { if (e instanceof GitHubError) return undefined; throw e; }
}

export const syncRepo = internalAction({
  args: target,
  handler: async (ctx, a): Promise<{ ok: boolean; why?: string; read?: number }> => {
    const job = await ctx.runMutation(internal.vaultSync.begin, a);
    if (!job) return { ok: false, why: "not_connected" };
    const stop = async (error: string, closed = false) => { await ctx.runMutation(internal.vaultSync.failed, { ...a, claim: job.claim, error, closed }); return { ok: false, why: error }; };
    const creds = readAppCredentials(process.env);
    if (!creds) return stop("The GitHub App is not set up on this server.");
    try {
      const token = await getInstallationToken(creds, { owner: job.owner, repo: a.repo }, Date.now());
      if (!token) return await stop("The GitHub App could not open this repository. Check that it is installed there.");
      const get = client(token);
      const mine = await levelOf(get, job.owner, a.repo, job.connectedBy);
      if (!atLeast(mine, "read")) return await stop(`${job.connectedBy} cannot open this repository on GitHub.`, true);
      const info = await get(at(job.owner, a.repo));
      const branch = await get(`${at(job.owner, a.repo)}/branches/${encodeURIComponent(info.default_branch)}`);
      const headSha: string = branch.commit.sha;
      const status = branch.protection?.required_status_checks;
      const required: boolean | undefined = branch.protected === false ? false : status ? [...(status.contexts ?? []), ...(status.checks ?? []).map((x: any) => x.context)].includes("lattice-safeguards") : undefined;
      const checks = { branch: String(info.default_branch), names: await requiredNames(get, at(job.owner, a.repo), String(info.default_branch), branch) };
      const tree = await get(`${at(job.owner, a.repo)}/git/trees/${headSha}?recursive=1`);
      if (tree.truncated) return await stop("This repository has more files than GitHub lists at once. Connect one folder of it with dir.");
      const entries = tree.tree as Array<{ path: string; type: string; sha: string; size?: number }>;
      const shas = new Map(entries.map((e) => [e.path, e.sha])), names = new Set(shas.keys());
      const wanted = entries.filter((e) => e.type === "blob" && mayRead(e.path, job.dir) && (e.size ?? 0) <= MAX_PAGE_BYTES)
        .sort((x, y) => x.path.split("/").length - y.path.split("/").length || (x.path < y.path ? -1 : 1)).slice(0, MAX_PAGES_PER_REPO);
      const known = new Map(job.known.map((k) => [k.path, k]));
      const fresh = wanted.filter((e) => known.get(e.path)?.sha !== e.sha);
      const kept = new Set(wanted.filter((e) => known.has(e.path)).map((e) => e.path));
      const code = new Set(wanted.flatMap((e) => known.get(e.path)?.code ?? []));
      const trees = new Map<string, Map<string, string>>([[headSha, shas]]);
      let batch: Array<Omit<Draft, "codePaths"> & { codePaths: Array<{ path: string; sha?: string }>; sha: string; commit?: string; changedAt: number }> = [], size = 0;
      const flush = async () => {
        if (!batch.length) return true;
        const r = await ctx.runMutation(internal.vaultSync.put, { ...a, claim: job.claim, pages: batch });
        batch = []; size = 0;
        return r.ok;
      };
      for (const e of fresh) {
        const raw = decode((await get(`${at(job.owner, a.repo)}/git/blobs/${e.sha}`)).content);
        const page = e.path === "package.json" ? commandsPage(a.repo, raw) : pageFrom(a.repo, e.path, raw, names);
        if (!page) continue;
        const last = (await get(`${at(job.owner, a.repo)}/commits?sha=${headSha}&per_page=1&path=${encodeURIComponent(e.path)}`))[0];
        const commit: string | undefined = last?.sha;
        // What the described code looked like when these words were written.
        if (page.codePaths.length && commit && !trees.has(commit) && trees.size < 60) {
          const then = await get(`${at(job.owner, a.repo)}/git/trees/${commit}?recursive=1`);
          trees.set(commit, new Map((then.tree as typeof entries).map((x) => [x.path, x.sha])));
        }
        const then = commit ? trees.get(commit) : undefined;
        for (const c of page.codePaths) code.add(c);
        kept.add(e.path);
        batch.push({ ...page, codePaths: page.codePaths.map((path) => ({ path, sha: then?.get(path) })), sha: e.sha, commit, changedAt: Date.parse(last?.commit?.committer?.date ?? "") || Date.now() });
        size += page.body.length + page.searchText.length;
        if ((batch.length >= 20 || size > 1_000_000) && !(await flush())) return { ok: false, why: "overtaken" };
      }
      if (!(await flush())) return { ok: false, why: "overtaken" };
      // Once it is read, only a fresh yes opens its assignments. So everyone is asked about first.
      if (!job.headSha) await ctx.runAction(internal.vaultSync.refreshAccess, a);
      const done = await ctx.runMutation(internal.vaultSync.finish, { ...a, claim: job.claim, headSha, paths: [...kept], code: [...code].flatMap((path) => (shas.has(path) ? [{ path, sha: shas.get(path)! }] : [])).slice(0, 5000), areas: areasOf(entries.filter((e) => e.type === "blob").map((e) => e.path)), required, checks });
      if (!done.ok) return { ok: false, why: "overtaken" };
      await ctx.runMutation(internal.vaultSync.setAccess, { tenant: a.tenant, rows: [{ repo: a.repo, login: job.connectedBy, level: mine }] });
      return { ok: true, read: fresh.length };
    } catch (e) {
      return stop(e instanceof GitHubError ? e.say : "Reading stopped half way. It is tried again later.");
    }
  },
});

export const refreshAccess = internalAction({
  args: { tenant: v.string(), login: v.optional(v.string()), repo: v.optional(v.string()) },
  handler: async (ctx: ActionCtx, a): Promise<{ checked: number }> => {
    const creds = readAppCredentials(process.env);
    if (!creds) return { checked: 0 };
    const plan: { repos: Array<{ owner: string; repo: string }>; logins: string[] } = await ctx.runQuery(internal.vaultSync.accessPlan, a);
    let checked = 0;
    for (const r of plan.repos) {
      const token = await getInstallationToken(creds, r, Date.now()).catch(() => null);
      if (!token) continue; // the old answer runs out by itself
      const get = client(token), rows: Array<{ repo: string; login: string; level: Level }> = [];
      for (let n = 0; n < plan.logins.length; n += 5) {
        const part = await Promise.allSettled(plan.logins.slice(n, n + 5).map(async (login) => ({ repo: r.repo, login, level: await levelOf(get, r.owner, r.repo, login) })));
        for (const p of part) if (p.status === "fulfilled") rows.push(p.value);
      }
      if (rows.length) await ctx.runMutation(internal.vaultSync.setAccess, { tenant: a.tenant, rows });
      checked += rows.length;
    }
    return { checked };
  },
});

/** Finds every repository the App can open and connects those this person can open too. */
export const discover = internalAction({
  args: { tenant: v.string(), login: v.string() },
  handler: async (ctx, a): Promise<{ added: number; why?: string }> => {
    const creds = readAppCredentials(process.env);
    if (!creds) return { added: 0, why: "app_not_configured" };
    const jwt = await signAppJwt(creds.appId, creds.pem, Date.now());
    const app = client(jwt), org = encodeURIComponent(a.tenant);
    const found = await app(`/orgs/${org}/installation`).catch(() => app(`/users/${org}/installation`)).catch(() => null);
    const token = found && (await getInstallationToken(creds, { owner: a.tenant, repo: "", installationId: found.id }, Date.now()));
    if (!token) return { added: 0, why: "not_installed" };
    const get = client(token), repos: Array<{ owner: string; repo: string; what?: string }> = [];
    for (let page = 1; page <= 10; page++) {
      const list = (await get(`/installation/repositories?per_page=100&page=${page}`)).repositories as any[];
      for (const r of list) {
        if (r.archived || r.disabled || normalizeLogin(r.owner.login) !== a.tenant) continue;
        if (atLeast(await levelOf(get, r.owner.login, r.name, a.login), "read")) repos.push({ owner: r.owner.login, repo: normalizeRepo(r.name), what: r.description ?? undefined });
      }
      if (list.length < 100) break;
    }
    return ctx.runMutation(internal.vaultSync.connectAll, { tenant: a.tenant, login: a.login, repos });
  },
});

/** Hourly: keep access answers young, and pick up pushes no webhook told us about. */
export const upkeep = internalAction({
  args: {},
  handler: async (ctx): Promise<void> => {
    for (const tenant of await ctx.runQuery(internal.vaultSync.tenants, {})) {
      await ctx.runAction(internal.vaultSync.refreshAccess, { tenant });
      for (const repo of await ctx.runQuery(internal.vaultSync.oldSources, { tenant })) await ctx.runAction(internal.vaultSync.syncRepo, { tenant, repo });
    }
  },
});
export const oldSources = internalQuery({
  args: { tenant: v.string(), now: v.optional(v.number()) },
  handler: async (ctx, a): Promise<string[]> => {
    if (!(await automationOn(ctx, a.tenant, "vault"))) return [];
    const now = a.now ?? Date.now();
    return (await ctx.db.query("vault_sources").withIndex("by_repo", (q) => q.eq("tenant", a.tenant)).collect())
      .filter((s) => (s.state === "ready" && now - (s.syncedAt ?? 0) > ACCESS_TTL_MS) || (s.state === "failed" && now - (s.startedAt ?? 0) > HOUR_MS) || (s.state === "reading" && now - (s.startedAt ?? 0) > HOUR_MS / 2) || s.state === "waiting")
      .sort((x, y) => (x.syncedAt ?? 0) - (y.syncedAt ?? 0)).slice(0, 5).map((s) => s.repo);
  },
});
