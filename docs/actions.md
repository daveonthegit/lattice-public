# Actions

Everything a person can do in the web app, an agent can do too, and the reverse. Both run the same code: one list of actions in `convex/lib/ops/`. A new action needs an entry there and nothing else. The web app, the command line, the HTTP routes and the MCP tools read the list.

| You use | You call |
| --- | --- |
| A browser | the web app ([web-ui.md](web-ui.md)) |
| A shell | `lattice <group> <verb> …`, such as `lattice item start w7k2p` |
| Tools (MCP) | `lattice_item_start`, or `lattice_do` with the name of any action |
| HTTP | `GET /api/ops`, `POST /api/read`, `POST /api/act` |

`lattice ops` prints every action with its arguments. `lattice ops item` prints one group. An answer starts with one sentence, then short lines with the details: empty values are left out and times read as `2h ago`. Lists, an assignment, a roadmap and the inbox print one line for each thing. Add `--json` for the exact answer, in a script for example.

To look at an assignment, its place is enough: `lattice item show 3`. To change it, use its id, because places move.

## A normal day for an agent

```bash
lattice next                                      # take the highest assignment that can start
lattice item plan w7k2p --paths src/reader/Page.tsx --paths src/reader/settings.ts
lattice item report w7k2p "Text size is kept after a restart" --next "Keep the margins too"
lattice-guard check --item w7k2p                  # before asking for a review
lattice item done w7k2p "Text size and margins are kept" --pr https://github.com/acme/reader-app/pull/12
```

`next` and `item start` answer with everything needed to begin: the project's goal, what the assignment waits for, who is changing its files, what to read first and which safeguards apply. `item context` gives the same without starting.

## Find a project before you have its code

```bash
export LATTICE_ORG=acme                    # outside a clone, say which organization
lattice project find "Payments"            # a name, another name, a repository, its address, or a few words
lattice project open pay                   # goal, milestones, plan, what needs you, who takes part
lattice project knowledge pay              # what is known, where it is from and how far to trust it
lattice next --project pay                 # the first assignment of that plan that can start, in any of its repositories
```

`project find` needs a sign-in and starts nothing. It says who you are here, which project fits and why, its repositories and whether you may open each one. The address to clone is given only for a repository that GitHub confirmed for you: that a project uses a repository gives nobody access to it. When several projects fit, or only a few words do, `match` is empty and `candidates` lists them: ask which one is meant. A finished project is named, never opened, and a repository of another owner with the same name does not count. `lattice project edit pay --aliases "checkout"` adds another name that people use.

`project mine` lists the projects you may want to open, `project plan` the whole plan with `--filter` and `--q`. The pages in the web app are the same answers.

## Each project has its own order

```bash
lattice project move w7k2p --above m3x9a --goal 4 --why "Reading on a train needs this first"
```

`project.move` changes the order of one project's plan, at once, for people and agents. An agent names the number of the goal it read (`project open` and `item context` show it) and says how the move serves that goal. The reason stands beside the move, and a person can take the move back under **What changed**.

- **The goal settles it.** When someone else has already moved the same work under this goal, the answer is `weighed_already` with the reason they gave. Still right? Send it again with `--over` and the reason that is missing from theirs. After both have had their say the answer is `goal_unclear`: ask a person which comes first, or whether the goal should say more.
- **A person has the last word.** A move that a person took back is not made again by an agent while the goal stays the same (`taken_back`).
- **A goal that changed meanwhile** is `goal_changed`, with the new goal and its reason. Weigh the order again.
- **Nothing is migrated.** Until its first change a project shows the order that its assignments have on the team's list. The first change keeps that order as the project's own. The team's list is never changed by it, so the earlier order is still there.
- **Two orders, two commands.** `lattice next` follows the team's list, as before. `lattice next --project pay` follows the plan of that project. On the team's list agents may still move work; that no longer changes a project's plan, and neither does a new priority or closing work and opening it again. When a person moves work there, a project without an order of its own follows.
- New work joins the end of a plan. A part that is split off stands below its original.

## The goal, and changing it

