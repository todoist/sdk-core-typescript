import { http, HttpResponse } from 'msw'
import { createApiClient } from '../client.js'
import { ApiRequestError } from '../errors.js'
import { setupApiMock } from './index.js'

const BASE_URL = 'https://api.example.com/v1'

const { server, mockApiResponse, mockApiError, captureRequest, getLastRequest, getAllRequests } =
    setupApiMock({ baseUrl: BASE_URL })

// The client on the core's default fetch, as an SDK's tests use it.
const client = createApiClient({ baseUrl: BASE_URL, token: 'token', retry: false })

describe('setupApiMock', () => {
    it("answers the default fetch's requests with the mocked response", async () => {
        mockApiResponse({ endpoint: '/tasks/:id', data: { id: '1', content: 'Buy milk' } })

        await expect(client.request({ method: 'GET', path: 'tasks/1' })).resolves.toEqual({
            id: '1',
            content: 'Buy milk',
        })
    })

    it('captures the method, URL, headers and JSON body of each request', async () => {
        mockApiResponse({ method: 'POST', endpoint: '/tasks', data: { id: '1' } })

        await client.request({ method: 'POST', path: 'tasks', body: { content: 'Buy milk' } })

        expect(getLastRequest()).toEqual({
            method: 'POST',
            url: `${BASE_URL}/tasks`,
            headers: expect.objectContaining({
                authorization: 'Bearer token',
                'content-type': 'application/json',
            }),
            body: { content: 'Buy milk' },
        })
    })

    it('captures a form body as text, and no body as undefined', async () => {
        mockApiResponse({ method: 'POST', endpoint: '/tasks', data: { id: '1' } })
        mockApiResponse({ endpoint: '/tasks', data: [] })

        await client.request({
            method: 'POST',
            path: 'tasks',
            body: { content: 'Buy milk' },
            bodyType: 'form',
        })
        await client.request({ method: 'GET', path: 'tasks' })

        expect(getAllRequests().map(({ method, body }) => ({ method, body }))).toEqual([
            { method: 'POST', body: 'content=Buy+milk' },
            { method: 'GET', body: undefined },
        ])
    })

    it('takes a full URL as the endpoint, ignoring the base URL', async () => {
        mockApiResponse({
            method: 'POST',
            endpoint: 'https://files.example.com/upload',
            data: { ok: true },
        })

        await client.request({
            method: 'POST',
            path: 'upload',
            baseUrl: 'https://files.example.com',
            auth: true,
        })

        expect(getLastRequest().url).toBe('https://files.example.com/upload')
    })

    it('sends the status, headers and body of a mocked error', async () => {
        mockApiError({
            method: 'DELETE',
            endpoint: '/tasks/1',
            status: 404,
            data: { error: 'Task not found' },
            headers: { 'x-trace-id': 'trace-1' },
        })

        const error = await client
            .request({ method: 'DELETE', path: 'tasks/1' })
            .catch((caught: unknown) => caught)

        expect(error).toBeInstanceOf(ApiRequestError)
        expect(error).toMatchObject({
            httpStatusCode: 404,
            responseData: { error: 'Task not found' },
        })
        expect((error as ApiRequestError).headers?.get('x-trace-id')).toBe('trace-1')
    })

    it('sends an empty body, with no JSON content type, without data', async () => {
        mockApiResponse({ method: 'POST', endpoint: '/tasks/1/close' })

        const closed = await client.requestWithResponse({ method: 'POST', path: 'tasks/1/close' })

        expect([closed.status, closed.data]).toEqual([200, undefined])
        expect(closed.headers.get('content-type')).toBeNull()
    })

    it('fails a request no handler matches', async () => {
        const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)

        // msw's own refusal, not a failed connection to the host.
        await expect(client.request({ method: 'GET', path: 'projects' })).rejects.toThrow(
            'Cannot bypass a request',
        )
        expect(logged).toHaveBeenCalledWith(expect.stringContaining(`GET ${BASE_URL}/projects`))
    })

    it('captures a request a handler of your own passes to captureRequest', async () => {
        server.use(
            http.put(`${BASE_URL}/me`, async ({ request }) => {
                await captureRequest(request)
                return HttpResponse.json({ id: 'me' })
            }),
        )

        await expect(
            client.request({ method: 'PUT', path: 'me', body: { name: 'Alice' } }),
        ).resolves.toEqual({ id: 'me' })
        expect(getLastRequest()).toMatchObject({
            method: 'PUT',
            url: `${BASE_URL}/me`,
            body: { name: 'Alice' },
        })
    })

    it('throws when no request was captured', () => {
        expect(() => getLastRequest()).toThrow('No request was captured in this test')
    })

    it('rejects capturing a request whose body was already read', async () => {
        let captured: Promise<unknown> = Promise.resolve()
        server.use(
            http.post(`${BASE_URL}/tasks`, async ({ request }) => {
                await request.json()
                captured = captureRequest(request)
                return HttpResponse.json({ id: '1' })
            }),
        )

        await client.request({ method: 'POST', path: 'tasks', body: { content: 'Buy milk' } })

        await expect(captured).rejects.toThrow('call it first')
    })

    // These two run in order: the second checks what the first left behind.
    describe('between tests', () => {
        it('leaves a handler and a captured request behind', async () => {
            mockApiResponse({ endpoint: '/labels', data: [] })
            await client.request({ method: 'GET', path: 'labels' })

            expect(getAllRequests()).toHaveLength(1)
        })

        it('has removed the handler and forgotten the request', async () => {
            vi.spyOn(console, 'error').mockImplementation(() => undefined)

            expect(getAllRequests()).toEqual([])
            await expect(client.request({ method: 'GET', path: 'labels' })).rejects.toThrow()
        })
    })
})
