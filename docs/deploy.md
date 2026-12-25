# Deploying an instance

Lattice is a Convex project with a static React web app (`web/`). Each org runs its own Convex deployment for live state and HTTP actions, and serves the web app plus custom-domain API/webhook proxy for free on Cloudflare Workers Static Assets (`deploy/cloudflare-worker/`).

## 1. Convex (human: one browser sign-in)

```bash
npm install
npx convex login            # browser step
npx convex deploy           # creates/updates the production deployment
```

Free plan is enough (see README, "Convex Free Plan Limits"). Every deployment has two URLs:

- **HTTP actions URL:** `https://<deployment>.convex.site` (used by the Worker proxy for `/api/*` and `/github/*`)
- **Client / realtime URL:** `https://<deployment>.convex.cloud` (used by `VITE_CONVEX_URL` in the web build and `CONVEX_CLOUD_URL` in the Worker CSP)

## 2. Environment (Convex env vars)

| Variable | Notes |
| --- | --- |
| `LATTICE_GITHUB_ORG` | required for `/api/login` and web sign-in (fails closed when unset) |
| `LATTICE_ORG_NAME` | `look` header slug and web org label |
| `LATTICE_PUBLIC_URL` | public API/webhook base URL, e.g. `https://lattice.example.com` |
| `LATTICE_WEB_URL` | public web UI URL used by `/github/setup` manifest, e.g. `https://board.example.com` |
| `LATTICE_INSTANCE_REPO` | instance repo for `knowledge/` indexing, e.g. `acme-kb` |
| `LATTICE_SETUP_TOKEN` | temporary, GitHub App manifest setup only; unset afterwards |
| `LATTICE_GITHUB_APP_ID`, `LATTICE_GITHUB_WEBHOOK_SECRET`, `LATTICE_GITHUB_APP_PRIVATE_KEY` | from the App setup callback / App settings |
| `LATTICE_GITHUB_CLIENT_ID`, `LATTICE_GITHUB_CLIENT_SECRET` | required for web GitHub sign-in (`webAuth.completeSignIn`); from the App setup callback / App settings |
| `LATTICE_WEB_SESSION_DAYS` | optional: how many days a web sign-in lasts, 30 when unset; see below |

Keep secret values in your own secret manager, not in the repository, and copy them into the Convex deployment environment with `npx convex env set`. The example below assumes a helper named `secret-run`; substitute your own tool.

```bash
secret-run lattice prod --only LATTICE_GITHUB_ORG,LATTICE_GITHUB_CLIENT_ID,LATTICE_GITHUB_CLIENT_SECRET -- sh -c '
  npx convex env set --prod LATTICE_GITHUB_ORG "$LATTICE_GITHUB_ORG"
  npx convex env set --prod LATTICE_GITHUB_CLIENT_ID "$LATTICE_GITHUB_CLIENT_ID"
  npx convex env set --prod LATTICE_GITHUB_CLIENT_SECRET "$LATTICE_GITHUB_CLIENT_SECRET"
'
```

`secret-sync` has no Convex destination, so this copy is a manual step after each change. Rotate by writing your secret store first, then re-running it. Never set `LATTICE_ALLOW_DEMO_SEED` or `LATTICE_ALLOW_ANY_GITHUB_USER` on a production deployment.

### How long a web sign-in lasts

A web sign-in lasts 30 days from the moment of signing in. Set another number of days, up to 365, with `npx convex env set --prod LATTICE_WEB_SESSION_DAYS 14`. Parts of a day work too (`0.5`); anything that is not a positive number counts as unset. The setting applies to new sign-ins: those from before keep the end they were given.

