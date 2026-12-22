// Turning repository files into pages people and agents can read. Pure text in,
// pure text out: fetching lives in vaultSync, permissions in lib/ops/know.
import { extractLinks, normalizeForSearch, normalizePosix, parsePage, resolveLink } from "./knowledge";
import { sanitizeOneLine } from "./sanitize";
import { coverage, words } from "./similar";

export const MAX_PAGE_BYTES = 120_000;
export const MAX_PAGES_PER_REPO = 400;

export type Depth = "overview" | "detailed" | "technical";
export type Status = "verified" | "inferred" | "proposed" | "stale" | "superseded";

/** What each role usually needs first. The order is the reading order. */
export const ROLES: Record<string, { name: string; kinds: string[] }> = {
  engineer: { name: "Engineer", kinds: ["setup", "architecture", "conventions", "commands", "decision", "guide"] },
  designer: { name: "Designer", kinds: ["handbook", "conventions", "guide", "setup", "decision"] },
  product: { name: "Product", kinds: ["handbook", "architecture", "decision", "guide"] },
  operations: { name: "Operations", kinds: ["commands", "guide", "owners", "architecture", "decision"] },
};

// ---- which files are read ---------------------------------------------------

/** Never opened, whatever folder they are in. */
const SENSITIVE = /(^|\/)(\.env[^/]*|\.npmrc|\.netrc|id_[a-z0-9]+(\.pub)?|[^/]*(secret|credential|password|passwd|private[-_]?key|keystore|service[-_]?account)[^/]*|[^/]+\.(pem|key|p12|pfx|jks|kdbx|asc|crt|cer))$/i;
const SKIPPED_DIR = /(^|\/)(node_modules|vendor|third_party|dist|build|out|coverage|\.git|fixtures|__snapshots__)\//;

export function mayRead(path: string, dir?: string): boolean {
  if (SENSITIVE.test(path) || SKIPPED_DIR.test(path)) return false;
  if (dir && !path.startsWith(dir.replace(/\/*$/, "/"))) return false;
  const lower = path.toLowerCase();
  const name = lower.split("/").pop()!;
  if (/^(readme|contributing|architecture|agents|claude|conventions|development|onboarding|glossary)\.md$/.test(name)) return true;
  if (/^(docs\/|\.github\/)?codeowners$/.test(lower)) return true;
  if (lower === "package.json") return true;
  if (!/\.mdx?$/.test(name) || /^(changelog|history|license|code_of_conduct|pull_request_template)\.mdx?$/.test(name)) return false;
  return !!dir || /(^|\/)(docs?|adrs?|decisions?|knowledge|handbook|guides?|runbooks?|howtos?|architecture|lessons)\//.test(lower);
}

export function kindOf(path: string): string {
  const p = path.toLowerCase();
  const name = p.split("/").pop()!;
  if (name === "codeowners") return "owners";
  if (/(^|\/)(adrs?|decisions?)\//.test(p)) return "decision";
  if (/(^|\/)lessons\//.test(p)) return "lesson";
  if (/(^|\/)handbook\//.test(p)) return "handbook";
  if (/architecture|overview|design/.test(name)) return "architecture";
  if (/^(contributing|agents|claude|conventions|style)/.test(name)) return "conventions";
  if (/^(readme|development|setup|install|getting-started|quickstart|onboarding)/.test(name)) return "setup";
  return "guide";
}

// ---- secrets ----------------------------------------------------------------

export const HELD_LINE = "[A line was held back here: it looked like a secret.]";
const SECRET_LINES = [
  /\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}/, /\bgithub_pat_[A-Za-z0-9_]{20,}/, /\b(sk|rk|pk)[-_](live|test|proj|ant)?[-_]?[A-Za-z0-9_-]{20,}/,
  /\b(AKIA|ASIA)[A-Z0-9]{16}\b/, /\bAIza[0-9A-Za-z_-]{30,}/, /\bxox[abeoprs]-[A-Za-z0-9-]{10,}/, /\blat_[A-Za-z0-9]{20,}/,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/, /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:[^\s/@]{3,}@/i,
  /\bBearer\s+[A-Za-z0-9._~+/-]{20,}/,
];
const ASSIGNED = /\b[\w-]*(password|passwd|secret|api[-_]?key|access[-_]?key|auth[-_]?token|private[-_]?key|client[-_]?secret|token)[\w-]*["']?\s*[:=]\s*["']?([^\s"'`,;]{8,})/i;
// A name, a placeholder or a reference is not a secret value.
const HARMLESS = /^(\$|<|\{|\*|process\.|env\.|os\.|import\.|your[-_]|example|changeme|xxx|\.\.\.|true|false|null|undefined|string|required|optional)/i;

/** Replaces lines that carry a secret and says how many were replaced. */
export function holdSecrets(raw: string): { text: string; held: number } {
  let held = 0, inKey = false;
  const out: string[] = [];
  for (const line of raw.split("\n")) {
    if (inKey) { if (/-----END [A-Z ]*-----/.test(line)) inKey = false; continue; }
    if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(line)) {
      inKey = !/-----END [A-Z ]*-----/.test(line); held++; out.push(HELD_LINE); continue;
    }
    const m = ASSIGNED.exec(line);
    const value = m?.[2] ?? "";
    // Prose such as "token: rotated weekly" has no digit mixed in with letters.
    const looksReal = !!m && !HARMLESS.test(value) && /\d/.test(value) && /[A-Za-z]/.test(value);
    if (looksReal || SECRET_LINES.some((re) => re.test(line))) { held++; out.push(HELD_LINE); } else out.push(line);
  }
  return { text: out.join("\n"), held };
}

// ---- sections and depths ------------------------------------------------------

export interface Section { id: string; title: string; level: number; text: string }

export const slug = (s: string) => s.toLowerCase().replace(/[`*_]/g, "").replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "").slice(0, 60) || "section";

export function stripFront(text: string): string {
  const t = text.replace(/\r\n?/g, "\n");
  const m = /^---\n[\s\S]*?\n---[^\n]*\n?/.exec(t);
  return m ? t.slice(m[0].length) : t;
}

/** Splits on headings outside code. Text before the first heading has id "top". */
export function sectionsOf(body: string): Section[] {
  const out: Section[] = [{ id: "top", title: "", level: 1, text: "" }];
  const used = new Set(["top"]);
  let fenced = false;
  for (const line of stripFront(body).split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    const h = fenced ? null : /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (!h) { out[out.length - 1]!.text += line + "\n"; continue; }
    let id = slug(h[2]!);
    for (let n = 2; used.has(id); n++) id = `${slug(h[2]!)}-${n}`;
    used.add(id);
    out.push({ id, title: h[2]!.replace(/[*_`]/g, ""), level: h[1]!.length, text: "" });
  }
  return out.map((s) => ({ ...s, text: s.text.trim() })).filter((s) => s.id !== "top" || s.text);
}

