import { camelCaseKeys, snakeCaseKeys, type FieldNames } from './case-conversion.js'
import { ApiRequestError, ArgumentError, NetworkError, type ErrorFactory } from './errors.js'
import { discardResponseBody, readResponseBody, type Fetch, type FetchResponse } from './fetch.js'
import { buildHeaders, mergeHeaders, resolveCustomHeaders, type CustomHeaders } from './headers.js'
import { appendQuery, serializeQuery, type ArrayFormat, type QueryParams } from './query.js'
import {
    REQUEST_ID_HEADER,
    resolveRequestId,
    type HttpMethod,
    type RequestIdPolicy,
} from './request-id.js'
import { isTransportFailure, toNetworkError, withRetry, type RetryOptions } from './retry.js'
import { withTimeout } from './timeout.js'
import { getDefaultFetch } from './transport.js'
import { joinUrl } from './url.js'

/** Returns the token for the next request. Called before every request. */
export type TokenProvider = () => string | undefined | Promise<string | undefined>

/** Anything with a `parse` method that returns the value or throws, such as a zod schema. */
export type Parser<T> = { parse(data: unknown): T }

/** How the API spells its keys. */
export type KeyCase = 'camelCase' | 'snake_case'

export type ApiClientOptions = {
    /** The API's base URL. Request paths are joined onto it, keeping its own path. */
    baseUrl: string
    /**
     * Sent as `Authorization: Bearer <token>` to the client's own origin (see a
     * request's `auth`): a fixed token, or a function for a token that changes,
     * called before every request. No `Authorization` header is sent when it is
     * missing or returns `undefined`.
     */
    token?: string | TokenProvider
    /**
     * Called when the API answers a request with a 401. Resolve to `true` once
     * the token has been refreshed, and the request is sent once more with a
     * new token from `token`. Otherwise the request rejects with the 401.
     */
    onUnauthorized?: (error: ApiRequestError) => boolean | Promise<boolean>
    /**
     * The fetch requests go through. Defaults to {@link getDefaultFetch}. Adapt
     * a `CustomFetch` with `fromCustomFetch`.
     */
    fetch?: Fetch
    /** Milliseconds each attempt may take, reading the body included. Defaults to 30 seconds; 0 turns it off. */
    timeout?: number
    /** The retry policy (see `withRetry`), or `false` to send each request once. Defaults to `withRetry`'s. */
    retry?: RetryOptions | false
    /**
     * `snake_case` converts request bodies and query parameters to snake_case
     * and response bodies to camelCase. Defaults to `camelCase`: keys are sent
     * and returned as they are.
     */
    keyCase?: KeyCase
    /** With `keyCase: 'snake_case'`, fields whose value crosses unconverted. See `camelCaseKeys`. */
    verbatimKeys?: FieldNames
    /** How an array goes into a query string or a form body. Defaults to `repeat`. */
    arrayFormat?: ArrayFormat
    /** The SDK's own headers. Every other header overrides them. */
    defaultHeaders?: Record<string, string>
    /**
     * The caller's extra headers, as the SDK's users pass them: a record, or a
     * function called once per request. They override `defaultHeaders`, but
     * never the token or the request id.
     */
    headers?: CustomHeaders
    /**
     * Which requests get a generated `X-Request-Id`, which also makes a write
     * safe to retry. Off by default: turn it on only for an API that recognises
     * a repeated write by its request id.
     */
    requestIds?: RequestIdPolicy | false
    /**
     * Takes the data out of a response envelope, such as `{ data, pagination }`.
     * Called with the body as the API sent it, before key conversion. Not
     * called for an empty body.
     */
    unwrap?: (body: unknown) => unknown
    /** Turns the core's errors into the SDK's own error class. */
    createError?: ErrorFactory
}

