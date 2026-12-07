# sdk-core-typescript

Shared core for the Todoist TypeScript SDKs (`@todoist/sdk`, `@todoist/comms-sdk`, `@todoist/twist-sdk`, `@todoist/automations-sdk`): the plumbing each SDK carries its own copy of today, such as the HTTP transport, authentication, error types and case conversion. Published as `@todoist/sdk-core`. TypeScript, ESM-only, Node ≥ 24.

> For where things are, read [`CODEBASE.md`](./CODEBASE.md). This file covers the _rules_.

## Definition of done

- **Done means proven:** a test that failed before the change and passes after, at the module's public interface. For a refactor: tests that pin the behaviour, passing before and after. Reading code or a passing compile is not proof.
- **Run `npm run verify` before calling a change done.** It runs every check CI runs, in a few seconds, and records the pass. It prints what it cannot see, and when only docs changed it checks just their formatting.
- **Never weaken a check to pass it.** Don't skip, delete or loosen tests, edit lint, type or test config to get green, or use `--no-verify`. If a check looks wrong, say so and stop.
- **Report honestly:** what ran, what it showed, and what you did not verify.

## Skills

Use the matching skill without being asked. They live in `.agents/skills/` (Claude Code reads them through `.claude/skills/`).

- `verify`: before saying a change is done, fixed or ready.
- `fix-bug`: something is broken or wrong.
- `build-feature`: a new module, export, option or behaviour.
- `refactor`: changing structure without changing behaviour. Other tasks send restructuring here, as a separate change.
- `write-tests`: writing or changing tests; `.agents/skills/write-tests/references/test-rules.md` is the quality bar.
- `learn`: after a correction, to turn it into a check.
- `review-changes`: when the owner says a change is ready for a PR, or asks for a review.

## Review checks

Reviewers, Doistbot included, apply these to every change:

- [Tests](.agents/checks/tests.md): not weakened, new behaviour tested.
- [Architecture](.agents/checks/architecture.md): rules lint can't express.
- [Security](.agents/checks/security.md): tokens in logs and errors, where requests are sent.
- [Privacy and secrets](.agents/checks/privacy.md): this repository is public.
- [Public API](.agents/checks/public-api.md): what the SDKs and their users see.
- [Evidence](.agents/checks/evidence.md): claims backed by what ran.

## Build & Run

```bash
npm run build       # compile TypeScript to dist/
npm run dev         # watch mode
npm run type-check  # tsc --noEmit for src/ and the agent tooling (.agents/scripts)
npm run check       # oxlint + oxfmt --check
npm run fix         # oxlint --fix + oxfmt
npm test            # vitest run
npm run verify      # every check CI runs (lint, format, types, build, tests)
```

`npm run verify` is the gate: run it before opening a PR. It includes `npm run check`, which reads the whole tree: the local pre-commit hook only formats _staged_ files, so it can't catch a pre-existing off-format file.

## Git hooks and agent tooling

- Commits and pushes to `main` are refused by the git hooks. Work on a branch.
- When a turn changes code that `npm run verify` has not passed, the end-of-turn hook (Claude Code, Codex, Cursor) sends you back once. Run verify, or stop on purpose and say what is unverified.
- Agent tooling lives in `.agents/scripts/`. It never ships: `package.json#files` lists only `dist`, and a test checks the packed tarball.
- How it all fits together: [`docs/agents.md`](docs/agents.md).

## Pull request descriptions

Fill in [`.github/PULL_REQUEST_TEMPLATE.md`](.github/PULL_REQUEST_TEMPLATE.md) and follow the guidance in its comments. Reviewers are busy and may not know this part of the package:

- **Plain language.** Explain the PR as you would out loud to a teammate. Explain any project term the first time you use it.
- **Why and what, not how.** In TL;DR, Why and What changes, don't narrate the diff or name internal files, functions, types or modules. Describe what changes for the SDKs built on this package and the apps that use them; exports and options are what the SDKs write, so those are fine. A refactor may name the symbol it moves or renames when that is the point of the PR.
- **Short.** Open with a one or two sentence TL;DR. If the description no longer fits on one screen, cut it or link to the issue.
- **Diagrams over paragraphs** when a change alters a flow: a before/after Mermaid diagram.
- **Nothing invented.** Don't add sections the template doesn't have, and don't restate test names.
- **Re-read before opening the PR.** Read it as a reviewer who has never seen this code. Cut any sentence that repeats the diff, names an internal symbol it doesn't need, or uses a term you haven't explained.

## What belongs here

Code every SDK needs in the same form, and nothing that names a product. An SDK's base URLs, endpoints, resource types, error codes and request headers stay in the SDK, and reach the core through options. When one SDK needs different behaviour, add an option or a hook, not a flag naming that SDK.

The SDKs run in Node and are bundled for browsers, so code the root entry reaches must work in both. A Node-only import (`node:*`, `undici`, `fs`) belongs behind its own subpath, behind an option the SDK fills in, or behind a dynamic `import()` that only runs in Node, with the module mapped to `false` in `package.json#browser`, as the default transport loads undici. `src/browser-bundle.test.ts` fails when one reaches a browser bundle.

In Node, the default transport sends requests with undici's own `fetch`, through an undici dispatcher, and the dispatcher never leaves `src/transport.ts`. Don't export it or pass it to the global `fetch`: that `fetch` runs on the undici build inside Node (7.x in Node 24, 8.x in Node 26), and a dispatcher from another build can hang or fail under it. undici's `fetch` decodes compressed bodies itself, so no decompress interceptor either. `src/packed-package.test.ts` sends requests through the packed package on each Node CI tests.

Each runtime dependency added here becomes a dependency of every SDK and lands in their users' bundles. Prefer the platform (`fetch`, `URL`, `AbortSignal`) and say in the PR why a dependency is worth it.

`./testing` imports msw and vitest, which are devDependencies here and never dependencies or peers: npm installs a peer of a production dependency in production, so declaring them would put both in every app that uses an SDK. Only `src/testing/` imports them.

## Code style

- **Prefer `type` over `interface`.** Use `type` aliases for every object-shape declaration we own. `interface` is reserved for the rare case where declaration merging is genuinely needed (none today).
- **No emojis in source files.**
- **No comments that restate the code.** Comments earn their place by explaining _why_: non-obvious constraints, invariants, edge cases, or workarounds.
- **No dead exports.** If something isn't reached from `src/index.ts`, a subpath barrel or a test, delete it.

## Module layout

Each module lives at `src/<area>.ts` with a colocated `<area>.test.ts`. A subpath, when one is needed, lives in its own folder (`src/<subpath>/index.ts`) with the same colocated-test rule, and gets an entry in `package.json#exports`. The public API is every `export` re-exported through `src/index.ts`, plus each subpath's `index.ts`.

## README maintenance

`README.md` documents the public API. When a commit adds, removes, or meaningfully changes that surface, update the README in the same commit:

- a new module reachable from `src/index.ts` or a subpath barrel
- a new, renamed, or removed export
- a new subpath in `package.json#exports`
- a change to what goes over the wire: request headers, body casing, retries, error shapes
- a change to dependencies, install steps, or the supported Node version

## Releases

Every push to `main` runs semantic-release (`release.yml`), with conventional commits and npm provenance; `next` is the pre-release branch. A release publishes to npm, tags `v<version>` and writes a GitHub release, then publishes the same tarball to GitHub Packages for projects that read the `@todoist` scope from there; `mirror-github-packages.yml` covers a version that step missed. It commits nothing back to `main`, which requires signed commits, so `package.json` keeps `0.0.0-development` and there is no changelog file. Do not enable broader triggers than `main` and `next`.
