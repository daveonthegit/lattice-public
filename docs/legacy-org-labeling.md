# Labeling existing requests and history before an upgrade

**Applies to:** a Lattice server dedicated to **one** organization (`LATTICE_GITHUB_ORG` set) that already holds data written before organization labels existed. Brand-new or empty servers need nothing. Shared multi-organization hosting is out of scope: the step refuses to run there.

## Why

Team requests (asks), activity (intents), deliveries (landings), GitHub activity and event history are now scoped by an organization label. Rows written earlier have no label, so after the upgrade they disappear from `look`, the web app and orchestrators, and replying to an open ask returns `ask_not_found`. This one-time step stamps your organization onto those rows. Nothing is lost by skipping it, but nothing old is visible until you run it.

## What it changes, and what it never touches

- **Changes:** the `tenant` label on `asks`, `intents`, `landings`, `gh_activity` and `events` that have none, and adds your organization to `actors.seenTenants` (agent presence). Event payloads, ids, links, replies, states and timestamps are not modified. (This is the only sanctioned edit to the append-only event log.)
- **Never touches:** `tokens`, `sessions`, `people`, projects, milestones, work items, overlaps. Rows that already carry your label are left as they are.
- **Legacy tokens and sessions stay unlabeled on purpose.** Labeling them would grant access nobody approved. Affected people run `lattice login` again (web sessions simply sign in again). `preview` reports how many exist.

## It stops, and changes nothing, when

- `LATTICE_GITHUB_ORG` is unset, or differs from the organization you pass.
- Any record in any table carries a different organization, a blank label, or a non-lowercase variant of yours (this also catches a server that was shared).
- Any ask/intent/landing id is duplicated.
- A landing, intent or GitHub activity row links to an intent or work item that does not exist.
- Two steward intents would collide on the same task once labeled.

Each is listed by table and document id in `preview` output. Investigate and fix the data (or restore from backup) before retrying; never loosen the check.

## Procedure

Run from the repo root of the version you are deploying, against the dedicated deployment (add `--prod` for production). `ORG` is the lowercase organization, exactly as in `LATTICE_GITHUB_ORG`.

1. **Back up.** `npx convex export --prod --path ./lattice-backup-before-label.zip` (keep it outside the repository). This is your recovery point.
2. **Deploy the upgrade** (`npx convex deploy`). Until step 5 finishes, old rows are hidden (not changed or lost). Do this at a quiet moment and run steps 3-5 straight away. Do not let people reply to asks or file activity in between: new writes are labeled correctly and unaffected, but you would be answering against an incomplete view.
3. **Preview** (read-only):
   `npx convex run --prod legacyOrgLabel:preview '{"org":"ORG"}'`
   Check `ok: true`, `conflicts: []`, and that the per-table `unlabeled` counts and `toLabel` are what you expect. Note the `fingerprint`.
4. **Apply** (all-or-nothing, one transaction):
   `npx convex run --prod legacyOrgLabel:apply '{"org":"ORG","expectedFingerprint":"<fingerprint>"}'`
   It refuses if the data changed since the preview, and rolls back if its own post-check fails. Save the returned `manifest` somewhere safe (needed only for revert).
5. **Verify**:
   `npx convex run --prod legacyOrgLabel:verify '{"org":"ORG"}'` must report `verified: true` (no conflicts, nothing unlabeled). Then spot-check: `lattice look --all` shows the open asks and live work, and replying to an old ask succeeds.

**Rerun safety.** `apply` on an already-labeled or empty store changes nothing and returns `noop: true`; running it twice is harmless.

**Large stores.** Each call runs in one Convex transaction and reads every row of the five tables. If a store is large enough to exceed Convex's per-transaction read limit, the call fails before writing anything; stop and ask for a batched variant rather than splitting it by hand.

## Recovery

- **Immediately after apply, before anyone writes again:** `npx convex run --prod legacyOrgLabel:revert '{"org":"ORG","manifest":<manifest from apply>}'` removes the label only from the rows the manifest lists (and only where it still equals `ORG`). That returns the store to its pre-apply labels.
- **Later, or if unsure:** restore the step 1 backup with `npx convex import --prod --replace-all ./lattice-backup-before-label.zip`. This discards everything written since the backup.
- A failed or refused `apply` leaves the data untouched; there is nothing to recover.
