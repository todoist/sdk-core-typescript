import { camelCaseKeys, snakeCaseKeys } from '../case-conversion.js'
import { createApiClient } from '../client.js'
import { ApiRequestError, ArgumentError, NetworkError, type ErrorFactory } from '../errors.js'
import type { Fetch } from '../fetch.js'
import { getDefaultFetch } from '../transport.js'
import { resolveEndpoint } from '../url.js'
import { toBase64 } from './pkce.js'

/**
 * The authorization server's endpoints: each a path joined onto the client's
 * `baseUrl`, or a full URL, for one on another host. Leave out the ones the
 * SDK doesn't use; calling a method whose endpoint is missing throws.
 */
export type OAuthEndpoints = {
    /** Where the user is sent to grant access, such as `oauth/authorize`. */
    authorize?: string
    /** Exchanges a code, or a refresh token, for an access token. */
    token?: string
    /** Revokes a token ({@link https://datatracker.ietf.org/doc/html/rfc7009 RFC 7009}). */
    revoke?: string
    /** Registers a client ({@link https://datatracker.ietf.org/doc/html/rfc7591 RFC 7591}). */
    registration?: string
}

export type OAuthClientOptions = {
    /** The authorization server's base URL. Endpoint paths are joined onto it. */
    baseUrl: string
    endpoints: OAuthEndpoints
    /**
     * How the token and revoke endpoints get their parameters: `form`
     * (`application/x-www-form-urlencoded`, as the RFCs describe) or `json`.
     * Defaults to `form`. Registration is always JSON.
     */
    bodyType?: 'json' | 'form'
    /** The fetch requests go through. Defaults to `getDefaultFetch()`. */
    fetch?: Fetch
    /** Milliseconds each request may take. Defaults to the API client's 30 seconds. */
    timeout?: number
    /** Turns the errors into the SDK's own error class. */
    createError?: ErrorFactory
}

export type AuthorizationUrlArgs = {
    /** A registered client ID, or the URL of a client ID metadata document. */
    clientId: string
    /** At least one. */
    scopes: readonly string[]
    /** What the scopes are joined with. Defaults to a space, as RFC 6749 has it. */
    scopeSeparator?: ' ' | ','
    /** Sent back with the redirect, to match against. See `generateState`. */
    state: string
    redirectUri?: string
    /** The resource the token is for ({@link https://datatracker.ietf.org/doc/html/rfc8707 RFC 8707}). */
    resource?: string
    /** A PKCE S256 challenge. See `generatePkce`. */
    codeChallenge?: string
}

export type ExchangeCodeArgs = {
    clientId: string
    /** Left out for a public client, which sends `codeVerifier` instead. */
    clientSecret?: string
    code: string
    /** Required when the authorization URL carried one, and must match it. */
    redirectUri?: string
    /** The PKCE verifier the authorization URL's `codeChallenge` came from. */
    codeVerifier?: string
    /** Must match the authorization URL's. */
    resource?: string
    signal?: AbortSignal
}

export type RefreshTokenArgs = {
    clientId: string
    /** Left out for a public client. */
    clientSecret?: string
    refreshToken: string
    resource?: string
    signal?: AbortSignal
}

export type RevokeTokenArgs = {
    clientId: string
    /**
     * Sent with `clientId` in an `Authorization: Basic` header. Left out for a
     * public client, which sends `client_id` in the body instead.
     */
    clientSecret?: string
    /** The access or refresh token to revoke. */
    token: string
    /** Which kind of token `token` is. Left out unless set. */
    tokenTypeHint?: 'access_token' | 'refresh_token'
    signal?: AbortSignal
}

/** A token endpoint's answer, with its fields camelCased. */
export type OAuthToken = {
    accessToken: string
    tokenType?: string
    /** Seconds until the access token expires. Absent when it doesn't. */
    expiresIn?: number
    /** When a refresh returns one, it replaces the refresh token held before. */
    refreshToken?: string
    /** The granted scopes, as the server joined them. */
    scope?: string
}

/** Client metadata to register ({@link https://datatracker.ietf.org/doc/html/rfc7591#section-2 RFC 7591}). */
export type ClientRegistrationArgs = {
    redirectUris: string[]
    clientName?: string
    clientUri?: string
    logoUri?: string
    /** Sent joined with spaces. */
    scope?: readonly string[]
    grantTypes?: string[]
    responseTypes?: string[]
    tokenEndpointAuthMethod?: 'client_secret_post' | 'client_secret_basic' | 'none'
    signal?: AbortSignal
}

/**
 * A registered client, with its fields camelCased, its scope split into a
 * list, and its timestamps as dates. Any other field the server returned is
 * kept, camelCased too.
 */
