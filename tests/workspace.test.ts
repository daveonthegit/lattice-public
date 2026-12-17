import { expect, test } from "vitest";
import type { LandingView } from "../convex/web";
import { groupLandings } from "../web/src/workspace";

function landing(id: number, fields: Partial<LandingView> = {}): LandingView {
  return {
    landingId: String(id), login: "owner", actor: "owner/github", agent: "github",
    repo: "repo-" + id, prUrl: "https://github.com/example/repo-" + id + "/pull/3",
    prRef: "repo-" + id + "#3", whatExists: "chore(agents): install Lattice hooks",
    auto: true, landedAt: id * 60000, files: [], ...fields,
  };
}

test("rollouts preserve each source, with individual changes visible first", () => {
  const batch = [landing(3), landing(2), landing(1)];
  const exception = landing(0, { whatExists: "Fix callback retries" });
  const rows = [batch[1], exception, batch[0], batch[2]];
  expect(groupLandings(rows, new Set())).toEqual([[exception], batch]);
  expect(rows[0]).toBe(batch[1]);
});

test("same title alone cannot hide a change or an outstanding request", () => {
  const exceptions = [
    landing(5, { actor: "owner/cli" }), landing(6, { login: "other" }),
    landing(7, { auto: false }), landing(8, { intentId: "i123" }),
    landing(9), landing(10), landing(11, { whatExists: "chore(agents): update Lattice hooks" }),
    landing(500),
  ];
  const batch = [landing(2), landing(3), landing(4)];
  const refs = new Set(["i123", landing(9).prUrl, landing(10).prRef]);
  const groups = groupLandings([...exceptions, ...batch], refs);
  expect(groups.map(g => g.length)).toEqual([...exceptions.map(() => 1), 3]);
  expect(groups.flat().map(l => l.landingId).sort()).toEqual([...exceptions, ...batch].map(l => l.landingId).sort());
});

test("repeated work in one repository or unrelated features stay separate", () => {
  for (const fields of [{ repo: "single" }, { whatExists: "Enable checkout" }]) {
    const rows = [3, 2, 1].map(n => landing(n, fields));
    expect(groupLandings(rows, new Set()).map(g => g.length)).toEqual([1, 1, 1]);
  }
  expect(groupLandings([landing(1), landing(2)], new Set())).toHaveLength(2);
});
