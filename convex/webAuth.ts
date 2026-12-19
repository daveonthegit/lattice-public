// Web sign-in with the Lattice GitHub App's user access token.
//
// The browser sends the user to GitHub, GitHub redirects back to
// <web>/auth/github/callback?code=..., and the page calls completeSignIn.
// We exchange the code, ask GitHub who the user is, require active membership
// of LATTICE_GITHUB_ORG, and only then mint a session. The GitHub user token
// is used for those calls and dropped; it is never stored.
import { v } from "convex/values";
import { internal } from "./_generated/api";
import { action, query } from "./_generated/server";
import { generateToken, sha256Hex } from "./lib/ids";
import { isOrgMember } from "./lib/membership";

function orgName(): string | undefined {
  return process.env.LATTICE_GITHUB_ORG?.trim() || undefined;
}

/** Unauthenticated: what the sign-in screen needs. Nothing secret. */
export const publicConfig = query({
  args: {},
  handler: async () => {
    const org = orgName();
    const clientId = process.env.LATTICE_GITHUB_CLIENT_ID?.trim();
    return {
      org: org ?? null,
      clientId: clientId ?? null,
      configured: Boolean(
        org && clientId && process.env.LATTICE_GITHUB_CLIENT_SECRET,
      ),
    };
  },
});

export type SignInResult =
  | { status: "ok"; session: string; login: string; expiresAt: number }
  | { status: "not_member"; login: string; org: string }
  | {
      status: "error";
      reason: "not_configured" | "bad_code" | "github_unreachable";
    };

export const completeSignIn = action({
  args: { code: v.string(), redirectUri: v.optional(v.string()) },
  handler: async (ctx, args): Promise<SignInResult> => {
    const org = orgName();
    const clientId = process.env.LATTICE_GITHUB_CLIENT_ID?.trim();
    const clientSecret = process.env.LATTICE_GITHUB_CLIENT_SECRET?.trim();
    // Fail closed: with no org configured nobody can sign in.
    if (!org || !clientId || !clientSecret) {
      return { status: "error", reason: "not_configured" };
    }
    if (!args.code || args.code.length > 200) {
      return { status: "error", reason: "bad_code" };
    }

    let accessToken: string | undefined;
    try {
      const tokenRes = await fetch(
        "https://github.com/login/oauth/access_token",
        {
          method: "POST",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/json",
            "User-Agent": "lattice",
          },
          body: JSON.stringify({
            client_id: clientId,
            client_secret: clientSecret,
            code: args.code,
            ...(args.redirectUri ? { redirect_uri: args.redirectUri } : {}),
          }),
        },
      );
      const body = (await tokenRes.json()) as { access_token?: unknown };
      if (typeof body.access_token === "string") {
        accessToken = body.access_token;
      }
    } catch {
      return { status: "error", reason: "github_unreachable" };
    }
    if (!accessToken) return { status: "error", reason: "bad_code" };

    let login: string;
    let name: string | undefined;
    try {
      const userRes = await fetch("https://api.github.com/user", {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: "application/vnd.github+json",
          "User-Agent": "lattice",
        },
      });
      if (!userRes.ok) return { status: "error", reason: "bad_code" };
      const user = (await userRes.json()) as { login?: unknown; name?: unknown };
      if (typeof user.login !== "string" || !user.login.trim()) {
        return { status: "error", reason: "bad_code" };
      }
      login = user.login.trim();
      name =
        typeof user.name === "string" && user.name.trim()
          ? user.name.trim()
          : undefined;
      if (!(await isOrgMember(accessToken, org, login))) {
        return { status: "not_member", login, org };
      }
    } catch {
      return { status: "error", reason: "github_unreachable" };
    }

    const session = generateToken().replace(/^lat_/, "lws_");
    const issued = await ctx.runMutation(internal.sessions.createSession, {
      tokenHash: await sha256Hex(session),
      login,
      name,
      tenant: org.toLowerCase(),
    });
    return {
      status: "ok",
      session,
      login: issued.login,
      expiresAt: issued.expiresAt,
    };
  },
});
