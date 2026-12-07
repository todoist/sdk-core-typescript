import { REQUEST_ID_HEADER } from './request-id.js'

/**
 * Extra headers sent with every request: either a fixed record, or a function
 * called once per request for values that change between requests, such as
 * the command currently running.
 */
export type CustomHeaders = Record<string, string> | (() => Record<string, string>)

/**
 * Merges header records left to right. HTTP header names are case-insensitive,
 * so a later record replaces any earlier header with the same name whatever its
 * case. Without this, a caller's `authorization` would sit alongside the SDK's
 * `Authorization` and `fetch` would join the two into one value.
 */
export function mergeHeaders(
    ...sources: (Record<string, string> | undefined)[]
): Record<string, string> {
    const merged: Record<string, string> = {}
    for (const source of sources) {
        if (!source) continue
        for (const [name, value] of Object.entries(source)) {
            const lowerName = name.toLowerCase()
            for (const existingName of Object.keys(merged)) {
                if (existingName.toLowerCase() === lowerName) delete merged[existingName]
            }
            merged[name] = value
        }
    }
    return merged
}

/** Resolves the `CustomHeaders` option to the record for one request, calling it when it is a function. */
export function resolveCustomHeaders(
    headers: CustomHeaders | undefined,
): Record<string, string> | undefined {
    return typeof headers === 'function' ? headers() : headers
}

export type BuildHeadersOptions = {
    /** The SDK's own headers, such as `Content-Type`. Anything below overrides them. */
    defaults?: Record<string, string>
    /** The caller's extra headers. They can't replace the token or the request id. */
    custom?: CustomHeaders
    /** Sent as `Authorization: Bearer <token>`. */
    authToken?: string
    /** Sent as `X-Request-Id`. */
    requestId?: string
}

/**
 * The headers for one request. Custom headers override the SDK's defaults, and
 * the token and request id override both: a caller's header can never replace
 * the credentials or the id the API deduplicates writes by.
 *
 * Call it once per request and reuse the result for retries, so a function
 * passed as `custom` runs once per request.
 */
export function buildHeaders(options: BuildHeadersOptions): Record<string, string> {
    const { defaults, custom, authToken, requestId } = options
    return mergeHeaders(
        defaults,
        resolveCustomHeaders(custom),
        authToken === undefined ? undefined : { Authorization: `Bearer ${authToken}` },
        requestId === undefined ? undefined : { [REQUEST_ID_HEADER]: requestId },
    )
}
