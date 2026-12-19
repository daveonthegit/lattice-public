// Run with: node tests/projects.browser.mjs
// Mounts the real Shell, ProjectsPage, ProjectDetailPage, and UnannouncedPage in
// headless Chromium at desktop and phone viewports with stubbed Convex hooks.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { buildSync } from "esbuild";
import { chromium } from "playwright-core";

const dir = mkdtempSync(join(tmpdir(), "lattice-projects-browser-"));

async function launchBrowser() {
  if (process.env.CHROME_PATH) {
    return chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
  }
  let lastError;
  for (const opts of [{ channel: "chrome", headless: true }, { channel: "chrome-beta", headless: true }, { headless: true }]) {
    try {
      return await chromium.launch(opts);
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError;
}

const nowMs = Date.UTC(2026, 5, 10, 15, 0, 0);
const MIN = 60_000;
const HR = 60 * MIN;

const MOCK_DATA = {
  "web:shell": {
    ok: true,
    org: "example-org",
    viewer: { login: "alex-demo", name: "alex", expiresAt: nowMs + 8 * HR },
    liveCount: 2,
    asksForYou: 1,
    unannounced: 1,
    projectCount: 1,
    projects: [{ projectId: "chapter-launch", name: "Chapter Feed Launch", status: "active", open: 4, blocked: 2 }],
    people: [
      { login: "alex-demo", name: "alex", live: 1, isYou: true },
      { login: "jordan-demo", name: "jordan", live: 1, isYou: false },
      { login: "sam-demo", name: "sam", live: 0, isYou: false },
    ],
    repos: [
      { name: "core-api", live: 2 },
      { name: "mobile-app", live: 0 },
    ],
  },
  "web:projectsList": {
    ok: true,
    org: "example-org",
    at: nowMs,
    viewer: "alex-demo",
    contract: "lattice-project/1",
    tenant: "example-org",
    projects: [
      {
        projectId: "chapter-launch",
        name: "Chapter Feed Launch",
        summary: "Cross-repo rollout spanning core-api and mobile-app.",
        status: "active",
        repos: ["core-api", "mobile-app"],
        lead: "alex-demo",
        targetDate: "2026-07-15",
        projectRevision: 2,
        visionRevision: 2,
        visionUpdatedAt: nowMs - 20 * MIN,
        visionUpdatedBy: "alex-demo/steward",
        vision: {
          summary: "Fast, reliable chapter feeds across API and mobile without duplicate client work.",
          purpose: "Predictable chapter loading across time zones.",
          audience: "Mobile readers and API/mobile teams.",
          goals: ["Ship cursor pagination on /v1/chapters"],
          principles: ["Server-owned ordering"],
          nonGoals: ["Legacy billing rewrite"],
          successMeasures: ["p95 < 200ms"],
        },
        counts: { total: 5, backlog: 1, ready: 1, inProgress: 1, blocked: 2, inReview: 0, done: 1, dropped: 0, unassigned: 3, claimable: 1 },
        createdBy: "alex-demo/steward",
        updatedBy: "alex-demo/steward",
        createdAt: nowMs - 4 * HR,
        updatedAt: nowMs - 20 * MIN,
      },
    ],
    participation: {
      contract: "lattice-project/1",
      tenant: "example-org",
      scope: "org:example-org",
      at: nowMs,
      coverageNote: "Absence of Lattice activity does not prove someone is inactive: their agent may not be connected to Lattice, or work may be local or in repos without webhook coverage.",
      unannouncedCount: 1,
      repos: [
        { repo: "core-api", hasIntents: true, hasLandings: true, hasGhActivity: true, unannouncedCount: 0, webhookCoverage: "observed" },
        { repo: "mobile-app", hasIntents: false, hasLandings: false, hasGhActivity: true, unannouncedCount: 1, webhookCoverage: "observed" },
      ],
      people: [
        {
          login: "jordan-demo",
          name: "jordan",
          status: "unannounced_work",
          activityCertainty: "observed",
          summary: "1 unannounced GitHub record — agent may not be reporting to Lattice",
          liveIntents: 1,
          quietIntents: 0,
          claimedItems: 0,
          unannouncedCount: 1,
          unannouncedSample: [{ repo: "mobile-app", branch: "feat/offline-cache", firstSeenAt: nowMs - 2 * HR }],
          recentAgents: [{ agent: "claude", lastSeenAt: nowMs - 3 * HR, recent: true, liveIntents: 1 }],
          lastLatticeAt: nowMs - 3 * HR,
          lastGithubAt: nowMs - 2 * HR,
          onboardingHint: "Run lattice init && lattice hooks install",
        },
        {
          login: "sam-demo",
          name: "sam",
          status: "never_seen_in_lattice",
          activityCertainty: "unknown",
          summary: "No Lattice agent seen yet (unknown — hooks/CLI may not be set up)",
          liveIntents: 0,
          quietIntents: 0,
          claimedItems: 0,
          unannouncedCount: 0,
          unannouncedSample: [],
          recentAgents: [],
          lastLatticeAt: null,
          lastGithubAt: null,
          onboardingHint: "Run lattice login --org example-org && lattice init",
        },
      ],
    },
    onboarding: {
      contract: "lattice-project/1",
      tenant: "example-org",
      actor: "alex-demo/web",
      repos: [],
      steps: [{ label: "1. Authenticate CLI", command: "lattice login --url https://happy-otter-123.convex.site --org example-org" }],
      agentHeaders: {},
      endpoints: {},
    },
    people: [
      { login: "alex-demo", name: "alex" },
      { login: "jordan-demo", name: "jordan" },
      { login: "sam-demo", name: "sam" },
    ],
  },
  "web:projectDetail": {
    ok: true,
    org: "example-org",
    viewer: "alex-demo",
    contract: "lattice-project/1",
    tenant: "example-org",
    at: nowMs,
    project: {
      projectId: "chapter-launch",
      name: "Chapter Feed Launch",
      summary: "Cross-repo rollout spanning core-api and mobile-app.",
      status: "active",
      repos: ["core-api", "mobile-app"],
      lead: "alex-demo",
      targetDate: "2026-07-15",
      projectRevision: 2,
      visionRevision: 2,
      visionUpdatedAt: nowMs - 20 * MIN,
      visionUpdatedBy: "alex-demo/steward",
      vision: {
        summary: "Fast, reliable chapter feeds across API and mobile without duplicate client work.",
        purpose: "Predictable chapter loading across time zones.",
        audience: "Mobile readers and API/mobile teams.",
        goals: ["Ship cursor pagination on /v1/chapters"],
        principles: ["Server-owned ordering"],
        nonGoals: ["Legacy billing rewrite"],
        successMeasures: ["p95 < 200ms"],
      },
      counts: { total: 4, backlog: 1, ready: 1, inProgress: 1, blocked: 1, inReview: 0, done: 1, dropped: 0, unassigned: 2, claimable: 1 },
      createdBy: "alex-demo/steward",
      updatedBy: "alex-demo/steward",
      createdAt: nowMs - 4 * HR,
      updatedAt: nowMs - 20 * MIN,
    },
    milestones: [
      { milestoneId: "m1-api", projectId: "chapter-launch", title: "API stability", status: "active", order: 1, targetDate: "2026-06-25", totalCount: 3, doneCount: 1, inProgressCount: 1, blockedCount: 0, readyCount: 1, createdAt: nowMs - 4 * HR, updatedAt: nowMs - 20 * MIN },
      { milestoneId: "m2-mobile", projectId: "chapter-launch", title: "Mobile feed", status: "planned", order: 2, targetDate: "2026-07-15", totalCount: 1, doneCount: 0, inProgressCount: 0, blockedCount: 1, readyCount: 0, createdAt: nowMs - 4 * HR, updatedAt: nowMs - 20 * MIN },
    ],
    items: [
      {
        itemId: "w1aaa",
        projectId: "chapter-launch",
        milestoneId: "m1-api",
        repo: "core-api",
        title: "Add cursor pagination to /v1/chapters",
        state: "ready",
        priority: 1,
        priorityLabel: "P1",
        rank: 100,
        size: "M",
        labels: ["api"],
        claimVersion: 1,
        dependsOn: [],
        unmetDependencies: [],
        isBlocked: false,
        isClaimable: true,
        linkedIntentIds: [],
        linkedAskIds: [],
        linkedPrUrls: [],
        linkedLandingIds: [],
        createdBy: "alex-demo/steward",
        updatedBy: "alex-demo/steward",
        createdAt: nowMs - 3 * HR,
        updatedAt: nowMs - 3 * HR,
      },
      {
        itemId: "w2bbb",
        projectId: "chapter-launch",
        milestoneId: "m2-mobile",
        repo: "mobile-app",
        title: "Adopt cursor pagination in mobile feed",
        state: "backlog",
        priority: 1,
        priorityLabel: "P1",
        rank: 200,
        size: "M",
        labels: ["mobile"],
        claimVersion: 1,
        dependsOn: ["w1aaa"],
        unmetDependencies: ["w1aaa"],
        isBlocked: true,
        isClaimable: false,
        linkedIntentIds: [],
        linkedAskIds: [],
        linkedPrUrls: [],
        linkedLandingIds: [],
        createdBy: "alex-demo/steward",
        updatedBy: "alex-demo/steward",
        createdAt: nowMs - 2 * HR,
        updatedAt: nowMs - 2 * HR,
      },
      {
        itemId: "w3ccc",
        projectId: "chapter-launch",
        milestoneId: "m1-api",
        repo: "core-api",
        title: "Chapter page never sends past peak dates",
        state: "done",
        priority: 1,
        priorityLabel: "P1",
        rank: 50,
        size: "S",
        labels: ["api"],
        ownerLogin: "jordan-demo",
        ownerActor: "jordan-demo/claude",
        claimVersion: 2,
        dependsOn: [],
        unmetDependencies: [],
        isBlocked: false,
        isClaimable: false,
        linkedIntentIds: [],
        linkedAskIds: [],
        linkedPrUrls: ["https://github.com/example-org/core-api/pull/58"],
        linkedLandingIds: [],
        completedAt: nowMs - 12 * MIN,
        completedBy: "jordan-demo/claude",
        completedSummary: "Landed in core-api#58",
        createdBy: "alex-demo/steward",
        updatedBy: "jordan-demo/claude",
        createdAt: nowMs - 4 * HR,
        updatedAt: nowMs - 12 * MIN,
      },
    ],
    completedHistory: [
      {
        itemId: "w3ccc",
        projectId: "chapter-launch",
        milestoneId: "m1-api",
        repo: "core-api",
        title: "Chapter page never sends past peak dates",
        state: "done",
        priority: 1,
        priorityLabel: "P1",
        rank: 50,
        size: "S",
        labels: ["api"],
        ownerLogin: "jordan-demo",
        ownerActor: "jordan-demo/claude",
        claimVersion: 2,
        dependsOn: [],
        unmetDependencies: [],
        isBlocked: false,
        isClaimable: false,
        linkedIntentIds: [],
        linkedAskIds: [],
        linkedPrUrls: ["https://github.com/example-org/core-api/pull/58"],
        linkedLandingIds: [],
        completedAt: nowMs - 12 * MIN,
        completedBy: "jordan-demo/claude",
        completedSummary: "Landed in core-api#58",
        createdBy: "alex-demo/steward",
        updatedBy: "jordan-demo/claude",
        createdAt: nowMs - 4 * HR,
        updatedAt: nowMs - 12 * MIN,
      },
    ],
    recentHandoffs: [
      {
        itemId: "w1aaa",
        title: "Add cursor pagination to /v1/chapters",
        repo: "core-api",
        state: "ready",
        priority: 1,
        priorityLabel: "P1",
        fromActor: "jordan-demo/claude",
        to: "unassigned",
        note: "Schema design agreed; ready for endpoint implementation.",
        at: nowMs - 30 * MIN,
        isClaimable: true,
        claimVersion: 1,
      },
    ],
    linkedIntents: [],
    linkedAsks: [],
    linkedLandings: [],
    participation: {
      contract: "lattice-project/1",
      tenant: "example-org",
      scope: "project:chapter-launch",
      projectId: "chapter-launch",
      at: nowMs,
      coverageNote: "Absence of Lattice activity does not prove someone is inactive: their agent may not be connected to Lattice, or work may be local or in repos without webhook coverage.",
      unannouncedCount: 1,
      repos: [{ repo: "core-api", hasIntents: true, hasLandings: true, hasGhActivity: true, unannouncedCount: 0, webhookCoverage: "observed" }],
      people: [
        {
          login: "sam-demo",
          name: "sam",
          status: "never_seen_in_lattice",
          activityCertainty: "unknown",
          summary: "No Lattice agent seen yet (unknown — hooks/CLI may not be set up)",
          liveIntents: 0,
          quietIntents: 0,
          claimedItems: 0,
          unannouncedCount: 0,
          unannouncedSample: [],
          recentAgents: [],
          lastLatticeAt: null,
          lastGithubAt: null,
          onboardingHint: "Run lattice login",
        },
      ],
    },
    onboarding: {
      contract: "lattice-project/1",
      tenant: "example-org",
      actor: "alex-demo/web",
      projectId: "chapter-launch",
      repos: ["core-api", "mobile-app"],
      steps: [{ label: "1. Claim item", command: "lattice item claim w1aaa --start --json" }],
      agentHeaders: {},
      endpoints: {},
    },
    exported: { schemaVersion: "lattice-project/1", project: { projectId: "chapter-launch", name: "Chapter Feed Launch" }, milestones: [], items: [] },
    people: [
      { login: "alex-demo", name: "alex" },
      { login: "jordan-demo", name: "jordan" },
      { login: "sam-demo", name: "sam" },
    ],
  },
};

let browser;
try {
  writeFileSync(
    join(dir, "mock.js"),
    `
    import { getFunctionName } from "convex/server";
    const DATA = ${JSON.stringify(MOCK_DATA)};
    window.__mutations = [];
    export const useQuery = (ref) => DATA[getFunctionName(ref)];
    export const useMutation = (ref) => async (args) => {
      window.__mutations.push({ fn: getFunctionName(ref), args });
      return { ok: true, claimed: true, message: "claimed", item: { itemId: args.itemId || "wnew" }, project: { projectId: args.projectId || "pnew" }, milestone: { milestoneId: args.milestoneId || "mnew" } };
    };
    `,
  );

  buildSync({
    stdin: {
      resolveDir: process.cwd(),
      loader: "tsx",
      contents: `
        import "./web/src/lattice.css";
        import "./web/src/app.css";
        import { createRoot } from "react-dom/client";
        import { MemoryRouter, Route, Routes } from "react-router-dom";
        import { Shell } from "./web/src/Shell";
        import { ProjectsPage } from "./web/src/pages/Projects";
        import { ProjectDetailPage } from "./web/src/pages/ProjectDetail";
        const route = new URLSearchParams(location.search).get("route") || "/projects";
        createRoot(document.getElementById("root")).render(
          <MemoryRouter initialEntries={[route]}>
            <Shell session="lws_demo" org="example-org" viewer="alex-demo" onSignOut={() => {}}>
              <Routes>
                <Route path="projects" element={<ProjectsPage />} />
                <Route path="projects/:projectId" element={<ProjectDetailPage />} />
              </Routes>
            </Shell>
          </MemoryRouter>
        );
      `,
    },
    alias: { "convex/react": join(dir, "mock.js") },
    nodePaths: [join(process.cwd(), "node_modules")],
    loader: { ".woff2": "dataurl" },
    bundle: true,
    jsx: "automatic",
    outfile: join(dir, "app.js"),
  });

  const html = join(dir, "index.html");
  writeFileSync(
    html,
    '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="app.css"></head><body><div id="root"></div><script src="app.js"></script></body></html>',
  );

  browser = await launchBrowser();
  const baseUrl = pathToFileURL(html).href;

  // 1. Desktop Projects list + participation unknown-vs-inactive + zero overflow
  for (const [label, viewport] of [
    ["desktop", { width: 1440, height: 900 }],
    ["phone", { width: 390, height: 844 }],
  ]) {
    const page = await browser.newPage({ viewport });
    await page.goto(`${baseUrl}?route=${encodeURIComponent("/projects")}`);
    await page.getByRole("heading", { name: "Chapter Feed Launch" }).waitFor();
    const text = await page.textContent("main");
    assert.ok(text.includes("Absence of Lattice activity does not prove someone is inactive"), `${label}: missing coverage honesty note`);
    assert.ok(text.includes("No agent seen yet (unknown)"), `${label}: missing unknown participation badge`);
    assert.ok(text.includes("Unannounced GitHub work"), `${label}: missing unannounced badge`);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(overflow <= 2, `${label} /projects horizontal overflow: ${overflow}px`);

    // Navigate to project detail: verify shared vision + group-first Overview
    await page.getByRole("link", { name: /Open backlog & roadmap/ }).click();
    await page.getByText("Fast, reliable chapter feeds across API and mobile without duplicate client work.").waitFor();
    await page.getByRole("heading", { name: "Blockers" }).waitFor();
    await page.getByRole("heading", { name: "Unclaimed priorities" }).waitFor();
    await page.getByRole("heading", { name: "Current owners" }).waitFor();
    await page.getByRole("heading", { name: "Recent handoffs" }).waitFor();

    // Expand full vision
    await page.getByRole("button", { name: "Read full vision" }).click();
    await page.getByText("Predictable chapter loading across time zones.").waitFor();

    // Claim ready item right from Overview / Backlog
    await page.getByRole("button", { name: "Claim", exact: true }).first().click();
    const calls = await page.evaluate(() => window.__mutations);
    assert.equal(calls.length, 1, `${label}: expected 1 claim mutation`);
    assert.equal(calls[0].fn, "web:claimWorkItem");
    assert.equal(calls[0].args.itemId, "w1aaa");
    assert.equal(calls[0].args.expectedVersion, 1);

    await page.getByRole("button", { name: /Backlog/ }).click();
    await page.getByText("Add cursor pagination to /v1/chapters").waitFor();
    await page.getByRole("button", { name: /Roadmap/ }).click();
    await page.getByText("API stability").waitFor();
    await page.getByRole("button", { name: /Activity & Completed/ }).click();
    await page.getByText("Landed in core-api#58").waitFor();
    const detailOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(detailOverflow <= 2, `${label} /projects/:id horizontal overflow: ${detailOverflow}px`);
    await page.close();
  }

  console.log("Projects desktop & phone browser verification passed");
} finally {
  if (browser) await browser.close();
  rmSync(dir, { recursive: true, force: true });
}
