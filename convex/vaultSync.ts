// Reading connected repositories into knowledge, and asking GitHub who may open
// them. Only changed files are fetched. A second run at the same commit does
// nothing, and a slow run that was overtaken cannot publish over a newer one.
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { internalAction, internalMutation, internalQuery, type ActionCtx, type MutationCtx, type QueryCtx } from "./_generated/server";
import { ACCESS_TTL_MS, atLeast, type Level } from "./lib/access";
import { automationOn, notify } from "./lib/coord";
import { DAY_MS, HOUR_MS } from "./lib/constants";
import { GH_HEADERS, getInstallationToken, readAppCredentials, signAppJwt } from "./lib/github";
import { normalizeLogin, normalizeRepo } from "./lib/sanitize";
import { stamp, withLastLook } from "./lib/stamps";
import { loadTenantMembership } from "./lib/tenantScope";
import { areasOf, commandsPage, conflictsAmong, MAX_PAGE_BYTES, MAX_PAGES_PER_REPO, mayRead, pageFrom, restate, type Draft } from "./lib/vault";

const target = { tenant: v.string(), repo: v.string() };
const level = v.union(v.literal("none"), v.literal("read"), v.literal("write"), v.literal("maintain"), v.literal("admin"));
/** One answer from GitHub. `at`: when it was asked for. */
const answer = v.object({ repo: v.string(), login: v.string(), level, at: v.optional(v.number()) });
const requiredChecks = v.object({ branch: v.string(), names: v.optional(v.array(v.string())) });

// ---- storage ------------------------------------------------------------------

/** What a repository was like after its last whole read. Undefined `headSha`: read it again from the start. */
export const lastRead = internalQuery({
  args: target,
  handler: async (ctx, a) => {
    const s = await sourceOf(ctx, a.tenant, a.repo);
    if (!s || s.state === "disconnected") return null;
    return { owner: s.owner, connectedBy: s.connectedBy, claim: s.claim, asked: await lastChange(ctx, a.tenant), headSha: s.state === "ready" && !s.error && s.syncedAt !== undefined ? s.headSha : undefined };
  },
});

/** Nothing was pushed since the last whole read: only notes that it was looked at. Refused when anything about it moved meanwhile. */
export const same = internalMutation({
  args: { ...target, claim: v.number(), headSha: v.string(), required: v.optional(v.boolean()), checks: v.optional(requiredChecks), access: answer, asked: v.number(), now: v.optional(v.number()) },
  handler: async (ctx, a) => {
    const now = a.now ?? Date.now(), s = await sourceOf(ctx, a.tenant, a.repo);
    if (!s || s.claim !== a.claim || s.state !== "ready" || s.error || s.headSha !== a.headSha) return { ok: false };
    await stamp(ctx, a.tenant, "source", a.repo, now);
    if (a.required !== undefined || a.checks) await setRequired(ctx, a.tenant, a.repo, a.required, now, a.checks);
    await keepAnswers(ctx, a.tenant, [a.access], now, a.asked);
    return { ok: true };
  },
});

export const begin = internalMutation({
  args: { ...target, now: v.optional(v.number()) },
  handler: async (ctx, a) => {
    const s = await sourceOf(ctx, a.tenant, a.repo);
    if (!s || s.state === "disconnected") return null;
    const claim = s.claim + 1;
    await ctx.db.patch(s._id, { state: "reading", startedAt: a.now ?? Date.now(), claim, error: undefined });
    const pages = await ctx.db.query("vault_pages").withIndex("by_repo", (q) => q.eq("tenant", a.tenant).eq("repo", a.repo)).collect();
    return { asked: await lastChange(ctx, a.tenant), owner: s.owner, dir: s.dir, headSha: s.syncedAt ? s.headSha : undefined, connectedBy: s.connectedBy, claim, known: pages.filter((p) => p.path).map((p) => ({ path: p.path, sha: p.sha, code: p.codePaths.map((c) => c.path) })) };
  },
});

