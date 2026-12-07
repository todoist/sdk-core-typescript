import { defineHiddenProperty } from './errors.js'
import type { Fetch, FetchResponse } from './fetch.js'

/** A request that ran out of time. */
export class TimeoutError extends Error {
    readonly timeoutMs: number

    constructor(timeoutMs: number) {
        super(`Request timed out after ${timeoutMs}ms`)
        defineHiddenProperty(this, 'name', 'TimeoutError')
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

        const callerSignal = init.signal ?? undefined
        // Nothing is sent for a request the caller has already cancelled.
        if (callerSignal?.aborted) throw callerSignal.reason

        const controller = new AbortController()
        const forwardCallerAbort = () => controller.abort(callerSignal?.reason)
        const timer = setTimeout(() => controller.abort(new TimeoutError(timeoutMs)), timeoutMs)
        // Don't keep a Node process alive for a timer whose request has finished.
        ;(timer as { unref?: () => void }).unref?.()

        const release = () => {
            clearTimeout(timer)
            callerSignal?.removeEventListener('abort', forwardCallerAbort)
        }
        controller.signal.addEventListener('abort', release, { once: true })
        callerSignal?.addEventListener('abort', forwardCallerAbort, { once: true })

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
export function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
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
 * The response, with the timer released once its body has been read, whether
 * through `text()`, `json()` or `arrayBuffer()` or as a stream.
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
    let body: ReadableStream<Uint8Array> | null | undefined
    return {
        ok: response.ok,
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
        // Wrapped only when read, since taking a reader locks the body and
        // `text()` could no longer read it.
        get body() {
            if (body === undefined) {
                body = response.body && releaseAtStreamEnd(response.body, release)
            }
            return body
        },
        text: () => read(() => response.text()),
        json: () => read(() => response.json()),
        arrayBuffer: () => read(() => response.arrayBuffer()),
    }
}

/** `stream`, calling `release` once it ends, fails or is cancelled. */
function releaseAtStreamEnd(
    stream: ReadableStream<Uint8Array>,
    release: () => void,
): ReadableStream<Uint8Array> {
    const reader = stream.getReader()
    return new ReadableStream<Uint8Array>({
        async pull(controller) {
            try {
                const { done, value } = await reader.read()
                if (done) {
                    release()
                    controller.close()
                } else {
                    controller.enqueue(value)
                }
            } catch (error) {
                release()
                controller.error(error)
            }
        },
        cancel(reason) {
            release()
            return reader.cancel(reason)
        },
    })
}
