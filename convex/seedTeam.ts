// Development-only: a synthetic team in the middle of a project, made by running
// the same actions people and agents use. Run `npx convex run seedTeam:team`.
// Refuses unless LATTICE_ALLOW_DEMO_SEED=1, and wipes every table first.
import { v } from "convex/values";
import { api, internal } from "./_generated/api";
import { internalAction, internalMutation } from "./_generated/server";
import { DAY_MS as DAY, HOUR_MS as HOUR } from "./lib/constants";
import { generateToken, sha256Hex } from "./lib/ids";
import { pageFrom } from "./lib/vault";

const MIN = 60_000, TENANT = "example-org", ME = "alex-demo", JO = "jordan-demo", SAM = "sam-demo";
const TABLES = [
  "events", "people", "actors", "tokens", "sessions", "intents", "landings", "asks", "gh_activity", "overlaps", "projects", "milestones", "work_items",
  "op_receipts", "runners", "attempts", "goal_changes", "goal_effects", "item_files", "coord_requests", "notices", "approvals", "automations", "repo_access", "access_changes", "rosters", "stamps", "pull_requests", "vault_sources", "vault_pages", "vault_texts", "vault_reads", "vault_notes",
  "vault_questions", "facts", "talks", "talk_lines", "profiles", "corrections", "guards", "guard_known", "guard_hits", "guard_exceptions", "repo_profiles", "change_checks",
] as const;
const hex = (s: string) => { let h = 7; for (const c of s) h = (h * 33 + c.charCodeAt(0)) >>> 0; return h.toString(16).padStart(8, "0").repeat(5); };
const allowed = () => { if (process.env.LATTICE_ALLOW_DEMO_SEED !== "1") throw new Error("demo seed disabled: set LATTICE_ALLOW_DEMO_SEED=1 (dev only)"); };