export type RequestOptions<T = unknown> = {
    method: HttpMethod
    /** Joined onto the base URL. Encode caller-supplied segments with `buildPath`. */
    path: string
    /**
     * Replaces the client's base URL for this request. On another origin the
     * token isn't sent unless `auth` is `true`.
     */
    baseUrl?: string
    /** Query parameters. `null` and `undefined` are left out. */
    query?: QueryParams
    /** The request body, sent as JSON unless `bodyType` is `form`. `undefined` sends none. */
    body?: unknown
    /** `form` sends an object body as `application/x-www-form-urlencoded`. Defaults to `json`. */
    bodyType?: 'json' | 'form'
    /** Headers for this request. They override the client's, but never the token or the request id. */
    headers?: Record<string, string>
    signal?: AbortSignal
    /** The `X-Request-Id` to send. Always sent, whatever the client's `requestIds`. */
    requestId?: string
    /** Replaces the client's timeout for this request. */
    timeout?: number
    /**
     * Whether to send the token. By default it is sent only to the client's
     * own origin, so a request pointed at another host, such as a file
     * server, doesn't carry the API's credentials. `true` sends it wherever
     * the request goes, and `false` never sends it.
     */
    auth?: boolean
    /**
     * Fields of the top-level object whose value is a map keyed by identifiers.
     * See `camelCaseKeys`.
     */
    opaqueKeyMaps?: FieldNames
    /** Replaces the client's `unwrap` for this request. `false` returns the whole body. */
    unwrap?: ((body: unknown) => unknown) | false
    /** Validates the data before it is returned. Its errors are thrown as they are. */
    parse?: Parser<T>
    /**
     * Resolves on a successful response without reading its body, for an
     * endpoint whose body the SDK has no use for. The data is `undefined` and
     * `parse` isn't called. An error response's body is still read.
     */
    ignoreResponseBody?: boolean
}

export type ApiResponse<T> = {
    data: T
    status: number
    headers: Headers
    /** The response's `X-Request-Id`, or the one the request was sent with. */
    requestId?: string
    /** The response's `X-Trace-Id`. */
    traceId?: string
}

export type ApiClient = {
    /** Sends a request and returns the response's data. */
    request<T = unknown>(options: RequestOptions<T>): Promise<T>
    /** Sends a request and returns the data with the response's status, headers and ids. */
    requestWithResponse<T = unknown>(options: RequestOptions<T>): Promise<ApiResponse<T>>
}

const DEFAULT_TIMEOUT_MS = 30_000
const TRACE_ID_HEADER = 'X-Trace-Id'
const UNAUTHORIZED = 401

type PreparedRequest = {
    method: HttpMethod
    url: string
    body: string | undefined
    headers: Record<string, string>
    requestId: string | undefined
    withToken: boolean
}

/**
 * A client for one API: it builds each request (URL, query string, headers,
 * key casing, body), sends it through the timeout and retry policy, and reads
 * and checks the response.
 *
 * A response with an error status rejects with an {@link ApiRequestError}
 * carrying the body as the API sent it, and a request that got no response with
 * a {@link NetworkError}, each passed through `createError`. Aborting the
 * request's `signal` rejects with the signal's reason, and errors from `parse`,
 * `token` and `onUnauthorized` are thrown as they are.
 */
