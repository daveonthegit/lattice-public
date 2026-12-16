import { createContext, useContext } from "react";

export interface AppCtx {
  session: string;
  org: string;
  viewer: string;
  toast: (msg: string) => void;
  openPost: (defaults?: { repo?: string; what?: string; branch?: string }) => void;
}

export const Ctx = createContext<AppCtx | null>(null);
export function useApp(): AppCtx {
  const c = useContext(Ctx);
  if (!c) throw new Error("outside app");
  return c;
}
