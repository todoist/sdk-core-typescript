export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'

/**
 * The header a request id travels in. The APIs log each request under it, and
 * use it to recognise a write they have already applied.
 */
export const REQUEST_ID_HEADER = 'X-Request-Id'

export type RequestIdPolicy = {
    /** The methods that get a generated request id. Defaults to `['POST']`. */
    methods?: readonly HttpMethod[]
    /**
     * URLs that never get a generated one, such as an API whose CORS rules
     * don't allow the header. A request id the caller passed is sent anyway.
     */
    skip?: readonly RegExp[]
}

const DEFAULT_REQUEST_ID_METHODS: readonly HttpMethod[] = ['POST']

export type ResolveRequestIdArgs = {
    method: HttpMethod
    url: string
    /** A request id the caller chose. It is always used. */
    requestId?: string
    /** `false` turns generated request ids off. */
    policy?: RequestIdPolicy | false
}

/**
 * The request id to send with a request: the caller's own when there is one,
 * otherwise a generated one when the policy covers the method and URL.
 */
export function resolveRequestId(args: ResolveRequestIdArgs): string | undefined {
    const { method, url, requestId, policy = {} } = args
    if (requestId !== undefined) return requestId
    if (policy === false) return undefined

    const methods = policy.methods ?? DEFAULT_REQUEST_ID_METHODS
    if (!methods.includes(method)) return undefined
    // `search` rather than `test`, which a `g` or `y` flag makes start from the last match.
    if (policy.skip?.some((pattern) => url.search(pattern) !== -1)) return undefined
    return generateRequestId()
}

/**
 * A random (version 4) UUID.
 *
 * Built from `crypto.getRandomValues` rather than `crypto.randomUUID`, which
 * browsers only provide on pages served over HTTPS.
 */
export function generateRequestId(): string {
    const bytes = crypto.getRandomValues(new Uint8Array(16))
    bytes[6] = (bytes[6] & 0x0f) | 0x40
    bytes[8] = (bytes[8] & 0x3f) | 0x80
    const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}
