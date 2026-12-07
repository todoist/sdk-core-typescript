import { fromCustomFetch, type Fetch } from './fetch.js'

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
 * An error status resolves like any other response, as with `fetch`.
 * `requestUrl` can't be cancelled, so it ignores `signal` and `timeout`:
 * wrap it in `withTimeout`, as the API client does, to give up on a request.
 */
export function fromObsidianRequestUrl(requestUrl: ObsidianRequestUrl): Fetch {
    return fromCustomFetch(async (url, init = {}) => {
        const headers = Object.fromEntries(new Headers(init.headers))
        const { body, contentType } = await encodeBody(init.body)
        const response = await requestUrl({
            url,
            method: init.method ?? 'GET',
            headers,
            body,
            // The type a FormData or Blob body brings, such as multipart with
            // its boundary, unless the caller set one.
            contentType: headers['content-type'] === undefined ? contentType : undefined,
            throw: false,
        })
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
 * The body as the string or ArrayBuffer `requestUrl` takes. Anything else,
 * such as FormData, a Blob or a typed array, is encoded the way `fetch` would
 * encode it, along with the content type that brings.
 */
async function encodeBody(
    body: RequestInit['body'],
): Promise<{ body?: string | ArrayBuffer; contentType?: string }> {
    if (body === null || body === undefined) return {}
    if (typeof body === 'string' || body instanceof ArrayBuffer) return { body }
    const encoded = new Response(body)
    return {
        body: await encoded.arrayBuffer(),
        contentType: encoded.headers.get('content-type') ?? undefined,
    }
}
