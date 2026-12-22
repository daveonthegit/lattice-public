import { createContext, useContext } from "react";

export interface AppCtx {
  session: string;
  org: string;
  viewer: string;
  /** Says what happened. `act` adds one button, such as Undo. */
  toast: (msg: string, act?: { label: string; run: () => void }) => void;
  openPost: (defaults?: { repo?: string; what?: string; branch?: string }) => void;
  /** Opens the form for a new assignment. */
  openNew?: (defaults?: { title?: string; project?: string; milestone?: string; repo?: string }) => void;
  /** Login to the name people use. */
  names?: Record<string, string>;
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

/** "Your claude", "Jordan’s codex", "Jordan’s note". */
export function useWhose() {
  const { viewer } = useApp(), who = useWho();
  return (login: string | undefined, small?: boolean): string => {
    const l = login?.split("/")[0];
    return l === viewer ? (small ? "your" : "Your") : `${who(l, false) || "Someone"}’s`;
  };
}
