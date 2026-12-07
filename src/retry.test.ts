import { ApiRequestError, NetworkError } from './errors.js'
import type { Fetch, FetchInit, FetchResponse } from './fetch.js'
import { isNetworkError, withRetry } from './retry.js'
import { TimeoutError, withTimeout } from './timeout.js'

function response(status: number, headers: Record<string, string> = {}): FetchResponse {
    return {
        ok: status >= 200 && status < 300,
        status,
        statusText: '',
        headers: new Headers(headers),
        body: new ReadableStream(),
        text: async () => '',
        json: async () => undefined,
        arrayBuffer: async () => new ArrayBuffer(0),
    }
}

/** `fetch failed` as undici reports a dropped connection: the reason is in the cause. */
function connectionReset(): TypeError {
    const cause = Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' })
    return new TypeError('fetch failed', { cause })
}

/** A fetch stub that fails or answers with each outcome in turn, recording when it was called. */
function scriptedFetch(...outcomes: (FetchResponse | Error)[]) {
    const calledAt: number[] = []
    const fetch = vi.fn<Fetch>(async () => {
        calledAt.push(Date.now())
        const outcome = outcomes.shift()
        if (outcome === undefined) throw new Error('No outcome left')
        if (outcome instanceof Error) throw outcome
        return outcome
    })
    return { fetch, calledAt }
}

const TASKS_URL = 'https://example.com/tasks'

beforeEach(() => {
    vi.useFakeTimers({ now: 0 })
    // The low end of the jitter, so the delays are exact: half of 100ms, 400ms, 1.6s and 2s.
    vi.spyOn(Math, 'random').mockReturnValue(0)
})

afterEach(() => {
    vi.useRealTimers()
})

/** Runs a request to the end, letting every delay elapse. */
async function settle<T>(promise: Promise<T>): Promise<T> {
    const outcome = promise.then(
        (value) => ({ value }),
        (error: unknown) => ({ error }),
    )
    await vi.runAllTimersAsync()
    const result = await outcome
    if ('error' in result) throw result.error
    return result.value
}

