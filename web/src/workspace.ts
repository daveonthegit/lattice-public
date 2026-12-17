import type { LandingView } from "../../convex/web";

const ROLLOUT_WINDOW = 3 * 60 * 60 * 1000;

/** Presentation only. Keep every source and put standalone outcomes first. */
export function groupLandings(rows: LandingView[], refs: Set<string>): LandingView[][] {
  const latest = new Map<string, LandingView[]>();
  const groups: LandingView[][] = [];
  for (const row of [...rows].sort((a, b) => b.landedAt - a.landedAt)) {
    const requested = refs.has(row.prRef) || refs.has(row.prUrl) ||
      (row.intentId && refs.has(row.intentId));
    if (requested || !row.auto || !/^chore\((agents|hooks|lattice)\): .+/i.test(row.whatExists)) {
      groups.push([row]);
      continue;
    }
    const key = JSON.stringify([row.login, row.actor, row.whatExists]);
    const batch = latest.get(key);
    if (batch && batch[0].landedAt - row.landedAt <= ROLLOUT_WINDOW) {
      batch.push(row);
    } else {
      const next = [row];
      latest.set(key, next);
      groups.push(next);
    }
  }
  const singles: LandingView[][] = [];
  const rollouts: LandingView[][] = [];
  for (const group of groups) {
    if (group.length >= 3 && new Set(group.map(l => l.repo)).size === group.length) {
      rollouts.push(group);
    } else {
      for (const row of group) singles.push([row]);
    }
  }
  return singles.sort((a, b) => b[0].landedAt - a[0].landedAt).concat(rollouts);
}
