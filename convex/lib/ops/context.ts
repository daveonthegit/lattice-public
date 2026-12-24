// What to know before starting an assignment. A person's page and an agent's
// pack are built from this one function, so both start from the same facts.
import type { Doc } from "../../_generated/dataModel";
import type { QueryCtx } from "../../_generated/server";
import { pagesFor, shutRepos } from "../access";
import { filesOf, samePlace } from "../coord";
import { coverage, words } from "../similar";
import { factsAbout } from "./fact";
import { talksAbout } from "./talk";
import type { Caller } from "./types";

type Page = Doc<"vault_pages">;
export interface PageRef { id: string; title: string; kind: string; repo: string; lead: string; minutes: number; status: Page["status"]; why?: string; changedAt: number }
export const pageRef = (p: Page): PageRef => ({ id: p.pageId, title: p.title, kind: p.kind, repo: p.repo, lead: p.lead, minutes: p.minutes, status: p.status, why: p.why, changedAt: p.changedAt });

export interface Pick { page: Page; because: string; score: number }

/** Reading for one assignment, best first, each with the reason it was picked. */
export function readingFor(item: Doc<"work_items">, files: string[], pages: Page[]): Pick[] {
  const want = words(`${item.title} ${item.labels.join(" ")}`);
  return pages.flatMap((page): Pick[] => {
    if (page.status === "superseded") return [];
    const here = !!item.repo && (page.repo === item.repo || page.citeRepos.includes(item.repo));
    const file = files.find((f) => page.codePaths.some((c) => samePlace(c.path, f) || f.startsWith(`${c.path}/`)));
    const covers = coverage(want, words(`${page.title} ${page.lead}`));
    const area = item.labels.find((l) => words(`${page.title} ${page.path}`).has([...words(l)][0] ?? "\n"));
    const project = page.projectId === item.projectId;
    let score = covers * 4 + (file ? 5 : 0) + (area ? 1.5 : 0) + (project ? 2 : 0);
    // The basics of the repository are worth reading even with no words in common.
    if (here && ["setup", "conventions"].includes(page.kind)) score += 1;
    if (!here && !project && covers < 0.5) return [];
    if (score < 1) return [];
    if (page.status === "stale" || page.status === "proposed") score *= 0.7;
    const because = file ? `Describes ${file.split("/").filter(Boolean).pop()}, which this changes`
      : covers >= 0.34 ? "Covers the same subject" : area ? `About ${area}` : project ? "Written for this project" : `The basics of ${page.repo}`;
    return [{ page, because, score }];
  }).sort((a, b) => b.score - a.score || a.page.minutes - b.page.minutes);
}

/** Safeguards on a repository that this person may open. One that also covers a closed repository is not named. */
export async function guardsFor(ctx: { db: QueryCtx["db"] }, c: { tenant: string; login: string; now: number }, repo?: string) {
  if (!repo) return [];
  const [all, shut] = await Promise.all([ctx.db.query("guards").withIndex("by_guardId", (q) => q.eq("tenant", c.tenant)).collect(), shutRepos(ctx, c, true)]);
  return all.filter((g) => g.repos.includes(repo) && !g.repos.some((r) => shut.has(r)) && ["observe", "advise", "fix", "block"].includes(g.level));
}

export async function briefFor(ctx: QueryCtx, c: Caller, item: Doc<"work_items">) {
  const [{ pages }, files, guards] = await Promise.all([pagesFor(ctx, c), filesOf(ctx, c.tenant, item.itemId), guardsFor(ctx, c, item.repo)]);
  const reading = readingFor(item, files.map((f) => f.path), pages).slice(0, 4);
  const talks = await talksAbout(ctx, c, item.itemId), known = await factsAbout(ctx, c, item.projectId, { title: `${item.title} ${item.labels.join(" ")}`, id: item.itemId, talks: talks.map((t) => t.id) });
  return {
    talks, known,
    reading: reading.map((r) => ({ ...pageRef(r.page), because: r.because })),
    readingMinutes: reading.reduce((n, r) => n + r.page.minutes, 0),
    guards: guards.map((g) => ({ id: g.guardId, title: g.title, remedy: g.remedy, level: g.level })),
  };
}