const isProse = (p: string) => !!p.trim() && !/^\s*\**(status|date|deciders?|owners?)\**\s*:/i.test(p) && !/^\s*(```|~~~|\||[-*+]\s|\d+[.)]\s|#|>|!\[|\[!|<)/.test(p);
/** `code` keeps names of files and functions marked, for a page that is drawn. */
export function firstSentence(text: string, max = 240, code = false): string {
  const para = withoutCode(text).split(/\n\s*\n/).find(isProse);
  if (!para) return "";
  const flat = plain(para, code);
  const m = /^.{20,}?[.!?](?=\s|$)/.exec(flat);
  return sanitizeOneLine(m ? m[0] : flat, max);
}
export const plain = (md: string, code = false) => sanitizeOneLine(
  md.replace(/!\[[^\]]*\]\([^)]*\)/g, "").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(code ? /(`[^`]*`)|[*_]/g : /[*_`]/g, code ? "$1" : "").replace(/^\s*[>#-]+\s*/gm, ""),
);
function withoutCode(text: string): string {
  let fenced = false;
  return text.split("\n").filter((l) => { if (/^\s*(```|~~~)/.test(l)) { fenced = !fenced; return false; } return !fenced; }).join("\n");
}

export function leadOf(body: string): string {
  for (const s of sectionsOf(body)) { const f = firstSentence(s.text); if (f) return f; }
  return "";
}

