// May an agent merge this exact version? Lattice merges nothing itself. It says
// what stands in the way, line by line, so a person and an agent read the same.
// By default a person merges. A project's lead can allow more, for that project
// only, and nothing here turns a failed or missing check into a yes.
import type { Doc } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { shutRepos } from "./access";
import { attemptsOf, filesOf, prRef } from "./coord";
import { coverageFor, type Coverage } from "./coverage";
import { needsFor } from "./guards";
import { normalizeRepo, parseActor, sanitizeOneLine } from "./sanitize";

type Db = { db: QueryCtx["db"] };
type Item = Doc<"work_items">;
type Pr = Doc<"pull_requests">;
type Check = Doc<"change_checks">;

/** `ok`: nothing to do. `wait`: something is still missing. `failed`: this version must not merge. `person`: only a person can say yes. */
export type LineState = "ok" | "wait" | "failed" | "person";
export interface MergeLine { id: string; name: string; state: LineState; text: string }
/** `refuse` and `wait` hold for people too: no yes makes a failed or missing check pass. */
export type Verdict = "merge" | "person" | "wait" | "refuse";

export interface MergeRules { agents: boolean; visible: boolean; review: boolean; repos: string[]; by?: string; at?: number }
/** Without a word from the project's lead, a person merges and somebody else reads it first. */
export const rulesOf = (p?: Pick<Doc<"projects">, "merging"> | null): MergeRules => p?.merging ?? { agents: false, visible: false, review: true, repos: [] };

// ---- what only a person decides --------------------------------------------------

const TESTS = /(^|\/)(tests?|__tests__|spec|fixtures?)\/|\.(test|spec|browser)\.[a-z]+$/i;
export const SCREEN_FILE = /\.(css|scss|less|tsx|jsx|vue|svelte|html)$/i;
const KEPT: Array<[string, RegExp[]]> = [
  ["stored data", [/(^|\/)(migrations?|backfills?)(\/|[._-])|\.(sql|prisma)$|(^|\/)[\w.-]*schema\.[a-z]+$/i]],
  // An author is not an authorization.
  ["security or access", [/(^|[/._-])(auth(?!or(?!i[sz]))\w*|oauth\w*|access|security|secrets?|credentials?|permissions?|passwords?|sessions?|login|crypto|csp|cors|csrf|codeowners)([/._-]|$)/i, /[a-z](Auth(?!or(?!i[sz]))|Access|Secret|Password|Permission|Credential|Session)/]],
  ["releases or live systems", [/^\.github\/(workflows|actions)\/|(^|\/)(deploy(ments?|s)?|releases?|infra|terraform|k8s|helm)([/._-]|$)|(^|\/)(dockerfile|procfile)|\.tf$|(^|\/)(wrangler|vercel|netlify|fly)\.(toml|json)$/i]],
];
const globbed = (g: string) => new RegExp(`^${g.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*\*\/?|\*|\?/g, (m) => (m === "*" ? "[^/]*" : m === "?" ? "[^/]" : ".*"))}${/[*?]/.test(g) ? "$" : "(/.*)?$"}`);

/** Why this change needs a person, whatever the project allows. Reads the names of the changed files, tests left out. */
export function keptFor(files: string[], risky: Array<{ path: string; why: string }> = []): string[] {
  const own = files.filter((f) => !TESTS.test(f)), out: string[] = [];
  for (const [what, res] of KEPT) { const f = own.find((x) => res.some((re) => re.test(x))); if (f) out.push(`It changes ${what} (${sanitizeOneLine(f, 120)})`); }
  for (const r of risky) { const re = globbed(r.path.replace(/\/$/, "")), f = files.find((x) => re.test(x)); if (f) out.push(`It changes ${sanitizeOneLine(f, 120)}: ${r.why || "marked as risky"}`); }
  return out;
}
export const seenByPeople = (files: string[]) => files.some((f) => SCREEN_FILE.test(f) && !TESTS.test(f));

// ---- who wrote it ----------------------------------------------------------------

/** Everyone who did any part of it, also long ago. None of them can judge it, and neither can someone who takes it over later. */
export async function authorsOf(ctx: Db, item: Item | null, k?: Pick<Check, "by">): Promise<Set<string>> {
  const before = item ? await attemptsOf(ctx, item.tenant, item.itemId) : [];
  return new Set([k?.by, item?.ownerActor, item?.earlier?.actor, item?.head?.by, ...before.map((x) => x.actor), ...(item?.helpers ?? []).map((h) => h.actor)].filter((x): x is string => !!x));
}

