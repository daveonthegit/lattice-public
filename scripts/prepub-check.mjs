#!/usr/bin/env node
// Repeatable pre-publication privacy and safety scanner for Lattice public source.
// Scans outgoing files, git commits/refs/remotes, PR descriptions, and visual asset
// metadata for secrets, private hosts, tenant identifiers, personal data, internal
// paths, internal links, AI attribution, and unintended build/media artifacts.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { inflateSync } from "node:zlib";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = path.resolve(HERE, "..");

const ALLOWED_EXACT_HOSTS = new Set([
  "localhost",
  "127.0.0.1",
  "example.com",
  "example.org",
  "example.net",
  "github.com",
  "api.github.com",
  "raw.githubusercontent.com",
  "docs.convex.dev",
  "convex.dev",
  "creativecommons.org",
  "www.w3.org",
  "json-schema.org",
  "www.figma.com",
  "registry.npmjs.org",
  "developers.cloudflare.com",
  "cloudflare.com",
  "x.io",
  "x.convex.site",
  "happy-otter-123.convex.cloud",
  "happy-otter-123.convex.site",
  "dev-other-123.convex.cloud",
  "lattice-proxy-staging.example.workers.dev",
]);

const ALLOWED_HOST_SUFFIXES = [
  ".example",
  ".example.com",
  ".example.org",
  ".example.net",
];

// Synthetic and canonical public GitHub owners/repos allowed in public source.
const ALLOWED_GITHUB_OWNERS = new Set([
  "acme",
  "acme-corp",
  "example",
  "example-org",
  "beta-org",
  "beta-labs",
  "gamma-org",
  "other-user",
  "a",
  "jetbrains",
  "uswds",
]);

const ALLOWED_GITHUB_EXACT_REPOS = new Set([
  "daveonthegit/lattice-public",
]);

const GITHUB_SYSTEM_FIRST_SEGMENTS = new Set([
  "login",
  "settings",
  "app",
  "apps",
  "app-manifests",
  "user",
  "orgs",
  "repos",
  "marketplace",
  "features",
  "topics",
  "sponsors",
]);

const ALLOWED_EMAIL_DOMAINS = new Set([
  "example.com",
  "example.org",
  "example.net",
  "acme.example",
  "users.noreply.github.com",
]);

const ALLOWED_EXACT_EMAILS = new Set([
  "git@github.com",
  "git@host.example",
  "noreply@github.com",
]);

const FORBIDDEN_FILE_PATTERNS = [
  { re: /(?:^|\/)\.env(?:\.(?!example$).+)?$/i, reason: "environment file must not be published" },
  { re: /\.(?:pem|key|p12|pfx|jks|keystore)$/i, reason: "key/certificate artifact must not be published" },
  { re: /\.(?:sqlite|sqlite3|db|log)$/i, reason: "local database or log file must not be published" },
  { re: /\.SOURCE$/, reason: "private fixture provenance file must not be published" },
  { re: /(?:^|\/)(?:web\/dist|dist|\.convex)\//, reason: "build or local state artifact must not be published" },
  { re: /\.(?:png|jpe?g|webp|gif|bmp|pdf)$/i, reason: "binary visual/document artifact must not be committed to source tree" },
];

// Files that intentionally contain third-party package registry URLs or legal text.
function isThirdPartyNoticeOrLockfile(relPath) {
  return relPath === "package-lock.json" || relPath.startsWith("licenses/");
}

function isDetectorSourceFile(relPath) {
  return (
    relPath === "deploy/cloudflare-worker/verify-web-build.mjs" ||
    relPath === "scripts/prepub-check.mjs"
  );
}

/**
 * Parse a newline-delimited local private blocklist file (never committed to public).
 * Blank lines and `#` comments are ignored. Lines starting with `re:` are compiled
 * as case-insensitive regular expressions; other lines match case-insensitively as
 * literal tokens (with word boundaries when the term starts/ends with word chars).
 */
export function parseBlocklist(text) {
  const entries = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    if (line.startsWith("re:")) {
      const expr = line.slice(3).trim();
      if (expr) entries.push({ label: line, re: new RegExp(expr, "i") });
    } else {
      const escaped = line.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const prefix = /^\w/.test(line) ? "(?<![A-Za-z0-9])" : "";
      const suffix = /\w$/.test(line) ? "(?![A-Za-z0-9])" : "";
      entries.push({ label: line, re: new RegExp(`${prefix}${escaped}${suffix}`, "i") });
    }
  }
  return entries;
}