/** The same page cut to how much someone wants to read now. */
export function atDepth(p: { lead: string; body: string; detail?: string; article: boolean }, depth: Depth): string {
  if (p.article) return depth === "overview" ? p.lead : depth === "detailed" ? p.detail || p.body : p.body;
  if (depth === "technical") return stripFront(p.body);
  const parts = sectionsOf(p.body).filter((s) => s.level <= (depth === "overview" ? 2 : 6)).map((s) => {
    // A diagram is part of the explanation, not code to skip.
    const text = depth === "overview" ? firstSentence(s.text, 240, true) : foldCode(s.text);
    return s.title ? (s.level === 1 ? `# ${s.title}` : `${"#".repeat(s.level)} ${s.title}`) + (text ? `\n\n${text}` : "") : text;
  });
  return parts.join("\n\n");
}
function foldCode(text: string): string {
  return text.replace(/^[ \t]*(```|~~~)(\S*)[^\n]*\n([\s\S]*?)^[ \t]*\1[ \t]*$/gm, (all, _f, lang: string, code: string) => {
    const lines = code.trimEnd().split("\n");
    return lang === "mermaid" || lines.length <= 6 ? all : `*${lines.length} lines of ${lang || "code"}: see Technical.*`;
  });
}

export const minutesOf = (text: string) => Math.max(1, Math.round((text.match(/\S+/g)?.length ?? 0) / 220));

// ---- a page from a file -------------------------------------------------------

export interface Draft {
  pageId: string; path: string; title: string; kind: string; lead: string; body: string; searchText: string; minutes: number;
  held: number; status: Status; why?: string; codePaths: string[]; replacedBy?: string; roles: string[]; facts: Fact[]; names: string[];
}

/** Paths in backticks or links that exist in the repository: the code a page describes. */
export function codeRefs(path: string, body: string, tree: ReadonlySet<string>): string[] {
  const folder = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
  const found = new Set<string>();
  const add = (raw: string) => {
    const p = raw.replace(/^\.\//, "").replace(/[#?:].*$/, "").replace(/\/\*+$/, "/");
    if (!p || /\.mdx?$/i.test(p) || p === "package.json") return;
    if (tree.has(p) || tree.has(p.replace(/\/$/, ""))) found.add(p.replace(/\/$/, ""));
  };
  for (const m of body.matchAll(/`([\w@.-]+(?:\/[\w@.*-]+)+\/?)`/g)) add(m[1]!);
  for (const l of extractLinks(body)) {
    if (/^[a-z][a-z0-9+.-]*:|^#|^\//i.test(l.href)) continue;
    const joined = normalizePosix(`${folder}/${l.href.split("#")[0]}`);
    if (joined) add(joined);
  }
  return [...found].slice(0, 40);
}

export function pageFrom(repo: string, path: string, raw: string, tree: ReadonlySet<string>): Draft {
  const { text, held } = holdSecrets(raw.replace(/\r\n?/g, "\n"));
  const kind = kindOf(path);
  const owners = kind === "owners";
  const body = owners ? ownersBody(text) : text;
  const parsed = parsePage(path, body);
  const title = owners ? `Who looks after ${repo}` : /^readme$/i.test(parsed.title) ? repo : parsed.title;
  const meta = (key: string) => new RegExp(`^(?:[-*]\\s*)?(?:\\*\\*)?${key}(?:\\*\\*)?:(?:\\*\\*)?\\s*(.+)$`, "im").exec(body.slice(0, 2000))?.[1]?.trim();
  const statusLine = meta("status") ?? /^##\s+Status\s*\n+(.+)$/im.exec(body)?.[1] ?? "";
  const link = /\(([^)]+\.md)\)/i.exec(statusLine)?.[1], number = /\b(?:adr[- ]?)?(\d{3,4}[\w-]*(?:\.md)?)/i.exec(statusLine)?.[1];
  let status: Status = "verified", why: string | undefined, replacedBy: string | undefined;
  if (/supersed|replaced|deprecated/i.test(statusLine)) {
    status = "superseded"; why = plain(statusLine);
    if (link) { const r = resolveLink(path, link); if (r.type === "page") replacedBy = r.path; } else replacedBy = number;
  } else if (/proposed|draft|rfc/i.test(statusLine)) { status = "proposed"; why = plain(statusLine); }
  const roles = (meta("for") ?? "").toLowerCase().split(/[,\s]+/).filter((r) => r in ROLES);
  return {
    pageId: `${repo}:${path}`, path, title, kind, lead: leadOf(body), body, searchText: normalizeForSearch(`${title} ${title} ${body}`).slice(0, 200_000),
    minutes: minutesOf(withoutCode(body)), held, status, why, replacedBy, roles, codePaths: codeRefs(path, body, tree), facts: factsOf(path, body), names: namesIn(body),
  };
}

function ownersBody(text: string): string {
  const rows = text.split("\n").map((l) => l.replace(/#.*$/, "").trim()).filter(Boolean).map((l) => l.split(/\s+/));
  return ["These people review changes to each part.", "", "| Part | Who |", "| --- | --- |", ...rows.map(([p, ...who]) => `| ${p === "*" ? "Everything else" : `\`${p}\``} | ${who.join(", ") || "Nobody"} |`)].join("\n");
}

/** Commands and versions, worked out from package.json rather than written by anyone. */
export function commandsPage(repo: string, raw: string): Draft | null {
  let pkg: any;
  try { pkg = JSON.parse(raw); } catch { return null; }
  const scripts = Object.entries((pkg?.scripts ?? {}) as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === "string");
  if (!scripts.length) return null;
  const run = typeof pkg.packageManager === "string" ? pkg.packageManager.split("@")[0] : "npm";
  const { text, held } = holdSecrets([
    `Commands you can run in ${repo}, read from \`package.json\`.`, "",
    ...(pkg.engines?.node ? [`Needs Node ${pkg.engines.node}.`, ""] : []),
    "| Command | Runs |", "| --- | --- |",
    ...scripts.slice(0, 80).map(([k, v]) => `| \`${run} run ${k}\` | \`${v.replace(/\|/g, "\\|").slice(0, 200)}\` |`),
  ].join("\n"));
  const title = `Commands in ${repo}`;
  return {
    pageId: `${repo}:package.json`, path: "package.json", title, kind: "commands", lead: `${scripts.length} commands, run with ${run}.`, body: text,
    searchText: normalizeForSearch(`${title} ${text}`), minutes: 1, held, status: "inferred", why: "Worked out from package.json.", codePaths: [], roles: [], facts: factsOf("package.json", raw),
    names: Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).map((d) => d.split("/").pop()!.toLowerCase()).slice(0, 200),
  };
}