describe('withRetry on a network failure', () => {
    it('sends a GET again and returns the response that arrives', async () => {
        const ok = response(200)
        const { fetch } = scriptedFetch(connectionReset(), ok)

        const result = await settle(withRetry(fetch)(TASKS_URL))

        expect(result).toBe(ok)
        expect(fetch).toHaveBeenCalledTimes(2)
    })

    it('waits 50ms, 200ms, 800ms between attempts at the low end of the jitter', async () => {
        const { fetch, calledAt } = scriptedFetch(
            connectionReset(),
            connectionReset(),
            connectionReset(),
            response(200),
        )

        await settle(withRetry(fetch)(TASKS_URL))

        expect(calledAt).toEqual([0, 50, 250, 1050])
    })

    it('waits 100ms, 400ms, 1.6s, then 2s at most, at the high end of the jitter', async () => {
        vi.spyOn(Math, 'random').mockReturnValue(1)
        const { fetch, calledAt } = scriptedFetch(
            connectionReset(),
            connectionReset(),
            connectionReset(),
            connectionReset(),
            connectionReset(),
            response(200),
        )

        await settle(withRetry(fetch, { retries: 5 })(TASKS_URL))

        expect(calledAt).toEqual([0, 100, 500, 2100, 4100, 6100])
    })

    it('rejects with a NetworkError after the last attempt, keeping the last error as the cause', async () => {
        const lastError = connectionReset()
        const { fetch } = scriptedFetch(
            connectionReset(),
            connectionReset(),
            connectionReset(),
            lastError,
        )

        const error = await settle(withRetry(fetch)(TASKS_URL)).catch((caught: unknown) => caught)

        expect(error).toBeInstanceOf(NetworkError)
        expect(error).toMatchObject({
            message: 'fetch failed (ECONNRESET: read ECONNRESET) after 4 attempts',
            attempts: 4,
            timedOut: false,
            cause: lastError,
        })
        expect(fetch).toHaveBeenCalledTimes(4)
    })

    it('uses the retries option', async () => {
        const { fetch } = scriptedFetch(connectionReset(), connectionReset())

        const error = await settle(withRetry(fetch, { retries: 1 })(TASKS_URL)).catch(
            (caught: unknown) => caught,
        )

        expect(error).toMatchObject({ attempts: 2 })
        expect(fetch).toHaveBeenCalledTimes(2)
    })

    it('uses the delay option', async () => {
        const { fetch, calledAt } = scriptedFetch(
            connectionReset(),
            connectionReset(),
            response(200),
        )

        await settle(withRetry(fetch, { delay: (retry) => retry * 1000 })(TASKS_URL))

        expect(calledAt).toEqual([0, 1000, 3000])
    })

    it('retries a timeout, and says when the last attempt timed out', async () => {
        const { fetch } = scriptedFetch(new TimeoutError(30_000), new TimeoutError(30_000))

        const error = await settle(withRetry(fetch, { retries: 1 })(TASKS_URL)).catch(
            (caught: unknown) => caught,
        )

        expect(error).toMatchObject({
            name: 'NetworkError',
            message: 'Request timed out after 30000ms after 2 attempts',
            attempts: 2,
            timedOut: true,
        })
    })

    it.each(['UND_ERR_SOCKET', 'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EPIPE', 'ETIMEDOUT'])(
        'retries an error with the code %s in its cause chain',
        async (code) => {
            const failure = new Error('request failed', {
                cause: new Error('wrapped', {
                    cause: Object.assign(new Error('socket'), { code }),
                }),
            })
            const { fetch } = scriptedFetch(failure, response(200))

            await settle(withRetry(fetch)(TASKS_URL))

            expect(fetch).toHaveBeenCalledTimes(2)
        },
    )

    it('retries an error carrying the code itself, as a custom fetch may reject', async () => {
        const failure = Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' })
        const { fetch } = scriptedFetch(failure, response(200))

        await settle(withRetry(fetch)(TASKS_URL))

        expect(fetch).toHaveBeenCalledTimes(2)
    })

    it('reports the first error of an aggregate in the message', async () => {
        const failure = new TypeError('fetch failed', {
            cause: new AggregateError(
                [
                    Object.assign(new Error('connect ECONNREFUSED ::1:443'), {
                        code: 'ECONNREFUSED',
                    }),
                    Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:443'), {
                        code: 'ECONNREFUSED',
                    }),
                ],
                'all addresses failed',
            ),
        })
        const { fetch } = scriptedFetch(failure)

        const error = await settle(withRetry(fetch, { retries: 0 })(TASKS_URL)).catch(
            (caught: unknown) => caught,
        )

        expect(error).toMatchObject({
            message:
                'fetch failed (all addresses failed <- ECONNREFUSED: connect ECONNREFUSED ::1:443)',
        })
    })

    it('finds a connection code however deep in the cause chain, reporting only the first three causes', async () => {
        const failure = new Error('request failed', {
            cause: new Error('one', {
                cause: new Error('two', {
                    cause: new Error('three', {
                        cause: Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }),
                    }),
                }),
            }),
        })
        const { fetch } = scriptedFetch(failure, failure)

        const error = await settle(withRetry(fetch, { retries: 1 })(TASKS_URL)).catch(
            (caught: unknown) => caught,
        )

        expect(fetch).toHaveBeenCalledTimes(2)
        expect(error).toMatchObject({
            name: 'NetworkError',
            message: 'request failed (one <- two <- three) after 2 attempts',
        })
    })

    it.each([
        'Failed to fetch',
        'Load failed',
        'NetworkError when attempting to fetch resource.',
        'Network request failed',
    ])('retries the browser failure "%s"', async (message) => {
        const { fetch } = scriptedFetch(new TypeError(message), response(200))

        await settle(withRetry(fetch)(TASKS_URL))

        expect(fetch).toHaveBeenCalledTimes(2)
    })

    it.each([
        'Failed to parse URL from not a url',
        'Request with GET/HEAD method cannot have body.',
    ])(
        'does not retry the request error "%s", which fails the same way every time',
        async (message) => {
            const failure = new TypeError(message)
            const { fetch } = scriptedFetch(failure, response(200))

            await expect(settle(withRetry(fetch)(TASKS_URL))).rejects.toBe(failure)
            expect(fetch).toHaveBeenCalledTimes(1)
        },
    )

    it('rethrows an error that is not a network failure unchanged, without retrying', async () => {
        const failure = new Error('Unexpected response')
        const { fetch } = scriptedFetch(failure, response(200))

        await expect(settle(withRetry(fetch)(TASKS_URL))).rejects.toBe(failure)
        expect(fetch).toHaveBeenCalledTimes(1)
    })
})

