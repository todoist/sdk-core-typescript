import type { Fetch, FetchResponse } from './fetch.js'

/** A request that ran out of time. */
export class TimeoutError extends Error {
    readonly timeoutMs: number

    constructor(timeoutMs: number) {
        super(`Request timed out after ${timeoutMs}ms`)
        Object.defineProperty(this, 'name', {
            value: 'TimeoutError',
            writable: true,
            configurable: true,
            enumerable: false,
        })
        this.timeoutMs = timeoutMs
    }
}

/**
 * Wraps a fetch so each request times out: after `init.timeout` milliseconds
 * when the request sets one, otherwise after `defaultTimeoutMs`. With neither,
 * or with 0, the request has no timeout.
 *
 * The timeout covers the whole exchange, reading the body included, and the
 * request rejects with a {@link TimeoutError}. The caller's own `signal` still
 * works: aborting it rejects with the caller's reason. The request gives up on
 * time even when the fetch ignores its signal, as a host's HTTP client may.
 */
export function withTimeout(fetch: Fetch, defaultTimeoutMs?: number): Fetch {
    return async (url, init = {}) => {
        const timeoutMs = init.timeout ?? defaultTimeoutMs
        if (timeoutMs === undefined || timeoutMs <= 0) return fetch(url, init)

        const controller = new AbortController()
        const callerSignal = init.signal ?? undefined
        const forwardCallerAbort = () => controller.abort(callerSignal?.reason)
        const timer = setTimeout(() => controller.abort(new TimeoutError(timeoutMs)), timeoutMs)
        // Don't keep a Node process alive for a timer whose request has finished.
        ;(timer as { unref?: () => void }).unref?.()

        const release = () => {
            clearTimeout(timer)
            callerSignal?.removeEventListener('abort', forwardCallerAbort)
        }
        controller.signal.addEventListener('abort', release, { once: true })
        if (callerSignal?.aborted) {
            forwardCallerAbort()
        } else {
            callerSignal?.addEventListener('abort', forwardCallerAbort, { once: true })
        }

        try {
            const response = await untilAborted(
                fetch(url, { ...init, signal: controller.signal, timeout: timeoutMs }),
                controller.signal,
            )
            return releaseOnceRead(response, controller.signal, release)
        } catch (error) {
            release()
            throw error
        }
    }
}

/**
 * Settles with `promise`, or rejects with the signal's reason as soon as it
 * aborts, whichever comes first.
 */
function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        const onAbort = () => reject(signal.reason)
        if (signal.aborted) {
            onAbort()
        } else {
            signal.addEventListener('abort', onAbort, { once: true })
        }
        promise.then(
            (value) => {
                signal.removeEventListener('abort', onAbort)
                resolve(value)
            },
            (error: unknown) => {
                signal.removeEventListener('abort', onAbort)
                reject(error)
            },
        )
    })
}

/**
 * The response, with the timer released once its body has been read. A body
 * read as a stream keeps the timer until it fires or the caller aborts.
 */
function releaseOnceRead(
    response: FetchResponse,
    signal: AbortSignal,
    release: () => void,
): FetchResponse {
    const read = <T>(readBody: () => Promise<T>) => {
        const reading = untilAborted(readBody(), signal)
        void reading.then(release, release)
        return reading
    }
    return {
        ok: response.ok,
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
        body: response.body,
        text: () => read(() => response.text()),
        json: () => read(() => response.json()),
        arrayBuffer: () => read(() => response.arrayBuffer()),
    }
}
