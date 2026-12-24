# Public Source & Pre-Publication Safety

`daveonthegit/lattice-public` is the canonical open-source application repository for Lattice. Private tenant deployments (Convex projects, Cloudflare Workers bindings, secrets, GitHub Apps, and org knowledge repos) live outside this repository.

## What `scripts/prepub-check.mjs` Verifies

`npm run prepub:check` (implemented in `scripts/prepub-check.mjs`, tested in `tests/prepub.test.ts`) scans:

1. **Outgoing repository tree** (tracked and untracked non-ignored files):
   - **Secrets & credentials**: PEM private keys, GitHub tokens, AWS keys, Slack tokens, webhook secrets, Convex deploy keys, high-entropy `lat_` / `lws_` credentials, and JWTs.
   - **Private hosts & real deployments**: non-placeholder `*.convex.cloud`, `*.convex.site`, and `*.workers.dev` hostnames; private RFC1918 and Tailscale IPs; internal suffixes (`*.ts.net`, `*.internal`, `*.local`, `*.corp`); and any URL host outside the public/synthetic allowlist.
   - **Tenant identifiers & private repositories**: GitHub `owner/repo` and org URLs outside the public/synthetic allowlist (including non-public sibling repos), plus any operator-supplied local blocklist terms.
   - **Personal data**: non-synthetic email addresses (allowing `@example.com`, `@example.org`, `git@github.com`, and `@users.noreply.github.com`) and SSN-like patterns.
   - **Internal paths**: local home paths (`/Users/...`, `/home/...`, `C:\Users\...`), local `file://` URIs, and local system/credential directory paths.
   - **Attribution**: AI attribution trailers and banners (internal tool names, custom protocol links, and private codenames belong in the uncommitted local blocklist below).
   - **Unintended artifacts**: `.env*` (except `.env.example`), keys/certificates, `.SOURCE` provenance files, local databases/logs, `web/dist/`, and binary screenshots/PDFs committed to the source tree.
2. **Git metadata and history**: configured remotes (`git remote -v`), refs (`git for-each-ref`), commit messages plus author/committer metadata, added diff lines (`git log -p`), and touched file paths (`git log --name-only`) across `origin/main..HEAD` (or `--all-commits` for full history).
3. **External PR descriptions & visual assets**:
   - `--text-file <path>` scans drafted PR bodies or release notes with the same privacy rules.
   - `--assets-dir <dir>` scans screenshot filenames and embedded image metadata (including PNG `tEXt`, `iTXt`, and `zTXt` chunks).

## Operator-Specific Local Blocklist

Never add private company names, real customer/employee handles, or internal codenames to `scripts/prepub-check.mjs` or any committed file. Instead, keep a private blocklist outside the repository (or in `.git/lattice-prepub-blocklist.txt`, which git never tracks) and pass it locally:

```bash
LATTICE_PREPUB_BLOCKLIST=/path/to/private-blocklist.txt \
  node scripts/prepub-check.mjs --all-commits \
    --text-file /path/to/pr-body.md \
    --assets-dir /path/to/screenshots
```

Each non-empty, non-`#` line in the blocklist matches case-insensitively as a literal token (or as a regex when prefixed with `re:`).

## Required Local Checks Before Any Push

```bash
npm run typecheck
npm test
npm run test:cli
npm run test:browser
VITE_CONVEX_URL=https://happy-otter-123.convex.cloud npm run web:build
npm run web:verify
npm run prepub:check -- --all-commits
```

### Large workspaces are part of every UI review

`tests/large.ts` plants a synthetic workspace with more than 130 repositories and 1,000 assignments, long names, long questions and repeated records. `tests/large.test.ts` follows every list to its end, and `tests/large.browser.mjs` opens every page on a desktop and a phone and fails when a page grows with the data, hides the navigation or lets someone answer a question they have not read whole. `tests/reads.test.ts` checks what makes an open page load again: a round that finds nothing new writes nothing, and one page asks for each list once. `tests/workspace.browser.mjs` walks through one project: opening and choosing it, its plan and order, what an agent moves, its knowledge, and every width from a small phone to a wide screen. `tests/goals.browser.mjs` changes a goal while someone looks at another page, at the project or at the roadmap, and takes it back. `tests/handoff.browser.mjs` shows work that starts by itself, waits for an agent that is away, changes hands and stands still, on the small team with `tests/alone.mjs`.

A design review or council that judges a page looks at it with this workspace as well as with the small team. A new page is added to `PAGES` in the browser suite, and a new list to the vitest suite. “Not tested with a long list” is an open finding, not a note.

Keep PR descriptions sanitized (no internal paths, private links, or operational details) and have an independent reviewer verify both functionality and privacy of the exact outgoing commit SHA before pushing.
