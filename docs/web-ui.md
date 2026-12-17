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

It fails closed: with no org, client id or client secret configured, nobody can sign in. Every query and mutation in `convex/web.ts` takes the session secret and returns `unauthorized` without a live one. A CLI token is not a web session.

Convex environment, added to the phase 4 list: `LATTICE_GITHUB_CLIENT_ID` and `LATTICE_GITHUB_CLIENT_SECRET` (the manifest setup page now prints both), plus `LATTICE_GITHUB_ORG`. Register `<web>/auth/github/callback` as the App's callback URL (the manifest already does, via `LATTICE_WEB_URL`).

## Screens

Now (who's doing what, overlap chips, open asks, search), Knowledge (search, browse and read indexed pages, see below), Asks (yes / no / counter, new ask), Intent (overlap heads-up, "We talked, carry on", pull it in, refine, drop), Person, Repo, Unannounced (post an intent, ask, ignore), Search, "As text" (the `lattice look` output), sign-in states, and empty states. Keys: `J`/`K` move, `↵` open, `P` post, `A` ask, `/` search, `⌘K` jump, `Y`/`N`/`C` answer.

## Knowledge

`/knowledge` lists every indexed page grouped by kind and searches them with the same ranking and `kind:` / `in:` filters as `lattice know search`. `/knowledge/<path>` reads one page (Markdown rendered without injecting HTML; links between pages stay in the app) with a "View source on GitHub" link to the instance repo. Global search (Now, `/`) also returns knowledge pages. The queries `web.knowledgeList`, `web.knowledgeSearch` and `web.knowledgePage` need a live member session like every other web query, return text only (no credentials), and read the same index the CLI does. Loading, empty index, no match, page not found and a failed subscription each have their own state.

## What it does not do yet

- **Digest** is not yet implemented. Free Cloudflare hosting, staging, and cutover are documented in [deploy.md](deploy.md).
- Who can answer: the addressee (or anyone for `@all`) answers an open ask; only the asker settles a counter with yes or no or withdraws. Only the owner drops or refines an intent or writes a landing line.