describe('withRetry on writes', () => {
    it.each(['POST', 'PUT', 'PATCH'])(
        'does not retry a %s without an idempotency key, but still reports a NetworkError',
        async (method) => {
            const { fetch } = scriptedFetch(connectionReset(), response(200))

            const error = await settle(withRetry(fetch)(TASKS_URL, { method, body: '{}' })).catch(
                (caught: unknown) => caught,
            )

            expect(error).toBeInstanceOf(NetworkError)
            expect(error).toMatchObject({
                message: 'fetch failed (ECONNRESET: read ECONNRESET)',
                attempts: 1,
            })
            expect(fetch).toHaveBeenCalledTimes(1)
        },
    )

    it.each<FetchInit['headers']>([
        { 'X-Request-Id': 'request-1' },
        { 'x-request-id': 'request-1' },
        new Headers({ 'X-Request-Id': 'request-1' }),
        [['X-Request-Id', 'request-1']],
    ])('retries a POST carrying an idempotency key (%j)', async (headers) => {
        const { fetch } = scriptedFetch(connectionReset(), response(201))

        const result = await settle(
            withRetry(fetch)(TASKS_URL, { method: 'POST', headers, body: '{}' }),
        )

        expect(result.status).toBe(201)
        expect(fetch).toHaveBeenCalledTimes(2)
    })

    it('treats a body without a method as a write', async () => {
        const { fetch } = scriptedFetch(connectionReset(), response(201))

        const error = await settle(withRetry(fetch)(TASKS_URL, { body: '{}' })).catch(
            (caught: unknown) => caught,
        )

        expect(error).toMatchObject({ name: 'NetworkError', attempts: 1 })
        expect(fetch).toHaveBeenCalledTimes(1)
    })

    it('does not retry a POST whose idempotency key is empty', async () => {
        const { fetch } = scriptedFetch(connectionReset(), response(201))

        await settle(
            withRetry(fetch)(TASKS_URL, { method: 'POST', headers: { 'X-Request-Id': ' ' } }),
        ).catch(() => undefined)

        expect(fetch).toHaveBeenCalledTimes(1)
    })

    it('does not retry a no-cors POST, as the browser drops its idempotency key', async () => {
        const { fetch } = scriptedFetch(connectionReset(), response(201))

        await settle(
            withRetry(fetch)(TASKS_URL, {
                method: 'POST',
                mode: 'no-cors',
                headers: { 'X-Request-Id': 'request-1' },
            }),
        ).catch(() => undefined)

        expect(fetch).toHaveBeenCalledTimes(1)
    })

    it('reads the idempotency key from the idempotencyHeader option', async () => {
        const { fetch } = scriptedFetch(connectionReset(), response(201))

        await settle(
            withRetry(fetch, { idempotencyHeader: 'Idempotency-Key' })(TASKS_URL, {
                method: 'post',
                headers: { 'Idempotency-Key': 'key-1' },
            }),
        )

        expect(fetch).toHaveBeenCalledTimes(2)
    })

    it('retries a DELETE without one', async () => {
        const { fetch } = scriptedFetch(connectionReset(), response(204))

        await settle(withRetry(fetch)(TASKS_URL, { method: 'DELETE' }))

        expect(fetch).toHaveBeenCalledTimes(2)
    })

    it.each([
        ['a ReadableStream', () => new ReadableStream()],
        [
            'an async iterable',
            () =>
                (async function* () {
                    yield new Uint8Array([1])
                })(),
        ],
    ])('never retries a body streamed from %s', async (_label, makeBody) => {
        const { fetch } = scriptedFetch(connectionReset(), response(201))

        const error = await settle(
            withRetry(fetch)(TASKS_URL, {
                method: 'POST',
                headers: { 'X-Request-Id': 'request-1' },
                body: makeBody() as FetchInit['body'],
            }),
        ).catch((caught: unknown) => caught)

        expect(error).toMatchObject({ name: 'NetworkError', attempts: 1 })
        expect(fetch).toHaveBeenCalledTimes(1)
    })
})

