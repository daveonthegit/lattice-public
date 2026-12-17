import { convexTest } from "convex-test";
import { internal } from "../convex/_generated/api";
import { generateToken, sha256Hex } from "../convex/lib/ids";
import schema from "../convex/schema";

export const modules = import.meta.glob("../convex/**/*.*s");

export function createTestBackend() {
  return convexTest(schema, modules);
}

export async function createAuthedUser(
  t: ReturnType<typeof createTestBackend>,
  login: string,
  agent = "cli",
  tenant?: string,
): Promise<{ token: string; login: string; actor: string; headers: Headers }> {
  const token = generateToken();
  const tokenHash = await sha256Hex(token);
  const issued = await t.mutation(internal.auth.issueToken, {
    tokenHash,
    login,
    agent,
    tenant,
  });
  const headers = new Headers({
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
    "X-Lattice-Agent": agent,
  });
  return { token, login: issued.login, actor: issued.actor, headers };
}