export type ClientRegistration = {
    [field: string]: unknown
    clientId: string
    clientSecret?: string
    clientName?: string
    clientUri?: string
    logoUri?: string
    redirectUris?: string[]
    scope?: string[]
    grantTypes?: string[]
    responseTypes?: string[]
    tokenEndpointAuthMethod?: string
    clientIdIssuedAt?: Date
    /** `null` when the secret never expires. Absent when no secret was issued. */
    clientSecretExpiresAt?: Date | null
    /** For reading or changing the registration later ({@link https://datatracker.ietf.org/doc/html/rfc7592 RFC 7592}). */
    registrationAccessToken?: string
    registrationClientUri?: string
}

export type OAuthClient = {
    /** The URL that starts the authorization code flow. */
    getAuthorizationUrl(args: AuthorizationUrlArgs): string
    /** Exchanges an authorization code for a token. */
    exchangeCode(args: ExchangeCodeArgs): Promise<OAuthToken>
    /** Exchanges a refresh token for a new token. */
    refreshToken(args: RefreshTokenArgs): Promise<OAuthToken>
    /** Revokes a token. Resolves once the server has accepted it. */
    revokeToken(args: RevokeTokenArgs): Promise<void>
    /** Registers a client. */
    registerClient(args: ClientRegistrationArgs): Promise<ClientRegistration>
}

type Body = Record<string, unknown>

type PostResult = { data: unknown; status: number; headers: Headers }

/**
 * A client for one authorization server's OAuth 2.0 endpoints. The product's
 * own details (the server, its endpoints, the scopes, the default `resource`)
 * come from the SDK.
 *
 * No request is retried: an authorization code works once, and a server may
 * rotate a refresh token on first use. Nor is a redirect followed, as it
 * would send the body, client secret and tokens included, wherever it led: a
 * redirect rejects like an error status.
 *
 * An error status rejects with an `ApiRequestError` whose message is the
 * server's `error_description`, else its `error`, else `Request failed with
 * status N`, and a request that got no response with a `NetworkError`, each
 * through `createError`. Aborting `signal` rejects with the signal's reason.
 */