describe('withRetry when the caller aborts', () => {
    it("rejects with the caller's reason, without retrying, even when it looks like a timeout", async () => {
        // As from the caller's own AbortSignal.timeout(), which would otherwise read as a timeout to retry.
        const controller = new AbortController()
        const reason = new DOMException('The operation timed out.', 'TimeoutError')
        const fetch = vi.fn<Fetch>(async () => {
            controller.abort(reason)
            throw reason
        })

        await expect(
            settle(withRetry(fetch)(TASKS_URL, { signal: controller.signal })),
        ).rejects.toBe(reason)
        expect(fetch).toHaveBeenCalledTimes(1)
    })

    it("rejects with the caller's reason when the fetch rejects with its own abort error", async () => {
        const controller = new AbortController()
        const reason = new Error('Cancelled by the user')
        const fetch = vi.fn<Fetch>(async () => {
            controller.abort(reason)
            throw new DOMException('This operation was aborted', 'AbortError')
        })

        await expect(
            settle(withRetry(fetch)(TASKS_URL, { signal: controller.signal })),
        ).rejects.toBe(reason)
    })

    it("does not turn the caller's reason into a NetworkError on the last attempt", async () => {
        const controller = new AbortController()
        const reason = new DOMException('The operation timed out.', 'TimeoutError')
        const fetch = vi.fn<Fetch>(async () => {
            controller.abort(reason)
            throw reason
        })

        await expect(
            settle(withRetry(fetch, { retries: 0 })(TASKS_URL, { signal: controller.signal })),
        ).rejects.toBe(reason)
    })

    it("stops during the delay, rejecting with the caller's reason", async () => {
        const controller = new AbortController()
        const reason = new Error('Cancelled by the user')
        const { fetch } = scriptedFetch(connectionReset(), response(200))
        const request = withRetry(fetch)(TASKS_URL, { signal: controller.signal })
        const outcome = expect(request).rejects.toBe(reason)

        await vi.advanceTimersByTimeAsync(10)
        controller.abort(reason)
        await vi.runAllTimersAsync()

        await outcome
        expect(fetch).toHaveBeenCalledTimes(1)
    })
})

