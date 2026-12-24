// Did the work cover the whole request? A brief that lists several things, or
// names a screen, is closed part by part: each part needs evidence of its own,
// from the place it names. Every way of closing an assignment asks here.
import type { Doc } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { sanitizeOneLine } from "./sanitize";
import { MAX_DESCRIPTION } from "./constants";

type Item = Doc<"work_items">;
export type Evidence = NonNullable<Item["evidence"]>[number];
export interface Part { n: number; text: string; where?: string }
export type PartState = "shown" | "missing" | "partial" | "wrong_place" | "unclear" | "unchecked";

const ENTRY = /^(\s*)(?:[-*+•]|\d{1,3}[.)])\s+(?:\[[ xX]\]\s+)?(\S.*)$/;
const SCREEN = /(?:^|\|)[\s*_]*(?:screens?|where)[\s*_]*:[\s*_]*([^|\n]+)/i;
/** Lists under these headings describe the request; they are not things to deliver. */
const ASIDE = /^(?:steps|repro|reproduction|sources?|related|links|background|out of scope|not goals|non-goals)\b/i;

const bare = (s: string) => s.replace(/[*_`]+/g, "").replace(/\s+/g, " ").trim();
const words = (s: string) => s.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const names = (text: string, name: string) => name !== "" && ` ${text} `.includes(` ${name} `);

/** What a brief asks for, one by one. Empty when it is one thing with no named screen. */
export function partsOf(title: string, brief?: string): Part[] {
  const entries: Array<{ text: string; /** The heading above it. */ under: string; indent: number; screens: string[] }> = [];
  const named: string[] = [];
  let screens: string[] = [], under = "", aside = false, open = false;
  for (const line of (brief ?? "").split("\n")) {
    if (!line.trim()) continue;
    const entry = ENTRY.exec(line), body = bare(entry?.[2] ?? line);
    const last = entries.at(-1);
    if (!entry && (/^\s*#/.test(line) || body.endsWith(":"))) {
      under = body.replace(/^#+\s*/, "").replace(/:$/, "");
      aside = ASIDE.test(under);
      open = false;
      continue;
    }
    const screen = SCREEN.exec(entry?.[2] ?? line)?.[1];
    if (screen) {
      screens = screen.split(/\s[—–-]\s|[(.]/)[0]!.split(/[,;]/).map(bare).filter((s) => words(s));
      named.push(...screens);
      open = false;
      continue;
    }
    if (aside && (entry || /^\s/.test(line))) continue;
    if (!entry) aside = false;
    const indent = entry?.[1]?.length ?? /^\s*/.exec(line)![0].length;
    // A deeper entry, or an indented line, says more about the one above it.
    if (last && open && indent > last.indent) last.text += ` ${body}`;
    else if (entry) { entries.push({ text: body, under, indent, screens }); open = true; }
    else open = false;
  }
  if (entries.length < 2 && !named.length) return [];
  const from = entries.length ? entries : [{ text: bare(title), under: "", screens: named }];
  // A screen that no listed entry belongs to was still asked for.
  const loose = entries.length ? named.filter((s) => !entries.some((e) => e.screens.includes(s))) : [];
  const parts = [...from, ...(loose.length ? [{ text: bare(title), under: "", screens: loose }] : [])].flatMap(({ text: own, under, screens }): Array<Omit<Part, "n">> => {
    const text = under ? `${under} — ${own}` : own;
    if (screens.length) return [...new Set(screens)].map((where) => ({ text, where }));
    const place = /^([^:]{1,60}):\s+\S/.exec(own)?.[1];
    return [place && words(place) ? { text, where: place } : { text }];
  });
  const seen = new Set<string>();
  return parts.filter((p) => { const k = keyOf(p); return !seen.has(k) && !!seen.add(k); }).map((p, i) => ({ n: i + 1, ...p }));
}

const keyOf = (p: { text: string; where?: string }) => `${p.where ?? ""}\n${p.text}`;
/** Evidence belongs to the words it was given for: when they change, it no longer counts. */
export const isFor = (e: Evidence, p: Part) => e.part === p.text && e.place === p.where;

function judge(part: Part, all: Part[], e?: Evidence): PartState {
  if (!e) return "missing";
  if (e.unchecked) return "unchecked";
  if (e.left) return "partial";
  const said = words(e.where);
  if (part.where) {
    const own = words(part.where);
    if (!names(said, own)) return "wrong_place";
    // "Home settings" does not prove "Home" when both were asked for.
    const others = all.flatMap((p) => (p.where ? [words(p.where)] : []));
    return others.some((o) => o !== own && !names(own, o) && names(said, o)) ? "unclear" : "shown";
  }
  return names(words(part.text), said) ? "shown" : "unclear";
}

export interface Coverage {
  parts: Array<Part & { state: PartState; evidence?: Pick<Evidence, "where" | "shows" | "ref" | "left" | "by" | "at" | "sha" | "unchecked" | "before" | "after"> }>;
  /** The brief was longer than Lattice keeps, so part of the request is not here. */
  cut: boolean;
  /** One line for each thing that stands in the way of "done". */
  unresolved: string[];
}

export function coverageOf(item: Pick<Item, "title" | "description" | "evidence">, openQuestions: string[] = []): Coverage {
  const all = partsOf(item.title, item.description);
  const cut = item.description?.length === MAX_DESCRIPTION && item.description.endsWith("…");
  const parts = all.map((p) => {
    const e = item.evidence?.find((x) => isFor(x, p));
    return { ...p, state: judge(p, all, e), ...(e ? { evidence: { where: e.where, shows: e.shows, ref: e.ref, left: e.left, by: e.by, at: e.at, sha: e.sha, ...(e.unchecked ? { unchecked: e.unchecked } : {}), ...(e.before && e.after ? { before: e.before, after: e.after } : {}) } } : {}) };
  });
  const lines = parts.filter((p) => p.state !== "shown").map((p) => {
    const name = `Part ${p.n}${p.where ? ` on ${sanitizeOneLine(p.where, 60)}` : ""} (“${sanitizeOneLine(p.text, 80)}”)`;
    if (p.state === "unchecked") return `${name} was not checked: ${p.evidence!.unchecked}.`;
    if (p.state === "missing") return `${name} has no evidence.`;
    if (p.state === "partial") return `${name} is only partly there: ${p.evidence!.left}.`;
    if (p.state === "wrong_place") return `${name} was shown on “${p.evidence!.where}”, which is not where it was asked for.`;
    return p.where ? `${name} is unclear: “${p.evidence!.where}” names more than one place that was asked for.` : `${name} is unclear: it does not name “${p.evidence!.where}”. Name the place as the request does, or ask which one was meant.`;
  });
  return { parts, cut, unresolved: [
    ...(cut ? ["The request was cut when it was saved, so its end is missing here. Get the whole text and save it in shorter form, or split it."] : []),
    ...lines,
    ...(parts.length || cut ? openQuestions.map((id) => `Question ${id} about it is still open.`) : []),
  ] };
}

type Db = { db: QueryCtx["db"] };
async function asksAbout(ctx: Db, item: Pick<Item, "tenant" | "itemId" | "linkedAskIds">) {
  const all = await ctx.db.query("asks").withIndex("by_tenant_state", (q) => q.eq("tenant", item.tenant)).collect();
  return all.filter((a) => a.state !== "withdrawn" && (a.ref === item.itemId || item.linkedAskIds.includes(a.askId))).sort((a, b) => a.createdAt - b.createdAt);
}

export async function coverageFor(ctx: Db, item: Item): Promise<Coverage & { openQuestions: string[] }> {
  const openQuestions = (await asksAbout(ctx, item)).filter((a) => a.state === "open" || a.state === "counter").map((a) => a.askId);
  return { ...coverageOf(item, openQuestions), openQuestions };
}

/** The request as whoever does it has to read it: every part, and what was asked and answered since. */
export async function requestFor(ctx: Db, item: Item, login: string) {
  const asks = await asksAbout(ctx, item), c = coverageOf(item, asks.filter((a) => a.state === "open" || a.state === "counter").map((a) => a.askId));
  // Questions between other people are counted in `unresolved`, not quoted.
  const followUps = asks.filter((a) => a.to === "@all" || a.to === login || a.fromLogin === login)
    .map((a) => ({ id: a.askId, from: a.fromLogin, to: a.to, state: a.state, text: a.text, reply: a.counterText ?? a.replyText }));
  return {
    ...(c.parts.length ? { parts: c.parts, evidenceNeeded: "Each part needs its own evidence, from the place it names. Something shared seen on one screen does not prove another." } : {}),
    ...(c.unresolved.length ? { unresolved: c.unresolved } : {}),
    ...(followUps.length ? { followUps } : {}),
  };
}

/** A link a page may offer to open. */
export const PICTURE = /^https:\/\/[a-z0-9.-]+(?::\d+)?\/[^\s<>"']*$/i;

export const EVIDENCE_ABOUT = "What proves each part: {part: its number, where: the screen or place you checked, shows: what it does there, ref: link or file (optional), left: what is still missing (optional), before and after: links to pictures of a screen (optional)}. For a part that could not be checked: {part, unchecked: why}";

/** Puts new evidence with what was given before, or says what is wrong with it. */
export function withEvidence(item: Pick<Item, "title" | "description" | "evidence">, rows: Array<Record<string, unknown>> | undefined, by: string, at: number, sha?: string): { evidence?: Evidence[] } | { wrong: string } {
  if (!rows) return { evidence: item.evidence };
  const parts = partsOf(item.title, item.description);
  if (!parts.length) return { wrong: "This assignment is one thing, so it has no numbered parts. Say what exists in the text instead." };
  let evidence = (item.evidence ?? []).filter((e) => parts.some((p) => isFor(e, p)));
  for (const r of rows) {
    const part = parts.find((p) => p.n === Number(r.part));
    if (!part) return { wrong: `There is no part ${String(r.part).slice(0, 20)}. It has parts 1 to ${parts.length}.` };
    const extra = Object.keys(r).find((k) => !["part", "where", "shows", "ref", "left", "unchecked", "before", "after"].includes(k));
    if (extra) return { wrong: `Evidence has no “${extra.slice(0, 40)}”.` };
    const text = (k: string) => (typeof r[k] === "string" ? sanitizeOneLine(r[k] as string) : "");
    for (const [k, max] of [["where", 120], ["shows", 280], ["ref", 300], ["left", 280], ["unchecked", 200], ["before", 400], ["after", 400]] as const) {
      if (r[k] !== undefined && typeof r[k] !== "string") return { wrong: `“${k}” for part ${part.n} must be text.` };
      if (text(k).length > max) return { wrong: `“${k}” for part ${part.n} is longer than ${max} characters.` };
    }
    const only = (e: Evidence) => { evidence = [...evidence.filter((x) => !isFor(x, part)), e]; };
    if (r.unchecked !== undefined) {
      if (!words(text("unchecked"))) return { wrong: `Say why part ${part.n} could not be checked.` };
      if (["shows", "left", "before", "after"].some((k) => text(k))) return { wrong: `Part ${part.n} is either shown or not checked, not both.` };
      only({ part: part.text, place: part.where, where: text("where") || part.where || "", shows: "", unchecked: text("unchecked").replace(/[.\s]+$/, ""), by, at, ...(sha ? { sha } : {}) });
      continue;
    }
    if (!text("before") !== !text("after")) return { wrong: `Part ${part.n} needs both pictures, before and after.` };
    if (["before", "after"].some((k) => text(k) && !PICTURE.test(text(k)))) return { wrong: `The pictures for part ${part.n} must be https links.` };
    if (!words(text("where")) || !text("shows")) return { wrong: `Part ${part.n} needs “where” you checked it and what it “shows” there.` };
    only({
      part: part.text, place: part.where, where: text("where"), shows: text("shows"), ...(text("ref") ? { ref: text("ref") } : {}), ...(text("left") ? { left: text("left") } : {}), ...(text("before") ? { before: text("before"), after: text("after") } : {}), by, at, ...(sha ? { sha } : {}),
    });
  }
  return { evidence };
}

export const some = (n: number, of: number) => `${n} of ${of} ${of === 1 ? "part" : "parts"}`;
export const unshown = (c: Coverage) => c.parts.filter((p) => p.state !== "shown").length;
/** What was asked for and nobody checked, in words that still say it after the merge. */
export const gapsOf = (c: Coverage) => c.parts.filter((p) => p.state === "unchecked").map((p) => `${sanitizeOneLine(p.text, 100)}: ${p.evidence!.unchecked}`);
/** Everything asked for that was not shown when the work was closed. */
export const leftOpen = (c: Coverage) => c.parts.filter((p) => p.state !== "shown").map((p) => `${sanitizeOneLine(p.text, 100)}: ${p.state === "unchecked" ? p.evidence!.unchecked : p.state === "partial" ? p.evidence!.left : "not shown"}`);
/** Nothing but gaps a person can know and accept stands in the way. */
export const onlyGaps = (c: Coverage) => !c.cut && c.unresolved.length > 0 && c.unresolved.length === gapsOf(c).length;