// ---- the lines -------------------------------------------------------------------

export interface Facts {
  item: Pick<Item, "ownerActor" | "ownerLogin">; pr?: Pr; /** The version somebody asked about. */ asked?: string;
  /** Newest commits of the pull requests this work has: the only versions that proof counts for. */ heads: string[];
  covered: Coverage & { openQuestions: string[] }; check?: Check; /** What was checked on its earlier versions. */ earlier: Check[];
  authors: Set<string>; rules: MergeRules; project: string; required?: { branch: string; names: string[] }; /** Files its agents said they changed. */ files: string[];
}
const short = (sha: string) => sha.slice(0, 7);
const same = (seen: string | undefined, heads: string[]) => !!seen && seen.length >= 7 && heads.some((h) => h.startsWith(seen));
const PASSED = new Set(["success", "neutral", "skipped"]);
const listed = (x: string[], max = 4) => `${x.slice(0, max).join(", ")}${x.length > max ? ` and ${x.length - max} more` : ""}`;
const parts = (n: number[]) => `${n.length === 1 ? "part" : "parts"} ${n.join(", ")}`;

function versionLine(f: Facts): MergeLine {
  const line = (state: LineState, text: string) => ({ id: "version", name: "Version", state, text });
  if (!f.pr) return line("wait", "No open pull request is linked to this that Lattice has heard of.");
  if (f.pr.state === "closed") return line("failed", `${prRef(f.pr.url)} was closed without merging.`);
  if (f.asked && f.asked !== f.pr.headSha) return line("failed", `The newest version is ${short(f.pr.headSha)}, not ${short(f.asked)}. Everything is checked again on the newest.`);
  if (f.pr.draft) return line("wait", `${prRef(f.pr.url)} is still a draft.`);
  return line("ok", `${short(f.pr.headSha)} is the newest version of ${prRef(f.pr.url)}.`);
}

function proofLine(f: Facts): MergeLine {
  const line = (state: LineState, text: string) => ({ id: "proof", name: "Proof", state, text });
  const { parts: all, cut, openQuestions } = f.covered;
  if (cut) return line("wait", "The request was cut when it was saved, so nobody can tell whether all of it is there.");
  if (openQuestions.length) return line("wait", `${openQuestions.length === 1 ? "A question" : `${openQuestions.length} questions`} about it ${openQuestions.length === 1 ? "is" : "are"} still open.`);
  if (!all.length) {
    // One thing has no list of parts. What shows it is a test that fails without it, or pictures of it.
    const k = f.check;
    if (!k) return line("wait", "Nothing shows yet that this version does it.");
    if (k.rows.find((r) => r.id === "break_once")?.state === "ok") return line("ok", "It is one thing, and a test fails without it.");
    if (k.pictures?.length) return line("ok", "It is one thing, shown before and after.");
    if (k.risk === "low") return line("ok", "It changes only words or tests.");
    return line("person", "No test and no picture shows that it does what was asked.");
  }
  const open = all.filter((p) => p.state !== "shown" && p.state !== "unchecked"), gaps = all.filter((p) => p.state === "unchecked");
  if (open.length) return line("wait", `${open.length} of ${all.length} not shown: ${parts(open.map((p) => p.n))}.`);
  const old = all.filter((p) => !same(p.evidence?.sha, f.heads));
  if (old.length) return line("wait", `Seen on another version, so check again: ${parts(old.map((p) => p.n))}.`);
  if (gaps.length) return line("person", `Not checked: ${gaps.map((p) => `${sanitizeOneLine(p.text, 80)} (${p.evidence!.unchecked})`).join("; ")}.`);
  return line("ok", all.length === 1 ? "What was asked for is shown on this version." : `All ${all.length} parts are shown on this version.`);
}

