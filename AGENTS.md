# Lattice Public Source — Contributor & Agent Instructions

`daveonthegit/lattice-public` is the canonical public application source for Lattice. Private tenant deployments, tenant configuration, secrets, and private knowledge repositories stay strictly separate from this repository.

## Non-Negotiable Public-Source Rules

1. **No sensitive data in public source, history, or PRs.** Never commit or paste secrets, tokens, private keys, real deployment hostnames, private tenant/org identifiers, personal emails or handles, machine-specific paths, internal links, or internal tool names into code, fixtures, docs, commit messages, PR descriptions, or visuals.
2. **No private git ancestry or blind file copying.** Never add a private repository as a remote, never merge or cherry-pick private commit history into this repository, and never blindly copy files from private checkouts. Port only shareable product changes intentionally onto the clean public base.
3. **Synthetic fixtures and visuals only.** Every fixture, seed record, test org/user, and screenshot used for docs or PRs must be 100% synthetic (for example `acme`, `example-org`, `alex-demo`, `jordan-demo`, `example.com`, `tests/fixtures/acme-kb/`). Never commit screenshots or build artifacts to ship branches.
4. **Preserve licensing and third-party notices.** Keep `LICENSE`, `THIRD_PARTY_NOTICES.md`, `licenses/`, and bundled asset license headers accurate whenever adding or modifying third-party assets or dependencies.
5. **Never push if uncertain.** If any file, commit, ref, visual, or PR text might contain private or operational details, stop and flag it privately before pushing.

## Mandatory Pre-Publication Gate (Required Before Any Push or PR)

Every human contributor and autonomous worker **must** run the full verification and pre-publication privacy scan locally before pushing any branch or opening/updating a PR:

```bash
npm run typecheck
npm test
npm run test:cli
VITE_CONVEX_URL=https://happy-otter-123.convex.cloud npm run web:build
npm run web:verify
npm run prepub:check -- --all-commits
```

When opening a PR or publishing visuals, also scan the drafted PR body and any screenshot directory before pushing:

```bash
node scripts/prepub-check.mjs --all-commits \
  --text-file /path/to/pr-body.md \
  --assets-dir /path/to/screenshots
```

If you work across private tenant environments, pass an external (uncommitted) blocklist file containing your private tenant names, hostnames, internal codenames, and handles via `LATTICE_PREPUB_BLOCKLIST=/path/to/private-blocklist.txt` or `--blocklist <file>`. Never commit that blocklist file to this repository.

See [docs/publishing.md](docs/publishing.md) for the complete pre-publication checklist, browser verification command (`npm run test:browser`), and sanitization guidelines.
