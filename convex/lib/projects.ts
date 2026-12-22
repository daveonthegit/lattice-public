import {
  FENCE_END,
  FENCE_START,
  normalizeArea,
  normalizeLogin,
  normalizeRepo,
  sanitizeMultiLine,
  sanitizeOneLine,
} from "./sanitize";
import { MAX_DESCRIPTION } from "./constants";

export const PROJECT_CONTRACT_VERSION = "lattice-project/1";
export const PROJECT_SCHEMA_REVISION = "1.1.0";

export interface ProjectVision {
  summary?: string;
  purpose?: string;
  audience?: string;
  goals?: string[];
  principles?: string[];
  nonGoals?: string[];
  successMeasures?: string[];
}

export const VISION_ALLOWED_KEYS = new Set([
  "summary",
  "purpose",
  "audience",
  "goals",
  "principles",
  "nonGoals",
  "successMeasures",
]);

export function findUnsupportedFields(
  obj: Record<string, unknown>,
  allowed: Set<string>,
  prefix = "",
): string[] {
  const out: string[] = [];
  for (const k of Object.keys(obj)) {
    if (!allowed.has(k)) {
      out.push(prefix ? `${prefix}.${k}` : k);
    }
  }
  return out;
}

function normalizeVisionList(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const cleaned = raw
    .filter((x): x is string => typeof x === "string")
    .map((x) => sanitizeOneLine(x, 240))
    .filter((x) => x.length > 0)
    .slice(0, 20);
  return cleaned.length > 0 ? cleaned : undefined;
}

export function normalizeVisionInput(raw: unknown, prefix = "vision"): {
  vision?: ProjectVision;
  unsupportedFields: string[];
  invalid?: boolean;
} {
  if (raw === undefined) return { vision: undefined, unsupportedFields: [] };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { unsupportedFields: [], invalid: true };
  }
  const obj = raw as Record<string, unknown>;
  const unsupportedFields = findUnsupportedFields(obj, VISION_ALLOWED_KEYS, prefix);
  if (unsupportedFields.length > 0) {
    return { unsupportedFields };
  }
  const out: ProjectVision = {};
  if (typeof obj.summary === "string") {
    const s = sanitizeOneLine(obj.summary, 280);
    if (s) out.summary = s;
  }
  if (typeof obj.purpose === "string") {
    const p = sanitizeMultiLine(obj.purpose).trim();
    if (p) out.purpose = p.length > 2000 ? `${p.slice(0, 1999)}…` : p;
  }
  if (typeof obj.audience === "string") {
    const a = sanitizeMultiLine(obj.audience).trim();
    if (a) out.audience = a.length > 1000 ? `${a.slice(0, 999)}…` : a;
  }
  const goals = normalizeVisionList(obj.goals);
  if (goals) out.goals = goals;
  const principles = normalizeVisionList(obj.principles);
  if (principles) out.principles = principles;
  const nonGoals = normalizeVisionList(obj.nonGoals);
  if (nonGoals) out.nonGoals = nonGoals;
  const successMeasures = normalizeVisionList(obj.successMeasures);
  if (successMeasures) out.successMeasures = successMeasures;
  return { vision: out, unsupportedFields: [] };
}

export const PROJECT_STATUSES = ["active", "paused", "done", "archived"] as const;
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];

export const MILESTONE_STATUSES = ["planned", "active", "done", "dropped"] as const;
export type MilestoneStatus = (typeof MILESTONE_STATUSES)[number];

export const WORK_ITEM_STATES = [
  "backlog",
  "ready",
  "in_progress",
  "blocked",
  "in_review",
  "done",
  "dropped",
] as const;
export type WorkItemState = (typeof WORK_ITEM_STATES)[number];

export const PARTICIPATION_STATUSES = [
  "active_in_lattice",
  "unannounced_work",
  "no_recent_signal",
  "never_seen_in_lattice",
] as const;
export type ParticipationStatus = (typeof PARTICIPATION_STATUSES)[number];

export const COVERAGE_NOTE =
  "Absence of Lattice activity does not prove someone is inactive: their agent may not be connected to Lattice, or work may be local or in repos without webhook coverage.";

export const RECENT_AGENT_WINDOW_MS = 24 * 60 * 60 * 1000; // 24h

const SLUG_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const TARGET_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function normalizeSlug(raw: string): string | null {
  const cleaned = sanitizeOneLine(raw, 64).toLowerCase();
  if (!cleaned || !SLUG_RE.test(cleaned)) return null;
  return cleaned;
}

