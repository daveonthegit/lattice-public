// Pure knowledge helpers: parsing Markdown pages, link resolution, search
// query handling, lint and text rendering. No Convex imports, so everything
// here is unit-testable and shared by the indexer, the HTTP layer and tests.
import {
  FENCE_END,
  FENCE_START,
  sanitizeMultiLine,
  sanitizeOneLine,
} from "./sanitize";

export const KNOWLEDGE_KINDS = [
  "decision",
  "howto",
  "fact",
  "project",
  "person",
  "repo",
] as const;
export type KnowledgeKind = (typeof KNOWLEDGE_KINDS)[number];

/** Alternative folder and front-matter names people use for the same kinds. */
const KIND_ALIASES: Record<string, KnowledgeKind> = {
  playbook: "howto",
  runbook: "howto",
  howtos: "howto",
  decisions: "decision",
  projects: "project",
  people: "person",
  repos: "repo",
};

export const MAX_DOC_BYTES = 200_000;
export const MAX_LINKS_PER_PAGE = 1000;
/** One sync must fit a Convex query's 16 MiB read budget (rows hold text twice). */
export const MAX_SYNC_BYTES = 3_000_000;
export const MAX_SYNC_PAGES = 2000;
/** Stored bytes (text, search text, links, titles) of live plus staged rows must stay under Convex's 16 MiB transaction read limit. */
export const MAX_STORED_BYTES = 12_000_000;

const utf8 = new TextEncoder();
const bytes = (x: string) => utf8.encode(x).length; // Convex stores strings as UTF-8

export function storedBytes(p: {
  body: string;
  searchText: string;
  title: string;
  path: string;
  links: { href: string }[];
  fromRefs: string[];
}): number {
  let n = bytes(p.body) + bytes(p.searchText) + bytes(p.title) + bytes(p.path) + 300;
  for (const l of p.links) n += bytes(l.href) + 40;
  for (const f of p.fromRefs) n += bytes(f) + 8;
  return n;
}
export const MAX_SEARCH_TERMS = 8;
export const MAX_RESULTS = 20;
const CANDIDATES_PER_TERM = 300;
export { CANDIDATES_PER_TERM };

export function normalizeKind(raw: string | undefined): KnowledgeKind | undefined {
  if (!raw) return undefined;
  const k = raw.trim().toLowerCase();
  if ((KNOWLEDGE_KINDS as readonly string[]).includes(k)) return k as KnowledgeKind;
  return KIND_ALIASES[k];
}

export interface InstanceConfig {
  owner: string;
  repo: string;
  dir: string; // knowledge directory inside the repo, no slashes at the ends
}

/** LATTICE_INSTANCE_REPO=owner/repo, LATTICE_KNOWLEDGE_DIR (default "knowledge"). */
export function readInstanceConfig(
  env: Record<string, string | undefined>,
): InstanceConfig | null {
  const full = env.LATTICE_INSTANCE_REPO?.trim();
  if (!full) return null;
  const m = full.match(/^([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)$/);
  if (!m) return null;
  const dir = (env.LATTICE_KNOWLEDGE_DIR?.trim() || "knowledge").replace(/^\/+|\/+$/g, "");
  if (!dir || dir.split("/").some((s) => s === ".." || s === "." || s === "")) return null;
  return { owner: m[1]!, repo: m[2]!, dir };
}

// ---------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------

/** Normalizes a posix path ("a/./b/../c" -> "a/c"); null if it escapes the root. */
export function normalizePosix(p: string): string | null {
  const out: string[] = [];
  for (const seg of p.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") {
      if (out.length === 0) return null;
      out.pop();
    } else out.push(seg);
  }
  return out.join("/");
}

/**
 * A page path relative to the knowledge dir, or an error. Accepts an optional
 * leading "knowledge/" (the configured dir).
 */
