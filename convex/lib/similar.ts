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

// A long list is compared with itself, so the words of one title are only found once.
const seen = new WeakMap<object, { title: string; words: Set<string> }>();
function wordsOf(x: Comparable): Set<string> {
  const had = seen.get(x);
  if (had?.title === x.title) return had.words;
  const found = words(x.title);
  seen.set(x, { title: x.title, words: found });
  return found;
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
  const x = wordsOf(a), y = wordsOf(b);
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

/** How well a name fits: 0 is the name itself, 3 a word somewhere inside it, 9 not at all. */
export function fit(name: string, q: string): number {
  const text = name.toLowerCase(), want = q.toLowerCase().trim();
  if (text === want) return 0;
  if (text.startsWith(want)) return 1;
  const words = want.split(/\s+/).filter(Boolean);
  if (words.every((w) => text.split(/[^\p{L}\p{N}]+/u).some((x) => x.startsWith(w)))) return 2;
  if (words.every((w) => text.includes(w))) return 3;
  // One wrong, missing or extra letter in a longer word still finds it.
  return words.every((w) => text.split(/[^\p{L}\p{N}]+/u).some((x) => x.startsWith(w) || (w.length > 3 && [-1, 0, 1].some((d) => slip(w, x.slice(0, w.length + d)))))) ? 4 : 9;
}
function slip(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let n = 0;
  while (n < a.length && a[n] === b[n]) n++;
  return a.slice(n + 1) === b.slice(n + 1) || a.slice(n) === b.slice(n + 1) || a.slice(n + 1) === b.slice(n);
}