export function normalizeTargetDate(raw?: string): string | undefined | null {
  if (raw === undefined || raw === "") return undefined;
  const cleaned = sanitizeOneLine(raw, 16);
  if (!cleaned) return undefined;
  if (!TARGET_DATE_RE.test(cleaned)) return null;
  return cleaned;
}

export function normalizePriority(raw: unknown): number | null {
  if (raw === undefined || raw === null || raw === "") return 2;
  if (typeof raw === "number" && Number.isInteger(raw) && raw >= 0 && raw <= 3) {
    return raw;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim().toUpperCase();
    if (/^P?[0-3]$/.test(trimmed)) {
      return Number(trimmed.replace(/^P/, ""));
    }
  }
  return null;
}

export function priorityLabel(priority: number): string {
  return `P${Math.max(0, Math.min(3, Math.trunc(priority)))}`;
}

export function isProjectStatus(v: unknown): v is ProjectStatus {
  return typeof v === "string" && (PROJECT_STATUSES as readonly string[]).includes(v);
}

export function isMilestoneStatus(v: unknown): v is MilestoneStatus {
  return typeof v === "string" && (MILESTONE_STATUSES as readonly string[]).includes(v);
}

export function isWorkItemState(v: unknown): v is WorkItemState {
  return typeof v === "string" && (WORK_ITEM_STATES as readonly string[]).includes(v);
}

export function isClosedState(state: WorkItemState): boolean {
  return state === "done" || state === "dropped";
}

export function normalizeRepos(repos?: string[]): string[] {
  if (!repos) return [];
  return [...new Set(repos.map(normalizeRepo).filter((r) => r.length > 0))];
}

export function normalizeLabels(labels?: string[]): string[] {
  if (!labels) return [];
  return [...new Set(labels.map(normalizeArea).filter((l) => l.length > 0))];
}

export function normalizeExternalKey(raw?: string): string | undefined {
  if (!raw) return undefined;
  const cleaned = sanitizeOneLine(raw, 120);
  return cleaned || undefined;
}

export function normalizeDescription(raw?: string): string | undefined {
  if (!raw) return undefined;
  const cleaned = sanitizeMultiLine(raw).trim();
  if (!cleaned) return undefined;
  return cleaned.length > MAX_DESCRIPTION ? `${cleaned.slice(0, MAX_DESCRIPTION - 1)}…` : cleaned;
}

export function normalizeUrlList(urls?: string[]): string[] {
  if (!urls) return [];
  return [
    ...new Set(
      urls
        .map((u) => sanitizeOneLine(u, 240))
        .filter((u) => u.length > 0),
    ),
  ];
}

export function normalizeIdList(ids?: string[]): string[] {
  if (!ids) return [];
  return [
    ...new Set(
      ids
        .map((id) => sanitizeOneLine(id, 80))
        .filter((id) => id.length > 0),
    ),
  ];
}

export function normalizeLead(lead?: string): string | undefined {
  if (!lead) return undefined;
  const cleaned = normalizeLogin(lead);
  return cleaned || undefined;
}

export function compareWorkItems(
  a: { priority: number; rank: number; createdAt: number; itemId: string },
  b: { priority: number; rank: number; createdAt: number; itemId: string },
): number {
  return (
    a.priority - b.priority ||
    a.rank - b.rank ||
    a.createdAt - b.createdAt ||
    a.itemId.localeCompare(b.itemId)
  );
}

/**
 * Checks whether setting `itemId`'s dependencies to `nextDeps` introduces a cycle
 * given the current map of itemId -> dependsOn[].
 */
export function hasDependencyCycle(
  itemId: string,
  nextDeps: string[],
  graph: Map<string, string[]>,
): boolean {
  if (nextDeps.includes(itemId)) return true;
  const visited = new Set<string>();
  const stack = [...nextDeps];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (cur === itemId) return true;
    if (visited.has(cur)) continue;
    visited.add(cur);
    const deps = graph.get(cur) ?? [];
    for (const d of deps) {
      if (d === itemId) return true;
      if (!visited.has(d)) stack.push(d);
    }
  }
  return false;
}

export interface ParticipationInput {
  login: string;
  liveIntents: number;
  claimedItems: number;
  unannouncedCount: number;
  recentAgentCount: number;
  everSeenInLattice: boolean;
}