export function areasOf(files: Iterable<string>): Array<{ path: string; files: number }> {
  const count = new Map<string, number>();
  for (const f of files) {
    if (SKIPPED_DIR.test(f)) continue;
    const parts = f.split("/");
    if (parts.length < 2 || parts[0]!.startsWith(".")) continue;
    const deep = /^(src|packages|apps|services|lib|crates|cmd|internal)$/.test(parts[0]!) && parts.length > 2;
    const area = deep ? `${parts[0]}/${parts[1]}` : parts[0]!;
    count.set(area, (count.get(area) ?? 0) + 1);
  }
  return [...count].map(([path, files]) => ({ path, files })).sort((a, b) => b.files - a.files).slice(0, 14);
}

export interface Fact { key: string; value: string; sure: boolean }
/** Versions and tools a page names. package.json is what the code really needs. */
export function factsOf(path: string, text: string): Fact[] {
  if (path === "package.json") {
    try {
      const pkg = JSON.parse(text) as { engines?: { node?: string }; packageManager?: string };
      return [
        ...(pkg.engines?.node ? [{ key: "Node", value: pkg.engines.node, sure: true }] : []),
        ...(pkg.packageManager ? [{ key: "Package manager", value: pkg.packageManager.split("@")[0]!, sure: true }] : []),
      ];
    } catch { return []; }
  }
  const node = /\bNode(?:\.js)?\s+(?:version\s+)?v?(\d{2})\b/i.exec(text)?.[1];
  const tool = /^\s*(?:\$\s*)?(npm|yarn|pnpm|bun)\s+(?:install|i|ci)\b/m.exec(text)?.[1] ?? /`(npm|yarn|pnpm|bun)\s+(?:install|i|ci)`/.exec(text)?.[1];
  return [...(node ? [{ key: "Node", value: node, sure: false }] : []), ...(tool ? [{ key: "Package manager", value: tool, sure: false }] : [])];
}

type Facts = { pageId: string; path: string; facts?: Fact[] };
/** Pages that say something the repository's own package.json contradicts. */
export function conflictsAmong(pages: Facts[]): Array<{ a: string; b: string; why: string }> {
  const source = pages.find((p) => p.path === "package.json");
  return (source?.facts ?? []).filter((f) => f.sure).flatMap((need) => pages.flatMap((p) => {
    const said = p === source ? undefined : p.facts?.find((f) => f.key === need.key)?.value;
    if (!said || !source) return [];
    if (need.key === "Node") {
      const major = /(\d+)/.exec(need.value)?.[1];
      if (!major || said === major || (/>/.test(need.value) && Number(said) > Number(major))) return [];
      return [{ a: p.pageId, b: source.pageId, why: `This page says Node ${said}. package.json needs ${need.value}.` }];
    }
    return said === need.value ? [] : [{ a: p.pageId, b: source.pageId, why: `This page uses ${said}. package.json asks for ${need.value}.` }];
  }));
}

