// Pure GitHub App helpers: signature verification, manifest, payload parsing,
// and the PR check run. No I/O in this file.

export const CHECK_NAME = "lattice";

// The check never blocks anything. This is the only conclusion Lattice sends,
// and it is a literal type so nothing else can be assigned to it.
export const CHECK_CONCLUSION = "neutral" as const;

const encoder = new TextEncoder();

function toHex(bytes: Uint8Array): string {
  let hex = "";
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i]!.toString(16).padStart(2, "0");
  }
  return hex;
}

export async function hmacSha256Hex(
  secret: string,
  message: string,
): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, encoder.encode(message));
  return toHex(new Uint8Array(sig));
}

export function constantTimeEqual(a: string, b: string): boolean {
  const aa = encoder.encode(a);
  const bb = encoder.encode(b);
  let diff = aa.length ^ bb.length;
  const len = Math.max(aa.length, bb.length);
  for (let i = 0; i < len; i++) {
    diff |= (aa[i] ?? 0) ^ (bb[i] ?? 0);
  }
  return diff === 0;
}

/** Verifies GitHub's `X-Hub-Signature-256` header over the raw body. */
export async function verifyWebhookSignature(
  secret: string | undefined,
  rawBody: string,
  header: string | null,
): Promise<boolean> {
  if (!secret || !header) return false;
  if (!header.startsWith("sha256=")) return false;
  const expected = `sha256=${await hmacSha256Hex(secret, rawBody)}`;
  return constantTimeEqual(expected, header);
}

// ---------------------------------------------------------------------------
// Manifest
// ---------------------------------------------------------------------------

/** Events that keep verified checks and knowledge access current. Opt-in: see docs/github-app.md. */
export const FULL_EVENTS = ["pull_request_review", "check_run", "member", "membership", "organization", "repository"];

export function buildAppManifest(opts: {
  baseUrl: string; // Convex HTTP actions URL (https://<deployment>.convex.site)
  appName?: string;
  webUrl?: string; // where the phase-5 web UI will live; defaults to baseUrl
  /** Also hear about reviews, checks and access changes. Nothing extra is written. */
  full?: boolean;
}) {
  const base = opts.baseUrl.replace(/\/+$/, "");
  const web = (opts.webUrl ?? base).replace(/\/+$/, "");
  return {
    name: opts.appName ?? "Lattice",
    url: web,
    hook_attributes: { url: `${base}/github/webhook`, active: true },
    redirect_url: `${base}/github/setup/callback`,
    // Web sign-in uses this App's user access token. The web app's callback
    // page calls webAuth.completeSignIn; see docs/github-app.md.
    callback_urls: [`${web}/auth/github/callback`],
    public: false,
    default_permissions: {
      contents: "read",
      pull_requests: "read",
      checks: "write",
      members: "read",
    },
    default_events: ["create", "push", "pull_request", ...(opts.full ? FULL_EVENTS : [])],
  };
}

// ---------------------------------------------------------------------------
// Payload parsing
// ---------------------------------------------------------------------------

export interface BranchEvent {
  kind: "branch";
  owner: string;
  repo: string;
  branch: string;
  author: string;
  isDefaultBranch: boolean;
  installationId?: number;
}

export interface PushEvent {
  kind: "push";
  owner: string;
  repo: string;
  branch: string;
  author: string;
  after?: string; // head commit sha after the push
  commitCount: number; // commits listed in the payload (GitHub lists at most 20)
  files: string[];
  deleted: boolean;
  isDefaultBranch: boolean;
  installationId?: number;
}

export interface PullRequestEvent {
  kind: "pr";
  action: string;
  owner: string;
  repo: string;
  number: number;
  url: string;
  title: string;
  branch: string;
  author: string;
  headSha: string;
  merged: boolean;
  mergeSha?: string;
  mergedBy?: string;
  draft?: boolean;
  /** The branch it goes into. */
  base?: string;
  installationId?: number;
}

export type ParsedGithubEvent = BranchEvent | PushEvent | PullRequestEvent;

function str(v: unknown): string | undefined {
  return typeof v === "string" && v.length > 0 ? v : undefined;
}

