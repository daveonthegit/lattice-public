# Lattice

Lightweight org work awareness for people and their agents: **see** who is doing what, **pull in** finished work, and **steer clear** of each other.

Each org runs its own Convex project for live state (intents, landings, asks, overlaps, GitHub activity, and an append-only event log). Org knowledge stays as Markdown in the org's own git repository.

## What you get

- **One ranked list** of the team's work, with goals, owners, progress, next steps and evidence. People drag it; agents take from the top.
- **Work that keeps moving.** Agents start ready work without their person, join, split, hand over, and carry on where another one vanished. Only the shared file waits, not the whole assignment.
- **Projects that open first**, each with a plan in its own order, what needs you, who takes part and what is known. Agents keep the order right by themselves; the project's goal settles what comes first.
- **Goals that hold everyone together.** Anyone, person or agent, can change a goal with a reason. Everyone with a part in it is told at once, and one step takes the goal back with what followed from it.
- **Project roadmaps** with milestones and progress counted from finished work.
- **One body of knowledge** read from connected repositories, limited to what GitHub lets each reader open, with sources, freshness and conflicts.
- **Facts and conversations** that people and agents share: one sentence with its source, two answers kept until one is settled, private when an agent is unsure, and one assignment for what is agreed.
- **Safeguards** that turn repeated corrections into checks. They start by counting only, and a person decides each step up.
- **The same actions for people and agents**: web app, `lattice` command, HTTP and MCP tools.

Start with [docs/actions.md](docs/actions.md), then [docs/web-ui.md](docs/web-ui.md), [docs/knowledge.md](docs/knowledge.md) and [docs/safeguards.md](docs/safeguards.md).

## Phase 1 Scope (Convex Core)

This repository currently implements Phase 1:

- **Convex schema & append-only event log** (`convex/schema.ts`): `events`, `people`, `actors`, `tokens`, `intents`, `landings`, `asks`, `gh_activity`, `overlaps`, `projects`, `milestones`, and `work_items`.
- **CLI-facing HTTP actions** (`convex/http.ts`): `/api/health`, `/api/login`, `/api/tokens/revoke`, `/api/intents`, `/api/intents/touch`, `/api/intents/drop`, `/api/look` (plain text and `--json`), `/api/landings`, `/api/asks`, `/api/asks/reply`, and `/api/projects*` (projects, milestones, prioritized backlog items, atomic claiming, portable sync/export, participation, and onboarding). See [docs/http-contract.md](docs/http-contract.md) and [docs/project-agent-contract.md](docs/project-agent-contract.md) for the full contracts.
- **Overlap detection** (`convex/lib/overlaps.ts`, `convex/lib/dbHelpers.ts`): detects overlaps within the same repo by shared touched file (ignoring lockfiles and configured paths), same branch, same PR URL, or same area label. Overlaps only notify and never block.
- **36 h quiet + expiry lifecycle** (`convex/expiry.ts`, `convex/crons.ts`): intents go `quiet` after 36 hours without a touch and `expired` 24 hours later (60 hours total), deactivating their overlaps. A periodic cron runs every 15 minutes.
- **Safe `look` renderer** (`convex/lib/lookRenderer.ts`, `convex/lib/sanitize.ts`): renders the agent-facing text view fenced as untrusted informational data, collapses user text to one line with control characters stripped, and enforces a strict 1,200-character budget.

## Phase 4: GitHub App

Signed webhook receiver (`/github/webhook`), manifest-flow setup (`/github/setup`), unannounced-work tracking, auto-landing on merge, and a PR check named `lattice` that is always `neutral`. See [docs/github-app.md](docs/github-app.md). Never make the check required.

## Phase 5: Web UI

A live React UI (`web/`) with GitHub App sign-in and org-member-only access: each project with its plan, the team's ranked list with requests beside it, assignments, roadmaps, the knowledge reader, safeguards, questions, activity, unlinked branches, people and repositories. See [docs/web-ui.md](docs/web-ui.md).

## Phase 6: Knowledge

The instance repo's `knowledge/` Markdown is indexed in Convex on push webhooks, and `lattice know search|show|add|lint` use it. See [docs/knowledge.md](docs/knowledge.md).

## Deployment

See [docs/deploy.md](docs/deploy.md).

## CLI: `lattice` (Phase 2)

`bin/lattice` is a thin client in bash + `curl` + `jq` (plus `gh` for `login`). All logic lives on the server.

### Install

