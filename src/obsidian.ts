import { fromCustomFetch, type Fetch } from './fetch.js'
import { untilAborted } from './timeout.js'

/** The request Obsidian's `requestUrl` takes, as the `obsidian` package declares it. */
export type ObsidianRequestUrlParam = {
    url: string
    method?: string
    contentType?: string
    body?: string | ArrayBuffer
    headers?: Record<string, string>
    throw?: boolean
}

/** The response Obsidian's `requestUrl` resolves to. */
export type ObsidianRequestUrlResponse = {
    status: number
    headers: Record<string, string>
    arrayBuffer: ArrayBuffer
    json: unknown
    text: string
}

/** Obsidian's `requestUrl`, or anything with its signature. */
export type ObsidianRequestUrl = (
    request: ObsidianRequestUrlParam,
) => Promise<ObsidianRequestUrlResponse>

/**
 * A {@link Fetch} that sends requests through Obsidian's `requestUrl`, which
 * isn't held to the browser's CORS rules the way a plugin's `fetch` is. Pass
 * `requestUrl` in, so this package doesn't depend on `obsidian`:
 *
 * @example
 * ```ts
 * import { requestUrl } from 'obsidian'
 *
 * const fetch = fromObsidianRequestUrl(requestUrl)
 * ```
 *
 * As with `fetch`, an error status resolves like any other response, and a
 * request that gets no response rejects with a `TypeError` saying
 * `fetch failed`, with Obsidian's error as its `cause`, so retries and
 * `isNetworkError` treat it as a network failure.
 *
 * `requestUrl` can't be cancelled. Aborting `signal` rejects the request at
 * once while Obsidian finishes it in the background, and `timeout` is left to
 * `withTimeout`, which the API client applies.
 *
 * `requestUrl` also follows redirects itself, with no way to stop it, so
 * `redirect: 'manual'` has no effect. A client's `download()` through it can't
 * drop the token at a redirect to another origin: Obsidian decides what goes
 * on. Don't send the token (`auth: false`) to a URL that redirects elsewhere.
 */
export function fromObsidianRequestUrl(requestUrl: ObsidianRequestUrl): Fetch {
    return fromCustomFetch(async (url, init = {}) => {
        const signal = init.signal ?? undefined
        if (signal?.aborted) throw signal.reason
        const headers = Object.fromEntries(new Headers(init.headers))
        const { body, contentType } = await encodeBody(init.body)
        // Obsidian rejects with its own errors, such as Electron's
        // `net::ERR_INTERNET_DISCONNECTED`, which the core wouldn't recognise as
        // network failures.
        const sending = requestUrl({
            url,
            method: init.method ?? 'GET',
            headers,
            body,
            // The type the body brings, such as multipart with its boundary,
            // unless the caller set one.
            contentType: headers['content-type'] === undefined ? contentType : undefined,
            throw: false,
        }).catch((error: unknown) => {
            throw new TypeError('fetch failed', { cause: error })
        })
        const response = await (signal ? untilAborted(sending, signal) : sending)
        return {
            ok: response.status >= 200 && response.status < 300,
            status: response.status,
            statusText: '',
            headers: response.headers,
            text: async () => response.text,
            // Obsidian parses `json` when it is read, and throws on a body that
            // isn't JSON: reading it in an async function turns that into a rejection.
            json: async () => response.json,
            arrayBuffer: async () => response.arrayBuffer,
        }
    })
}

/**
 * The body as the string or ArrayBuffer `requestUrl` takes, with the content
 * type `fetch` would give it. Anything else, such as FormData, a Blob or a
 * typed array, is encoded the way `fetch` would encode it.
 */
async function encodeBody(
    body: RequestInit['body'],
): Promise<{ body?: string | ArrayBuffer; contentType?: string }> {
    if (body === null || body === undefined) return {}
    if (typeof body === 'string') return { body, contentType: 'text/plain;charset=UTF-8' }
    if (body instanceof ArrayBuffer) return { body }
    const encoded = new Response(body)
    return {
        body: await encoded.arrayBuffer(),
        contentType: encoded.headers.get('content-type') ?? undefined,
    }
}