export function loadBlocklist(repoRoot = DEFAULT_ROOT, explicitPath) {
  const candidates = [
    explicitPath,
    process.env.LATTICE_PREPUB_BLOCKLIST,
    path.join(repoRoot, ".git", "lattice-prepub-blocklist.txt"),
  ].filter(Boolean);
  for (const p of candidates) {
    if (fs.existsSync(p) && fs.statSync(p).isFile()) {
      return { path: p, entries: parseBlocklist(fs.readFileSync(p, "utf8")) };
    }
  }
  return { path: null, entries: [] };
}

function isPlaceholderHost(host) {
  return (
    host.includes("<") ||
    host.includes(">") ||
    host.includes("${") ||
    host === "$" ||
    host === "h" ||
    host === "*.convex.cloud" ||
    host === "*.convex.site"
  );
}

function isPrivateIp(host) {
  const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

function isAllowedHost(rawHost) {
  const host = rawHost
    .toLowerCase()
    .replace(/:\d+$/, "")
    .replace(/:\$[A-Za-z0-9_{}]*$/, "")
    .replace(/[.,;)\]}'"$]+$/, "");
  if (!host || isPlaceholderHost(host)) return true;
  if (ALLOWED_EXACT_HOSTS.has(host)) return true;
  if (ALLOWED_HOST_SUFFIXES.some((s) => host.endsWith(s))) return true;
  return false;
}

function isSyntheticRepeatedToken(body) {
  if (/^(.)\1{15,}$/.test(body)) return true;
  if (/^(?:test|demo|synthetic|example|placeholder|fake|dummy)[-_]/i.test(body)) return true;
  return false;
}

function checkGitHubRepoRef(owner, repo) {
  const cleanOwner = owner.toLowerCase();
  const cleanRepo = repo.toLowerCase().replace(/\.git$/, "");
  if (!cleanOwner || !cleanRepo) return null;
  if (cleanOwner.includes("<") || cleanRepo.includes("<")) return null;
  if (GITHUB_SYSTEM_FIRST_SEGMENTS.has(cleanOwner)) return null;
  if (ALLOWED_GITHUB_OWNERS.has(cleanOwner)) return null;
  if (ALLOWED_GITHUB_EXACT_REPOS.has(`${cleanOwner}/${cleanRepo}`)) return null;
  return `${owner}/${repo.replace(/\.git$/, "")}`;
}

/**
 * Scan text content for privacy, secret, host, tenant, path, link, and attribution issues.
 */
