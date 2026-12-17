// Development-only seed data, so the web UI can be run and screenshotted
// without a real org. Internal functions: run with `npx convex run seed:demo`.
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
] as const;

async function wipe(ctx: MutationCtx) {
  for (const table of TABLES) {
    for (const row of await ctx.db.query(table).collect()) {
      await ctx.db.delete(row._id);
    }
  }
}

async function issueSession(ctx: MutationCtx, login: string, name: string) {
  const secret = generateToken().replace(/^lat_/, "lws_");
  await ctx.runMutation(internal.sessions.createSession, {
    tokenHash: await sha256Hex(secret),
    login,
    name,
  });
  return secret;
}

/** An empty org with one signed-in person: the first-run screen. */
export const empty = internalMutation({
  args: { login: v.string() },
  handler: async (ctx, args) => {
    guard();
    await wipe(ctx);
    return { session: await issueSession(ctx, args.login, args.login) };
  },
});

export const demo = internalMutation({
  args: {},
  handler: async (ctx) => {
    guard();
    await wipe(ctx);
    const t0 = Date.now();
    const ago = (ms: number) => t0 - ms;

    const me = "demo-owner";
    const them = "itamarseg";
    await ctx.db.insert("people", {
      login: me,
      name: "david",
      aliases: [],
      kind: "human",
    });
    await ctx.db.insert("people", {
      login: them,
      name: "itamar",
      aliases: ["bg-itamar", "reagan-pages"],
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
        files: repo === "example-repo-c" ? ["src/horoscope/chapter.ts"] : [],
        auto,
        now: ago(ageMs),
      });
    await land(me, "steward", "example-repo-a", 16, "Pilot guide", 2 * HOUR_MS + 30 * MIN);
    await land(them, "claude", "example-repo-c", 58, "Chapter page never sends past peak dates", 12 * MIN);
    await land(them, "codex", "example-repo-d", 52, "Paywall reads entitlement before first render", 3 * DAY_MS);
    await land(them, "claude", "example-repo-c", 56, "Chapter endpoint returns peak windows", 4 * DAY_MS);
    await land(them, "reagan-pages", "gold-pages", 39, "Novara brand config on the gold kit", 5 * DAY_MS, true);
    await land(them, "codex", "example-repo-d", 50, "Push opt-in prompt after first reading", 6 * DAY_MS);
    await land(them, "claude", "example-repo-c", 55, "Reading cache keyed by account", 6 * DAY_MS + 20 * HOUR_MS, true);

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
        ...extra,
      });

    await post(them, "codex", "example-repo-d", "Pro screens flash free at launch", "S", 14 * HOUR_MS, {
      branch: "codex/pro-flash",
    });
    const quiet = await post(
      them,
      "codex",
      "example-repo-d",
      "Widget refresh after time-zone change",
      "M",
      40 * HOUR_MS,
      { branch: "codex/widget-tz" },
    );
    await ctx.db.patch(quiet.intent._id, { state: "quiet" });
    await post(them, "claude", "example-repo-c", "Chapter peaks follow-up", "S", 3 * HOUR_MS, {
      branch: "claude/chapter-peaks",
      files: ["src/horoscope/chapter.ts"],
    });
    await post(me, "steward", "example-repo-a", "Lattice plan", "M", HOUR_MS, {
      branch: "steward/lattice-plan",
      task: "lattice-plan",
    });
    await post(me, "steward", "example-repo-c", "Rate-limit chapter endpoint", "S", 20 * MIN, {
      branch: "steward/rate-limit-chapter",
      task: "astro-rate-limit",
      files: [
        "src/horoscope/chapter.ts",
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
        to,
        text,
        ref,
        now: ago(ageMs),
      });
    await ask(them, "claude", me, "Can Steward review example-repo-c#58 before 6pm?", HOUR_MS, "example-repo-c#58");
    await ask(me, "steward", them, "OK to rename example-repo-a to lattice after the parallel run?", 3 * HOUR_MS);
    const a9 = await ask(them, "codex", "@all", "Anyone changing example-repo-d paywall copy before Friday?", DAY_MS, "example-repo-d");
    await ctx.runMutation(internal.asks.replyAsk, {
      actor: `${me}/steward`,
      login: me,
      askId: a9.askId,
      decision: "counter",
      text: "Not before Thursday. I have a copy pass queued; I can hold it until your Pro screens fix lands.",
      now: ago(DAY_MS - 30 * MIN),
    });

    await ctx.db.insert("gh_activity", {
      repo: "example-repo-b",
      branch: "fix/cap-watch-timezone",
      author: me,
      firstSeenAt: ago(40 * MIN),
    });
    await ctx.db.insert("gh_activity", {
      repo: "gold-pages",
      branch: "feat/novara-hero",
      author: "bg-itamar",
      firstSeenAt: ago(2 * HOUR_MS),
    });
    await ctx.db.insert("gh_activity", {
      repo: "gold-pages",
      branch: "grokbot/reagan-hero-copy",
      pr: "#41",
      author: "reagan-pages",
      firstSeenAt: ago(5 * HOUR_MS),
    });
    await ctx.db.insert("gh_activity", {
      repo: "example-repo-d",
      branch: "spike/old-onboarding",
      author: them,
      firstSeenAt: ago(2 * DAY_MS),
      ignored: true,
    });

    return { session: await issueSession(ctx, me, "david") };
  },
});
