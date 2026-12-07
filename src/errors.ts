import { REQUEST_ID_HEADER } from './request-id.js'

const AUTHENTICATION_STATUS_CODES = [401, 403]
const RATE_LIMIT_STATUS_CODE = 429

export type ApiRequestErrorInit = {
    /** The response's HTTP status. Absent when no response arrived. */
    httpStatusCode?: number
    /** The response body: parsed JSON, the raw text, or `undefined` when it was empty. */
    responseData?: unknown
    /** The response headers, read for the request id and `Retry-After`. */
    headers?: Headers
    cause?: unknown
}

/**
 * A request that failed: the API answered with an error status, or (as a
 * {@link NetworkError}) never answered at all.
 *
 * Each SDK throws its own subclass so callers can keep matching on its name.
 * A subclass sets `name` in its constructor, since minifiers rename classes and
 * `constructor.name` can't be relied on.
 */
export class ApiRequestError extends Error {
    readonly httpStatusCode?: number
    readonly responseData?: unknown
    readonly headers?: Headers
    /**
     * The `X-Request-Id` the response carried, which the API logs the request
     * under. In a browser it is only readable when the API exposes the header
     * through CORS.
     */
    readonly requestId?: string
    /**
     * How long the response's `Retry-After` header asked the caller to wait, in
     * milliseconds. Undefined when the header is missing or unreadable.
     */
    readonly retryAfterMs?: number

    constructor(message: string, init: ApiRequestErrorInit = {}) {
        super(message)
        defineHiddenProperty(this, 'name', 'ApiRequestError')
        // Set here rather than through Error's `cause` option, which runtimes
        // older than ES2022 ignore.
        if (init.cause !== undefined) defineHiddenProperty(this, 'cause', init.cause)
        this.httpStatusCode = init.httpStatusCode
        this.responseData = init.responseData
        this.headers = init.headers
        this.requestId = init.headers?.get(REQUEST_ID_HEADER) ?? undefined
        this.retryAfterMs = parseRetryAfter(init.headers?.get('retry-after') ?? null)
    }

    /** True when the API refused the credentials: a 401 or 403. */
    isAuthenticationError(): boolean {
        return (
            this.httpStatusCode !== undefined &&
            AUTHENTICATION_STATUS_CODES.includes(this.httpStatusCode)
        )
    }

    /** True when the API rate-limited the request: a 429. */
    isRateLimitError(): boolean {
        return this.httpStatusCode === RATE_LIMIT_STATUS_CODE
    }
}

export type NetworkErrorInit = {
    /** The error the transport rejected with, such as `fetch failed` or a timeout. */
    cause?: unknown
    /** How many times the request was sent. */
    attempts?: number
    /** Whether the last attempt ran out of time rather than failing outright. */
    timedOut?: boolean
}

/**
 * A request that got no response: the network was unreachable, the connection
 * dropped, or the request timed out. There is no status or body to read.
 */
export class NetworkError extends ApiRequestError {
    readonly attempts: number
    readonly timedOut: boolean

    constructor(message: string, init: NetworkErrorInit = {}) {
        super(message, { cause: init.cause })
        defineHiddenProperty(this, 'name', 'NetworkError')
        this.attempts = init.attempts ?? 1
        this.timedOut = init.timedOut ?? false
    }
}

/** Input rejected before a request was sent, such as an ID that would change the URL's path. */
export class ArgumentError extends Error {
    constructor(message: string) {
        super(message)
        defineHiddenProperty(this, 'name', 'ArgumentError')
    }
}

/**
 * Turns an error the core built into the one an SDK throws, so each SDK keeps
 * its own error class, name and fields. Pass the core error as the new error's
 * `cause` to keep what it knew, such as whether it was a {@link NetworkError}.
 *
 * @example
 * ```ts
 * class ExampleRequestError extends ApiRequestError {
 *     constructor(message: string, init?: ApiRequestErrorInit) {
 *         super(message, init)
 *         this.name = 'ExampleRequestError'
 *     }
 * }
 *
 * const toExampleError: ErrorFactory = (error) =>
 *     new ExampleRequestError(error.message, {
 *         httpStatusCode: error.httpStatusCode,
 *         responseData: error.responseData,
 *         headers: error.headers,
 *         cause: error,
 *     })
 * ```
 */
export type ErrorFactory = (error: ApiRequestError) => Error

// Non-enumerable like the built-in `name` and `cause`, and writable so a subclass can set its own.
export function defineHiddenProperty(error: Error, key: 'name' | 'cause', value: unknown): void {
    Object.defineProperty(error, key, {
        value,
        writable: true,
        configurable: true,
        enumerable: false,
    })
}

// The HTTP date format (IMF-fixdate), e.g. `Thu, 01 Jan 2026 12:00:30 GMT`. Checked
// before `Date.parse`, which also accepts values such as `1.5` and reads them as dates.
const HTTP_DATE = /^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/

/**
 * Reads a `Retry-After` header, which is either a number of seconds or an HTTP
 * date. A date in the past means "now", so it reads as 0.
 */
export function parseRetryAfter(value: string | null): number | undefined {
    if (value === null) return undefined
    const trimmed = value.trim()
    if (/^\d+$/.test(trimmed)) {
        return Number(trimmed) * 1000
    }
    if (!HTTP_DATE.test(trimmed)) return undefined
    const date = Date.parse(trimmed)
    if (Number.isNaN(date)) return undefined
    return Math.max(0, date - Date.now())
}
