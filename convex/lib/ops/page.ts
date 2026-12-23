// One way to read a long list in parts. Every list says how many there are and
// where the next part begins, so nothing is left out without a word.
//
// A part begins after a place in the order, not after a number of rows: what is
// added or finished meanwhile neither repeats a row nor skips one.
import { fail, num, opt, str, type Arg, type Failure } from "./types";

export const PART = 50;
export const MOST = 200;
/** The arguments every long list takes. */
export const paging = (size = PART): Record<string, Arg> => ({
  limit: opt(num(`How many at most; ${size} if left out, ${MOST} at most`)),
  after: opt(str("Carry on from here: the “next” of the answer before", 1500)),
});

type Key = string | number;
/** What a row is ordered by, most important first. Ends in something unique. */
export type Order = Key[];
export interface Part<T> { rows: T[]; total: number; /** Place of the first row; 0 when there is none. */ from: number; next?: string }

const compare = (a: Order, b: Order) => {
  for (let n = 0; n < Math.max(a.length, b.length); n++) {
    const x = a[n], y = b[n];
    if (x === y) continue;
    if (typeof x === "number" && typeof y === "number") return x - y;
    return String(x) < String(y) ? -1 : 1;
  }
  return 0;
};
/** Written so that it can be pasted behind a flag in any shell. */
export const cursorOf = (order: Order) => encodeURIComponent(JSON.stringify(order)).replace(/[!'()*~]/g, (x) => `%${x.charCodeAt(0).toString(16).toUpperCase()}`);
export function readCursor(raw: unknown): Order | null {
  try { const x = JSON.parse(decodeURIComponent(String(raw))); return Array.isArray(x) && x.length && x.every((k) => typeof k === "string" || Number.isFinite(k)) ? x : null; } catch { return null; }
}
export const badCursor = (): Failure => fail(400, "bad_argument", "“after” is not a place this list gave. Leave it out to start from the top.");
export const sizeOf = (limit: unknown, size = PART) => Math.max(1, Math.min(MOST, Math.floor(typeof limit === "number" ? limit : size)));

export const inOrder = <T>(all: T[], order: (row: T) => Order): T[] => all.map((row) => ({ row, key: order(row) })).sort((x, y) => compare(x.key, y.key)).map((x) => x.row);

/** Sorts by `order`, smallest first, and cuts one part out. Use negative numbers for newest first. */
export function partOf<T>(all: T[], order: (row: T) => Order, a: { limit?: number; after?: string }, size = PART): Part<T> | Failure {
  const limit = sizeOf(a.limit, size), after = a.after ? readCursor(a.after) : undefined;
  if (after === null) return badCursor();
  const keyed = all.map((row) => ({ row, key: order(row) })).sort((x, y) => compare(x.key, y.key));
  let start = after ? keyed.findIndex((x) => compare(x.key, after) > 0) : 0;
  if (start < 0) start = keyed.length;
  const rows = keyed.slice(start, start + limit), more = start + rows.length < keyed.length;
  return {
    rows: rows.map((x) => x.row), total: keyed.length, from: rows.length ? start + 1 : 0,
    ...(more ? { next: cursorOf(rows.at(-1)!.key) } : {}),
  };
}
/** The first part of a section inside a larger answer, with where its own list goes on: the two never disagree. */
export const firstOf = <T>(all: T[], order: (row: T) => Order, limit = PART) => partOf(all, order, { limit }) as Part<T>;
export const isFailure = (x: object): x is Failure => "ok" in x && (x as Failure).ok === false;
/** The part's own facts, to send along with its rows. */
export const factsOf = (p: Part<unknown>) => ({ total: p.total, from: p.from, ...(p.next !== undefined ? { next: p.next } : {}) });

/** Every word somewhere in the row, in any order and any case. */
export function matcher(q: string | undefined): (...fields: Array<string | undefined>) => boolean {
  const words = (q ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  return (...fields) => { if (!words.length) return true; const text = fields.filter(Boolean).join(" ").toLowerCase(); return words.every((w) => text.includes(w)); };
}
export const LOOK = opt(str("Only rows with these words", 200));
