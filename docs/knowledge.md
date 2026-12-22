# Knowledge

Knowledge has two sources that people and agents read in one place:

- **Connected repositories.** The written pages of every repository someone connects, with where each came from and whether it still holds.
- **The organization's own folder**, described from [Configuration](#configuration-convex-environment) on.

## Connected repositories

`lattice know connect` adds every repository that both the GitHub App and you can open. `lattice know connect reader-app` adds one. The web app has the same under **Knowledge → Sources**. Nothing is read before someone connects it.

**What is read:** READMEs, contributing and architecture notes, `docs/`, decisions, runbooks, handbooks, lessons, `CODEOWNERS`, and the commands in `package.json`. Not code, build output, or files whose name suggests a secret. A line that looks like a password, key or token is replaced before anything is stored, and the page says that a line was held back.

**Kept fresh:** a push reads only the files that changed. An hourly run catches anything missed. A slow run that was overtaken cannot publish over a newer one.

**How far to trust a page:**

| Status | Meaning |
| --- | --- |
| Verified | It stands like this on the repository's default branch, or a person confirmed it |
| Worked out | Lattice derived it, for example from `package.json` |
| Not checked | Written by an agent or teammate; nobody has confirmed it |
| May be out of date | The code or a source it describes changed afterwards, or someone flagged it |
| Replaced | A newer decision or page took its place |

Two pages that say different things about one fact, such as the Node version, show the conflict on both.

**Articles** (`lattice know write`) explain something across repositories in three lengths and must cite their pages. When a cited page changes, the article is marked. `know check` (a person decides) confirms a page.

**Questions** (`lattice know ask "…"`, or select words on a page) are answered with quotes and their pages. If no page answers, Lattice says so. An agent can then write an answer with `know answer`, which needs citations.

### Who can read what

GitHub decides. Lattice asks it who can open each connected repository, keeps the answer for at most six hours, and drops it when GitHub reports a change of access. With no fresh answer the page is hidden. Search, answers, article summaries, maps, counts and suggested reading use the same filter. An article needs access to **every** repository it cites. Disconnecting a repository removes its pages; its assignments still follow GitHub's answer.

## The organization's own folder

Org knowledge is Markdown in the instance repo's `knowledge/` folder (example: `acme-kb`). Git holds the text, history and review. Lattice keeps a **search index** of it in Convex (table `knowledge`, search index `search_text`), so `lattice know` answers fast without cloning anything.

## Configuration (Convex environment)

| Variable | Meaning |
| --- | --- |
| `LATTICE_INSTANCE_REPO` | `owner/repo` of the instance repo. Unset: knowledge is off and the push hook does nothing. |
| `LATTICE_KNOWLEDGE_DIR` | Folder inside it. Default `knowledge`. |
| `LATTICE_GITHUB_APP_ID`, `LATTICE_GITHUB_APP_PRIVATE_KEY` | The GitHub App ([github-app.md](github-app.md)), installed on the instance repo. Needs **Contents: read** to index. `know add` needs **Contents: write** (the manifest asks for read; raise it on the App's settings page, or `know add` answers `502 github_403`). |

## Indexing

A push to the instance repo's **default branch** that touches `knowledge/` (or whose commit list is empty or capped at 20) runs a sync with the App's installation token:

1. Claim a generation number first (only the newest claim may write or publish; an older sync still in flight is refused as `superseded`), then resolve the repo's **current** default-branch head (whatever commit the webhook named, so a late or redelivered push cannot roll the index back) and read its tree; keep `knowledge/**/*.md` up to 200 KB each.
2. Compare with the indexed copy and refuse (`knowledge_too_large`) if live plus staged rows would exceed 12 MB of stored UTF-8 text, links and metadata.
3. Fetch only blobs whose git sha differs from the indexed copy, in batches of 8, staging each batch under the claimed generation. Staged rows are invisible to search, show and lint.
4. Publish in one write: the staged generation becomes visible, replaced and removed pages are dropped (removal only when GitHub did not truncate the tree), and one `knowledge.saved` event per change is appended.

Limits: at most 2000 pages and 3 MB of Markdown in total, and 12 MB of stored rows counting live plus staged (a full rewrite needs room for both; the index must be readable in one Convex query); a larger repo is refused with `knowledge_too_large` rather than half-indexed. Links per page are capped at 1000.

A failed or superseded sync (GitHub error, a newer sync, no credentials) publishes nothing, so the index stays exactly as it was and never fails the webhook. To rebuild by hand: `npx convex run knowledge:syncInstance '{}'`.

Page title: front matter `title:`, else the first `# heading`, else the file name. Kind: front matter `kind:`, else by folder (`decisions/` decision, `runbooks/` and `howtos/` howto, `projects/` project, `people.md` person, `repos.md` repo, anything else fact). `from: [ref, ...]` in front matter records the intent, landing or PR a page came from.

`lattice know search` looks here first, and in connected repositories when this folder has no result. `lattice know show repo:path` opens a page of a connected repository.

## Search

`lattice know search <words>`: every word must appear; ranking weights title, then path, then text. Words split on anything that is not a letter or digit, so `consent_version_unknown` finds that name. Filters: `kind:decision` (aliases `playbook`/`runbook` for `howto`) and `in:runbooks`.

## Web

The board's Knowledge screen browses, searches and reads the same index for signed-in org members; see [web-ui.md](web-ui.md#knowledge). CLI tokens are not web sessions, and web sessions do not reach `/api/know/*`.

## Add

`lattice know add <path.md> --title T [--kind K] [--from REF]... "<text>"` (or `--file F`, or `-` for stdin) asks the server to commit `knowledge/<path>` to the default branch as the GitHub App. The commit message names the actor: `knowledge: add knowledge/howtos/retries.md (by alice/claude)`. An existing page is refused unless `--force`. After the commit the server runs the same full sync of the current head, so the page (and anything else already in git) is indexed at once. This commits straight to the default branch; the git history is the review.

## Lint

`lattice know lint`:

- **broken**: a relative link to a `.md` page or folder inside `knowledge/` that does not exist. Exit 1.
- **orphan**: a page no other page links to (folder links count for every page in the folder; the root `README.md` is exempt).
- **stale index**: a `README.md` that does not list a page beside it, or a sub-folder below it.

Links that leave `knowledge/`, absolute URLs, anchors and non-Markdown files are not checked; `#anchor` targets are not verified. Orphans and stale indexes only warn.

## Tests

`tests/knowledge.test.ts` runs the whole path against `tests/fixtures/acme-kb/`, a fully synthetic 55-page knowledge folder with fictional names and no real org data.
