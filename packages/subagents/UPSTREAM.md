# Upstream provenance and sync policy

This package is a maintained fork of [`@tintinweb/pi-subagents`](https://github.com/tintinweb/pi-subagents) (MIT, © tintinweb; original `LICENSE` retained in this directory).

| | |
|---|---|
| Upstream repository | `https://github.com/tintinweb/pi-subagents` |
| Imported tag | `v0.27.0` |
| Imported commit | `932d68939b89f6c2a2fa05b1e3d880870aa51fc7` |
| Imported on | 2026-12-22 |
| Import method | `git subtree` (upstream history is merged into this repository; the import commit is a merge commit) |

## Local delta (adaptation)

The initial fork carries only packaging adaptation — no behavioural changes:

- Renamed from `@tintinweb/pi-subagents` to `@tibrezus/pi-ext-subagents` (version tracks upstream `0.27.0`).
- Host packages (`@earendil-works/pi-ai`, `@earendil-works/pi-coding-agent`, `@earendil-works/pi-tui`, `typebox`) declared as `*` peer dependencies.
- Scripts adapted to the monorepo gate (`preflight` = lint + typecheck + test); the unused `build`/compiled `dist` step removed (pi loads TypeScript source directly).
- Removed upstream `.github/`, `.pi/`, `media/`, and `package-lock.json` (root workspace lockfile replaces it); gallery `video`/`image` manifest fields removed (pointed at upstream media).
- Test/e2e adaptation for the hoisted workspace install: host devDependencies bumped from the upstream-pinned \`1.1.0\` to \`^1.11.0\` (matching the other workspace; a second \`@earendil-works/pi-ai\` copy breaks the faux-provider registry), and \`test/cli-print-mode-e2e.test.ts\` resolves the pi CLI via \`import.meta.resolve\` instead of assuming \`node_modules/\` sits under the package directory.
- README, docs, skills and source carried over unchanged.

Every later customisation must be listed here with one line: what changed and why. Keep changes in separate commits (new files for new behaviour, minimal touch-points to upstream files) so upstream merges stay conflict-free.

## Syncing upstream

Upstream-import/sync PRs are merged with a real merge commit (never squash-merged) so upstream ancestry stays in `main` and `git subtree pull` keeps working.

```bash
git remote add upstream https://github.com/tintinweb/pi-subagents   # once
git fetch upstream --tags
git switch -c feat/<issue>-sync-subagents-vX.Y.Z
git subtree pull --prefix=packages/subagents upstream vX.Y.Z
# resolve conflicts, keep UPSTREAM.md ledger current, bump package.json version
# and add packages/subagents/CHANGELOG.md entry if the upstream version did not change
npm ci
npm run preflight
# open PR "sync(subagents): upstream vX.Y.Z", merge with merge commit
```

Diff our delta anytime with:

```bash
git diff v0.27.0 -- packages/subagents/
```
