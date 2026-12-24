# Safeguards

A safeguard turns a correction that keeps coming back into something the code checks by itself. Nothing is switched on for a repository until a person does it.

## From a correction to a safeguard

1. **Record it.** `lattice guard correct reader-app raw-date "Dates ignored the reader's language" --ref <review link> --bad '<wrong line>' --good '<right line>'`. Several comments on one change count once, so one long review is not a pattern.
2. **Propose.** When independent corrections share a cause, an agent proposes a safeguard with the root cause and the strongest method that fits. The order is fixed: architecture, then types, then a lint rule, then a test, then a page. A weaker method needs the reason each stronger one does not work.
3. **Prove.** `lattice-guard prove <id>` puts the old mistakes back and checks that the safeguard finds them, accepts the corrected lines, stops a new one, leaves old ones alone, and passes three times in a row.
4. **Decide.** A person starts it, then raises it one step at a time.

| Level | What it does |
| --- | --- |
| Proposed | Nothing |
| Counts only | Records what it would have said. Nobody is interrupted. |
| Advises | Tells the agent |
| Fixes by itself | Changes the new line when there is one right answer, and says so |
| Blocks | Fails the check |

A level can be raised only when the evidence is there. The web app and `lattice guard show` say what is missing. Lowering is always possible.

**Only new violations count.** Lines that already broke the rule when it was tried are listed and left alone. Moving or indenting one does not make it new.

**Exceptions** name one file, a reason and an end date of at most 90 days. A person agrees to each. An expired exception stops working by itself.

## Checking a change

```bash
lattice-guard check --base main --item w7k2p
```

It checks one exact commit, never unsaved files, and reports a line for each check:

| Check | What it looks at |
| --- | --- |
| Safeguards | New violations of this repository's rules |
| Tests kept | No test was deleted, skipped, narrowed or given retries |
| Break once | Each new or changed test fails on the code before the change |
| Three clean passes | Each passes three times in a row, without retries |
| Commands | The commands the repository named, such as `npm test` |
| Bounds | Imports that a part of the code may not have |
| Silenced | New `eslint-disable`, `@ts-ignore` and similar |
| Packages | New dependencies, which someone should decide about |
| Size and risk | How much changed, how many files use it, and whether a risky path is touched |
| Left for later | New `TODO`s and blocks that grew very long |
| Pictures | A visible change is shown before and after (`--before <link> --after <link>`, or `--pictures <link>` for a page that has both) |

A safeguard can also be a command: a type check, one test, or a machine-checked model (method `formal`). Such a check exists only where a repository proposed one and a person started it.

Every check starts at **Counts only**. `lattice guard set` (a person decides) changes a check, for every repository or for one.

**Independent review.** `lattice change review <repo> <sha> pass --note "…"` is about one exact revision. Nobody who worked on the change can review it, and a new commit needs a new review. A low-risk change needs only that tests are kept and warnings are not silenced. A normal one also needs the repository's own checks, the test proofs and a review. A high-risk one adds its size and its new packages to what has to be settled.

The report also names the files the change touches. They decide whether a [merge](actions.md#merging-finished-work) always needs a person. Only `--before` with `--after` counts as pictures there.

Agents name themselves with `X-Lattice-Agent`. Lattice can tell two *people* apart from their sign-in, but two agents of one person only by that name. Where that is not enough, require a person's review.

## When it says “verified”

An agent's own report is shown as *reported*. It becomes *verified* only when GitHub says that the check run `lattice-safeguards` succeeded on the same commit. Add this workflow to a repository to get it. Lattice never adds it for you.

```yaml
name: safeguards
on: pull_request
permissions: { contents: read }
jobs:
  lattice-safeguards:            # this name is what Lattice looks for
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with: { fetch-depth: 0, ref: "${{ github.event.pull_request.head.sha }}" }
      - uses: actions/checkout@v4
        with: { repository: daveonthegit/lattice-public, path: .lattice }
      - run: npm ci
      - name: Check against the safeguards
        env:
          LATTICE_URL: ${{ vars.LATTICE_URL }}
          LATTICE_TOKEN: ${{ secrets.LATTICE_TOKEN }}
          LATTICE_AGENT: ci
          LATTICE_ORG: ${{ github.repository_owner }}
          BASE: origin/${{ github.base_ref }}
        run: |
          export LATTICE_CONFIG_DIR="$RUNNER_TEMP/lattice"
          (umask 077; mkdir -p "$LATTICE_CONFIG_DIR"
           jq -n '{url:env.LATTICE_URL, token:env.LATTICE_TOKEN, org:env.LATTICE_ORG, login:"ci"}' >"$LATTICE_CONFIG_DIR/$LATTICE_ORG.json")
          .lattice/bin/lattice-guard check --ci --base "$BASE"
```

`--ci` fails the run when the rules cannot be read. Without it an unreachable server never stops anyone. Pin both checkouts to a commit you have read. A pull request can change the code that runs here, so give the token to trusted branches only.

**Blocking is only as real as GitHub makes it.** A failed check stops a merge only if `lattice-safeguards` is a required check on the branch. Lattice reads that setting and says so beside every blocking safeguard: *stops a merge*, *fails the check but GitHub would still merge*, or *not known*. It never changes the setting. The older `lattice` check is different: it is always neutral and must not be required ([github-app.md](github-app.md)).

## Do they help?

`lattice guard metrics`, or **Results** in the web app: how often each cause came back before and after its safeguard, mistakes that reached the main branch, exceptions, wrong alarms, changes sent back, and how many reviews passed the first time. A safeguard younger than 30 days is marked as too new to judge.
