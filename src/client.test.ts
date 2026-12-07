import { createApiClient, type ApiClientOptions } from './client.js'
import { ApiRequestError, ArgumentError, NetworkError, type ErrorFactory } from './errors.js'
import type { Fetch, FetchInit } from './fetch.js'
import { createMultipartBody, toFilePart } from './multipart.js'

type Call = { url: string; init: FetchInit }

/** A fetch that records each call and answers with the next of `answers`. */
function stubFetch(...answers: (Response | Error)[]) {
    const calls: Call[] = []
    const fetch = vi.fn<Fetch>(async (url, init = {}) => {
        calls.push({ url, init })
        const answer = answers.shift()
        if (answer === undefined) throw new Error('No answer left for the stub fetch')
        if (answer instanceof Error) throw answer
        return answer
    })
    return { fetch, calls }
}

class ExampleRequestError extends ApiRequestError {
    constructor(message: string, init?: ConstructorParameters<typeof ApiRequestError>[1]) {
        super(message, init)
        this.name = 'ExampleRequestError'
    }
}

const toExampleError: ErrorFactory = (error) =>
    new ExampleRequestError(error.message, {
        httpStatusCode: error.httpStatusCode,
        responseData: error.responseData,
        headers: error.headers,
        cause: error,
    })

function fetchFailed(): TypeError {
    return new TypeError('fetch failed', {
        cause: Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }),
    })
}

