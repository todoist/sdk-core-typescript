import type { Fetch, FetchInit, FetchResponse } from './fetch.js'
import { TimeoutError, withTimeout } from './timeout.js'

function jsonResponse(body: unknown): FetchResponse {
    const text = JSON.stringify(body)
    return {
        ok: true,
        status: 200,
        statusText: 'OK',
        headers: new Headers({ 'content-type': 'application/json' }),
        body: null,
        text: async () => text,
        json: async () => JSON.parse(text),
        arrayBuffer: async () => new TextEncoder().encode(text).buffer,
    }
}

/** A fetch that only settles when its signal aborts, as a real fetch does on a stalled server. */
const stalledFetch: Fetch = (_url, init) =>
    new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true })
    })

/** A fetch that ignores its signal and never settles, like a host client that can't abort. */
const unabortableFetch: Fetch = () => new Promise(() => {})

describe('withTimeout', () => {
    beforeEach(() => {
        vi.useFakeTimers()
    })

    afterEach(() => {
        vi.useRealTimers()
    })

    it('rejects with a TimeoutError after the default timeout', async () => {
        const request = withTimeout(stalledFetch, 30_000)('https://example.com/tasks')
        const outcome = expect(request).rejects.toThrow(new TimeoutError(30_000))

        await vi.advanceTimersByTimeAsync(29_999)
        await vi.advanceTimersByTimeAsync(1)

        await outcome
        await expect(request).rejects.toMatchObject({ name: 'TimeoutError', timeoutMs: 30_000 })
    })

    it('does not time out before the timeout', async () => {
        let settled = false
        void withTimeout(
            stalledFetch,
            30_000,
        )('https://example.com/tasks').catch(() => {
            settled = true
        })

        await vi.advanceTimersByTimeAsync(29_999)

        expect(settled).toBe(false)
        await vi.advanceTimersByTimeAsync(1)
        expect(settled).toBe(true)
    })

    it("uses the request's own timeout over the default", async () => {
        const request = withTimeout(stalledFetch, 30_000)('https://example.com/tasks', {
            timeout: 5000,
        })
        const outcome = expect(request).rejects.toThrow(new TimeoutError(5000))

        await vi.advanceTimersByTimeAsync(5000)

        await outcome
    })

    it('times out a fetch that ignores its signal', async () => {
        const request = withTimeout(unabortableFetch, 1000)('https://example.com/tasks')
        const outcome = expect(request).rejects.toThrow(new TimeoutError(1000))

        await vi.advanceTimersByTimeAsync(1000)

        await outcome
    })

    it('passes the timeout and its own signal to the fetch, keeping the other options', async () => {
        const fetch = vi.fn<Fetch>(async () => jsonResponse({ id: '1' }))

        await withTimeout(fetch, 30_000)('https://example.com/tasks', {
            method: 'POST',
            body: '{}',
        })

        const [url, init] = fetch.mock.calls[0] as [string, FetchInit]
        expect(url).toBe('https://example.com/tasks')
        expect(init).toMatchObject({ method: 'POST', body: '{}', timeout: 30_000 })
        expect(init.signal).toBeInstanceOf(AbortSignal)
    })

    it('passes the request through untouched when there is no timeout', async () => {
        const fetch = vi.fn<Fetch>(async () => jsonResponse({ id: '1' }))
        const init = { method: 'GET' }

        await withTimeout(fetch)('https://example.com/tasks', init)

        expect(fetch).toHaveBeenCalledWith('https://example.com/tasks', init)
    })

    it('treats a timeout of 0 as none', async () => {
        const fetch = vi.fn<Fetch>(async () => jsonResponse({ id: '1' }))

        await withTimeout(fetch, 30_000)('https://example.com/tasks', { timeout: 0 })

        expect(fetch).toHaveBeenCalledWith('https://example.com/tasks', { timeout: 0 })
    })

    it("rejects with the caller's reason when the caller aborts", async () => {
        const controller = new AbortController()
        const request = withTimeout(stalledFetch, 30_000)('https://example.com/tasks', {
            signal: controller.signal,
        })
        const reason = new Error('Cancelled by the user')

        controller.abort(reason)

        await expect(request).rejects.toBe(reason)
    })

    it('sends nothing when the caller aborted before the request', async () => {
        const fetch = vi.fn(stalledFetch)
        const controller = new AbortController()
        const reason = new Error('Cancelled by the user')
        controller.abort(reason)

        await expect(
            withTimeout(fetch, 30_000)('https://example.com/tasks', { signal: controller.signal }),
        ).rejects.toBe(reason)
        expect(fetch).not.toHaveBeenCalled()
    })

    describe('with a streamed body', () => {
        function streamingFetch(stream: ReadableStream<Uint8Array>): Fetch {
            return async () => ({ ...jsonResponse({}), body: stream })
        }

        function streamOf(...chunks: string[]): ReadableStream<Uint8Array> {
            return new ReadableStream({
                start(controller) {
                    for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk))
                    controller.close()
                },
            })
        }

        it('passes the chunks through and clears the timer at the end of the stream', async () => {
            const response = await withTimeout(
                streamingFetch(streamOf('one', 'two')),
                30_000,
            )('https://example.com/stream')
            const chunks: string[] = []
            const reader = (response.body as ReadableStream<Uint8Array>).getReader()
            for (;;) {
                const { done, value } = await reader.read()
                if (done) break
                chunks.push(new TextDecoder().decode(value))
            }

            expect(chunks).toEqual(['one', 'two'])
            expect(vi.getTimerCount()).toBe(0)
        })

        it('clears the timer when the stream is cancelled', async () => {
            const response = await withTimeout(
                streamingFetch(streamOf('one')),
                30_000,
            )('https://example.com/stream')

            await response.body?.cancel()

            expect(vi.getTimerCount()).toBe(0)
        })

        it('clears the timer when the stream fails', async () => {
            const failing = new ReadableStream<Uint8Array>({
                pull(controller) {
                    controller.error(new TypeError('terminated'))
                },
            })
            const response = await withTimeout(
                streamingFetch(failing),
                30_000,
            )('https://example.com/stream')

            await expect(
                (response.body as ReadableStream<Uint8Array>).getReader().read(),
            ).rejects.toThrow(new TypeError('terminated'))
            expect(vi.getTimerCount()).toBe(0)
        })

        it('leaves the body unlocked for text() when the stream is never read', async () => {
            const response = await withTimeout(
                async () => ({ ...jsonResponse({ id: '1' }), body: streamOf('{"id":"1"}') }),
                30_000,
            )('https://example.com/tasks/1')

            expect(await response.json()).toEqual({ id: '1' })
        })
    })

    it('covers reading the body', async () => {
        const fetch: Fetch = async (_url, init) => ({
            ...jsonResponse({}),
            text: () =>
                new Promise<string>((_resolve, reject) => {
                    init?.signal?.addEventListener('abort', () => reject(init.signal?.reason))
                }),
        })
        const response = await withTimeout(fetch, 1000)('https://example.com/tasks')
        const reading = expect(response.text()).rejects.toThrow(new TimeoutError(1000))

        await vi.advanceTimersByTimeAsync(1000)

        await reading
    })

    it('returns the response and its body', async () => {
        const response = await withTimeout(
            async () => jsonResponse({ id: '1' }),
            30_000,
        )('https://example.com/tasks/1')

        expect(response.status).toBe(200)
        expect(response.headers.get('content-type')).toBe('application/json')
        expect(await response.json()).toEqual({ id: '1' })
    })

    it('clears the timer once the body is read', async () => {
        const response = await withTimeout(
            async () => jsonResponse({ id: '1' }),
            30_000,
        )('https://example.com/tasks/1')

        await response.text()

        expect(vi.getTimerCount()).toBe(0)
    })

    it('clears the timer when the request fails', async () => {
        const failure = new TypeError('fetch failed')

        await expect(
            withTimeout(async () => Promise.reject(failure), 30_000)('https://example.com/tasks'),
        ).rejects.toBe(failure)

        expect(vi.getTimerCount()).toBe(0)
    })
})
