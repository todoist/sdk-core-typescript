import { createApiClient } from './client.js'
import { ApiRequestError, NetworkError } from './errors.js'
import {
    fromObsidianRequestUrl,
    type ObsidianRequestUrlParam,
    type ObsidianRequestUrlResponse,
} from './obsidian.js'
import { isNetworkError } from './retry.js'

function obsidianResponse(
    status: number,
    text: string,
    headers: Record<string, string> = {},
): ObsidianRequestUrlResponse {
    const bytes = new TextEncoder().encode(text)
    return {
        status,
        headers,
        text,
        arrayBuffer: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
        // Obsidian parses the body when `json` is read, and throws when it isn't JSON.
        get json(): unknown {
            return JSON.parse(text)
        },
    }
}

function stubRequestUrl(response: ObsidianRequestUrlResponse) {
    return vi.fn(async (_request: ObsidianRequestUrlParam) => response)
}

describe('fromObsidianRequestUrl', () => {
    it('sends the request through requestUrl, without letting it throw on an error status', async () => {
        const requestUrl = stubRequestUrl(obsidianResponse(200, '{"id":"1"}'))

        await fromObsidianRequestUrl(requestUrl)('https://api.example.com/tasks', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Request-Id': 'abc' },
            body: '{"content":"Buy milk"}',
        })

        expect(requestUrl).toHaveBeenCalledWith({
            url: 'https://api.example.com/tasks',
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-request-id': 'abc' },
            body: '{"content":"Buy milk"}',
            contentType: undefined,
            throw: false,
        })
    })

    it('sends a GET with no body when the request has neither', async () => {
        const requestUrl = stubRequestUrl(obsidianResponse(200, ''))

        await fromObsidianRequestUrl(requestUrl)('https://api.example.com/tasks')

        expect(requestUrl.mock.calls[0]?.[0]).toMatchObject({
            method: 'GET',
            headers: {},
            body: undefined,
        })
    })

    it('returns the status, headers and body as a fetch response', async () => {
        const requestUrl = stubRequestUrl(
            obsidianResponse(201, '{"id":"1"}', { 'X-Request-Id': 'abc' }),
        )

        const response = await fromObsidianRequestUrl(requestUrl)('https://api.example.com/tasks')

        expect([response.ok, response.status, response.statusText]).toEqual([true, 201, ''])
        expect(response.headers.get('x-request-id')).toBe('abc')
        expect(await response.json()).toEqual({ id: '1' })
        expect(await response.text()).toBe('{"id":"1"}')
        expect(new TextDecoder().decode(await response.arrayBuffer())).toBe('{"id":"1"}')
    })

    it('rejects json() for a body that is not JSON, rather than throwing', async () => {
        const requestUrl = stubRequestUrl(obsidianResponse(200, 'not json'))
        const response = await fromObsidianRequestUrl(requestUrl)('https://api.example.com/tasks')

        const reading = response.json()

        await expect(reading).rejects.toThrow(SyntaxError)
    })

    it('encodes a FormData body as multipart, with its boundary in the content type', async () => {
        const requestUrl = stubRequestUrl(obsidianResponse(200, '{}'))
        const form = new FormData()
        form.append('file_name', 'notes.txt')

        await fromObsidianRequestUrl(requestUrl)('https://api.example.com/uploads', {
            method: 'POST',
            body: form,
        })

        const sent = requestUrl.mock.calls[0]?.[0]
        const boundary = /^multipart\/form-data; boundary=(.+)$/.exec(sent?.contentType ?? '')?.[1]
        expect(boundary).toBeDefined()
        expect(sent?.body).toBeInstanceOf(ArrayBuffer)
        const text = new TextDecoder().decode(sent?.body as ArrayBuffer)
        expect(text).toContain(`--${boundary}`)
        expect(text).toContain('name="file_name"\r\n\r\nnotes.txt')
    })

    it('sends a string body as text/plain when the caller set no content type', async () => {
        const requestUrl = stubRequestUrl(obsidianResponse(200, '{}'))

        await fromObsidianRequestUrl(requestUrl)('https://api.example.com/notes', {
            method: 'POST',
            body: 'Buy milk',
        })

        expect(requestUrl.mock.calls[0]?.[0]).toMatchObject({
            body: 'Buy milk',
            contentType: 'text/plain;charset=UTF-8',
        })
    })

    it('rejects a failed requestUrl as fetch does, with the error as its cause', async () => {
        const failure = new Error('net::ERR_INTERNET_DISCONNECTED')
        const requestUrl = vi.fn(async () => Promise.reject(failure))

        const sending = fromObsidianRequestUrl(requestUrl)('https://api.example.com/tasks')

        await expect(sending).rejects.toThrow(new TypeError('fetch failed'))
        await expect(sending).rejects.toMatchObject({ cause: failure })
    })

    it('rejects with the reason, without sending, when the signal is already aborted', async () => {
        const requestUrl = stubRequestUrl(obsidianResponse(200, '{}'))
        const reason = new Error('Cancelled')

        const sending = fromObsidianRequestUrl(requestUrl)('https://api.example.com/tasks', {
            signal: AbortSignal.abort(reason),
        })

        await expect(sending).rejects.toBe(reason)
        expect(requestUrl).not.toHaveBeenCalled()
    })

    it("keeps the caller's content type for a binary body", async () => {
        const requestUrl = stubRequestUrl(obsidianResponse(200, '{}'))

        await fromObsidianRequestUrl(requestUrl)('https://api.example.com/uploads', {
            method: 'POST',
            headers: { 'Content-Type': 'image/png' },
            body: new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'application/x-other' }),
        })

        const sent = requestUrl.mock.calls[0]?.[0]
        expect(sent?.contentType).toBeUndefined()
        expect(sent?.headers).toEqual({ 'content-type': 'image/png' })
        expect([...new Uint8Array(sent?.body as ArrayBuffer)]).toEqual([137, 80, 78, 71])
    })

    describe('as the API client fetch', () => {
        it('rejects an error status with an ApiRequestError carrying the body', async () => {
            const requestUrl = stubRequestUrl(obsidianResponse(404, '{"error":"Task not found"}'))
            const client = createApiClient({
                baseUrl: 'https://api.example.com',
                fetch: fromObsidianRequestUrl(requestUrl),
            })

            const error = await client
                .request({ method: 'GET', path: 'tasks/1' })
                .catch((caught: unknown) => caught)

            expect(error).toBeInstanceOf(ApiRequestError)
            expect(error).toMatchObject({
                httpStatusCode: 404,
                responseData: { error: 'Task not found' },
            })
        })

        it('retries a failed requestUrl, then rejects with a NetworkError', async () => {
            const requestUrl = vi.fn(async () =>
                Promise.reject(new Error('net::ERR_INTERNET_DISCONNECTED')),
            )
            const client = createApiClient({
                baseUrl: 'https://api.example.com',
                fetch: fromObsidianRequestUrl(requestUrl),
                retry: { retries: 1, delay: () => 0 },
            })

            const error = await client
                .request({ method: 'GET', path: 'tasks' })
                .catch((caught: unknown) => caught)

            expect(requestUrl).toHaveBeenCalledTimes(2)
            expect(error).toBeInstanceOf(NetworkError)
            expect(isNetworkError(error)).toBe(true)
            expect((error as Error).message).toContain('net::ERR_INTERNET_DISCONNECTED')
        })

        it('rejects with the reason when the caller aborts, even with no timeout', async () => {
            const requestUrl = vi.fn(() => new Promise<ObsidianRequestUrlResponse>(() => {}))
            const client = createApiClient({
                baseUrl: 'https://api.example.com',
                fetch: fromObsidianRequestUrl(requestUrl),
                timeout: 0,
                retry: false,
            })
            const controller = new AbortController()
            const reason = new Error('Cancelled')

            const sending = client.request({
                method: 'GET',
                path: 'tasks',
                signal: controller.signal,
            })
            await vi.waitFor(() => expect(requestUrl).toHaveBeenCalled())
            controller.abort(reason)

            await expect(sending).rejects.toBe(reason)
        })

        it('gives up on a request requestUrl never answers, at the timeout', async () => {
            const requestUrl = vi.fn(() => new Promise<ObsidianRequestUrlResponse>(() => {}))
            const client = createApiClient({
                baseUrl: 'https://api.example.com',
                fetch: fromObsidianRequestUrl(requestUrl),
                timeout: 10,
                retry: false,
            })

            const error = await client
                .request({ method: 'GET', path: 'tasks' })
                .catch((caught: unknown) => caught)

            expect(error).toBeInstanceOf(NetworkError)
            expect(error).toMatchObject({ timedOut: true })
        })
    })
})
