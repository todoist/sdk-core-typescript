# @todoist/sdk-core

Shared core for the Doist TypeScript SDKs: [`@todoist/sdk`](https://github.com/todoist/todoist-sdk-typescript), [`@todoist/comms-sdk`](https://github.com/todoist/comms-sdk-typescript), [`@todoist/twist-sdk`](https://github.com/todoist/twist-sdk-typescript) and [`@todoist/automations-sdk`](https://www.npmjs.com/package/@todoist/automations-sdk).

Each of those SDKs carries its own copy of much the same plumbing today, such as the HTTP transport, authentication, error types and case conversion. This package is where that code moves, so a fix made once reaches every SDK. Anything specific to one product (base URLs, endpoints, resource types, error codes) stays in its SDK and reaches the core through options.

> **Status:** in progress, and not published yet. The SDKs don't use it so far.

## Requirements

- Node.js 24 or later, or a browser bundle.
- ESM only.

## Install

```bash
npm install @todoist/sdk-core
```

You won't usually install it yourself: the SDKs depend on it.

## API

Everything is exported from the package root, and works in Node and in browser bundles. The package depends on [undici](https://github.com/nodejs/undici), which it loads only in Node: its `browser` field keeps undici out of browser bundles.

### Errors

- `ApiRequestError`: a request the API answered with an error status. It carries `httpStatusCode`, `responseData` (the parsed JSON body, the raw text, or `undefined` when empty), `headers`, `requestId` (from the response's `X-Request-Id`), `retryAfterMs` (from `Retry-After`, in seconds or as an HTTP date) and `cause`, plus `isAuthenticationError()` (401 or 403) and `isRateLimitError()` (429).
- `NetworkError`: a request that got no response. A subclass of `ApiRequestError` with no status, plus `attempts` and `timedOut`.
- `ArgumentError`: input rejected before a request was sent.
- `ErrorFactory`: `(error: ApiRequestError) => Error`. Each SDK turns the core's errors into its own class, so callers keep matching on its name. Pass the core error as `cause`:

```ts
class ExampleRequestError extends ApiRequestError {
    constructor(message: string, init?: ApiRequestErrorInit) {
        super(message, init)
        this.name = 'ExampleRequestError'
    }
}

const toExampleError: ErrorFactory = (error) =>
    new ExampleRequestError(error.message, {
        httpStatusCode: error.httpStatusCode,
        responseData: error.responseData,
        headers: error.headers,
        cause: error,
    })
```

Set `name` in the constructor: minifiers rename classes, so the class name can't be relied on.

### URLs

- `joinUrl(baseUrl, path)` joins a base URL and a path, keeping the base URL's own path (`https://example.com/api/v1` and `/tasks` give `https://example.com/api/v1/tasks`).
- `buildPath(endpoint, ...segments)` appends caller-supplied values to an endpoint, each through `encodePathSegment`.
- `encodePathSegment(value)` percent-encodes one path segment, keeping `,`, and throws an `ArgumentError` for an empty segment, `.` or `..`, so an ID can't address another resource.

### Query strings

`serializeQuery(params, { arrayFormat })` leaves out `null` and `undefined`, as parameters and as array items, writes a `Date` as its ISO string and any other object as JSON. Arrays follow `arrayFormat`:

| `arrayFormat` | `{ ids: ['a', 'b'] }` becomes |
| ------------- | ----------------------------- |
| `json`        | `ids=["a","b"]`               |
| `comma`       | `ids=a,b`                     |
| `repeat`      | `ids=a&ids=b`                 |

(Shown unencoded.) `appendQuery(url, params, { arrayFormat })` adds them to a URL that may already have a query string or a fragment, leaving the rest of the URL as it was.

### Key casing

For an API whose keys are snake_case, `snakeCaseKeys(value, options)` converts a request's camelCase keys to snake_case and `camelCaseKeys(value, options)` converts a response's back. Both walk plain objects and arrays only, so a `Date`, `Blob`, typed array or class instance is passed through as it is. A key containing any non-ASCII character, such as an emoji in a reactions map, is data rather than a field name and is never converted, and a key already in the target case is left alone.

camelCase conversion uses [camelcase](https://github.com/sindresorhus/camelcase) with the host's locale turned off, so a Turkish browser still turns `parent_id` into `parentId` rather than `parentİd`. Keys with unusual shapes convert as follows:

| API key    | camelCase  |
| ---------- | ---------- |
| `_private` | `_private` |
| `FOO_BAR`  | `fooBar`   |
| `Item_ID`  | `itemId`   |
| `foo-bar`  | `fooBar`   |
| `foo__bar` | `fooBar`   |

The options name fields as the API spells them (snake_case), in both directions:

- `verbatimKeys`: fields whose value crosses unconverted, at any depth (the field's own name is still converted). For values keyed by data, such as a map of IDs to positions.
- `opaqueKeyMaps`: fields of the top-level object whose value is a map keyed by identifiers, such as a map of command UUIDs to results. The identifiers are kept as they are and each entry's value is still converted.

```ts
camelCaseKeys(
    { temp_id_mapping: { 'temp-1': '6Jf8VQXx' }, sync_status: { 'temp-1': { error_code: 15 } } },
    { opaqueKeyMaps: ['temp_id_mapping', 'sync_status'] },
)
// { tempIdMapping: { 'temp-1': '6Jf8VQXx' }, syncStatus: { 'temp-1': { errorCode: 15 } } }
```

### Headers and request ids

- `buildHeaders({ defaults, custom, authToken, requestId })` builds one request's headers. Custom headers override the defaults; `Authorization: Bearer <authToken>` and `X-Request-Id` override both, whatever the case of the custom header. `custom` is a record or a function, called once per call: build the headers once per request and reuse them for retries.
- `mergeHeaders(...records)` merges header records, a later record replacing a header of the same name in any case. `resolveCustomHeaders(custom)` turns the `custom` option into a record.
- `resolveRequestId({ method, url, requestId, policy })` returns the caller's request id when there is one. Otherwise it generates one (a version 4 UUID) when the policy covers the request: by default every `POST`. `policy.methods` changes the methods, `policy.skip` lists URL patterns that never get one (such as an API whose CORS rules don't allow the header), and `policy: false` turns generation off.
- `generateRequestId()` returns a random version 4 UUID, in browsers too when the page isn't served over HTTPS.

### Sending requests

- `Fetch` is the function the core sends requests through: `(url, init) => Promise<FetchResponse>`. The global `fetch` is one. `init` takes the standard options plus `timeout` in milliseconds, which a real `fetch` ignores and a host whose HTTP client can't abort a request can enforce itself.
- `getDefaultFetch({ keepAliveTimeout })` is the fetch to use when an SDK isn't given one. In Node it sends requests through undici, honouring `HTTP_PROXY`, `HTTPS_PROXY` and `NO_PROXY`, decoding gzip, deflate, br and zstd bodies, and sending a global `FormData` as multipart. Elsewhere it is the global `fetch`. `keepAliveTimeout` is how long an idle connection stays open, in milliseconds (undici's default when unset); a CLI passes `1` so its process exits as soon as its last request is done. Clients asking for the same setting share a connection pool, which `closeDefaultTransports()` closes.
- `withTimeout(fetch, defaultTimeoutMs)` gives each request a timeout: `init.timeout` when set, otherwise the default, and none when both are missing or 0. It covers reading the body too. A request that runs out of time rejects with a `TimeoutError` (with `timeoutMs`), even when the fetch ignores its signal; aborting the caller's own `signal` rejects with the caller's reason.
- `fromCustomFetch(customFetch)` adapts a `CustomFetch`, whose response has headers as a plain record and no body stream, to a `Fetch`. Reading a binary body through it needs the custom response's `arrayBuffer()`.
- `readResponseBody(response)` reads a body as `undefined` when empty, the parsed value when it is JSON, and the text otherwise.

### Retries

`withRetry(fetch, options)` sends a request again when it got no response. Wrap `withTimeout` inside it so each attempt gets its own timeout: `withRetry(withTimeout(getDefaultFetch(), 30_000))`.

- By default only network failures are retried: `fetch failed` (or the browsers' `Failed to fetch`, `Load failed` and `NetworkError ...`), a `TimeoutError`, or a connection error such as `ECONNRESET` or `UND_ERR_SOCKET` anywhere in the error's `cause` chain. A `TypeError` such as an invalid URL fails the same way every time and isn't retried. Up to `retries` times (3 by default), waiting 100ms, 400ms, 1.6s and then 2s at most between attempts, each cut by up to half at random (`delay` replaces this).
- A write (`POST`, `PUT`, `PATCH`, or a body with no method) is retried only when it carries a non-empty idempotency key, the `X-Request-Id` header unless `idempotencyHeader` names another: without one, a write that timed out after the server applied it could be applied twice. A `no-cors` write never is, as the browser drops the key, and neither is a request whose body is a stream or async iterable.
- `retryOnStatus: true` also retries 429, 502, 503 and 504 responses (`DEFAULT_RETRY_STATUSES`), or pass your own list. A `Retry-After` header sets the wait, and a response asking for longer than `maxRetryAfterMs` (60 seconds by default) is returned rather than retried. The response from the last attempt is returned as it is; the body of each one retried is discarded, releasing its connection and any `withTimeout` timer.
- Once the caller's `signal` aborts, nothing is retried and the request rejects with the caller's reason, during a wait too.
- A network failure that isn't retried, or fails on every attempt, rejects with a `NetworkError` whose message gives the reason from the `cause` chain and the number of attempts (`fetch failed (ECONNRESET: read ECONNRESET) after 4 attempts`), with the last error as its `cause`. Any other error is rethrown unchanged.

`isNetworkError(error)` is true for a `NetworkError`, or an error with one in its `cause` chain, so it still works after an SDK wraps the core's errors in its own class.

## Development

See [CONTRIBUTING.md](CONTRIBUTING.md) for setup, scripts and the release process, and [AGENTS.md](AGENTS.md) for the rules that apply to every change.

## Licence

[MIT](LICENSE)
