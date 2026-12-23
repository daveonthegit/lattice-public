// Repeated entries as one row that opens to every original. Grouping is only a
// way to look at a list: nothing is changed, and every entry keeps its own
// author, time, words and link. Only exact matches are put together, never
// words that merely look alike.

const MINUTE = 60_000;
export interface LogEntry { id: string; at: number; by: string; op: string; state?: string; text: string; said?: boolean; projectId?: string; item: { id: string; title: string } }
/** `bulk`: the same thing done to many assignments at once. Otherwise what one hand did to one assignment in a row. */
export interface LogGroup { bulk: boolean; rows: LogEntry[] }

// What may be done to many at once without anyone having to read each: never a
// report, a handoff, a takeover, an offer, a release, a drop or a reopening.
const PLAIN = new Set(["item.finished", "item.done", "project.item.updated", "project.item.created", "item.move", "item.plan", "landing"]);
export const plain = (e: Pick<LogEntry, "op" | "state" | "said">) => PLAIN.has(e.op) && e.state !== "blocked" && !e.said;

const same = <T,>(a: T, b: T, ...keys: Array<keyof T>) => keys.every((k) => a[k] === b[k]);
const day = (at: number) => new Date(at).toDateString();

/** Newest first, as the record comes. Three or more of one kind within a minute of each other become one row. */
export function groupLog(log: LogEntry[]): LogGroup[] {
  const out: LogGroup[] = [];
  for (let n = 0; n < log.length;) {
    const e = log[n]!;
    let end = n + 1;
    if (plain(e)) while (end < log.length && plain(log[end]!) && same(log[end]!, e, "by", "op", "state", "projectId") && day(log[end]!.at) === day(e.at) && log[end - 1]!.at - log[end]!.at <= MINUTE) end++;
    if (end - n >= 3 && new Set(log.slice(n, end).map((x) => x.item.id)).size > 1) { out.push({ bulk: true, rows: log.slice(n, end) }); n = end; continue; }
    const last = out.at(-1);
    if (last && !last.bulk && same(last.rows[0]!, e, "by") && last.rows[0]!.item.id === e.item.id && day(last.rows[0]!.at) === day(e.at)) last.rows.push(e);
    else out.push({ bulk: false, rows: [e] });
    n++;
  }
  return out;
}

/** The same words by the same hand again and again, in a list about one thing. */
export function foldRuns<T extends { by: string; text: string; at: number; op: string; state?: string; said?: boolean }>(rows: T[]): T[][] {
  const out: T[][] = [];
  for (const e of rows) {
    const last = out.at(-1);
    if (last && plain(e) && same(last[0]!, e, "by", "text", "op", "state") && day(last[0]!.at) === day(e.at)) last.push(e); else out.push([e]);
  }
  return out;
}

export interface Sent { id: string; from: string; to: string; text: string; at: number; can: string; about?: { id: string } }
/** One question sent to several people at once is one card. Each of them still has their own answer. */
export function groupSent<T extends Sent>(asks: T[], besides: T[] = []): T[][] {
  const out: T[][] = [], key = (a: T) => JSON.stringify([a.from, a.about?.id ?? "", a.text]);
  const all = [...asks, ...besides.filter((x) => !asks.some((a) => a.id === x.id))].sort((a, b) => a.at - b.at), groups = new Map<string, T[][]>();
  for (const a of all) {
    const own = groups.get(key(a)) ?? [], last = own.at(-1);
    if (last && a.at - last.at(-1)!.at <= MINUTE && !last.some((x) => x.to === a.to)) last.push(a); else own.push([a]);
    groups.set(key(a), own);
  }
  // In the order the open ones came in. A group nobody waits for any more is not here.
  const placed = new Set<T[]>(), of = new Map([...groups.values()].flat().flatMap((g) => g.map((a) => [a.id, g] as const)));
  for (const a of asks) { const g = of.get(a.id)!; if (!placed.has(g)) { placed.add(g); out.push(g); } }
  return out;
}

export interface Note { id: string; kind: string; by: string; at: number; needsYou?: boolean }
/** Reading many repositories is one piece of news a day. Anything that failed or needs someone stays by itself. */
export function groupNews<T extends Note>(news: T[]): T[][] {
  const out: T[][] = [], days = new Map<string, T[]>();
  for (const n of news) {
    const d = day(n.at), had = n.kind === "source" && n.by === "lattice/auto" && !n.needsYou ? days.get(d) : undefined;
    if (had) { had.push(n); continue; }
    const g = [n]; out.push(g);
    if (n.kind === "source" && n.by === "lattice/auto" && !n.needsYou) days.set(d, g);
  }
  return out;
}

/** What was opened stays open, also when a newer or an older entry joins it. */
export const isOpen = (open: ReadonlySet<string>, rows: Array<{ id: string }>) => rows.some((r) => open.has(r.id));
export function toggled(open: ReadonlySet<string>, rows: Array<{ id: string }>): Set<string> {
  const next = new Set(open), on = isOpen(open, rows);
  for (const r of rows) if (on) next.delete(r.id); else next.add(r.id);
  return next;
}
