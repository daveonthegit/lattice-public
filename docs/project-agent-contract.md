# Lattice Project & Backlog Agent Contract (`lattice-project/1`)

This document defines the canonical, portable HTTP JSON and `lattice` CLI interface for shared project vision, durable cross-repo projects, prioritized backlogs, roadmap milestones, atomic claiming, handoffs, participation visibility, and capability discovery.

Lattice is authoritative for **shared project vision** and **shared work state**. Orchestrators (including Steward) and independent coding agents use the exact same contract without requiring any specific desktop app or orchestrator. Existing awareness endpoints (`/api/intents`, `/api/look`, `/api/landings`, `/api/asks`, `/api/know/*`) remain backward-compatible.

**Canonical contract artifacts:**
- Machine-readable JSON Schema: [contracts/lattice-project-1.schema.json](../contracts/lattice-project-1.schema.json) (`schemaRevision: 1.1.0`)
- Shared synthetic fixtures: [contracts/fixtures/lattice-project-1.fixtures.json](../contracts/fixtures/lattice-project-1.fixtures.json) (`fixtureRevision: 2026-06-15.1`)
- Local compatibility checker: [scripts/contract-compat-check.mjs](../scripts/contract-compat-check.mjs) (`npm run contract:check`)
- Standalone generic agent quickstart: [docs/agent-quickstart.md](agent-quickstart.md)

## 1. Auth, Actor Identity, and Tenant Isolation

All `/api/projects*` endpoints require a revocable Lattice bearer token issued by `POST /api/login`:

- `Authorization: Bearer <lattice_token>` (required; missing/invalid/revoked -> `401 unauthorized`)
- `X-Lattice-Agent: <agent>` (optional, default `cli`; e.g. `steward`, `claude`, `codex`, `generic-agent`)
- `X-Lattice-Tenant: <org>` (must match the token's tenant when supplied; mismatch -> `403 tenant_mismatch`)

Tenant scoping rules:
- Unscoped legacy tokens without a tenant are refused with `403 tenant_required` (on `/api/projects*`, `GET /api/look`, `POST /api/asks`, `POST /api/asks/reply`, `POST /api/intents/touch`, and `POST /api/intents/drop`).
- Every project, vision, milestone, work item, awareness status feed (`GET /api/look`), team ask, and web screen (`web.shell`, `web.now`, etc.) is strictly scoped to the caller's authenticated `tenant`. Cross-tenant reads or writes return `404 not_found` (or `403 tenant_mismatch` if the header conflicts with the token).
- `GET /api/projects*` endpoints default to `application/json`; `?format=text` returns `[lattice data ...]` fenced text.

## 2. Explicit Version, Capability Discovery & Strict Unknown-Field Safety

Callers discover contract version and supported features via `GET /api/projects/capabilities`:

- Returns `contract: "lattice-project/1"`, `supportedContracts: ["lattice-project/1"]`, `schemaRevision: "1.1.0"`, `capabilities` flags (`vision`, `visionRevisionProtection`, `strictUnknownFields`, `optimisticConcurrency`, `atomicClaim`, `handoff`, `portableSync`, `participation`, `onboarding`), `endpoints`, and `enums`.
- **No silent loss of unsupported fields**: every mutating `/api/projects*` endpoint validates request keys against its schema allowlist. Any unrecognized field returns `400 unsupported_fields` with `unsupportedFields: string[]` instead of silently dropping data.
- **No overwriting newer revisions**:
  - Projects carry `projectRevision` (`>= 1`) and `visionRevision` (`>= 0`, increments on every vision update) with editor attribution (`visionUpdatedBy`, `visionUpdatedAt`).
  - Passing a stale `expectedRevision` returns `409 revision_conflict`; passing a stale `expectedVisionRevision` returns `409 vision_revision_conflict` with current `visionRevision` and stored `vision`.
  - Work items carry `claimVersion` (`>= 1`); stale `expectedVersion` returns `409 version_conflict`.

## 3. Shared Project Vision Model

Distinct from project `summary` (one-line description) and roadmap `milestones`, each project carries an optional structured `vision` object:

```json
{
  "summary": "Short shared outcome statement (<= 280 chars)",
  "purpose": "Why this project exists and what problem it solves (<= 2000 chars)",
  "audience": "Who benefits or depends on this work (<= 1000 chars)",
  "goals": ["Concrete goals (each <= 240 chars)"],
  "principles": ["Guiding trade-offs and principles"],
  "nonGoals": ["Explicitly out-of-scope items"],
  "successMeasures": ["Measurable outcomes"]
}
```

## 4. Stable Identifiers & Enums

| Field | Format / Values | Notes |
| --- | --- | --- |
| `projectId` | `^[a-z0-9][a-z0-9._-]{0,63}$` | Durable slug, unique per tenant. |
| `milestoneId` | `^[a-z0-9][a-z0-9._-]{0,63}$` | Slug (or generated `mXXXX`), unique per `(tenant, projectId)`. |
| `itemId` | `w` + 4 Crockford chars (e.g. `w7k2p`) | Stable server-allocated ID; never changes across edits or syncs. |
| `externalKey` | string (`<= 120` chars) | Optional idempotency key unique per `(tenant, projectId)`. |
| `project.status` | `active \| paused \| done \| archived` | Default `active`. |
| `milestone.status` | `planned \| active \| done \| dropped` | Default `planned`. |
| `item.state` | `backlog \| ready \| in_progress \| blocked \| in_review \| done \| dropped` | Default `backlog`. |
| `item.priority` | `0 \| 1 \| 2 \| 3` (or `P0`..`P3`) | `0`=P0 urgent, `1`=P1 high, `2`=P2 medium (default), `3`=P3 low. |
| `item.rank` | number | Deterministic ordering: `priority ASC, rank ASC, createdAt ASC`. |
| `item.claimVersion` | integer (`>= 1`) | Increments on every claim, release, handoff, or update. |

## 5. HTTP Endpoints

All JSON responses carry `"ok": true` on success or `"ok": false, "error": "<code>"` on error.

### Discovery, Projects, Vision & Milestones

| Method & Path | Purpose | Key Parameters / Body |
| --- | --- | --- |
| `GET /api/projects/capabilities` | Contract version, `schemaRevision`, capability flags, endpoints, enums | `?format=json\|text` |
| `GET /api/projects` | List projects with backlog counts and vision summary/revision | `?status=&repo=&format=json\|text` |
| `POST /api/projects` | Create or upsert a project (with optional `vision` and revision guards) | `{ projectId, name, summary?, status?, repos?, lead?, targetDate?, vision?, expectedRevision?, expectedVisionRevision?, createOnly? }` |
| `GET /api/projects/show` | Full project: vision + attribution, blockers, unclaimed priorities, owners, recent handoffs, milestones, backlog, completed history, participation | `?project=<projectId>&format=json\|text` |
| `GET /api/projects/vision` | Read shared project vision, revision, and editor attribution | `?project=<projectId>&format=json\|text` |
| `POST /api/projects/vision` | Update shared vision with revision protection (`expectedVisionRevision`) | `{ projectId, vision, expectedVisionRevision?, why? }`. Everyone with a part in the project is told of a changed goal; without `why` the news says that no reason was given |
| `POST /api/projects/milestones` | Create or upsert an ordered roadmap milestone | `{ projectId, milestoneId?, title, summary?, status?, order?, targetDate? }` |

### Backlog Items, Claiming, Handoffs & Linking

| Method & Path | Purpose | Key Parameters / Body |
| --- | --- | --- |
| `GET /api/projects/items` | List prioritized work items | `?project=&milestone=&repo=&state=&owner=<login\|me\|unassigned>&claimable=1&blocked=1&includeClosed=1&format=json\|text` |
| `POST /api/projects/items` | Create item (idempotent on `externalKey`) | `{ projectId, title, description?, repo?, milestoneId?, state?, priority?, rank?, size?, labels?, dependsOn?, externalKey?, externalRef?, blockedReason?, linkedPrUrls?, linkedIntentIds?, linkedAskIds? }` |
| `POST /api/projects/items/change` | Update fields, state, priority, dependencies, links, completion evidence | `{ itemId, expectedVersion?, title?, description?, repo?, milestoneId?, state?, priority?, rank?, size?, labels?, dependsOn?, blockedReason?, completedSummary?, ownerLogin?, force?, addPrUrls?, addIntentIds?, addAskIds?, addLandingIds?, externalRef? }` |
| `POST /api/projects/items/claim` | Atomic concurrent-safe claim | `{ itemId, expectedVersion?, force?, allowBlocked?, leaseMinutes?, startIntent?, branch?, repo? }` |
| `POST /api/projects/items/release` | Release active claim back to unassigned | `{ itemId, nextState?, blockedReason?, expectedVersion? }` |
| `POST /api/projects/items/handoff` | Hand off item with context note to a teammate or unassigned queue | `{ itemId, note, to?, nextState?, blockedReason?, expectedVersion?, force?, addPrUrls?, addIntentIds?, addAskIds? }` |

Existing endpoints `POST /api/intents` and `POST /api/landings` accept optional `workItemId` to auto-attach intents, landings, and PR URLs onto a work item.

### Sync, Export, Participation & Onboarding

| Method & Path | Purpose | Key Parameters / Body |
| --- | --- | --- |
| `POST /api/projects/sync` | Idempotent portable import/sync (`lattice-project/1`, including vision) | `{ schemaVersion: "lattice-project/1", dryRun?, mode?: "upsert"\|"create_only", forceOwners?, expectedRevision?, expectedVisionRevision?, project, milestones?, items? }` |
| `GET /api/projects/export` | Export portable `lattice-project/1` JSON (with vision, milestones, items) | `?project=<projectId>` |
| `GET /api/projects/participation` | Unannounced work + recent agent activity (distinguishes unknown vs inactive) | `?project=<projectId>&format=json\|text` |
| `GET /api/projects/onboarding` | Actionable setup commands & contract metadata | `?project=<projectId>&format=json\|text` |

## 6. Concurrency, Idempotency & Permission Semantics

- **Concurrent claim safety (`POST /api/projects/items/claim`)**:
  - Serialized server transaction: under concurrent claims, exactly one caller succeeds (`200 { ok: true, claimed: true, alreadyOwned: false, item }`).
  - Same-actor retry is idempotent (`200 { ok: true, claimed: true, alreadyOwned: true, item }`).
  - **Pending named handoff acceptance**: when an item has been handed off to a named recipient (`ownerLogin === callerLogin`, `ownerActor === "<callerLogin>/handoff"`, `handoffTo === callerLogin`), that recipient may accept it via `POST /api/projects/items/claim` from any of their normal authenticated CLI/agent identities without `force: true` (`200 { ok: true, claimed: true, alreadyOwned: false, item }`, replacing `ownerActor` with the claiming actor). Stale `expectedVersion` still returns `409 version_conflict`, unmet dependencies still return `409 unmet_dependencies` unless `allowBlocked: true`, other users still receive `409 already_claimed`, and once accepted, competing agents under the same login are blocked with `409 already_claimed` unless `force: true`.
  - Any other actor (including another agent under the same login on an active claim) receives `409 already_claimed` with `ownerLogin`, `ownerActor`, `claimedAt`, `claimVersion`, and `item`.
  - Unmet dependencies return `409 unmet_dependencies` unless `allowBlocked: true`; closed items return `409 item_closed`; stale `expectedVersion` returns `409 version_conflict`.
  - Explicit `force: true` takeover requires `expectedVersion` and writes an audit event.
- **Release & Handoff**: only the current owner (`ownerLogin === callerLogin`) may `release` or `handoff` without `force: true` (`403 not_owner` otherwise).
- **Change**: any org member in the tenant can prioritize, edit, or link unassigned items; closing or reassigning another owner's claimed item requires `force: true` (`403 not_owner`). Dependency cycles return `400 dependency_cycle`.
- **Evidence for every part**: `state: "done"` on an item whose brief lists several things or names a screen is refused with `409 parts_unresolved` and `unresolved` until each part has evidence. A sync leaves such an item in its state and lists its id in `heldOpen`. See [actions.md](actions.md#done-means-every-part).
- **Portable sync**: preserves active claims by other actors unless `forceOwners: true`, respects `expectedRevision`/`expectedVisionRevision`, and rejects unknown fields (`400 unsupported_fields`).

## 7. Participation Semantics (Unknown vs Inactive & Org Isolation)

`GET /api/projects/participation` (and the `participation` block in `GET /api/projects/show`) is strictly scoped to the caller's authorized `tenant` (organization):
- Only users, repos, recent agents, intents, landings, GitHub activity, and counts attributable to the authorized `tenant` are returned. Other organizations on a shared backend, unrelated or unscoped actors/activity, and another organization's activity for dual-org users are excluded without falling back to unscoped records.
- Missing Lattice data is never used to infer inactivity:
  - `status`: `active_in_lattice` | `unannounced_work` | `no_recent_signal` | `never_seen_in_lattice`.
  - `activityCertainty`: `"observed"` or `"unknown"` (never `"inactive"`).
  - `coverageNote`: always warns that missing Lattice activity does not prove inactivity.

## 8. CLI Surface (`bin/lattice`)

```text
lattice project capabilities [--json]
lattice project list [--status S] [--repo R] [--json]
lattice project create <slug> "<name>" [--repos r1,r2] [--summary "..."] [--vision-summary "..."] [--lead L] [--target YYYY-MM-DD] [--json]
lattice project show <slug> [--json]
lattice project vision <slug> [--json]
lattice project vision-set <slug> [--summary "..."] [--purpose "..."] [--audience "..."] [--goal "..."]... [--principle "..."]... [--non-goal "..."]... [--measure "..."]... [--file F|-] [--expected-revision N] [--why "..."] [--json]
lattice project milestone <project> <milestoneId> "<title>" [--order N] [--status S] [--target YYYY-MM-DD] [--json]
lattice project participation [project] [--json]
lattice project export <project>
lattice project sync <file.json | -> [--dry-run] [--mode upsert|create_only] [--json]

lattice item list [--project P] [--milestone M] [--repo R] [--state S] [--owner L|me|unassigned] [--ready] [--blocked] [--all] [--json]
lattice item add <project> "<title>" [--priority P0..P3] [--milestone M] [--repo R] [--state S] [--size S|M|L] [--depends w1,w2] [--labels a,b] [--key KEY] [--ref REF] [--description "..."] [--json]
lattice item update <itemId> [--state S] [--priority P0..P3] [--rank N] [--milestone M|none] [--repo R|none] [--title "..."] [--blocked-reason "..."] [--depends w1,w2] [--add-pr URL] [--add-intent ID] [--add-ask ID] [--completed-summary "..."] [--expected-version N] [--force] [--json]
lattice item claim <itemId> [--expected-version N] [--start] [--branch B] [--repo R] [--force] [--allow-blocked] [--lease-minutes N] [--json]
lattice item release <itemId> [--state ready|backlog|blocked] [--reason "..."] [--expected-version N] [--json]
lattice item handoff <itemId> "<note>" [--to <login|unassigned>] [--state S] [--add-pr URL] [--expected-version N] [--force] [--json]

lattice onboard [project] [--json]
lattice doctor [--json]
```