describe('withRetry on a status', () => {
    it('returns an error status as it arrives by default', async () => {
        const unavailable = response(503)
        const { fetch } = scriptedFetch(unavailable, response(200))

        expect(await settle(withRetry(fetch)(TASKS_URL))).toBe(unavailable)
        expect(fetch).toHaveBeenCalledTimes(1)
    })

    it.each([429, 502, 503, 504])('retries %i with retryOnStatus: true', async (status) => {
        const { fetch, calledAt } = scriptedFetch(response(status), response(200))

        const result = await settle(withRetry(fetch, { retryOnStatus: true })(TASKS_URL))

        expect(result.status).toBe(200)
        expect(calledAt).toEqual([0, 50])
    })

    it('returns other statuses with retryOnStatus: true', async () => {
        const { fetch } = scriptedFetch(response(500), response(200))

        expect((await settle(withRetry(fetch, { retryOnStatus: true })(TASKS_URL))).status).toBe(
            500,
        )
        expect(fetch).toHaveBeenCalledTimes(1)
    })

    it('retries the statuses listed in retryOnStatus', async () => {
        const { fetch } = scriptedFetch(response(500), response(200))

        expect((await settle(withRetry(fetch, { retryOnStatus: [500] })(TASKS_URL))).status).toBe(
            200,
        )
    })

    it('waits as long as Retry-After asks', async () => {
        const { fetch, calledAt } = scriptedFetch(
            response(429, { 'Retry-After': '2' }),
            response(200),
        )

        await settle(withRetry(fetch, { retryOnStatus: true })(TASKS_URL))

        expect(calledAt).toEqual([0, 2000])
    })

    it('waits until the HTTP date in Retry-After', async () => {
        vi.setSystemTime(new Date('2026-01-01T12:00:00Z'))
        const { fetch, calledAt } = scriptedFetch(
            response(503, { 'Retry-After': 'Thu, 01 Jan 2026 12:00:05 GMT' }),
            response(200),
        )

        await settle(withRetry(fetch, { retryOnStatus: true })(TASKS_URL))

        expect(calledAt.map((time) => time - calledAt[0])).toEqual([0, 5000])
    })

    it('returns the response when Retry-After asks for longer than maxRetryAfterMs', async () => {
        const limited = response(429, { 'Retry-After': '61' })
        const { fetch } = scriptedFetch(limited, response(200))

        expect(await settle(withRetry(fetch, { retryOnStatus: true })(TASKS_URL))).toBe(limited)
        expect(fetch).toHaveBeenCalledTimes(1)
    })

    it('uses the maxRetryAfterMs option', async () => {
        const limited = response(429, { 'Retry-After': '6' })
        const { fetch } = scriptedFetch(limited, response(200))

        expect(
            await settle(
                withRetry(fetch, { retryOnStatus: true, maxRetryAfterMs: 5000 })(TASKS_URL),
            ),
        ).toBe(limited)
    })

    it('returns the last response when every attempt gets a retryable status', async () => {
        const last = response(503)
        const { fetch } = scriptedFetch(response(503), response(503), response(503), last)

        expect(await settle(withRetry(fetch, { retryOnStatus: true })(TASKS_URL))).toBe(last)
        expect(fetch).toHaveBeenCalledTimes(4)
    })

    it('does not retry a write without an idempotency key on a status either', async () => {
        const limited = response(503)
        const { fetch } = scriptedFetch(limited, response(201))

        expect(
            await settle(withRetry(fetch, { retryOnStatus: true })(TASKS_URL, { method: 'POST' })),
        ).toBe(limited)
    })

    it.each([
        ['a body stream', true],
        ['no body stream, as from a custom fetch', false],
    ])(
        'releases the timeout of each attempt it retries, for a response with %s',
        async (_label, streamed) => {
            const withBody = (status: number) => ({
                ...response(status),
                body: streamed ? new ReadableStream<Uint8Array>() : null,
            })
            const { fetch } = scriptedFetch(withBody(503), withBody(200))

            const request = withRetry(withTimeout(fetch, 30_000), { retryOnStatus: true })(
                TASKS_URL,
            )
            // Past the 50ms backoff only, well short of either attempt's timeout.
            await vi.advanceTimersByTimeAsync(50)
            const result = await request
            await result.text()

            expect(vi.getTimerCount()).toBe(0)
        },
    )

    it('cancels the body of a response it retries', async () => {
        const first = response(503)
        const cancel = vi.spyOn(first.body as ReadableStream, 'cancel')
        const { fetch } = scriptedFetch(first, response(200))

        await settle(withRetry(fetch, { retryOnStatus: true })(TASKS_URL))

        expect(cancel).toHaveBeenCalledTimes(1)
    })
})

describe('isNetworkError', () => {
    it('recognises a NetworkError', () => {
        expect(isNetworkError(new NetworkError('fetch failed'))).toBe(true)
    })

    it("recognises one an SDK wrapped in its own error, as the wrapper's cause", () => {
        const wrapped = new ApiRequestError('fetch failed', {
            cause: new NetworkError('fetch failed'),
        })

        expect(isNetworkError(wrapped)).toBe(true)
    })

    it.each([
        ['an error status', new ApiRequestError('Not found', { httpStatusCode: 404 })],
        ['a plain error', new Error('fetch failed')],
        ['a non-error', 'fetch failed'],
        ['undefined', undefined],
    ])('is false for %s', (_label, error) => {
        expect(isNetworkError(error)).toBe(false)
    })

    it('stops on a cause cycle', () => {
        const first = new Error('first')
        const second = new Error('second', { cause: first })
        Object.assign(first, { cause: second })

        expect(isNetworkError(first)).toBe(false)
    })
})
