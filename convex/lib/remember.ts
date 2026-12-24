// One question to the database, asked once. A screen is put together by many
// small functions, and each of them asks for the same lists again: whose
// repositories are closed, which assignments there are. Inside one query
// nothing can change in between, so the second answer is always the first one.
//
// Only for queries. A mutation reads what it has just written, so it must ask again.
import { convexToJson, type Value } from "convex/values";
import type { QueryCtx } from "../_generated/server";

type Db = QueryCtx["db"];
type Range = (q: unknown) => unknown;
type Make = () => any;

/** The range of an index in words, so that the same range is known again. */
function wordsFor(range: Range | undefined): string {
  const said: unknown[] = [];
  const note = (how: string) => (field: string, value: unknown) => { said.push(value === undefined ? [how, field] : [how, field, convexToJson(value as Value)]); return q; };
  const q = { eq: note("eq"), gt: note("gt"), gte: note("gte"), lt: note("lt"), lte: note("lte") };
  range?.(q);
  return JSON.stringify(said);
}

/** The same context, with a database that answers a repeated question from memory. */
export function remember<C extends { db: Db }>(ctx: C): C {
  if ("insert" in ctx.db) throw new Error("Only a query can remember what it read.");
  const db = ctx.db, known = new Map<string, Promise<any>>();
  const once = <T>(key: string, ask: () => Promise<T>): Promise<T> => {
    const had = known.get(key) ?? ask();
    known.set(key, had);
    return had;
  };
  // Everything else a query can do goes to the database as it is.
  const reading = (key: string, make: Make): any => ({
    order: (order: "asc" | "desc") => reading(`${key} ${order}`, () => make().order(order)),
    // Each caller gets a list of its own: it may sort or shorten it.
    collect: async () => [...(await once<unknown[]>(`${key} all`, () => make().collect()))],
    take: async (n: number) => [...(await once<unknown[]>(`${key} take ${n}`, () => make().take(n)))],
    first: () => once(`${key} first`, () => make().first()),
    unique: () => make().unique(),
    filter: (by: unknown) => make().filter(by),
    paginate: (by: unknown) => make().paginate(by),
    [Symbol.asyncIterator]: () => make()[Symbol.asyncIterator](),
  });
  const query = (table: string): any => ({
    ...reading(table, () => db.query(table as never)),
    fullTableScan: () => reading(table, () => db.query(table as never).fullTableScan()),
    withIndex: (index: string, range?: Range) => reading(`${table} ${index} ${wordsFor(range)}`, () => db.query(table as never).withIndex(index as never, range as never)),
    withSearchIndex: (index: string, by: unknown) => db.query(table as never).withSearchIndex(index as never, by as never),
  });
  return { ...ctx, db: { ...db, query, get: (...which: string[]) => once(`get ${JSON.stringify(which)}`, () => (db.get as any)(...which)) } as unknown as Db };
}