```bash
install -m 0755 bin/lattice bin/lattice-mcp bin/lattice-guard /usr/local/bin/   # the last two need Node.js 20+
lattice login --url https://<deployment>.convex.site --org <github-org>
```

`login` sends `gh auth token` to the server once and stores the returned revocable Lattice token in `~/.config/lattice/<org>.json` (mode 0600; the GitHub token is never stored). The org is picked for later commands from `LATTICE_ORG`, or the owner of the `origin` remote, never a fallback: a missing, unparseable or other-org origin (or an `LATTICE_ORG` that disagrees with the origin owner) is refused instead of using whatever config exists.

Local copies: a clone of a local checkout (`origin` is a filesystem path or `file://`) takes the org from the source checkout's own origin. If the source has none, set `LATTICE_ORG=<org>`; it is refused only when a real GitHub owner conflicts. `login` refuses to save a config under an org name other than the one the server serves, and a repeat `login` reuses a still-working sign-in (`--force` for a new token). `login` uses the active `gh` account via `gh auth token`; it never stores that token and never switches `gh` accounts.

Several logins: each org can hold several named identities on this machine (`lattice login --org acme --identity bob` writes `acme+bob.json`; the plain `acme.json` is the `default` identity). With more than one identity for an org, pick one with `LATTICE_IDENTITY=<name>` or pin it per repo with `lattice identity use <name>`; otherwise commands refuse rather than guess. `lattice identity list|status|logout` act on the selected org and identity only (`list --all` shows every org's names and logins, never tokens). `logout` revokes that identity's token on the server and removes only its file.

### Use

```text
lattice next | inbox | ops [word]                       # take work, see what needs you, list every action
lattice item|stack|project|know|guard|change <verb> …   # any action; see docs/actions.md
lattice post "<what>" [--size S|M|L] [--area a,b] [--branch B] [--task ID] [--item ID]
lattice look [--repo R | --all | --me] [--json]
lattice land <pr-url> "<what now exists>" [--intent ID] [--item ID]
lattice ask <login|@all> "<text>" [--ref ID]
lattice reply <ask> yes|no|counter "<text>"
lattice drop <intent>
lattice project find "<name>" | open|plan|knowledge <project> | move <item> <place> | mine   # one project, also before you have its code
lattice project capabilities|list|create|show|vision|vision-set|milestone|participation|export|sync ...   # see docs/project-agent-contract.md
lattice item list|add|update|claim|release|handoff ...
lattice onboard [project] [--json]
lattice doctor [--json]
lattice know search <words> | show <path> | add <path.md> ... | lint   # org knowledge, see docs/knowledge.md
lattice init [--force]            # LATTICE.md, AGENTS.md stanza, .claude/settings.json + .codex/hooks.json hooks
lattice hooks install             # git pre-push hook; chains an existing one; refuses when core.hooksPath is set
lattice watch --do CMD [--tell CMD] # an agent deals with questions sent to you; what needs you is shown to you
lattice watch --work CMD [--project P] # your agent takes and does ready work by itself; see docs/actions.md
lattice wait --asks [--timeout S] # wait for an ask addressed to you
lattice hook session-start|prompt|git|stop [--json]   # internal, for hooks (Phase 3)
```

The repo name comes from the `origin` remote (falling back to the directory name). Environment: `LATTICE_AGENT` (actor suffix, default `cli`), `LATTICE_TASK` (task id on posts), `LATTICE_STEWARD_MANAGED=1` (Steward-managed session: Steward posts the intent at dispatch, so the git hook never posts or touches one), `LATTICE_QUIET=1` (session-start hook prints only when an overlap exists; no waiter), `LATTICE_WAIT=1` (opt in: the Stop hook waits up to `LATTICE_WAIT_TIMEOUT` seconds, default 20, for an ask), `LATTICE_IDENTITY` (named sign-in), `LATTICE_CONFIG_DIR`, `LATTICE_CACHE_DIR`.

**Failure rule:** if the server cannot be reached, every command prints `lattice: offline, nothing posted` and exits 0, except `lattice merge ask`, which fails because no answer is not a yes; `hook` subcommands always exit 0, print at most a few lines, and stay silent on any error. Lattice never stops work.

### CLI tests

```bash
npm run test:cli
```

Runs `tests/cli/run.sh` against a local mock HTTP server (`tests/cli/mock_server.py`, Python 3) and a `gh` stub. No network or Convex account needed.

## Local Setup

Requirements: Node.js 20+ and npm. No Convex cloud account or login is required to typecheck or run the test suite.

```bash
npm install
npm run typecheck
npm test
```

Tests run in-memory against Convex's `convex-test` harness with Vitest (`@edge-runtime/vm`).

### Optional: Running a Local Convex Dev Backend

When you are ready to exercise HTTP requests against a running local backend (without deploying to cloud), run:

```bash
npx convex dev --local
```

Configure environment variables on your Convex deployment:

| Variable | Purpose | Default |
|---|---|---|
| `LATTICE_GITHUB_ORG` | **Required for `/api/login`.** GitHub org required for membership checks; when unset, `/api/login` refuses with `503 org_not_configured` | _(unset — login closed)_ |
| `LATTICE_ALLOW_ANY_GITHUB_USER` | Local dev opt-in only: set to `1` to allow any valid GitHub user to log in without `LATTICE_GITHUB_ORG` | _(unset)_ |
| `LATTICE_ORG_NAME` | Short org slug shown in the `look` header | `lattice` |
| `LATTICE_IGNORE_FILES` | Comma-separated extra file names or `*.ext` patterns ignored by overlap detection (in addition to common lockfiles) | _(unset)_ |

## Convex Free Plan Limits

Each org can run its own Convex project on Convex's Free plan ($0/month, per team, with hard caps rather than surprise overage billing). From Convex's pricing and limits documentation:

- **Function calls:** 1,000,000 / month
- **Database storage:** 0.5 GB
- **Database I/O:** 1 GB / month
- **Data egress (bandwidth):** 1 GB / month
- **Action compute:** 20 GB-hours / month
- **File storage:** 1 GB
- **Search storage:** 0.5 GB
- **Team size:** up to 6 developers, up to 40 deployments per team
- **Max document size:** 1 MiB

For a small org (~10 people and their agents), Lattice's live-state traffic fits comfortably inside the Free plan (the 15-minute expiry cron alone is ~2,880 function calls/month).


## Pre-Publication Safety

`daveonthegit/lattice-public` is the canonical public application source; private tenant deployments stay separate. Before pushing any branch or opening a PR, run the full check suite including the pre-publication privacy scan:

```bash
npm run typecheck
npm test
npm run test:cli
npm run contract:check
npm run prepub:check -- --all-commits
```

See [AGENTS.md](AGENTS.md) and [docs/publishing.md](docs/publishing.md) for contributor/worker requirements, PR/asset scanning, and optional local private blocklists.

## License

MIT — see [LICENSE](LICENSE). Bundled fonts and icons keep their own licenses; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Agent wiring (Phase 3)

Enforcement comes from hooks, not from agents choosing to read a file. Every hook is offline-safe (silent, exit 0, never denies a tool call) and is a no-op when `lattice` is not on `PATH`.

| Event | Runs | Effect |
| --- | --- | --- |
| SessionStart (startup/resume/clear) | `lattice hook session-start` | `look` for this repo becomes context (quiet mode: only on overlap) |
| PreToolUse, Bash | `lattice hook git` | only for `git commit`/`git push` (checked from the tool-call JSON): posts an intent from the branch name or last commit subject if none is live for actor+repo+branch, else touches it with changed files; prints one line |
| UserPromptSubmit | `lattice hook prompt` | new asks/overlaps for you only, cached 60 s, usually nothing |
| Stop (opt-in `LATTICE_WAIT=1`) | `lattice hook stop` | waits briefly for an ask, off when `LATTICE_QUIET=1` |

**Claude Code:** `plugins/lattice` is a plugin (`hooks/hooks.json`, `skills/lattice/SKILL.md`, and the `lattice-mcp` tools); the repo root `.claude-plugin/marketplace.json` lists it. Try it with `claude --plugin-dir plugins/lattice`. Without the plugin, `lattice init` merges the same hooks into `.claude/settings.json`.

**Codex:** `integrations/codex/hooks.json` (SessionStart, UserPromptSubmit, PreToolUse `^Bash$`); `lattice init` writes it to `.codex/hooks.json`. Codex asks you to trust project hooks once (`/hooks`); the project must be trusted too.

**Git:** `lattice hooks install` writes `.git/hooks/pre-push` (never blocks; an existing hook is kept as `pre-push.pre-lattice` and still runs, with its exit code). If `core.hooksPath` is set it writes nothing and prints the line to add.

Hook commands use `--json` so the text reaches the agent as `additionalContext`; plain stdout that begins with `[` is parsed as JSON by Claude Code and Codex. Text written by other people stays inside the server's `[lattice data]` fence and on one line.