export function validatePagePath(
  raw: string,
  dir: string,
): { ok: true; path: string } | { ok: false; error: string } {
  let p = raw.trim().replace(/\\/g, "/");
  if (!p) return { ok: false, error: "path_required" };
  if (p.startsWith("/") || p.includes("//")) return { ok: false, error: "bad_path" };
  if (p.split("/").includes("..")) return { ok: false, error: "bad_path" };
  const n = normalizePosix(p);
  if (!n) return { ok: false, error: "bad_path" };
  p = n.startsWith(`${dir}/`) ? n.slice(dir.length + 1) : n;
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]*\.md$/.test(p) || p.includes("//")) {
    return { ok: false, error: "bad_path" };
  }
  if (p.split("/").some((s) => s.startsWith("."))) return { ok: false, error: "bad_path" };
  if (p.length > 160) return { ok: false, error: "bad_path" };
  return { ok: true, path: p };
}

export function kindFromPath(path: string): KnowledgeKind {
  const first = path.split("/")[0]!;
  if (path.includes("/")) {
    if (first === "decisions") return "decision";
    if (first === "runbooks" || first === "howtos") return "howto";
    if (first === "projects") return "project";
    return "fact";
  }
  if (path === "people.md") return "person";
  if (path === "repos.md") return "repo";
  return "fact";
}

// ---------------------------------------------------------------------------
// Parsing a page
// ---------------------------------------------------------------------------

export interface PageLink {
  href: string;
  line: number; // 1-based line in the file
}

export interface ParsedPage {
  path: string;
  title: string;
  kind: KnowledgeKind;
  fromRefs: string[];
  links: PageLink[];
  searchText: string;
}