const DOCS: Record<string, { what: string; areas: Array<[string, number]>; docs: Array<[string, number, string]> }> = {
  "reader-app": {
    what: "The phone app people read in", areas: [["src/reader", 24], ["src/store", 9], ["src/paywall", 11], ["src/push", 6]],
    docs: [
      ["README.md", 30, "# Reader app\n\nThe app people read articles in, on phones and tablets. It shows an article from the phone first and asks `sync-service` for news afterwards.\n\n## Set it up\n\nYou need Node 22 and a phone or a simulator.\n\n```sh\nnpm install\nnpm run dev\n```\n\nScan the code it prints. The app opens with three sample articles, so you never need a real account.\n\n## Where things are\n\n| Folder | What it holds |\n| --- | --- |\n| `src/reader` | The page people read, margins, text size |\n| `src/store` | Articles kept on the phone |\n| `src/paywall` | Who may read what |\n\n## Before you open a pull request\n\nRun `npm test`. Read [how we write tests](docs/testing.md) if you add one.\n"],
      ["docs/offline.md", 2, "# How offline reading works\n\nEvery article is written to the phone before it is shown. The page never waits for the network, so reading works the same with and without a signal.\n\n## The path of an article\n\n```mermaid\nflowchart LR\n  A[sync-service] -->|new articles| B[Store]\n  B -->|always from here| C[Reader page]\n  C -->|how far you read| B\n  B -->|when there is a signal| A\n```\n\nThe reader page only ever talks to the store in `src/store/articles.ts`. It does not know whether the phone is online.\n\n## Why the store comes first\n\nThe first version asked the network and fell back to the phone after four seconds. On a train that meant four seconds of nothing for every article. Reading from the store takes about 20 milliseconds.\n\n## What happens when both sides changed\n\nReading progress can change on two phones at once. The furthest position wins, because losing your place is worse than seeing a page twice. Settings are different: the newest change wins.\n\n## What a person notices\n\nAn article that is on the phone opens at once. One that is not says so, and offers to keep trying. Nothing spins without an end, because a person on a train cannot tell a slow signal from none.\n\nThe list always shows which articles are ready. Someone packing for a flight can look once and know what they will be able to read.\n\n## How new articles arrive\n\nThe sync client asks for news when the app opens, every fifteen minutes while it is in use, and once in the background when the phone allows it. It asks for everything after the last article it has, so a broken connection only costs the page that was on its way.\n\n```ts\nexport async function syncOnce(store: Store, service: Service) {\n  let cursor = await store.cursor();\n  for (;;) {\n    const page = await service.after(cursor);\n    await store.write(page.articles);\n    cursor = page.next;\n    await store.setCursor(cursor);\n    if (!page.more) return;\n  }\n}\n```\n\nThe cursor is saved after each page and not at the end. If the app is closed halfway, the next run carries on from there.\n\n## Limits\n\nThe store keeps the last 200 articles. Older ones are removed when the app starts, never while someone reads.\n\nAn article is at most 2 MB with its pictures. Larger ones keep their words and load pictures when there is a signal.\n\n## When something looks wrong\n\nRun `npm run store:show` to see what the phone has. Three things explain almost every report:\n\n- The phone was full, so nothing new was written. The app says this in Settings.\n- The clock on the phone was changed. Order comes from the cursor and not the clock, so only the shown dates are odd.\n- Two phones were used without a signal. The furthest place wins when both are back.\n\nIf it is none of these, add what you saw to this page. The next person starts from here.\n"],
      ["docs/architecture.md", 12, "# How the reader app fits together\n\nFour parts that only talk to their neighbour. A page asks the store, the store asks the sync client, and nothing else touches the network.\n\n```mermaid\nflowchart TD\n  P[Pages] --> S[Store]\n  S --> C[Sync client]\n  C --> X[sync-service]\n  P --> W[Paywall]\n  W --> S\n```\n\n## Rules that keep it simple\n\n- Pages never import from `src/sync`. They go through `src/store/articles.ts`.\n- The paywall decides before the first drawing, so nothing flashes.\n- A date is shown with `showDate` from `src/reader/dates.ts`, never by hand.\n\n## Where to start reading\n\nOpen `src/reader/Page.tsx` and follow one article down to the store.\n"],
      ["docs/testing.md", 40, "# How we write tests\n\nA test must fail without your change. If it passes on the old code, it proves nothing about the new code.\n\n## Three runs\n\nRun a new test three times. A test that fails once in ten runs costs more than it saves.\n\n## What to test\n\nTest what a person would notice: the article opens, the place is kept, the payment is asked for once. Leave the inside free to change.\n"],
      ["docs/adr/0003-files.md", 200, "# Keep articles in files\n\nStatus: superseded by [0007](0007-one-database.md)\n\nEach article is one file on the phone.\n"],
      ["docs/adr/0007-one-database.md", 45, "# Keep articles in one database\n\nStatus: accepted\n\nArticles, progress and settings live in one database on the phone, in `src/store/articles.ts`.\n\n## Why\n\nSearching 200 files took two seconds on an older phone. The database answers in 15 milliseconds.\n\n## What we gave up\n\nFiles were easy to look at while debugging. We wrote `npm run store:show` to replace that.\n"],
      ["CODEOWNERS", 60, "* @alex-demo\n/src/paywall @jordan-demo\n/src/push @sam-demo\n"],
    ],
  },
  "sync-service": {
    what: "Sends new articles and keeps your place", areas: [["src/feed", 14], ["src/progress", 5], ["src/limits", 3]],
    docs: [
      ["README.md", 55, "# Sync service\n\nSends new articles to `reader-app` and remembers how far each person read.\n\n## Set it up\n\n```sh\nnpm install\nnpm run dev\n```\n\nIt starts on port 4000 with sample articles.\n"],
      ["docs/architecture.md", 25, "# How syncing works\n\nThe phone asks for everything after a cursor. The answer has at most 50 articles and the next cursor, so a slow phone can stop and carry on later.\n\n```mermaid\nsequenceDiagram\n  Phone->>Service: articles after cursor 120\n  Service-->>Phone: 50 articles, next cursor 170\n  Phone->>Service: progress for 3 articles\n```\n\n## Limits\n\nA phone may ask 60 times a minute. After that the service says when to try again, in `src/limits/bucket.ts`.\n"],
      ["docs/release.md", 9, "# Release the service\n\nA release takes about ten minutes and can be undone in one.\n\n1. Merge to main and wait for the checks.\n2. Press Release in GitHub Actions.\n3. Watch the error count for five minutes.\n\n## Undo a release\n\nRun the same action with the previous version. Nothing is deleted, so this is always safe.\n"],
    ],
  },
  "team-handbook": {
    what: "How the team works", areas: [["how-we-work", 5]],
    docs: [
      ["README.md", 70, "# How we work\n\nPeople decide what matters. Agents do most of the routine work and say what they did.\n\n## Every day\n\nThe list in Lattice is the plan. Its order is the priority. Anyone may change the order, and everyone sees who did.\n\n## When you are stuck\n\nAsk on the assignment, not in a private message. The next person with your question finds the answer there.\n"],
      ["conventions/words.md", 18, "# Words people see\n\nFor: designer, product\n\nWrite the way you would say it to someone next to you. Name the thing, then what to do about it.\n\n## Examples\n\n| Instead of | Write |\n| --- | --- |\n| Sync error 503 | Could not get new articles. We try again in a minute. |\n| Operation successful | Saved on this phone |\n"],
    ],
  },
};