function testsLine(f: Facts): MergeLine {
  const line = (state: LineState, text: string) => ({ id: "tests", name: "Tests and safeguards", state, text });
  const k = f.check;
  if (!k) return line("wait", "Nothing was checked on this version yet.");
  const row = (id: string) => k.rows.find((r) => r.id === id);
  const bad = k.rows.filter((r) => r.state === "failed" && (r.level === "block" || needsFor(k.risk).includes(r.id)));
  if (bad.length || k.blocked) return line("failed", bad.map((r) => r.text).join(" ") || "A blocking check failed.");
  // Adding a package is a decision and not a missing check.
  const open = needsFor(k.risk).filter((id) => id !== "review" && id !== "packages" && !["ok", "note"].includes(row(id)?.state ?? "open"));
  if (open.length) return line("wait", open.map((id) => row(id)?.text ?? `${id} was not run.`).filter((t, n, l) => l.indexOf(t) === n).join(" "));
  return line("ok", ["break_once", "clean_runs", "commands"].flatMap((id) => (row(id)?.state === "ok" ? [row(id)!.text.replace(/^(\d+) passed/, (_, n) => `${n} ${n === "1" ? "command" : "commands"} passed`)] : [])).join(" ") || "Nothing failed on this version.");
}

/** The last word of each reviewer who wrote no part of it, here and on GitHub. */
function verdicts(f: Facts) {
  const logins = new Set([...f.authors].map((a) => parseActor(a).login));
  if (f.pr) logins.add(f.pr.author);
  const last = new Map<string, { who: string; sha: string; pass: boolean; note?: string; at: number }>();
  const put = (who: string, x: { sha: string; pass: boolean; note?: string; at: number }) => { if ((last.get(who)?.at ?? -1) <= x.at) last.set(who, { who, ...x }); };
  for (const k of [...f.earlier, ...(f.check ? [f.check] : [])]) for (const r of k.reviews) {
    if (f.authors.has(r.by) || (r.person && logins.has(r.login))) continue;
    put(r.person ? r.login : `${r.login}’s ${parseActor(r.by).agent}`, { sha: k.sha, pass: r.verdict === "pass", note: r.note, at: r.at });
  }
  const github = new Map<string, Pr["reviews"][number]>();
  for (const r of f.pr?.reviews ?? []) if (!logins.has(r.by) && r.state !== "commented") github.set(r.by, r);
  for (const r of github.values()) if (r.state !== "dismissed") put(`${r.by} on GitHub`, { sha: r.sha, pass: r.state === "approved", at: r.at });
  return [...last.values()];
}

function reviewLine(f: Facts): MergeLine {
  const line = (state: LineState, text: string) => ({ id: "review", name: "Independent review", state, text });
  const all = verdicts(f), here = all.filter((r) => r.sha === f.pr?.headSha), no = here.find((r) => !r.pass), pass = here.find((r) => r.pass);
  const said = (r: { note?: string }) => (r.note ? `: ${sanitizeOneLine(r.note, 200).replace(/[.\s]+$/, "")}` : "");
  if (no) return line("failed", `${no.who} asks for changes${said(no)}.`);
  // Nobody else's pass answers what this one asked for.
  const earlier = all.find((r) => !r.pass);
  if (earlier) return line("wait", `${earlier.who} asked for changes on ${short(earlier.sha)} and has not looked again.`);
  if (pass) return line("ok", `${pass.who} read this version${said(pass)}.`);
  if (!f.rules.review) return line("ok", `${f.project} does not ask for one.`);
  return line("wait", all.length ? "It was read before the last change. Someone who did not write it has to read this version." : "Someone who did not write any of it has to read this version.");
}

function requiredLine(f: Facts): MergeLine {
  const line = (state: LineState, text: string) => ({ id: "required", name: "Required checks", state, text });
  const pr = f.pr, ran = pr?.checks.filter((k) => k.sha === pr.headSha) ?? [];
  if (!pr) return line("wait", "There is no version to look at yet.");
  const red = ran.filter((k) => !PASSED.has(k.conclusion));
  if (red.length) return line("failed", `Failed on GitHub: ${listed(red.map((k) => k.name))}.`);
  if (!f.required) return line("wait", `Lattice could not read which checks GitHub requires in ${pr.repo}, so it cannot say that they passed.`);
  if (pr.base !== f.required.branch) return line("wait", pr.base ? `It goes into ${pr.base}. Lattice only knows which checks ${f.required.branch} requires.` : "GitHub has not said yet which branch it goes into.");
  const { names } = f.required, left = names.filter((n) => !ran.some((k) => k.name === n));
  if (!names.length) return line("ok", `GitHub requires none on ${f.required.branch}.${ran.length ? ` ${ran.length} ran and passed.` : ""}`);
  if (left.length) return line("wait", `${names.length - left.length} of ${names.length} ${names.length - left.length === 1 ? "has" : "have"} reported. Waiting for ${listed(left)}.`);
  return line("ok", names.length === 1 ? `${names[0]} passed on this version.` : `${names.length === 2 ? "Both" : `All ${names.length}`} passed on this version.`);
}