function obj(v: unknown): Record<string, unknown> | undefined {
  return v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : undefined;
}

export function parseGithubEvent(
  eventName: string,
  payload: unknown,
): ParsedGithubEvent | null {
  const p = obj(payload);
  if (!p) return null;
  const repository = obj(p.repository);
  const repo = str(repository?.name);
  if (!repo) return null;
  const owner = str(obj(repository?.owner)?.login) ?? "";
  const sender = obj(p.sender);
  const installationRaw = obj(p.installation)?.id;
  const installationId =
    typeof installationRaw === "number" ? installationRaw : undefined;
  const defaultBranch = str(repository?.default_branch);

  if (eventName === "create") {
    if (p.ref_type !== "branch") return null;
    const branch = str(p.ref);
    const author = str(sender?.login);
    if (!branch || !author) return null;
    return {
      kind: "branch",
      owner,
      repo,
      branch,
      author,
      isDefaultBranch: branch === defaultBranch,
      installationId,
    };
  }

  if (eventName === "push") {
    const ref = str(p.ref);
    if (!ref || !ref.startsWith("refs/heads/")) return null;
    const branch = ref.slice("refs/heads/".length);
    const author = str(sender?.login) ?? str(obj(p.pusher)?.name);
    if (!author) return null;
    const files = new Set<string>();
    if (Array.isArray(p.commits)) {
      for (const c of p.commits) {
        const commit = obj(c);
        if (!commit) continue;
        for (const key of ["added", "modified", "removed"]) {
          const list = commit[key];
          if (Array.isArray(list)) {
            for (const f of list) if (typeof f === "string") files.add(f);
          }
        }
      }
    }
    return {
      kind: "push",
      owner,
      repo,
      branch,
      author,
      after: str(p.after),
      commitCount: Array.isArray(p.commits) ? p.commits.length : 0,
      files: [...files],
      deleted: p.deleted === true,
      isDefaultBranch: branch === defaultBranch,
      installationId,
    };
  }

  if (eventName === "pull_request") {
    const action = str(p.action);
    const pr = obj(p.pull_request);
    if (!action || !pr) return null;
    const head = obj(pr.head);
    const number = typeof pr.number === "number" ? pr.number : undefined;
    const url = str(pr.html_url);
    const title = str(pr.title);
    const branch = str(head?.ref);
    const author = str(obj(pr.user)?.login);
    const headSha = str(head?.sha);
    if (!number || !url || !branch || !author || !headSha) return null;
    return {
      kind: "pr",
      action,
      owner,
      repo,
      number,
      url,
      title: title ?? `PR #${number}`,
      branch,
      author,
      headSha,
      merged: pr.merged === true,
      mergeSha: str(pr.merge_commit_sha),
      mergedBy: str(obj(pr.merged_by)?.login),
      ...(typeof pr.draft === "boolean" ? { draft: pr.draft } : {}),
      base: str(obj(pr.base)?.ref),
      installationId,
    };
  }

  return null;
}

// ---------------------------------------------------------------------------
// Signals: events that carry a fact rather than an activity
// ---------------------------------------------------------------------------

export type GithubSignal =
  | { kind: "review"; owner: string; repo: string; url: string; by: string; sha: string; state: string }
  | { kind: "check"; owner: string; repo: string; sha: string; name: string; conclusion: string }
  | { kind: "access"; owner: string; repo?: string; login?: string }
  | { kind: "installed"; owner: string };