export function classifyParticipation(input: ParticipationInput): {
  status: ParticipationStatus;
  activityCertainty: "observed" | "unknown";
  summary: string;
} {
  if (input.unannouncedCount > 0) {
    return {
      status: "unannounced_work",
      activityCertainty: "observed",
      summary: `${input.unannouncedCount} unannounced GitHub ${input.unannouncedCount === 1 ? "record" : "records"} — agent may not be reporting to Lattice`,
    };
  }
  if (input.liveIntents > 0 || input.recentAgentCount > 0 || input.claimedItems > 0) {
    return {
      status: "active_in_lattice",
      activityCertainty: "observed",
      summary: "Recent Lattice activity observed",
    };
  }
  if (input.everSeenInLattice) {
    return {
      status: "no_recent_signal",
      activityCertainty: "unknown",
      summary: "No recent Lattice signal (status unknown — not proven inactive)",
    };
  }
  return {
    status: "never_seen_in_lattice",
    activityCertainty: "unknown",
    summary: "No Lattice agent seen yet (unknown — hooks/CLI may not be set up)",
  };
}

// ---------------------------------------------------------------------------
// Fenced text renderers (safe for agent context & terminal display)
// ---------------------------------------------------------------------------

function fence(lines: string[]): string {
  return [FENCE_START, ...lines.map((l) => sanitizeOneLine(l)), FENCE_END].join("\n");
}

export interface ProjectSummaryForText {
  projectId: string;
  name: string;
  status: string;
  repos: string[];
  counts: {
    total: number;
    ready: number;
    inProgress: number;
    blocked: number;
    done: number;
    unassigned: number;
    claimable: number;
  };
}

export function renderProjectsListText(
  tenant: string,
  projects: ProjectSummaryForText[],
): string {
  const lines = [`lattice projects (${tenant}) | ${projects.length} project${projects.length === 1 ? "" : "s"}`];
  if (projects.length === 0) {
    lines.push("  none yet — create one with: lattice project create <slug> \"<name>\" --repos r1,r2");
  }
  for (const p of projects) {
    const repos = p.repos.length > 0 ? p.repos.join(",") : "no repos";
    lines.push(
      `  ${p.projectId} [${p.status}] ${p.name} | repos: ${repos} | claimable ${p.counts.claimable}, in_progress ${p.counts.inProgress}, blocked ${p.counts.blocked}, done ${p.counts.done}/${p.counts.total}`,
    );
  }
  return fence(lines);
}

export interface WorkItemForText {
  itemId: string;
  projectId: string;
  priority: number;
  state: string;
  title: string;
  repo?: string;
  milestoneId?: string;
  ownerLogin?: string;
  ownerActor?: string;
  isBlocked: boolean;
  isClaimable: boolean;
  unmetDependencies: string[];
  claimVersion: number;
}

export function renderItemsListText(
  header: string,
  items: WorkItemForText[],
): string {
  const lines = [header];
  if (items.length === 0) {
    lines.push("  no matching items");
  }
  for (const it of items) {
    const owner = it.ownerActor ?? it.ownerLogin ?? "unassigned";
    const meta = [
      it.projectId,
      it.repo ?? "",
      it.milestoneId ? `m:${it.milestoneId}` : "",
      owner,
      `v${it.claimVersion}`,
      it.unmetDependencies.length > 0 ? `deps:${it.unmetDependencies.join(",")}` : "",
      it.isClaimable ? "claimable" : "",
    ]
      .filter(Boolean)
      .join(" | ");
    lines.push(`  ${it.itemId} ${priorityLabel(it.priority)} [${it.state}] ${it.title} (${meta})`);
  }
  return fence(lines);
}

