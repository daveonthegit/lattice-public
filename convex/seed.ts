// Development-only seed data, so the web UI can be run and screenshotted
// without a real org. All names are synthetic. Internal functions: run with `npx convex run seed:demo`.
// Both refuse unless LATTICE_ALLOW_DEMO_SEED=1 is set on the deployment, and
// they wipe every table first. Never set that flag on a real instance.
import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalMutation, type MutationCtx } from "./_generated/server";
import { DAY_MS, HOUR_MS } from "./lib/constants";
import { generateToken, sha256Hex } from "./lib/ids";

const MIN = 60 * 1000;

function guard() {
  if (process.env.LATTICE_ALLOW_DEMO_SEED !== "1") {
    throw new Error(
      "demo seed disabled: set LATTICE_ALLOW_DEMO_SEED=1 (dev only)",
    );
  }
}

const TABLES = [
  "events",
  "people",
  "actors",
  "tokens",
  "sessions",
  "intents",
  "landings",
  "asks",
  "gh_activity",
  "overlaps",
  "projects",
  "milestones",
  "work_items",
] as const;

async function wipe(ctx: MutationCtx) {
  for (const table of TABLES) {
    for (const row of await ctx.db.query(table).collect()) {
      await ctx.db.delete(row._id);
    }
  }
}

async function issueSession(
  ctx: MutationCtx,
  login: string,
  name: string,
  tenant?: string,
) {
  const secret = generateToken().replace(/^lat_/, "lws_");
  await ctx.runMutation(internal.sessions.createSession, {
    tokenHash: await sha256Hex(secret),
    login,
    name,
    tenant,
  });
  return secret;
}

/** An empty org with one signed-in person: the first-run screen. */
export const empty = internalMutation({
  args: { login: v.string() },
  handler: async (ctx, args) => {
    guard();
    await wipe(ctx);
    const tenant = (
      process.env.LATTICE_GITHUB_ORG?.trim() ||
      process.env.LATTICE_ORG_NAME?.trim() ||
      "lattice"
    ).toLowerCase();
    return { session: await issueSession(ctx, args.login, args.login.split("-")[0]!, tenant) };
  },
});

