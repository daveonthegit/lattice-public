// Repeated entries shown as one row: only exact repeats, never anything that
// needs reading, and every original still behind its row.
import { describe, expect, test } from "vitest";
import { foldRuns, groupLog, groupNews, groupSent, isOpen, toggled, type LogEntry, type Note, type Sent } from "../web/src/groups";

const NOON = new Date(2026, 4, 12, 12).getTime(), S = 1000;
const did = (n: number, more: Partial<LogEntry> = {}): LogEntry => ({ id: `e${n}`, at: NOON - n * 300, by: "sam-demo/cli", op: "item.finished", state: "done", text: "Marked done", projectId: "reader", item: { id: `i${n}`, title: `Task ${n}` }, ...more });
const batch = (n: number, from = 0, more: Partial<LogEntry> = {}) => Array.from({ length: n }, (_, k) => did(from + k, more));
const sizes = (log: LogEntry[]) => groupLog(log).map((g) => (g.bulk ? g.rows.length : -g.rows.length));

describe("bulk changes in the record", () => {
  test("twenty completions in six seconds are one row, also when they come in two parts", () => {
    const first = batch(13), second = batch(7, 13);
    expect(sizes(first)).toEqual([13]);
    const both = groupLog([...first, ...second]);
    expect(both).toHaveLength(1);
    expect(both[0]!.rows.map((r) => r.id)).toEqual([...first, ...second].map((r) => r.id));
  });
  test("two are not many, and three about one assignment are not three assignments", () => {
    expect(sizes(batch(2))).toEqual([-1, -1]);
    expect(sizes(batch(3))).toEqual([3]);
    expect(sizes(batch(3, 0, { item: { id: "one", title: "One" } }))).toEqual([-3]);
  });
  test("another person, agent, project, action, state, day or minute begins another row", () => {
    for (const other of [{ by: "sam-demo/codex" }, { by: "alex-demo/cli" }, { projectId: "web" }, { op: "item.move" }, { state: "ready" }, { at: NOON - 62 * S }, { at: NOON - 24 * 3600 * S }] as Array<Partial<LogEntry>>) {
      const older = batch(3, 3, other).map((e, k) => (other.at ? { ...e, at: other.at! - k } : e));
      expect(sizes([...batch(3), ...older]), JSON.stringify(other)).toEqual([3, 3]);
    }
    const close = [...batch(3), { ...did(9), at: did(2).at - 60 * S }];
    expect(sizes(close)).toEqual([4]);
  });
  test.each(["item.report", "project.item.handoff", "item.takeover", "item.offer", "item.release", "item.drop", "item.reopen"])("%s is never put together with others", (op) => {
    expect(sizes(batch(5, 0, { op }))).toEqual([-1, -1, -1, -1, -1]);
  });
  test("work that became blocked stays by itself", () => { expect(sizes(batch(4, 0, { op: "project.item.updated", state: "blocked" }))).toEqual([-1, -1, -1, -1]); });
  test("a report between two batches keeps its place and splits them", () => {
    const report = did(3, { op: "item.report", said: true, text: "Needs a decision" }), log = [...batch(3), report, ...batch(3, 4)];
    const groups = groupLog(log);
    expect(groups.map((g) => g.rows.length)).toEqual([3, 1, 3]);
    expect(groups[1]!.rows[0]).toBe(report);
  });
  test("nothing is lost or repeated by grouping", () => {
    const log = [...batch(5), did(5, { op: "item.report" }), did(6, { item: { id: "a", title: "A" } }), did(7, { item: { id: "a", title: "A" }, op: "item.report" }), ...batch(9, 8)];
    expect(groupLog(log).flatMap((g) => g.rows)).toEqual(log);
  });
});

test("the same line again and again in one history is one line, and reports stay apart", () => {
  const same = batch(4, 0, { op: "project.item.updated", text: "Changed its details", state: "ready" }), said = batch(2, 4, { op: "item.report", text: "Still going", said: true });
  expect(foldRuns([...same, ...said]).map((g) => g.length)).toEqual([4, 1, 1]);
});

describe("one question to several people", () => {
  const ask = (id: string, to: string, more: Partial<Sent> = {}): Sent => ({ id, from: "alex-demo", to, text: "Friday?", at: NOON, can: "withdraw", ...more });
  test("is one card with everyone on it, also those who answered", () => {
    const open = [ask("a", "jordan-demo")], answered = [ask("b", "sam-demo", { at: NOON + 500, can: "none" })];
    expect(groupSent(open, answered).map((g) => g.map((x) => [x.id, x.can]))).toEqual([[["a", "withdraw"], ["b", "none"]]]);
  });
  test("other words, another assignment, the same person again or a later minute is another card", () => {
    for (const other of [{ text: "Friday? " }, { about: { id: "x" } }, { to: "jordan-demo" }, { at: NOON + 61 * S }]) expect(groupSent([ask("a", "jordan-demo"), ask("b", "sam-demo", other)]), JSON.stringify(other)).toHaveLength(2);
  });
  test("a group nobody waits for any more is not shown as waiting", () => { expect(groupSent([], [ask("b", "sam-demo", { can: "none" })])).toEqual([]); });
});

test("reading many repositories is one piece of news a day, and a failure stays by itself", () => {
  const note = (id: string, more: Partial<Note> = {}): Note => ({ id, kind: "source", by: "lattice/auto", at: NOON, ...more });
  const groups = groupNews([note("1"), note("2"), note("x", { needsYou: true }), note("f", { kind: "source_failed" }), note("3"), note("4", { at: NOON - 24 * 3600 * S })]);
  expect(groups.map((g) => g.map((n) => n.id))).toEqual([["1", "2", "3"], ["x"], ["f"], ["4"]]);
});

test("an open row stays open when a newer or an older entry joins it, and closes as a whole", () => {
  const rows = batch(3), open = toggled(new Set(), rows), more = [did(-1), ...rows, did(3)];
  expect(isOpen(open, more)).toBe(true);
  expect(isOpen(toggled(open, more), more)).toBe(false);
});
