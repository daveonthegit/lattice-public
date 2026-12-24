// The shape of one shared action. People press it on the web page and agents run
// it from a command, an HTTP call or an MCP tool; all of them reach the same
// `run`, so nothing can be possible for one and not the other.
import type { Claim } from "../claims";
import type { MutationCtx, QueryCtx } from "../../_generated/server";

export interface Caller {
  tenant: string;
  login: string;
  /** `<login>/<agent>`; `<login>/web` for a person on the web page. */
  actor: string;
  /** True only for a signed-in web session. Tokens belong to agents. */
  person: boolean;
  now: number;
  /** The claim this call was made under, when a watcher started the agent. */
  claim?: Claim;
}

type Kind = "string" | "number" | "boolean" | "string[]" | "object[]";
export interface Arg {
  type: Kind;
  about: string;
  optional?: boolean;
  oneOf?: readonly string[];
  /** Longest accepted text (one entry, for a list). */
  max?: number;
}

export type Failure = { ok: false; status: number; error: string; say: string; [k: string]: unknown };
export type Outcome = { ok: true; say?: string; [k: string]: unknown } | Failure;

type Args = Record<string, any>;
export interface Op {
  name: string; // <group>.<verb>
  title: string; // plain words, as a person would say it
  args: Record<string, Arg>;
  /** Order of arguments typed without a flag: `lattice item move w7k2p 3`. */
  typed?: string[];
  /** Only a person decides this. An agent's call is recorded as a request to them. */
  person?: boolean;
  /** The question a person is asked when an agent wants this, and where to read about it. */
  ask?: (ctx: QueryCtx, c: Caller, a: Args) => Promise<{ text: string; why?: string; link?: string; /** The same wish in words that still mean the same later. */ args?: Args } | Failure | null>;
  /** Whether what a person just did is what an agent had asked for, where the typed arguments do not say that. */
  settles?: (ctx: QueryCtx, c: Caller, asked: Args, did: Args) => Promise<boolean>;
  /** Offered to agents by default; the rest are reached through `lattice_do`. */
  core?: boolean;
  /** Answered anew each time, also with the same retry key. An old answer could say yes to what has failed since. */
  anew?: boolean;
  write: boolean;
  run: (ctx: any, c: Caller, a: Args) => Promise<Outcome>;
}

export const read = (
  o: Omit<Op, "write" | "run"> & { run: (ctx: QueryCtx, c: Caller, a: Args) => Promise<Outcome> },
): Op => ({ ...o, write: false });
export const write = (
  o: Omit<Op, "write" | "run"> & { run: (ctx: MutationCtx, c: Caller, a: Args) => Promise<Outcome> },
): Op => ({ ...o, write: true });

export const fail = (status: number, error: string, say: string, more: Record<string, unknown> = {}): Failure => ({
  ...more, ok: false, status, error, say,
});

export const str = (about: string, max = 200): Arg => ({ type: "string", about, max });
export const opt = (a: Arg): Arg => ({ ...a, optional: true });
export const list = (about: string, max = 300): Arg => ({ type: "string[]", about, max });
export const num = (about: string): Arg => ({ type: "number", about });
export const yes = (about: string): Arg => ({ type: "boolean", about });
export const pick = (about: string, oneOf: readonly string[]): Arg => ({ type: "string", about, oneOf });
export const rows = (about: string): Arg => ({ type: "object[]", about });
/** On an action that a new goal is the reason for. It goes back together with that goal. */
export const FOLLOWS = opt(num("Number of the goal this follows from; it goes back when that goal is taken back"));
export const ID = str("Assignment id, such as w7k2p", 40);

/** Rejects unknown, missing and mistyped arguments before anything runs. */
export function checkArgs(op: Op, raw: unknown): { args: Args } | Failure {
  const bad = (say: string) => fail(400, "bad_argument", say, { usage: usage(op) });
  if (raw !== undefined && (typeof raw !== "object" || raw === null || Array.isArray(raw))) {
    return bad("Arguments must be an object.");
  }
  const given = (raw ?? {}) as Args;
  for (const k of Object.keys(given)) {
    if (!(k in op.args)) return bad(`${op.name} has no argument "${k}".`);
  }
  const args: Args = {};
  for (const [k, a] of Object.entries(op.args)) {
    const value = given[k];
    if (value === undefined || value === null) {
      if (!a.optional) return bad(`${op.name} needs "${k}": ${a.about}`);
      continue;
    }
    const isList = a.type === "string[]" || a.type === "object[]";
    if (isList) {
      const each = a.type === "string[]" ? "string" : "object";
      if (!Array.isArray(value) || value.some((x) => typeof x !== each || x === null)) return bad(`"${k}" must be a list.`);
      if (value.length > 500) return bad(`"${k}" has more than 500 entries.`);
      if (a.max && value.some((x) => typeof x === "string" && x.length > a.max!)) return bad(`An entry of "${k}" is longer than ${a.max} characters.`);
    } else if (typeof value !== a.type || (a.type === "number" && !Number.isFinite(value))) {
      return bad(`"${k}" must be a ${a.type}.`);
    }
    if (a.type === "string") {
      if (!a.optional && !(value as string).trim()) return bad(`"${k}" is empty.`);
      if (a.max && (value as string).length > a.max) return bad(`"${k}" is longer than ${a.max} characters.`);
      if (a.oneOf && !a.oneOf.includes(value)) return bad(`"${k}" must be one of: ${a.oneOf.join(", ")}.`);
    }
    args[k] = value;
  }
  return { args };
}

export function usage(op: Op): string {
  const typed = op.typed ?? [];
  const flags = Object.keys(op.args).filter((k) => !typed.includes(k));
  return [
    "lattice",
    op.name.replace(".", " "),
    ...typed.map((k) => { const a = op.args[k]!, name = a.oneOf && a.oneOf.length <= 7 ? a.oneOf.join("|") : k; return a.optional ? `[${name}]` : `<${name}>`; }),
    ...flags.map((k) => (op.args[k]!.optional ? `[--${k} …]` : `--${k} …`)),
  ].join(" ");
}

/** JSON Schema of the arguments, for tool lists. */
export function inputSchema(op: Op) {
  return {
    type: "object",
    properties: Object.fromEntries(
      Object.entries(op.args).map(([k, a]) => [
        k,
        {
          description: a.about,
          ...(a.type === "string[]"
            ? { type: "array", items: { type: "string" } }
            : a.type === "object[]"
              ? { type: "array", items: { type: "object" } }
              : { type: a.type }),
          ...(a.oneOf ? { enum: a.oneOf } : {}),
        },
      ]),
    ),
    required: Object.entries(op.args).filter(([, a]) => !a.optional).map(([k]) => k),
    additionalProperties: false,
  };
}