/** Pictures and the things kept for people. Said only where they apply. */
function personLines(f: Facts): MergeLine[] {
  const k = f.check, out: MergeLine[] = [];
  if (!k) return out;
  if (k.visible || seenByPeople(f.files)) {
    const shown = f.covered.parts.filter((p) => p.evidence?.before && same(p.evidence.sha, f.heads)), /* A part nobody could check is named already, with the reason. */ left = f.covered.parts.filter((p) => p.where && p.state !== "unchecked" && !shown.includes(p) && !k.pictures?.some((x) => x.where && x.where.toLowerCase() === p.where!.toLowerCase()));
    const line = (state: LineState, text: string) => out.push({ id: "pictures", name: "What people see", state, text });
    if (!shown.length && !k.pictures?.length) line("person", "It changes what people see, and there are no pictures from before and after.");
    else if (left.length) line("person", `It changes what people see. No pictures from before and after for ${parts(left.map((p) => p.n))}.`);
    else if (!f.rules.visible) line("person", `It changes what people see. In ${f.project} a person decides that.`);
    else line("ok", "Shown before and after.");
  }
  const files = keptFor(f.files), kept = [...new Set([...(k.kept ?? ["Which files it changes was not reported"]), ...files])];
  if (!kept.length && k.risk === "high") kept.push(k.rows.find((r) => r.id === "blast")?.text.replace(/\.$/, "") ?? "It is a risky change");
  if (k.rows.find((r) => r.id === "packages")?.state === "open") kept.push(k.rows.find((r) => r.id === "packages")!.text.replace(/\.$/, ""));
  if (kept.length) out.push({ id: "kept", name: "Always asks a person", state: "person", text: `${kept.slice(0, 4).join(". ")}.` });
  return out;
}

function mergeLine(f: Facts): MergeLine {
  const line = (state: LineState, text: string) => ({ id: "merge", name: "Merge", state, text });
  if (!f.rules.agents) return line("person", `In ${f.project} a person merges, also when everything has passed.`);
  if (f.pr && !f.rules.repos.includes(f.pr.repo)) return line("person", `${f.project} lets agents merge, but not in ${f.pr.repo}.`);
  return line("ok", `${f.project} lets agents merge once everything above has passed.`);
}

export function judgeMerge(f: Facts): { verdict: Verdict; lines: MergeLine[]; /** The person who allowed exactly this, when the rules alone do not. */ allowedBy?: string } {
  const lines = [versionLine(f), proofLine(f), testsLine(f), reviewLine(f), requiredLine(f), ...personLines(f), mergeLine(f)];
  const has = (s: LineState) => lines.some((l) => l.state === s);
  if (has("failed")) return { verdict: "refuse", lines };
  if (has("wait")) return { verdict: "wait", lines };
  const ask = lines.filter((l) => l.state === "person"), yes = f.pr?.allowed;
  if (!ask.length) return { verdict: "merge", lines };
  // One person's yes is for this version, this agent, and what they knew when they said it.
  if (yes && yes.sha === f.pr!.headSha && yes.for === f.item.ownerActor && ask.every((l) => yes.knew.includes(l.text))) return { verdict: "merge", lines, allowedBy: yes.by };
  return { verdict: "person", lines };
}

/** Every line that is not in order, first what stops it for everyone. */
export const stops = (lines: MergeLine[]) => (["failed", "wait", "person"] as const).flatMap((s) => lines.filter((l) => l.state === s));
/** What a yes is about: the agent that has the work, and each open line as it was read. */
export const shownNow = (f: Facts, lines: MergeLine[]) => ({ for: f.item.ownerActor, knew: stops(lines).map((l) => l.text) });
export const sameShown = (f: Facts, lines: MergeLine[], seen: { for?: string; knew?: string[] }) => { const now = shownNow(f, lines); return seen.for === now.for && JSON.stringify(seen.knew) === JSON.stringify(now.knew); };

