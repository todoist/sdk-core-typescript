# @todoist/sdk-core

Shared core for the Todoist TypeScript SDKs: [`@todoist/sdk`](https://github.com/todoist/todoist-sdk-typescript), [`@todoist/comms-sdk`](https://github.com/todoist/comms-sdk-typescript), [`@todoist/twist-sdk`](https://github.com/todoist/twist-sdk-typescript) and [`@todoist/automations-sdk`](https://www.npmjs.com/package/@todoist/automations-sdk).

Each of those SDKs carries its own copy of much the same plumbing today, such as the HTTP transport, authentication, error types and case conversion. This package is where that code moves, so a fix made once reaches every SDK. Anything specific to one product (base URLs, endpoints, resource types, error codes) stays in its SDK and reaches the core through options.

> **Status:** in progress. The SDKs don't use it so far.

## Requirements

- Node.js 24 or later, or a browser bundle.
- ESM only.

## Install

```bash
npm install @todoist/sdk-core
```

You won't usually install it yourself: the SDKs depend on it.

## API

Everything is exported from the package root, and works in Node and in browser bundles, apart from two subpaths: `@todoist/sdk-core/oauth` (see OAuth), which works everywhere too, and `@todoist/sdk-core/testing` (see Testing), which is for the SDKs' own tests. The package depends on [undici](https://github.com/nodejs/undici), which it loads only in Node: its `browser` field keeps undici out of browser bundles.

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
- `fromCustomFetch(customFetch)` adapts a `CustomFetch`, whose response has headers as a plain record and no body stream, to a `Fetch`. Reading a binary body through it needs the custom response's `arrayBuffer()`. A custom fetch, like any `Fetch`, should return a redirect response for `redirect: 'manual'` rather than follow it, which `download()` relies on.
- `fromObsidianRequestUrl(requestUrl)` is a `Fetch` for Obsidian plugins, which send requests through Obsidian's `requestUrl` because their `fetch` is held to the browser's CORS rules. Pass in `requestUrl` from `obsidian`; this package doesn't depend on it. As with `fetch`, an error status resolves as a response, a request that gets no response rejects with a `TypeError` (`fetch failed`, with Obsidian's error as `cause`) that retries and `isNetworkError` recognise, and a body gets `fetch`'s content type, multipart boundary included. `requestUrl` can't be cancelled: aborting `signal` rejects the request at once, while Obsidian finishes it in the background, and `timeout` is left to `withTimeout`, which the API client applies. It follows redirects itself, so a client's `download()` through it can't drop the token at a redirect to another origin: send none (`auth: false`) to a URL that redirects elsewhere.
- `readResponseBody(response)` reads a body as `undefined` when empty, the parsed value when it is JSON, and the text otherwise.

### Retries

`withRetry(fetch, options)` sends a request again when it got no response. Wrap `withTimeout` inside it so each attempt gets its own timeout: `withRetry(withTimeout(getDefaultFetch(), 30_000))`.