function parseFrontMatter(text: string): {
  meta: Record<string, string | string[]>;
  bodyStart: number; // line index (0-based) where the body starts
} {
  const lines = text.split("\n");
  if (lines[0]?.trim() !== "---") return { meta: {}, bodyStart: 0 };
  const meta: Record<string, string | string[]> = {};
  let key: string | null = null;
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.trim() === "---") return { meta, bodyStart: i + 1 };
    const item = line.match(/^\s+-\s+(.*)$/);
    if (item && key) {
      const cur = meta[key];
      meta[key] = [...(Array.isArray(cur) ? cur : []), item[1]!.trim()];
      continue;
    }
    const kv = line.match(/^([A-Za-z_][\w-]*):\s*(.*)$/);
    if (!kv) continue;
    key = kv[1]!.toLowerCase();
    const val = kv[2]!.trim();
    if (val.startsWith("[") && val.endsWith("]")) {
      meta[key] = val
        .slice(1, -1)
        .split(",")
        .map((s) => s.trim().replace(/^["']|["']$/g, ""))
        .filter(Boolean);
    } else meta[key] = val.replace(/^["']|["']$/g, "");
  }
  return { meta: {}, bodyStart: 0 }; // unterminated front matter is just text
}

/** Lines outside fenced code, with inline code blanked, for link extraction. */
function proseLines(text: string, blankInlineCode = true): string[] {
  const out: string[] = [];
  let fence: string | null = null;
  for (const line of text.split("\n")) {
    const m = line.match(/^\s*(```+|~~~+)/);
    if (m) {
      if (fence === null) fence = m[1]![0]!;
      else if (m[1]![0] === fence) fence = null;
      out.push("");
      continue;
    }
    out.push(
      fence ? "" : blankInlineCode ? line.replace(/`[^`]*`/g, (s) => " ".repeat(s.length)) : line,
    );
  }
  return out;
}

const LINK_RE = /\[[^\]]*\]\(\s*(?:<([^>]+)>|([^)\s]+))(?:\s+"[^"]*")?\s*\)/g;

export function extractLinks(text: string): PageLink[] {
  const links: PageLink[] = [];
  proseLines(text).forEach((line, idx) => {
    for (const m of line.matchAll(LINK_RE)) {
      links.push({ href: (m[1] ?? m[2])!, line: idx + 1 });
    }
  });
  return links.slice(0, MAX_LINKS_PER_PAGE); // Convex arrays hold at most 8192 values
}

const WORD_RE = /[\p{L}\p{N}]+/gu;

/** Lowercase alphanumeric tokens: the same shape Convex's search tokenizer uses. */
export function tokenize(s: string): string[] {
  return (s.toLowerCase().match(WORD_RE) ?? []).filter(Boolean);
}

export function normalizeForSearch(s: string): string {
  return tokenize(s).join(" ");
}

export function parsePage(path: string, rawText: string): ParsedPage {
  const text = rawText.replace(/\r\n?/g, "\n");
  const { meta, bodyStart } = parseFrontMatter(text);
  const bodyLines = text.split("\n").slice(bodyStart);
  let title = typeof meta.title === "string" ? meta.title : "";
  if (!title) {
    for (const line of proseLines(bodyLines.join("\n"), false)) {
      const h = line.match(/^#\s+(.+?)\s*#*\s*$/);
      if (h) {
        title = h[1]!;
        break;
      }
    }
  }
  if (!title) title = path.split("/").pop()!.replace(/\.md$/, "");
  title = sanitizeOneLine(title.replace(/[*_`]/g, ""), 160);
  const kind =
    normalizeKind(typeof meta.kind === "string" ? meta.kind : undefined) ??
    kindFromPath(path);
  const fromRaw = meta.from;
  const fromRefs = (Array.isArray(fromRaw) ? fromRaw : fromRaw ? [fromRaw] : [])
    .map((r) => sanitizeOneLine(r, 200))
    .filter(Boolean)
    .slice(0, 20);
  return {
    path,
    title,
    kind,
    fromRefs,
    links: extractLinks(text),
    searchText: normalizeForSearch(`${title} ${path.replace(/[/.]/g, " ")} ${text}`),
  };
}

// ---------------------------------------------------------------------------
// Link resolution and lint
// ---------------------------------------------------------------------------

export type Resolved =
  | { type: "page"; path: string }
  | { type: "dir"; path: string } // directory link: ok when any page lives under it
  | { type: "outside" } // leaves knowledge/ or is an absolute/external target
  | { type: "other" } // same-page anchor, non-Markdown file we do not index
  | { type: "external" };

export function resolveLink(fromPath: string, href: string): Resolved {
  if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith("//")) return { type: "external" };
  let target = href.split("#")[0]!.split("?")[0]!;
  if (!target) return { type: "other" }; // "#anchor"
  try {
    target = decodeURIComponent(target);
  } catch {
    /* keep raw */
  }
  if (target.startsWith("/")) return { type: "outside" };
  const dirOf = fromPath.includes("/") ? fromPath.slice(0, fromPath.lastIndexOf("/")) : "";
  const joined = normalizePosix(`${dirOf}/${target}`);
  if (joined === null) return { type: "outside" };
  if (target.endsWith("/") || joined === "") return { type: "dir", path: joined };
  if (joined.endsWith(".md")) return { type: "page", path: joined };
  return { type: "other" };
}

export interface LintDoc {
  path: string;
  links: PageLink[];
}

export interface LintReport {
  pages: number;
  links: number;
  broken: { path: string; line: number; href: string }[];
  orphans: string[];
  staleIndex: { index: string; missing: string[] }[];
  outside: number;
}

function dirOf(p: string): string {
  return p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "";
}

export function lintDocs(docs: LintDoc[]): LintReport {
  const paths = new Set(docs.map((d) => d.path));
  const hasUnder = (dir: string) =>
    dir === "" || docs.some((d) => d.path.startsWith(`${dir}/`));
  const inbound = new Map<string, Set<string>>(); // target page -> linking pages
  const linkedFrom = new Map<string, Set<string>>(); // page -> resolved targets (pages)
  const broken: LintReport["broken"] = [];
  let links = 0;
  let outside = 0;

  const mark = (target: string, from: string) => {
    if (target === from) return;
    if (!inbound.has(target)) inbound.set(target, new Set());
    inbound.get(target)!.add(from);
  };

  for (const d of docs) {
    const targets = new Set<string>();
    for (const l of d.links) {
      const r = resolveLink(d.path, l.href);
      if (r.type === "external" || r.type === "other") continue;
      links++;
      if (r.type === "outside") {
        outside++;
        continue;
      }
      if (r.type === "page") {
        if (!paths.has(r.path)) {
          broken.push({ path: d.path, line: l.line, href: l.href });
          continue;
        }
        targets.add(r.path);
        mark(r.path, d.path);
      } else {
        if (!hasUnder(r.path)) {
          broken.push({ path: d.path, line: l.line, href: l.href });
          continue;
        }
        // A directory link points at that directory's index page, if any.
        const index = r.path ? `${r.path}/README.md` : "README.md";
        if (paths.has(index)) {
          targets.add(index);
          mark(index, d.path);
        }
        // ...and a folder link lists every page inside that folder.
        for (const p of paths) {
          if (p.startsWith(r.path ? `${r.path}/` : "")) {
            targets.add(p);
            mark(p, d.path);
          }
        }
      }
    }
    linkedFrom.set(d.path, targets);
  }

  const orphans = docs
    .map((d) => d.path)
    .filter((p) => p !== "README.md" && !(inbound.get(p)?.size))
    .sort();

  // Stale index: a README.md should reach every page that lives beside it
  // and every sub-directory below it (via that directory's pages or index).
  const staleIndex: LintReport["staleIndex"] = [];
  for (const d of docs) {
    if (!d.path.endsWith("README.md") || (d.path !== "README.md" && !d.path.endsWith("/README.md"))) continue;
    const dir = dirOf(d.path);
    const reach = linkedFrom.get(d.path) ?? new Set<string>();
    const missing: string[] = [];
    const subdirs = new Set<string>();
    for (const p of paths) {
      if (p === d.path) continue;
      const prefix = dir ? `${dir}/` : "";
      if (!p.startsWith(prefix)) continue;
      const rest = p.slice(prefix.length);
      if (rest.includes("/")) subdirs.add(rest.split("/")[0]!);
      else if (!reach.has(p)) missing.push(p);
    }
    for (const sd of subdirs) {
      const base = dir ? `${dir}/${sd}/` : `${sd}/`;
      if (![...reach].some((t) => t.startsWith(base))) missing.push(`${base}`);
    }
    if (missing.length) staleIndex.push({ index: d.path, missing: missing.sort() });
  }

  broken.sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line);
  return {
    pages: docs.length,
    links,
    broken,
    orphans,
    staleIndex: staleIndex.sort((a, b) => a.index.localeCompare(b.index)),
    outside,
  };
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

export interface ParsedQuery {
  terms: string[];
  kind?: KnowledgeKind;
  unknownKind?: string;
  inPrefix?: string;
}

export function parseSearchQuery(q: string): ParsedQuery {
  const out: ParsedQuery = { terms: [] };
  const words: string[] = [];
  for (const w of q.trim().split(/\s+/)) {
    const m = w.match(/^(kind|in):(.*)$/i);
    if (m && m[2]) {
      if (m[1]!.toLowerCase() === "kind") {
        const k = normalizeKind(m[2]);
        if (k) out.kind = k;
        else out.unknownKind = m[2];
      } else {
        out.inPrefix = m[2].replace(/^\/+|\/+$/g, "").replace(/^knowledge\//, "");
      }
    } else words.push(w);
  }
  const seen = new Set<string>();
  for (const t of tokenize(words.join(" "))) {
    if (!seen.has(t)) {
      seen.add(t);
      out.terms.push(t);
    }
  }
  out.terms = out.terms.slice(0, MAX_SEARCH_TERMS);
  return out;
}

export interface SearchableDoc {
  path: string;
  title: string;
  kind: string;
  searchText: string;
}

function countOccurrences(hay: string, needle: string): number {
  let n = 0;
  let i = hay.indexOf(needle);
  while (i !== -1 && n < 50) {
    n++;
    i = hay.indexOf(needle, i + needle.length);
  }
  return n;
}

/** Rank = title hits (x8) + path hits (x4) + body hits (capped). Every term must appear. */
export function scoreDoc(doc: SearchableDoc, terms: string[]): number | null {
  const title = normalizeForSearch(doc.title);
  const path = normalizeForSearch(doc.path);
  let score = 0;
  for (const t of terms) {
    const body = countOccurrences(doc.searchText, t);
    if (body === 0) return null;
    score += 8 * (title.includes(t) ? 1 : 0) + 4 * (path.includes(t) ? 1 : 0) + Math.min(body, 10);
  }
  return score;
}

export function makeSnippet(body: string, terms: string[]): string {
  const lines = body.split("\n");
  let best = "";
  for (const line of lines) {
    const low = line.toLowerCase();
    if (terms.length && terms.every((t) => low.includes(t))) {
      best = line;
      break;
    }
    if (!best && terms.some((t) => low.includes(t))) best = line;
  }
  if (!best) best = lines.find((l) => l.trim() && !l.startsWith("#")) ?? "";
  return sanitizeOneLine(best.replace(/^[#>\-*\s]+/, ""), 140);
}

// ---------------------------------------------------------------------------
// Rendering (fenced: page text is other people's text)
// ---------------------------------------------------------------------------

export interface SearchHit {
  path: string;
  title: string;
  kind: string;
  snippet: string;
}

export function renderSearchText(q: string, hits: SearchHit[], note?: string): string {
  const lines = [
    FENCE_START,
    `lattice know search "${sanitizeOneLine(q, 80)}" | ${hits.length} result${hits.length === 1 ? "" : "s"}`,
  ];
  if (note) lines.push(sanitizeOneLine(note, 120));
  for (const h of hits) {
    lines.push(`${h.path}  [${h.kind}]  ${sanitizeOneLine(h.title, 100)}`);
    if (h.snippet) lines.push(`  ${h.snippet}`);
  }
  lines.push(FENCE_END);
  if (hits.length) lines.push("more: lattice know show <path>");
  return lines.join("\n") + "\n";
}

export function renderShowText(doc: {
  path: string;
  title: string;
  kind: string;
  sha: string;
  body: string;
  fromRefs: string[];
}): string {
  const head = [
    FENCE_START,
    `knowledge/${doc.path} | ${doc.kind} | ${sanitizeOneLine(doc.title, 120)} | ${doc.sha.slice(0, 7)}`,
  ];
  if (doc.fromRefs.length) head.push(`from: ${doc.fromRefs.join(", ")}`);
  return `${head.join("\n")}\n---\n${sanitizeMultiLine(doc.body).replace(/\n+$/, "")}\n${FENCE_END}\n`;
}

export function renderLintText(r: LintReport, indexed?: { sha?: string }): string {
  const lines = [
    `lattice know lint | ${r.pages} pages, ${r.links} links | broken ${r.broken.length} | orphans ${r.orphans.length} | stale index ${r.staleIndex.length}${indexed?.sha ? ` | indexed ${indexed.sha.slice(0, 7)}` : ""}`,
  ];
  for (const b of r.broken) lines.push(`broken  ${b.path}:${b.line}  ${sanitizeOneLine(b.href, 120)}`);
  for (const o of r.orphans) lines.push(`orphan  ${o}  (no page links here)`);
  for (const s of r.staleIndex) {
    lines.push(`stale   ${s.index}  does not list: ${s.missing.slice(0, 8).join(", ")}${s.missing.length > 8 ? ` (+${s.missing.length - 8})` : ""}`);
  }
  if (!r.broken.length && !r.orphans.length && !r.staleIndex.length) lines.push("clean");
  return lines.join("\n") + "\n";
}

// ---------------------------------------------------------------------------
// New pages (know add)
// ---------------------------------------------------------------------------

export function buildNewPage(opts: {
  title?: string;
  kind?: KnowledgeKind;
  from?: string[];
  body: string;
}): string {
  const body = opts.body.replace(/\r\n?/g, "\n").replace(/\s+$/, "") + "\n";
  if (body.startsWith("---\n")) return body; // caller supplied front matter
  const fm: string[] = [];
  if (opts.title) fm.push(`title: ${sanitizeOneLine(opts.title, 160)}`);
  if (opts.kind) fm.push(`kind: ${opts.kind}`);
  const from = (opts.from ?? []).map((f) => sanitizeOneLine(f, 200)).filter(Boolean);
  if (from.length) fm.push(`from: [${from.join(", ")}]`);
  const heading = opts.title && !/^\s*#\s/.test(body) ? `# ${sanitizeOneLine(opts.title, 160)}\n\n` : "";
  return fm.length ? `---\n${fm.join("\n")}\n---\n${heading}${body}` : `${heading}${body}`;
}

/** Git blob sha-1, so an indexed copy can be compared with GitHub's tree. */
export async function gitBlobSha(bytes: Uint8Array): Promise<string> {
  const head = new TextEncoder().encode(`blob ${bytes.length}\0`);
  const all = new Uint8Array(head.length + bytes.length);
  all.set(head);
  all.set(bytes, head.length);
  const digest = await crypto.subtle.digest("SHA-1", all);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
