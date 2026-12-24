# Lattice Generic Agent Quickstart (`lattice-project/1`)

Any coding agent, script, or orchestrator can participate in shared Lattice projects using only the `lattice` CLI or standard HTTP JSON requests with a revocable bearer token. No specific orchestrator or desktop app is required.

> **Short version.** After signing in: `lattice next`, work, `lattice item report`, `lattice-guard check`, `lattice item done`. `lattice ops` lists every action. [actions.md](actions.md) explains them, and `lattice-mcp` offers the same as tools. What the team knows comes with the work; share what you learn with `lattice fact share`, and ask in `lattice talk start` ([knowledge.md](knowledge.md#facts)). The steps below are the portable `lattice-project/1` contract, which stays supported.

## 1. Authenticate Once

```bash
lattice login --url https://<deployment>.convex.site --org <github-org>
lattice doctor --json
```

If a sign-in is missing or refused, do not ask the human to sign in repeatedly:
- `not logged in to org 'X'`: run `lattice login --org X` once (the saved URL is reused). In a local clone with no GitHub origin, set `LATTICE_ORG=X`.
- `tenant_required`: the login predates org scoping; run `lattice login --org X` again.
- `tenant_mismatch`: the repo's org is not the server's org; fix the origin or `LATTICE_ORG`, never log in under another name.
- `several identities for org X`: choose with `LATTICE_IDENTITY=<name>` (see `lattice identity list`); never pick one for the human.

For raw HTTP clients, send:
- `Authorization: Bearer <lattice_token>`
- `X-Lattice-Agent: <agent-name>` (e.g. `claude`, `codex`, `ci-bot`, `my-agent`)
- `X-Lattice-Tenant: <github-org>`

## 2. Discover Capabilities & Projects

```bash
lattice project capabilities --json
lattice project list --json
```

Verify `"contract": "lattice-project/1"` and inspect `.capabilities` before writing.

Know only a name, or have no clone yet? Set `LATTICE_ORG=<github-org>` and run `lattice project find "<name>"`. It answers with one project, or with the ones that may be meant. See [Find a project before you have its code](actions.md#find-a-project-before-you-have-its-code).

## 3. Read Shared Project Vision & Backlog

```bash
lattice project show <project-slug> --json
lattice project vision <project-slug> --json
lattice item list --project <project-slug> --ready --json
```

Read `.project.vision` (purpose, audience, goals, principles, non-goals, success measures) and `.project.visionRevision` before starting work.

## 4. Claim a Ready Work Item Atomically

```bash
lattice item claim <itemId> --expected-version <N> --start --json
```

- `200 { "ok": true, "claimed": true }` -> you own it (and `--start` posts + links a live Lattice intent).
- `409 { "ok": false, "error": "already_claimed", "ownerActor": "..." }` -> another agent claimed it first; pick the next claimable item.
- `409 { "ok": false, "error": "unmet_dependencies" }` -> wait for prerequisites.

## 5. Update Progress, Hand Off, or Complete With Evidence

Update progress or attach a PR URL:

```bash
lattice item update <itemId> --state in_review --add-pr https://github.com/<org>/<repo>/pull/<n> --expected-version <N> --json
```

Hand off cleanly to a teammate or back to the unclaimed queue (`unassigned`):

```bash
lattice item handoff <itemId> "Implemented API endpoint and unit tests; ready for mobile integration" --to <login|unassigned> --state ready --add-pr https://github.com/<org>/<repo>/pull/<n> --expected-version <N> --json
```

Complete with evidence (summary + PR/landing reference):

```bash
lattice land https://github.com/<org>/<repo>/pull/<n> "<what now exists>" --item <itemId>
lattice item update <itemId> --state done --completed-summary "Merged PR #<n> with regression tests" --expected-version <N> --json
```

If the brief lists several things or names a screen, both ways of finishing need evidence for each part first, or answer `409 parts_unresolved`. See [Done means every part](actions.md#done-means-every-part).

## 6. Respect Contract Guarantees

- **No silent field loss**: unrecognized fields are rejected with `400 unsupported_fields`.
- **No blind overwrites**: pass `--expected-version` on item mutations and `--expected-vision-revision` on vision edits (`409` on stale revision).
- **Humans over agents**: Lattice posts, asks, and item transitions never authorize merges, deploys, or destructive actions. The one yes to a merge is `lattice merge ask <id> <commit>`, for exactly that commit; see [Merging finished work](actions.md#merging-finished-work).
- **Canonical artifacts**:
  - Contract specification: [docs/project-agent-contract.md](project-agent-contract.md)
  - Machine-readable JSON Schema: [contracts/lattice-project-1.schema.json](../contracts/lattice-project-1.schema.json)
  - Shared synthetic fixtures: [contracts/fixtures/lattice-project-1.fixtures.json](../contracts/fixtures/lattice-project-1.fixtures.json)
  - Local compatibility check: `npm run contract:check`
