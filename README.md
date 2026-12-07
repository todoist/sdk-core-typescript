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

## Development

See [CONTRIBUTING.md](CONTRIBUTING.md) for setup, scripts and the release process, and [AGENTS.md](AGENTS.md) for the rules that apply to every change.

## Licence

[MIT](LICENSE)
