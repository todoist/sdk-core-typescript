import type { Dispatcher } from 'undici'
import type { Fetch } from './fetch.js'

export type DefaultFetchOptions = {
    /**
     * How long an idle connection stays open for the next request, in
     * milliseconds. Undici's default when unset. A CLI sets 1 so its process can
     * exit as soon as the last request is done, rather than wait for idle
     * sockets to close.
     */
    keepAliveTimeout?: number
}

type NodeTransport = {
    dispatcher: Dispatcher
    fetch: Fetch
}

// One transport per keep-alive setting, shared by every client that asks for it,
// so their requests share a connection pool.
const transports = new Map<number | undefined, Promise<NodeTransport>>()

// How many callers have routed the default fetch to the global `fetch`. A count
// rather than a flag, so one caller undoing its routing leaves another's in place.
let globalFetchRoutes = 0

/**
 * The fetch the core uses when an SDK isn't given one.
 *
 * In Node it is undici's `fetch` with a dispatcher that honours the
 * `HTTP_PROXY`, `HTTPS_PROXY` and `NO_PROXY` environment variables and decodes
 * gzip, deflate, br and zstd bodies. Undici is loaded on the first request, so
 * browser bundles leave it out. Everywhere else it is the global `fetch`.
 */
export function getDefaultFetch(options: DefaultFetchOptions = {}): Fetch {
    const { keepAliveTimeout } = options
    return async (url, init) => {
        if (globalFetchRoutes > 0 || !isNodeEnvironment()) return globalThis.fetch(url, init)
        const transport = await getNodeTransport(keepAliveTimeout)
        return transport.fetch(url, init)
    }
}

/**
 * Closes the connections the default fetch holds open. A later request opens
 * new ones.
 */
export async function closeDefaultTransports(): Promise<void> {
    const pending = [...transports.values()]
    transports.clear()
    await Promise.all(
        pending.map((transport) =>
            transport.then(
                ({ dispatcher }) => dispatcher.close(),
                () => undefined,
            ),
        ),
    )
}

/**
 * Sends the default fetch's requests through the global `fetch` in Node too,
 * instead of undici's own, until the returned function is called. Request
 * mocks such as msw, and spies on `globalThis.fetch`, only see the global one.
 */
export function routeDefaultFetchToGlobal(): () => void {
    globalFetchRoutes += 1
    let routed = true
    return () => {
        if (!routed) return
        routed = false
        globalFetchRoutes -= 1
    }
}

function getNodeTransport(keepAliveTimeout: number | undefined): Promise<NodeTransport> {
    let transport = transports.get(keepAliveTimeout)
    if (!transport) {
        transport = createNodeTransport(keepAliveTimeout)
        transports.set(keepAliveTimeout, transport)
        // A failed load is retried by the next request rather than cached.
        const created = transport
        created.catch(() => {
            if (transports.get(keepAliveTimeout) === created) transports.delete(keepAliveTimeout)
        })
    }
    return transport
}

async function createNodeTransport(keepAliveTimeout: number | undefined): Promise<NodeTransport> {
    const {
        EnvHttpProxyAgent,
        interceptors,
        fetch: undiciFetch,
        FormData: UndiciFormData,
    } = await import('undici')

    const agent = new EnvHttpProxyAgent(
        keepAliveTimeout === undefined
            ? {}
            : { keepAliveTimeout, keepAliveMaxTimeout: keepAliveTimeout },
    )

    // Bun reports a Node version but ships a partial undici, with no
    // `interceptors.decompress` and no `compose`. Its own `fetch` decodes
    // compressed bodies, so it gets the proxy agent alone.
    if (typeof interceptors?.decompress !== 'function') {
        return {
            dispatcher: agent,
            fetch: (url, init) =>
                globalThis.fetch(url, { ...init, dispatcher: agent } as RequestInit),
        }
    }

    // A custom dispatcher on Node's `fetch` strips `content-encoding` without
    // decoding the body, so the decompress interceptor has to do it. It must be
    // paired with undici's own `fetch` rather than the global one, which comes
    // from the undici build inside Node: across two builds the body is decoded
    // twice and the request fails mid-stream with `terminated`.
    const decompress = suppressExperimentalWarnings(() => interceptors.decompress())
    const dispatcher = agent.compose(decompress)
    // undici's `fetch` takes the same options as the global one at runtime, with
    // its own types.
    const fetchWithUndici = undiciFetch as unknown as typeof globalThis.fetch

    return {
        dispatcher,
        fetch: (url, init = {}) => {
            const body =
                init.body instanceof FormData && !(init.body instanceof UndiciFormData)
                    ? toUndiciFormData(init.body, UndiciFormData)
                    : init.body
            return fetchWithUndici(url, { ...init, body, dispatcher } as RequestInit)
        },
    }
}

/**
 * `body`'s entries in undici's own `FormData`. Undici's `fetch` sends only its
 * own class as multipart: the global one, from the undici build inside Node,
 * goes out as the text `[object FormData]`.
 */
function toUndiciFormData(
    body: FormData,
    UndiciFormData: typeof import('undici').FormData,
): RequestInit['body'] {
    const converted = new UndiciFormData()
    body.forEach((value, name) => {
        converted.append(name, value)
    })
    return converted as unknown as FormData
}

/**
 * Runs `fn` with `ExperimentalWarning`s silenced. Undici emits one the first
 * time `interceptors.decompress()` runs, which would otherwise reach the stderr
 * of every app on its first request.
 *
 * `fn` is synchronous so the window is a single call: no unrelated warning can
 * be emitted, and lost, while it is open. The message isn't matched, as its
 * wording is an undici detail.
 */
export function suppressExperimentalWarnings<T>(fn: () => T): T {
    const originalEmit = process.emitWarning
    process.emitWarning = ((
        warning: string | Error,
        typeOrOptions?: string | { type?: string },
        ...rest: unknown[]
    ): void => {
        const type = typeof typeOrOptions === 'string' ? typeOrOptions : typeOrOptions?.type
        if (type === 'ExperimentalWarning') return
        ;(originalEmit as (...args: unknown[]) => void).call(
            process,
            warning,
            typeOrOptions,
            ...rest,
        )
    }) as typeof process.emitWarning
    try {
        return fn()
    } finally {
        process.emitWarning = originalEmit
    }
}

function isNodeEnvironment(): boolean {
    return typeof process !== 'undefined' && Boolean(process.versions?.node)
}
