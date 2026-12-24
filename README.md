# pi-extensions

The pi extensions we own and maintain, in one repository, published as **independent npm packages** with **no dependencies between them**.

| Package | Description | Install |
|---|---|---|
| [`@tibrezus/pi-ext-model-chain`](packages/model-chain) | `chain/<name>` models that fail over when a member is unavailable or too slow, plus the delegation gate | `pi install npm:@tibrezus/pi-ext-model-chain@0.3.0` |
| `@tibrezus/pi-ext-subagents` | Fork of [`@tintinweb/pi-subagents`](https://github.com/tintinweb/pi-subagents) maintained by us | `pi install npm:@tibrezus/pi-ext-subagents@0.27.0` |

## Rules

- **One package per directory** under `packages/`. Each is its own npm package with its own version, own `CHANGELOG.md`, own pi manifest (`pi.extensions` / `pi.skills`), and own `dependencies`.
- **No dependencies between packages.** No package may declare or import a sibling package; runtime collaboration crosses packages only through pi's extension surface (tools, `pi.events`, RPC). `npm run check:imports` enforces this.
- **Host packages are peers, never dependencies.** `@earendil-works/pi-*` and `typebox` go in `peerDependencies` with a `*` range.
- **Pinned fleet installs.** Hosts pin exact versions (`npm:@tibrezus/pi-ext-<name>@x.y.z`); pi does not recheck exact pins, so moving a host to a new version is an explicit MR in the IaC repo.
- **Upstream syncs keep history.** `@tibrezus/pi-ext-subagents` is imported from upstream with `git subtree`; see [`packages/subagents/UPSTREAM.md`](packages/subagents/UPSTREAM.md). Upstream-import/sync PRs are the only PRs merged with a real merge commit — everything else is squash-merged.

## Development

```bash
npm ci
npm run preflight   # no-cross-imports check + typecheck + tests + lint across all packages
```

Local iteration with pi:

```bash
pi -e ./packages/model-chain            # one-off load of a local package
pi install ./packages/model-chain        # persistent local-path install
```

Never use `-e` or local paths for distribution; production hosts install from npm.

## Releasing

Releases are tag-driven and independent per package:

1. Bump `version` and add the matching `CHANGELOG.md` entry (pi reads `## [x.y.z]` headings that match `package.json`).
2. Merge the release PR to `main`.
3. Push a namespaced tag: `git tag model-chain@v0.4.0 && git push origin model-chain@v0.4.0`.

The `publish` workflow resolves the package from the tag, runs `npm run preflight`, and publishes with npm trusted publishing (OIDC) and provenance. The repository is configured as a trusted publisher on npmjs for each `@tibrezus/pi-ext-*` package (workflow: `publish.yml`).
