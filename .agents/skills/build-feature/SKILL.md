---
name: build-feature
description: Builds a new module, export, option or behaviour in thin test-first slices, after settling the open decisions with the owner. Use when asked to "add", "build", "implement", "support" or "create" something, such as a new export, a new option on the transport or a new subpath.
---

# Build a feature

## 1. Read the closest existing feature

Find the module most like the one you are building and read it with its test. If nothing here is close yet, read the code it replaces in the SDKs (todoist-sdk-typescript, comms-sdk-typescript, twist-sdk-typescript, automations-sdk), and note where their copies differ. Read `AGENTS.md` ("What belongs here", "Module layout", "README maintenance"). Done when you can name the file you will copy patterns from.

## 2. Settle decisions in one round

List what the request leaves open: the export's name and which entry point carries it (`src/index.ts` or a subpath), its signature and options, whether it needs a runtime dependency, whether it works in a browser bundle, whether it changes what goes over the wire, and whether the change is additive or breaking for the SDKs that use it. Ask the owner all of them at once, each with your recommendation. Don't ask what the code can answer. Done when every decision has an answer.

## 3. Write "done" as checkable behaviours

Write each behaviour as a call and the expected result, for example: "a `GET` that fails with a 503 is retried once, and the error thrown after the retry carries the status and no `Authorization` header". Each becomes a test. Done when a test could pass or fail on every one.

## 4. Build in thin slices, test first

For each behaviour: write its test at the module's public interface, see it fail, make it pass, run its test file. Follow `write-tests`. Done when every behaviour from step 3 has a passing test you saw fail.

## 5. Update everything the change touches

| You changed                      | Also update                                                                                                                 |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Added or changed an export       | Its barrel (`src/index.ts` or the subpath's `index.ts`), and `README.md`                                                    |
| A new subpath                    | `package.json#exports` (`types` and `import`), its barrel, `README.md`, and the "Public API surface" table in `CODEBASE.md` |
| A runtime dependency             | `dependencies` in `package.json`, the reason in the PR description, and the install notes in `README.md`                    |
| Structure (new folder or module) | `CODEBASE.md`                                                                                                               |

Done when each row that applies is handled.

## 6. Verify and report

Follow `verify`. A change the SDKs will feel deserves one of their test suites run against a packed build: say which. If the feature needs restructuring first, do that as a separate change with `refactor`.
