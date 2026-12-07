import { NetworkError, parseRetryAfter } from './errors.js'
import type { Fetch, FetchInit, FetchResponse } from './fetch.js'
import { REQUEST_ID_HEADER } from './request-id.js'

/** The statuses `retryOnStatus: true` retries: rate limits and a gateway or server that is briefly unavailable. */
export const DEFAULT_RETRY_STATUSES: readonly number[] = [429, 502, 503, 504]

export type RetryOptions = {
    /** How many times to retry after the first attempt. Defaults to 3. */
    retries?: number
    /**
     * Response statuses to retry. Off by default, so every response is
     * returned as it arrives. `true` retries {@link DEFAULT_RETRY_STATUSES}.
     */
    retryOnStatus?: boolean | readonly number[]
    /**
     * The longest `Retry-After` to wait, in milliseconds. A response asking for
     * longer is returned rather than retried. Defaults to 60 seconds.
     */
    maxRetryAfterMs?: number
    /**
     * Milliseconds to wait before retry `retry` (1 for the first). Defaults to
     * exponential backoff with jitter: 100ms, then 400ms, 1.6s and 2s at most,
     * each cut by up to half at random.
     */
    delay?: (retry: number) => number
    /**
     * The request header that makes a write safe to send twice, because the
     * API recognises a repeat by it. Defaults to `X-Request-Id`.
     */
    idempotencyHeader?: string
}

const DEFAULT_RETRIES = 3
const DEFAULT_MAX_RETRY_AFTER_MS = 60_000
const WRITE_METHODS = ['POST', 'PUT', 'PATCH']

/**
 * Wraps a fetch so a request that got no response is sent again.
 *
 * - Only network failures are retried by default: a `fetch failed`, a timeout,
 *   or a connection error such as `ECONNRESET` anywhere in the error's `cause`
 *   chain. Retrying on status is opt-in through `retryOnStatus`.
 * - A write (`POST`, `PUT`, `PATCH`) is retried only when it carries the
 *   idempotency header: one that timed out after the server applied it would
 *   otherwise be applied twice. A request with a streamed body is never retried.
 * - Once the caller's `signal` aborts, nothing is retried, and the request
 *   rejects with the caller's reason, during a delay too.
 * - A network failure that isn't retried, or still fails on the last attempt,
 *   rejects with a {@link NetworkError} that says how many attempts were made
 *   and keeps the last error as its `cause`.
 *
 * Wrap {@link withTimeout} inside it, so each attempt gets its own timeout:
 * `withRetry(withTimeout(fetch, 30_000))`.
 */
export function withRetry(fetch: Fetch, options: RetryOptions = {}): Fetch {
    const retries = options.retries ?? DEFAULT_RETRIES
    const retryStatuses = toRetryStatuses(options.retryOnStatus)
    const maxRetryAfterMs = options.maxRetryAfterMs ?? DEFAULT_MAX_RETRY_AFTER_MS
    const delay = options.delay ?? backoffDelay
    const idempotencyHeader = options.idempotencyHeader ?? REQUEST_ID_HEADER

    return async (url, init = {}) => {
        const maxAttempts = isRetryable(init, idempotencyHeader) ? retries + 1 : 1
        const signal = init.signal ?? undefined

        for (let attempt = 1; ; attempt++) {
            const canRetry = attempt < maxAttempts
            let response: FetchResponse
            try {
                response = await fetch(url, init)
            } catch (error) {
                // The caller's reason, even when the fetch rejected with an error of its own.
                if (signal?.aborted) throw signal.reason
                if (!isTransportFailure(error)) throw error
                if (canRetry) {
                    await sleep(delay(attempt), signal)
                    continue
                }
                throw new NetworkError(describeTransportFailure(error, attempt), {
                    cause: error,
                    attempts: attempt,
                    timedOut: (error as Error).name === 'TimeoutError',
                })
            }

            if (!canRetry || !retryStatuses.includes(response.status)) return response
            const retryAfterMs = parseRetryAfter(response.headers.get('retry-after'))
            if (retryAfterMs !== undefined && retryAfterMs > maxRetryAfterMs) return response
            discardBody(response)
            await sleep(retryAfterMs ?? delay(attempt), signal)
        }
    }
}

/**
 * Whether `error` is, or was caused by, a {@link NetworkError}. An SDK that
 * wraps the core's errors in its own class keeps the original as the `cause`,
 * so this still recognises a request that got no response.
 */
export function isNetworkError(error: unknown): boolean {
    return (
        error instanceof Error && withCauses(error).some((cause) => cause instanceof NetworkError)
    )
}

/**
 * Releases what a response being retried holds: its connection, and through a
 * wrapper such as `withTimeout`, its timer. The body is never read.
 */
function discardBody(response: FetchResponse): void {
    const discarding = response.body ? response.body.cancel() : response.text()
    discarding.catch(() => undefined)
}

