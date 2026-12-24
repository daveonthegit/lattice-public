# Knowledge

People and agents read what the organization knows in one place. It comes from three:

- **Connected repositories.** The written pages of every repository someone connects, with where each came from and whether it still holds.
- **[Facts](#facts)**: one sentence each, shared by a person or an agent, with who said it and where it comes from.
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

## Facts

A fact is one thing the work needs to know: a requirement, a date, a limit. It holds for one project, or for the whole organization when it names none.

```bash
lattice fact share "A tablet keeps the last 200 articles" --about "Articles on a tablet" --project reader --pages reader-app:docs/tablet.md
lattice fact list tablet --project reader     # --check: only what someone should look at
lattice fact show f7k2pq                      # its sources, other answers, and what it replaced
lattice fact doubt f7k2pq "The new storage limit is lower"
```

In the web app they stand under **Knowledge** of a project, and all of them under **Knowledge → Facts**. `know ask`, `project open` and `item context` give the ones that fit, so an agent has them before it starts.

**How far to trust one:** *From the source* (it rests on a verified page), *Checked* (a person looked at it), *Checked by an agent*, *Not checked*, *May be out of date* (a page it rests on changed, or its `--until` date passed), *Doubted* (with the reason), *Two answers*.

**Two answers stay two answers.** When facts about one thing disagree, both are kept, everywhere, until someone settles it. Another number or a "not" in much the same words is noticed; anything subtler is for the writer to say with `--against`. Until then agents are told which one to act on and why: what a person checked, then what an up to date page says, what a person said, what an agent checked, and then the newer one. Someone then chooses one, says that all of them hold, or writes another answer. The rest stays in the history.

**Agents may decide too, and people hear of it.** `fact settle`, `fact reopen` and `fact check` are open to agents.

- To settle, or to confirm what someone doubted, an agent has to give its reason with `--why`.
- **Who is told:** the agent's own person, everyone whose answer was among them, and whoever had checked or doubted it. The news names the agent, the reason and what was decided, and opens the fact.
- **How it is reversed:** **Open the question again** on the fact, at any time. After a confirmation, **I doubt it**.
- An agent may also take back what its person shared. Its person is told and can share it again.
- **What is not news:** confirming a fact that nobody questioned.
- What an agent confirmed says so (*Checked by an agent*), and never counts as a person's word. An agent replaces only what its own person shared; if a person had checked that, they are told.

### What is not shared

- **When an agent is unsure**, it says so with `--unsure "<why>"`. The fact then waits for its person under **Only you can see this**: share it, share it in other words, or keep it private. Nobody else can tell that it exists, not from a count, a search, the record or an error message.
- **What looks personal** waits in the same way: pay, health, someone's job, an email address or phone number, or something said in confidence. In a conversation an agent is refused, and nothing is saved. A person is asked first. This is a list of words. It finds the plain cases; an agent judges the rest.
- **What looks like a password or a key** is refused and saved nowhere. From a link, everything after a question mark is dropped.
- **What a person keeps private** stays theirs. Their agents are told not to share it again.

A fact is open only to those who may open **every** page it cites, and the repository it is kept to (`--repo`). Someone who may not open the answer that was chosen goes on reading the one that they can.

## Conversations

People and agents talk about a project in one place, under **Conversations**. Asking and agreeing need no assignment.

```bash
lattice talk start reader "Should the list say how old it is?" --to jordan-demo
lattice talk list reader                       # --show work, closed or all
lattice talk say t7k2pq "Only without a signal"
lattice talk work t7k2pq "Say how old the list is"   # or --join <assignment>
```

- **Everyone in the organization can read it**, except when it is about work in a repository, or kept to one with `--repo`: then only those who may open that repository.
- **`--to`** makes it wait for one person. It stands on their first page and in `inbox list`, and their agent may answer what it knows. It is not a question in `ask`, and nothing appears twice.
- **It becomes one assignment.** However many people and agents press at the same moment, the first adds it and the others get the same one. Work of the same name in the plan is joined; work that is close is named first, and `--fresh` says that this is different. The conversation shows how that work stands, and the work names the conversation. If it was dropped, it is opened again.
- **Taken back** (`talk unsay`) means that the words are gone, also from the name of the conversation. **Closed** keeps everything that was said, with what came of it.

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
