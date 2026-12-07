# CODEBASE.md: repo map

> **Purpose:** a short orientation file so agents (and humans) can navigate this repo without
> exploring. Describes _what is where_; `AGENTS.md` describes _how to change things_. Update when
> structure shifts, not on every new file.

## What this project is

`@todoist/sdk-core` is a **shared TypeScript library** for the Todoist TypeScript SDKs
(`@todoist/sdk`, `@todoist/comms-sdk`, `@todoist/twist-sdk`,
`@todoist/automations-sdk`). It is **not an SDK**: it holds the plumbing each SDK would
otherwise copy, and takes everything product-specific as options.

ESM-only · Node ≥ 24 and browser bundles (`package.json#browser` maps `undici` to `false`) · vitest · oxlint + oxfmt · semantic-release.

Compiled to ES2020, so browser bundles that don't transpile their dependencies can still use it.

## Top-level layout

```
/
├─ src/                   # All source. See tree below.
├─ dist/                  # Build output (tsc). Never edit.
├─ .agents/
│  ├─ skills/             # Skills for agents working on this repo (verify, fix-bug,
│  │                      # build-feature, refactor, write-tests, learn, review-changes)
│  ├─ checks/             # Review checks reviewers and Doistbot apply (AGENTS.md links them)
│  └─ scripts/            # Agent tooling (verify, git hook branch guard, review worktree,
│                         # end-of-turn gate) and its tests. Never shipped (not in `files`)
├─ .claude/skills/        # Links to .agents/skills/, where Claude Code finds them
├─ .claude/settings.json  # End-of-turn gate hooks (.codex/hooks.json for Codex)
├─ docs/agents.md         # How the agent tooling fits together
├─ AGENTS.md              # Prescriptive rules (what belongs here, code style, README upkeep)
├─ CODEBASE.md            # This file: descriptive map
├─ CLAUDE.md              # Imports AGENTS.md for Claude Code; nothing else
├─ README.md              # Public API docs
├─ tsconfig.json          # Includes src + tests (type-check, IDE)
├─ tsconfig.build.json    # Excludes *.test.ts (build/dev)
├─ vitest.config.ts       # { globals, root: 'src', include: ['**/*.test.ts'] }
├─ lefthook.yml           # Git hooks: branch guard; pre-commit lint, format, types; pre-push tests
└─ release.config.js      # semantic-release config
```

## Public API surface (`package.json#exports`)

| Subpath     | Provides                                                                                                                                                                                                      |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `.` (root)  | The API client, and the pieces it is built from: errors, URL and query building, key casing, header merging, request ids, the fetch transport and an Obsidian adapter, timeouts and retries, multipart bodies |
| `./oauth`   | OAuth 2.0 helpers: `createOAuthClient` (authorization URL, code exchange, refresh, revoke, client registration), `generatePkce`, `generateState`                                                              |
| `./testing` | For the SDKs' own tests: `setupApiMock` (an msw server with vitest hooks, response and error mocks, request capture) and `routeDefaultFetchToGlobal`. Imports msw and vitest from the SDK's devDependencies   |

## `src/` tree

```
src/
├─ index.ts               # Root barrel (the `.` export)
├─ errors.ts              # ApiRequestError, NetworkError, ArgumentError, ErrorFactory
├─ url.ts                 # joinUrl, buildPath, encodePathSegment
├─ query.ts               # serializeQuery, appendQuery (json / comma / repeat arrays)
├─ case-conversion.ts     # camelCaseKeys, snakeCaseKeys (verbatim fields, identifier-keyed maps)
├─ headers.ts             # mergeHeaders, buildHeaders (token and request id win)
├─ request-id.ts          # HttpMethod, request-id policy, UUID v4 generator
├─ fetch.ts               # Fetch / FetchResponse types, fromCustomFetch, readResponseBody
├─ obsidian.ts            # fromObsidianRequestUrl: a Fetch over Obsidian's requestUrl
├─ multipart.ts           # toFilePart, createMultipartBody: multipart/form-data upload bodies
├─ timeout.ts             # withTimeout, TimeoutError
├─ transport.ts           # getDefaultFetch: lazy undici (proxy env, its own fetch), closeDefaultTransports, routeDefaultFetchToGlobal
├─ retry.ts               # withRetry (network failures, idempotent writes, opt-in statuses), isNetworkError
├─ client.ts              # createApiClient: composes the modules above into one API's client; downloads follow redirects
├─ browser-bundle.test.ts # Bundles the root and ./oauth entries for the browser (rolldown): no undici
├─ packed-package.test.ts # Builds and packs the package, installs it in a project of its own, sends requests
├─ test-support/          # Helpers shared by the tests (stub fetch, example SDK error, the packed
│                         # package's consumer script); not built
├─ oauth/                 # ./oauth subpath
│  ├─ index.ts            # ./oauth barrel
│  ├─ client.ts           # createOAuthClient: authorization URL, token, revoke and registration endpoints
│  └─ pkce.ts             # generatePkce, createCodeChallenge, generateState (Web Crypto)
└─ testing/               # ./testing subpath, for the SDKs' own tests
   ├─ index.ts            # ./testing barrel
   └─ api-mock.ts         # setupApiMock: msw server, vitest hooks, mocks, request capture
```

## CI

- `lint.yml`: type check, oxlint and oxfmt on pull requests.
- `test.yml`: build and tests on the first and the latest Node 24 and 26, on pull requests, weekly and before each release.
- `check-semantic-pull-request.yml`: the PR title follows Conventional Commits.
- `release.yml`: semantic-release; publishes to npm with provenance, tags the release, then publishes the same tarball to GitHub Packages.
- `mirror-github-packages.yml`: started by hand, copies a version npm has to GitHub Packages when the release missed it.