/** Hyphenated or owner/name words: candidates for other repositories. */
export function namesIn(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.toLowerCase().matchAll(/(?:\b[a-z0-9_.-]+\/)?\b([a-z0-9]+(?:-[a-z0-9]+)+)\b/g)) out.add(m[1]!);
  for (const m of text.toLowerCase().matchAll(/github\.com\/[a-z0-9-]+\/([a-z0-9._-]+)/g)) out.add(m[1]!.replace(/\.git$/, ""));
  return [...out].slice(0, 80);
}

interface Restated { status: Status; why?: string }
/** What a reader should be told now: replaced, flagged, out of date, or as its source says. */
export function restate(p: { status: Status; why?: string; base?: { status: Status; why?: string }; flagged?: string; checkedAt?: number; codePaths: Array<{ path: string; sha?: string; now?: string }>; cites: Array<{ pageId: string; sha: string }> }, current: (pageId: string) => { sha: string; title: string } | null): Restated {
  const base = p.base ?? { status: p.status, why: p.why };
  if (base.status === "superseded") return base;
  if (p.flagged) return { status: "stale", why: p.flagged };
  const moved = p.codePaths.filter((c) => c.sha && c.now !== undefined && c.sha !== c.now).map((c) => c.path);
  if (moved.length) return { status: "stale", why: `${moved.slice(0, 2).join(" and ")} changed after this was written.` };
  for (const c of p.cites) {
    const now = current(c.pageId);
    if (!now) return { status: "stale", why: "One of its sources is gone." };
    if (now.sha !== c.sha) return { status: "stale", why: `“${now.title}” changed after this was written.` };
  }
  return p.checkedAt ? { status: "verified" } : base;
}

// ---- answering from pages --------------------------------------------------------

export interface Passage { pageId: string; section: string; title: string; text: string; score: number }

const REASON = /\b(because|so that|on purpose|instead of|the reason|we chose|we decided|otherwise)\b/i;
/** The passages that best cover a question's words. Quoted, never rephrased. */
export function passagesFor(question: string, pages: Array<{ pageId: string; title: string; body: string }>, near?: string): Passage[] {
  const want = words(question), why = /\bwhy\b/i.test(question);
  for (const w of ["what", "why", "how", "who", "doe", "can", "should", "we", "you", "me", "my", "our", "there"]) want.delete(w);
  if (!want.size) return [];
  const out: Passage[] = [];
  for (const p of pages) {
    const titleWords = words(p.title);
    for (const s of sectionsOf(p.body)) {
      // Each point of a list stands by itself: run together they would answer nothing.
      // A short command belongs to the words above it.
      const joined = s.text.replace(/(?:^|\n\s*\n)```(?:sh|bash|shell|console)\n((?:.+\n){1,3})```/g, (_all, code: string) => ` ${code.trim().split("\n").join(", ")}`);
      const rows = joined.replace(/^\|.*\n\|[\s:|-]+\n((?:\|.*(?:\n|$))+)/gm, (_all, body: string) => body.trim().split("\n").map((r) => `\n${r.split("|").map((x) => x.trim()).filter(Boolean).join(": ")}\n`).join("\n"));
      const paras = rows.split(/\n\s*\n|\n(?=\s*(?:[-*+]|\d+[.)])\s)/).filter((x) => x.trim() && !/^\s*(```|~~~)/.test(x));
      for (const para of paras) {
        const text = plain(para);
        if (text.length < 20 || text.includes(HELD_LINE)) continue;
        const own = words(s.title === p.title ? text : `${text} ${s.title}`);
        let hit = coverage(want, own);
        if (hit === 0) continue;
        // “Run the sync service”: the page is about the service, this part is about running it.
        const beyond = new Set([...want].filter((w) => !titleWords.has(w)));
        if (beyond.size && coverage(beyond, own) > 0) hit = Math.max(hit, coverage(want, new Set([...own, ...titleWords])));
        const score = hit + coverage(want, titleWords) * 0.25 + coverage(want, words(s.title)) * 0.25 + (p.pageId === near ? 0.15 : 0) + (why && REASON.test(text) ? 0.4 : 0);
        if (hit >= 0.4 || (p.pageId === near && hit >= 0.25)) out.push({ pageId: p.pageId, section: s.id, title: s.title || p.title, text: sanitizeOneLine(text, 420), score });
      }
    }
  }
  const seen = new Set<string>(), best: Passage[] = [];
  for (const x of out.sort((a, b) => b.score - a.score)) {
    const keys = [`${x.pageId}#${x.section}`, x.text];
    if (!keys.some((k) => seen.has(k))) best.push(x);
    for (const k of keys) seen.add(k);
  }
  return best.slice(0, 4);
}
