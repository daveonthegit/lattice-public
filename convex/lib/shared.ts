// What people and agents tell each other: short facts and conversations. Who may
// see one is decided here and nowhere else. A held or private fact exists for one
// person only; to everybody else it is not there, not even as a number.
import type { Doc } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { accessOf, atLeast, mayOpen, shutRepos, type Level } from "./access";
import { normalizeRepo } from "./sanitize";
import { words } from "./similar";

export type Fact = Doc<"facts">;
export type Talk = Doc<"talks">;
type Page = Doc<"vault_pages">;
type Db = { db: QueryCtx["db"] };
interface Who { tenant: string; login: string; now: number }

// ---- who may see what ------------------------------------------------------------

export interface Reach { login: string; can: Map<string, Level>; shut: Set<string> }
export async function reachOf(ctx: Db, c: Who): Promise<Reach> {
  const [can, shut] = await Promise.all([accessOf(ctx, c), shutRepos(ctx, c)]);
  return { login: c.login, can, shut };
}
export const maySeeTalk = (t: Pick<Talk, "repos">, r: Reach) => !t.repos.some((x) => r.shut.has(x));
export const maySeeFact = (f: Pick<Fact, "state" | "login" | "repos" | "citeRepos">, r: Reach) =>
  (f.state === "shared" || f.state === "replaced" || f.login === r.login) && !f.repos.some((x) => r.shut.has(x)) && f.citeRepos.every((x) => atLeast(r.can.get(x), "read"));

const isOut = (f: Pick<Fact, "state">) => f.state === "shared" || f.state === "replaced";
/**
 * A fact as this reader has it. What took its place is the nearest answer after it
 * that they may open. When there is none it still stands for them: it does not
 * vanish, and nothing says that there is more.
 */
async function asSeen(f: Fact, r: Reach, get: (id: string) => Promise<Fact | null> | Fact | undefined): Promise<Fact> {
  if (f.state !== "replaced") return f;
  const passed = new Set([f.factId]);
  for (let id = f.replacedBy; id && !passed.has(id);) {
    passed.add(id);
    const next = await get(id);
    if (!next || !isOut(next)) break;
    if (maySeeFact(next, r)) return { ...f, replacedBy: id };
    id = next.state === "replaced" ? next.replacedBy : undefined;
  }
  return { ...f, state: "shared", replacedBy: undefined };
}
const rowOf = (ctx: Db, tenant: string, factId: string) => ctx.db.query("facts").withIndex("by_factId", (q) => q.eq("tenant", tenant).eq("factId", factId)).first();

/** Everything shared that this reader may open, with what was replaced for them. */
export async function sharedFor(ctx: Db, c: Who, reach?: Reach): Promise<Fact[]> {
  const r = reach ?? (await reachOf(ctx, c)), rows = (await Promise.all((["shared", "replaced"] as const).map((s) => ctx.db.query("facts").withIndex("by_state", (q) => q.eq("tenant", c.tenant).eq("state", s)).collect()))).flat(), byId = new Map(rows.map((f) => [f.factId, f]));
  return Promise.all(rows.filter((f) => maySeeFact(f, r)).map((f) => asSeen(f, r, (id) => byId.get(id))));
}
export const factsFor = async (ctx: Db, c: Who, reach?: Reach): Promise<Fact[]> => (await sharedFor(ctx, c, reach)).filter((f) => f.state === "shared");
export async function factFor(ctx: Db, c: Who, factId: string, reach?: Reach): Promise<Fact | null> {
  const f = await rowOf(ctx, c.tenant, factId), r = reach ?? (await reachOf(ctx, c));
  return f && maySeeFact(f, r) ? asSeen(f, r, (id) => rowOf(ctx, c.tenant, id)) : null;
}
export async function talkFor(ctx: Db, c: Who, talkId: string, reach?: Reach): Promise<Talk | null> {
  const t = await ctx.db.query("talks").withIndex("by_talkId", (q) => q.eq("tenant", c.tenant).eq("talkId", talkId)).first();
  return t && maySeeTalk(t, reach ?? (await reachOf(ctx, c))) ? t : null;
}
/** The pages these facts rest on, as this reader may open them. Only those are read, not every page there is. */
export async function pagesUnder(ctx: Db, c: Who, facts: Fact[], reach: Reach): Promise<Map<string, Page>> {
  const ids = new Set(facts.flatMap((f) => f.sources.flatMap((s) => (s.kind === "page" ? [s.ref] : []))));
  const rows = await Promise.all([...ids].map((id) => ctx.db.query("vault_pages").withIndex("by_pageId", (q) => q.eq("tenant", c.tenant).eq("pageId", id)).first()));
  return new Map(rows.flatMap((p) => (p && mayOpen(p, reach.can) ? [[p.pageId, p] as const] : [])));
}
/** Whether everyone who may read `b` may read `a` as well. */
export const covers = (a: Pick<Fact, "repos" | "citeRepos">, b: Pick<Fact, "repos" | "citeRepos">) =>
  a.citeRepos.every((r) => b.citeRepos.includes(r)) && a.repos.every((r) => b.repos.includes(r) || b.citeRepos.includes(r));
