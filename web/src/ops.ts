// The page reads and acts through the same list of actions agents use.
import { useMutation, useQuery } from "convex/react";
import { ConvexError } from "convex/values";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../../convex/_generated/api";
import { useApp, useNamed } from "./ctx";

export type Reply = Record<string, any> & { ok: boolean; say?: string; error?: string };
type Args = Record<string, unknown>;

/** Undefined while loading. Stays current by itself. */
export function useRead<T = any>(op: string, args: Args = {}, on = true): (T & Reply) | undefined {
  const { session } = useApp();
  return useQuery(api.ops.read, on ? { session, op, args } : "skip") as (T & Reply) | undefined;
}

/** Keeps the last answer on screen while the next one loads, so a list never blinks. */
export function useSteady<T>(value: T | undefined): T | undefined {
  const last = useRef<T | undefined>(undefined);
  if (value !== undefined) last.current = value;
  return value ?? last.current;
}

const newKey = () => (typeof globalThis.crypto?.randomUUID === "function" ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);
const clean = (a: Args) => Object.fromEntries(Object.entries(a).filter(([, v]) => v !== undefined && v !== ""));

/** The first sentences that fit on a line or two. The page itself shows the rest. */
export function brief(say: string, max = innerWidth <= 760 ? 70 : 110): string {
  const parts = say.match(/[^.!?]*(?:“[^”]*”[^.!?“]*)*[.!?]+\s*|.+$/g) ?? [say];
  let out = parts[0]!;
  for (const p of parts.slice(1)) { if ((out + p).trim().length > max) break; out += p; }
  return out.trim();
}

/** Undo goes away when it was pressed. The keyboard goes back to where the action began, also when that row moves. */
function giveBack(to: HTMLElement | null) {
  const back = () => { if (to?.isConnected && (document.activeElement ?? document.body) === document.body) to.focus({ preventScroll: true }); };
  back(); setTimeout(back, 120); setTimeout(back, 500);
}

/** A pressed button often goes away with what it changed. The keyboard then goes on from the name of the page, not from its top. */
function carryOn(from: HTMLElement | null) {
  setTimeout(() => {
    if (!from || from === document.body || from.isConnected || (document.activeElement ?? document.body) !== document.body) return;
    const h = document.querySelector<HTMLElement>(".detail .dtitle") ?? document.querySelector<HTMLElement>("main h1");
    if (h) { h.tabIndex = -1; h.focus({ preventScroll: true }); }
  }, 300);
}

/** Runs an action and says what happened. A refusal comes back as a reply, never as an exception. */
export function useAct() {
  const { session, toast } = useApp(), named = useNamed();
  const send = useMutation(api.ops.act);
  return useCallback(async (op: string, args: Args = {}, how: { quiet?: boolean; /** The page itself says why it was refused. */ own?: boolean; undo?: { op: string; args: Args } } = {}): Promise<Reply> => {
    let r: Reply;
    const from = document.activeElement as HTMLElement | null;
    try { r = (await send({ session, op, args: clean(args), key: newKey() })) as Reply; } catch (e) {
      r = e instanceof ConvexError ? ((typeof e.data === "string" ? JSON.parse(e.data) : e.data) as Reply) : { ok: false, error: "offline", say: "Lattice did not answer. Look again before you retry." };
    }
    if (!r.ok) { if (!how.own) toast(named(r.say ?? "That did not work.")); } else carryOn(from);
    const undo = how.undo ?? (r.undo as { op: string; args: Args } | undefined);
    if (r.ok && !how.quiet && r.say) toast(brief(named(r.say)), undo && { label: "Undo", run: () => void send({ session, ...undo!, key: newKey() }).then((x) => { const back = x as Reply; toast(!back.ok ? named(back.say ?? "Could not undo that.") : undo!.op === "item.move" ? `Undone. Back at #${undo!.args.to}.` : brief(named(`Undone. ${back.say ?? ""}`))); giveBack(from); }, () => toast("Could not undo that.")) });
    return r;
  }, [send, session, toast, named]);
}

/** One thing at a time: a second press while the first is on its way does nothing. */
export function useBusy() {
  const [busy, setBusy] = useState(false), on = useRef(false), alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const run = useCallback(async <T,>(f: () => Promise<T>): Promise<T | undefined> => {
    if (on.current) return undefined;
    on.current = true; setBusy(true);
    try { return await f(); } finally { on.current = false; if (alive.current) setBusy(false); }
  }, []);
  return [busy, run] as const;
}

export function useTitle(title?: string) {
  const { titled } = useApp(), path = window.location.pathname;
  useEffect(() => { if (title) { document.title = `${title} · Lattice`; titled?.(title); } }, [title, titled, path]);
}
