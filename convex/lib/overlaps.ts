import { isIgnoredFile, normalizeArea, normalizeFilePath } from "./sanitize";

export type OverlapReason = "file" | "branch" | "pr" | "area";

export interface OverlapCandidate {
  intentId: string;
  repo: string;
  branch?: string;
  prUrl?: string;
  files: string[];
  areas: string[];
}

export interface OverlapMatch {
  reason: OverlapReason;
  detail: string;
}

export function canonicalPair(
  idA: string,
  idB: string,
): { a: string; b: string } {
  return idA < idB ? { a: idA, b: idB } : { a: idB, b: idA };
}

export function makeOverlapKey(
  idA: string,
  idB: string,
  reason: OverlapReason,
  detail: string,
): { overlapKey: string; a: string; b: string } {
  const { a, b } = canonicalPair(idA, idB);
  return {
    overlapKey: `${a}::${b}::${reason}::${detail}`,
    a,
    b,
  };
}

export function findOverlapMatches(
  first: OverlapCandidate,
  second: OverlapCandidate,
  extraIgnores: string[] = [],
): OverlapMatch[] {
  if (first.intentId === second.intentId) return [];
  if (first.repo !== second.repo) return [];

  const matches: OverlapMatch[] = [];

  // 1. Shared touched files (ignoring lockfiles and configured ignores)
  const firstFiles = new Set(
    first.files
      .map(normalizeFilePath)
      .filter((f) => f.length > 0 && !isIgnoredFile(f, extraIgnores)),
  );
  const seenFiles = new Set<string>();
  for (const rawFile of second.files) {
    const file = normalizeFilePath(rawFile);
    if (!file || isIgnoredFile(file, extraIgnores)) continue;
    if (firstFiles.has(file) && !seenFiles.has(file)) {
      seenFiles.add(file);
      matches.push({ reason: "file", detail: file });
    }
  }

  // 2. Same branch
  if (first.branch && second.branch && first.branch === second.branch) {
    matches.push({ reason: "branch", detail: first.branch });
  }

  // 3. Same PR
  if (first.prUrl && second.prUrl && first.prUrl === second.prUrl) {
    matches.push({ reason: "pr", detail: first.prUrl });
  }

  // 4. Shared area label (within the same repo)
  const firstAreas = new Set(
    first.areas.map(normalizeArea).filter((a) => a.length > 0),
  );
  const seenAreas = new Set<string>();
  for (const rawArea of second.areas) {
    const area = normalizeArea(rawArea);
    if (!area) continue;
    if (firstAreas.has(area) && !seenAreas.has(area)) {
      seenAreas.add(area);
      matches.push({ reason: "area", detail: area });
    }
  }

  return matches;
}
