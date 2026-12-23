// A synthetic large workspace, planted on top of the small invented team: more
// than 100 repositories, more than 1,000 assignments, a full day of finished
// work, long names, long questions and questions an older version cut short.
// The numbers are part of the test: a page that only works for ten rows fails here.
import type { createTestBackend } from "./helpers";

type T = ReturnType<typeof createTestBackend>;
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
export const LARGE = { tenant: "example-org", repos: 132, open: 640, done: 460, doneToday: 38, branches: 33, asks: 13, answered: 120, projects: 26, people: 44, pages: 180, events: 1500, notices: 90 };
/** Repeated records that may be shown as one row each: three batches, one question to two people, and branches that only carry pictures. */
export const REPEATED = { batch: 38, details: 6, shots: 23, sources: 12 };

const PARTS = ["billing", "catalog", "search", "mobile", "reports", "identity", "media", "imports", "alerts", "exports", "partner", "design"];
const KINDS = ["api", "web", "worker", "schema", "tools", "docs", "gateway", "jobs", "client", "admin", "sdk"];
export const repoName = (n: number) => (n === 7 ? "customer-notification-preferences-synchronization-service-for-legacy-clients" : `${PARTS[n % PARTS.length]}-${KINDS[Math.floor(n / PARTS.length) % KINDS.length]}`);
const DO = ["Show", "Keep", "Move", "Retry", "Explain", "Measure", "Sort", "Validate", "Archive", "Import"], WHAT = ["invoices", "saved filters", "late deliveries", "team settings", "photo uploads", "search results", "weekly totals", "access requests", "address changes", "refund notes", "tax codes"];
export const itemTitle = (n: number) => `${DO[n % DO.length]} ${WHAT[Math.floor(n / DO.length) % WHAT.length]} in ${repoName(n % LARGE.repos)}, step ${n}`;
export const itemId = (n: number) => `x${String(n).padStart(4, "0")}`;

/** Whole, past both the first and the present limit of one screen, with links, a path and an unbroken word. */
export const LONG_ASK = `Should the nightly import keep the old address when the partner file leaves it empty? ${Array.from({ length: 9 }, (_, n) => `Case ${n + 1}: the file has a new name but no address, and the last export at https://example.com/exports/${2000 + n}?view=full&sort=newest still shows the old one.`).join(" ")} The code is in src/imports/address/${"normalize".repeat(9)}.ts. The last words are: keep the old address.`;
/** What a version before the longer limit left behind: 279 characters and a mark. */
export const CUT_ASK = `${"Can the export run with REGION=test in the preview, or does it need its own settings file for every partner we add before the next release, because the current one is read once when the job starts and never again until somebody restarts it by hand, which nobody remembers to do on".slice(0, 279).trimEnd()}…`;

