import { http, HttpResponse } from 'msw'
import { setupServer, type SetupServer } from 'msw/node'
import { afterAll, afterEach, beforeAll } from 'vitest'
import { readResponseBody } from '../fetch.js'
import type { HttpMethod } from '../request-id.js'
import { routeDefaultFetchToGlobal } from '../transport.js'
import { joinUrl } from '../url.js'

export type ApiMockOptions = {
    /** The base URL an `endpoint` path is joined to. */
    baseUrl: string
}

export type MockApiResponseOptions = {
    /** Defaults to `GET`. */
    method?: HttpMethod
    /**
     * A full URL, or a path joined to the mock's `baseUrl`. msw's path
     * parameters (`:id`) and wildcards (`*`) work in either.
     */
    endpoint: string
    /** Defaults to 200. */
    status?: number
    /** The JSON response body. Without it, the body is empty. */
    data?: unknown
    headers?: Record<string, string>
}

export type MockApiErrorOptions = MockApiResponseOptions & { status: number }

/**
 * A request that reached an endpoint mocked with `mockApiResponse` or
 * `mockApiError`, or that a handler passed to `captureRequest`.
 */
export type CapturedRequest = {
    method: string
    url: string
    /** Header names are lowercase. */
    headers: Record<string, string>
    /** A JSON body parsed, any other body as text, and `undefined` when there is none. */
    body: unknown
}

export type ApiMock = {
    /** The msw server, for handlers the helpers don't cover (`server.use(...)`). */
    server: SetupServer
    /** Answers requests to `endpoint` until the end of the current test. */
    mockApiResponse(options: MockApiResponseOptions): void
    /** `mockApiResponse` with a required error `status`. */
    mockApiError(options: MockApiErrorOptions): void
    /**
     * Records a request a handler of your own received, for `getLastRequest`
     * and `getAllRequests`. Call it before the handler reads the body, which it
     * reads from a copy, and await it before responding.
     */
    captureRequest(request: Request): Promise<CapturedRequest>
    /** The latest captured request. Throws when there is none. */
    getLastRequest(): CapturedRequest
    /** Every request captured in the current test, oldest first. */
    getAllRequests(): CapturedRequest[]
}

// msw 3 renamed `onUnhandledRequest` to `onUnhandledFrame`. Each major ignores
// the other's option, so setting both makes an unmocked request fail on either.
const LISTEN_OPTIONS = { onUnhandledFrame: 'error', onUnhandledRequest: 'error' } as const

const HANDLERS = {
    GET: http.get,
    POST: http.post,
    PUT: http.put,
    PATCH: http.patch,
    DELETE: http.delete,
} as const

/**
 * Starts an msw server for the current test file, with vitest hooks that:
 *
 * - before the first test, route the core's default fetch to the global
 *   `fetch`, where msw sees it, and start the server;
 * - after each test, remove the handlers it added and forget the captured
 *   requests;
 * - after the last test, stop the server and undo the routing.
 *
 * A request no handler matches fails. Call it once, at the top level of a test
 * file or in a vitest setup file.
 */
export function setupApiMock(options: ApiMockOptions): ApiMock {
    const server = setupServer()
    const requests: CapturedRequest[] = []
    let undoRouting: (() => void) | undefined

    beforeAll(() => {
        undoRouting = routeDefaultFetchToGlobal()
        server.listen(LISTEN_OPTIONS)
    })
    afterEach(() => {
        server.resetHandlers()
        requests.length = 0
    })
    afterAll(() => {
        server.close()
        undoRouting?.()
    })

    async function captureRequest(request: Request): Promise<CapturedRequest> {
        const captured = await readRequest(request)
        requests.push(captured)
        return captured
    }

    function mockApiResponse({
        method = 'GET',
        endpoint,
        status = 200,
        data,
        headers,
    }: MockApiResponseOptions): void {
        const url = /^https?:\/\//i.test(endpoint) ? endpoint : joinUrl(options.baseUrl, endpoint)
        server.use(
            HANDLERS[method](url, async ({ request }) => {
                await captureRequest(request)
                return data === undefined
                    ? new HttpResponse(null, { status, headers })
                    : HttpResponse.json(data, { status, headers })
            }),
        )
    }

    return {
        server,
        mockApiResponse,
        mockApiError: mockApiResponse,
        captureRequest,
        getLastRequest() {
            const last = requests[requests.length - 1]
            if (!last) throw new Error('No request was captured in this test')
            return last
        },
        getAllRequests: () => [...requests],
    }
}

async function readRequest(request: Request): Promise<CapturedRequest> {
    if (request.bodyUsed) {
        throw new Error('captureRequest needs the request before its body is read: call it first')
    }
    const headers: Record<string, string> = {}
    request.headers.forEach((value, name) => {
        headers[name] = value
    })
    return {
        method: request.method,
        url: request.url,
        headers,
        body: await readResponseBody(request.clone()),
    }
}
