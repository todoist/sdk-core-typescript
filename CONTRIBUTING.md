# Contributing

## Setup

```bash
npm install
```

This installs dependencies and registers lefthook git hooks through the `prepare` script: commits and pushes to `main` are refused, pre-commit lints, formats and type-checks, pre-push runs the tests.

## Scripts

- `npm run build`: compile TypeScript to `dist/`
- `npm run dev`: watch-mode build
- `npm test`: run vitest
- `npm run type-check`: typecheck without emit
- `npm run check`: oxlint + oxfmt --check
- `npm run fix`: oxlint --fix + oxfmt
- `npm run verify`: every check CI runs (lint, format, types, build, tests) in a few seconds; run it before opening a PR

## Trying a change in an SDK

```bash
npm run build && npm pack
# in the SDK's checkout
npm install --no-save /path/to/todoist-sdk-core-0.0.0-development.tgz
npm test
```

## Commit messages

Conventional Commits are required: semantic-release uses them to decide version bumps. Examples:

- `feat: add a retry policy for idempotent requests`
- `fix(transport): keep the request id when a request is retried`
- `chore: bump deps`

PR titles are validated against the same convention.

## Releases

Every push to `main` runs semantic-release, which publishes to npm with provenance, tags the release and writes its notes to a GitHub release. The PR title decides whether anything ships: `feat:`, `fix:`, `perf:` and breaking changes release; `chore:`, `ci:`, `docs:`, `test:` and `refactor:` do not.

Each release is also published to GitHub Packages, as the tarball packed for npm, for projects that read the `@todoist` scope from there: npm reads a whole scope from one registry. To mirror a version the release workflow missed, such as one whose run failed after npm had it, run the `mirror-github-packages.yml` workflow by hand with that version, and with the `backfill` tag for a version older than the latest one so `latest` keeps pointing at the newest.
