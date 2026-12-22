// Spotting two assignments that look like the same work, from words alone.
// It only ever raises a question; nobody is stopped by a word match.
const SMALL = new Set(
  "a an and are as at be before after by for from has have in into is it its of on or so that the their them then this to up when where which with without new add make do does use using".split(" "),
);

const stem = (w: string) =>
  w.length > 5 ? w.replace(/(ations|ation|ings|ing|ers|ies|ed|es|er|s)$/, "") : w.replace(/s$/, "");

export function words(text: string): Set<string> {
  return new Set(
    text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 1 && !SMALL.has(w)).map(stem),
  );
}

const shared = (a: Set<string>, b: Set<string>) => [...a].filter((w) => b.has(w)).length;

export interface Comparable {
  title: string;
  repo?: string;
  labels: string[];
}

export const CLOSE = 0.6;

/** 0..1. Titles carry it; the same area adds a little, another repository takes some away. */
export function closeness(a: Comparable, b: Comparable): number {
  const x = words(a.title), y = words(b.title);
  if (x.size < 2 || y.size < 2) return x.size > 0 && x.size === y.size && shared(x, y) === x.size ? 1 : 0;
  let score = (2 * shared(x, y)) / (x.size + y.size);
  if (a.labels.some((l) => b.labels.includes(l))) score += 0.1;
  if (a.repo && b.repo && a.repo !== b.repo) score *= 0.7;
  return Math.min(1, score);
}

/** How well `query` words are covered by a text: used to suggest reading for a task. */
export function coverage(query: Set<string>, text: Set<string>): number {
  return query.size === 0 ? 0 : shared(query, text) / query.size;
}
