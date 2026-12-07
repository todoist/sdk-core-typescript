# Check: security

Every Todoist SDK sends the user's token through this code, in Node and in browsers. Apply to changes in `src/`.

## Report

- A token, `Authorization` header or request body written to a log, an error message or a thrown error's fields by default.
- A token sent to a host the SDK did not configure: an absolute URL taken from a response or an argument, or a redirect followed with the `Authorization` header still attached.
- A retry of a request that is not safe to repeat, such as a `POST` without an idempotency key, by default.
- A response body parsed into an object without guarding against `__proto__` and `constructor` keys, when it is then merged or converted key by key.

## Fine

- Logging methods, paths without query strings, status codes, durations and counts.
- Test fixtures with fake tokens and invented content.
