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
