import { ApiRequestError, ArgumentError, NetworkError } from '../errors.js'
import type { Fetch } from '../fetch.js'
import {
    ExampleRequestError,
    fetchFailed,
    stubFetch,
    toExampleError,
} from '../test-support/fetch-stub.js'
import { createOAuthClient, type OAuthClientOptions } from './client.js'

function createClient(fetch: Fetch, options: Partial<OAuthClientOptions> = {}) {
    return createOAuthClient({
        baseUrl: 'https://auth.example.com',
        endpoints: {
            authorize: 'oauth/authorize',
            token: '/oauth/access_token',
            revoke: 'https://api.example.com/api/v1/revoke',
            registration: 'oauth/register',
        },
        fetch,
        createError: toExampleError,
        ...options,
    })
}

const TOKEN = {
    access_token: 'access-1',
    token_type: 'Bearer',
    expires_in: 3600,
    refresh_token: 'refresh-1',
    scope: 'data:read task:add',
}

describe('createOAuthClient', () => {
    describe('getAuthorizationUrl', () => {
        it('builds the URL with every parameter encoded', () => {
            const url = createClient(stubFetch().fetch).getAuthorizationUrl({
                clientId: 'client 1',
                scopes: ['data:read', 'task:add'],
                state: 'a&b=c',
                redirectUri: 'http://localhost:8765/callback?x=1',
                resource: 'https://api.example.com',
                codeChallenge: 'challenge-1',
            })

            const parsed = new URL(url)
            expect(`${parsed.origin}${parsed.pathname}`).toBe(
                'https://auth.example.com/oauth/authorize',
            )
            expect(Object.fromEntries(parsed.searchParams)).toEqual({
                response_type: 'code',
                client_id: 'client 1',
                scope: 'data:read task:add',
                state: 'a&b=c',
                redirect_uri: 'http://localhost:8765/callback?x=1',
                resource: 'https://api.example.com',
                code_challenge: 'challenge-1',
                code_challenge_method: 'S256',
            })
        })

        it('joins scopes with commas when asked, and leaves out what is not set', () => {
            const url = createClient(stubFetch().fetch).getAuthorizationUrl({
                clientId: 'c1',
                scopes: ['data:read', 'task:add'],
                scopeSeparator: ',',
                state: 's1',
            })

            expect(url).toBe(
                'https://auth.example.com/oauth/authorize?client_id=c1&response_type=code&scope=data%3Aread%2Ctask%3Aadd&state=s1',
            )
        })

        it('rejects an empty scope list', () => {
            expect(() =>
                createClient(stubFetch().fetch).getAuthorizationUrl({
                    clientId: 'c1',
                    scopes: [],
                    state: 's1',
                }),
            ).toThrow(new ArgumentError('At least one scope is required'))
        })

        it('throws for an endpoint the client was not given', () => {
            const client = createClient(stubFetch().fetch, { endpoints: {} })

            expect(() =>
                client.getAuthorizationUrl({ clientId: 'c1', scopes: ['a'], state: 's1' }),
            ).toThrow(new ArgumentError('The OAuth client has no authorize endpoint'))
        })
    })

    describe('exchangeCode and refreshToken', () => {
        it('exchanges a code with a form body, and camelCases the token', async () => {
            const { fetch, calls } = stubFetch(Response.json({ ...TOKEN, id_token: 'ignored' }))

            const token = await createClient(fetch).exchangeCode({
                clientId: 'c1',
                code: 'code-1',
                redirectUri: 'http://localhost:8765/callback',
                codeVerifier: 'verifier-1',
                resource: 'https://api.example.com',
            })

            expect(token).toEqual({
                accessToken: 'access-1',
                tokenType: 'Bearer',
                expiresIn: 3600,
                refreshToken: 'refresh-1',
                scope: 'data:read task:add',
            })
            expect(calls[0].url).toBe('https://auth.example.com/oauth/access_token')
            expect(calls[0].init.method).toBe('POST')
            expect(calls[0].init.body).toBe(
                'grant_type=authorization_code&client_id=c1&code=code-1&redirect_uri=http%3A%2F%2Flocalhost%3A8765%2Fcallback&code_verifier=verifier-1&resource=https%3A%2F%2Fapi.example.com',
            )
            expect(calls[0].init.headers).toEqual({
                Accept: 'application/json',
                'Content-Type': 'application/x-www-form-urlencoded',
            })
        })

        it('refreshes a token with a JSON body when the client asks for one', async () => {
            const { fetch, calls } = stubFetch(Response.json({ access_token: 'access-2' }))

            const token = await createClient(fetch, { bodyType: 'json' }).refreshToken({
                clientId: 'c1',
                clientSecret: 'secret-1',
                refreshToken: 'refresh-1',
            })

            expect(token).toEqual({ accessToken: 'access-2' })
            expect(JSON.parse(calls[0].init.body as string)).toEqual({
                grant_type: 'refresh_token',
                client_id: 'c1',
                client_secret: 'secret-1',
                refresh_token: 'refresh-1',
            })
            expect(calls[0].init.headers).toMatchObject({ 'Content-Type': 'application/json' })
        })

        it('rejects a successful response that carries no access token', async () => {
            const { fetch } = stubFetch(
                Response.json({ token_type: 'Bearer', refresh_token: 'refresh-1' }),
            )

            const error = await createClient(fetch)
                .exchangeCode({ clientId: 'c1', code: 'code-1' })
                .catch((caught: unknown) => caught)

            expect(error).toMatchObject({
                name: 'ExampleRequestError',
                message: 'The token response carried no access token',
                httpStatusCode: 200,
            })
            // The body can hold a refresh token, which isn't kept where the error might be logged.
            expect((error as ExampleRequestError).responseData).toBeUndefined()
        })

        it.each([
            [
                'its error_description',
                { error: 'invalid_grant', error_description: 'The code has expired' },
                'The code has expired',
            ],
            ['its error', { error: 'invalid_grant' }, 'invalid_grant'],
            ['the status', 'Bad Request', 'Request failed with status 400'],
        ])('rejects an error status with %s as the message', async (_, body, message) => {
            const response =
                typeof body === 'string'
                    ? new Response(body, { status: 400 })
                    : Response.json(body, { status: 400 })
            const { fetch } = stubFetch(response)

            await expect(
                createClient(fetch).exchangeCode({ clientId: 'c1', code: 'code-1' }),
            ).rejects.toMatchObject({
                name: 'ExampleRequestError',
                message,
                httpStatusCode: 400,
                responseData: body,
            })
        })

        it('keeps a trailing slash an endpoint is configured with', async () => {
            const { fetch, calls } = stubFetch(Response.json(TOKEN), new Response(null))
            const client = createClient(fetch, {
                endpoints: { token: 'oauth/token/', revoke: 'https://api.example.com/revoke/?v=1' },
            })

            await client.exchangeCode({ clientId: 'c1', code: 'code-1' })
            await client.revokeToken({ clientId: 'c1', clientSecret: 's1', token: 'access-1' })

            expect(calls.map((call) => call.url)).toEqual([
                'https://auth.example.com/oauth/token/',
                'https://api.example.com/revoke/?v=1',
            ])
        })

        it.each([
            [
                'a redirect',
                new Response(null, {
                    status: 307,
                    headers: { Location: 'https://elsewhere.example/' },
                }),
            ],
            [
                'an opaque redirect',
                {
                    ok: false,
                    status: 0,
                    statusText: '',
                    headers: new Headers(),
                    body: null,
                    text: async () => '',
                } as unknown as Response,
            ],
        ])('rejects %s rather than send the code on', async (_, response) => {
            const { fetch, calls } = stubFetch(response)

            await expect(
                createClient(fetch).exchangeCode({ clientId: 'c1', code: 'code-1' }),
            ).rejects.toMatchObject({
                name: 'ExampleRequestError',
                message: "The token endpoint redirected the request, which isn't followed",
                httpStatusCode: response.status,
            })
            expect(calls).toHaveLength(1)
            expect(calls[0].init.redirect).toBe('manual')
        })

        it('sends a code once, even when the network fails', async () => {
            const { fetch } = stubFetch(fetchFailed())

            const error = await createClient(fetch)
                .exchangeCode({ clientId: 'c1', code: 'code-1' })
                .catch((caught: unknown) => caught)

            expect(error).toBeInstanceOf(ExampleRequestError)
            expect((error as ExampleRequestError).cause).toBeInstanceOf(NetworkError)
            expect(fetch).toHaveBeenCalledTimes(1)
        })

        it("rejects with the caller's reason when the signal aborts, even a request error", async () => {
            const controller = new AbortController()
            const reason = new ApiRequestError('Login cancelled')
            controller.abort(reason)
            const { fetch } = stubFetch(Response.json(TOKEN))

            await expect(
                createClient(fetch).exchangeCode({
                    clientId: 'c1',
                    code: 'code-1',
                    signal: controller.signal,
                }),
            ).rejects.toBe(reason)
        })
    })

    describe('revokeToken', () => {
        it('revokes with Basic auth built from the UTF-8 credentials', async () => {
            const { fetch, calls } = stubFetch(new Response(null, { status: 200 }))

            const result = await createClient(fetch, { bodyType: 'json' }).revokeToken({
                clientId: 'c1',
                clientSecret: 'sécret',
                token: 'access-1',
                tokenTypeHint: 'access_token',
            })

            expect(result).toBeUndefined()
            expect(calls[0].url).toBe('https://api.example.com/api/v1/revoke')
            expect(calls[0].init.headers).toEqual({
                Accept: 'application/json',
                'Content-Type': 'application/json',
                Authorization: `Basic ${Buffer.from('c1:sécret', 'utf8').toString('base64')}`,
            })
            expect(JSON.parse(calls[0].init.body as string)).toEqual({
                token: 'access-1',
                token_type_hint: 'access_token',
            })
        })

        it('sends a public client’s id in the body, without Basic auth', async () => {
            const { fetch, calls } = stubFetch(new Response(null))

            await createClient(fetch).revokeToken({ clientId: 'c1', token: 'access-1' })

            expect(calls[0].init.headers).toEqual({
                Accept: 'application/json',
                'Content-Type': 'application/x-www-form-urlencoded',
            })
            expect(calls[0].init.body).toBe('token=access-1&client_id=c1')
        })

        it('does not read the body of a successful revoke', async () => {
            const unreadable = {
                ok: true,
                status: 200,
                statusText: 'OK',
                headers: new Headers(),
                body: null,
                text: () => Promise.reject(new Error('The body was read')),
            } as unknown as Response
            const { fetch } = stubFetch(unreadable)

            await expect(
                createClient(fetch).revokeToken({
                    clientId: 'c1',
                    clientSecret: 's1',
                    token: 't1',
                }),
            ).resolves.toBeUndefined()
        })

        it('leaves the hint out unless given, and rejects an error status', async () => {
            const { fetch, calls } = stubFetch(
                Response.json({ error: 'invalid_client' }, { status: 401 }),
            )

            await expect(
                createClient(fetch).revokeToken({
                    clientId: 'c1',
                    clientSecret: 'wrong',
                    token: 'access-1',
                }),
            ).rejects.toMatchObject({ message: 'invalid_client', httpStatusCode: 401 })
            expect(calls[0].init.body).toBe('token=access-1')
        })
    })

    describe('registerClient', () => {
        it('registers with JSON metadata and converts the registration', async () => {
            const { fetch, calls } = stubFetch(
                Response.json(
                    {
                        client_id: 'c1',
                        client_secret: 'secret-1',
                        client_name: 'Example',
                        redirect_uris: ['http://localhost:8765/callback'],
                        scope: 'data:read task:add',
                        token_endpoint_auth_method: 'client_secret_post',
                        client_id_issued_at: 1_767_225_600,
                        client_secret_expires_at: 0,
                        registration_access_token: 'kept',
                    },
                    { status: 201 },
                ),
            )

            const registration = await createClient(fetch).registerClient({
                redirectUris: ['http://localhost:8765/callback'],
                clientName: 'Example',
                scope: ['data:read', 'task:add'],
                tokenEndpointAuthMethod: 'client_secret_post',
            })

            expect(registration).toEqual({
                clientId: 'c1',
                clientSecret: 'secret-1',
                clientName: 'Example',
                redirectUris: ['http://localhost:8765/callback'],
                scope: ['data:read', 'task:add'],
                tokenEndpointAuthMethod: 'client_secret_post',
                clientIdIssuedAt: new Date('2026-01-01T00:00:00Z'),
                clientSecretExpiresAt: null,
                registrationAccessToken: 'kept',
            })
            expect(registration.registrationAccessToken).toBe('kept')
            expect(calls[0].url).toBe('https://auth.example.com/oauth/register')
            expect(calls[0].init.headers).toMatchObject({ 'Content-Type': 'application/json' })
            expect(JSON.parse(calls[0].init.body as string)).toEqual({
                redirect_uris: ['http://localhost:8765/callback'],
                client_name: 'Example',
                scope: 'data:read task:add',
                token_endpoint_auth_method: 'client_secret_post',
            })
        })

        it('turns an expiry into a date, and leaves out what the server did not send', async () => {
            const { fetch } = stubFetch(
                Response.json({ client_id: 'c1', client_secret_expires_at: 1_767_225_600 }),
                Response.json({ client_id: 'c2', scope: '' }),
            )
            const client = createClient(fetch)

            const args = { redirectUris: ['https://example.com/callback'] }

            await expect(client.registerClient(args)).resolves.toStrictEqual({
                clientId: 'c1',
                clientSecretExpiresAt: new Date('2026-01-01T00:00:00Z'),
            })
            await expect(client.registerClient(args)).resolves.toStrictEqual({
                clientId: 'c2',
                scope: [],
            })
        })

        it('rejects a registration that carries no client id', async () => {
            const { fetch } = stubFetch(
                Response.json({ client_secret: 'secret-1' }, { status: 201 }),
            )

            const error = await createClient(fetch)
                .registerClient({ redirectUris: ['https://example.com/cb'] })
                .catch((caught: unknown) => caught)

            expect(error).toMatchObject({
                name: 'ExampleRequestError',
                message: 'The registration response carried no client_id',
                httpStatusCode: 201,
            })
            expect((error as ExampleRequestError).responseData).toBeUndefined()
        })
    })
})
