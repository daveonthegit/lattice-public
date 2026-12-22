// What the safeguard rules mean, apart from storage: levels, the built-in
// checks, what a guard must prove before it may do more, and honest wording
// about what can really be enforced.
import type { Doc } from "../_generated/dataModel";

export type Guard = Doc<"guards">;
export type GuardLevel = Guard["level"];
export const LEVELS = ["observe", "advise", "fix", "block"] as const;
export const LEVEL_NAME: Record<GuardLevel, string> = {
  proposed: "Proposed", observe: "Counts only", advise: "Advises", fix: "Fixes by itself", block: "Blocks", retired: "Retired",
};
/** The stronger the method, the less anyone has to remember. A document is the last choice. */
export const METHODS = ["architecture", "type", "lint", "test", "formal", "doc"] as const;
export const METHOD_NAME: Record<string, string> = {
  architecture: "Make the mistake impossible", type: "A type the compiler checks", lint: "A rule that reads the change", test: "A test that fails", formal: "A machine-checked model", doc: "A written reminder",
};

export interface Builtin { id: string; name: string; does: string; reads: "diff" | "run" | "report" | "github" }
export const BUILTINS: Builtin[] = [
  { id: "break_once", name: "New tests fail without the change", does: "Runs each new or changed test against the code before the change. A test that passes there proves nothing.", reads: "run" },
  { id: "clean_runs", name: "Three clean passes", does: "Runs the same tests three times with no retries.", reads: "run" },
  { id: "tests_kept", name: "Existing tests are kept", does: "Finds deleted tests, skipped tests and removed assertions.", reads: "diff" },
  { id: "commands", name: "The repository’s own checks pass", does: "Runs the commands in the repository profile, including its invariants.", reads: "run" },
  { id: "bounds", name: "Areas stay apart", does: "Finds new imports across a boundary the repository declared.", reads: "diff" },
  { id: "silenced", name: "No silenced warnings", does: "Finds new comments that turn a type or lint warning off.", reads: "diff" },
  { id: "packages", name: "New packages are pointed out", does: "Lists packages the change adds, so someone decides about each.", reads: "diff" },
  { id: "blast", name: "Size of the change", does: "Measures how much changed, how many files depend on it, and whether it touches a risky place.", reads: "diff" },
  { id: "debt", name: "Debt left behind", does: "Counts new TODO and FIXME notes, and functions that became much longer.", reads: "diff" },
  { id: "ui_proof", name: "Visible changes are shown", does: "Asks for pictures when files that draw the interface changed.", reads: "report" },
  { id: "review", name: "Independent review of this revision", does: "Someone other than the author read exactly this revision. New commits need a new look.", reads: "github" },
];

export const INDEPENDENT = 2;
/** The same mistake, corrected on different changes. Two of them is a pattern. */
export function recurring(rows: Doc<"corrections">[]) {
  const by = new Map<string, Doc<"corrections">[]>();
  for (const r of rows) by.set(r.cause, [...(by.get(r.cause) ?? []), r]);
  return [...by].map(([cause, list]) => ({ cause, list: list.sort((a, b) => a.at - b.at), independent: new Set(list.map((r) => `${r.repo} ${r.ref}`)).size }))
    .filter((x) => x.independent >= INDEPENDENT).sort((a, b) => b.independent - a.independent);
}

/** How a trial went, for someone who may not know how many mistakes it was tried on. */
type Outcome = Omit<NonNullable<Guard["trial"]>, "caughtPast" | "totalPast" | "passedFixed" | "totalFixed"> & { misses: boolean; complains: boolean };