export async function plantLarge(t: T, now = Date.now(), size: Partial<typeof LARGE> = {}): Promise<void> {
  const L = { ...LARGE, ...size }, tenant = L.tenant, me = "alex-demo", others = ["jordan-demo", "sam-demo"];
  await t.run(async (ctx) => {
    const db = ctx.db, stamp = { createdBy: `${me}/claude`, updatedBy: `${me}/claude` };
    for (let n = 0; n < L.people; n++) {
      const login = `person-${String(n).padStart(2, "0")}-demo`; others.push(login);
      await db.insert("people", { login, name: n === 3 ? "Maximiliana-Alexandra Featherstonehaugh-Montgomery" : `Person ${n}`, aliases: [], kind: "human" });
      await db.insert("sessions", { tokenHash: `large-${login}`, login, tenant, createdAt: now - DAY, expiresAt: now + 30 * DAY });
      await db.insert("actors", { actorId: `${login}/codex`, login, agent: "codex", lastSeenAt: now - n * HOUR, seenTenants: [{ tenant, lastSeenAt: now - n * HOUR }] });
    }
    for (let n = 0; n < L.repos; n++) {
      await db.insert("vault_sources", { tenant, repo: repoName(n), owner: tenant, what: `Synthetic repository ${n}`, state: n % 40 === 39 ? "failed" : "ready", ...(n % 40 === 39 ? { error: "GitHub did not answer in time" } : {}), claim: 0, pages: 2, held: 0, areas: [{ path: "src", files: 10 + n }], connectedBy: me, connectedAt: now - 60 * DAY, syncedAt: now - n * MIN });
      await db.insert("repo_access", { tenant, repo: repoName(n), login: me, level: "write", checkedAt: now + DAY });
    }
    for (let n = 0; n < L.pages; n++) {
      const repo = repoName(n % L.repos), pageId = `${repo}:docs/page-${n}.md`, kind = ["setup", "architecture", "decision", "handbook", "commands", "guide"][n % 6]!;
      await db.insert("vault_pages", { tenant, pageId, repo, path: `docs/page-${n}.md`, title: `${WHAT[n % WHAT.length]!.replace(/^./, (c) => c.toUpperCase())} guide ${n}`, kind, lead: `How ${WHAT[n % WHAT.length]} work here.`, sha: `s${n}`, changedAt: now - n * HOUR, status: n % 9 === 0 ? "stale" : "verified", ...(n % 9 === 0 ? { why: "The code changed after this was written." } : {}), names: [repoName((n + 1) % L.repos)], conflicts: [], codePaths: [], cites: [], citeRepos: [], held: 0, minutes: 3, roles: [] } as any);
      await db.insert("vault_texts", { tenant, pageId, body: `# Guide ${n}\n\nHow ${WHAT[n % WHAT.length]} work here.`, searchText: `guide ${n} how ${WHAT[n % WHAT.length]} work here` });
    }
    for (let n = 0; n < L.projects; n++) {
      const projectId = `large-${n}`;
      await db.insert("projects", { tenant, projectId, name: n === 2 ? "Move every customer account to the new address book without losing a single preference" : `Program ${n}`, summary: `Synthetic goal ${n}`, status: n >= L.projects - 3 ? "done" : "active", repos: [repoName(n), repoName(n + 30)].filter((_, k) => n + 30 * k < L.repos), ...stamp, createdAt: now - 90 * DAY, updatedAt: now - n * HOUR });
      for (let m = 0; m < 2; m++) await db.insert("milestones", { tenant, projectId, milestoneId: `m${m + 1}`, title: m ? "Everyone can use it" : "The first team uses it", status: "active", order: m + 1, ...stamp, createdAt: now - 90 * DAY, updatedAt: now });
    }
    for (let n = 0; n < L.open + L.done; n++) {
      const done = n >= L.open, k = n - L.open, owned = done || n % 5 < 2, login = n % 11 === 0 ? me : others[n % others.length]!, repo = repoName(n % L.repos);
      // Many finish in the same minute, so an order by time alone is not an order.
      const at = k < L.doneToday ? now - (1 + Math.floor(k / 4)) * 30 * MIN : now - DAY - (1 + Math.floor(k / 3)) * HOUR;
      await db.insert("work_items", {
        tenant, itemId: itemId(n), projectId: `large-${n % 3 === 0 ? 0 : n % Math.max(1, L.projects - 3)}`, ...(n % 4 ? { milestoneId: `m${1 + (n % 2)}` } : {}), repo, title: itemTitle(n), state: done ? "done" : owned ? (n % 7 === 0 ? "in_review" : "in_progress") : "ready",
        priority: 2, rank: n, size: "M", labels: [PARTS[n % PARTS.length]!], ...(owned ? { ownerLogin: login, ownerActor: `${login}/codex`, claimedAt: now - 3 * HOUR } : {}), claimVersion: 1, dependsOn: !done && n % 25 === 24 ? [itemId(n - 1)] : [],
        linkedIntentIds: [], linkedAskIds: [], linkedPrUrls: [], linkedLandingIds: [], stackRank: 1_000_000 + n * 1024,
        ...(done ? { completedAt: at, completedBy: `${login}/codex`, completedSummary: `${itemTitle(n)}: finished, checked on two phones and described for the next person who works on it`, proof: { kind: n % 3 ? "merged" as const : "said" as const, ref: `${repo}#${n}`, at } } : {}),
        ...(owned && !done ? { progress: { text: "The first half works", by: `${login}/codex`, at: now - (n % 30) * HOUR } } : {}), ...stamp, createdAt: now - 40 * DAY + n * MIN, updatedAt: done ? at : now - n * MIN,
      });
    }
    for (let n = 0; n < L.branches; n++) await db.insert("gh_activity", { tenant, repo: repoName(n % L.repos), branch: n === 4 ? `feature/${"very-long-branch-name-".repeat(5)}end` : `work/unlinked-${n}`, author: n % 3 ? others[n % others.length]! : me, firstSeenAt: now - 2 * HOUR - Math.floor(n / 3) * HOUR });
    const said = (n: number) => (n === 0 ? LONG_ASK : n === 1 ? CUT_ASK : `Is step ${n} of the ${WHAT[n % WHAT.length]} work ready for a first look?`);
    for (let n = 0; n < L.asks; n++) await db.insert("asks", { askId: `lq${n}`, fromActor: `${others[n % 9]}/codex`, fromLogin: others[n % 9]!, to: me, text: said(n), ref: itemId(n), tenant, state: "open", createdAt: now - (n + 1) * HOUR, updatedAt: now - (n + 1) * HOUR });
    for (let n = 0; n < L.answered; n++) await db.insert("asks", { askId: `la${n}`, fromActor: `${me}/web`, fromLogin: me, to: others[n % 9]!, text: `Did the ${WHAT[n % WHAT.length]} check number ${n} pass?`, tenant, state: "yes", replyText: `Yes, run ${n}`, repliedBy: `${others[n % 9]}/web`, createdAt: now - n * 6 * HOUR - HOUR, updatedAt: now - n * 6 * HOUR });
    for (let n = 0; n < L.events; n++) await db.insert("events", { tenant, at: now - Math.floor(n / 5) * 5 * MIN - MIN, actor: `${n % 10 ? others[n % others.length] : me}/codex`, type: "coord", payloadJson: JSON.stringify({ op: "item.report", itemId: itemId(n % L.open), text: `Report number ${n}` }) });
    if (size.open === undefined) await plantRepeated(db, tenant, now);
    for (let n = 0; n < L.notices; n++) await db.insert("notices", { tenant, login: me, kind: "done", text: `“${itemTitle(L.open + n)}” is done, merged.`, itemId: itemId(L.open + n), needsYou: false, actor: `${others[n % 9]}/codex`, at: now - n * 20 * MIN });
  });
}

