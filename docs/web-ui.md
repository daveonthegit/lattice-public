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
4. A member gets a session of 30 days, counted from the sign-in; `LATTICE_WEB_SESSION_DAYS` changes that. The browser keeps it, so a reload or a restart does not end it. Only its SHA-256 is stored (`sessions` table); the GitHub token is dropped. While the session lasts, the server asks GitHub as the App whether the person is still a member (`sessions.checkMembers`): see [how long a sign-in lasts](deploy.md#how-long-a-web-sign-in-lasts).
5. Sign-in callback failures show sanitized retry guidance without replaying the one-time OAuth code: GitHub unreachability is shown only for explicit `github_unreachable`, while known dropped connections to Lattice and other rejected sign-in requests each show distinct actionable messages.

It fails closed: with no org, client id or client secret configured, nobody can sign in. Every query and mutation in `convex/web.ts` takes the session secret, requires a live organization-scoped session (rejecting unscoped legacy sessions and sessions whose org disagrees with `LATTICE_GITHUB_ORG`), and strictly scopes sidebar people/repos/counts, Now, Asks, Coverage, Person, Repo, Intent, Search, As text, and Projects to that authenticated organization. A CLI token is not a web session.

Convex environment, added to the phase 4 list: `LATTICE_GITHUB_CLIENT_ID` and `LATTICE_GITHUB_CLIENT_SECRET` (the manifest setup page now prints both), plus `LATTICE_GITHUB_ORG`. Register `<web>/auth/github/callback` as the App's callback URL (the manifest already does, via `LATTICE_WEB_URL`).

## Screens

The app opens on one project: its plan, in the order its people chose. The list of the whole team is one press away.

- **Opening** (`/`): the last project you had open in this browser, for this organization and sign-in. With one project it opens that one. When it is not clear which you mean, `/` asks: yours first, those with something for you on top, with a search. A remembered project that was finished, stored away or removed is forgotten and `/` asks again. An organization without a project shows the team's list and its first steps.
- **A project** (`/p/:id`): on a wide window the plan stands on one side and the project on the other; on a narrow one they follow each other. The project side says the goal, who set or changed it and why, the milestones as one line, what needs you, who takes part, the newest conversations, what is known, and what changed in the last seven days. The plan is drawn as a way through the same milestones.
  - **A row** names the work, where it stands and why, who has it and when their agent last reported. The ring around the person has one stretch for each part that was asked for: green is shown, grey is missing, dashed amber is shown in another place, only partly or unclearly. The same count stands beside it in words. A dashed empty place means that nobody has it. Work that was asked for as one thing has no ring.
  - **The order**: drag a line, press its number, or use the arrow keys on it; **Undo** puts it back. The order belongs to this project: it moves nothing in another project and nothing in the team's list. An agent’s move counts at once too. **What changed** says why it was made and has its **Undo**. **Ready** counts what somebody could start now, so not what waits for other work or for an answer.
  - **A goal that changed**: under the goal stand who changed it, when and why. **Undo** puts the earlier goal back with everything that followed from it, and says what stays because somebody has started on it or changed it since. **2 changes followed** lists them with the goal before. On every other page the news stands as a card in the corner, on a phone at the top, until you read it, press **Undo**, or see the goal on its project. It blocks nothing. Of what happens in a plan this is the only news that comes to you by itself. The roadmap keeps every earlier goal under **How the goal changed**, and asks for a reason when you change it there.
  - **Opened work** (`/p/:id/a/:item`) takes the place of the project beside the plan: who has it, what you can do, what was last reported, then each part of the request with its evidence. Only a pull request link in evidence is a link; anything else is shown as text. After a takeover the row says **Handing over** until the earlier agent has confirmed that it stopped.
  - **Who starts it, and who had it**: work that nobody is on says what will start it: an agent that is there, or **Waiting** with the agent’s name and when it was last seen. It never says that something started before it did. An agent that began by itself has a green dot and “checked in 2m ago”; past 30 minutes it says **Not reachable**. After a change of hands one line says who took it from whom, when and why, and **Who had it before** keeps what each one left. **Ask for it** asks a working agent to hand over, **Take over now** does not wait. **I do it myself** keeps agents off it. When three runs led nowhere it stands still under what needs you until someone decides.
  - **Knowledge** (`/p/:id/knowledge`) starts with one field that answers from facts and pages, then what is known: what only you can see and may share, what has two answers, and the facts by subject, each with who said it, when and from where. An answer opens beside the other; choose one, keep both or write another. The pages of this project follow, each with where it comes from, its revision and how far to trust it.
  - **Conversations** (`/p/:id/talk`, **Talk** on a phone) lists what people and agents discuss, what waits for whom, and the work that came of it. One conversation (`/p/:id/talk/:talk`) reads from top to bottom with the field at its end. **Turn into work** adds one assignment or joins the one there is, and the conversation then shows how that work stands. See [knowledge.md](knowledge.md#conversations). **People** (`/p/:id/people`) shows who has work here and which agents can start work without them: ready, at work, or away since when. Of an agent that is not kept ready only the last report is known. The same page has the command that keeps one ready.
  - **Keys**: one row of the plan is in the tab order. Up, Down, Home and End walk the rows, Enter opens one, Escape goes back to it, and Alt with Up or Down moves the row itself.
- **Now** (`/work`): the team's list, highest first. Each line shows what the assignment is, what works now, the next step, who is responsible and which agent is on it. Drag a line, or press its handle, to change the order; everyone sees who moved it, and **Undo** puts it back. Filters: yours, needs attention, free. **For you** beside it holds questions, offers, agents' decisions, exceptions and news. On a phone it comes first, one card open at a time. The first 50 lines come with the page; the newest five finished assignments stand below them, and **Finished work** (`/done`) has all of them, by day, with a search.
- **An assignment** (`/a/:id`, or inside its project) opens beside the list: goal, stage, files and who shares them, what to read first, safeguards, checks of the newest commit, and its history. The buttons are the same actions agents have: take it, offer it, release it, split it, fold it into another, take it over. After a takeover it shows the branch to start from, the branch to work on and the files already changed. Until the earlier agent has confirmed that it stopped, the assignment can be given back to it. On a wide screen the list keeps its place while assignments open and close.
- **Projects** (`/projects`) lists them all. **The roadmap** (`/projects/:id`): the goal, who it is for, milestones in order with progress counted from finished assignments, what holds the next one up, and evidence for each one reached. `/projects/:id/manage` keeps the detailed editor with vision, backlog, participation and portable import and export. `/backlogs` lists all backlogs.
- **Knowledge** (`/knowledge`): continue reading, reading for your work with its time, what changed, and one search field that also answers questions. A page has a contents list, three depths, diagrams, bookmarks, notes, and *Ask about this* on selected words. **Facts** (`/knowledge/facts`) has what is known everywhere and in each project, with a search when there are many. **Pages** (`/knowledge/pages`) lists every page by shelf and repository. **Map** shows how repositories fit together, **Sources** what is connected and how fresh it is. The organization's own folder is at `/knowledge/guides`. See [knowledge.md](knowledge.md).
- **First steps** (`/start`): for someone new, from choosing a role to a first assignment with an agent that got the same pages. In an empty organization it starts with connecting a repository and adding the first assignment.
- **Safeguards** (`/safeguards`): corrections that keep coming back, each safeguard with its evidence, then what it does now and the next step you may allow, the profile of every repository, results, and checks and reviews of each change. See [safeguards.md](safeguards.md).
- **What happens by itself** (`/automations`): each automatic step, with its switch.
- **Team**: **Questions** (`/asks`, open and answered; one question to several people is one card with each person’s own answer), **Activity** (`/activity`, what people, agents and GitHub reported), **Unlinked branches** (`/unannounced`, pushes no assignment explains; branches that only carry screenshots are behind one line), **People** (`/people`) and **Repositories** (`/repos`) with one page for each (`/people/:login`, `/repos/:name`). Up to six people, projects or repositories stand in the sidebar by name; more are one line that opens their page. Pages and the account never scroll out of the sidebar. **Your sign-ins** (`/signins`) is in the account menu.

### Long lists

Every list says how many records there are and brings the rest with a press; no page grows with the team. Searches go through all of a list, not only the part on the screen, and stand in the address. The building blocks are in `web/src/lists.tsx`: `useParts` for lists the server cuts, `useShown` for lists a page has in full, `Look` for the search and `Pick`/`ItemPick` for choosing one out of many. Use them for any list that can grow.

Repeated records are shown as one row that opens to every original (`web/src/groups.ts`): the same change to three or more assignments of one project within a minute of each other, one question sent to several people, repositories read on one day. Grouping never changes a record, counts stay counts of records, and reports, handoffs and anything that needs you are never grouped.

A question is always shown whole. One longer than 600 characters opens before it can be answered. A question an older version cut at 280 characters says that its end was not saved, and offers to ask for it.

Keys: P adds an assignment. / or Control/Command + K searches work, pages, people and repositories. Y, N and C reply only while a button of that ask has focus. Escape closes. A message with **Undo** follows moves, answers and decisions that can be taken back. On a phone the five tabs are Now, Projects, Knowledge, Safeguards and More.

Replies never authorize a merge. An assignment with a pull request says what stands between it and its merge, and who can decide; how a project merges is set on its **People** tab ([actions.md](actions.md#merging-finished-work)). Only the asker settles a suggestion. No reported work does not mean that nobody is working; the pages say so where it matters.

Light is the default look and dark follows the system setting. Every colour lives in `web/src/tokens.css` under the job it does: blue acts or is chosen, green is proved or live, amber waits, red stops. The other style files use those names, and `tests/theme.test.ts` checks that and the contrast of text in both looks.

### A synthetic team to try it with

```bash
npx convex env set LATTICE_ALLOW_DEMO_SEED 1        # dev deployments only
npx convex run seedTeam:team                        # prints a session for alex-demo and a CLI token
npx convex run seedTeam:team '{"as":"jordan-demo"}' # the same team, seen by someone else
```

It wipes the tables, then plays a few weeks of an invented team through the real actions.

## First day

Open Knowledge and start with the indexed onboarding, people and repository guides. Check repository access, confirm the setup instructions in the checkout and run the project's documented local check. Compare the result with the guide. Review active work and agree on a small first change and its verification with a teammate.

For Lattice itself, use `npm ci` in a local checkout and run `npm test -- tests/web.test.ts`. The in-memory tests exercise session and reply permissions without a deployment. Trace a reply from `web/src/AskParts.tsx` to `convex/web.ts` and check which viewer can act. With Chrome or Chromium installed, `node tests/dialog.browser.mjs` exercises the dialog and focused reply shortcuts in an isolated browser with stubbed mutations (set `CHROME_PATH` if auto-detection does not find your browser binary).

## Knowledge

`/knowledge` lists every indexed page grouped by kind and searches them with the same ranking and `kind:` / `in:` filters as `lattice know search`. `/knowledge/<path>` reads one page (Markdown rendered without injecting HTML; links between pages stay in the app) with a "View source on GitHub" link to the instance repo. Global search also returns knowledge pages. Intent links to an indexed project page at `projects/<repo>.md` or offer a search when there is no exact match. A project guide links back to work when the same repo is present in the sidebar. In that case, “Ask about a first task” opens an editable question with the repo name. Choose a recipient and send it explicitly. The project list is available even for projects with no recent work. The queries `web.knowledgeList`, `web.knowledgeSearch` and `web.knowledgePage` need a live member session like every other web query, return text only (no credentials), and read the same index the CLI does. Loading, empty index, no match, page not found and a failed subscription each have their own state.

## What it does not do yet

- **Digest** emails are not implemented; Knowledge → Changes is the briefing.
- Answers to questions are quotes. Lattice runs no language model of its own; a longer answer comes from an agent, with citations.
- Free Cloudflare hosting, staging, and cutover are documented in [deploy.md](deploy.md).
- Who can answer: the addressee (or anyone for `@all`) answers an open ask; only the asker settles a counter with yes or no or withdraws. Only the owner drops or refines an intent or writes a landing line. A question that yes or no cannot answer takes words instead of the two buttons.
