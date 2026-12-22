export const HOUR_MS = 60 * 60 * 1000;
export const DAY_MS = 24 * HOUR_MS;

export const QUIET_AFTER_MS = 36 * HOUR_MS;
export const EXPIRE_AFTER_QUIET_MS = 24 * HOUR_MS;
export const EXPIRE_AFTER_TOUCH_MS = QUIET_AFTER_MS + EXPIRE_AFTER_QUIET_MS; // 60h

export const UNANNOUNCED_GRACE_MS = 15 * 60 * 1000; // 15m

export const MAX_WHAT_LENGTH = 120;
export const MAX_LOOK_CHARS = 1200;
/** Longest brief that is kept; a longer one ends in “…” at exactly this length. */
export const MAX_DESCRIPTION = 4000;
/** Longest question or answer. More is refused, never cut. */
export const MAX_ASK_LENGTH = 2000;

export const DEFAULT_IGNORED_FILENAMES = new Set([
  "package-lock.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
  "cargo.lock",
  "gemfile.lock",
  "poetry.lock",
  "uv.lock",
  "go.sum",
  "composer.lock",
  "pipfile.lock",
  "flake.lock",
]);

export const SESSION_TTL_MS = 8 * HOUR_MS; // GitHub App user-token lifetime