const sourceOf = (ctx: { db: QueryCtx["db"] }, tenant: string, repo: string) =>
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
  args: { ...target, claim: v.number(), headSha: v.string(), paths: v.array(v.string()), code: v.array(v.object({ path: v.string(), sha: v.string() })), areas: v.array(v.object({ path: v.string(), files: v.number() })), required: v.optional(v.boolean()), checks: v.optional(requiredChecks), now: v.optional(v.number()) },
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
      const { status, why } = restate({ ...p, codePaths }, () => null), next = { codePaths, supersededBy: by, conflicts: clash.flatMap((x) => (x.a === p.pageId ? [{ pageId: x.b, why: x.why }] : [])), status, why };
      // Most pages are as they were. Writing them again would make every open page load again.
      if (Object.entries(next).some(([k, x]) => !alike(x, p[k as keyof typeof next]))) await ctx.db.patch(p._id, next);
    }
    const changed = await restateArticles(ctx, a.tenant);
    await ctx.db.patch(s._id, { state: "ready", headSha: a.headSha, syncedAt: now, error: undefined, pages: own.filter((p) => p.path).length, held: own.reduce((n, p) => n + p.held, 0), areas: a.areas });
    if (a.required !== undefined || a.checks) await setRequired(ctx, a.tenant, a.repo, a.required, now, a.checks);
    if (!s.syncedAt) await notify(ctx, { tenant: a.tenant, login: "lattice", actor: "lattice/auto", now }, s.connectedBy, { kind: "source", link: "/knowledge", text: `Read ${own.length} pages from ${a.repo}.` });
    return { ok: true as const, pages: own.length, changed };
  },
});

/** The same value, whatever order the fields of an object came in. */
const alike = (x: unknown, y: unknown): boolean => x === y || (!!x && !!y && typeof x === "object" && typeof y === "object" && [...new Set([...Object.keys(x), ...Object.keys(y)])].every((k) => alike((x as Record<string, unknown>)[k], (y as Record<string, unknown>)[k])));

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

type Answer = { repo: string; login: string; level: Level; at?: number };
/**
 * An unchanged answer is written down again only when it is this old. Each write
 * makes every page that person has open load again, and an answer counts for
 * ACCESS_TTL_MS: with an hourly round, one that GitHub cannot repeat still holds for three hours or more.
 */
export const RENEW_MS = 2.5 * HOUR_MS;
type Kept = Pick<Doc<"repo_access">, "level" | "checkedAt">;
const isNews = (old: Kept | undefined, r: { level: Level; at: number }) => {
  if (!old) return true;
  if (old.level === r.level) return r.at - old.checkedAt >= RENEW_MS;
  // Two rounds can overlap. The older answer may close something, but never open it again.
  return !atLeast(r.level, old.level) || r.at >= old.checkedAt;
};

/** The number of the last report about access in this organization. */
const lastChange = async (ctx: { db: QueryCtx["db"] }, tenant: string) =>
  (await ctx.db.query("access_changes").withIndex("by_n", (q) => q.eq("tenant", tenant)).order("desc").first())?.n ?? 0;

/**
 * Keeps GitHub's answers in one go, and writes only what is news. `asked` is the
 * last report that was known before GitHub was asked: whatever was reported since
 * may be newer than these answers, and is asked about again by itself.
 */
async function keepAnswers(ctx: MutationCtx, tenant: string, rows: Answer[], now: number, asked?: number): Promise<number> {
  const since = asked === undefined ? [] : await ctx.db.query("access_changes").withIndex("by_n", (q) => q.eq("tenant", tenant).gt("n", asked)).collect();
  const by = new Map<string, Array<{ repo: string; level: Level; at: number }>>();
  for (const r of rows) {
    const login = normalizeLogin(r.login);
    if (since.some((x) => (!x.repo || x.repo === r.repo) && (!x.login || x.login === login))) continue;
    by.set(login, [...(by.get(login) ?? []), { repo: r.repo, level: r.level, at: r.at ?? now }]);
  }
  let written = 0;
  for (const [login, answers] of by) {
    const known = new Map((await ctx.db.query("repo_access").withIndex("by_login", (q) => q.eq("tenant", tenant).eq("login", login)).collect()).map((x) => [x.repo, x]));
    for (const r of answers) {
      const old = known.get(r.repo);
      if (!isNews(old, r)) continue;
      if (old) await ctx.db.patch(old._id, { level: r.level, checkedAt: r.at });
      else await ctx.db.insert("repo_access", { tenant, repo: r.repo, login, level: r.level, checkedAt: r.at });
      written++;
    }
  }
  return written;
}

export const setAccess = internalMutation({
  args: { tenant: v.string(), rows: v.array(answer), asked: v.optional(v.number()), now: v.optional(v.number()) },
  handler: async (ctx, a) => { await keepAnswers(ctx, a.tenant, a.rows, a.now ?? Date.now(), a.asked); },
});

