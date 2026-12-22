// A synthetic team for the action tests: people on the web, agents with tokens.
import { ConvexError } from "convex/values";
import { api, internal } from "../convex/_generated/api";
import { generateToken, sha256Hex } from "../convex/lib/ids";
import { createAuthedUser, createTestBackend } from "./helpers";

type T = ReturnType<typeof createTestBackend>;
export type Reply = Record<string, any> & { ok: boolean; say?: string; error?: string };
export interface Hand {
  login: string; actor: string;
  act: (op: string, args?: Record<string, unknown>, opts?: { key?: string; now?: number }) => Promise<Reply>;
  read: (op: string, args?: Record<string, unknown>, opts?: { now?: number }) => Promise<Reply>;
}

const refusal = (e: unknown): Reply => {
  if (e instanceof ConvexError) return (typeof e.data === "string" ? JSON.parse(e.data) : e.data) as Reply;
  throw e;
};

export async function agent(t: T, login: string, name = "claude", tenant = "acme"): Promise<Hand> {
  const { actor } = await createAuthedUser(t, login, name, tenant);
  return {
    login, actor,
    act: (op, args = {}, opts = {}) => t.mutation(internal.ops.actAs, { tenant, login, actor, op, args, ...opts }).catch(refusal),
    read: (op, args = {}, opts = {}) => t.query(internal.ops.readAs, { tenant, login, actor, op, args, ...opts }),
  };
}

export async function person(t: T, login: string, tenant = "acme"): Promise<Hand & { session: string }> {
  const session = generateToken().replace(/^lat_/, "lws_");
  await t.mutation(internal.sessions.createSession, { tokenHash: await sha256Hex(session), login, tenant });
  return {
    login, actor: `${login}/web`, session,
    act: (op, args = {}, opts = {}) => t.mutation(api.ops.act, { session, op, args, key: opts.key }).catch(refusal),
    read: (op, args = {}) => t.query(api.ops.read, { session, op, args }),
  };
}

export async function team() {
  const t = createTestBackend();
  const alex = await person(t, "alex-demo"), jordan = await person(t, "jordan-demo");
  const alexAgent = await agent(t, "alex-demo"), jordanAgent = await agent(t, "jordan-demo", "codex"), samAgent = await agent(t, "sam", "gemini");
  await alex.act("project.add", { id: "reader", name: "Reader", goal: "People can read offline", repos: ["reader-app"] });
  const add = async (title: string, more: Record<string, unknown> = {}) => (await alex.act("item.add", { project: "reader", title, repo: "reader-app", ...more })).id as string;
  return { t, alex, jordan, alexAgent, jordanAgent, samAgent, add };
}