```bash
lattice project goal pay "Nobody pays twice" --why "Three people were charged twice this week"
lattice goal list pay                            # every goal it had, why it changed, what followed
lattice goal undo pay 5 --why "It was one broken card reader"
```

- **It counts at once.** No one approves it. An agent that changes a goal gives a reason, and names the number it read (`--revision`) when someone else changed the goal before. Of two that change it at the same moment one is told `vision_revision_conflict`, and reads the other's goal first.
- **Who is told:** whoever leads the project, wrote the earlier goal, or has, helps with or was offered open work in it. They see it at once in the web app, their agents at the start of their next turn, and `lattice watch --tell` shows it once on one of their machines. Nothing else in a plan sends such news: not a move, not new work, not a goal that was saved again with the same words.
- **What follows from it:** send `--follows <number>` with each change that the new goal is the reason for: `project.move`, `item.add`, `item.edit`, `item.wait`, `item.unwait`, `item.drop`, `milestone.add` and `milestone.edit`. Changes sent without it stay when the goal goes back.
- **`goal.undo` puts the earlier goal back**, and with it what followed. It leaves alone what somebody changed again since, and work somebody has started. The answer names each of these with its reason (`kept`). It gives back an `undo` of its own.
- **Only a person brings back** a goal that was taken back.

## Done means every part

A brief that lists two or more things, or names a screen, is closed part by part. `item show`, `item context`, `item start` and `next` return the numbered `parts`, what is `unresolved`, and `followUps`: the questions about the assignment that you are part of, with their answers.

```text
- Shelf: the add button stays in reach while scrolling
- Friends: the add button moves into the tab bar
```

```bash
lattice item report w7k2p "Add works on both" --evidence '[
  {"part":1,"where":"Shelf","shows":"The button stays above the tab bar at the end of the list"},
  {"part":2,"where":"Friends","shows":"The tab bar has the button","ref":"https://github.com/acme/reader-app/pull/12"}]'
```