/** What is known already, for one repository or one person. */
export const knownAccess = internalQuery({
  args: { tenant: v.string(), repo: v.string(), login: v.optional(v.string()) },
  handler: async (ctx, a) => {
    const rows = a.login ? await ctx.db.query("repo_access").withIndex("by_login", (q) => q.eq("tenant", a.tenant).eq("login", a.login!)).collect() : await ctx.db.query("repo_access").withIndex("by_repo", (q) => q.eq("tenant", a.tenant).eq("repo", a.repo)).collect();
    return rows.map((r) => ({ repo: r.repo, login: r.login, level: r.level, checkedAt: r.checkedAt }));
  },
});

/** GitHub said something about access changed: forget what we knew, then ask again. */
export const accessChanged = internalMutation({
  args: { tenant: v.string(), repo: v.optional(v.string()), login: v.optional(v.string()), now: v.optional(v.number()) },
  handler: async (ctx, a) => {
    const login = a.login && normalizeLogin(a.login);
    const rows = login ? await ctx.db.query("repo_access").withIndex("by_login", (q) => q.eq("tenant", a.tenant).eq("login", login)).collect()
      : a.repo ? await ctx.db.query("repo_access").withIndex("by_repo", (q) => q.eq("tenant", a.tenant).eq("repo", a.repo!)).collect()
        : await ctx.db.query("repo_access").withIndex("by_repo", (q) => q.eq("tenant", a.tenant)).collect();
    for (const r of rows) if ((!a.repo || r.repo === a.repo) && r.level !== "none") await ctx.db.delete(r._id);
    // Answers that are on their way now may be from before this. A round never takes a day, so older reports can go.
    const now = a.now ?? Date.now();
    await ctx.db.insert("access_changes", { tenant: a.tenant, n: (await lastChange(ctx, a.tenant)) + 1, repo: a.repo, login: login || undefined, at: now });
    for (const x of await ctx.db.query("access_changes").withIndex("by_n", (q) => q.eq("tenant", a.tenant)).take(20)) if (x.at < now - DAY_MS) await ctx.db.delete(x._id);
    await ctx.scheduler.runAfter(0, internal.vaultSync.refreshAccess, { tenant: a.tenant, login, repo: a.repo });
  },
});

/** How long the hourly round uses the same list of people. */
export const ROSTER_MS = 5.5 * HOUR_MS;
const rosterOf = (ctx: { db: QueryCtx["db"] }, tenant: string) => ctx.db.query("rosters").withIndex("by_tenant", (q) => q.eq("tenant", tenant)).first();

/**
 * Everyone who was named anywhere when the list was made, and everyone who signed in since.
 * Undefined when the list is missing or too old. Whoever is missing from it has never
 * signed in: until GitHub was asked about them nothing is open to them, and signing in asks at once.
 */
async function listed(ctx: QueryCtx, tenant: string, now: number): Promise<string[] | undefined> {
  const roster = await rosterOf(ctx, tenant);
  if (!roster || now - roster.at >= ROSTER_MS) return undefined;
  const [tokens, sessions] = await Promise.all([
    ctx.db.query("tokens").withIndex("by_tenant", (q) => q.eq("tenant", tenant)).collect(),
    ctx.db.query("sessions").withIndex("by_tenant", (q) => q.eq("tenant", tenant)).collect(),
  ]);
  return [...new Set([...roster.logins, ...[...tokens, ...sessions].filter((s) => s.revokedAt === undefined).map((s) => normalizeLogin(s.login))])].filter((l) => l !== "lattice");
}

export const keepRoster = internalMutation({
  args: { tenant: v.string(), logins: v.array(v.string()), now: v.optional(v.number()) },
  handler: async (ctx, a) => {
    const row = { tenant: a.tenant, logins: a.logins, at: a.now ?? Date.now() }, old = await rosterOf(ctx, a.tenant);
    if (old) await ctx.db.patch(old._id, row); else await ctx.db.insert("rosters", row);
  },
});