/** Rows no action can make: people, access, what GitHub reported. */
export const plant = internalMutation({
  args: { step: v.string(), data: v.optional(v.any()) },
  handler: async (ctx, a) => {
    allowed();
    const t0 = Date.now(), d = a.data ?? {};
    if (a.step === "wipe") {
      for (const t of TABLES) for (const r of await ctx.db.query(t).collect()) await ctx.db.delete(r._id);
      const repos = Object.keys(DOCS), can: Array<[string, "maintain" | "write" | "read"]> = [[ME, "maintain"], [JO, "maintain"], [SAM, "write"]];
      for (const [login, name] of [[ME, "alex"], [JO, "jordan"], [SAM, "sam"]] as const) await ctx.db.insert("people", { login, name, aliases: [], kind: "human" });
      for (const repo of repos) {
        await ctx.db.insert("vault_sources", { tenant: TENANT, repo, owner: TENANT, what: DOCS[repo]!.what, state: "waiting", claim: 0, pages: 0, held: 0, areas: [], connectedBy: ME, connectedAt: t0 - 60 * DAY });
        // Checked a moment from now, so a long look at the demo does not run out of access.
        for (const [login, level] of can) await ctx.db.insert("repo_access", { tenant: TENANT, repo, login, level, checkedAt: t0 + 30 * DAY });
      }
    }
    if (a.step === "github") {
      const pr = (repo: string, number: number, title: string, author: string, itemId: string | undefined, over: object = {}) => ctx.db.insert("pull_requests", { tenant: TENANT, repo, number, url: `https://github.com/${TENANT}/${repo}/pull/${number}`, title, author, branch: `work/${number}`, headSha: hex(`${repo}${number}`), base: "main", state: "open", itemId, reviews: [], checks: [], openedAt: t0 - 5 * HOUR, updatedAt: t0 - HOUR, ...over });
      const ran = (repo: string, n: number) => ({ checks: [{ name: "lattice-safeguards", sha: hex(`${repo}${n}`), conclusion: "success", at: t0 - HOUR }] });
      await pr("sync-service", 61, "Send articles in pages", JO, d.pages, ran("sync-service", 61));
      for (const [n, ok, title] of [[48, true, "Show dates in the reader’s language"], [49, true, "Open the last article at once"], [50, false, "Remember the text size"], [52, true, "Make the list scroll smoothly"], [53, true, "Say when the phone is full"]] as const) {
        await pr("reader-app", n, title, n % 2 ? JO : ME, undefined, { state: "merged", mergedAt: t0 - (60 - n) * 2 * DAY, updatedAt: t0 - (60 - n) * 2 * DAY, ...ran("reader-app", n), reviews: [{ by: n % 2 ? ME : JO, sha: hex(`reader-app${n}`), state: ok ? "approved" : "changes_requested", at: t0 - 61 * HOUR }] });
        await ctx.db.insert("change_checks", { tenant: TENANT, repo: "reader-app", sha: hex(`reader-app${n}`), base: hex("main"), risk: "normal", rows: [], reviews: [], blocked: false, by: `${ME}/claude`, at: t0 - (60 - n) * 2 * DAY });
      }
      await ctx.db.insert("gh_activity", { repo: "reader-app", branch: "fix/widget-time-zone", author: JO, firstSeenAt: t0 - 3 * HOUR, tenant: TENANT });
    }
    if (a.step === "guards") {
      const g = await ctx.db.query("guards").collect();
      for (const x of g) if (x.level !== "proposed") await ctx.db.patch(x._id, { at: t0 - 48 * DAY, startedAt: t0 - 45 * DAY, history: x.history.map((h, n) => ({ ...h, at: t0 - (48 - n) * DAY })) });
      for (const repo of Object.keys(DOCS).slice(0, 2)) { const p = await ctx.db.query("repo_profiles").withIndex("by_repo", (q) => q.eq("tenant", TENANT).eq("repo", repo)).first(); if (p) await ctx.db.patch(p._id, { required: repo === "reader-app", requiredCheckedAt: t0, requiredChecks: { branch: "main", names: repo === "reader-app" ? ["lattice-safeguards", "test"] : [], at: t0 } }); }
    }
    if (a.step === "code") for (const p of await ctx.db.query("vault_pages").withIndex("by_pageId", (q) => q.eq("tenant", TENANT).eq("pageId", "sync-service:docs/architecture.md")).collect()) {
      // The limits code changed after its page was written.
      await ctx.db.patch(p._id, { status: "stale", why: "src/limits/bucket.ts changed after this was written.", codePaths: p.codePaths.map((c) => ({ ...c, sha: "old", now: "new" })) });
    }
  },
});

