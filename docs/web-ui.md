# Web UI (phase 5)

A React single-page app in `web/`, built from the v2 mocks (Linear-style, Public Sans, Solar Linear icons). It talks to the Convex backend with `convex/react`, so every screen is a live subscription: no polling.

## Run it

```bash
npm install
npx convex dev                 # backend; writes .env.local with VITE_CONVEX_URL
npm run web:dev                # http://localhost:5173
npm run web:build              # static files in web/dist (hosted via deploy/cloudflare-worker; see docs/deploy.md)
npm run web:verify             # verify web/dist points to the intended Convex backend and matches wrangler.toml
```

`web/` reads `VITE_CONVEX_URL` from the repo-root `.env.local`/`.env`. For production or staging builds, pass `VITE_CONVEX_URL` explicitly and verify with `npm run web:verify` (see [deploy.md](deploy.md)). For a demo without GitHub:

```bash
npx convex env set LATTICE_ALLOW_DEMO_SEED 1   # dev deployments only
npx convex run seed:demo                       # wipes the tables, seeds the mock data, prints a session
# paste it in the browser console:  localStorage.setItem("lattice.session", "<session>")
```

`seed:empty '{"login":"you"}'` gives an empty org for the first-run screens. Never set `LATTICE_ALLOW_DEMO_SEED` on a real instance.

## Sign-in and access

Sign-in uses the Lattice GitHub App's **user access token**:

1. The browser sends the user to `github.com/login/oauth/authorize` (client id from `webAuth.publicConfig`, a random `state` kept in `sessionStorage`).
2. GitHub redirects to `<web>/auth/github/callback?code=…`. The page checks `state` and calls the public action `webAuth.completeSignIn`.
3. The action exchanges the code, reads `/user`, and requires **active membership of `LATTICE_GITHUB_ORG`** (same check as `/api/login`, in `convex/lib/membership.ts`). A non-member gets `not_member`, no session and no `people` row, and the page shows the refusal screen.
4. A member gets an 8-hour session. Only its SHA-256 is stored (`sessions` table); the GitHub token is dropped.
5. Sign-in callback failures show sanitized retry guidance without replaying the one-time OAuth code: GitHub unreachability is shown only for explicit `github_unreachable`, while known dropped connections to Lattice and other rejected sign-in requests each show distinct actionable messages.

It fails closed: with no org, client id or client secret configured, nobody can sign in. Every query and mutation in `convex/web.ts` takes the session secret, requires a live organization-scoped session (rejecting unscoped legacy sessions and sessions whose org disagrees with `LATTICE_GITHUB_ORG`), and strictly scopes sidebar people/repos/counts, Now, Asks, Coverage, Person, Repo, Intent, Search, As text, and Projects to that authenticated organization. A CLI token is not a web session.

Convex environment, added to the phase 4 list: `LATTICE_GITHUB_CLIENT_ID` and `LATTICE_GITHUB_CLIENT_SECRET` (the manifest setup page now prints both), plus `LATTICE_GITHUB_ORG`. Register `<web>/auth/github/callback` as the App's callback URL (the manifest already does, via `LATTICE_WEB_URL`).

## Screens

Now shows active work beside up to three requests for the signed-in viewer. On a narrow screen requests come first. Open All asks for the full list, including eligible team broadcasts and counters. The owner filter changes the work list, quiet intents and landings. Requests and coverage keep their original scope.

- Open an intent to inspect its source, history and possible overlaps. J and K move focus between intents. Enter opens the focused link.
- P opens the post dialog. A starts a new ask. Press / or Control/Command + K to search work and guides or jump to a person or repo. Use the arrow keys and Enter to open a result. Escape closes the dialog.
- Y, N and C apply only while a reply button for that ask has focus. Only the asker settles a counter. Replies never authorize a merge.
- Coverage at `/unannounced` shows unmatched GitHub activity at least 15 minutes old, excluding ignored records, alongside a **Participation & agent coverage** panel showing recent non-web agent activity and explicitly distinguishing unknown coverage from inactivity. No reported work does not establish inactivity or complete source coverage. A person can post an intent for their own branch, ask about another branch or ignore a record.
- **Projects** at `/projects` and `/projects/:projectId` manage durable cross-repo projects with a visible **shared project vision** summary and expandable full vision (purpose, audience, goals, principles, non-goals, success measures) with editor attribution and revision protection. The default **Overview** puts blockers, unclaimed priorities, current owners, and recent handoffs first, with **Backlog** (`P0`–`P3`, atomic claiming, handoffs, dependencies), **Roadmap** (ordered milestones), **Activity & Completed**, and **Participation & Quickstart** (portable `lattice-project/1` JSON import/export and generic agent setup) one click away. Both desktop and phone layouts are supported (including the 5-tab mobile bottom bar).
- **Your sign-ins** at `/signins` (sidebar footer; on phones, the account dialog) lists the machines signed in as you in this organization, with a short reference to tell same-named machines apart. Signing one out asks for confirmation naming the machine, cuts it off immediately and leaves your other machines alone. Other accounts' sign-ins never appear.
- Landed covers the last 24 hours. Three or more automatic landings with an identical agents, hooks or Lattice chore title, actor and login across distinct repos within three hours can collapse together. Expand the group to see each source. A visible ask referencing the intent, change URL or repo and pull request number keeps that landing separate. Grouping never modifies the records.
- Person and Repo retain their detail views; Repo also surfaces linked projects and open backlog items for that repository. As text shows the `lattice look` output. On phones, open the account initial to sign out.

## First day

Open Knowledge and start with the indexed onboarding, people and repository guides. Check repository access, confirm the setup instructions in the checkout and run the project's documented local check. Compare the result with the guide. Review active work and agree on a small first change and its verification with a teammate.

For Lattice itself, use `npm ci` in a local checkout and run `npm test -- tests/web.test.ts`. The in-memory tests exercise session and reply permissions without a deployment. Trace a reply from `web/src/AskParts.tsx` to `convex/web.ts` and check which viewer can act. With Chrome or Chromium installed, `node tests/dialog.browser.mjs` exercises the dialog and focused reply shortcuts in an isolated browser with stubbed mutations (set `CHROME_PATH` if auto-detection does not find your browser binary).

## Knowledge

`/knowledge` lists every indexed page grouped by kind and searches them with the same ranking and `kind:` / `in:` filters as `lattice know search`. `/knowledge/<path>` reads one page (Markdown rendered without injecting HTML; links between pages stay in the app) with a "View source on GitHub" link to the instance repo. Global search also returns knowledge pages. Intent and Repo link to an indexed project page at `projects/<repo>.md` or offer a search when there is no exact match. A project guide links back to work when the same repo is present in the sidebar. In that case, “Ask about a first task” opens an editable question with the repo name. Choose a recipient and send it explicitly. The project list is available even for projects with no recent work. The queries `web.knowledgeList`, `web.knowledgeSearch` and `web.knowledgePage` need a live member session like every other web query, return text only (no credentials), and read the same index the CLI does. Loading, empty index, no match, page not found and a failed subscription each have their own state.

## What it does not do yet

- **Digest** is not yet implemented. Free Cloudflare hosting, staging, and cutover are documented in [deploy.md](deploy.md).
- Who can answer: the addressee (or anyone for `@all`) answers an open ask; only the asker settles a counter with yes or no or withdraws. Only the owner drops or refines an intent or writes a landing line.