/** Why a guard may not go to `to` yet. Empty means it may. */
export function missingFor(g: Pick<Guard, "level" | "rule" | "command" | "method" | "ladder"> & { trial?: Guard["trial"] | Outcome }, to: GuardLevel, hits: Doc<"guard_hits">[]): string[] {
  if (to === "retired" || to === "proposed") return [];
  const from = g.level === "proposed" || g.level === "retired" ? -1 : LEVELS.indexOf(g.level as "observe");
  const at = LEVELS.indexOf(to as "observe");
  const out: string[] = [];
  if (!g.rule && !g.command) return at === 0 ? [] : ["This is written advice. It has nothing to run, so it can only be shown."];
  if (at <= from) return []; // doing less never needs proof
  if (at - from > 1 && !(to === "block" && g.level === "advise")) out.push(`“${LEVEL_NAME[LEVELS[from + 1]!]}” comes first.`);
  if (to === "fix" && !g.rule?.fix) out.push("It has no replacement with a single right answer, so it cannot fix anything by itself.");
  if (at >= 1) {
    const t = g.trial;
    if (!t) out.push("It has not been tried yet. Run lattice-guard prove.");
    else {
      if ("misses" in t) {
        if (t.misses) out.push("It misses some of the mistakes it was made for.");
        if (t.complains) out.push("It still complains about some corrected examples.");
      } else if (t.caughtPast < t.totalPast) out.push(`It misses ${t.totalPast - t.caughtPast} of the ${t.totalPast} mistakes it was made for.`);
      if (!("misses" in t) && t.passedFixed < t.totalFixed) out.push(`It still complains about ${t.totalFixed - t.passedFixed} corrected ${t.totalFixed - t.passedFixed === 1 ? "example" : "examples"}.`);
      if (!t.brokeOnce) out.push("It was not shown to fail on the mistake.");
      if (t.cleanRuns < 3) out.push(`It passed cleanly ${t.cleanRuns} of 3 times.`);
      if (at >= 2 && !t.newStopped) out.push("It was not shown to stop a new violation while leaving old ones alone.");
    }
  }
  if (at >= 2) {
    const wrong = hits.filter((h) => h.wrong).length;
    if (wrong) out.push(`${wrong} of ${hits.length} times it was wrong. Correct the rule and try it again.`);
  }
  return out;
}

/** What "block" really does here. Never claims more than GitHub confirms. */
export function enforcement(level: GuardLevel, required: boolean | undefined): { real: boolean; text: string } {
  if (level !== "block") return { real: false, text: { proposed: "Does nothing until a person starts it.", observe: "Counts what it would have said. Nobody is interrupted.", advise: "Tells the agent. Nothing is stopped.", fix: "Changes the line itself, and says so. Nothing is stopped.", retired: "Off." }[level] };
  if (required) return { real: true, text: "GitHub refuses to merge while this fails." };
  return { real: false, text: required === false ? "Fails the check, but GitHub would still merge: lattice-safeguards is not a required check on this repository." : "Fails the check. Whether GitHub refuses the merge is not known yet." };
}

export interface Rule { paths: string[]; pattern: string; message: string; fix?: string }
/** A rule the runner can use, or why it cannot. */
export function badRule(r: Rule): string | null {
  if (!r.pattern || r.pattern.length > 400) return "The pattern must be 1 to 400 characters.";
  // Nested repeats can take minutes on one line; the runner reads every changed line.
  if (/\([^)]*[+*][^)]*\)\s*[+*{]/.test(r.pattern)) return "The pattern repeats a repeat, which can hang. Write it more simply.";
  try { new RegExp(r.pattern); } catch { return "The pattern is not a valid regular expression."; }
  if (new RegExp(r.pattern).test("")) return "The pattern matches an empty line, so it would match everything.";
  if (!r.paths.length || r.paths.length > 20) return "Name 1 to 20 paths, such as src/**/*.ts.";
  if (!r.message.trim()) return "Say what to do instead.";
  return null;
}

/** Checks and people a change needs, by how risky it is. */
export function needsFor(risk: "low" | "normal" | "high"): string[] {
  const base = ["tests_kept", "silenced"];
  if (risk === "low") return base;
  const normal = [...base, "commands", "break_once", "clean_runs", "bounds", "review"];
  return risk === "normal" ? normal : [...normal, "blast", "packages"];
}