export function parseGithubSignal(eventName: string, payload: unknown): GithubSignal | null {
  const p = obj(payload);
  if (!p) return null;
  const repository = obj(p.repository);
  const repo = str(repository?.name);
  const owner =
    str(obj(repository?.owner)?.login) ??
    str(obj(p.organization)?.login) ??
    str(obj(obj(p.installation)?.account)?.login);
  if (!owner) return null;
  const action = str(p.action);
  switch (eventName) {
    case "pull_request_review": {
      const review = obj(p.review);
      const url = str(obj(p.pull_request)?.html_url);
      const by = str(obj(review?.user)?.login);
      const sha = str(review?.commit_id);
      const state = action === "dismissed" ? "dismissed" : str(review?.state)?.toLowerCase();
      return repo && url && by && sha && state ? { kind: "review", owner, repo, url, by, sha, state } : null;
    }
    case "check_run": {
      const run = obj(p.check_run);
      const sha = str(run?.head_sha);
      const name = str(run?.name);
      const conclusion = str(run?.conclusion);
      return action === "completed" && repo && sha && name && conclusion ? { kind: "check", owner, repo, sha, name, conclusion } : null;
    }
    case "member":
      return repo ? { kind: "access", owner, repo, login: str(obj(p.member)?.login) } : null;
    case "membership": // a team changed: any repository may be affected
      return { kind: "access", owner, login: str(obj(p.member)?.login) };
    case "organization":
      return { kind: "access", owner, login: str(obj(obj(p.membership)?.user)?.login) };
    case "repository":
      return repo && ["privatized", "publicized", "deleted", "archived", "transferred", "renamed"].includes(action ?? "") ? { kind: "access", owner, repo } : null;
    case "installation_repositories":
    case "installation":
      return { kind: "installed", owner };
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// Check run
// ---------------------------------------------------------------------------

export interface CheckContext {
  repo: string;
  prNumber: number;
  author: string;
  intent?: { intentId: string; actor: string; what: string };
  overlaps: Array<{
    otherIntentId: string;
    otherLogin?: string;
    reason: string;
    detail: string;
  }>;
}

export interface CheckRunBody {
  name: typeof CHECK_NAME;
  head_sha: string;
  status: "completed";
  conclusion: typeof CHECK_CONCLUSION;
  output: { title: string; summary: string };
}

function oneLine(s: string, max: number): string {
  const out = s.replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim();
  return out.length > max ? `${out.slice(0, max - 1)}…` : out;
}

export function buildCheckRun(headSha: string, ctx: CheckContext): CheckRunBody {
  const lines: string[] = [];
  let title: string;

  if (ctx.intent) {
    title = `Announced as ${ctx.intent.intentId}`;
    lines.push(
      `Intent **${ctx.intent.intentId}** by ${oneLine(ctx.intent.actor, 60)}: ${oneLine(ctx.intent.what, 120)}`,
    );
  } else {
    title = "No intent announced";
    lines.push(
      `No live intent matches ${oneLine(ctx.author, 40)} on this branch. Post one with \`lattice post\` so others can see this work.`,
    );
  }

  if (ctx.overlaps.length > 0) {
    title += `, ${ctx.overlaps.length} overlap${ctx.overlaps.length === 1 ? "" : "s"}`;
    lines.push("", "**Overlaps** (informational):");
    for (const o of ctx.overlaps.slice(0, 10)) {
      const who = o.otherLogin ? ` (${oneLine(o.otherLogin, 40)})` : "";
      lines.push(
        `- ${o.reason}: \`${oneLine(o.detail, 100)}\` with ${o.otherIntentId}${who}`,
      );
    }
    const first = ctx.overlaps[0]!;
    if (first.otherLogin) {
      lines.push(
        "",
        `Ask hint: \`lattice ask ${oneLine(first.otherLogin, 40)} "overlap on ${oneLine(first.detail, 60)}, who goes first?"\``,
      );
    }
  } else {
    lines.push("", "No overlaps with other live intents.");
  }

  lines.push(
    "",
    "_This check is always neutral and never blocks a merge. Do not make it a required check._",
  );

  return {
    name: CHECK_NAME,
    head_sha: headSha,
    status: "completed",
    conclusion: CHECK_CONCLUSION,
    output: { title: oneLine(title, 120), summary: lines.join("\n") },
  };
}

// ---------------------------------------------------------------------------
// App JWT (RS256) for installation tokens
// ---------------------------------------------------------------------------

function base64url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function derLen(len: number): number[] {
  if (len < 0x80) return [len];
  if (len < 0x100) return [0x81, len];
  return [0x82, len >> 8, len & 0xff];
}

/** Accepts PKCS#8 or PKCS#1 PEM (GitHub issues PKCS#1) and returns PKCS#8 DER. */
export function pemToPkcs8(pem: string): Uint8Array {
  const isPkcs1 = pem.includes("BEGIN RSA PRIVATE KEY");
  const b64 = pem.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
  const der = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  if (!isPkcs1) return der;
  // PrivateKeyInfo { version 0, AlgorithmIdentifier rsaEncryption, OCTET STRING }
  const algId = [
    0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01,
    0x01, 0x05, 0x00,
  ];
  const octet = [0x04, ...derLen(der.length)];
  const inner = [0x02, 0x01, 0x00, ...algId, ...octet];
  const total = inner.length + der.length;
  return Uint8Array.from([0x30, ...derLen(total), ...inner, ...der]);
}

export async function signAppJwt(
  appId: string,
  pem: string,
  nowMs: number,
): Promise<string> {
  const key = await crypto.subtle.importKey(
    "pkcs8",
    pemToPkcs8(pem) as BufferSource,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const iat = Math.floor(nowMs / 1000) - 30;
  const header = base64url(encoder.encode(JSON.stringify({ alg: "RS256", typ: "JWT" })));
  const body = base64url(
    encoder.encode(JSON.stringify({ iat, exp: iat + 9 * 60, iss: appId })),
  );
  const sig = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    key,
    encoder.encode(`${header}.${body}`),
  );
  return `${header}.${body}.${base64url(new Uint8Array(sig))}`;
}

// ---------------------------------------------------------------------------
// GitHub API as the App (installation tokens)
// ---------------------------------------------------------------------------

export const GH_HEADERS = {
  Accept: "application/vnd.github+json",
  "User-Agent": "lattice",
  "X-GitHub-Api-Version": "2022-11-28",
} as const;

export function readAppCredentials(
  env: Record<string, string | undefined>,
): { appId: string; pem: string } | null {
  const appId = env.LATTICE_GITHUB_APP_ID?.trim();
  const pem = env.LATTICE_GITHUB_APP_PRIVATE_KEY?.replace(/\\n/g, "\n");
  return appId && pem ? { appId, pem } : null;
}

/**
 * Installation access token for `owner/repo`, or null. With `installationId`
 * (from a webhook) it is used directly; otherwise the repo's installation is
 * looked up with the App JWT.
 */
export async function getInstallationToken(
  creds: { appId: string; pem: string },
  target: { owner: string; repo: string; installationId?: number },
  nowMs: number,
): Promise<string | null> {
  const jwt = await signAppJwt(creds.appId, creds.pem, nowMs);
  let id = target.installationId;
  if (id === undefined) {
    const r = await fetch(
      `https://api.github.com/repos/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repo)}/installation`,
      { headers: { ...GH_HEADERS, Authorization: `Bearer ${jwt}` } },
    );
    if (!r.ok) return null;
    const j = (await r.json()) as { id?: unknown };
    if (typeof j.id !== "number") return null;
    id = j.id;
  }
  const res = await fetch(
    `https://api.github.com/app/installations/${id}/access_tokens`,
    { method: "POST", headers: { ...GH_HEADERS, Authorization: `Bearer ${jwt}` } },
  );
  if (!res.ok) return null;
  const j = (await res.json()) as { token?: unknown };
  return typeof j.token === "string" ? j.token : null;
}

// ---------------------------------------------------------------------------
// Setup state (manifest flow CSRF guard, stateless)
// ---------------------------------------------------------------------------

export const SETUP_STATE_TTL_MS = 60 * 60 * 1000; // manifest codes last one hour

export async function makeSetupState(secret: string, nowMs: number): Promise<string> {
  const ts = String(nowMs);
  return `${ts}.${await hmacSha256Hex(secret, `setup:${ts}`)}`;
}

export async function checkSetupState(
  secret: string,
  state: string | null,
  nowMs: number,
): Promise<boolean> {
  if (!state) return false;
  const [ts, sig] = state.split(".");
  if (!ts || !sig || !/^\d+$/.test(ts)) return false;
  const age = nowMs - Number(ts);
  if (age < 0 || age > SETUP_STATE_TTL_MS) return false;
  return constantTimeEqual(await hmacSha256Hex(secret, `setup:${ts}`), sig);
}