export const demo = internalMutation({
  args: {},
  handler: async (ctx) => {
    guard();
    await wipe(ctx);
    const t0 = Date.now();
    const ago = (ms: number) => t0 - ms;
    const tenant = (
      process.env.LATTICE_GITHUB_ORG?.trim() ||
      process.env.LATTICE_ORG_NAME?.trim() ||
      "lattice"
    ).toLowerCase();

    const me = "alex-demo";
    const them = "jordan-demo";
    await ctx.db.insert("people", {
      login: me,
      name: "alex",
      aliases: [],
      kind: "human",
    });
    await ctx.db.insert("people", {
      login: them,
      name: "jordan",
      aliases: ["jo-sample", "pages-bot"],
      kind: "human",
    });

    // Landings first: a landing closes the actor's matching live intent.
    const land = (
      login: string,
      agent: string,
      repo: string,
      n: number,
      what: string,
      ageMs: number,
      auto = false,
    ) =>
      ctx.runMutation(internal.landings.recordLanding, {
        actor: `${login}/${agent}`,
        login,
        repo,
        prUrl: `https://github.com/example-org/${repo}/pull/${n}`,
        whatExists: what,
        tenant,
        files: repo === "core-api" ? ["src/feeds/chapter.ts"] : [],
        auto,
        now: ago(ageMs),
      });
    await land(me, "steward", "knowledge-base", 16, "Pilot guide", 2 * HOUR_MS + 30 * MIN);
    await land(them, "claude", "core-api", 58, "Chapter page never sends past peak dates", 12 * MIN);
    await land(them, "codex", "mobile-app", 52, "Paywall reads entitlement before first render", 3 * DAY_MS);
    await land(them, "claude", "core-api", 56, "Chapter endpoint returns peak windows", 4 * DAY_MS);
    await land(them, "pages-bot", "landing-pages", 39, "Brand config on the landing kit", 5 * DAY_MS, true);
    await land(them, "codex", "mobile-app", 50, "Push opt-in prompt after first reading", 6 * DAY_MS);
    await land(them, "claude", "core-api", 55, "Reading cache keyed by account", 6 * DAY_MS + 20 * HOUR_MS, true);

    const post = (
      login: string,
      agent: string,
      repo: string,
      what: string,
      size: "S" | "M" | "L",
      ageMs: number,
      extra: { branch?: string; files?: string[]; task?: string } = {},
    ) =>
      ctx.runMutation(internal.intents.postIntent, {
        actor: `${login}/${agent}`,
        login,
        repo,
        what,
        size,
        now: ago(ageMs),
        source: agent === "steward" ? "steward" : "hook",
        tenant,
        ...extra,
      });

    await post(them, "codex", "mobile-app", "Pro screens flash free at launch", "S", 14 * HOUR_MS, {
      branch: "codex/pro-flash",
    });
    const quiet = await post(
      them,
      "codex",
      "mobile-app",
      "Widget refresh after time-zone change",
      "M",
      40 * HOUR_MS,
      { branch: "codex/widget-tz" },
    );
    await ctx.db.patch(quiet.intent._id, { state: "quiet" });
    await post(them, "claude", "core-api", "Chapter peaks follow-up", "S", 3 * HOUR_MS, {
      branch: "claude/chapter-peaks",
      files: ["src/feeds/chapter.ts"],
    });
    await post(me, "steward", "knowledge-base", "Lattice plan", "M", HOUR_MS, {
      branch: "steward/lattice-plan",
      task: "lattice-plan",
    });
    await post(me, "steward", "core-api", "Rate-limit chapter endpoint", "S", 20 * MIN, {
      branch: "steward/rate-limit-chapter",
      task: "feeds-rate-limit",
      files: [
        "src/feeds/chapter.ts",
        "src/plugins/rate-limit.ts",
        "test/chapter.rate-limit.test.ts",
      ],
    });

    const ask = (
      login: string,
      agent: string,
      to: string,
      text: string,
      ageMs: number,
      ref?: string,
    ) =>
      ctx.runMutation(internal.asks.createAsk, {
        actor: `${login}/${agent}`,
        login,
        tenant,
        to,
        text,
        ref,
        now: ago(ageMs),
      });
    await ask(them, "claude", me, "Can you review core-api#58 before 6pm?", HOUR_MS, "core-api#58");
    await ask(me, "steward", them, "OK to rename knowledge-base to lattice after the parallel run?", 3 * HOUR_MS);
    const a9 = await ask(them, "codex", "@all", "Anyone changing mobile-app paywall copy before Friday?", DAY_MS, "mobile-app");
    await ctx.runMutation(internal.asks.replyAsk, {
      actor: `${me}/steward`,
      login: me,
      tenant,
      askId: a9.askId,
      decision: "counter",
      text: "Not before Thursday. I have a copy pass queued; I can hold it until your Pro screens fix lands.",
      now: ago(DAY_MS - 30 * MIN),
    });

    await ctx.db.insert("gh_activity", {
      repo: "offer-bridge",
      branch: "fix/cap-watch-timezone",
      author: me,
      firstSeenAt: ago(40 * MIN),
      tenant,
    });
    await ctx.db.insert("gh_activity", {
      repo: "landing-pages",
      branch: "feat/landing-hero",
      author: "jordan-sample",
      firstSeenAt: ago(2 * HOUR_MS),
      tenant,
    });
    await ctx.db.insert("gh_activity", {
      repo: "landing-pages",
      branch: "codex/hero-copy",
      pr: "#41",
      author: "pages-bot",
      firstSeenAt: ago(5 * HOUR_MS),
      tenant,
    });
    await ctx.db.insert("gh_activity", {
      repo: "mobile-app",
      branch: "spike/old-onboarding",
      author: them,
      firstSeenAt: ago(2 * DAY_MS),
      ignored: true,
      tenant,
    });

    // Teammate in this org with no Lattice agent seen yet (unknown vs inactive)
    await issueSession(ctx, "sam-demo", "sam", tenant);
    const syncRes = await ctx.runMutation(internal.projects.syncProject, {
      tenant,
      actor: `${me}/steward`,
      login: me,
      now: ago(4 * HOUR_MS),
      payload: {
        schemaVersion: "lattice-project/1",
        project: {
          projectId: "chapter-launch",
          name: "Chapter Feed Launch",
          summary: "Cross-repo rollout spanning core-api and mobile-app with rate limiting and offline cache.",
          status: "active",
          repos: ["core-api", "mobile-app"],
          lead: me,
          targetDate: "2026-07-15",
          vision: {
            summary: "Fast, reliable chapter feeds across API and mobile without duplicate client work.",
            purpose: "Deliver predictable chapter loading across time zones and spotty mobile networks while keeping API and mobile contributors coordinated.",
            audience: "Mobile readers plus core-api and mobile-app contributors.",
            goals: [
              "Ship cursor pagination on /v1/chapters before mobile rollout",
              "Keep chapter endpoint p95 latency under 200ms",
            ],
            principles: [
              "Server-owned feed ordering",
              "Explicit handoffs between API and mobile work",
            ],
            nonGoals: ["Rewriting legacy billing webhooks during this launch"],
            successMeasures: [
              "Zero duplicate chapter rows in mobile feed",
              "p95 /v1/chapters under 200ms over 7 days",
            ],
          },
        },
        milestones: [
          {
            milestoneId: "m1-api",
            title: "API stability & rate limits",
            status: "active",
            order: 1,
            targetDate: "2026-06-25",
          },
          {
            milestoneId: "m2-mobile",
            title: "Mobile feed & paywall polish",
            status: "planned",
            order: 2,
            targetDate: "2026-07-15",
          },
        ],
        items: [
          {
            externalKey: "chapter-peaks-fix",
            title: "Chapter page never sends past peak dates",
            repo: "core-api",
            milestoneId: "m1-api",
            state: "done",
            priority: 1,
            size: "S",
            ownerLogin: them,
            completedSummary: "Landed in core-api#58",
            linkedPrUrls: ["https://github.com/example-org/core-api/pull/58"],
          },
          {
            externalKey: "feeds-rate-limit",
            title: "Rate-limit chapter endpoint",
            repo: "core-api",
            milestoneId: "m1-api",
            state: "in_progress",
            priority: 0,
            size: "S",
            ownerLogin: me,
            labels: ["api", "reliability"],
          },
          {
            externalKey: "cursor-pagination",
            title: "Add cursor pagination to /v1/chapters",
            repo: "core-api",
            milestoneId: "m1-api",
            state: "ready",
            priority: 1,
            size: "M",
            labels: ["api"],
          },
          {
            externalKey: "mobile-cursor-client",
            title: "Adopt cursor pagination in mobile feed",
            repo: "mobile-app",
            milestoneId: "m2-mobile",
            state: "backlog",
            priority: 1,
            size: "M",
            dependsOn: ["cursor-pagination"],
            labels: ["mobile"],
          },
          {
            externalKey: "paywall-copy-audit",
            title: "Align mobile paywall copy with launch guide",
            repo: "mobile-app",
            milestoneId: "m2-mobile",
            state: "blocked",
            priority: 2,
            size: "S",
            blockedReason: "Waiting for Pro screens fix to land before copy pass",
          },
        ],
      },
    });
    if (!syncRes.ok) {
      throw new Error(`demo project seed failed: ${syncRes.error}`);
    }

    return { session: await issueSession(ctx, me, "alex", tenant) };
  },
});
