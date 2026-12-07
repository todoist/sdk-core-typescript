# Check: architecture

Rules lint and types can't express. Most are written in `AGENTS.md` and `CODEBASE.md`; report where a change works around one.

## Report

- An export not reached from its barrel (`src/index.ts` or a subpath's `index.ts`), a new subpath without its `package.json#exports` entry (`types` and `import`), or a dead export: one nothing re-exports or tests.
- A public export added, renamed, removed or meaningfully changed without the `README.md` update in the same change ("README maintenance" in `AGENTS.md`).
- A Node-only import (`node:*`, `undici`, `fs`, `path`) in code the root entry reaches. The SDKs are bundled for browsers, and a consumer's bundler fails on it. Fine: a dynamic `import()` that only runs in Node, of a module mapped to `false` in `package.json#browser`, as the default transport loads undici; `src/browser-bundle.test.ts` checks it stays out of the bundle.
- A new runtime dependency without a reason in the description. Every SDK inherits it, and it lands in their users' bundles.
- Behaviour that belongs to one product: its base URL, endpoints, resource types, error codes or request headers. The core takes these as options; it never imports a product SDK.
- A per-product flag where an option or hook would do, such as `isTodoist: true`.
- `interface` for an object shape we own, where a `type` alias would do.
- A helper that duplicates one elsewhere in `src/`.

## Fine

- An exception documented next to the code, with the reason.
- A new module or subpath added to `CODEBASE.md` in the same change.
