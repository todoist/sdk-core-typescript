# Check: public API

What the Todoist SDKs see: everything exported from `src/index.ts` and any subpath barrel, its names, signatures, options and behaviour, plus the runtime dependencies and the Node engine. What a request looks like on the wire (headers, body casing, retries, timeouts) and the errors a call throws are part of it: they reach every app that uses an SDK, which may match on an error's class or fields.

## Report

- A renamed or removed export or option, a narrowed parameter type, or a changed default, without a breaking-change PR title (`feat!:`, `fix!:`).
- A raised Node engine, or a dependency the SDKs' users must now install, without a breaking-change PR title.
- A change to what a request sends, when it is retried, or what a failed call throws, without the SDKs it reaches named in the description.
- Code the root entry reaches that no longer works in a browser bundle.
- `README.md` out of step with the change.

## Fine

- New exports and new optional options (additive) in a `feat:` PR.
- Internal modules not reached from any barrel.
