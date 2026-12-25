# GitHub App

One GitHub App per org watches repos and posts a PR check. It is read-only on code. Nothing here blocks anyone.

## What it does

- **Branch or PR created:** matched to a live (or quiet) intent by author login, repo name and branch. A PR also matches by its URL.
- **Unmatched:** still unmatched after 15 minutes, it shows under `unannounced` in `lattice look` with its author. A cron (every 5 minutes) adopts branches whose intent is posted late. Closed PRs and deleted branches drop off the list. Pushes to the default branch are ignored.
- **Push:** files in the push payload are merged into the matching intent, which feeds overlap detection (same as `lattice post --files`).
- **PR merged:** closes the matching intent and records an `auto` landing whose line is the PR title. Replayed deliveries do not create a second landing. A later `lattice land` still works.
- **Check run `lattice`:** posted on PR opened, reopened, updated and ready-for-review. The summary shows the matching intent, overlaps and an ask hint. The conclusion is always `neutral`, even with no intent and even if something fails; this is enforced by a literal type and tested for every case.

## Permissions and events

Set by the manifest (`buildAppManifest` in `convex/lib/github.ts`):

| Permission | Level | Why |
| --- | --- | --- |
| Contents | read | `create` and `push` payloads |
| Pull requests | read | `pull_request` payloads |
| Checks | write | the `lattice` check run |
| Members | read | org membership, at web sign-in and about every three hours after it |

Events: `create`, `push`, `pull_request`.

Set `LATTICE_APP_FULL_EVENTS=1` before the setup to also subscribe to `pull_request_review`, `check_run`, `member`, `membership`, `organization` and `repository`. Lattice then hears about reviews, the `lattice-safeguards` result, lost access and people who left the organization at once, not at the next hourly look. For an App that exists, tick these events on its settings page. Permissions stay the same, and nothing extra is written.

Letting agents merge finished work needs these events: without `check_run` no required check is ever seen to pass, and every merge waits for a person on GitHub. Which checks are required is read for the default branch of a connected repository, from its protection and its rulesets, each time it is read. Legacy commit statuses are not events here; a branch that requires one keeps waiting. See [actions.md](actions.md#merging-finished-work).

The `lattice` check described here is always neutral. The separate, optional `lattice-safeguards` check is one that a repository adds itself; see [safeguards.md](safeguards.md).

## Setup (done by a person; see [deploy.md](deploy.md))

1. Deploy Lattice to Convex. In the Convex environment set `LATTICE_SETUP_TOKEN` to a long random value, and optionally `LATTICE_GITHUB_ORG` (registers the App under that org) and `LATTICE_PUBLIC_URL` (defaults to the request origin, your `https://<deployment>.convex.site`).
2. Open `https://<deployment>.convex.site/github/setup?token=<LATTICE_SETUP_TOKEN>` and click the button, then **Create GitHub App** on GitHub. This must finish within one hour (GitHub's manifest-code lifetime).
3. GitHub redirects to `/github/setup/callback`, which shows the App id, webhook secret and private key **once**. Nothing is stored. Put them in the Convex environment:
   - `LATTICE_GITHUB_APP_ID`
   - `LATTICE_GITHUB_WEBHOOK_SECRET`
   - `LATTICE_GITHUB_APP_PRIVATE_KEY` (PEM; literal `\n` is accepted)
4. Install the App on the org's repos using the link on that page.
5. Unset `LATTICE_SETUP_TOKEN`; the setup routes then answer 503.

Without the webhook secret the receiver answers 503; without the App id and key the check is skipped (events are still processed).

## Never make the check required

**Do not add `lattice` to required status checks or rulesets.** It is advisory: it is always `neutral` so it can never fail a merge, but a required check that is absent or pending would still block merges. Lattice never blocks work.

## Webhook endpoint

`POST /github/webhook` verifies `X-Hub-Signature-256` (HMAC-SHA256 of the raw body, constant-time compare) before parsing. Bad or missing signature: `401`. Unsupported events and actions: `200`/`202`, ignored. GitHub API failures when posting the check never fail the webhook.

## Knowledge indexing

A push to the instance repo's default branch also re-indexes `knowledge/` (see [knowledge.md](knowledge.md)). `know add` commits as this App, which needs **Contents: write**; the manifest still asks for read only, so raise it on the App's permissions page before using `know add`.

## Web sign-in (phase 5)

The web UI signs people in with this App's user access token. The manifest registers `callback_urls: [<web>/auth/github/callback]` (`LATTICE_WEB_URL`, defaulting to the Convex site URL). For an App you already created, add `https://board.example.com/auth/github/callback` (and any staging callback URL) in the App's settings; see [deploy.md](deploy.md). The web page calls `webAuth.completeSignIn`, which exchanges the `code`, checks org membership (Members permission) and mints a session of 30 days (`LATTICE_WEB_SESSION_DAYS`). The App then keeps confirming the membership with the same permission; see [how long a sign-in lasts](deploy.md#how-long-a-web-sign-in-lasts). The manifest setup page now also prints `LATTICE_GITHUB_CLIENT_ID` and `LATTICE_GITHUB_CLIENT_SECRET`; set them with `LATTICE_GITHUB_ORG`. See [web-ui.md](web-ui.md).