function toRetryStatuses(retryOnStatus: RetryOptions['retryOnStatus']): readonly number[] {
    if (retryOnStatus === true) return DEFAULT_RETRY_STATUSES
    if (retryOnStatus === false || retryOnStatus === undefined) return []
    return retryOnStatus
}

function isRetryable(init: FetchInit, idempotencyHeader: string): boolean {
    if (isStream(init.body)) return false
    if (!isWrite(init)) return true
    // A no-cors request drops every header that isn't on the browser's safe
    // list, the idempotency key included.
    if (init.mode === 'no-cors') return false
    const key = new Headers(init.headers).get(idempotencyHeader)
    return key !== null && key.trim() !== ''
}

// A body without a method is treated as a write too, whatever the fetch makes of it.
function isWrite(init: FetchInit): boolean {
    if (init.method === undefined) return init.body !== undefined && init.body !== null
    return WRITE_METHODS.includes(init.method.toUpperCase())
}

// A stream is read once, so a second attempt would send an empty body.
function isStream(body: FetchInit['body']): boolean {
    if (body === null || body === undefined || typeof body !== 'object') return false
    if (typeof ReadableStream !== 'undefined' && body instanceof ReadableStream) return true
    return Symbol.asyncIterator in body
}

/**
 * Connection failures worth another attempt: the request never got an answer,
 * so nothing about a response argues against retrying. `UND_ERR_SOCKET` covers
 * the HTTP/2 `GOAWAY` an edge proxy sends when it retires a pooled connection,
 * which is otherwise indistinguishable from any other `fetch failed`.
 */
const NETWORK_ERROR_CODES = new Set([
    'ECONNREFUSED',
    'ECONNRESET',
    'EAI_AGAIN',
    'ENOTFOUND',
    'EPIPE',
    'ETIMEDOUT',
    'UND_ERR_SOCKET',
])

/**
 * The `TypeError` messages `fetch` uses when no response arrived: undici's,
 * Chrome's and Safari's. Firefox's mentions "network", which is checked for any
 * error. A `TypeError` with any other message, such as an invalid URL, fails the
 * same way on every attempt.
 */
const FETCH_FAILURE_MESSAGE = /fetch failed|failed to fetch|load failed/i

export function isTransportFailure(error: unknown): error is Error {
    if (!(error instanceof Error)) return false
    if (
        (error.name === 'TypeError' && FETCH_FAILURE_MESSAGE.test(error.message)) ||
        error.name === 'TimeoutError' ||
        error.message.toLowerCase().includes('network')
    ) {
        return true
    }
    return withCauses(error).some((cause) => {
        const code = (cause as { code?: unknown }).code
        return typeof code === 'string' && NETWORK_ERROR_CODES.has(code)
    })
}

/**
 * The error and the errors in its `cause` chain, stopping on a cycle. A failed
 * connect can carry one error per address it tried (an `AggregateError`); the
 * first is representative and the rest repeat the same failure.
 */
function withCauses(error: Error): Error[] {
    const chain: Error[] = []
    const seen = new Set<unknown>()
    let current: unknown = error
    while (current instanceof Error && !seen.has(current)) {
        seen.add(current)
        chain.push(current)
        const { errors } = current as { errors?: unknown }
        const first = Array.isArray(errors) ? errors[0] : undefined
        current = first ?? current.cause
    }
    return chain
}

/** Causes the message reports before the rest of the chain is dropped. */
const REPORTED_CAUSE_LIMIT = 3

/**
 * The message for a request that never got a response. `fetch` reports every
 * transport problem as the same `fetch failed` and puts the reason, such as
 * `ENOTFOUND` or a TLS failure, in `cause`, so the chain goes into the message.
 */
export function describeTransportFailure(error: Error, attempts: number): string {
    const causes = withCauses(error)
        .slice(1, REPORTED_CAUSE_LIMIT + 1)
        .map((cause) => {
            const code = (cause as { code?: unknown }).code
            return typeof code === 'string' && code !== ''
                ? `${code}: ${cause.message}`
                : cause.message
        })
    const detail = causes.length > 0 ? ` (${causes.join(' <- ')})` : ''
    const tries = attempts > 1 ? ` after ${attempts} attempts` : ''
    return `${error.message}${detail}${tries}`
}

/** Exponential backoff with jitter, so callers whose connections all dropped at once don't reconnect in step. */
function backoffDelay(retry: number): number {
    const delay = Math.min(100 * 4 ** (retry - 1), 2000)
    return delay / 2 + Math.random() * (delay / 2)
}

function sleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) {
            reject(signal.reason)
            return
        }
        const onAbort = () => {
            clearTimeout(timer)
            reject(signal?.reason)
        }
        const timer = setTimeout(() => {
            signal?.removeEventListener('abort', onAbort)
            resolve()
        }, ms)
        signal?.addEventListener('abort', onAbort, { once: true })
    })
}