/**
 * The repository that something is kept to. Its name is there only to close it to
 * others, so a name nobody checks access for is refused: it would close nothing.
 */
export async function keptTo(ctx: Db, c: Who, raw: string, reach?: Reach): Promise<string | null> {
  const name = normalizeRepo(raw).replace(/\.git$/i, "").split("/").at(-1)!.toLowerCase(), r = reach ?? (await reachOf(ctx, c));
  const sources = await ctx.db.query("vault_sources").withIndex("by_repo", (q) => q.eq("tenant", c.tenant)).collect();
  const repo = sources.find((s) => (s.syncedAt !== undefined || s.state === "ready") && s.repo.toLowerCase() === name)?.repo;
  return repo && !r.shut.has(repo) ? repo : null;
}
export const noKeeping = (raw: string) => `There is no repository ${normalizeRepo(raw)} here that you can open and that Lattice checks access for, so this cannot be kept to its readers. Nothing was saved.`;

// ---- how far to trust a fact ---------------------------------------------------------

export type Standing = "disputed" | "doubted" | "stale" | "checked" | "source" | "vouched" | "said" | "replaced" | "held" | "private";
export const STANDS: Record<Standing, string> = {
  disputed: "Two answers", doubted: "Doubted", stale: "May be out of date", checked: "Checked", source: "From the source", vouched: "Checked by an agent", said: "Not checked", replaced: "Replaced", held: "Only you can see this", private: "Only you can see this",
};
/** `pages` holds what its pages say now. `why` is there whenever a reader should not simply believe it. */
export function standingOf(f: Fact, pages: Map<string, Page>, now: number, disputed: boolean): { standing: Standing; why?: string } {
  if (f.state === "held" || f.state === "private") return { standing: f.state, why: f.heldWhy };
  if (f.state === "replaced") return { standing: "replaced" };
  const old = agedBy(f, pages, now);
  if (disputed) return { standing: "disputed", ...(old ? { why: old } : {}) };
  if (f.doubt) return { standing: "doubted", why: f.doubt.why };
  if (old) return { standing: "stale", why: old };
  if (f.checkedBy && !f.checkedBy.includes("/")) return { standing: "checked" };
  return { standing: f.sources.some((s) => s.kind === "page" && pages.get(s.ref)?.status === "verified") ? "source" : f.checkedBy ? "vouched" : "said" };
}
/** Why it may no longer hold: its time is over, or a page it rests on moved since it was written or checked. */
function agedBy(f: Fact, pages: Map<string, Page>, now: number): string | undefined {
  if (f.until !== undefined && f.until < now) return "It was true until a date that has passed.";
  for (const s of f.sources) {
    if (s.kind !== "page") continue;
    const p = pages.get(s.ref);
    if (!p) return `“${s.title}” is gone.`;
    if (p.status === "superseded") return `“${s.title}” was replaced.`;
    if (p.sha !== s.sha) return `“${s.title}” changed since.`;
    if (p.status === "stale") return `“${s.title}” may be out of date.`;
  }
  return undefined;
}

