export type SignInErrorReason =
  | "not_configured"
  | "github_unreachable"
  | "bad_code"
  | "state"
  | "connection_lost"
  | "sign_in_failed";

export type SignInRejectionReason = "connection_lost" | "sign_in_failed";

const DROPPED_CONNECTION_PATTERNS: readonly RegExp[] = [
  /connection lost while action was in flight/i,
  /\bfailed to fetch\b/i,
  /\bload failed\b/i,
  /\bnetworkerror\b/i,
  /\bnetwork request failed\b/i,
  /\bnetwork connection was lost\b/i,
  /\binternet connection appears to be offline\b/i,
  /\berr_network\b/i,
  /\bwebsocket\b.*\b(?:closed|disconnected|not open|connection failed)\b/i,
];

const DROPPED_CONNECTION_CODES = new Set([
  "ECONNABORTED",
  "ECONNREFUSED",
  "ECONNRESET",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ENOTFOUND",
  "ERR_NETWORK",
]);

function isDroppedConnectionLeaf(value: unknown): boolean {
  if (typeof value === "string") {
    return DROPPED_CONNECTION_PATTERNS.some((pattern) => pattern.test(value));
  }
  if (!value || typeof value !== "object") return false;
  const record = value as { name?: unknown; message?: unknown; code?: unknown };
  if (typeof record.name === "string" && record.name === "NetworkError") {
    return true;
  }
  if (
    typeof record.code === "string" &&
    DROPPED_CONNECTION_CODES.has(record.code.toUpperCase())
  ) {
    return true;
  }
  if (typeof record.message === "string") {
    return DROPPED_CONNECTION_PATTERNS.some((pattern) =>
      pattern.test(record.message as string),
    );
  }
  return false;
}

/**
 * Classify a rejected `completeSignIn` action promise into a sanitized UI reason.
 * Never returns `"github_unreachable"` and never returns raw error details.
 */
export function classifySignInRejection(error: unknown): SignInRejectionReason {
  const seen = new Set<unknown>();
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current !== undefined && current !== null; depth++) {
    if (seen.has(current)) break;
    seen.add(current);
    // Application-thrown ConvexError comes from server execution, not a dropped transport.
    if (
      typeof current === "object" &&
      "name" in current &&
      (current as { name?: unknown }).name === "ConvexError"
    ) {
      return "sign_in_failed";
    }
    if (isDroppedConnectionLeaf(current)) {
      return "connection_lost";
    }
    if (typeof current === "object" && "cause" in current) {
      current = (current as { cause?: unknown }).cause;
    } else {
      break;
    }
  }
  return "sign_in_failed";
}

/**
 * Map an explicit server-returned error reason onto the known UI reason set.
 * Unknown server reasons fall back to `"sign_in_failed"` rather than blaming GitHub
 * or claiming the OAuth code was already used.
 */
export function normalizeSignInErrorReason(reason: string): SignInErrorReason {
  switch (reason) {
    case "not_configured":
    case "github_unreachable":
    case "bad_code":
    case "state":
      return reason;
    default:
      return "sign_in_failed";
  }
}

export function signInErrorMessage(reason: SignInErrorReason): string {
  switch (reason) {
    case "not_configured":
      return "Sign-in is not set up on this instance yet.";
    case "github_unreachable":
      return "Could not reach GitHub. Try again in a minute.";
    case "connection_lost":
      return "Connection to Lattice dropped while finishing sign-in. Check your network, VPN, or blockers, then return to sign-in and try again.";
    case "sign_in_failed":
      return "Lattice could not finish signing you in. Return to sign-in and try again in a minute.";
    case "bad_code":
    case "state":
      return "That sign-in link was not valid or has already been used.";
    default: {
      const exhaustive: never = reason;
      return exhaustive;
    }
  }
}