export const team = internalAction({
  args: { as: v.optional(v.string()) },
  handler: async (ctx, a): Promise<{ session: string; token: string; ids: Record<string, string> }> => {
    allowed();
    const t0 = Date.now(), put = (step: string, data?: unknown) => ctx.runMutation(internal.seedTeam.plant, { step, data });
    await put("wipe");
    const session = async (login: string) => { const s = generateToken().replace(/^lat_/, "lws_"); await ctx.runMutation(internal.sessions.createSession, { tokenHash: await sha256Hex(s), login, tenant: TENANT }); return s; };
    const token = generateToken(), web = { [ME]: await session(ME), [JO]: await session(JO), [SAM]: await session(SAM) } as Record<string, string>;
    await ctx.runMutation(internal.auth.issueToken, { tokenHash: await sha256Hex(token), login: ME, agent: "claude", tenant: TENANT });
    await ctx.runMutation(internal.auth.issueToken, { tokenHash: await sha256Hex(generateToken()), login: JO, agent: "codex", tenant: TENANT });
    const agent = (login: string, name: string) => async (ago: number, op: string, args: object) => {
      const r: any = await ctx.runMutation(internal.ops.actAs, { tenant: TENANT, login, actor: `${login}/${name}`, op, args, now: t0 - ago });
      if (!r.ok) throw new Error(`${op}: ${r.say}`);
      return r;
    };
    const person = (login: string) => async (op: string, args: object) => { const r: any = await ctx.runMutation(api.ops.act, { session: web[login]!, op, args }); if (!r.ok) throw new Error(`${op}: ${r.say}`); return r; };
    const claude = agent(ME, "claude"), alexWeb = agent(ME, "web"), codex = agent(JO, "codex"), jordanWeb = agent(JO, "web"), gemini = agent(SAM, "gemini"), alex = person(ME);

    for (const [repo, src] of Object.entries(DOCS)) {
      const job = (await ctx.runMutation(internal.vaultSync.begin, { tenant: TENANT, repo }))!;
      const tree = new Set(["src/store/articles.ts", "src/reader/dates.ts", "src/reader/Page.tsx", "src/limits/bucket.ts", ...src.docs.map((x) => x[0])]);
      const pages = src.docs.map(([path, days, text]) => { const p = pageFrom(repo, path, text, tree); return { ...p, sha: hex(text), commit: hex(`${path}${days}`), changedAt: t0 - days * DAY, codePaths: p.codePaths.map((x) => ({ path: (x as any).path ?? x, sha: "same" })) }; });
      await ctx.runMutation(internal.vaultSync.put, { tenant: TENANT, repo, claim: job.claim, pages });
      await ctx.runMutation(internal.vaultSync.finish, { tenant: TENANT, repo, claim: job.claim, headSha: hex(repo), paths: src.docs.map((x) => x[0]), code: [...tree].map((path) => ({ path, sha: "same" })), areas: src.areas.map(([path, files]) => ({ path, files })), now: t0 - 20 * MIN });
    }
    await put("code");

    const D = DAY, H = HOUR;
    await alexWeb(20 * D, "project.add", { id: "offline-reader", name: "Offline reader", goal: "People can read on a train with no signal, and never lose their place", repos: ["reader-app", "sync-service"], lead: ME, target: new Date(t0 + 24 * D).toISOString().slice(0, 10) });
    await alexWeb(20 * D, "project.goal", { project: "offline-reader", goal: "People can read on a train with no signal, and never lose their place", outcomes: ["Open any of the last 200 articles without a signal", "Pick up on a second phone where the first one stopped", "Know when an article is not on the phone yet"], notGoals: ["Video and audio", "Sharing articles between accounts"], why: "Say what people can then do, and what it leaves out" });
    await alexWeb(19 * D, "project.add", { id: "paywall", name: "Calmer paywall", goal: "Subscribers never see the paywall, and everyone else sees it once", repos: ["reader-app"], lead: JO });
    const stone = async (project: string, title: string, more = {}) => (await alexWeb(19 * D, "milestone.add", { project, title, ...more })).id as string;
    const m1 = await stone("offline-reader", "Articles open from the phone", { summary: "The page never waits for the network." });
    const m2 = await stone("offline-reader", "New articles arrive by themselves", { after: [m1], target: new Date(t0 + 6 * D).toISOString().slice(0, 10) });
    const m3 = await stone("offline-reader", "Your place follows you", { after: [m2], target: new Date(t0 + 16 * D).toISOString().slice(0, 10) });
    const m4 = await stone("offline-reader", "Ready for everyone", { after: [m3], target: new Date(t0 + 24 * D).toISOString().slice(0, 10) });
    const p1 = await stone("paywall", "Nothing flashes at launch");

    const add = async (ago: number, title: string, args: object) => (await alexWeb(ago, "item.add", { title, project: "offline-reader", fresh: true, ...args })).id as string;
    const finish = async (ago: number, title: string, milestone: string, summary: string, n: number) => {
      const id = await add(ago + D, title, { milestone, repo: "reader-app", areas: ["store"] });
      await claude(ago + 20 * H, "item.start", { id }); await claude(ago, "item.done", { id, summary, pr: undefined }); return id + n;
    };
    await finish(12 * D, "Keep articles in one database", m1, "200 articles open in 15 ms on an old phone", 48);
    await finish(9 * D, "Read the page from the store", m1, "The page never asks the network", 49);
    await alexWeb(8 * D, "milestone.done", { project: "offline-reader", milestone: m1, evidence: "Alex read ten articles in flight mode; every one opened at once" });

    const ids: Record<string, string> = {};
    ids.pages = await add(5 * D, "Send articles in pages", { milestone: m2, repo: "sync-service", areas: ["feed"], brief: "A phone asks for everything after a cursor and gets at most 50 articles and the next cursor.\n\nDone when a phone with a slow signal can stop halfway and carry on.", size: "M", paths: ["src/feed/list.ts", "src/feed/cursor.ts"] });
    ids.limits = await add(5 * D, "Limit how often one phone can ask", { milestone: m2, repo: "sync-service", areas: ["limits"], size: "S", paths: ["src/limits/bucket.ts"] });
    ids.fetch = await add(5 * D, "Fetch new articles in the background", { milestone: m2, repo: "reader-app", areas: ["store"], after: [ids.pages], size: "M", brief: "Uses the pages from sync-service. Stops when the battery is low." });
    ids.margins = await add(4 * D, "Keep your text size and margins", { milestone: m3, repo: "reader-app", areas: ["reader"], size: "S", paths: ["src/reader/Page.tsx", "src/reader/settings.ts"] });
    ids.place = await add(4 * D, "Keep your place on two phones", { milestone: m3, repo: "reader-app", areas: ["reader", "store"], size: "L", paths: ["src/store/progress.ts", "src/reader/Page.tsx"], brief: "The furthest place wins. See how offline reading works." });
    ids.flash = await add(4 * D, "Decide about the paywall before the first drawing", { project: "paywall", milestone: p1, repo: "reader-app", areas: ["paywall"], size: "S", paths: ["src/paywall/gate.ts"] });
    ids.widget = await add(3 * D, "Correct the widget after a time-zone change", { milestone: m4, repo: "reader-app", areas: ["widget"], size: "S" });
    ids.missing = await add(3 * D, "Say when an article is not on the phone yet", { milestone: m4, repo: "reader-app", areas: ["reader"], size: "S", brief: "Today the page stays empty. Say what is missing and when it will be tried again." });
    ids.words = await add(2 * D, "Rewrite the paywall words", { project: "paywall", milestone: p1, repo: "reader-app", areas: ["paywall"], size: "S" });
    ids.covers = await add(2 * D, "Keep cover pictures on the phone", { milestone: m4, repo: "reader-app", areas: ["store"], size: "M" });
    ids.clean = await add(2 * D, "Remove old articles when the app starts", { milestone: m4, repo: "reader-app", areas: ["store"], size: "S" });

    await codex(40 * H, "item.start", { id: ids.widget, branch: "fix/widget" }); await codex(39 * H, "item.report", { id: ids.widget, text: "Found where the widget reads the time zone", next: "Read it again after a change", files: ["src/widget/clock.ts"] });
    await codex(26 * H, "item.start", { id: ids.pages, branch: "work/61" });
    await claude(9 * H, "item.start", { id: ids.limits, branch: "work/62" }); await claude(2 * H, "item.report", { id: ids.limits, text: "60 a minute per phone, with a clear answer after that", next: "Test two phones behind one address", files: ["src/limits/bucket.ts"] });
    await claude(7 * H, "item.start", { id: ids.margins, branch: "work/margins", paths: ["src/reader/Page.tsx", "src/reader/settings.ts"] }); await claude(35 * MIN, "item.report", { id: ids.margins, text: "Text size is kept after a restart", next: "Keep the margins too", files: ["src/reader/Page.tsx", "src/reader/settings.ts"] });
    await codex(5 * H, "item.start", { id: ids.place, branch: "work/place" }); await codex(50 * MIN, "item.report", { id: ids.place, text: "The furthest place wins between two phones", next: "Show it when the page opens", files: ["src/store/progress.ts"] });
    await gemini(4 * H, "item.start", { id: ids.flash, branch: "work/flash" }); await gemini(80 * MIN, "item.report", { id: ids.flash, text: "The answer is known before the page is drawn", next: "Try it on an old phone", files: ["src/paywall/gate.ts"] });
    await jordanWeb(20 * H, "item.give", { id: ids.words, to: "me" });
    await jordanWeb(3 * H, "ask.send", { to: ME, text: "Should the paywall name the price, or only say “subscribe”?", item: ids.words });
    await codex(70 * MIN, "item.report", { id: ids.pages, text: "Pages of 50 with a cursor work end to end", next: "Get it reviewed", state: "in_review", files: ["src/feed/list.ts", "src/feed/cursor.ts"], pr: "https://github.com/example-org/sync-service/pull/61" });
    await jordanWeb(2 * H, "item.move", { id: ids.flash, to: 4, why: "It is in the store screenshots" });
    await put("github", ids);

    // ---- safeguards ---------------------------------------------------------
    const correct = (who: typeof claude, days: number, cause: string, said: string, ref: number, bad: string, good: string, path = "src/reader/List.tsx", more = {}) => who(days * D, "guard.correct", { repo: "reader-app", cause, said, ref: `https://github.com/example-org/reader-app/pull/${ref}`, path, bad, good, ...more });
    await correct(claude, 70, "raw-date", "Dates were shown in the phone maker’s format, not the reader’s", 31, "{new Date(article.at).toString()}", "{showDate(article.at)}");
    await correct(codex, 61, "raw-date", "The same date problem on the saved list", 36, "const when = new Date(saved.at).toString();", "const when = showDate(saved.at);", "src/reader/Saved.tsx");
    await correct(codex, 52, "raw-date", "And again in the widget", 40, "label.text = new Date(now).toString()", "label.text = showDate(now)", "src/widget/clock.ts", { regression: true });
    const dates = (await claude(49 * D, "guard.propose", { title: "Dates are shown with showDate", cause: "raw-date", repos: ["reader-app"], rootCause: "JavaScript’s own date has a method that looks right and ignores the reader’s language. Nothing in the code says there is a better one.", method: "lint", ladder: [{ method: "architecture", why: "Dates are part of the language; they cannot be taken away" }, { method: "type", why: "Both ways give plain text, so the compiler sees no difference" }], remedy: "Use showDate(…) from src/reader/dates.ts", paths: ["src/**/*.ts", "src/**/*.tsx"], pattern: "new Date\\(([^)]*)\\)\\.toString\\(\\)", fix: "showDate($1)", page: "reader-app:docs/architecture.md" })).id;
    const trial = { repo: "reader-app", sha: hex("reader-app48"), passedFixed: 3, totalFixed: 3, scanned: 118, newStopped: true, brokeOnce: true, cleanRuns: 3 };
    await claude(48 * D, "guard.trial", { guard: dates, ...trial, caughtPast: 3, totalPast: 3, known: [{ path: "src/push/log.ts", print: "a1" }, { path: "src/push/log.ts", print: "a2" }] });
    for (const level of ["observe", "advise", "block"]) await alex("guard.level", { guard: dates, level });
    await correct(gemini, 6, "sync-import", "The page asked the network itself", 52, "import { fetchArticle } from \"../sync/client\";", "import { openArticle } from \"../store/articles\";", "src/reader/Page.tsx");
    await correct(claude, 3, "sync-import", "The saved list asked the network itself", 53, "import { client } from \"../sync/client\";", "import { savedArticles } from \"../store/articles\";", "src/reader/Saved.tsx");
    const imports = (await claude(2 * D, "guard.propose", { title: "Pages never talk to the network", cause: "sync-import", repos: ["reader-app"], rootCause: "The sync client is easy to find by name, and nothing says that pages go through the store.", method: "lint", ladder: [{ method: "architecture", why: "Moving the client to its own package would take about a week" }, { method: "type", why: "An import has no type to check" }], remedy: "Ask src/store/articles.ts instead", paths: ["src/reader/**", "src/paywall/**"], pattern: "from \"\\.\\./sync/", page: "reader-app:docs/architecture.md" })).id;
    await claude(47 * H, "guard.trial", { guard: imports, ...trial, caughtPast: 2, totalPast: 2, passedFixed: 2, totalFixed: 2, known: [] });
    await correct(codex, 5, "a-double-tap-acts-twice", "Two quick taps asked for payment twice", 50, "onPress={pay}", "onPress={once(pay)}", "src/paywall/Buy.tsx"); await correct(gemini, 1, "a-double-tap-acts-twice", "Restore could also run twice", 53, "onPress={restore}", "onPress={once(restore)}", "src/paywall/Restore.tsx");
    await alex("guard.set", { check: "tests_kept", level: "advise" });
    await alex("guard.set", { repo: "reader-app", check: "tests_kept", level: "block" });
    await alex("guard.set", { repo: "reader-app", commands: ["npm run typecheck", "npm test"], bounds: [{ from: "src/reader/**", never: "src/sync/**", why: "Pages go through the store" }], risk: [{ path: "src/paywall/**", why: "People are charged here" }], debt: ["src/push/log.ts still formats dates by hand"] });
    await alex("guard.set", { repo: "sync-service", check: "tests_kept", level: "block" });
    await put("guards");
    const line = (id: string, state: string, text: string) => ({ id, state, text });
    await codex(65 * MIN, "change.report", { repo: "sync-service", sha: hex("sync-service61"), base: hex("main"), item: ids.pages, risk: "normal", rows: [line("tests_kept", "ok", "No test was removed or weakened."), line("silenced", "ok", "No warning was turned off."), line("commands", "ok", "2 passed."), line("break_once", "ok", "2 test files fail on the code before the change."), line("clean_runs", "ok", "Passed three times in a row, with no retries."), line("bounds", "note", "This repository has declared no boundaries."), line("blast", "ok", "6 files, 214 lines; 3 other files use what changed. An ordinary change.")] });
    await gemini(75 * MIN, "change.report", { repo: "reader-app", sha: hex("flash"), base: hex("main"), item: ids.flash, risk: "high", rows: [line("tests_kept", "ok", "No test was removed or weakened."), line("silenced", "ok", "No warning was turned off."), line("commands", "ok", "2 passed."), line("break_once", "ok", "1 test file fails on the code before the change."), line("clean_runs", "failed", "Passed 2 of 3 times."), line("bounds", "ok", "No boundary was crossed."), line("blast", "ok", "4 files, 96 lines; 7 other files use what changed. It touches src/paywall/gate.ts: People are charged here."), line("packages", "ok", "No package was added."), line("ui_proof", "open", "This changes what people see. Show it with --pictures <link>.")], hits: [{ guard: dates, path: "src/paywall/gate.ts", line: 41, print: "c4" }] });
    await gemini(70 * MIN, "guard.except", { guard: dates, repo: "reader-app", path: "src/paywall/gate.ts", why: "This date goes into a log for support, not onto the screen", days: 30 });
    await claude(30 * MIN, "guard.level", { guard: imports, level: "observe" });

    // ---- knowledge ------------------------------------------------------------
    await claude(4 * D, "know.write", { title: "What happens to your place between two phones", overview: "The furthest place wins. Each phone sends its place when it has a signal, and the service keeps the larger one.", detail: "Each phone keeps its own place and sends it when it has a signal. The service keeps the **furthest** place, because losing your place is worse than seeing a page twice.\n\n```mermaid\nflowchart LR\n  A[Phone one: page 12] --> S[Furthest wins]\n  B[Phone two: page 9] --> S\n  S --> C[Both open at page 12]\n```\n\n## When it can look wrong\n\nIf you go back to read a chapter again, the other phone still opens at the furthest place. We chose this on purpose.\n", technical: "The merge is one line in `src/store/progress.ts`: `Math.max(mine, theirs)`. Settings use the newest change instead.\n\n## Contract with the service\n\nThe phone sends `{ article, place, at }` for up to 50 articles. The service answers with the places it kept. A repeated request changes nothing, so a retry is safe.\n\n## Tests\n\nTwo phones, both orders, and a repeated request.\n", cites: ["reader-app:docs/offline.md", "sync-service:docs/architecture.md"], project: "offline-reader" });
    await gemini(3 * D, "know.write", { title: "Try paywall changes on an old phone", overview: "The paywall flash only shows on phones slower than about three years old.", detail: "Two fixes looked right on a new phone and still flashed on an old one. Use the slow profile in the simulator, then check once on a real old phone.", kind: "lesson", repo: "reader-app", item: ids.flash });
    await alex("know.progress", { page: "reader-app:docs/offline.md", progress: 0.45 });
    await alex("know.progress", { page: "team-handbook:README.md", progress: 1, finished: true });
    await alex("know.bookmark", { page: "reader-app:docs/adr/0007-one-database.md" });
    const jordan = person(JO);
    await jordan("know.note", { page: "reader-app:docs/offline.md", quote: "The furthest position wins", text: "People asked about this twice. Worth a line in the app itself.", shared: true });
    // ---- what the team told each other -------------------------------------------
    const P = "offline-reader", say = (who: typeof claude, ago: number, talk: string, text: string, more = {}) => who(ago, "talk.say", { talk, text, ...more });
    const old = (await gemini(9 * D, "talk.start", { project: P, title: "Which phones do we test on?", text: "The paywall flash only showed on an old phone. Which one is the oldest we promise to support?" })).id;
    await say(jordanWeb, 9 * D - 40 * MIN, old, "A phone from 2021. Anything older is under one in a hundred readers.");
    await jordanWeb(8 * D, "talk.close", { talk: old, outcome: "We test on a phone from 2021 and on the newest one." });
    const low = (await gemini(4 * D, "talk.start", { project: P, title: "What happens when the battery is low?", text: "Fetching in the background costs power. Should it go on when the battery is nearly empty?" })).id;
    await say(codex, 4 * D - 20 * MIN, low, "It wakes the radio for about four seconds each time. On an old phone that is one percent for every hour.");
    await say(jordanWeb, 4 * D - 2 * H, low, "Then stop below 20 percent, and say so in the list. Nobody should find an empty phone because of us.");
    await codex(4 * D - 3 * H, "talk.work", { talk: low, join: ids.fetch });
    const age = (await jordanWeb(26 * H, "talk.start", { project: P, title: "Should the list say how old it is?", text: "On the train I could not tell whether I was reading today’s articles or yesterday’s. Do we want to say when the list was last fetched?" })).id;
    await say(codex, 25 * H, age, "The time is there already: `lastFetch` in the store. Showing it is one line on the list page.\n\nTwo things to decide first:\n\n- Do we show it always, or only without a signal?\n- “Updated 3 hours ago”, or the time itself?");
    await say(gemini, 5 * H, age, "In the paywall test, readers looked for it only when something seemed wrong. I would show it without a signal, and leave the list calm the rest of the time.");
    await say(jordanWeb, 80 * MIN, age, "Only without a signal, then. In words, not as a time.");
    await gemini(100 * MIN, "talk.start", { project: P, title: "Do we keep the pictures of old articles?", text: "Pictures take about 80 percent of the space. May the app remove those of articles older than a month?", to: JO });

    const know = (who: typeof claude, ago: number, about: string, text: string, more = {}) => who(ago, "fact.share", { about, text, project: P, ...more });
    const kept = (await know(claude, 12 * D, "Articles on a phone", "A phone keeps the last 200 articles, newest first.", { pages: ["reader-app:docs/adr/0007-one-database.md"] })).id;
    await alex("fact.check", { fact: kept });
    await know(gemini, 6 * D, "Articles on a tablet", "A tablet keeps the last 200 articles, the same as a phone.", { pages: ["reader-app:docs/offline.md"] });
    await know(codex, 3 * H, "Articles on a tablet", "A tablet keeps the last 500 articles, because it has room for them.", { links: ["https://example.com/plans/tablet"] });
    await know(codex, 5 * D, "New articles", "The service sends at most 50 articles at a time, and says where to carry on.", { pages: ["sync-service:docs/architecture.md"] });
    await know(claude, 4 * D, "Your place on two phones", "When two phones disagree, the furthest place wins.", { pages: ["reader-app:docs/offline.md"], adds: true });
    await know(codex, 4 * D - 3 * H, "Battery", "Fetching in the background stops below 20 percent.", { talk: low });
    await know(gemini, 8 * D, "Oldest phone", "We test on a phone from 2021. Older ones are not promised anything.", { talk: old });
    await jordanWeb(16 * D, "fact.share", { about: "Releases", text: "Releases go out on Tuesdays, and never on a Friday.", links: ["https://example.com/handbook/releases"] });
    await claude(15 * D, "fact.share", { about: "Words people see", text: "A message says what happened and what to do next, never a code.", pages: ["team-handbook:conventions/words.md"] });
    await gemini(7 * D, "fact.share", { about: "Support", text: "Support answers within one working day, and knows about a release the day before it." });
    await codex(2 * H, "fact.share", { about: "Launch", text: "The launch may move if the shop review takes longer than a week.", project: P, unsure: "Jordan said it while thinking aloud" });
    await alex("start.role", { role: "engineer" });
    if (a.as === SAM) return { session: web[SAM]!, token, ids };
    return { session: web[a.as ?? ME]!, token, ids };
  },
});
