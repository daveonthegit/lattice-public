import { MAX_LOOK_CHARS } from "./constants";
import { FENCE_END, FENCE_START, parseActor, sanitizeOneLine } from "./sanitize";

export interface LookIntent {
  intentId: string;
  actor: string;
  login: string;
  repo: string;
  what: string;
  size: "S" | "M" | "L";
  state: "live" | "quiet" | "landed" | "dropped" | "expired";
  branch?: string;
  areas: string[];
  files: string[];
  createdAt: number;
  touchedAt: number;
  overlaps: Array<{
    otherIntentId: string;
    reason: "file" | "branch" | "pr" | "area";
    detail: string;
  }>;
}

export interface LookLanding {
  landingId: string;
  actor: string;
  login: string;
  repo: string;
  prUrl: string;
  whatExists: string;
  auto: boolean;
  landedAt: number;
}

export interface LookUnannounced {
  repo: string;
  branch?: string;
  pr?: string;
  author: string;
  firstSeenAt: number;
}

export interface LookAsk {
  askId: string;
  fromActor: string;
  fromLogin: string;
  to: string;
  text: string;
  state: "open" | "yes" | "no" | "counter" | "done" | "withdrawn";
  counterText?: string;
  repliedBy?: string;
  ref?: string;
  createdAt: number;
  /** An agent has it now: others leave it. */
  held?: boolean;
}

export interface LookData {
  org: string;
  now: number;
  viewerActor: string;
  viewerLogin: string;
  repoFilter?: string;
  liveCount: number;
  landedTodayCount: number;
  overlapCount: number;
  asksForYouCount: number;
  intents: LookIntent[];
  landedToday: LookLanding[];
  unannounced: LookUnannounced[];
  asksForYou: LookAsk[];
}

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

export function formatHeaderTimestamp(epochMs: number): string {
  const d = new Date(epochMs);
  const day = String(d.getUTCDate()).padStart(2, "0");
  const mon = MONTHS[d.getUTCMonth()] ?? "Jan";
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  return `${day} ${mon} ${hh}:${mm}`;
}

export function formatAge(fromMs: number, nowMs: number): string {
  const diffMin = Math.max(0, Math.floor((nowMs - fromMs) / 60_000));
  if (diffMin < 60) return `${diffMin}m`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 48) return `${diffHr}h`;
  const diffDay = Math.floor(diffHr / 24);
  return `${diffDay}d`;
}

export function formatPrRef(repo: string, prUrl: string): string {
  const cleanRepo = sanitizeOneLine(repo, 40);
  const cleanUrl = sanitizeOneLine(prUrl, 120);
  const match = cleanUrl.match(/\/pull\/(\d+)/);
  if (match) {
    return `${cleanRepo}#${match[1]}`;
  }
  return cleanUrl || cleanRepo;
}

interface RenderOptions {
  maxWhatLen: number;
  maxLandingLen: number;
  maxAskLen: number;
  maxIntents: number;
  maxLandings: number;
  maxUnannounced: number;
  maxAsks: number;
}

