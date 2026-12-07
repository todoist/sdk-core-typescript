/**
 * Request options for a {@link Fetch}: the standard ones, plus the request's
 * timeout in milliseconds. A real `fetch` ignores `timeout` and is stopped by
 * `signal`; a host that can't abort a request uses `timeout` to give up itself.
 */
export type FetchInit = RequestInit & {
    timeout?: number
    /**
     * `half` when the body is a stream, which `fetch` requires for one. Not in
     * every lib's `RequestInit`, so declared here.
     */
    duplex?: 'half'
}

/** The part of a `Response` the SDKs read. */
export type FetchResponse = {
    readonly ok: boolean
    readonly status: number
    readonly statusText: string
    readonly headers: Headers
    /** The body as a stream. `null` when the fetch can't stream it. */
    readonly body: ReadableStream<Uint8Array> | null
    text(): Promise<string>
    json(): Promise<unknown>
    arrayBuffer(): Promise<ArrayBuffer>
}

/**
 * The fetch the core sends requests through. The global `fetch` is one, and so
 * is anything with its signature.
 *
 * It should honour `redirect: 'manual'` as `fetch` does, returning a redirect
 * response rather than following it: the API client's `download()` follows
 * redirects itself so that it can drop credentials at a change of origin.
 */
export type Fetch = (url: string, init?: FetchInit) => Promise<FetchResponse>

/**
 * The response a {@link CustomFetch} resolves to: headers as a plain record,
 * and no body stream.
 */
export type CustomFetchResponse = {
    ok: boolean
    status: number
    statusText: string
    headers: Record<string, string>
    text(): Promise<string>
    json(): Promise<unknown>
    /** Required to read a binary response. Without it, reading one rejects. */
    arrayBuffer?: () => Promise<ArrayBuffer>
}

/**
 * A fetch for hosts whose HTTP client doesn't return a standard `Response`.
 * Like a {@link Fetch}, it should honour `redirect: 'manual'`.
 */
export type CustomFetch = (url: string, options?: FetchInit) => Promise<CustomFetchResponse>

/**
 * Adapts a {@link CustomFetch} to the {@link Fetch} the core sends requests
 * through. The request options, `signal` and `timeout` included, are passed on
 * unchanged.
 */
export function fromCustomFetch(customFetch: CustomFetch): Fetch {
    return async (url, init) => {
        const response = await customFetch(url, init)
        return {
            ok: response.ok,
            status: response.status,
            statusText: response.statusText,
            headers: new Headers(response.headers),
            body: null,
            text: () => response.text(),
            json: () => response.json(),
            arrayBuffer: () =>
                response.arrayBuffer
                    ? response.arrayBuffer()
                    : Promise.reject(
                          new TypeError(
                              'The custom fetch response has no arrayBuffer(), so a binary body cannot be read',
                          ),
                      ),
        }
    }
}

/**
 * Reads a response body: `undefined` when it is empty, the parsed value when it
 * is JSON, and the text otherwise.
 */
export async function readResponseBody(response: Pick<FetchResponse, 'text'>): Promise<unknown> {
    const text = await response.text()
    if (text === '') return undefined
    try {
        return JSON.parse(text)
    } catch {
        return text
    }
}

/**
 * Releases a response without using its body: cancels the stream, or reads and
 * drops the text when the fetch gives no stream, so the connection, and any
 * timer a wrapper such as `withTimeout` holds for it, are freed. A failure is
 * ignored.
 */
export function discardResponseBody(response: Pick<FetchResponse, 'body' | 'text'>): void {
    const discarding = response.body ? response.body.cancel() : response.text()
    discarding.catch(() => undefined)
}