/** Which of several answers to act on until it is settled, and why that one. */
const WEIGHT: Record<string, [number, string]> = { checked: [4, "A person checked it."], source: [3, "It comes from a page that is up to date."], person: [2, "A person said it."], vouched: [1.5, "An agent checked it."], agent: [1, "It is the newer one."] };
export function rank(facts: Fact[], pages: Map<string, Page>, now: number): { order: Fact[]; because: string } {
  const at = (f: Fact) => Math.max(f.at, f.checkedAt ?? 0);
  const of = (f: Fact) => { const s = standingOf(f, pages, now, false).standing; return s === "stale" || s === "doubted" ? 0 : WEIGHT[(s === "said" || s === "vouched") && f.by.endsWith("/web") ? "person" : s === "said" ? "agent" : s]![0]; };
  const order = [...facts].sort((a, b) => of(b) - of(a) || at(b) - at(a) || (a.factId < b.factId ? -1 : 1)), [first, second] = order;
  if (!first || !second) return { order, because: "" };
  if (of(first) === of(second)) return { order, because: "It is the newer one." };
  return { order, because: of(second) === 0 && of(first) < 3 ? "The other may no longer hold." : Object.values(WEIGHT).find(([w]) => w === of(first))![1] };
}

/** Facts that disagree with each other, as far as this reader may know. A rival they may not see is not hinted at. */
export function disputesIn(facts: Fact[]): Fact[][] {
  const byId = new Map(facts.map((f) => [f.factId, f])), seen = new Set<string>(), out: Fact[][] = [];
  for (const f of facts) {
    if (seen.has(f.factId)) continue;
    const group: Fact[] = [], next = [f];
    while (next.length) { const x = next.pop()!; if (seen.has(x.factId)) continue; seen.add(x.factId); group.push(x); next.push(...x.rivals.flatMap((id) => byId.get(id) ?? [])); }
    if (group.length > 1) out.push(group);
  }
  return out;
}

const plain = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
export const sameWords = (a: string, b: string) => plain(a) === plain(b);
const numbers = (s: string) => [...new Set(s.match(/\d+(?:[.,:]\d+)*/g) ?? [])].sort().join(" ");
const denies = (s: string) => /\b(no|not|never|none|without|cannot|can’t|can't|don’t|don't|doesn’t|doesn't|isn’t|isn't)\b/i.test(s);
/** About the same thing, in much the same words, with another number or a “not”. Anything subtler is for the writer to say. */
export function plainlyDiffers(a: Pick<Fact, "about" | "text">, b: Pick<Fact, "about" | "text">): boolean {
  if (!sameWords(a.about, b.about)) return false;
  const x = words(a.text.replace(/\d/g, " ")), y = words(b.text.replace(/\d/g, " ")), both = [...x].filter((w) => y.has(w)).length;
  if (!x.size || !y.size || both / Math.min(x.size, y.size) < 0.5) return false;
  const [m, n] = [numbers(a.text), numbers(b.text)];
  return (!!m && !!n && m !== n) || denies(a.text) !== denies(b.text);
}

// ---- what is not for everyone ----------------------------------------------------------

const PERSONAL: Array<[RegExp, string]> = [
  [/[\w.+-]+@[\w-]+\.[a-z]{2,}/i, "It has an email address in it."],
  [/\+\d[\d ()-]{7,}\d/, "It has a phone number in it."],
  [/\b(salary|salaries|payroll|severance|pay (rise|raise|cut)|compensation package)\b/i, "It is about what someone is paid."],
  [/\b(sick leave|medical|illness|pregnan\w*|parental leave|surgery|therapy|therapist|mental health|burn(ed|t)? ?out)\b/i, "It is about someone’s health."],
  [/\b((got|getting|be|being|been) fired|laid off|layoffs?|performance (review|plan)|disciplinary|resign(ed|ing|ation)|quitting)\b/i, "It is about someone’s job."],
  [/\b(confidential|off the record|between (you and me|us)|(don['’]?t|do not) (tell|share|repeat)|keep (this|it) (private|quiet|to (yourself|ourselves)))\b/i, "It was said in confidence."],
];
/** Why this is for its person to decide, in words they can read. Catches the plain cases; an agent says the rest with `unsure`. */
export const personal = (text: string): string | undefined => PERSONAL.find(([re]) => re.test(text))?.[1];