function renderWithOptions(data: LookData, opts: RenderOptions): string {
  const lines: string[] = [];
  const org = sanitizeOneLine(data.org || "lattice", 32);
  const viewer = sanitizeOneLine(data.viewerActor, 48);
  const ts = formatHeaderTimestamp(data.now);

  lines.push(FENCE_START);
  lines.push(
    `lattice ${org} ${ts} | you: ${viewer} | live ${data.liveCount} | landed today ${data.landedTodayCount} | overlaps ${data.overlapCount} | asks for you ${data.asksForYouCount}`,
  );

  // Group intents by person login, keeping viewer first
  const sortedIntents = [...data.intents].sort((a, b) => {
    const aMine = a.login === data.viewerLogin ? 0 : 1;
    const bMine = b.login === data.viewerLogin ? 0 : 1;
    if (aMine !== bMine) return aMine - bMine;
    const aOverlap = a.overlaps.length > 0 ? 0 : 1;
    const bOverlap = b.overlaps.length > 0 ? 0 : 1;
    if (aOverlap !== bOverlap) return aOverlap - bOverlap;
    return b.touchedAt - a.touchedAt;
  });

  const shownIntents = sortedIntents.slice(0, opts.maxIntents);
  const byLogin = new Map<string, LookIntent[]>();
  for (const intent of shownIntents) {
    const login = sanitizeOneLine(intent.login, 32);
    const list = byLogin.get(login) ?? [];
    list.push(intent);
    byLogin.set(login, list);
  }

  for (const [login, items] of byLogin.entries()) {
    lines.push(login);
    for (const item of items) {
      const { agent } = parseActor(item.actor);
      const id = sanitizeOneLine(item.intentId, 8);
      const repo = sanitizeOneLine(item.repo, 28);
      const what = sanitizeOneLine(item.what, opts.maxWhatLen);
      const age = formatAge(item.touchedAt, data.now);
      const meta =
        item.state === "quiet"
          ? `(${item.size}, ${age}, quiet)`
          : `(${item.size}, ${age})`;

      let overlapSuffix = "";
      if (item.overlaps.length > 0) {
        const first = item.overlaps[0]!;
        const detail = sanitizeOneLine(first.detail, 40);
        const otherId = sanitizeOneLine(first.otherIntentId, 8);
        overlapSuffix = detail
          ? `  !overlap ${otherId}: ${detail}`
          : `  !overlap ${otherId}`;
      }

      lines.push(
        `  ${id} ${agent.padEnd(8)} ${repo.padEnd(15)} ${what} ${meta}${overlapSuffix}`,
      );
    }
  }
  if (sortedIntents.length > shownIntents.length) {
    lines.push(`  (+${sortedIntents.length - shownIntents.length} more intents)`);
  }

  // Landed today
  if (data.landedToday.length > 0 && opts.maxLandings > 0) {
    lines.push("landed today");
    const shown = data.landedToday.slice(0, opts.maxLandings);
    for (const landing of shown) {
      const actor = sanitizeOneLine(landing.actor, 24);
      const ref = formatPrRef(landing.repo, landing.prUrl);
      const summary = sanitizeOneLine(landing.whatExists, opts.maxLandingLen);
      const autoNote =
        landing.auto && landing.login === data.viewerLogin
          ? " [needs summary]"
          : "";
      lines.push(`  ${actor}  ${ref}  ${summary}${autoNote}`);
    }
    if (data.landedToday.length > shown.length) {
      lines.push(`  (+${data.landedToday.length - shown.length} more landed)`);
    }
  }

  // Unannounced
  if (data.unannounced.length > 0 && opts.maxUnannounced > 0) {
    lines.push("unannounced");
    const shown = data.unannounced.slice(0, opts.maxUnannounced);
    for (const item of shown) {
      const repo = sanitizeOneLine(item.repo, 24);
      const label = item.pr
        ? `pr ${sanitizeOneLine(item.pr, 24)}`
        : `branch ${sanitizeOneLine(item.branch ?? "unknown", 32)}`;
      const author = sanitizeOneLine(item.author, 24);
      const age = formatAge(item.firstSeenAt, data.now);
      lines.push(`  ${repo}  ${label}  ${author}  ${age}`);
    }
    if (data.unannounced.length > shown.length) {
      lines.push(
        `  (+${data.unannounced.length - shown.length} more unannounced)`,
      );
    }
  }

  // Asks for you
  if (data.asksForYou.length > 0 && opts.maxAsks > 0) {
    lines.push("asks for you");
    const shown = data.asksForYou.slice(0, opts.maxAsks);
    for (const ask of shown) {
      const id = sanitizeOneLine(ask.askId, 8);
      if (ask.state === "counter") {
        const who = sanitizeOneLine(ask.repliedBy ?? ask.to, 24);
        const body = sanitizeOneLine(
          ask.counterText ?? ask.text,
          opts.maxAskLen,
        );
        lines.push(`  ${id} counter from ${who}: ${body}`);
      } else {
        const from = sanitizeOneLine(ask.fromActor, 24);
        const body = sanitizeOneLine(ask.text, opts.maxAskLen);
        lines.push(`  ${id} from ${from}: ${body}`);
      }
    }
    if (data.asksForYou.length > shown.length) {
      lines.push(`  (+${data.asksForYou.length - shown.length} more asks)`);
    }
  }

  // Footer
  const firstAsk = data.asksForYou[0];
  const cutAsk = data.asksForYou.slice(0, opts.maxAsks).some((a) => sanitizeOneLine((a.state === "counter" && a.counterText) || a.text).length > opts.maxAskLen);
  if (firstAsk) {
    const id = sanitizeOneLine(firstAsk.askId, 8);
    lines.push(
      `reply: lattice reply ${id} yes|no|counter "<text>" | ${cutAsk ? "… is cut, read all first: lattice ask list --json" : "more: lattice look --all"}`,
    );
  } else {
    lines.push("more: lattice look --all, lattice post \"<what>\"");
  }

  lines.push(FENCE_END);
  return lines.join("\n");
}

export function renderLookText(data: LookData): string {
  const tiers: RenderOptions[] = [
    {
      maxWhatLen: 90,
      maxLandingLen: 80,
      maxAskLen: 100,
      maxIntents: 12,
      maxLandings: 6,
      maxUnannounced: 4,
      maxAsks: 5,
    },
    {
      maxWhatLen: 60,
      maxLandingLen: 60,
      maxAskLen: 72,
      maxIntents: 8,
      maxLandings: 3,
      maxUnannounced: 2,
      maxAsks: 3,
    },
    {
      maxWhatLen: 44,
      maxLandingLen: 44,
      maxAskLen: 56,
      maxIntents: 5,
      maxLandings: 2,
      maxUnannounced: 1,
      maxAsks: 2,
    },
    {
      maxWhatLen: 32,
      maxLandingLen: 32,
      maxAskLen: 40,
      maxIntents: 3,
      maxLandings: 1,
      maxUnannounced: 0,
      maxAsks: 1,
    },
  ];

  let candidate = "";
  for (const tier of tiers) {
    candidate = renderWithOptions(data, tier);
    if (candidate.length <= MAX_LOOK_CHARS) {
      return candidate;
    }
  }

  // Hard cap guarantee: always preserve opening and closing fences within MAX_LOOK_CHARS.
  const suffix = `\n…\n${FENCE_END}`;
  const maxBodyLen = MAX_LOOK_CHARS - suffix.length;
  const trimmed = candidate.slice(0, Math.max(FENCE_START.length, maxBodyLen)).trimEnd();
  return `${trimmed}${suffix}`;
}
