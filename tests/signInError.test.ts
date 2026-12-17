import { describe, expect, it } from "vitest";
import {
  classifySignInRejection,
  normalizeSignInErrorReason,
  signInErrorMessage,
  type SignInErrorReason,
} from "../web/src/signInError";

describe("web sign-in error classification", () => {
  it("classifies known dropped connections to Lattice as connection_lost", () => {
    const knownDrops: unknown[] = [
      new Error(
        "[CONVEX A(webAuth:completeSignIn)] Connection lost while action was in flight\n  Called by client",
      ),
      new Error("Connection lost while action was in flight"),
      new TypeError("Failed to fetch"),
      new TypeError("Load failed"),
      new TypeError("NetworkError when attempting to fetch resource."),
      new Error("Network request failed"),
      new Error("The network connection was lost."),
      new Error("The Internet connection appears to be offline."),
      new Error("WebSocket was closed before the connection was established"),
      new Error("WebSocket is not open: readyState 0 (CONNECTING)"),
      new Error("WebSocket closed with code 1006"),
      Object.assign(new Error("transport reset"), { code: "ECONNRESET" }),
      Object.assign(new Error("dns failure"), { code: "ENOTFOUND" }),
      { name: "NetworkError", message: "offline" },
      new Error("Sign-in request failed", {
        cause: new TypeError("Failed to fetch"),
      }),
      "Connection lost while action was in flight",
    ];

    for (const err of knownDrops) {
      expect(classifySignInRejection(err)).toBe("connection_lost");
    }
  });

  it("classifies other rejected sign-ins as sign_in_failed and never github_unreachable", () => {
    const convexError = Object.assign(
      new Error("Connection lost while action was in flight"),
      { name: "ConvexError", data: { code: "app_error" } },
    );
    const cyclic: { message: string; cause?: unknown } = {
      message: "unexpected failure",
    };
    cyclic.cause = cyclic;

    const otherRejections: unknown[] = [
      new Error("[CONVEX A(webAuth:completeSignIn)] Server Error\n  Called by client"),
      new Error("[CONVEX A(webAuth:completeSignIn)] Action timed out\n  Called by client"),
      new Error("github_unreachable"),
      new Error("Could not reach GitHub"),
      new Error("Request failed with status 500"),
      convexError,
      cyclic,
      null,
      undefined,
      "",
      42,
      {},
    ];

    for (const err of otherRejections) {
      const reason = classifySignInRejection(err);
      expect(reason).toBe("sign_in_failed");
      expect(reason).not.toBe("github_unreachable");
    }
  });

  it("normalizes explicit server reasons and maps unknown reasons to sign_in_failed", () => {
    expect(normalizeSignInErrorReason("not_configured")).toBe("not_configured");
    expect(normalizeSignInErrorReason("github_unreachable")).toBe("github_unreachable");
    expect(normalizeSignInErrorReason("bad_code")).toBe("bad_code");
    expect(normalizeSignInErrorReason("state")).toBe("state");
    expect(normalizeSignInErrorReason("network")).toBe("sign_in_failed");
    expect(normalizeSignInErrorReason("unexpected_backend_code")).toBe("sign_in_failed");
  });

  it("keeps GitHub unreachable messaging strictly for explicit github_unreachable", () => {
    const allReasons: SignInErrorReason[] = [
      "not_configured",
      "github_unreachable",
      "bad_code",
      "state",
      "connection_lost",
      "sign_in_failed",
    ];

    const githubMsg = signInErrorMessage("github_unreachable");
    expect(githubMsg).toBe("Could not reach GitHub. Try again in a minute.");

    for (const reason of allReasons) {
      if (reason === "github_unreachable") continue;
      expect(signInErrorMessage(reason)).not.toMatch(/github/i);
    }

    const droppedMsg = signInErrorMessage("connection_lost");
    const failedMsg = signInErrorMessage("sign_in_failed");
    const badCodeMsg = signInErrorMessage("bad_code");

    expect(droppedMsg).not.toBe(failedMsg);
    expect(droppedMsg).not.toBe(badCodeMsg);
    expect(failedMsg).not.toBe(badCodeMsg);
    expect(droppedMsg).toMatch(/lattice/i);
    expect(droppedMsg).toMatch(/try again/i);
    expect(failedMsg).toMatch(/lattice/i);
    expect(failedMsg).toMatch(/try again/i);
  });

  it("never exposes raw errors, tokens, codes, or URLs in classified messages", () => {
    const sensitiveParts = [
      "synthetic-secret-token-value",
      "synthetic-oauth-code-9876",
      "https://private-tenant.example.com/auth/github/callback",
      "Internal stack frame detail",
    ];
    const rawErrors = [
      new Error(
        `Connection lost while action was in flight: ${sensitiveParts.join(" ")}`,
      ),
      new Error(`Server Error: ${sensitiveParts.join(" ")}`),
    ];

    for (const err of rawErrors) {
      const reason = classifySignInRejection(err);
      const msg = signInErrorMessage(reason);
      for (const secret of sensitiveParts) {
        expect(reason).not.toContain(secret);
        expect(msg).not.toContain(secret);
      }
    }
  });
});
