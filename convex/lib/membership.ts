import { GH_HEADERS, getInstallationToken, signAppJwt } from "./github";

// GitHub org membership check, shared by the CLI login and the web sign-in.
// `token` is a GitHub token (user-to-server or personal); it is never stored.

export async function isOrgMember(
  token: string,
  org: string,
  login: string,
): Promise<boolean> {
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "User-Agent": "lattice",
  };
  const membershipRes = await fetch(
    `https://api.github.com/user/memberships/orgs/${encodeURIComponent(org)}`,
    { method: "GET", headers },
  );
  if (membershipRes.ok) {
    try {
      const membership = (await membershipRes.json()) as { state?: unknown };
      if (membership.state === "active") return true;
    } catch {
      // fall through to the public-member check
    }
  }
  const publicMemberRes = await fetch(
    `https://api.github.com/orgs/${encodeURIComponent(org)}/members/${encodeURIComponent(login)}`,
    { method: "GET", headers },
  );
  return publicMemberRes.status === 204;
}

/**
 * Asks GitHub as the App whether people are still members, long after their own
 * token is gone. Null when the App cannot ask for this organization. One answer
 * is undefined when GitHub gave no clear yes or no.
 */
export async function membershipAsApp(
  creds: { appId: string; pem: string },
  org: string,
): Promise<((login: string) => Promise<boolean | undefined>) | null> {
  const now = Date.now(), base = `https://api.github.com/orgs/${encodeURIComponent(org)}`;
  const jwt = await signAppJwt(creds.appId, creds.pem, now);
  const found = await fetch(`${base}/installation`, { headers: { ...GH_HEADERS, Authorization: `Bearer ${jwt}` } });
  if (!found.ok) return null;
  const { id } = (await found.json()) as { id?: unknown };
  if (typeof id !== "number") return null;
  const token = await getInstallationToken(creds, { owner: org, repo: "", installationId: id }, now);
  if (!token) return null;
  return async (login) => {
    const r = await fetch(`${base}/memberships/${encodeURIComponent(login)}`, { headers: { ...GH_HEADERS, Authorization: `Bearer ${token}` } });
    if (r.status === 404) return false;
    if (!r.ok) return undefined;
    const { state } = (await r.json()) as { state?: unknown };
    return state === "active" ? true : state === "pending" ? false : undefined;
  };
}