/** Things a script or an agent does many times at once, exactly as they are recorded. */
async function plantRepeated(db: any, tenant: string, now: number): Promise<void> {
  const by = "sam-demo/cli", stamp = { createdBy: by, updatedBy: by }, start = now - 20_000, event = (at: number, actor: string, type: string, payload: object) => db.insert("events", { tenant, at, actor, type, payloadJson: JSON.stringify(payload) });
  for (let n = 0; n < REPEATED.batch; n++) {
    const at = start + n * 300, itemId = `g${String(n).padStart(3, "0")}`;
    await db.insert("work_items", { tenant, itemId, projectId: "large-1", repo: repoName(1), title: `Imported task ${n + 1}`, state: "done", priority: 2, rank: 5000 + n, labels: [], ownerLogin: "sam-demo", ownerActor: by, claimVersion: 1, dependsOn: [], linkedIntentIds: [], linkedAskIds: [], linkedPrUrls: [`https://github.com/example-org/${repoName(1)}/pull/77`], linkedLandingIds: [], completedAt: at, completedBy: by, completedSummary: `Imported task ${n + 1} is there`, ...stamp, createdAt: now - DAY, updatedAt: at });
    await event(at, by, "project.item.updated", { itemId, projectId: "large-1", state: "done" });
  }
  // An edit of finished work says “done” as well, and is not another completion.
  await event(now - 2_000, by, "project.item.updated", { itemId: "g000", projectId: "large-1", state: "done" });
  // Six changes of details with a report between them: nobody may lose the report in the middle.
  for (let n = 0; n < REPEATED.details; n++) await event(now - 40_000 + n * 1_000 + (n >= 3 ? 1_000 : 0), "sam-demo/cli", "project.item.updated", { itemId: itemId(30 + 3 * n), projectId: "large-0", state: "ready" });
  await event(now - 37_000, "sam-demo/cli", "coord", { op: "item.report", itemId: itemId(33), text: "Stopped: the import needs a decision" });
  for (let n = 0; n < REPEATED.shots; n++) await db.insert("gh_activity", { tenant, repo: repoName(n % 4), branch: `pr-screenshots-feature-${n}`, author: "sam-demo", firstSeenAt: now - 3 * HOUR - n * MIN });
  for (const [n, to] of ["jordan-demo", "sam-demo"].entries()) await db.insert("asks", { askId: `lg${n}`, fromActor: "alex-demo/web", fromLogin: "alex-demo", to, text: "May the old import be switched off on Friday?", tenant, state: n ? "yes" : "open", ...(n ? { replyText: "Nobody uses it now", repliedBy: "sam-demo/web" } : {}), createdAt: now - 2 * HOUR + n * 500, updatedAt: now - 2 * HOUR + n * HOUR });
  for (let n = 0; n < REPEATED.sources; n++) await db.insert("notices", { tenant, login: "alex-demo", kind: "source", link: "/knowledge", text: `Read ${n + 2} pages from ${repoName(n)}.`, needsYou: false, actor: "lattice/auto", at: now - 5_000 - n * 1_000 });
}