export function createApiClient(options: ApiClientOptions): ApiClient {
    const send = withRetry(
        withTimeout(options.fetch ?? getDefaultFetch(), options.timeout ?? DEFAULT_TIMEOUT_MS),
        options.retry === false ? { retries: 0 } : options.retry,
    )
    const createError: ErrorFactory = options.createError ?? ((error) => error)
    const arrayFormat = options.arrayFormat ?? 'repeat'

    function prepare(args: RequestOptions<unknown>): PreparedRequest {
        const toWire = (value: unknown) =>
            options.keyCase === 'snake_case'
                ? snakeCaseKeys(value, {
                      verbatimKeys: options.verbatimKeys,
                      opaqueKeyMaps: args.opaqueKeyMaps,
                  })
                : value

        let url = joinUrl(args.baseUrl ?? options.baseUrl, args.path)
        if (args.query) url = appendQuery(url, toWire(args.query) as QueryParams, { arrayFormat })

        const { body, contentType } = encodeBody(toWire(args.body), args.bodyType, arrayFormat)
        const requestId = resolveRequestId({
            method: args.method,
            url,
            requestId: args.requestId,
            policy: options.requestIds ?? false,
        })
        // The body's content type sits above the caller's headers: it is what was encoded.
        const headers = mergeHeaders(
            options.defaultHeaders,
            resolveCustomHeaders(options.headers),
            args.headers,
            contentType === undefined ? undefined : { 'Content-Type': contentType },
        )
        const withToken = args.auth ?? originOf(url) === originOf(options.baseUrl)
        return { method: args.method, url, body, headers, requestId, withToken }
    }

    async function sendOnce(
        prepared: PreparedRequest,
        args: RequestOptions<unknown>,
    ): Promise<FetchResponse> {
        const authToken = prepared.withToken ? await resolveToken(options.token) : undefined
        const headers = buildHeaders({
            defaults: prepared.headers,
            authToken,
            requestId: prepared.requestId,
        })
        try {
            return await send(prepared.url, {
                method: prepared.method,
                headers,
                body: prepared.body,
                signal: args.signal,
                timeout: args.timeout,
            })
        } catch (error) {
            // The caller's reason as it is, even one that is itself a request error.
            if (args.signal?.aborted) throw args.signal.reason
            throw error instanceof NetworkError ? createError(error) : error
        }
    }

    async function readBody(response: FetchResponse, signal?: AbortSignal): Promise<unknown> {
        try {
            return await readResponseBody(response)
        } catch (error) {
            // The caller's reason, even one that looks like a network failure, such as
            // the `TimeoutError` of `AbortSignal.timeout()`.
            if (signal?.aborted) throw signal.reason
            if (!isTransportFailure(error)) throw error
            // Counted as one attempt: a retry policy that retried a status before this
            // response doesn't report how many sends it took.
            throw createError(toNetworkError(error, 1))
        }
    }

    async function toStatusError(
        response: FetchResponse,
        signal?: AbortSignal,
    ): Promise<ApiRequestError> {
        let responseData: unknown
        try {
            responseData = await readResponseBody(response)
        } catch {
            // The status says what went wrong; a body that can't be read only loses detail.
            if (signal?.aborted) throw signal.reason
        }
        return new ApiRequestError(`Request failed with status ${response.status}`, {
            httpStatusCode: response.status,
            responseData,
            headers: response.headers,
        })
    }

    async function readData<T>(response: FetchResponse, args: RequestOptions<T>): Promise<T> {
        let data = await readBody(response, args.signal)
        const unwrap = args.unwrap === undefined ? options.unwrap : args.unwrap
        if (unwrap && data !== undefined) data = unwrap(data)
        if (options.keyCase === 'snake_case') {
            data = camelCaseKeys(data, {
                verbatimKeys: options.verbatimKeys,
                opaqueKeyMaps: args.opaqueKeyMaps,
            })
        }
        return args.parse ? args.parse.parse(data) : (data as T)
    }

    async function requestWithResponse<T>(args: RequestOptions<T>): Promise<ApiResponse<T>> {
        const prepared = prepare(args)
        let response = await sendOnce(prepared, args)

        if (response.status === UNAUTHORIZED && options.onUnauthorized && prepared.withToken) {
            const error = await toStatusError(response, args.signal)
            if (!(await options.onUnauthorized(error))) throw createError(error)
            response = await sendOnce(prepared, args)
        }
        if (!response.ok) throw createError(await toStatusError(response, args.signal))

        return {
            data: args.ignoreResponseBody
                ? discardBody<T>(response)
                : await readData(response, args),
            status: response.status,
            headers: response.headers,
            requestId: response.headers.get(REQUEST_ID_HEADER) ?? prepared.requestId,
            traceId: response.headers.get(TRACE_ID_HEADER) ?? undefined,
        }
    }

    return {
        requestWithResponse,
        request: async (args) => (await requestWithResponse(args)).data,
    }
}

function discardBody<T>(response: FetchResponse): T {
    discardResponseBody(response)
    return undefined as T
}

/**
 * The URL's origin. A relative URL resolves against the page, so every relative
 * URL counts as the same origin.
 */
function originOf(url: string): string {
    try {
        return new URL(url).origin
    } catch {
        return ''
    }
}

async function resolveToken(token: ApiClientOptions['token']): Promise<string | undefined> {
    return typeof token === 'function' ? token() : token
}

function encodeBody(
    body: unknown,
    bodyType: RequestOptions['bodyType'],
    arrayFormat: ArrayFormat,
): { body?: string; contentType?: string } {
    if (body === undefined) return {}
    if (bodyType !== 'form') {
        return { body: JSON.stringify(body), contentType: 'application/json' }
    }
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
        throw new ArgumentError('A form body must be an object')
    }
    return {
        body: serializeQuery(body as QueryParams, { arrayFormat }),
        contentType: 'application/x-www-form-urlencoded',
    }
}