- By default only network failures are retried: `fetch failed` (or the browsers' `Failed to fetch`, `Load failed` and `NetworkError ...`), a `TimeoutError`, or a connection error such as `ECONNRESET` or `UND_ERR_SOCKET` anywhere in the error's `cause` chain. A `TypeError` such as an invalid URL fails the same way every time and isn't retried. Up to `retries` times (3 by default), waiting 100ms, 400ms, 1.6s and then 2s at most between attempts, each cut by up to half at random (`delay` replaces this).
- A write (`POST`, `PUT`, `PATCH`, or a body with no method) is retried only when it carries a non-empty idempotency key, the `X-Request-Id` header unless `idempotencyHeader` names another: without one, a write that timed out after the server applied it could be applied twice. A `no-cors` write never is, as the browser drops the key, and neither is a request whose body is a stream or async iterable.
- `retryOnStatus: true` also retries 429, 502, 503 and 504 responses (`DEFAULT_RETRY_STATUSES`), or pass your own list. A `Retry-After` header sets the wait, and a response asking for longer than `maxRetryAfterMs` (60 seconds by default) is returned rather than retried. The response from the last attempt is returned as it is; the body of each one retried is discarded, releasing its connection and any `withTimeout` timer.
- Once the caller's `signal` aborts, nothing is retried and the request rejects with the caller's reason, during a wait too.
- A network failure that isn't retried, or fails on every attempt, rejects with a `NetworkError` whose message gives the reason from the `cause` chain and the number of attempts (`fetch failed (ECONNRESET: read ECONNRESET) after 4 attempts`), with the last error as its `cause`. Any other error is rethrown unchanged.

`isNetworkError(error)` is true for a `NetworkError`, or an error with one in its `cause` chain, so it still works after an SDK wraps the core's errors in its own class.

### API client

`createApiClient(options)` puts the pieces above together into a client for one API, which an SDK's endpoint methods call:

```ts
const client = createApiClient({
    baseUrl: 'https://api.example.com/api/v1',
    token: () => auth.currentToken(),
    keyCase: 'snake_case',
    arrayFormat: 'json',
    requestIds: {},
    createError: toExampleError,
})

const task = await client.request({
    method: 'POST',
    path: buildPath('tasks', taskId, 'move'),
    body: { projectId },
    parse: TaskSchema,
})
```

Client options:

- `baseUrl`, required. Paths are joined onto it with `joinUrl`, so its own path is kept.
- `token`: a string, or a function called before every request for a token that changes. Sent as `Authorization: Bearer <token>` to the client's own origin, and left out when missing. `onUnauthorized(error)` is called when the API answers with a 401: resolve `true` once the token is refreshed and the request is sent once more, with a new token from `token`. A request whose body is a stream can't be sent again, so its 401 rejects without calling it.
- `fetch` (default `getDefaultFetch()`), `timeout` per attempt (30 seconds by default, `0` for none) and `retry`, the `withRetry` options or `false` to send each request once.
- `keyCase: 'snake_case'` converts request bodies and query parameters to snake_case and response bodies to camelCase, with `verbatimKeys` (see Key casing). The default, `camelCase`, sends and returns keys as they are.
- `arrayFormat` for arrays in a query string or a form body: `repeat` unless set.
- `defaultHeaders` are the SDK's own. `headers` takes the `CustomHeaders` an SDK's user passes, and overrides them.
- `requestIds`: the `RequestIdPolicy` for generated `X-Request-Id`s, off unless set. A generated id also lets `withRetry` retry a write, so turn it on only for an API that recognises a repeated write by its request id.
- `unwrap(body)` takes the data out of a response envelope such as `{ data, pagination }`. It sees the body as the API sent it, before key conversion, and isn't called for an empty body.
- `createError`, the `ErrorFactory` that turns the core's errors into the SDK's.

Request options: `method`, `path`, `query`, `body`, `headers`, `signal`, `requestId`, `timeout`, plus:

- `bodyType: 'form'` sends an object body as `application/x-www-form-urlencoded` rather than JSON. A `MultipartBody` (see Uploads and downloads) is sent as it is, whatever `bodyType` says. A body sets `Content-Type`, which no other header can override; a request without one sends no `Content-Type`.
- `baseUrl` replaces the client's for one request, and `unwrap` replaces the client's (`false` returns the whole body).
- `auth`: by default the token goes only to the client's own origin, so a request whose `baseUrl` points at another host, such as a file server, doesn't carry the API's credentials. `auth: true` sends it wherever the request goes, and `auth: false` never sends it. `onUnauthorized` is called only for a request that carried the token.
- `opaqueKeyMaps` (see Key casing), in both directions.
- `parse`: anything with a `parse(data)` method, such as a zod schema, called with the converted data. Its errors are thrown as they are.
- `ignoreResponseBody: true` resolves on a successful response without reading its body (the data is `undefined`), for an endpoint whose body the SDK has no use for. An error response's body is still read.

Headers are merged in this order, each overriding the ones before, whatever their case: `defaultHeaders`, `headers`, the request's `headers`, the body's `Content-Type`, `Authorization` and `X-Request-Id`.

`request(options)` resolves to the data: the parsed JSON body, its text when it isn't JSON, or `undefined` when it is empty. `requestWithResponse(options)` resolves to `{ data, status, headers, requestId, traceId }`, where `requestId` is the response's `X-Request-Id` or else the one sent, and `traceId` the response's `X-Trace-Id`.

A response with an error status rejects with an `ApiRequestError` whose `responseData` is the body as the API sent it, unconverted (`undefined` when it couldn't be read). A request that got no response, or a successful response whose body stopped arriving, rejects with a `NetworkError`. Both go through `createError`. Aborting `signal` rejects with its reason, and errors from `parse`, `token` and `onUnauthorized`, or from the fetch for any other reason, are thrown as they are.

### Uploads and downloads

`toFilePart(file, { fileName, contentType })` takes a file to upload: a `Blob` or `File`, bytes (a `Uint8Array`, which a Node `Buffer` is) or a web `ReadableStream`. Each works in Node and in browsers alike, so the core loads no Node module for them. In Node, turn a path into a `Blob` with `fs.openAsBlob(path)`, and a Node stream into a web one with `Readable.toWeb(stream)`. It returns the file with its:

- `name`: `fileName`, else a `File`'s name, else `upload`. Bytes and streams have no name of their own, so they need `fileName`.
- `type`: `contentType`, else the `Blob`'s type, else one inferred from the name's extension, else `application/octet-stream`. It goes into a part header, so a type that isn't printable ASCII is rejected with an `ArgumentError`.
- `size` in bytes, or `undefined` for a stream.

`createMultipartBody({ file, fileField, fields })` lays out a `multipart/form-data` body: `fields` first, leaving out `null` and `undefined` values, then the file in `fileField` (`file` by default). The file goes last because a presigned S3 POST ignores any field after it. Field names are sent as given rather than key-cased. Pass it as a request's `body`, which sends it with its own `Content-Type`:

```ts
const attachment = await client.request({
    method: 'POST',
    path: 'uploads',
    body: createMultipartBody({
        file: toFilePart(args.file, { fileName: args.fileName }),
        fields: { project_id: args.projectId },
    }),
    parse: AttachmentSchema,
})
```

The body is a `Blob`, or a stream when the file is one, rather than a `FormData`, so a streamed file isn't read into memory first and the body goes through any fetch, a host's own included. (Undici sends a `FormData` from another copy of undici, such as Node's global one, as the text `[object FormData]`.) Names in the part headers are escaped as browsers escape them (`"`, CR and LF), so a file name can't add a header. A stream is sent as it is read: it can only be sent once, so a request with one is never retried, and its 401 rejects without calling `onUnauthorized`.

`client.download(options)` sends a `GET` for a file and resolves to the successful response unread, to read with `arrayBuffer()`, `text()` or `body`. Read or cancel it, since the timeout runs until the body has been read, and give a large file a longer `timeout`. It takes a `path` (and optionally a `baseUrl`) or a full `url`, used as it is, such as a file URL the API returned, plus `query`, `headers`, `signal`, `requestId`, `timeout` and `auth`, as a request does.

Redirects are followed by the client rather than the fetch, at most 5, so at the first redirect to another origin, such as a file server handing over to a CDN, the token is dropped, along with any `Authorization`, `Cookie` or `Proxy-Authorization` header. That needs a fetch that honours `redirect: 'manual'`, as `fetch` does; one that follows redirects itself decides what it sends on, and Obsidian's `requestUrl` is one. A browser hides where a redirect leads, so there the browser follows it and drops the credentials itself, as the fetch standard requires, and a 401 from where it led isn't passed to `onUnauthorized`. An error status, or a sixth redirect, rejects with an `ApiRequestError` through `createError`, and a 401 from a URL the token went to goes through `onUnauthorized` as a request's does.

### OAuth

`@todoist/sdk-core/oauth` has the OAuth 2.0 client side of an SDK's authentication: the protocol, with the product's details (the authorization server, its endpoints, the scopes, the default `resource`) passed in by the SDK.

```ts
import { createOAuthClient, generatePkce, generateState } from '@todoist/sdk-core/oauth'

const oauth = createOAuthClient({
    baseUrl: 'https://auth.example.com',
    endpoints: {
        authorize: 'oauth/authorize',
        token: 'oauth/access_token',
        revoke: 'https://api.example.com/oauth/revoke',
        registration: 'oauth/register',
    },
    bodyType: 'json',
    createError: toExampleError,
})

const state = generateState()
const { codeVerifier, codeChallenge } = await generatePkce()
const url = oauth.getAuthorizationUrl({ clientId, scopes, state, redirectUri, codeChallenge })
// ...and once the user is redirected back with a code:
const token = await oauth.exchangeCode({ clientId, code, redirectUri, codeVerifier })
```

Client options: `baseUrl` and `endpoints`, each endpoint a path joined onto `baseUrl` or a full URL for one on another host (a method whose endpoint is missing throws an `ArgumentError`), plus `fetch`, `timeout` and `createError` as for the API client. `bodyType` is how the token and revoke endpoints get their parameters: `form` (the default, as the RFCs describe) or `json`.

- `getAuthorizationUrl({ clientId, scopes, scopeSeparator, state, redirectUri, resource, codeChallenge })` builds the URL that starts the authorization code flow, with `response_type=code` and every parameter URL-encoded. Scopes are joined with spaces unless `scopeSeparator` is `,`. `resource` is an [RFC 8707](https://datatracker.ietf.org/doc/html/rfc8707) resource indicator, and `codeChallenge` adds `code_challenge_method=S256`.
- `exchangeCode({ clientId, clientSecret, code, redirectUri, codeVerifier, resource })` and `refreshToken({ clientId, clientSecret, refreshToken, resource })` send the `authorization_code` and `refresh_token` grants, and resolve to `{ accessToken, tokenType, expiresIn, refreshToken, scope }`. A successful response without an access token rejects too, without its body as `responseData`, since that can hold a refresh token; so does a registration without a `client_id`.
- `revokeToken({ clientId, clientSecret, token, tokenTypeHint })` revokes a token ([RFC 7009](https://datatracker.ietf.org/doc/html/rfc7009)), with the client's credentials in an `Authorization: Basic` header built without `Buffer`, so it works in browsers too. A public client, with no `clientSecret`, sends `client_id` in the body instead.
- `registerClient({ redirectUris, clientName, scope, tokenEndpointAuthMethod, ... })` registers a client ([RFC 7591](https://datatracker.ietf.org/doc/html/rfc7591)), always as JSON. The registration comes back camelCased, with `scope` split into a list, `clientIdIssuedAt` and `clientSecretExpiresAt` as dates, and a `clientSecretExpiresAt` of `0` as `null`, for a secret that never expires. Every other field the server sent, such as `registrationAccessToken`, is kept.

Each method that sends a request takes a `signal`, and none is retried: an authorization code works once, and a server may rotate a refresh token on first use. Nor is a redirect followed, since it would send the body, client secret and tokens included, wherever it led: it rejects like an error status, saying the endpoint redirected. An endpoint is requested exactly as configured, a trailing slash included. An error status rejects with an `ApiRequestError` whose message is the server's `error_description`, else its `error`, else `Request failed with status N`, and whose `responseData` is the body as the server sent it. A request that got no response rejects with a `NetworkError`. Both go through `createError`.

`generateState()` returns a random `state` (16 bytes as hex). `generatePkce()` resolves to a PKCE `{ codeVerifier, codeChallenge }` ([RFC 7636](https://datatracker.ietf.org/doc/html/rfc7636)): a 64-character base64url verifier and its S256 challenge, which `createCodeChallenge(codeVerifier)` derives on its own. They use Web Crypto, which a browser only offers to a page served over HTTPS or from `localhost`.

### Testing

`@todoist/sdk-core/testing` is for an SDK's own tests. It imports [msw](https://mswjs.io) (3 or later) and [vitest](https://vitest.dev) from the SDK's devDependencies. They are deliberately not peer dependencies: npm installs a peer of a production dependency in production, so declaring them would put both in the install of every app using the SDK.

`setupApiMock({ baseUrl })` starts an msw server for a test file, with vitest hooks around it. Call it once, at the top level of a test file or in a file listed in vitest's `setupFiles`, and export what it returns for the tests:

```ts
// src/test-utils/api-mock.ts, listed in setupFiles
import { setupApiMock } from '@todoist/sdk-core/testing'

export const {
    server,
    mockApiResponse,
    mockApiError,
    captureRequest,
    getLastRequest,
    getAllRequests,
} = setupApiMock({ baseUrl: 'https://api.example.com/api/v1' })
```

```ts
mockApiResponse({ method: 'POST', endpoint: '/tasks', data: { id: '1' } })
await api.addTask({ content: 'Buy milk' })
expect(getLastRequest().body).toEqual({ content: 'Buy milk' })
```

- Before the first test, the default fetch is routed to the global `fetch`, and the server starts. In Node the default fetch otherwise sends requests through undici's own `fetch`, which msw doesn't see.
- A request no handler matches fails: msw logs it, and the request rejects.
- `mockApiResponse({ method, endpoint, status, data, headers })` answers requests to `endpoint`, a path joined to `baseUrl` or a full URL (msw's `:param` and `*` work in both), with `data` as JSON, or with an empty body when there is no `data`. `method` defaults to `GET` and `status` to 200. `mockApiError` is the same with a required `status`.
- `captureRequest(request)` records a request that a handler of your own (`server.use(...)`) received. It reads the body from a copy, so call it before the handler reads the body itself, and await it before responding.
- `getAllRequests()` returns the requests captured in the current test, oldest first, as `{ method, url, headers, body }`: lowercase header names, and the body parsed as JSON, as text, or `undefined` when there is none. `getLastRequest()` returns the latest, and throws when there is none.
- After each test, every handler added through the helpers or `server.use` is removed, wherever it was added, so add them in the test or a `beforeEach`. The captured requests are forgotten too. After the last test the server stops and the routing is undone.

`routeDefaultFetchToGlobal()` does the routing on its own, for tests that stub `globalThis.fetch` rather than use msw. It returns a function that undoes it.

## Development

See [CONTRIBUTING.md](CONTRIBUTING.md) for setup, scripts and the release process, and [AGENTS.md](AGENTS.md) for the rules that apply to every change.

## Licence

[MIT](LICENSE)
