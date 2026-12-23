import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = (name: string) => readFileSync(new URL(`../web/src/${name}`, import.meta.url), "utf8");
const names = (block: string) => Object.fromEntries([...block.matchAll(/--([\w-]+):\s*(#[0-9a-f]{6})\b/g)].map((m) => [m[1]!, m[2]!]));
const [first = "", second = ""] = css("tokens.css").split("@media (prefers-color-scheme: dark) {");
const light = names(first), dark = { ...light, ...names(second.split("@media")[0]!) };

const light1 = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
const contrast = (a: string, b: string) => { const [x, y] = [light1(a), light1(b)].sort((m, n) => n - m); return (x! + 0.05) / (y! + 0.05); };

/** Text on what it stands on, as the pages use them. */
const TEXT: Array<[string, string[]]> = [
  ["fg", ["bg", "panel", "raised", "hover", "sel", "mine", "btn", "btn-hover", "pop", "pop-hover", "well", "thumb"]],
  ["fg-2", ["bg", "panel", "raised", "hover", "sel", "fill", "side-bg"]],
  ["fg-3", ["bg", "panel", "raised", "hover", "sel", "fill", "side-bg", "well"]],
  ["link", ["bg", "panel", "raised", "mine", "sel", "pop"]],
  ["mine-fg", ["mine"]], ["info-fg", ["info-bg", "mine-strong"]], ["on-accent", ["accent-btn"]], ["on-fg", ["fg"]],
  ["warn", ["bg", "panel", "raised", "sel"]], ["warn-fg", ["warn-bg"]], ["good-fg", ["good-bg"]],
  ["bad", ["bg", "panel", "raised"]], ["bad-fg", ["bad-bg", "pop"]], ["fg", ["bad-bg", "good-bg", "warn-bg", "note-bg"]],
  ["av-1-fg", ["av-1"]], ["av-2-fg", ["av-2"]], ["av-3-fg", ["av-3"]],
  ["on-tile", ["tile-1", "tile-2", "tile-3", "tile-4", "tile-5"]],
];

describe("the look", () => {
  it.each([["light", light], ["dark", dark]] as const)("keeps text readable in the %s look", (_look, t) => {
    const low = TEXT.flatMap(([ink, grounds]) => grounds.map((g) => [ink, g, t[ink] && t[g] ? contrast(t[ink]!, t[g]!) : 0] as const)).filter(([, , c]) => c < 4.5);
    expect(low.map(([ink, g, c]) => `${ink} on ${g}: ${c.toFixed(2)}`)).toEqual([]);
  });
  it("gives the dark look its own value for every ground and ink", () => {
    const own = names(second.split("@media")[0]!);
    expect(TEXT.flatMap(([ink, grounds]) => [ink, ...grounds]).filter((n) => !own[n] && n !== "on-accent")).toEqual([]);
  });
  it.each(["lattice.css", "stack.css", "app.css", "theme.css", "project.css"])("%s names colours by their job", (file) => {
    // Black in a mask is a shape, not a colour.
    const rest = css(file).replace(/(-webkit-)?mask(-image)?:[^;}]*/g, "").replace(/url\("[^"]*"\)/g, "");
    expect(rest.match(/#[0-9a-f]{3,8}\b(?![^{}]*\{)|rgba?\(/gi) ?? []).toEqual([]);
  });
});