export function scanText(text, source, options = {}) {
  const findings = [];
  const blocklist = options.blocklist ?? [];
  const isLockOrLicense = isThirdPartyNoticeOrLockfile(source);
  const isDetector = isDetectorSourceFile(source);
  const lines = text.split(/\r?\n/);

  const add = (category, line, message) => {
    findings.push({ category, source, line, message });
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const ln = i + 1;

    // 1. Secrets & credentials
    if (
      !isDetector &&
      /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/.test(line) &&
      !/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----(?:\\n|\s)*\$\{/.test(line)
    ) {
      add("secrets", ln, "PEM private key header detected");
    }
    if (/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/.test(line) || /\bgithub_pat_[A-Za-z0-9_]{20,}\b/.test(line)) {
      add("secrets", ln, "GitHub personal/app token pattern detected");
    }
    if (/\bAKIA[0-9A-Z]{16}\b/.test(line)) {
      add("secrets", ln, "AWS access key ID pattern detected");
    }
    if (/\bxox[baprs]-[A-Za-z0-9-]{10,}\b/.test(line)) {
      add("secrets", ln, "Slack token pattern detected");
    }
    if (!isDetector && /\bwhsec_[A-Za-z0-9]{8,}\b/.test(line)) {
      add("secrets", ln, "Webhook secret token pattern detected");
    }
    if (/\b(?:prod|dev):[a-z]+-[a-z]+-\d+\|[A-Za-z0-9+/=]{16,}/.test(line)) {
      add("secrets", ln, "Convex deploy key detected");
    }
    for (const m of line.matchAll(/\b(lat|lws)_([A-Za-z0-9_-]{24,})\b/g)) {
      if (!isSyntheticRepeatedToken(m[2])) {
        add("secrets", ln, `High-entropy Lattice ${m[1]}_ credential detected`);
      }
    }
    if (/\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/.test(line)) {
      add("secrets", ln, "JWT token detected");
    }

    // 2. Internal machine paths
    if (/(?:^|[\s"'`(,=])\/(?:Users|home)\/[A-Za-z0-9._-]+\//.test(line)) {
      add("internal-path", ln, "Machine-specific user home path detected");
    }
    if (/[A-Za-z]:\\Users\\[A-Za-z0-9._-]+\\/.test(line)) {
      add("internal-path", ln, "Windows user home path detected");
    }
    if (!isDetector && /(?:^|[\s"'`(,=])[^"'\s]*\/(?:\.ssh|\.aws|\.gnupg|var\/folders)\//.test(line)) {
      add("internal-path", ln, "Local system or credential directory path detected");
    }
    if (/file:\/\/\/(?:Users|home)\//i.test(line)) {
      add("internal-path", ln, "Local file:// home URI detected");
    }

    // 3. AI attribution markers (internal tool/wrapper names belong in operator blocklists)
    if (
      !isDetector &&
      (/(?:^|\s)Co-Authored-By:\s*[^\n]*(?:Claude|Anthropic|OpenAI|Gemini|Cursor|Copilot|Codex)/i.test(line) ||
        /Generated\s+(?:with|by)\s+(?:Claude|Anthropic|OpenAI|Gemini|Cursor|Copilot|Codex)/i.test(line))
    ) {
      add("internal-link", ln, "AI attribution marker detected");
    }

    // 4. Private hosts & non-allowlisted URLs
    if (!isLockOrLicense) {
      for (const m of line.matchAll(/\b(?:https?|wss?):\/\/([^\s/"'`()[\]]+)/gi)) {
        const host = m[1]
          .replace(/:\d+$/, "")
          .replace(/:\$[A-Za-z0-9_{}]*$/, "")
          .replace(/[.,;:'"$]+$/, "");
        if (isPrivateIp(host)) {
          add("private-host", ln, `Private/Tailscale IP host '${host}' detected`);
        } else if (/\.(?:ts\.net|tailscale\.net|internal|local|corp|lan|home\.arpa)$/i.test(host)) {
          add("private-host", ln, `Internal/private network hostname '${host}' detected`);
        } else if (!isAllowedHost(host)) {
          add("private-host", ln, `Non-allowlisted URL host '${host}' detected`);
        }
      }
      // Bare Convex/Workers deployment hostnames outside URLs
      for (const m of line.matchAll(/\b([a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:convex\.cloud|convex\.site|workers\.dev))\b/gi)) {
        const host = m[1].toLowerCase();
        if (!isAllowedHost(host)) {
          add("private-host", ln, `Non-placeholder deployment host '${host}' detected`);
        }
      }
      // Bare Tailscale / internal hosts
      for (const m of line.matchAll(/\b([a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:ts\.net|tailscale\.net|internal))(?![A-Za-z0-9.-])/gi)) {
        if (!isDetector) {
          add("private-host", ln, `Internal network host '${m[1]}' detected`);
        }
      }
    }

    // 5. Non-allowlisted GitHub owner/repo references (tenant identifiers / private repos)
    if (!isLockOrLicense) {
      for (const m of line.matchAll(
        /(?:https?:\/\/(?:github\.com|raw\.githubusercontent\.com)\/|https?:\/\/api\.github\.com\/repos\/|git@github\.com:)([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)/g,
      )) {
        const disallowed = checkGitHubRepoRef(m[1], m[2]);
        if (disallowed) {
          add("tenant-id", ln, `Non-allowlisted GitHub repository reference '${disallowed}' detected`);
        }
      }
      for (const m of line.matchAll(/https?:\/\/api\.github\.com\/orgs\/([A-Za-z0-9_.-]+)/g)) {
        const org = m[1].toLowerCase();
        if (!org.includes("<") && !ALLOWED_GITHUB_OWNERS.has(org)) {
          add("tenant-id", ln, `Non-allowlisted GitHub org reference '${m[1]}' detected`);
        }
      }
    }

    // 6. Personal data (emails, SSN-like identifiers)
    if (!isLockOrLicense) {
      for (const m of line.matchAll(/\b([A-Za-z0-9._%+-]+@([A-Za-z0-9.-]+\.[A-Za-z]{2,}))\b/g)) {
        const email = m[1].toLowerCase();
        const domain = m[2].toLowerCase();
        if (ALLOWED_EXACT_EMAILS.has(email)) continue;
        if (ALLOWED_EMAIL_DOMAINS.has(domain)) continue;
        if (domain.endsWith(".example") || domain.endsWith(".example.com")) continue;
        // Skip scoped npm packages or decorators (e.g., foo@1.2.3 already excluded by TLD)
        add("personal-data", ln, `Personal or non-synthetic email '${m[1]}' detected`);
      }
      if (!isDetector && /\b\d{3}-\d{2}-\d{4}\b/.test(line)) {
        add("personal-data", ln, "SSN-like identifier pattern detected");
      }
    }

    // 7. Operator-provided local private blocklist (tenant identifiers, handles, internal codenames)
    for (const entry of blocklist) {
      if (entry.re.test(line)) {
        add("tenant-id", ln, `Blocklisted private identifier matched (${entry.label})`);
      }
    }
  }

  return findings;
}

/**
 * Extract readable metadata strings from PNG chunks (tEXt, iTXt, zTXt) or other binary assets.
 */
export function extractAssetMetadataText(buf, filename) {
  const texts = [];
  const ext = path.extname(filename).toLowerCase();
  if (ext === ".png" && buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
    let off = 8;
    while (off + 12 <= buf.length) {
      const len = buf.readUInt32BE(off);
      const type = buf.subarray(off + 4, off + 8).toString("ascii");
      const dataStart = off + 8;
      const dataEnd = dataStart + len;
      if (dataEnd + 4 > buf.length) break;
      const chunk = buf.subarray(dataStart, dataEnd);
      if (type === "tEXt" || type === "iTXt") {
        texts.push(chunk.toString("utf8").replace(/\0+/g, ": "));
      } else if (type === "zTXt") {
        const nul = chunk.indexOf(0);
        if (nul >= 0 && nul + 2 < chunk.length) {
          const key = chunk.subarray(0, nul).toString("latin1");
          try {
            const val = inflateSync(chunk.subarray(nul + 2)).toString("utf8");
            texts.push(`${key}: ${val}`);
          } catch {
            // ignore malformed compressed text chunk
          }
        }
      }
      off = dataEnd + 4;
    }
    return texts.join("\n");
  }
  // Fallback for JPEG/WebP/PDF: extract printable ASCII metadata runs (>= 6 chars)
  const ascii = buf.toString("latin1").match(/[\x20-\x7e]{6,}/g) ?? [];
  return ascii.join("\n");
}

export function scanAssetDirectory(dirPath, options = {}) {
  const findings = [];
  if (!fs.existsSync(dirPath)) return findings;
  const walk = (cur) => {
    for (const ent of fs.readdirSync(cur, { withFileTypes: true })) {
      const full = path.join(cur, ent.name);
      const rel = path.relative(dirPath, full).split(path.sep).join("/");
      if (ent.isDirectory()) {
        walk(full);
        continue;
      }
      findings.push(...scanText(rel, `asset-name:${rel}`, options));
      const buf = fs.readFileSync(full);
      const meta = extractAssetMetadataText(buf, ent.name);
      if (meta) {
        findings.push(...scanText(meta, `asset-meta:${rel}`, options));
      }
    }
  };
  walk(dirPath);
  return findings;
}

function listOutgoingFiles(repoRoot) {
  const insideGit = fs.existsSync(path.join(repoRoot, ".git"));
  if (insideGit) {
    try {
      const out = execFileSync("git", ["-C", repoRoot, "ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
        encoding: "utf8",
      });
      return out
        .split("\0")
        .filter(Boolean)
        .filter((rel) => fs.existsSync(path.join(repoRoot, rel)) && fs.statSync(path.join(repoRoot, rel)).isFile());
    } catch {
      // Fall through to filesystem walk when not a git repo (e.g., synthetic temp fixture dirs)
    }
  }
  const files = [];
  const walk = (cur) => {
    for (const ent of fs.readdirSync(cur, { withFileTypes: true })) {
      if (ent.name === ".git" || ent.name === "node_modules") continue;
      const full = path.join(cur, ent.name);
      if (ent.isDirectory()) walk(full);
      else if (ent.isFile()) files.push(path.relative(repoRoot, full).split(path.sep).join("/"));
    }
  };
  walk(repoRoot);
  return files.sort();
}

function isBinaryBuffer(buf) {
  const sample = buf.subarray(0, Math.min(buf.length, 4096));
  return sample.includes(0);
}

/**
 * Scan all outgoing files in a directory or git worktree.
 */
export function scanTree(repoRoot, options = {}) {
  const findings = [];
  const files = listOutgoingFiles(repoRoot);
  for (const rel of files) {
    for (const rule of FORBIDDEN_FILE_PATTERNS) {
      if (rule.re.test(rel)) {
        findings.push({ category: "artifact", source: rel, line: 0, message: rule.reason });
      }
    }
    findings.push(...scanText(rel, `path:${rel}`, options));
    const buf = fs.readFileSync(path.join(repoRoot, rel));
    if (isBinaryBuffer(buf)) {
      const meta = extractAssetMetadataText(buf, rel);
      if (meta && !rel.endsWith(".woff2")) {
        findings.push(...scanText(meta, `binary-meta:${rel}`, options));
      }
      continue;
    }
    findings.push(...scanText(buf.toString("utf8"), rel, options));
  }
  return { filesScanned: files.length, findings };
}

/**
 * Scan git remotes, refs, commit metadata, commit diff added lines, and touched history paths.
 */
export function scanGitMetadata(repoRoot, options = {}) {
  const findings = [];
  const git = (...args) =>
    execFileSync("git", ["-C", repoRoot, ...args], {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    }).trim();

  // Remotes
  const remotes = git("remote", "-v");
  if (remotes) {
    findings.push(...scanText(remotes, "git:remotes", options));
  }

  // Refs
  const refs = git("for-each-ref", "--format=%(refname)");
  if (refs) {
    findings.push(...scanText(refs, "git:refs", options));
  }

  // Commits
  const allCommits = options.allCommits ?? false;
  let range = "HEAD";
  if (!allCommits) {
    const base = options.baseRef ?? "origin/main";
    try {
      git("rev-parse", "--verify", base);
      range = `${base}..HEAD`;
    } catch {
      range = "HEAD";
    }
  }
  const log = git(
    "log",
    range,
    "--format=COMMIT %H%nAuthor: %an <%ae>%nCommitter: %cn <%ce>%n%B%n---END---",
  );
  if (log) {
    findings.push(...scanText(log, `git:commits(${range})`, options));
  }

  // History touched paths (catches forbidden artifacts added in an earlier commit and later deleted)
  const nameLog = git("log", "--name-only", "--format=COMMIT %H", range);
  if (nameLog) {
    let commit = "";
    for (const raw of nameLog.split(/\r?\n/)) {
      if (raw.startsWith("COMMIT ")) {
        commit = raw.slice(7).trim().slice(0, 7);
        continue;
      }
      const rel = raw.trim();
      if (!rel) continue;
      for (const rule of FORBIDDEN_FILE_PATTERNS) {
        if (rule.re.test(rel)) {
          findings.push({
            category: "artifact",
            source: `git:path(${commit}:${rel})`,
            line: 0,
            message: rule.reason,
          });
        }
      }
      findings.push(...scanText(rel, `git:path(${commit}:${rel})`, options));
    }
  }

  // History diff added lines (catches secrets/leaks introduced in an earlier commit and later removed)
  const diffLog = git("log", "-p", "--no-color", "--format=COMMIT %H", range);
  if (diffLog) {
    let commit = "";
    let currentFile = null;
    let added = [];
    const flush = () => {
      if (!currentFile || added.length === 0) return;
      const chunkFindings = scanText(added.join("\n"), currentFile, options);
      for (const f of chunkFindings) {
        findings.push({
          ...f,
          source: `git:diff(${commit}:${currentFile})`,
        });
      }
      added = [];
    };
    for (const line of diffLog.split(/\r?\n/)) {
      if (line.startsWith("COMMIT ")) {
        flush();
        commit = line.slice(7).trim().slice(0, 7);
        currentFile = null;
      } else if (line.startsWith("diff --git ")) {
        flush();
        const m = line.match(/^diff --git a\/.+ b\/(.+)$/);
        currentFile = m ? m[1] : null;
      } else if (line.startsWith("+++ b/")) {
        currentFile = line.slice(6);
      } else if (line.startsWith("+++ ")) {
        // e.g. +++ /dev/null on file deletion
      } else if (line.startsWith("+")) {
        added.push(line.slice(1));
      }
    }
    flush();
  }

  return { range, findings };
}

/**
 * Run the full pre-publication check across tree, optional git metadata, text files, and asset dirs.
 */
export function runPrepubCheck(options = {}) {
  const repoRoot = path.resolve(options.root ?? DEFAULT_ROOT);
  const blocklistInfo = options.blocklist
    ? { path: null, entries: options.blocklist }
    : loadBlocklist(repoRoot, options.blocklistPath);
  const scanOpts = { blocklist: blocklistInfo.entries };

  const tree = scanTree(repoRoot, scanOpts);
  const findings = [...tree.findings];

  let gitRange = null;
  if (options.scanGit !== false && fs.existsSync(path.join(repoRoot, ".git"))) {
    const gm = scanGitMetadata(repoRoot, {
      ...scanOpts,
      allCommits: options.allCommits ?? false,
      baseRef: options.baseRef,
    });
    gitRange = gm.range;
    findings.push(...gm.findings);
  }

  for (const tf of options.textFiles ?? []) {
    const text = fs.readFileSync(tf, "utf8");
    findings.push(...scanText(text, `text-file:${path.basename(tf)}`, scanOpts));
  }

  for (const ad of options.assetDirs ?? []) {
    findings.push(...scanAssetDirectory(ad, scanOpts));
  }

  return {
    ok: findings.length === 0,
    filesScanned: tree.filesScanned,
    gitRange,
    blocklistCount: blocklistInfo.entries.length,
    findings,
  };
}

function parseArgs(argv) {
  const opts = {
    root: DEFAULT_ROOT,
    scanGit: true,
    allCommits: false,
    textFiles: [],
    assetDirs: [],
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--root") opts.root = path.resolve(argv[++i]);
    else if (a === "--no-git") opts.scanGit = false;
    else if (a === "--all-commits") opts.allCommits = true;
    else if (a === "--base") opts.baseRef = argv[++i];
    else if (a === "--blocklist") opts.blocklistPath = path.resolve(argv[++i]);
    else if (a === "--text-file") opts.textFiles.push(path.resolve(argv[++i]));
    else if (a === "--assets-dir") opts.assetDirs.push(path.resolve(argv[++i]));
    else if (a === "--help" || a === "-h") {
      console.log(`usage: prepub-check.mjs [options]
  --root <dir>        Repository root to scan (default: repo root)
  --no-git            Skip git remotes, refs, and commit metadata scan
  --all-commits       Scan full git history instead of origin/main..HEAD
  --base <ref>        Base ref for commit range scan (default: origin/main)
  --blocklist <file>  Optional private local blocklist file (or LATTICE_PREPUB_BLOCKLIST)
  --text-file <file>  Scan an external text file (e.g. PR description); repeatable
  --assets-dir <dir>  Scan visual assets filenames & metadata; repeatable`);
      process.exit(0);
    } else {
      console.error(`prepub-check: unknown option: ${a}`);
      process.exit(2);
    }
  }
  return opts;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const opts = parseArgs(process.argv.slice(2));
  const res = runPrepubCheck(opts);
  if (!res.ok) {
    console.error(`prepub-check FAILED (${res.findings.length} finding(s)):`);
    for (const f of res.findings) {
      const loc = f.line ? `${f.source}:${f.line}` : f.source;
      console.error(`  [${f.category}] ${loc}: ${f.message}`);
    }
    process.exit(1);
  }
  const extra = [
    `${res.filesScanned} files`,
    res.gitRange ? `git:${res.gitRange}` : null,
    res.blocklistCount ? `blocklist:${res.blocklistCount} rules` : null,
  ].filter(Boolean).join(", ");
  console.log(`prepub-check OK (${extra})`);
}