// ---- gathering -------------------------------------------------------------------

/** The pull requests of an assignment that this person may know about, newest first. */
export async function prsOf(ctx: Db, c: { tenant: string; login: string; now?: number }, item: Item): Promise<Pr[]> {
  const shut = await shutRepos(ctx, c), linked = await ctx.db.query("pull_requests").withIndex("by_item", (q) => q.eq("tenant", c.tenant).eq("itemId", item.itemId)).collect();
  for (const url of item.linkedPrUrls) {
    if (linked.some((p) => p.url === url)) continue;
    const p = await ctx.db.query("pull_requests").withIndex("by_url", (q) => q.eq("tenant", c.tenant).eq("url", url)).first();
    // A link alone does not make another assignment's pull request this one's.
    if (p && (!p.itemId || p.itemId === item.itemId)) linked.push(p);
  }
  return linked.filter((p) => !shut.has(p.repo)).sort((a, b) => b.openedAt - a.openedAt || b.number - a.number);
}

export async function mergeFacts(ctx: Db, c: { tenant: string; login: string; now?: number }, item: Item, asked?: string): Promise<Facts> {
  const prs = await prsOf(ctx, c, item), open = prs.filter((p) => p.state === "open");
  const pr = (asked && prs.find((p) => p.headSha === asked)) || open[0] || prs.find((p) => p.state === "merged") || prs[0];
  const [covered, project, checks, files] = await Promise.all([
    coverageFor(ctx, item), ctx.db.query("projects").withIndex("by_tenant_projectId", (q) => q.eq("tenant", c.tenant).eq("projectId", item.projectId)).first(),
    ctx.db.query("change_checks").withIndex("by_item", (q) => q.eq("tenant", c.tenant).eq("itemId", item.itemId)).collect(), filesOf(ctx, c.tenant, item.itemId),
  ]);
  const check = pr && ((await ctx.db.query("change_checks").withIndex("by_sha", (q) => q.eq("tenant", c.tenant).eq("repo", pr.repo).eq("sha", pr.headSha)).first()) ?? undefined);
  const profile = pr && (await ctx.db.query("repo_profiles").withIndex("by_repo", (q) => q.eq("tenant", c.tenant).eq("repo", pr.repo)).first());
  return {
    item, pr, asked, covered, authors: await authorsOf(ctx, item, check), rules: { ...rulesOf(project), /* One that left the project is not covered by it any more. */ repos: rulesOf(project).repos.filter((r) => project!.repos.includes(r)) }, project: project?.name ?? item.projectId,
    heads: prs.filter((p) => p.state !== "closed").map((p) => p.headSha), check, earlier: pr ? checks.filter((k) => k.repo === pr.repo && k.sha !== pr.headSha) : [], required: profile?.requiredChecks,
    files: files.filter((f) => f.editedAt !== undefined && (!pr || normalizeRepo(f.repo) === pr.repo)).map((f) => f.path),
  };
}

/** What a page and a command show about merging one assignment. Absent while there is no pull request. */
export async function mergeView(ctx: Db, c: { tenant: string; login: string; now?: number }, item: Item, asked?: string) {
  const f = await mergeFacts(ctx, c, item, asked), pr = f.pr;
  if (!pr) return undefined;
  const at = { ref: prRef(pr.url), url: pr.url, sha: pr.headSha };
  if (pr.state === "merged") {
    const known = pr.cleared?.sha === pr.headSha ? pr.cleared : undefined;
    // What stood when it was allowed, not what would be said about it today.
    return { ...at, merged: { at: pr.mergedAt ?? pr.updatedAt, by: pr.mergedBy, ...(known ? { under: known.under, allowedBy: known.allowedBy, agent: known.by } : {}) }, lines: (known?.lines ?? []) as MergeLine[], project: f.project };
  }
  if (item.state === "done" || item.state === "dropped") return undefined;
  const { verdict, lines, allowedBy } = judgeMerge(f);
  return { ...at, verdict, lines, project: f.project, ...(verdict === "person" ? { shown: shownNow(f, lines) } : {}), ...(allowedBy ? { allowedBy } : {}) };
}
export type MergeView = NonNullable<Awaited<ReturnType<typeof mergeView>>>;
