---
name: write-tests
description: Writes or changes tests in this repository to its quality bar, with the right layer and boundaries. Use when adding, fixing or reviewing tests, when a change "needs a test", or when deciding whether a test may change.
---

# Write tests

## Where tests live

- Next to the code: `src/<area>.ts` → `src/<area>.test.ts`. Vitest, globals on, `restoreMocks: true` (spies restore themselves), `TZ=UTC`.
- Tests import the module under test directly, not through `src/index.ts` or a subpath barrel. The barrels are checked by the type check.
- Requests are tested at the network boundary: hand the code a stub `fetch` (or intercept with msw, as the SDKs do) and assert what was sent (URL, method, headers, body) and what the caller got back or caught. Don't stub the transport to test code that uses it.
- Agent tooling tests live in `.agents/scripts/` and run copies of the tools in throwaway repos (`.agents/scripts/lib/test-repo.ts`).

## The quality bar

Read [references/test-rules.md](references/test-rules.md) before writing or reviewing a test. In short: a test counts only if it can fail. It asserts outcomes, takes expected values from outside the code under test, mocks only real boundaries, and you saw it fail once.

Done when each new test has failed once for the right reason, and then passes.

## When an existing test may change

- **The behaviour changed on purpose** (a feature or a fix): change the assertions that describe it, and say which in the report.
- **A refactor:** only how the test reaches the code (imports, names, call sites). Never its inputs or assertions, including expected output strings.
- **Never** to make a failing check pass without a behaviour change: no `.skip`, no deleted test, no looser matcher (`toEqual` → `toMatchObject`, exact arguments → `toHaveBeenCalled()`).
