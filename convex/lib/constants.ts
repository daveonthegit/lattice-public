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

/** How long a web sign-in lasts when LATTICE_WEB_SESSION_DAYS does not say. */
export const DEFAULT_SESSION_DAYS = 30;
export const MAX_SESSION_DAYS = 365;
/**
 * How long GitHub's word that someone is a member counts. A web session older
 * than this works only while GitHub keeps confirming it (sessions.checkMembers).
 */
export const MEMBER_TTL_MS = 8 * HOUR_MS;
/** A confirmation is asked for again at this age, so several hourly rounds may fail before it runs out. */
export const MEMBER_RENEW_MS = 2.5 * HOUR_MS;
