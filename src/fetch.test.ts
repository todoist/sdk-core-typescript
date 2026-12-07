import {
    type CustomFetch,
    type CustomFetchResponse,
    fromCustomFetch,
    readResponseBody,
} from './fetch.js'

function customResponse(overrides: Partial<CustomFetchResponse> = {}): CustomFetchResponse {
    return {
        ok: true,
        status: 200,
        statusText: 'OK',
        headers: { 'Content-Type': 'application/json', 'X-Request-Id': 'request-1' },
        text: async () => '{"id":"1"}',
        json: async () => ({ id: '1' }),
        arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer,
        ...overrides,
    }
}

describe('fromCustomFetch', () => {
    it('passes the URL and every request option on unchanged', async () => {
        const customFetch = vi.fn<CustomFetch>(async () => customResponse())
        const signal = new AbortController().signal

        await fromCustomFetch(customFetch)('https://example.com/tasks', {
            method: 'POST',
            headers: { Authorization: 'Bearer token-1' },
            body: '{"content":"Buy milk"}',
            signal,
            timeout: 5000,
        })

        expect(customFetch).toHaveBeenCalledWith('https://example.com/tasks', {
            method: 'POST',
            headers: { Authorization: 'Bearer token-1' },
            body: '{"content":"Buy milk"}',
            signal,
            timeout: 5000,
        })
    })

    it('returns the status and headers, with the headers readable in any case', async () => {
        const response = await fromCustomFetch(async () =>
            customResponse({ ok: false, status: 404, statusText: 'Not Found' }),
        )('https://example.com/tasks/1')

        expect(response.ok).toBe(false)
        expect(response.status).toBe(404)
        expect(response.statusText).toBe('Not Found')
        expect(response.headers.get('x-request-id')).toBe('request-1')
        expect(response.headers.get('content-type')).toBe('application/json')
        expect(response.body).toBeNull()
    })

    it('reads the body through text(), json() and arrayBuffer()', async () => {
        const response = await fromCustomFetch(async () => customResponse())(
            'https://example.com/tasks/1',
        )

        expect(await response.text()).toBe('{"id":"1"}')
        expect(await response.json()).toEqual({ id: '1' })
        expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]))
    })

    it('rejects reading a binary body when the custom response has no arrayBuffer()', async () => {
        const response = await fromCustomFetch(async () =>
            customResponse({ arrayBuffer: undefined }),
        )('https://example.com/backups/1')

        await expect(response.arrayBuffer()).rejects.toThrow(
            new TypeError(
                'The custom fetch response has no arrayBuffer(), so a binary body cannot be read',
            ),
        )
    })
})

describe('readResponseBody', () => {
    it.each([
        ['', undefined],
        ['{"id":"1"}', { id: '1' }],
        ['[1,2]', [1, 2]],
        ['null', null],
        ['Bad Gateway', 'Bad Gateway'],
        ['{"truncated":', '{"truncated":'],
    ])('reads %j as %j', async (text, expected) => {
        expect(await readResponseBody({ text: async () => text })).toEqual(expected)
    })
})