export function createOAuthClient(options: OAuthClientOptions): OAuthClient {
    const fetch = options.fetch ?? getDefaultFetch()
    const api = createApiClient({
        baseUrl: options.baseUrl,
        fetch: (url, init) => fetch(url, { ...init, redirect: 'manual' }),
        timeout: options.timeout,
        retry: false,
        defaultHeaders: { Accept: 'application/json' },
    })
    const createError: ErrorFactory = options.createError ?? ((error) => error)
    const bodyType = options.bodyType ?? 'form'

    function endpointUrl(name: keyof OAuthEndpoints): string {
        const endpoint = options.endpoints[name]
        if (endpoint === undefined) {
            throw new ArgumentError(`The OAuth client has no ${name} endpoint`)
        }
        return resolveEndpoint(options.baseUrl, endpoint)
    }

    async function post(
        endpoint: keyof OAuthEndpoints,
        body: Body,
        args: {
            bodyType: 'json' | 'form'
            headers?: Record<string, string>
            signal?: AbortSignal
            ignoreResponseBody?: boolean
        },
    ): Promise<PostResult> {
        // Split at the origin rather than passed whole as the base URL, which
        // would lose a trailing slash the endpoint is configured with.
        const url = new URL(endpointUrl(endpoint))
        try {
            return await api.requestWithResponse({
                method: 'POST',
                baseUrl: url.origin,
                path: `${url.pathname}${url.search}`,
                body,
                bodyType: args.bodyType,
                headers: args.headers,
                signal: args.signal,
                ignoreResponseBody: args.ignoreResponseBody,
            })
        } catch (error) {
            if (error === args.signal?.reason || !(error instanceof ApiRequestError)) throw error
            throw createError(error instanceof NetworkError ? error : describe(error, endpoint))
        }
    }

    /**
     * The error for a successful response without the field that makes it
     * one. Its body isn't kept as `responseData`: it can hold a refresh token
     * or a client secret, which would end up wherever the error is logged.
     */
    function missingField(message: string, response: PostResult): Error {
        return createError(
            new ApiRequestError(message, {
                httpStatusCode: response.status,
                headers: response.headers,
            }),
        )
    }

    async function requestToken(body: Body, signal: AbortSignal | undefined): Promise<OAuthToken> {
        const response = await post('token', body, { bodyType, signal })
        const data = asRecord(response.data)
        const accessToken = optionalString(data?.access_token)
        if (accessToken === undefined) {
            throw missingField('The token response carried no access token', response)
        }
        return {
            accessToken,
            tokenType: optionalString(data?.token_type),
            expiresIn: typeof data?.expires_in === 'number' ? data.expires_in : undefined,
            refreshToken: optionalString(data?.refresh_token),
            scope: optionalString(data?.scope),
        }
    }

    return {
        getAuthorizationUrl(args) {
            if (args.scopes.length === 0) throw new ArgumentError('At least one scope is required')
            const url = new URL(endpointUrl('authorize'))
            url.searchParams.set('client_id', args.clientId)
            url.searchParams.set('response_type', 'code')
            url.searchParams.set('scope', args.scopes.join(args.scopeSeparator ?? ' '))
            url.searchParams.set('state', args.state)
            if (args.resource !== undefined) url.searchParams.set('resource', args.resource)
            if (args.redirectUri !== undefined)
                url.searchParams.set('redirect_uri', args.redirectUri)
            if (args.codeChallenge !== undefined) {
                url.searchParams.set('code_challenge', args.codeChallenge)
                url.searchParams.set('code_challenge_method', 'S256')
            }
            return url.href
        },

        exchangeCode: (args) =>
            requestToken(
                {
                    grant_type: 'authorization_code',
                    client_id: args.clientId,
                    client_secret: args.clientSecret,
                    code: args.code,
                    redirect_uri: args.redirectUri,
                    code_verifier: args.codeVerifier,
                    resource: args.resource,
                },
                args.signal,
            ),

        refreshToken: (args) =>
            requestToken(
                {
                    grant_type: 'refresh_token',
                    client_id: args.clientId,
                    client_secret: args.clientSecret,
                    refresh_token: args.refreshToken,
                    resource: args.resource,
                },
                args.signal,
            ),

        async revokeToken(args) {
            const body = { token: args.token, token_type_hint: args.tokenTypeHint }
            if (args.clientSecret === undefined) {
                await post(
                    'revoke',
                    { ...body, client_id: args.clientId },
                    { bodyType, signal: args.signal, ignoreResponseBody: true },
                )
                return
            }
            // The credentials are joined as they are rather than form-encoded
            // first, which is what the servers the SDKs use decode.
            const credentials = toBase64(
                new TextEncoder().encode(`${args.clientId}:${args.clientSecret}`),
            )
            await post('revoke', body, {
                bodyType,
                headers: { Authorization: `Basic ${credentials}` },
                signal: args.signal,
                ignoreResponseBody: true,
            })
        },

        async registerClient(args) {
            const { signal, scope, ...metadata } = args
            const response = await post(
                'registration',
                snakeCaseKeys({ ...metadata, scope: scope?.join(' ') }) as Body,
                { bodyType: 'json', signal },
            )
            const data = asRecord(response.data)
            if (optionalString(data?.client_id) === undefined) {
                throw missingField('The registration response carried no client_id', response)
            }
            const {
                scope: grantedScope,
                clientIdIssuedAt,
                clientSecretExpiresAt,
                ...rest
            } = camelCaseKeys(data) as Record<string, unknown>
            // Set only when the server sent them, so a field it left out stays absent.
            const registration: Record<string, unknown> = rest
            if (typeof grantedScope === 'string') {
                registration.scope = grantedScope.split(' ').filter((code) => code !== '')
            }
            const issuedAt = toDate(clientIdIssuedAt)
            if (issuedAt) registration.clientIdIssuedAt = issuedAt
            const expiresAt = clientSecretExpiresAt === 0 ? null : toDate(clientSecretExpiresAt)
            if (expiresAt !== undefined) registration.clientSecretExpiresAt = expiresAt
            // `client_id` was checked above.
            return registration as ClientRegistration
        },
    }
}

/**
 * The error with the server's own description of what went wrong, when it gave
 * one, or saying the request was redirected.
 */
function describe(error: ApiRequestError, endpoint: keyof OAuthEndpoints): ApiRequestError {
    const status = error.httpStatusCode ?? 200
    // A browser hides a redirect behind status 0.
    const redirected = status === 0 || (status >= 300 && status < 400)
    const data = asRecord(error.responseData)
    const message = redirected
        ? `The ${endpoint} endpoint redirected the request, which isn't followed`
        : (optionalString(data?.error_description) ?? optionalString(data?.error))
    if (message === undefined) return error
    return new ApiRequestError(message, {
        httpStatusCode: error.httpStatusCode,
        responseData: error.responseData,
        headers: error.headers,
    })
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : undefined
}

function optionalString(value: unknown): string | undefined {
    return typeof value === 'string' && value !== '' ? value : undefined
}

/** A timestamp in seconds as a date. */
function toDate(seconds: unknown): Date | undefined {
    return typeof seconds === 'number' ? new Date(seconds * 1000) : undefined
}
