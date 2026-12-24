import { createContext, useCallback, useContext } from "react";

export interface AppCtx {
  session: string;
  org: string;
  viewer: string;
  /** Says what happened. `act` adds one button, such as Undo. */
  toast: (msg: string, act?: { label: string; run: () => void }) => void;
  /** Opens the form for a new assignment. */
  openNew?: (defaults?: { title?: string; project?: string; milestone?: string; repo?: string }) => void;
  /** Login to the name people use. */
  names?: Record<string, string>;
  /** Tells the bar above what this page is called. */
  titled?: (title: string) => void;
  /** Where an assignment opens. Inside a project it stays beside the plan. */
  workAt?: string;
  /** The page says whether the goal of a project is in sight on it. News of that goal then needs no card. */
  goalInSight?: (project: string, on: boolean | null) => void;
  /** Where the open assignment was opened, when that was not the list. */
  from?: { to: string; name: string };
}

export const Ctx = createContext<AppCtx | null>(null);
export function useApp(): AppCtx {
  const c = useContext(Ctx);
  if (!c) throw new Error("outside app");
  return c;
}

const upper = (s: string) => s.slice(0, 1).toUpperCase() + s.slice(1);
/** What to call someone. `you` picks the wording for the signed-in person. */
export function useWho() {
  const { names = {}, viewer } = useApp();
  return (login: string | undefined, you: "You" | "you" | false = "You"): string => {
    if (!login) return "";
    const l = login.split("/")[0]!;
    if (l === "lattice") return "Lattice";
    return l === viewer && you ? you : upper(names[l] ?? l);
  };
}

/** What to call other work: its number in the list of the team, or, inside a project, its name. The plan there has other numbers. */
export function useNum() {
  const { workAt } = useApp();
  return (r: { n?: number | null; title: string }): string => (workAt || !r.n ? `“${r.title}”` : `#${r.n}`);
}

/** "Your claude", "Jordan’s codex", "Jordan’s note". */
export function useWhose() {
  const { viewer } = useApp(), who = useWho();
  return (login: string | undefined, small?: boolean): string => {
    const l = login?.split("/")[0];
    return l === viewer ? (small ? "your" : "Your") : `${who(l, false) || "Someone"}’s`;
  };
}

/** One line of a record, read on after a name: “Sam took over”, “Sam’s codex: Tables exist”. */
export const told = (e: { text: string; said?: boolean }) => (e.said ? `: ${e.text}` : ` ${e.text.slice(0, 1).toLowerCase()}${e.text.slice(1)}`);

/** Replies and records name people by login. On the page they have the names people use. */
export function useNamed() {
  const { names, viewer } = useApp();
  return useCallback((text: string): string => {
    const all = Object.keys(names ?? {}).sort((a, b) => b.length - a.length);
    if (!all.length) return text;
    const is = new RegExp(`(^|[\\s(“"])(${all.map((l) => l.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})(?=$|[\\s,.:;)”"’'?!])(’s)?`, "g");
    return text.replace(is, (_m, before: string, l: string, s: string | undefined, at: number) => {
      const start = at + before.length === 0 || /[.“"]\s*$/.test(text.slice(0, at + before.length));
      if (l === viewer) return `${before}${start ? "You" : "you"}${s ? "r" : ""}`;
      return `${before}${upper(names![l] ?? l)}${s ?? ""}`;
    }).replace(/\b(You|you) (has|is|was)\b/g, (_m, y: string, v: string) => `${y} ${{ has: "have", is: "are", was: "were" }[v]}`);
  }, [names, viewer]);
}