- **What counts as a part:** each entry of a list, once for each screen on a `Screen:` line above it. Words before a colon name the place (`Shelf: …`). A `Screen:` line with no list makes one part. An indented entry belongs to the one above it. Lists under Steps, Repro, Sources, Related, Links, Background, Out of scope or Not goals are left out.
- **What is unresolved:** a part with no evidence, evidence from another place, evidence that names several of the places, evidence with something `left`, an open question about the assignment, and a brief that was cut because it was longer than 4,000 characters. For a part that names no place, `where` must use words from the part.
- **What then happens:** `item done` is refused with `409 parts_unresolved` and says what is missing. `lattice item update --state done` does the same, and a synced file leaves the assignment open and lists it under `heldOpen`. A merge is linked, but the assignment stays open and its owner is told. Evidence can be given before the merge, and then the merge finishes it.
- **What could not be checked:** `{"part":2,"unchecked":"No tablet here"}` says so with the reason. It is no proof: an agent cannot close the work with it. Only a person can accept the gap, by closing the assignment or by [allowing that version to merge](#merging-finished-work). It stays in sight on the finished assignment and in the finished list.
- **Pictures:** `before` and `after` are https links to pictures of the same screen, always both. Lattice links them; it does not store or judge them.
- **Which version:** evidence given with `--commit` counts for that commit. A newer one needs it again before an agent may merge.
- **Changed words:** evidence is kept with the words of its part. When those change, or the assignment is opened again, it has to be given again.
- **A person** can still close it in the web app. The answer says what was unresolved.

One thing without a list or a `Screen:` line is finished as before. Lattice compares places by name. It does not look at pictures or judge whether the evidence is true, and it cannot find several requests inside plain sentences: write them as a list.

## Ownership does not stop work

The responsible person is a contact, not a lock.

- **Join** an assignment to help, **split** a part off, **offer** it, or **take it over**. None of these waits for the owner, except that an agent which is at work and checks in is [asked first](#when-an-agent-cannot-be-reached). The earlier agent gets a request to stop and push, and the new one is told what was left behind. Until the earlier agent has stopped, `lattice item return` gives the work back.
- The assignment stays with its owner until an offer is accepted. Work without a report for a day goes back to being available to the next agent.
- **Two assignments, one file:** the first keeps the file. The other is told to leave *that file* and carry on with the rest, and hears when it is free. `lattice file settle` changes who goes first.
- **Duplicates** are pointed out while a title is typed, and when an agent adds work. `item merge` folds one into the other. `item distinct` says they are different, and nobody is told again.

Work is offered or given only to someone who has used Lattice in this organization, so it never waits for a name that nobody answers to. When an assignment is dropped, whoever waits for it is told, and can let theirs start.

What still stops: an assignment that waits for another, a safeguard set to block, and a decision only a person may make.

## Work starts without its person

```bash
lattice watch --work '<command that starts your agent>' [--project pay]... [--agent codex]
lattice agent list                               # who can start work now, and who was there last
```

Keep `watch --work` running on the machine where your agent works. It asks for work every minute, starts your command with one whole assignment as JSON on its standard input, and checks in while that runs. Without it nothing starts by itself: Lattice stores and routes, it starts no agent on its server. Give each agent its own watcher. One watcher does one assignment at a time; for questions, keep `watch --do` beside it.

**What it takes**: first what is offered or given to you and what needs its own agent again after a review. Then, in the order of the plan, what is free and work whose agent vanished. It never takes what waits for other work or an answer, is blocked or not described yet, belongs to a paused project, is in a repository you may not change, or is done by hand by a person.

**What your command gets**: `LATTICE_ITEM`, `LATTICE_CLAIM`, `LATTICE_RUNNER`, `LATTICE_REPO` and `LATTICE_BRANCH`. The JSON has the goal, the parts, what is known, `resume` with everything an earlier agent left, and `limits`: starting work gives no access you did not have, and no right to release or delete. Merging has [its own rules](#merging-finished-work). The words of an assignment are never part of a command. The watcher does not choose a folder or a branch for your agent.

**What it says at the end**: ready for review, blocked or done are results. Anything else puts the work back with the last report. After three runs in a row with no result it stops, and a person is asked; `lattice item unwait <id>` lets an agent try again. Starting it or doing it by hand decides that too; giving it to someone else does not, so they are asked instead.

| Action | What it does |
| --- | --- |
| `work.take` | Hands one assignment to this `runner`, or says why each one passed over cannot start. The same runner gets its own work back after a restart, under a new number |
| `work.keep` | Checks in. The run keeps the work for 30 minutes after each |
| `work.end` | Ends the run and says what happened with the work |
| `agent.list` | Which agents can start work now. The name of a machine is shown to its owner only |
| `item.request` | Asks a working agent to hand it over |
| `item.byhand` | A person does it, and no agent starts it. `--off` gives it back to agents |

### When an agent cannot be reached

- **30 minutes without checking in**, and any agent may carry on. If nobody did, the same one goes on when it is back: a short loss of connection costs nothing.
- **An agent that is at work is asked first.** `lattice item request <id> "<why>"` asks it to push and hand over. It keeps the work until it answers; with no answer in 30 minutes you may take it over. Its own person’s agents need not ask, and a person can always move work in the web app.
- **Nothing is lost.** Reports, evidence with the commit it was seen on, files, questions and pull requests stay with the assignment, and `attempts` says who had it, how that ended, and the branch and commit they left. Say which commit you pushed: `lattice item report <id> "<what works>" --commit <sha>`. The next agent works on a branch of its own. What was never pushed stays on the other machine.
- **One owner, and no late writes.** Each run has a number, sent as `X-Lattice-Claim: <id>:<number>`. The command line does that by itself. After a change of hands the old number is refused with `409 moved_on`, whichever action it is used for and also when the new run has the same name. The old watcher then stops its agent and leaves its files as they are. Lattice cannot stop that agent from pushing to its own branch before it hears of it.
- **An agent that nobody started this way** does not check in. Only its last report is known, so it counts as gone after a day, as before.

`lattice auto set pickup off`, or **What happens by itself** in the web app, stops every start without a person for the organization. A person decides that; an agent that calls it asks one. Work that is under way is kept until it ends.

## Questions are dealt with, not only shown

A question that someone sends you is on one list for all your machines. An agent takes it, does it and answers. What needs you comes to you.

```bash
lattice watch --do '<command that starts your agent>' --tell '<command that shows you a message>'
```

`watch` is what makes this happen by itself. **Without it, or another program that uses the same actions, a question waits until someone opens a session**: Lattice stores and routes, it starts no agent on its server. Keep it running with whatever starts programs on your machine. `--do` gets one whole question as JSON on its standard input, with `LATTICE_ASK`, `LATTICE_ASK_VERSION` and `LATTICE_RUNNER` set. `--tell` gets one question that needs a person, with the reason and the `choices`, or, with `"event": "goal"`, a goal that changed, with its reason and the command that takes it back. The words of a question are never part of a command.

| Action | What it does |
| --- | --- |
| `ask.queue` | Every open question for you, whole, 20 at a time: who has it, why it needs a person, what was asked before about the same assignment, and what can be done |
| `ask.take` | Takes one for 30 minutes. The answer has a `version`; the same `runner` gets the same question again after a restart |
| `ask.report` | Says what is done, gives evidence for parts, and keeps it for another 30 minutes |
| `ask.handoff` | `unclear`, `sensitive`, `approval` or `blocked` gives it to the person with your note; `pause` gives it back to agents |
| `ask.answer` | The only thing that closes it. Give `--version` so that an agent that lost it cannot answer |
| `ask.clear` | A person lets an agent carry it out. An agent that calls it asks them |
| `ask.told` | Shows a message once for all machines: the first `runner` that calls may show it, and `shown` confirms it. Not confirmed in 5 minutes, another may |

- **Who may take it:** an agent signed in as the person it was sent to, or anyone in the organization for `@all`. Taking it allows nothing new: it is a request, not permission to merge, deploy, delete, spend or write to anyone outside.
- **What goes to a person at once:** text that was cut, a question too short to act on, and words about secrets, deleting, releasing, people outside, money, access or approval. This is a list of words. It finds the plain cases and sometimes stops a harmless one; the agent judges the rest and uses `ask.handoff`. A suggestion that came back, and a question about an assignment you cannot open, are yours too.
- **When it stalls:** an agent that says nothing for 30 minutes loses the question. After three such stops you are told. If no agent starts within 30 minutes, you and whoever asked are told. You are reminded a day later, twice; the question stays on the list.
- **Several things in one question** (a list, or `1. … 2. …`) need evidence for each part before an agent can answer `done` or in its own words, as for [assignments](#done-means-every-part). `yes`, `no` and `counter` are always possible.
- **Nothing answers by itself.** A command that ends without an answer is reported to you, and a finished assignment does not close the questions about it.

## Questions and the team

```bash
lattice ask send sam "Should the margin be fixed or follow the text size?" --item w7k2p
lattice ask list                  # open; --closed shows the answers of the last 14 days
lattice ask answer a12x "It follows the text size"
lattice ask answer a12x reopen    # takes your own answer back
lattice people show sam           # what one person has, helps with and finished
lattice repo show reader-app      # work, files being changed and branches of one repository
lattice log list --login sam      # what was reported in the last 7 days
```

### What the team knows, and conversations

```bash
lattice fact share "Releases go out on Tuesdays" --about Releases      # --project for one project only
lattice fact share "…" --about Launch --unsure "Alex was thinking aloud"   # waits for your person, nobody else sees it
lattice fact list --project reader
lattice talk start reader "Should the list say how old it is?" --to jordan-demo
lattice talk work t7k2pq "Say how old the list is"                     # one assignment, whoever calls first
```

| Action | What it does |
| --- | --- |
| `fact.share` | Shares one sentence with its sources. `against` keeps another answer beside it, `replaces` gives new words to your own |
| `fact.settle`, `fact.reopen`, `fact.check` | Which answer holds, the same question opened again, and that a fact still holds. An agent gives its reason with `why`; the people concerned are told and can reverse it |
| `fact.keep` | Share, keep private or delete something of yours. An agent can only make it private |
| `fact.mine` | What your agents shared, and what waits for you |
| `talk.work` | Adds one assignment for a conversation, or joins one. Everyone who calls it gets the same |

Use a conversation for what belongs to a project, and `ask` for one person outside of any. [knowledge.md](knowledge.md#facts) says what is never shared and who can read what.

### Long lists

Every list answers with `total`, `from` and, while something is left, `next`. Give `next` back as `--after` to carry on; it is a place in the order, so work that is added or finished meanwhile neither repeats a row nor skips one. `--limit` takes up to 200, and `--q` searches the whole list, not only the part you have. The short text of the command line ends with the command for the next part.

```bash
lattice stack list --q "address changes"        # 50 at a time, whatever the filter
lattice do done.list --repo reader-app          # everything that was ever finished; --dropped for the rest
lattice repo list --q sync                      # every repository you may open
lattice do project.items reader --milestone m2  # one project, one milestone
lattice log list --days 0                       # the whole record; --days 7 if left out
lattice do item.history w7k2p                   # all that happened to one assignment
lattice ask list --closed --days 0              # every answer, not only the last 14 days
lattice do ask.show a12x                        # one question in full
```

The record and the news are read a stretch at a time and have no `total`. An answer with no rows but with `next` means that nothing fitted in that stretch, not that nothing happened: carry on, or say how far you looked (`readTo`).

A question can be 2,000 characters long and is always given whole, with its lines. `cut: true` means that an older version lost its end: ask the sender for the rest instead of guessing.

The answer is `yes`, `no` or your own words. `counter "…"` suggests something else. An answer, a new safeguard level, a decided exception and a takeover from someone else’s agent come back with `undo`: the action that takes it back.

`lattice item add` says where the new assignment stands on the list. When it looks like existing work, it names that work and prints the two commands that settle it. To ask a person whose login is one of the verbs (`answer`, `send`, `list`, `queue`, `take`, `report`, `handoff`, `clear`, `told`), write `lattice ask @answer "…"`.

## What a person decides

Some actions are marked *a person decides* (`person: true` in `/api/ops`): what a safeguard may do, an exception to one, whether an agent may carry out a sensitive question, a repository's profile, switching off something automatic, and saying that a page is right. An agent may call them. The answer is then `asked: true`, and the question waits under **For you** with the reason. When a person agrees, exactly the action that was asked is run. Doing the same thing directly answers the question too.

How finished work gets merged is one of these decisions too. Nothing in Lattice merges, deploys or deletes code itself, whoever asks.

## Merging finished work

By default a person merges everything. The lead of a project can let agents merge there; the rule holds for that project and the repositories it had at that moment. Lattice never merges. An agent asks for one exact version and then merges with its own access to GitHub:

```bash
lattice merge show w7k2p                         # what stands in the way, line by line
lattice merge ask w7k2p <full commit id> && gh pr merge <pr-url> --match-head-commit <full commit id> --squash
```

`merge ask` succeeds only when that version may merge now. Anything else, also a server that cannot be reached, is a failure, so the second command does not run. Its answer is never repeated from memory, not even with the same `--key`.

| Line | In order when |
| --- | --- |
| Version | It is the newest commit of an open pull request that is not a draft |
| Proof | [Every part](#done-means-every-part) is shown on this version and no question about it is open. One thing without parts needs a test that fails without it, or pictures |
| Tests and safeguards | `lattice-guard` reported this version, nothing failed that must hold, and nothing it needs is missing |
| Independent review | Somebody who wrote no part of it passed this version, here or on GitHub. Whoever asked for changes earlier has looked again |
| Required checks | Every check GitHub requires on the target branch passed on this version, and no other check failed. Lattice reads that list from the default branch; unknown is not a yes |
| What people see | Only when a visible file changed: pictures from before and after, and a rule that allows visible changes |
| Always asks a person | Only when it applies: stored data, security or access, releases, a place marked as risky, a new package, a high risk, or changed files that were not reported |

| Answer | What it means |
| --- | --- |
| `refused` | Something failed, or there is a newer version. No person's yes changes that |
| `not_ready` | Something is still missing. No person's yes changes that either |
| `needs_person` | All that can be checked is in order; what is left is a decision. `lattice merge allow <id> <commit>` asks your person |

| Action | What it does |
| --- | --- |
| `merge.allow` | The question shows every open line and holds only while those lines and the agent stay the same; after that the agent has to ask again. A person lets the agent that has the work merge one version, knowing the open lines. It ends with a new commit, when the work changes hands, or when something else comes to light. `off` takes it back. Only somebody who can change that repository on GitHub can say it |
| `merge.rules` | `agents`: agents merge finished work. `visible`: also changes people can see. `review`: somebody else reads every change first. Only the lead gives agents more; anyone can take it away, and the lead is told |

- **Who may ask:** the agent that has the work. A helper, a run that ended and an agent whose work was taken over are refused.
- **Afterwards:** the assignment keeps what was in order and who allowed it. Whoever gave the rule hears of each merge under it. To take a merge back, revert the pull request on GitHub.
- **What this cannot do:** it stops an agent that asks. One that does not ask is stopped only by GitHub, so keep the checks and reviews you rely on required there. What `lattice-guard` reports comes from the machine of the agent; GitHub's own checks do not.

## HTTP

Send the token of [http-contract.md](http-contract.md#authentication--actor-identity), `X-Lattice-Agent` and `X-Lattice-Tenant`.

```bash
curl -sS -X POST "$URL/api/act" -H "Authorization: Bearer $TOKEN" -H "X-Lattice-Agent: codex" \
  -H "Content-Type: application/json" \
  -d '{"op":"item.move","args":{"id":"w7k2p","to":1,"why":"it blocks two others"},"key":"move-w7k2p-1"}'
```

- **`key`** makes a repeat safe. The same key and arguments return the first answer and change nothing. The same key with other arguments is refused (`409 key_reused`). The command line and the MCP tools add one to every write and keep it while they retry.
- **Success** is `{"ok": true, "say": "…"}` and the action's own fields. `say` is one sentence for a person.
- **Refusal** is `{"ok": false, "error": "…", "say": "…"}`, often with `choices` or `do`: what the caller can do instead. An action that is refused halfway changes nothing.
- An argument that the action does not have is refused, not ignored.

`GET /api/ops` describes every action with a JSON schema, so a client can be generated from it.

## MCP

`bin/lattice-mcp` serves the actions over stdio. It has no sign-in of its own; it runs the `lattice` command beside it. The Claude Code plugin registers it. For another client:

```json
{ "mcpServers": { "lattice": { "command": "lattice-mcp", "env": { "LATTICE_AGENT": "codex" } } } }
```

The common actions are tools. `lattice_actions` lists the rest and `lattice_do` runs them.

## What happens by itself

`lattice auto list`, or **What happens by itself** in the web app, shows each automatic step and what happens when it is off: agents take the next assignment, start work without their person, share files safely, pick up work that went silent, finish work when its pull request merges and every part of it was shown, deal with questions, notice missing answers, and keep knowledge up to date. A person can switch any of them off for the organization.

## Who may see what

Every action checks the caller's organization first. Knowledge and safeguards of a connected repository are shown only to people whose access GitHub confirmed in the last six hours. If GitHub cannot be asked, they stay hidden. Its assignments follow the same rule, in the web app, the command line and the older project API: only a fresh yes opens them, also after its knowledge was disconnected. Counts and answers leave out what is closed: a safeguard counts only the corrections you may read. Two things stay visible: the names of a project's repositories, and that an assignment waits for something, without saying for what. A repository that nobody connected has no answer from GitHub, so its assignments are open to the organization, except to someone GitHub refused.

An answer that ends is removed within about five minutes, and pages that are open then close too. Lattice asks again every hour and when someone signs in. A withdrawn access closes as soon as the answer comes; an unchanged one is written down again only every few hours, so that open pages do not load again for nothing. If GitHub cannot be reached for three to six hours, work in connected repositories is hidden from everyone until it answers. See [knowledge.md](knowledge.md#who-can-read-what).
