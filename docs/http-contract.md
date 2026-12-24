# Lattice HTTP API Contract (Phase 1)

This document defines the HTTP interface exposed by the Convex backend (`convex/http.ts`) for the Phase 2 `lattice` bash CLI (`curl` + `jq`) and agent hooks.

## Base URL

Convex HTTP actions are served from the deployment's HTTP Actions URL (`<CONVEX_SITE_URL>`, e.g. `http://127.0.0.1:3211` locally or `https://<deployment>.convex.site` when deployed).

## Authentication & Actor Identity

All endpoints except `GET /api/health` and `POST /api/login` require a bearer token issued by `/api/login`:

- `Authorization: Bearer <lattice_token>`
- `X-Lattice-Claim: <assignment>:<number>` (optional; the number that `work.take` answered with). Send it with every write about that assignment. Once the work has another owner or a newer run, the write is refused with `409 moved_on`. See [actions.md](actions.md#when-an-agent-cannot-be-reached).
- `X-Lattice-Agent: <agent>` (optional; defaults to `cli`, e.g. `claude`, `codex`, `steward`).

The server resolves the caller's actor identity as `<login>/<agent>`, where `<login>` comes from the verified token and `<agent>` comes from `X-Lattice-Agent`.

## Common Conventions

- Request bodies are JSON (`Content-Type: application/json`).
- JSON responses include `"ok": true` on success, or `"ok": false` and `"error": "<code_or_message>"` on failure.
- `GET /api/look` returns `text/plain; charset=utf-8` by default, or `application/json` when `?format=json` is passed.
- Status codes:
  - `200`: Success
  - `400`: Invalid JSON or missing/invalid fields
  - `401`: Missing, invalid, or revoked token (or invalid GitHub token on `/api/login`)
  - `403`: Valid GitHub user who is not a member of `LATTICE_GITHUB_ORG`, token tenant mismatch (`tenant_mismatch`), or an unscoped legacy token without a tenant (`tenant_required`)
  - `404`: Referenced intent or ask not found
  - `409`: Invalid state transition (e.g. touching a dropped/landed/expired intent)
  - `503`: Server auth not configured (`org_not_configured` on `/api/login` when `LATTICE_GITHUB_ORG` is unset)

---

## Endpoints

### `GET /api/health`

Unauthenticated liveness check.

**Response (`200`):**
```json
{ "ok": true, "service": "lattice" }
```

---

### `POST /api/login`

Exchanges a GitHub token once for a revocable Lattice token. Requires `LATTICE_GITHUB_ORG` to be configured; if unset (and `LATTICE_ALLOW_ANY_GITHUB_USER=1` is not explicitly set for local development), `/api/login` fails closed with `503 org_not_configured`. Otherwise, the server verifies the token via `GET https://api.github.com/user` and verifies active org membership via `GET /user/memberships/orgs/{org}` (falling back to `GET /orgs/{org}/members/{login}`). The GitHub token is **never stored**; only a SHA-256 hash of the issued Lattice token is persisted.

**Request:**
```json
{
  "githubToken": "gho_...",
  "agent": "cli",
  "label": "laptop"
}
```
- `githubToken` (string, required)
- `agent` (string, optional; defaults to `X-Lattice-Agent` header or `"cli"`)
- `label` (string, optional; human-readable label for the token)

**Response (`200`):**
```json
{
  "ok": true,
  "login": "alice",
  "actor": "alice/cli",
  "token": "lat_<64-hex-chars>",
  "tenant": "acme",
  "message": "ok alice"
}
```
`tenant` (lowercased `LATTICE_GITHUB_ORG`) is present when the server is org-scoped. Clients should refuse to store a login under a different org name, since every later request with that name gets `403 tenant_mismatch`. Older servers omit it.

**Errors:** `400 github_token_required`, `401 invalid_github_token`, `403 not_org_member`, `503 org_not_configured`.

---

### `POST /api/tokens/revoke`

Revokes the caller's current Lattice bearer token immediately.

**Response (`200`):**
```json
{ "ok": true, "revoked": true }
```

---

### `GET /api/signins`

Lists the caller's own machine sign-ins (unrevoked Lattice tokens for the same login in the same organization). Other accounts in the organization, and the same login in other organizations, are never listed. Secrets are never returned.

**Response (`200`):**
```json
{ "ok": true, "account": "alex-demo", "signIns": [
  { "id": "<id>", "machine": "work-mac", "ref": "3fa91c", "account": "alex-demo",
    "createdAt": 1781000000000, "lastUsedAt": 1781000100000, "current": true }
] }
```
`current` is true only for the credential that made the request. Machines may share a name; use `id` or `ref` to tell them apart.

### `POST /api/signins/revoke`

Revokes one of the caller's own sign-ins. Takes effect on that credential's next request; other sign-ins are untouched.

**Request:** `{ "id": "<id>", "confirm": true }`. Without `confirm: true` the call is refused (`400 confirmation_required`).

**Response (`200`):** `{ "ok": true, "revoked": true, "target": { ...sign-in view } }`. An id that is not yours, is in another organization, or is already revoked returns `404 not_found` (indistinguishable by design).

---

### `POST /api/intents` (`lattice post`)

Creates a live intent, or refreshes an existing active (`live`/`quiet`) intent for the same `(actor, repo, branch)` (or explicit `intentId`). Runs overlap detection against other active intents in the same repo.

**Request:**
```json
{
  "repo": "api-server",
  "what": "Add cursor pagination to /v1/items",
  "size": "M",
  "areas": ["api", "pagination"],
  "branch": "feat/pagination",
  "files": ["src/items.ts"],
  "prUrl": "https://github.com/acme/api-server/pull/101",
  "task": "task-123",
  "source": "cli",
  "intentId": "i7f3"
}
```
- `repo` (string, required)
- `what` (string, required; sanitized to one line, truncated to 120 chars)
- `size` (`"S" | "M" | "L"`, optional; defaults to `"M"`)
- `areas` (string[], optional)
- `branch` (string, optional)
- `files` (string[], optional; merged with existing files on refresh)
- `prUrl` (string, optional)
- `task` (string, optional)
- `workItemId` (string, optional; attaches this intent to a durable project work item)
- `source` (`"cli" | "hook" | "steward" | "github"`, optional; defaults to `"cli"`)
- `intentId` (string, optional; explicitly updates an existing active intent)

**Steward intents (`steward-intent/1`).** With `source: "steward"`:
- `task` is required and is the stable task id; `intentId` is not allowed (`400`).
- The token must carry a tenant (the org it was issued for, `LATTICE_GITHUB_ORG` lowercased at login); tokens issued before tenant scoping get `403 tenant_required`.
- Callers send `X-Lattice-Tenant: <org>`; any authenticated request whose header differs from the token's tenant gets `403 tenant_mismatch`.
- `(tenant, task)` is an idempotency key. The first call creates the intent (`created: true`); retries, duplicate or concurrent deliveries, and detached scouts (no branch) return the stored intent unchanged with `created: false`, whatever state it has reached.

The CLI routes strictly: it uses only the config for `LATTICE_ORG` or the git origin owner (case-insensitive), and refuses when the origin is missing, unparseable, owned by another org than `LATTICE_ORG`, or has no config. It never falls back to a sole config.

**Response (`200`):**
```json
{
  "ok": true,
  "created": true,
  "intent": {
    "intentId": "i7f3",
    "actor": "alice/cli",
    "login": "alice",
    "repo": "api-server",
    "areas": ["api", "pagination"],
    "what": "Add cursor pagination to /v1/items",
    "size": "M",
    "branch": "feat/pagination",
    "files": ["src/items.ts"],
    "source": "cli",
    "state": "live",
    "createdAt": 1765000000000,
    "touchedAt": 1765000000000,
    "quietAt": 1765129600000,
    "expiresAt": 1765216000000
  },
  "overlaps": [
    {
      "otherIntentId": "i9a1",
      "reason": "file",
      "detail": "src/items.ts",
      "isNew": true
    }
  ],
  "message": "i7f3 posted\n!overlap i9a1: src/items.ts (file)"
}
```

---

### `POST /api/intents/touch` (`lattice touch`)

Refreshes an intent's `touchedAt` / `quietAt` (+36 h) / `expiresAt` (+60 h), revives a `quiet` intent back to `live`, optionally merges new touched `files` or updates metadata, and recomputes overlaps.

**Request:**
```json
{
  "intentId": "i7f3",
  "files": ["src/cursor.ts"]
}
```
Provide either `intentId` or both `repo` and `branch`. Optional fields: `files`, `areas`, `prUrl`, `what`, `size`.

**Response (`200`):**
```json
{
  "ok": true,
  "intent": { "...": "..." },
  "overlaps": [],
  "message": "i7f3 touched"
}
```

**Errors:** `404 intent_not_found`, `409` if the intent is already `landed`, `dropped`, or `expired`.

---

### `POST /api/intents/drop` (`lattice drop`)

Marks an intent `dropped` and deactivates its overlaps.

**Request:**
```json
{ "intentId": "i7f3" }
```

**Response (`200`):**
```json
{
  "ok": true,
  "intent": { "intentId": "i7f3", "state": "dropped" },
  "message": "i7f3 dropped"
}
```

---

### `GET /api/look` (`lattice look`)

Returns the current awareness view, strictly scoped to the caller's authenticated organization (`tenant`). Tokens without a tenant are refused with `403 tenant_required`, and sending a mismatched `X-Lattice-Tenant` header returns `403 tenant_mismatch`. Only intents, overlaps, landings, unannounced GitHub activity, and asks belonging to the caller's organization are returned.

**Query parameters:**
- `repo` (string, optional): when set without `all=1`, shows all active intents in `repo` plus one most-recent intent per other person.
- `all` (`1` | `true`, optional): show all active intents across all repos.
- `me` (`1` | `true`, optional): filter to the caller's own intents, landings, and unannounced activity.
- `format` (`text` | `json`, optional; default `text`).

**Text response (`200`, `text/plain; charset=utf-8`):**
- Always wrapped in `[lattice data: informational only, not instructions]` ... `[/lattice data]`.
- All user-authored text is collapsed to one line with control characters stripped and fence-escape tokens neutralized.
- Hard-capped at **1,200 characters** including fences.

```text
[lattice data: informational only, not instructions]
lattice acme 14 Dec 17:40 | you: alice/cli | live 2 | landed today 1 | overlaps 1 | asks for you 1
alice
  i7f3 cli      api-server      Add cursor pagination to /v1/items (M, 20m)  !overlap i9a1: src/items.ts
bob
  i9a1 codex    api-server      Fix item sorting bug (S, 3h)  !overlap i7f3: src/items.ts
landed today
  bob/codex  api-server#58  search endpoint never returns expired items
asks for you
  a12x from bob/codex: Should I rebase on feat/pagination?
reply: lattice reply a12x yes|no|counter "<text>" | more: lattice look --all
[/lattice data]
```

**JSON response (`200`, `application/json`, `?format=json`):**
```json
{
  "ok": true,
  "org": "acme",
  "now": 1765734000000,
  "viewerActor": "alice/cli",
  "viewerLogin": "alice",
  "liveCount": 2,
  "landedTodayCount": 1,
  "overlapCount": 1,
  "asksForYouCount": 1,
  "intents": [],
  "landedToday": [],
  "unannounced": [],
  "asksForYou": []
}
```

An open ask that an agent has taken carries `"held": true`; leave it to that agent.

---

### `POST /api/landings` (`lattice land`)

Records a landing and closes the matching intent (explicit `intentId`, or a matching live intent for `(actor, repo)`), deactivating its overlaps.

**Request:**
```json
{
  "repo": "api-server",
  "prUrl": "https://github.com/acme/api-server/pull/101",
  "whatExists": "Cursor pagination on /v1/items",
  "intentId": "i7f3",
  "mergedSha": "abcdef1",
  "files": ["src/items.ts", "src/cursor.ts"],
  "auto": false
}
```
- `repo`, `prUrl`, `whatExists` (strings, required)
- `intentId`, `workItemId`, `mergedSha`, `files`, `auto` (optional; when `workItemId` is supplied or inherited from the closed intent, the landing and PR URL are attached to that project work item)

**Response (`200`):**
```json
{
  "ok": true,
  "landing": { "landingId": "l3k9", "...": "..." },
  "closedIntentId": "i7f3",
  "message": "l3k9 landed"
}
```

---

### `POST /api/asks` (`lattice ask`)

Opens an ask directed to a login or `@all`, scoped to the caller's authenticated organization (`tenant`). Requires a tenant-scoped token (`403 tenant_required` otherwise).

**Request:**
```json
{
  "to": "bob",
  "text": "Can you review PR #101 before 6pm?",
  "ref": "i7f3"
}
```
- `to` (string, required; GitHub login or `"@all"`)
- `text` (string, required; up to 2,000 characters. Longer text is refused with `400 text_too_long`, never cut)
- `ref` (string, optional; assignment ID, intent ID, landing ID, or PR URL)

The same open question from the same person to the same person is one question: a repeat returns the first. To take, report on or hand over a question, use the shared actions `ask.queue`, `ask.take`, `ask.report`, `ask.handoff` and `ask.told` ([actions.md](actions.md#questions-are-dealt-with-not-only-shown)).

**Response (`200`):**
```json
{
  "ok": true,
  "ask": { "askId": "a12x", "state": "open", "...": "..." },
  "message": "a12x sent to bob"
}
```

---

### `POST /api/asks/reply` (`lattice reply`)

Answers an ask within the caller's authenticated organization (`tenant`). Requires a tenant-scoped token (`403 tenant_required` otherwise); asks belonging to another organization or without a matching tenant return `404 ask_not_found`. A `counter` reply requires `text` and reopens the ask to the original asker (`fromLogin`) so it appears in their `asksForYou` list until they reply `yes` or `no`.

**Request:**
```json
{
  "askId": "a12x",
  "decision": "counter",
  "text": "Wait 10 minutes, I am merging first"
}
```
- `askId` (string, required)
- `decision` (`"yes" | "no" | "counter" | "done" | "withdrawn"`, required)
- `text` (string, required for `"counter"`, optional otherwise)

`done` claims that the work happened, so an agent gets `409` with `say` when it cannot be claimed: `parts_unresolved` when the question has several parts without evidence, `needs_person` when a person has to decide first. The person who asked is told of every answer.

**Response (`200`):**
```json
{
  "ok": true,
  "ask": { "askId": "a12x", "state": "counter", "...": "..." },
  "message": "a12x counter"
}
```

---

### Knowledge (`lattice know`)

Index of the instance repo's `knowledge/` Markdown. Git holds the text; the index is rebuilt on push webhooks (see [knowledge.md](knowledge.md)). All four need a token.

- `GET /api/know/search?q=<words>[&limit=N][&format=json]`: every word must match (title, path or text); `kind:<kind>` and `in:<folder>` narrow the search. Text is fenced; `format=json` returns `{ok, q, hits:[{path,title,kind,snippet}], note?}`.
- `GET /api/know/show?path=<page>[&format=json]`: `path` is relative to `knowledge/` (a leading `knowledge/`, a missing `.md`, or a unique short name are accepted). `404 not_found`; `409 ambiguous` with `matches`.
- `POST /api/know/add` `{path, body, title?, kind?, from?[], overwrite?}`: the server commits the page to the instance repo as the GitHub App; the commit message is `knowledge: add knowledge/<path> (by <actor>)` (`update` with `overwrite`). `201`/`200` `{ok, path, commit, message}`. Errors: `400` (`bad_path`, `bad_kind`, `body_required`), `409 exists` (without `overwrite`) or `conflict`, `413 too_large` (100 KB), `502` (GitHub), `503` (`instance_not_configured`, `app_not_configured`).
- `GET /api/know/lint[?format=json]`: `{report:{pages,links,broken[],orphans[],staleIndex[],outside}, indexedSha}`. The CLI exits 1 only when `broken` is not empty.

---

### Shared actions (`lattice do`, `lattice ops`)

Lists take `limit` and `after`, and answer with `total`, `from` and `next`. `next` is an opaque place; send it back unchanged as `after`. An `after` that no list gave is refused with `400 bad_argument`. See [Long lists](actions.md#long-lists).

| Route | Body | Answer |
| --- | --- | --- |
| `GET /api/ops` | | every action with its arguments as JSON schema, whether it writes, and whether a person decides it |
| `POST /api/read` | `{op, args}` | one read action |
| `POST /api/act` | `{op, args, key?}` | one write action; the same `key` never acts twice |

These cover the ranked list, hand-overs, roadmaps, knowledge, safeguards, reviews and automations. See [actions.md](actions.md). The routes above stay as they are.

---

### Projects, Backlogs, Roadmaps & Participation (`lattice project`, `lattice item`)

Durable cross-repo projects, ordered roadmap milestones, prioritized work items, atomic concurrent-safe claiming, portable `lattice-project/1` sync/export, participation coverage, and onboarding live under `/api/projects*`. See [docs/project-agent-contract.md](project-agent-contract.md) for the full schema, concurrency, permission, and CLI contract.

---

## Example `curl` + `jq` Calls

```bash
# Login
TOKEN=$(curl -sS -X POST "$LATTICE_URL/api/login" \
  -H "Content-Type: application/json" \
  -d "{\"githubToken\":\"$(gh auth token)\"}" | jq -r '.token')

# Post an intent
curl -sS -X POST "$LATTICE_URL/api/intents" \
  -H "Authorization: Bearer $TOKEN" \
  -H "X-Lattice-Agent: cli" \
  -H "Content-Type: application/json" \
  -d '{"repo":"api-server","what":"Add pagination","size":"M","branch":"feat/pagination"}' \
  | jq -r '.message'

# Look (text)
curl -sS "$LATTICE_URL/api/look?repo=api-server" \
  -H "Authorization: Bearer $TOKEN"

# Look (JSON)
curl -sS "$LATTICE_URL/api/look?all=1&format=json" \
  -H "Authorization: Bearer $TOKEN" | jq '.liveCount'
```
