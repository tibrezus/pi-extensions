# Changelog

## [0.3.1] - 2026-12-31

### Added

- Delegation gate fail-open guard: on session start the extension checks that the `Agent` and `SubagentWorkflow` tools are actually registered and warns once when they are not (pi-subagents absent, disabled, or renamed). Child sessions — which never activate pi-subagents — are recognized via the session header's `parentSession` marker and skipped.

## [0.3.0] - 2026-12-22

### Changed

- Package renamed from `@tibrezus/pi-model-chain` to `@tibrezus/pi-ext-model-chain` and published to npm from the `tibrezus/pi-extensions` monorepo.
- Host packages `@earendil-works/pi-ai` and `@earendil-works/pi-coding-agent` declared as `*` peer dependencies.

## [0.2.0]

- Delegation gate: subagents only when the session model is part of the chain fleet.