/** What to ask GitHub. `hourly`: the list of people may be a few hours old. `whole`: it was made just now. */
export const accessPlan = internalQuery({
  args: { tenant: v.string(), login: v.optional(v.string()), repo: v.optional(v.string()), hourly: v.optional(v.boolean()), now: v.optional(v.number()) },
  handler: async (ctx, a) => {
    const sources = (await ctx.db.query("vault_sources").withIndex("by_repo", (q) => q.eq("tenant", a.tenant)).collect()).filter((s) => !a.repo || s.repo === a.repo);
    const some = a.login ? [normalizeLogin(a.login)] : a.hourly ? await listed(ctx, a.tenant, a.now ?? Date.now()) : undefined;
    const logins = some ?? [...(await loadTenantMembership(ctx, a.tenant)).authorizedLogins].filter((l) => l !== "lattice");
    return { repos: sources.map((s) => ({ owner: s.owner, repo: s.repo })), logins, whole: !some, asked: await lastChange(ctx, a.tenant) };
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

/** As many answers as one write takes, well inside what a mutation may do. */
const MOST_ANSWERS = 1000;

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

async function rulesFor(get: Get, repo: string, name: string, branch: any): Promise<{ required?: boolean; checks: { branch: string; names?: string[] } }> {
  const status = branch.protection?.required_status_checks;
  const required: boolean | undefined = branch.protected === false ? false : status ? [...(status.contexts ?? []), ...(status.checks ?? []).map((x: any) => x.context)].includes("lattice-safeguards") : undefined;
  return { required, checks: { branch: name, names: await requiredNames(get, repo, name, branch) } };
}

/** Whether the repository is still at the commit that was read whole. Then no page is read, claimed or written. */
async function unchanged(ctx: ActionCtx, a: { tenant: string; repo: string }, last: { owner: string; connectedBy: string; claim: number; asked: number; headSha: string }): Promise<boolean> {
  const creds = readAppCredentials(process.env), token = creds && (await getInstallationToken(creds, { owner: last.owner, repo: a.repo }, Date.now()));
  if (!token) return false;
  const get = client(token), repo = at(last.owner, a.repo), checkedAt = Date.now(), mine = await levelOf(get, last.owner, a.repo, last.connectedBy);
  if (!atLeast(mine, "read")) return false;
  const name = String((await get(repo)).default_branch), branch = await get(`${repo}/branches/${encodeURIComponent(name)}`);
  if (branch.commit.sha !== last.headSha) return false;
  return (await ctx.runMutation(internal.vaultSync.same, { ...a, claim: last.claim, headSha: last.headSha, ...(await rulesFor(get, repo, name, branch)), asked: last.asked, access: { repo: a.repo, login: last.connectedBy, level: mine, at: checkedAt } })).ok;
}

export const syncRepo = internalAction({
  args: target,
  handler: async (ctx, a): Promise<{ ok: boolean; why?: string; read?: number }> => {
    const last = await ctx.runQuery(internal.vaultSync.lastRead, a);
    if (last?.headSha && (await unchanged(ctx, a, { ...last, headSha: last.headSha }).catch(() => false))) return { ok: true, read: 0 };
    // From here on, what GitHub says is asked after the claim: a slow run never has an older answer under a newer claim.
    const job = await ctx.runMutation(internal.vaultSync.begin, a);
    if (!job) return { ok: false, why: "not_connected" };
    const stop = async (error: string, closed = false) => { await ctx.runMutation(internal.vaultSync.failed, { ...a, claim: job.claim, error, closed }); return { ok: false, why: error }; };
    const creds = readAppCredentials(process.env);
    if (!creds) return stop("The GitHub App is not set up on this server.");
    try {
      const token = await getInstallationToken(creds, { owner: job.owner, repo: a.repo }, Date.now());
      if (!token) return await stop("The GitHub App could not open this repository. Check that it is installed there.");
      const get = client(token);
      const checkedAt = Date.now(), mine = await levelOf(get, job.owner, a.repo, job.connectedBy);
      if (!atLeast(mine, "read")) return await stop(`${job.connectedBy} cannot open this repository on GitHub.`, true);
      const info = await get(at(job.owner, a.repo));
      const branch = await get(`${at(job.owner, a.repo)}/branches/${encodeURIComponent(info.default_branch)}`);
      const headSha: string = branch.commit.sha;
      const { required, checks } = await rulesFor(get, at(job.owner, a.repo), String(info.default_branch), branch);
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
      await ctx.runMutation(internal.vaultSync.setAccess, { tenant: a.tenant, asked: job.asked, rows: [{ repo: a.repo, login: job.connectedBy, level: mine, at: checkedAt }] });
      return { ok: true, read: fresh.length };
    } catch (e) {
      return stop(e instanceof GitHubError ? e.say : "Reading stopped half way. It is tried again later.");
    }
  },
});

export const refreshAccess = internalAction({
  args: { tenant: v.string(), login: v.optional(v.string()), repo: v.optional(v.string()), hourly: v.optional(v.boolean()) },
  handler: async (ctx: ActionCtx, a): Promise<{ checked: number }> => {
    const creds = readAppCredentials(process.env);
    if (!creds) return { checked: 0 };
    const plan: { repos: Array<{ owner: string; repo: string }>; logins: string[]; whole: boolean; asked: number } = await ctx.runQuery(internal.vaultSync.accessPlan, { ...a, now: Date.now() });
    if (a.hourly && plan.whole) await ctx.runMutation(internal.vaultSync.keepRoster, { tenant: a.tenant, logins: plan.logins });
    let checked = 0, news: Array<Answer & { at: number }> = [], changed = false, kept = Date.now();
    // One write for the whole round: each one makes every open page of these people load again.
    const keep = async () => {
      // By person, so that a very large round still touches each of them once or twice.
      const rows = news.sort((x, y) => (x.login < y.login ? -1 : x.login > y.login ? 1 : 0)); news = []; changed = false; kept = Date.now();
      for (let n = 0; n < rows.length; n += MOST_ANSWERS) await ctx.runMutation(internal.vaultSync.setAccess, { tenant: a.tenant, rows: rows.slice(n, n + MOST_ANSWERS), asked: plan.asked });
    };
    const know = (repo: string): Promise<Array<Kept & { repo: string; login: string }>> => ctx.runQuery(internal.vaultSync.knownAccess, { tenant: a.tenant, repo, login: a.login && plan.logins[0] });
    // Everything about one person is one list. Everything about everyone is asked for a repository at a time.
    const own = a.login && plan.repos.length ? await know(plan.repos[0]!.repo) : undefined;
    for (const r of plan.repos) {
      const token = await getInstallationToken(creds, r, Date.now()).catch(() => null);
      if (!token) continue; // the old answer runs out by itself
      const get = client(token), known = new Map((own ?? await know(r.repo)).filter((x) => x.repo === r.repo).map((x) => [x.login, x]));
      let lost = false;
      for (let n = 0; n < plan.logins.length; n += 5) {
        const part = await Promise.allSettled(plan.logins.slice(n, n + 5).map(async (login) => ({ repo: r.repo, login, at: Date.now(), level: await levelOf(get, r.owner, r.repo, login) })));
        for (const p of part) {
          if (p.status !== "fulfilled") continue;
          checked++;
          const old = known.get(p.value.login);
          if (!isNews(old, p.value)) continue;
          news.push(p.value);
          changed ||= old?.level !== p.value.level;
          lost ||= p.value.level === "none" ? old?.level !== "none" : !!old && !atLeast(p.value.level, old.level);
        }
      }
      // Lost access closes at once. New access waits a few seconds for more of it, and a mere confirmation until the end or a minute.
      if (lost || (news.length && Date.now() - kept > (changed ? 5_000 : 60_000))) await keep();
    }
    await keep();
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
      await ctx.runAction(internal.vaultSync.refreshAccess, { tenant, hourly: true });
      for (const repo of await ctx.runQuery(internal.vaultSync.oldSources, { tenant })) await ctx.runAction(internal.vaultSync.syncRepo, { tenant, repo });
    }
  },
});
export const oldSources = internalQuery({
  args: { tenant: v.string(), now: v.optional(v.number()) },
  handler: async (ctx, a): Promise<string[]> => {
    if (!(await automationOn(ctx, a.tenant, "vault"))) return [];
    const now = a.now ?? Date.now();
    return (await withLastLook(ctx, a.tenant, await ctx.db.query("vault_sources").withIndex("by_repo", (q) => q.eq("tenant", a.tenant)).collect()))
      .filter((s) => (s.state === "ready" && now - (s.syncedAt ?? 0) > ACCESS_TTL_MS) || (s.state === "failed" && now - (s.startedAt ?? 0) > HOUR_MS) || (s.state === "reading" && now - (s.startedAt ?? 0) > HOUR_MS / 2) || s.state === "waiting")
      .sort((x, y) => (x.syncedAt ?? 0) - (y.syncedAt ?? 0)).slice(0, 5).map((s) => s.repo);
  },
});
