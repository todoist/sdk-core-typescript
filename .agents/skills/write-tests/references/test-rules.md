# Test rules

Each rule says what to flag and what is fine, because a rule that flags good tests teaches agents to damage them.

## 1. It can fail

You saw the test fail once: before the fix, or with the feature undone. A test that has never failed may be testing nothing.

## 2. It asserts outcomes

Assert what the caller gets or what reaches the boundary: the value a call resolves to, the error it throws (class and fields), the request a stub `fetch` received, `toHaveBeenCalledWith(<exact args>)`. Flag an assertion that cannot tell right from wrong.

| Flag                                                                                                 | Fine                                                                                                     |
| ---------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `toHaveBeenCalled()` as the only evidence the behaviour happened: nothing checks arguments or output | `toHaveBeenCalledTimes(n)` next to assertions on the arguments or output, such as the number of retries  |
|                                                                                                      | `.not.toHaveBeenCalled()`: proves a call did **not** happen, such as no second request after a non-retry |
| `toBeDefined()` / `toBeTruthy()` as the last word on a value                                         | The same as a guard right before reading the value's fields                                              |
| A test whose only assertion is that no error was thrown, when the behaviour is a result              | `resolves.not.toThrow()` when accepting the input **is** the behaviour                                   |

Judge a test by its point, the behaviour its name describes. A weak assertion beside the ones that carry that point is fine.

## 3. Expected values come from outside the code under test

Write the expected value out as literals (a lookup table or `it.each` rows are fine): the request body as a string or object, the converted keys spelled out. Flag an expectation that calls the code under test, or recomputes the answer the way the code does.

## 4. Mock only real boundaries

The boundaries here: the network (`fetch`), environment variables, `console` (to assert what is logged and keep test output quiet), and time where the behaviour is about time (retry backoff, timeouts).

| Flag                                                                             | Fine                                                                  |
| -------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| A **new** `vi.mock` of an internal module that holds logic, to make setup easier | A `vi.fn()` passed in as `fetch`, or msw handlers                     |
| A stubbed transport whose calls are inspected, where the real one would do       | The real transport over a stub `fetch`, asserting the request it sent |
| Mocking the function the test is about, or one that computes its expected value  |                                                                       |

## 5. No skipped or focused tests

None exist. `.only` fails in CI (`CI=true`, which `npm run verify` sets too). Don't add `.skip`, `.todo` or `xit` to get green. Fine: `skipIf`/`runIf` for a platform, a missing tool or a missing build, with the reason in a comment.

## 6. Fake timers only for time

Use them only when the behaviour under test is about time, such as retry backoff or a timeout, and restore real timers after. Anywhere else, wait on the event, or use `vi.waitFor`.

## 7. No snapshots

Tests assert exact values and output strings. A snapshot records whatever the output is the first time it runs, so it proves nothing about what it should be.

## 8. Reading source files is for contracts

Fine: a test that reads source or config to enforce a rule across the package (`.agents/scripts/package-contents.test.ts` packs the package and checks what it holds). Flag a test that reads a source file to check one function's behaviour; call the function instead.

## 9. No real user data

Fixtures use invented content and `example.com`. This repository is public, and its `dist/` ships to every SDK.