describe('createApiClient', () => {
    describe('a camelCase API', () => {
        function createClient(fetch: Fetch, options: Partial<ApiClientOptions> = {}) {
            return createApiClient({
                baseUrl: 'https://api.example.com/api/v1',
                token: 'secret',
                fetch,
                defaultHeaders: { Accept: 'application/json' },
                headers: { 'X-Client': 'example-cli' },
                createError: toExampleError,
                ...options,
            })
        }

        it('sends a GET with its query and headers, and returns the body as it came', async () => {
            const { fetch, calls } = stubFetch(Response.json({ workspaceId: 1, raw_field: 2 }))

            const data = await createClient(fetch).request({
                method: 'GET',
                path: '/workspaces',
                query: { ids: ['a', 'b'], includeArchived: false, cursor: undefined },
            })

            expect(data).toEqual({ workspaceId: 1, raw_field: 2 })
            expect(calls).toHaveLength(1)
            expect(calls[0].url).toBe(
                'https://api.example.com/api/v1/workspaces?ids=a&ids=b&includeArchived=false',
            )
            expect(calls[0].init.method).toBe('GET')
            expect(calls[0].init.body).toBeUndefined()
            expect(calls[0].init.headers).toEqual({
                Accept: 'application/json',
                'X-Client': 'example-cli',
                Authorization: 'Bearer secret',
            })
        })

        it('sends a body as JSON with its keys unchanged and no generated request id', async () => {
            const { fetch, calls } = stubFetch(Response.json({ id: 'w1' }, { status: 201 }))

            await createClient(fetch).request({
                method: 'POST',
                path: 'workspaces',
                body: { workspaceName: 'Home', snake_field: true },
            })

            expect(calls[0].init.body).toBe('{"workspaceName":"Home","snake_field":true}')
            expect(calls[0].init.headers).toEqual({
                Accept: 'application/json',
                'X-Client': 'example-cli',
                'Content-Type': 'application/json',
                Authorization: 'Bearer secret',
            })
        })

        it('rejects an error status with the SDK error, carrying the body and request id', async () => {
            const { fetch } = stubFetch(
                Response.json(
                    { error: 'Not found', error_code: 404 },
                    { status: 404, headers: { 'X-Request-Id': 'req-1' } },
                ),
            )

            const error = await createClient(fetch)
                .request({ method: 'GET', path: 'workspaces/1' })
                .catch((e: unknown) => e)

            expect(error).toBeInstanceOf(ExampleRequestError)
            expect(error).toMatchObject({
                name: 'ExampleRequestError',
                message: 'Request failed with status 404',
                httpStatusCode: 404,
                responseData: { error: 'Not found', error_code: 404 },
                requestId: 'req-1',
            })
            expect((error as Error).cause).toBeInstanceOf(ApiRequestError)
        })

        it('rejects a request that got no response with the SDK error, caused by a NetworkError', async () => {
            const { fetch, calls } = stubFetch(fetchFailed(), fetchFailed())

            const error = await createClient(fetch, { retry: { retries: 1, delay: () => 0 } })
                .request({ method: 'GET', path: 'workspaces' })
                .catch((e: unknown) => e)

            expect(calls).toHaveLength(2)
            expect(error).toBeInstanceOf(ExampleRequestError)
            expect((error as Error).message).toBe(
                'fetch failed (ECONNRESET: read ECONNRESET) after 2 attempts',
            )
            expect((error as Error).cause).toBeInstanceOf(NetworkError)
            expect((error as Error).cause).toMatchObject({ attempts: 2, timedOut: false })
        })
        it('keeps the status of an error response whose body cannot be read', async () => {
            const body = new ReadableStream<Uint8Array>({
                start: (controller) => controller.error(new TypeError('terminated')),
            })
            const { fetch } = stubFetch(new Response(body, { status: 502 }))

            const error = await createClient(fetch)
                .request({ method: 'GET', path: 'workspaces' })
                .catch((e: unknown) => e)

            expect(error).toMatchObject({
                name: 'ExampleRequestError',
                httpStatusCode: 502,
                responseData: undefined,
            })
        })
    })

    describe('a snake_case API', () => {
        function createClient(fetch: Fetch, options: Partial<ApiClientOptions> = {}) {
            return createApiClient({
                baseUrl: 'https://api.example.com/api/v1/',
                token: 'secret',
                fetch,
                keyCase: 'snake_case',
                arrayFormat: 'json',
                verbatimKeys: ['property_settings'],
                requestIds: { skip: [/\/sync$/] },
                createError: toExampleError,
                ...options,
            })
        }

        it('converts the query to snake_case and the response to camelCase', async () => {
            const { fetch, calls } = stubFetch(
                Response.json({
                    results: [{ project_id: 'p1', property_settings: { due_date: 1 } }],
                    next_cursor: null,
                }),
            )

            const data = await createClient(fetch).request({
                method: 'GET',
                path: 'tasks',
                query: { projectId: 'p1', taskIds: ['a', 'b'] },
            })

            expect(calls[0].url).toBe(
                'https://api.example.com/api/v1/tasks?project_id=p1&task_ids=%5B%22a%22%2C%22b%22%5D',
            )
            expect(calls[0].init.headers).toEqual({ Authorization: 'Bearer secret' })
            expect(data).toEqual({
                results: [{ projectId: 'p1', propertySettings: { due_date: 1 } }],
                nextCursor: null,
            })
        })

        it('converts the body to snake_case and generates a request id for a POST', async () => {
            const { fetch, calls } = stubFetch(Response.json({ id: 't1', due_date: null }))

            const data = await createClient(fetch).request({
                method: 'POST',
                path: 'tasks',
                body: {
                    content: 'Buy milk',
                    dueDatetime: new Date('2026-12-07T10:00:00Z'),
                    propertySettings: { dueDate: 1 },
                },
            })

            expect(data).toEqual({ id: 't1', dueDate: null })
            expect(calls[0].init.body).toBe(
                '{"content":"Buy milk","due_datetime":"2026-12-07T10:00:00.000Z","property_settings":{"dueDate":1}}',
            )
            expect(calls[0].init.headers).toEqual({
                'Content-Type': 'application/json',
                Authorization: 'Bearer secret',
                'X-Request-Id': expect.stringMatching(
                    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
                ),
            })
        })

        it('sends no generated request id where the policy skips the URL, but sends the caller’s', async () => {
            const { fetch, calls } = stubFetch(Response.json({}), Response.json({}))
            const client = createClient(fetch)

            await client.request({ method: 'POST', path: 'sync', body: { commands: [] } })
            await client.request({
                method: 'POST',
                path: 'sync',
                body: { commands: [] },
                requestId: 'caller-id',
            })

            expect(calls[0].init.headers).not.toHaveProperty('X-Request-Id')
            expect(calls[1].init.headers).toHaveProperty('X-Request-Id', 'caller-id')
        })

        it('keeps the identifiers of opaqueKeyMaps in both directions', async () => {
            const { fetch, calls } = stubFetch(
                Response.json({
                    sync_status: { '9a1c-uuid': { error_tag: 'INVALID' } },
                    temp_id_mapping: { temp_1: 't1' },
                }),
            )

            const data = await createClient(fetch).request({
                method: 'POST',
                path: 'sync',
                body: { dayOrders: { '6Jf8VQXx': 1 } },
                opaqueKeyMaps: ['sync_status', 'temp_id_mapping', 'day_orders'],
            })

            expect(calls[0].init.body).toBe('{"day_orders":{"6Jf8VQXx":1}}')
            expect(data).toEqual({
                syncStatus: { '9a1c-uuid': { errorTag: 'INVALID' } },
                tempIdMapping: { temp_1: 't1' },
            })
        })

        it('sends a DELETE with a body', async () => {
            const { fetch, calls } = stubFetch(new Response(null, { status: 204 }))

            const data = await createClient(fetch).request({
                method: 'DELETE',
                path: 'tasks/t1/labels',
                body: { labelNames: ['home'] },
            })

            expect(data).toBeUndefined()
            expect(calls[0].init.method).toBe('DELETE')
            expect(calls[0].init.body).toBe('{"label_names":["home"]}')
            expect(calls[0].init.headers).toEqual({
                'Content-Type': 'application/json',
                Authorization: 'Bearer secret',
            })
        })

        it('keeps the error body as the API sent it', async () => {
            const { fetch } = stubFetch(
                Response.json(
                    { error_tag: 'INVALID_ARGUMENT', error_extra: { retry_after: 5 } },
                    { status: 400 },
                ),
            )

            const error = await createClient(fetch)
                .request({ method: 'GET', path: 'tasks' })
                .catch((e: unknown) => e)

            expect(error).toMatchObject({
                httpStatusCode: 400,
                responseData: { error_tag: 'INVALID_ARGUMENT', error_extra: { retry_after: 5 } },
            })
        })
    })

    describe('authentication', () => {
        it('asks a token provider before every request and sends no header when it has none', async () => {
            const { fetch, calls } = stubFetch(Response.json({}), Response.json({}))
            const tokens = ['first', undefined]
            const client = createApiClient({
                baseUrl: 'https://api.example.com',
                fetch,
                token: async () => tokens.shift(),
            })

            await client.request({ method: 'GET', path: 'a' })
            await client.request({ method: 'GET', path: 'b' })

            expect(calls[0].init.headers).toEqual({ Authorization: 'Bearer first' })
            expect(calls[1].init.headers).toEqual({})
        })

        it('sends no token on a request with auth: false', async () => {
            const { fetch, calls } = stubFetch(Response.json({}))
            const client = createApiClient({
                baseUrl: 'https://api.example.com',
                fetch,
                token: 'secret',
            })

            await client.request({ method: 'GET', path: 'public', auth: false })

            expect(calls[0].init.headers).toEqual({})
        })

        it('sends a request once more with a new token when onUnauthorized resolves true', async () => {
            const { fetch, calls } = stubFetch(
                Response.json({ error: 'expired' }, { status: 401 }),
                Response.json({ id: 1 }),
            )
            let token = 'expired-token'
            const onUnauthorized = vi.fn(async () => {
                token = 'fresh-token'
                return true
            })
            const client = createApiClient({
                baseUrl: 'https://api.example.com',
                fetch,
                token: () => token,
                onUnauthorized,
                requestIds: {},
            })

            const data = await client.request({ method: 'POST', path: 'tasks', body: { a: 1 } })

            expect(data).toEqual({ id: 1 })
            expect(onUnauthorized).toHaveBeenCalledOnce()
            expect(onUnauthorized.mock.calls[0]).toEqual([
                expect.objectContaining({
                    httpStatusCode: 401,
                    responseData: { error: 'expired' },
                }),
            ])
            const [first, second] = calls.map((call) => call.init.headers as Record<string, string>)
            expect(first.Authorization).toBe('Bearer expired-token')
            expect(second.Authorization).toBe('Bearer fresh-token')
            expect(second['X-Request-Id']).toBe(first['X-Request-Id'])
            expect(calls[1].init.body).toBe('{"a":1}')
        })

        it('rejects with the 401 when onUnauthorized resolves false, or the retry is refused too', async () => {
            const { fetch, calls } = stubFetch(
                Response.json({}, { status: 401 }),
                Response.json({}, { status: 401 }),
                Response.json({}, { status: 401 }),
            )
            const onUnauthorized = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true)
            const client = createApiClient({
                baseUrl: 'https://api.example.com',
                fetch,
                token: 'secret',
                onUnauthorized,
                createError: toExampleError,
            })

            const declined = await client
                .request({ method: 'GET', path: 'a' })
                .catch((e: unknown) => e)
            const refusedAgain = await client
                .request({ method: 'GET', path: 'b' })
                .catch((e: unknown) => e)

            expect(declined).toMatchObject({ name: 'ExampleRequestError', httpStatusCode: 401 })
            expect(refusedAgain).toMatchObject({ name: 'ExampleRequestError', httpStatusCode: 401 })
            expect(onUnauthorized).toHaveBeenCalledTimes(2)
            expect(calls.map((call) => call.url)).toEqual([
                'https://api.example.com/a',
                'https://api.example.com/b',
                'https://api.example.com/b',
            ])
        })

        it('sends the token only to the client’s origin, unless the request asks for it', async () => {
            const { fetch, calls } = stubFetch(
                Response.json({}),
                Response.json({}),
                Response.json({}),
            )
            const client = createApiClient({
                baseUrl: 'https://api.example.com/api/v1',
                fetch,
                token: 'secret',
            })

            await client.request({
                method: 'GET',
                path: 'items',
                baseUrl: 'https://api.example.com/sync/v9',
            })
            await client.request({
                method: 'PUT',
                path: 'upload',
                baseUrl: 'https://files.example.com',
            })
            await client.request({
                method: 'GET',
                path: 'attachment',
                baseUrl: 'https://files.example.com',
                auth: true,
            })

            expect(calls.map((call) => call.init.headers)).toEqual([
                { Authorization: 'Bearer secret' },
                {},
                { Authorization: 'Bearer secret' },
            ])
        })

        it.each([
            ['with auth: false', { auth: false }],
            ['to another origin', { baseUrl: 'https://files.example.com' }],
        ])(
            'does not call onUnauthorized for a request sent without the token %s',
            async (_case, request) => {
                const { fetch } = stubFetch(Response.json({}, { status: 401 }))
                const onUnauthorized = vi.fn(async () => true)
                const client = createApiClient({
                    baseUrl: 'https://api.example.com',
                    fetch,
                    token: 'secret',
                    onUnauthorized,
                })

                await expect(
                    client.request({ method: 'GET', path: 'public', ...request }),
                ).rejects.toMatchObject({ httpStatusCode: 401 })
                expect(onUnauthorized).not.toHaveBeenCalled()
            },
        )
    })

    describe('headers', () => {
        it('lets request headers override the client’s, and never the body type, token or request id', async () => {
            const { fetch, calls } = stubFetch(Response.json({}))
            const client = createApiClient({
                baseUrl: 'https://api.example.com',
                fetch,
                token: 'secret',
                defaultHeaders: { 'X-Product': 'sdk', 'X-Version': '1' },
                headers: () => ({
                    'x-version': '2',
                    'X-Command': 'add',
                    authorization: 'Bearer stolen',
                }),
            })

            await client.request({
                method: 'POST',
                path: 'tasks',
                body: {},
                requestId: 'req-1',
                headers: {
                    'X-Command': 'update',
                    'content-type': 'text/plain',
                    'x-request-id': 'other',
                },
            })

            expect(calls[0].init.headers).toEqual({
                'X-Product': 'sdk',
                'x-version': '2',
                'X-Command': 'update',
                'Content-Type': 'application/json',
                Authorization: 'Bearer secret',
                'X-Request-Id': 'req-1',
            })
        })
    })

    describe('bodies', () => {
        it('sends a form body with the client’s array format', async () => {
            const { fetch, calls } = stubFetch(Response.json({}))
            const client = createApiClient({
                baseUrl: 'https://api.example.com',
                fetch,
                keyCase: 'snake_case',
                arrayFormat: 'comma',
            })

            await client.request({
                method: 'POST',
                path: 'comments/remove',
                body: { commentId: 'c1', userIds: [1, 2] },
                bodyType: 'form',
            })

            expect(calls[0].init.body).toBe('comment_id=c1&user_ids=1%2C2')
            expect(calls[0].init.headers).toEqual({
                'Content-Type': 'application/x-www-form-urlencoded',
            })
        })

        it('rejects a form body that is not an object before sending anything', async () => {
            const { fetch } = stubFetch()
            const client = createApiClient({ baseUrl: 'https://api.example.com', fetch })

            await expect(
                client.request({ method: 'POST', path: 'a', body: ['x'], bodyType: 'form' }),
            ).rejects.toThrow(new ArgumentError('A form body must be an object'))
            expect(fetch).not.toHaveBeenCalled()
        })
    })

    describe('responses', () => {
        it('unwraps an envelope before converting keys, unless the request turns it off', async () => {
            const envelope = { result_data: [{ doc_id: 1 }], pagination: { next_offset: 25 } }
            const { fetch } = stubFetch(Response.json(envelope), Response.json(envelope))
            const client = createApiClient({
                baseUrl: 'https://api.example.com',
                fetch,
                keyCase: 'snake_case',
                unwrap: (body) => (body as { result_data: unknown }).result_data,
            })

            await expect(
                client.request({ method: 'POST', path: 'documents.list' }),
            ).resolves.toEqual([{ docId: 1 }])
            await expect(
                client.request({ method: 'POST', path: 'documents.list', unwrap: false }),
            ).resolves.toEqual({ resultData: [{ docId: 1 }], pagination: { nextOffset: 25 } })
        })

        it('does not unwrap an empty body', async () => {
            const { fetch } = stubFetch(new Response(null, { status: 204 }))
            const unwrap = vi.fn()
            const client = createApiClient({ baseUrl: 'https://api.example.com', fetch, unwrap })

            await expect(client.request({ method: 'DELETE', path: 'a' })).resolves.toBeUndefined()
            expect(unwrap).not.toHaveBeenCalled()
        })

        it('returns text that is not JSON as text', async () => {
            const { fetch } = stubFetch(new Response('ok'))
            const client = createApiClient({ baseUrl: 'https://api.example.com', fetch })

            await expect(client.request({ method: 'GET', path: 'health' })).resolves.toBe('ok')
        })

        it('parses the converted data, and throws the parser’s error as it is', async () => {
            const { fetch } = stubFetch(
                Response.json({ user_id: 1 }),
                Response.json({ user_id: 'x' }),
            )
            const parseError = new Error('Expected a number')
            const parser = {
                parse(data: unknown): { userId: number } {
                    const { userId } = data as { userId: unknown }
                    if (typeof userId !== 'number') throw parseError
                    return { userId }
                },
            }
            const client = createApiClient({
                baseUrl: 'https://api.example.com',
                fetch,
                keyCase: 'snake_case',
                createError: toExampleError,
            })

            const user = await client.request({ method: 'GET', path: 'user', parse: parser })
            const failure = client.request({ method: 'GET', path: 'user', parse: parser })

            expect(user).toEqual({ userId: 1 })
            await expect(failure).rejects.toBe(parseError)
        })

        it('resolves without reading the body when the request ignores it', async () => {
            let cancelled = false
            const body = new ReadableStream<Uint8Array>({
                cancel: () => {
                    cancelled = true
                },
            })
            const { fetch } = stubFetch(new Response(body))
            const parse = vi.fn()
            const client = createApiClient({ baseUrl: 'https://api.example.com', fetch })

            const response = await client.requestWithResponse({
                method: 'POST',
                path: 'comments/remove',
                ignoreResponseBody: true,
                parse: { parse },
            })

            expect(response).toMatchObject({ data: undefined, status: 200 })
            expect(parse).not.toHaveBeenCalled()
            await vi.waitFor(() => expect(cancelled).toBe(true))
        })

        it('still reads the body of an error response when the request ignores bodies', async () => {
            const { fetch } = stubFetch(Response.json({ error: 'Forbidden' }, { status: 403 }))
            const client = createApiClient({ baseUrl: 'https://api.example.com', fetch })

            await expect(
                client.request({
                    method: 'POST',
                    path: 'comments/remove',
                    ignoreResponseBody: true,
                }),
            ).rejects.toMatchObject({ httpStatusCode: 403, responseData: { error: 'Forbidden' } })
        })

        it('resolves when the body of an ignored custom fetch response fails to read', async () => {
            const text = vi.fn(() => Promise.reject(new Error('body stream failed')))
            const fetch = vi.fn<Fetch>(async () => ({
                ok: true,
                status: 200,
                statusText: 'OK',
                headers: new Headers(),
                body: null,
                text,
                json: text,
                arrayBuffer: text,
            }))
            const client = createApiClient({ baseUrl: 'https://api.example.com', fetch })

            await expect(
                client.request({ method: 'POST', path: 'a', ignoreResponseBody: true }),
            ).resolves.toBeUndefined()
        })

        it('returns the status, headers, request id and trace id with the data', async () => {
            const { fetch } = stubFetch(
                Response.json({ ok: true }, { status: 201, headers: { 'X-Trace-Id': 'trace-1' } }),
                Response.json({ ok: true }, { headers: { 'X-Request-Id': 'server-id' } }),
            )
            const client = createApiClient({ baseUrl: 'https://api.example.com', fetch })

            const sent = await client.requestWithResponse({
                method: 'POST',
                path: 'a',
                requestId: 'sent-id',
            })
            const answered = await client.requestWithResponse({ method: 'GET', path: 'b' })

            expect(sent).toMatchObject({
                data: { ok: true },
                status: 201,
                requestId: 'sent-id',
                traceId: 'trace-1',
            })
            expect(sent.headers.get('content-type')).toBe('application/json')
            expect(answered).toMatchObject({ requestId: 'server-id', traceId: undefined })
        })
    })

    describe('URLs', () => {
        it('joins the path onto the base URL keeping its path, or onto the request’s base URL', async () => {
            const { fetch, calls } = stubFetch(Response.json({}), Response.json({}))
            const client = createApiClient({ baseUrl: 'https://api.example.com/api/v1/', fetch })

            await client.request({ method: 'GET', path: '/tasks', query: {} })
            await client.request({
                method: 'GET',
                path: 'upload',
                baseUrl: 'https://files.example.com',
            })

            expect(calls.map((call) => call.url)).toEqual([
                'https://api.example.com/api/v1/tasks',
                'https://files.example.com/upload',
            ])
        })
    })

    describe('timeouts, retries and cancelling', () => {
        afterEach(() => {
            vi.useRealTimers()
        })

        it('times out after 30 seconds by default, rejecting with a NetworkError', async () => {
            vi.useFakeTimers()
            const fetch = vi.fn<Fetch>(() => new Promise(() => undefined))
            const client = createApiClient({
                baseUrl: 'https://api.example.com',
                fetch,
                retry: false,
            })

            const request = client.request({ method: 'GET', path: 'slow' }).catch((e: unknown) => e)
            await vi.advanceTimersByTimeAsync(29_999)
            expect(fetch).toHaveBeenCalledOnce()
            await vi.advanceTimersByTimeAsync(1)

            const error = await request
            expect(error).toBeInstanceOf(NetworkError)
            expect(error).toMatchObject({
                message: 'Request timed out after 30000ms',
                timedOut: true,
                attempts: 1,
            })
        })

        it('uses the request’s timeout over the client’s', async () => {
            vi.useFakeTimers()
            const fetch = vi.fn<Fetch>(() => new Promise(() => undefined))
            const client = createApiClient({
                baseUrl: 'https://api.example.com',
                fetch,
                retry: false,
                timeout: 30_000,
            })

            const request = client
                .request({ method: 'GET', path: 'slow', timeout: 500 })
                .catch((e: unknown) => e)
            await vi.advanceTimersByTimeAsync(500)

            await expect(request).resolves.toMatchObject({ timedOut: true })
            expect(fetch.mock.calls[0][1]).toHaveProperty('timeout', 500)
        })

        it('rejects a body that times out while being read with a NetworkError', async () => {
            vi.useFakeTimers()
            const stalled = new ReadableStream<Uint8Array>({ start: () => undefined })
            const { fetch } = stubFetch(new Response(stalled))
            const client = createApiClient({
                baseUrl: 'https://api.example.com',
                fetch,
                timeout: 1000,
            })

            const request = client.request({ method: 'GET', path: 'a' }).catch((e: unknown) => e)
            await vi.advanceTimersByTimeAsync(1000)

            const error = await request
            expect(error).toBeInstanceOf(NetworkError)
            expect(error).toMatchObject({
                message: 'Request timed out after 1000ms',
                timedOut: true,
            })
        })

        it('rejects a body whose connection drops while being read with a NetworkError', async () => {
            const dropped = new TypeError('terminated', {
                cause: Object.assign(new Error('other side closed'), { code: 'UND_ERR_SOCKET' }),
            })
            const body = new ReadableStream<Uint8Array>({
                start: (controller) => controller.error(dropped),
            })
            const { fetch } = stubFetch(new Response(body))
            const client = createApiClient({
                baseUrl: 'https://api.example.com',
                fetch,
                createError: toExampleError,
            })

            const error = await client
                .request({ method: 'GET', path: 'a' })
                .catch((e: unknown) => e)

            expect(error).toMatchObject({
                name: 'ExampleRequestError',
                message: 'terminated (UND_ERR_SOCKET: other side closed)',
            })
            expect((error as Error).cause).toBeInstanceOf(NetworkError)
        })

        it('retries a GET that got no response, and sends it once with retry: false', async () => {
            const retrying = stubFetch(fetchFailed(), Response.json({ ok: true }))
            const once = stubFetch(fetchFailed())

            const data = await createApiClient({
                baseUrl: 'https://api.example.com',
                fetch: retrying.fetch,
                retry: { delay: () => 0 },
            }).request({ method: 'GET', path: 'a' })
            const error = await createApiClient({
                baseUrl: 'https://api.example.com',
                fetch: once.fetch,
                retry: false,
            })
                .request({ method: 'GET', path: 'a' })
                .catch((e: unknown) => e)

            expect(data).toEqual({ ok: true })
            expect(retrying.calls).toHaveLength(2)
            expect(once.calls).toHaveLength(1)
            expect(error).toMatchObject({ name: 'NetworkError', attempts: 1 })
        })

        it('retries a write only when it carries a request id', async () => {
            const withId = stubFetch(fetchFailed(), Response.json({ ok: true }))
            const withoutId = stubFetch(fetchFailed())
            const options = { baseUrl: 'https://api.example.com', retry: { delay: () => 0 } }

            await createApiClient({ ...options, fetch: withId.fetch, requestIds: {} }).request({
                method: 'POST',
                path: 'a',
                body: {},
            })
            const error = await createApiClient({ ...options, fetch: withoutId.fetch })
                .request({ method: 'POST', path: 'a', body: {} })
                .catch((e: unknown) => e)

            expect(withId.calls).toHaveLength(2)
            expect(withoutId.calls).toHaveLength(1)
            expect(error).toBeInstanceOf(NetworkError)
        })

        it('retries a status when the retry policy opts in', async () => {
            const { fetch, calls } = stubFetch(
                Response.json({}, { status: 503 }),
                Response.json({ ok: true }),
            )
            const client = createApiClient({
                baseUrl: 'https://api.example.com',
                fetch,
                retry: { retryOnStatus: true, delay: () => 0 },
            })

            await expect(client.request({ method: 'GET', path: 'a' })).resolves.toEqual({
                ok: true,
            })
            expect(calls).toHaveLength(2)
        })

        it('rejects with the reason of an aborted signal, not an SDK error', async () => {
            const controller = new AbortController()
            const fetch = vi.fn<Fetch>(
                (_url, init) =>
                    new Promise((_resolve, reject) => {
                        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')))
                    }),
            )
            const createError = vi.fn(toExampleError)
            const client = createApiClient({
                baseUrl: 'https://api.example.com',
                fetch,
                createError,
            })
            const reason = new DOMException('Stopped by the user', 'AbortError')

            const request = client.request({ method: 'GET', path: 'a', signal: controller.signal })
            controller.abort(reason)

            await expect(request).rejects.toBe(reason)
            expect(createError).not.toHaveBeenCalled()
        })

        it.each([200, 500])(
            'rejects with the reason of a signal aborted while a %i body is read',
            async (status) => {
                const controller = new AbortController()
                const stalled = new ReadableStream<Uint8Array>({ start: () => undefined })
                const { fetch } = stubFetch(new Response(stalled, { status }))
                const createError = vi.fn(toExampleError)
                const client = createApiClient({
                    baseUrl: 'https://api.example.com',
                    fetch,
                    createError,
                })
                // A reason that would otherwise read as a timed-out request.
                const reason = new DOMException('Gave up waiting', 'TimeoutError')

                const request = client.request({
                    method: 'GET',
                    path: 'a',
                    signal: controller.signal,
                })
                // The body is being read once a reader holds the stream.
                await vi.waitFor(() => expect(stalled.locked).toBe(true))
                controller.abort(reason)

                await expect(request).rejects.toBe(reason)
                expect(createError).not.toHaveBeenCalled()
            },
        )

        it('rejects with an abort reason that is itself a request error, without wrapping it', async () => {
            const controller = new AbortController()
            const fetch = vi.fn<Fetch>(
                (_url, init) =>
                    new Promise((_resolve, reject) => {
                        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')))
                    }),
            )
            const createError = vi.fn(toExampleError)
            const client = createApiClient({
                baseUrl: 'https://api.example.com',
                fetch,
                createError,
            })
            const reason = new NetworkError('Superseded by a newer request')

            const request = client.request({ method: 'GET', path: 'a', signal: controller.signal })
            controller.abort(reason)

            await expect(request).rejects.toBe(reason)
            expect(createError).not.toHaveBeenCalled()
        })

        it('releases the timeout of an ignored response that has no body stream', async () => {
            vi.useFakeTimers()
            const { fetch } = stubFetch(new Response(null, { status: 204 }))
            const client = createApiClient({ baseUrl: 'https://api.example.com', fetch })

            await client.request({ method: 'DELETE', path: 'a', ignoreResponseBody: true })

            await vi.waitFor(() => expect(vi.getTimerCount()).toBe(0))
        })

        it('passes other errors from the fetch through unchanged', async () => {
            const invalid = new TypeError('Invalid URL')
            const { fetch } = stubFetch(invalid)
            const createError = vi.fn(toExampleError)
            const client = createApiClient({
                baseUrl: 'https://api.example.com',
                fetch,
                createError,
            })

            await expect(client.request({ method: 'GET', path: 'a' })).rejects.toBe(invalid)
            expect(createError).not.toHaveBeenCalled()
        })
    })

    describe('uploads', () => {
        it('sends a multipart body as it is, with its content type over the caller’s', async () => {
            const { fetch, calls } = stubFetch(Response.json({ file_name: 'notes.txt' }))
            const client = createApiClient({
                baseUrl: 'https://api.example.com',
                fetch,
                token: 'secret',
                keyCase: 'snake_case',
            })
            const multipart = createMultipartBody({
                file: toFilePart(new File(['hello'], 'notes.txt', { type: 'text/plain' })),
                fields: { project_id: '42' },
            })

            const data = await client.request({
                method: 'POST',
                path: 'uploads',
                body: multipart,
                bodyType: 'form',
                headers: { 'Content-Type': 'application/json' },
            })

            expect(data).toEqual({ fileName: 'notes.txt' })
            expect(calls[0].init.body).toBe(multipart.body)
            expect(calls[0].init.duplex).toBeUndefined()
            expect(calls[0].init.headers).toEqual({
                'Content-Type': multipart.contentType,
                Authorization: 'Bearer secret',
            })
        })

        it('retries a Blob upload that carries a request id, sending the same body', async () => {
            const { fetch, calls } = stubFetch(fetchFailed(), Response.json({}))
            const client = createApiClient({
                baseUrl: 'https://api.example.com',
                fetch,
                retry: { delay: () => 0 },
            })
            const multipart = createMultipartBody({ file: toFilePart(new Blob(['hello'])) })

            await client.request({
                method: 'POST',
                path: 'uploads',
                body: multipart,
                requestId: 'r1',
            })

            expect(calls).toHaveLength(2)
            expect(calls[1].init.body).toBe(multipart.body)
        })

        it('sends a stream body half duplex, and only once', async () => {
            const { fetch, calls } = stubFetch(fetchFailed())
            const client = createApiClient({
                baseUrl: 'https://api.example.com',
                fetch,
                retry: { delay: () => 0 },
            })
            const multipart = createMultipartBody({
                file: toFilePart(new ReadableStream<Uint8Array>(), { fileName: 'a.bin' }),
            })

            const error = await client
                .request({ method: 'POST', path: 'uploads', body: multipart, requestId: 'r1' })
                .catch((caught: unknown) => caught)

            expect(error).toBeInstanceOf(NetworkError)
            expect((error as NetworkError).attempts).toBe(1)
            expect(calls).toHaveLength(1)
            expect(calls[0].init.duplex).toBe('half')
        })

        it('rejects a stream upload with its 401 rather than send the spent stream again', async () => {
            const { fetch } = stubFetch(Response.json({ error: 'expired' }, { status: 401 }))
            const onUnauthorized = vi.fn(async () => true)
            const client = createApiClient({
                baseUrl: 'https://api.example.com',
                fetch,
                token: 'secret',
                onUnauthorized,
            })
            const multipart = createMultipartBody({
                file: toFilePart(new ReadableStream<Uint8Array>(), { fileName: 'a.bin' }),
            })

            await expect(
                client.request({ method: 'POST', path: 'uploads', body: multipart }),
            ).rejects.toMatchObject({ httpStatusCode: 401 })
            expect(onUnauthorized).not.toHaveBeenCalled()
            expect(fetch).toHaveBeenCalledTimes(1)
        })
    })

    describe('downloads', () => {
        function redirect(location: string, status = 302): Response {
            return new Response('moved', { status, headers: { Location: location } })
        }

        function createClient(fetch: Fetch, options: Partial<ApiClientOptions> = {}) {
            return createApiClient({
                baseUrl: 'https://api.example.com/api/v1',
                token: 'secret',
                fetch,
                headers: { 'X-Client': 'example-cli' },
                createError: toExampleError,
                ...options,
            })
        }

        it('returns the response unread, from a path on the API with the token', async () => {
            const file = new Response('file contents', {
                headers: { 'Content-Type': 'text/plain' },
            })
            const { fetch, calls } = stubFetch(file)
            const controller = new AbortController()

            const response = await createClient(fetch).download({
                path: 'backups/download',
                query: { file: 'a.zip' },
                timeout: 0,
                signal: controller.signal,
            })

            expect(file.bodyUsed).toBe(false)
            expect(response.headers.get('Content-Type')).toBe('text/plain')
            expect(await response.text()).toBe('file contents')
            expect(calls[0].url).toBe('https://api.example.com/api/v1/backups/download?file=a.zip')
            expect(calls[0].init).toMatchObject({ method: 'GET', redirect: 'manual', timeout: 0 })
            expect(calls[0].init.signal).toBe(controller.signal)
            expect(calls[0].init.headers).toEqual({
                'X-Client': 'example-cli',
                Authorization: 'Bearer secret',
            })
        })

        it('uses a full URL as it is, sending the token to another origin only with auth: true', async () => {
            const { fetch, calls } = stubFetch(new Response('a'), new Response('b'))
            const client = createClient(fetch)
            const url = 'https://files.example.com/a/b/?signature=x%2By'

            await client.download({ url })
            await client.download({ url, auth: true, query: { download: true } })

            expect(calls[0].url).toBe(url)
            expect(calls[0].init.headers).toEqual({ 'X-Client': 'example-cli' })
            expect(calls[1].url).toBe(`${url}&download=true`)
            expect(calls[1].init.headers).toEqual({
                'X-Client': 'example-cli',
                Authorization: 'Bearer secret',
            })
        })

        it('follows redirects, dropping the token at another origin and not taking it back', async () => {
            const first = redirect('/api/v1/files/1')
            const { fetch, calls } = stubFetch(
                first,
                redirect('https://cdn.example.net/f/1?sig=x', 307),
                redirect('https://api.example.com/api/v1/files/1/raw', 301),
                new Response('file contents'),
            )

            const response = await createClient(fetch).download({ path: 'files/1/download' })

            expect(await response.text()).toBe('file contents')
            expect(calls.map((call) => call.url)).toEqual([
                'https://api.example.com/api/v1/files/1/download',
                'https://api.example.com/api/v1/files/1',
                'https://cdn.example.net/f/1?sig=x',
                'https://api.example.com/api/v1/files/1/raw',
            ])
            expect(
                calls.map((call) => (call.init.headers as Record<string, string>).Authorization),
            ).toEqual(['Bearer secret', 'Bearer secret', undefined, undefined])
            expect(calls.every((call) => call.init.redirect === 'manual')).toBe(true)
            expect(first.bodyUsed).toBe(true)
        })

        it('drops credential headers at another origin, whatever their case', async () => {
            const { fetch, calls } = stubFetch(
                redirect('/api/v1/files/1'),
                redirect('https://cdn.example.net/f/1'),
                new Response('file contents'),
            )
            const client = createClient(fetch, {
                token: undefined,
                headers: { authorization: 'Custom credentials', 'X-Client': 'example-cli' },
            })

            await client.download({
                path: 'files/1/download',
                headers: { Cookie: 'session=1', 'PROXY-AUTHORIZATION': 'Basic proxy' },
            })

            const sent = {
                authorization: 'Custom credentials',
                'X-Client': 'example-cli',
                Cookie: 'session=1',
                'PROXY-AUTHORIZATION': 'Basic proxy',
            }
            expect(calls.map((call) => call.init.headers)).toEqual([
                sent,
                sent,
                { 'X-Client': 'example-cli' },
            ])
        })

        it('lets the fetch follow an opaque redirect itself, with the token it had', async () => {
            // What a browser gives for `redirect: 'manual'`: no status, no Location.
            const opaque = {
                ok: false,
                status: 0,
                statusText: '',
                headers: new Headers(),
                body: null,
                text: async () => '',
            } as unknown as Response
            const { fetch, calls } = stubFetch(opaque, new Response('file contents'))

            const response = await createClient(fetch).download({ path: 'files/1' })

            expect(await response.text()).toBe('file contents')
            expect(calls).toHaveLength(2)
            expect(calls[1].url).toBe(calls[0].url)
            expect(calls[1].init.redirect).toBe('follow')
            expect(calls[1].init.headers).toEqual(calls[0].init.headers)
        })

        it('gives up after 5 redirects', async () => {
            const { fetch, calls } = stubFetch(
                ...Array.from({ length: 6 }, (_, index) => redirect(`/hop/${index}`)),
            )

            const error = await createClient(fetch)
                .download({ path: 'files/1' })
                .catch((caught: unknown) => caught)

            expect(error).toBeInstanceOf(ExampleRequestError)
            expect(error).toMatchObject({
                message: 'Too many redirects (more than 5)',
                httpStatusCode: 302,
            })
            expect(calls).toHaveLength(6)
        })

        it.each([
            ['no Location', new Response('moved', { status: 302 })],
            ['a Location that is not HTTP', redirect('ftp://files.example.com/a')],
            ['a Location that is not a URL', redirect('https://[')],
            ['a status that is not a redirect', redirect('/elsewhere', 300)],
        ])('rejects a redirect with %s as an error status', async (_, response) => {
            const { fetch } = stubFetch(response)

            await expect(createClient(fetch).download({ path: 'files/1' })).rejects.toMatchObject({
                name: 'ExampleRequestError',
                message: `Request failed with status ${response.status}`,
                responseData: 'moved',
            })
        })

        it('rejects an error status with the body the API sent', async () => {
            const { fetch } = stubFetch(Response.json({ error: 'Not found' }, { status: 404 }))

            await expect(createClient(fetch).download({ path: 'files/1' })).rejects.toMatchObject({
                name: 'ExampleRequestError',
                httpStatusCode: 404,
                responseData: { error: 'Not found' },
            })
        })

        it('downloads again from the start with a new token after a refresh', async () => {
            let token = 'expired-token'
            const onUnauthorized = vi.fn(async () => {
                token = 'fresh-token'
                return true
            })
            const { fetch, calls } = stubFetch(
                redirect('/api/v1/files/1/raw'),
                Response.json({ error: 'expired' }, { status: 401 }),
                redirect('/api/v1/files/1/raw'),
                new Response('file contents'),
            )

            const response = await createClient(fetch, {
                token: () => token,
                onUnauthorized,
            }).download({ path: 'files/1' })

            expect(await response.text()).toBe('file contents')
            expect(onUnauthorized).toHaveBeenCalledTimes(1)
            expect(calls[2].url).toBe('https://api.example.com/api/v1/files/1')
            expect(calls[2].init.headers).toMatchObject({ Authorization: 'Bearer fresh-token' })
        })

        it('leaves the token alone after a 401 from where an opaque redirect led', async () => {
            const opaque = {
                ok: false,
                status: 0,
                statusText: '',
                headers: new Headers(),
                body: null,
                text: async () => '',
            } as unknown as Response
            const onUnauthorized = vi.fn(async () => true)
            const { fetch } = stubFetch(opaque, new Response('expired link', { status: 401 }))

            await expect(
                createClient(fetch, { onUnauthorized }).download({ path: 'files/1' }),
            ).rejects.toMatchObject({ httpStatusCode: 401 })
            expect(onUnauthorized).not.toHaveBeenCalled()
        })

        it('leaves the token alone after a 401 from an origin it was not sent to', async () => {
            const onUnauthorized = vi.fn(async () => true)
            const { fetch } = stubFetch(
                redirect('https://cdn.example.net/f/1'),
                new Response('expired link', { status: 401 }),
            )

            await expect(
                createClient(fetch, { onUnauthorized }).download({ path: 'files/1' }),
            ).rejects.toMatchObject({ httpStatusCode: 401, responseData: 'expired link' })
            expect(onUnauthorized).not.toHaveBeenCalled()
        })
    })
})