export function renderProjectShowText(data: {
  project: {
    projectId: string;
    name: string;
    status: string;
    summary?: string;
    repos: string[];
    lead?: string;
    targetDate?: string;
  };
  milestones: Array<{
    milestoneId: string;
    title: string;
    status: string;
    doneCount: number;
    totalCount: number;
    targetDate?: string;
  }>;
  items: WorkItemForText[];
  participation: {
    unannouncedCount: number;
    people: Array<{
      login: string;
      status: ParticipationStatus;
      activityCertainty: string;
      unannouncedCount: number;
    }>;
  };
}): string {
  const p = data.project;
  const lines = [
    `project ${p.projectId} [${p.status}] ${p.name}${p.lead ? ` | lead ${p.lead}` : ""}${p.targetDate ? ` | target ${p.targetDate}` : ""}`,
    `repos: ${p.repos.length > 0 ? p.repos.join(", ") : "(none)"}`,
  ];
  if (p.summary) lines.push(`summary: ${p.summary}`);
  if (data.milestones.length > 0) {
    lines.push("milestones:");
    for (const m of data.milestones) {
      lines.push(
        `  ${m.milestoneId} [${m.status}] ${m.title} (${m.doneCount}/${m.totalCount} done${m.targetDate ? `, target ${m.targetDate}` : ""})`,
      );
    }
  }
  const open = data.items.filter((i) => i.state !== "done" && i.state !== "dropped");
  lines.push(`backlog (${open.length} open):`);
  for (const it of open.slice(0, 25)) {
    const owner = it.ownerActor ?? it.ownerLogin ?? "unassigned";
    lines.push(
      `  ${it.itemId} ${priorityLabel(it.priority)} [${it.state}] ${it.title} (${owner}${it.isClaimable ? ", claimable" : ""}${it.unmetDependencies.length ? `, waits on ${it.unmetDependencies.join(",")}` : ""})`,
    );
  }
  if (open.length > 25) lines.push(`  ...and ${open.length - 25} more items`);
  const gaps = data.participation.people.filter(
    (u) => u.status === "unannounced_work" || u.status === "never_seen_in_lattice",
  );
  lines.push(
    `participation: ${data.participation.unannouncedCount} unannounced GitHub records | ${gaps.length} contributor(s) with missing/unknown Lattice signal`,
  );
  lines.push(COVERAGE_NOTE);
  return fence(lines);
}

export function renderParticipationText(data: {
  scope: string;
  unannouncedCount: number;
  coverageNote: string;
  people: Array<{
    login: string;
    status: ParticipationStatus;
    activityCertainty: "observed" | "unknown";
    liveIntents: number;
    claimedItems: number;
    unannouncedCount: number;
    recentAgents: Array<{ agent: string }>;
  }>;
}): string {
  const lines = [
    `lattice participation (${data.scope}) | unannounced ${data.unannouncedCount}`,
    data.coverageNote,
  ];
  for (const p of data.people) {
    const agents =
      p.recentAgents.length > 0
        ? p.recentAgents.map((a) => a.agent).join(",")
        : "none";
    lines.push(
      `  ${p.login} [${p.status}, certainty:${p.activityCertainty}] live:${p.liveIntents} claimed:${p.claimedItems} unannounced:${p.unannouncedCount} agents:${agents}`,
    );
  }
  return fence(lines);
}

export function renderOnboardingText(data: {
  tenant: string;
  actor: string;
  projectId?: string;
  steps: Array<{ label: string; command: string }>;
}): string {
  const lines = [
    `lattice onboarding (${data.tenant}) | you: ${data.actor}${data.projectId ? ` | project: ${data.projectId}` : ""}`,
  ];
  for (const s of data.steps) {
    lines.push(`  ${s.label}: ${s.command}`);
  }
  return fence(lines);
}

export function renderVisionText(data: {
  projectId: string;
  name: string;
  vision?: ProjectVision;
  visionRevision: number;
  visionUpdatedBy?: string;
}): string {
  const lines = [
    `vision ${data.projectId} (${data.name}) | rev ${data.visionRevision}${data.visionUpdatedBy ? ` | edited by ${data.visionUpdatedBy}` : ""}`,
  ];
  const v = data.vision;
  if (!v || Object.keys(v).length === 0) {
    lines.push("  no shared vision recorded yet");
    return fence(lines);
  }
  if (v.summary) lines.push(`summary: ${v.summary}`);
  if (v.purpose) lines.push(`purpose: ${v.purpose}`);
  if (v.audience) lines.push(`audience: ${v.audience}`);
  if (v.goals?.length) lines.push(`goals: ${v.goals.join(" ; ")}`);
  if (v.principles?.length) lines.push(`principles: ${v.principles.join(" ; ")}`);
  if (v.nonGoals?.length) lines.push(`non-goals: ${v.nonGoals.join(" ; ")}`);
  if (v.successMeasures?.length) lines.push(`success measures: ${v.successMeasures.join(" ; ")}`);
  return fence(lines);
}

export function renderCapabilitiesText(data: {
  contract: string;
  schemaRevision: string;
  tenant: string;
  capabilities: Record<string, boolean>;
}): string {
  const enabled = Object.entries(data.capabilities)
    .filter(([, on]) => on)
    .map(([k]) => k)
    .join(", ");
  return fence([
    `lattice capabilities (${data.tenant}) | contract ${data.contract} | schema ${data.schemaRevision}`,
    `enabled: ${enabled}`,
  ]);
}