Being a member is checked separately. Every hour the server asks GitHub, as the App, about each signed-in person whose last confirmation is more than two and a half hours old. Whoever has left the organization loses their web sessions then, or at once when the App also sends `organization` events ([github-app.md](github-app.md#permissions-and-events)). CLI and agent tokens are not part of this.

A session without a confirmation from the last 8 hours stops working, and goes on by itself when GitHub confirms the person again. **So sign-ins longer than 8 hours need the App:** `LATTICE_GITHUB_APP_ID` and `LATTICE_GITHUB_APP_PRIVATE_KEY` set, the App installed on the organization, and its **Members: Read-only** permission. Without them everyone signs in again after 8 hours. `npx convex run --prod sessions:checkMembers` asks right away; when it cannot, the reason is in the deployment's log.

> **Upgrading a server that already has data?** Run the one-time labeling step right after deploying: see [legacy-org-labeling.md](legacy-org-labeling.md).

## 3. Build and verify the web frontend

Vite reads repo-root `.env.local` by default, which may point to a local/dev Convex deployment from `npx convex dev`. Always pass `VITE_CONVEX_URL` explicitly when building for staging or production, and always run `npm run web:verify` before deploying:

```bash
VITE_CONVEX_URL=https://happy-otter-123.convex.cloud npm run web:build
npm run web:verify
```

`npm run web:verify` checks `web/dist/` against `deploy/cloudflare-worker/wrangler.toml`:

- `VITE_CONVEX_URL` uses `https://*.convex.cloud` (not `.convex.site` or `localhost`) and matches `CONVEX_CLOUD_URL` / `CONVEX_SITE_URL` in `wrangler.toml`.
- The built JS bundle contains the intended Convex URL and no stale dev/local backend URL.
- `index.html` uses root-relative `/assets/...` paths so deep links (`/i/:id`, `/people/:login`, `/repos/:repo`, `/auth/github/callback`) resolve assets cleanly.
- `robots.txt` disallows indexing and no backend secret markers leaked into `web/dist/`.

For a staging build targeting a different Convex deployment, pass `--env staging --expected-convex-url https://<staging-deployment>.convex.cloud`.

## 4. Free Cloudflare hosting (web app + API/GitHub proxy)

Convex custom domains need the Pro plan. On Cloudflare's free tier, `deploy/cloudflare-worker/` hosts the built SPA (`web/dist`) via Cloudflare Workers Static Assets **and** proxies `/api/*` and `/github/*` to `CONVEX_SITE_URL` on the same Worker. The setup command on **First steps** gives people the address they have the web app open on (`lattice login --url <that address>`), so any other host for `web/dist` must proxy `/api/*` too.

### Routing, security, and cache boundaries

| Path | Handling | Cache boundary | Security notes |
| --- | --- | --- | --- |
| `/api`, `/api/*` | Proxied verbatim to `CONVEX_SITE_URL` (all methods, query, headers, raw body) | `Cache-Control: no-store`, `CDN-Cache-Control: no-store`, edge cache disabled | Auth tokens and org data are never cached; bearer token / GitHub org check enforced by Convex |
| `/github`, `/github/*` | Proxied verbatim to `CONVEX_SITE_URL` (raw body bytes untouched) | `Cache-Control: no-store`, `CDN-Cache-Control: no-store`, edge cache disabled | Exact webhook bytes preserved so `X-Hub-Signature-256` verifies; SPA `form-action 'self'` CSP is NOT applied so `/github/setup` can POST to GitHub |
| `/assets/*` | Served strictly from `ASSETS` (`web/dist/assets/*`) | `public, max-age=31536000, immutable` on `200`; `no-store` on `404` | Missing hashed chunks return `404`, never `index.html`; `X-Content-Type-Options: nosniff` |
| `/auth`, `/auth/*` (including `/auth/github/callback`) | Serves SPA `index.html` (`200`) on `GET`/`HEAD` | `Cache-Control: no-store`, `CDN-Cache-Control: no-store` | `Referrer-Policy: no-referrer` prevents OAuth `code`/`state` leakage; strict CSP + `X-Frame-Options: DENY` |
| `/`, `/asks`, `/i/*`, `/people/*`, `/repos/*`, `/unannounced`, `/knowledge`, `/text`, other UI deep links | Exact non-HTML static file (e.g. `/robots.txt`) if present, else SPA `index.html` (`200`) on `GET`/`HEAD` | `Cache-Control: no-cache`, `CDN-Cache-Control: no-store` | Strict CSP (`script-src 'self'`, `connect-src` pinned to exact `CONVEX_CLOUD_URL` `https:`/`wss:`), `X-Frame-Options: DENY`, `X-Robots-Tag: noindex, nofollow`; non-`GET`/`HEAD` returns `405` |

All org data stays gated in Convex (`convex/web.ts` requires a live `lws_...` session minted only after active `LATTICE_GITHUB_ORG` membership is verified in `convex/webAuth.ts`). The static bundle contains no org records or secrets.

### Staging deployment and verification

`[env.staging]` in `deploy/cloudflare-worker/wrangler.toml` deploys a separate Worker (`lattice-proxy-staging`) on `workers.dev` with `routes = []` so it cannot inherit or disturb `board.example.com` or `lattice.example.com` (uncomment `[[env.staging.routes]]` if you prefer a custom staging hostname such as `board-staging.example.com`).

1. Build and verify the frontend (`npm run web:build && npm run web:verify`).
2. Deploy staging from `deploy/cloudflare-worker/`:
   ```bash
   npx wrangler deploy --env staging
   ```
3. Temporarily register `<staging-origin>/auth/github/callback` on your GitHub App (Settings -> Callback URL; GitHub Apps allow up to 10 callback URLs).
4. Verify staging end-to-end:
   ```bash
   STAGING="https://lattice-proxy-staging.<account-subdomain>.workers.dev"

   # API health & no-store boundary
   curl -sSi "$STAGING/api/health"
   # Expect: 200, {"ok":true,"service":"lattice"}, Cache-Control: no-store, CDN-Cache-Control: no-store

   # SPA root, deep links (including dot-containing repo names), and auth callback
   for p in "/" "/asks" "/i/test" "/people/alice" "/repos/acme-kb" "/repos/example.com" "/auth/github/callback"; do
     printf '%s -> ' "$p"
     curl -sS -o /dev/null -w '%{http_code} %{content_type}\n' "$STAGING$p"
   done
   # Expect: 200 text/html; charset=utf-8 for all paths

   # Auth callback cache/referrer headers
   curl -sSI "$STAGING/auth/github/callback" | grep -iE 'cache-control|referrer-policy|content-security-policy|x-frame-options'
   # Expect: Cache-Control: no-store, Referrer-Policy: no-referrer, CSP with connect-src https://happy-otter-123.convex.cloud wss://happy-otter-123.convex.cloud

   # Missing hashed asset must 404 (never index.html) and POST on UI route must 405
   curl -sS -o /dev/null -w 'missing-asset=%{http_code}\n' "$STAGING/assets/does-not-exist.js"
   curl -sS -X POST -o /dev/null -w 'post-ui=%{http_code}\n' "$STAGING/asks"
   # Expect: missing-asset=404, post-ui=405

   # Unsigned webhook must reach Convex and be rejected with 401
   curl -sS -X POST -H 'Content-Type: application/json' -H 'X-GitHub-Event: ping' -d '{}' "$STAGING/github/webhook" -w '\nHTTP %{http_code}\n'
   # Expect: 401 {"ok":false,"error":"invalid_signature"}
   ```
5. Open `$STAGING` in a browser:
   - Confirm the Sign-in screen renders with `acme` and an enabled **Continue with GitHub** button (not "Sign-in is not set up").
   - Complete GitHub sign-in as an `acme` org member, confirm the live Now screen loads, hard-reload a deep link (e.g. `$STAGING/asks` or `$STAGING/repos/acme-kb`), and confirm no CSP errors appear in DevTools console.
   - Optional: verify a non-member GitHub account sees the refusal screen and receives no session.

## 5. GitHub App and instance repo

Follow [github-app.md](github-app.md) for initial setup. For an existing App (your existing App):

- **Webhook URL:** keep `https://lattice.example.com/github/webhook` (both `lattice.example.com` and `board.example.com` proxy `/github/webhook` identically, so no webhook migration is required).
- **Callback URLs:** add `https://board.example.com/auth/github/callback` (keep `https://lattice.example.com/auth/github/callback` if web access via `lattice.example.com` is also desired; remove any temporary staging callback URL once staging verification is finished).
- **Homepage URL (optional):** update to `https://board.example.com`.
- **Permissions:** keep **Members: Read-only** (for org membership verification) and never make the `lattice` check required.
- **Secrets:** ensure `LATTICE_GITHUB_CLIENT_ID` and `LATTICE_GITHUB_CLIENT_SECRET` are stored in your secret store (under your production secrets path) and copied into Convex prod env alongside `LATTICE_GITHUB_APP_ID`, `LATTICE_GITHUB_WEBHOOK_SECRET`, and `LATTICE_GITHUB_APP_PRIVATE_KEY`, and set `LATTICE_WEB_URL=https://board.example.com`.

The example instance repo is `acme-kb`; its `knowledge/` folder is where org Markdown lives.

## 8. Verify (general)

```bash
curl -s https://<public url>/api/health
lattice login --url https://<public url> --org <github-org>
lattice look
```

