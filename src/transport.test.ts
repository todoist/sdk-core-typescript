import { randomBytes } from 'node:crypto'
import { createServer, request as httpRequest, type Server } from 'node:http'
import { connect, type AddressInfo, type Socket } from 'node:net'
import { brotliCompressSync, deflateSync, gzipSync, zstdCompressSync } from 'node:zlib'
import { createApiClient } from './client.js'
import { createMultipartBody, toFilePart } from './multipart.js'
import { TimeoutError, withTimeout } from './timeout.js'
import { closeDefaultTransports, getDefaultFetch, routeDefaultFetchToGlobal } from './transport.js'

// Big enough that a compressed body arrives in more than one chunk.
const PAYLOAD = {
    results: Array.from({ length: 200 }, (_, index) => ({
        id: `item-${index}`,
        content: `Item number ${index}, padded out so the body spans more than one chunk`,
    })),
}

const ENCODERS = {
    gzip: gzipSync,
    deflate: deflateSync,
    br: brotliCompressSync,
    zstd: zstdCompressSync,
} as const

const ENCODED_BODIES = Object.keys(ENCODERS).flatMap((encoding) =>
    ['content-length', 'chunked'].map((framing) => [encoding, framing]),
)

// Random, so it barely compresses and arrives over many socket reads.
const LARGE_TEXT = randomBytes(3 * 1024 * 1024).toString('base64')
const LARGE_GZIPPED = gzipSync(LARGE_TEXT)

// Responses that name a content-encoding but have no body.
const EMPTY_STATUSES: Record<string, number> = {
    '/empty': 200,
    '/no-content': 204,
    '/not-modified': 304,
}

const PROXY_VARIABLES = [
    'http_proxy',
    'HTTP_PROXY',
    'https_proxy',
    'HTTPS_PROXY',
    'no_proxy',
    'NO_PROXY',
]

let server: Server
let baseUrl: string
let lastUpload: { contentType: string | undefined; body: string } | undefined
const serverSockets = new Set<Socket>()
let acceptedConnections = 0

function listen(target: Server): Promise<string> {
    return new Promise((resolve) => {
        target.listen(0, '127.0.0.1', () => {
            resolve(`127.0.0.1:${(target.address() as AddressInfo).port}`)
        })
    })
}

function close(target: Server): Promise<void> {
    target.closeAllConnections()
    return new Promise((resolve) => target.close(() => resolve()))
}

beforeAll(async () => {
    server = createServer((request, response) => {
        const url = new URL(request.url ?? '/', 'http://localhost')

        if (url.pathname === '/upload') {
            const parts: Buffer[] = []
            request.on('data', (part: Buffer) => parts.push(part))
            request.on('end', () => {
                lastUpload = {
                    contentType: request.headers['content-type'],
                    body: Buffer.concat(parts).toString('latin1'),
                }
                response.writeHead(204).end()
            })
            return
        }

        if (url.pathname === '/redirect') {
            response.writeHead(302, { location: url.searchParams.get('to') ?? '/' }).end()
            return
        }

        if (url.pathname === '/whoami') {
            response.writeHead(200, { 'content-type': 'text/plain' })
            response.end(`authorization=${request.headers.authorization ?? 'none'}`)
            return
        }

        if (url.pathname === '/stalled') {
            response.writeHead(200, { 'content-type': 'application/json' })
            response.write('{"results":[')
            return
        }

        const emptyStatus = EMPTY_STATUSES[url.pathname]
        if (emptyStatus !== undefined) {
            response.writeHead(emptyStatus, {
                'content-encoding': 'gzip',
                ...(emptyStatus === 200 ? { 'content-length': '0' } : {}),
            })
            response.end()
            return
        }

        if (url.pathname === '/large') {
            response.writeHead(200, { 'content-type': 'text/plain', 'content-encoding': 'gzip' })
            response.end(LARGE_GZIPPED)
            return
        }

        const encoding = url.searchParams.get('encoding') as keyof typeof ENCODERS | null
        const raw = Buffer.from(JSON.stringify(PAYLOAD))
        const body = encoding ? ENCODERS[encoding](raw) : raw
        const headers = {
            'content-type': 'application/json',
            ...(encoding ? { 'content-encoding': encoding } : {}),
        }
        if (url.searchParams.get('framing') === 'chunked') {
            // With no content-length and two writes, the body goes out in chunks.
            const half = Math.floor(body.length / 2)
            response.writeHead(200, headers)
            response.write(body.subarray(0, half))
            response.end(body.subarray(half))
            return
        }
        response.writeHead(200, { ...headers, 'content-length': String(body.length) })
        response.end(body)
    })
    server.on('connection', (socket) => {
        acceptedConnections++
        serverSockets.add(socket)
        socket.on('close', () => serverSockets.delete(socket))
    })
    baseUrl = `http://${await listen(server)}`
})

afterAll(async () => {
    await close(server)
})

beforeEach(() => {
    // The dispatcher reads the proxy variables when it is created, so each test
    // starts from none, whatever the environment running the tests has set.
    for (const name of PROXY_VARIABLES) vi.stubEnv(name, undefined)
})

afterEach(async () => {
    vi.unstubAllEnvs()
    await closeDefaultTransports()
})

describe('getDefaultFetch in Node', () => {
    it.each(ENCODED_BODIES)('decodes a %s body sent with %s', async (encoding, framing) => {
        const response = await getDefaultFetch()(
            `${baseUrl}/json?encoding=${encoding}&framing=${framing}`,
        )

        expect(response.status).toBe(200)
        expect(await response.json()).toEqual(PAYLOAD)
    })

    it('reads an uncompressed body', async () => {
        const response = await getDefaultFetch()(`${baseUrl}/json`)

        expect(await response.json()).toEqual(PAYLOAD)
    })

    it('decodes a body that arrives over many reads', async () => {
        const response = await getDefaultFetch()(`${baseUrl}/large`)

        expect(await response.text()).toBe(LARGE_TEXT)
    })

    // An empty body isn't valid gzip, so a decoder that doesn't allow for one
    // fails these with `terminated`.
    it.each([
        ['an empty 200', 'GET', '/empty', 200],
        ['a 204', 'GET', '/no-content', 204],
        ['a 304', 'GET', '/not-modified', 304],
        ['a HEAD response', 'HEAD', '/json?encoding=gzip', 200],
    ] as const)('reads %s that names a content-encoding', async (_, method, path, status) => {
        const response = await getDefaultFetch()(`${baseUrl}${path}`, { method })

        expect(response.status).toBe(status)
        expect(await response.text()).toBe('')
    })

    // The global fetch runs on the undici build inside Node, and a dispatcher
    // from another build can hang or fail under it.
    it('sends requests through undici, never the global fetch', async () => {
        const globalFetch = vi.spyOn(globalThis, 'fetch')

        const response = await getDefaultFetch()(`${baseUrl}/json?encoding=gzip`)

        expect(await response.json()).toEqual(PAYLOAD)
        expect(globalFetch).not.toHaveBeenCalled()
    })

    it('sends a global FormData as multipart', async () => {
        const form = new FormData()
        form.append('note', 'Hello')
        form.append('file', new Blob(['file contents'], { type: 'text/plain' }), 'notes.txt')

        const response = await getDefaultFetch()(`${baseUrl}/upload`, {
            method: 'POST',
            body: form,
        })

        expect(response.status).toBe(204)
        expect(lastUpload?.contentType).toMatch(/^multipart\/form-data; boundary=/)
        expect(lastUpload?.body).toContain('name="note"\r\n\r\nHello\r\n')
        expect(lastUpload?.body).toContain(
            'name="file"; filename="notes.txt"\r\nContent-Type: text/plain\r\n\r\nfile contents\r\n',
        )
    })

    it('closes idle connections after keepAliveTimeout', async () => {
        const response = await getDefaultFetch({ keepAliveTimeout: 1 })(`${baseUrl}/json`)
        await response.json()

        await vi.waitFor(() => expect(serverSockets.size).toBe(0), { timeout: 2000 })
    })

    it('closes the open connections, and opens new ones for a later request', async () => {
        const fetch = getDefaultFetch()
        await (await fetch(`${baseUrl}/json`)).json()
        const opened = acceptedConnections

        await closeDefaultTransports()

        // Well before undici's own keep-alive timeout would close them.
        await vi.waitFor(() => expect(serverSockets.size).toBe(0), { timeout: 500 })
        const response = await fetch(`${baseUrl}/json`)
        expect(await response.json()).toEqual(PAYLOAD)
        expect(acceptedConnections).toBe(opened + 1)
    })

    it('times out a stalled body with withTimeout', async () => {
        const response = await withTimeout(getDefaultFetch(), 100)(`${baseUrl}/stalled`)

        await expect(response.text()).rejects.toThrow(new TimeoutError(100))
    })

    it("rejects with the caller's reason when the caller aborts a stalled body", async () => {
        const controller = new AbortController()
        const reason = new Error('Cancelled by the user')
        const response = await getDefaultFetch()(`${baseUrl}/stalled`, {
            signal: controller.signal,
        })
        const reading = response.text()

        controller.abort(reason)

        await expect(reading).rejects.toBe(reason)
    })

    describe('through a proxy', () => {
        let proxy: Server
        let proxyAddress: string
        let proxied: string[]

        beforeAll(async () => {
            proxy = createServer((request, response) => {
                // A plain HTTP request is sent to the proxy with the full URL as its path.
                proxied.push(request.url ?? '')
                const target = new URL(request.url ?? '')
                const upstream = httpRequest(
                    {
                        host: target.hostname,
                        port: target.port,
                        path: `${target.pathname}${target.search}`,
                        method: request.method,
                        headers: request.headers,
                    },
                    (upstreamResponse) => {
                        response.writeHead(
                            upstreamResponse.statusCode ?? 502,
                            upstreamResponse.headers,
                        )
                        upstreamResponse.pipe(response)
                    },
                )
                request.pipe(upstream)
            })
            // Or tunnelled through a CONNECT to the target's host and port.
            proxy.on('connect', (request, clientSocket: Socket, head) => {
                proxied.push(`CONNECT ${request.url}`)
                const [host, port] = (request.url ?? '').split(':')
                const upstream = connect(Number(port), host, () => {
                    clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
                    upstream.write(head)
                    upstream.pipe(clientSocket)
                    clientSocket.pipe(upstream)
                })
                upstream.on('error', () => clientSocket.destroy())
                clientSocket.on('error', () => upstream.destroy())
            })
            proxyAddress = await listen(proxy)
        })

        afterAll(async () => {
            await close(proxy)
        })

        beforeEach(() => {
            proxied = []
        })

        it.each(['http_proxy', 'HTTP_PROXY'])('sends requests through %s', async (name) => {
            vi.stubEnv(name, `http://${proxyAddress}`)

            const response = await getDefaultFetch()(`${baseUrl}/json?encoding=gzip`)

            expect(await response.json()).toEqual(PAYLOAD)
            expect(proxied).toHaveLength(1)
            expect(proxied[0]).toMatch(new RegExp(`${baseUrl.replace('http://', '')}`))
        })

        it('goes direct to a host listed in NO_PROXY', async () => {
            vi.stubEnv('HTTP_PROXY', `http://${proxyAddress}`)
            vi.stubEnv('NO_PROXY', '127.0.0.1')

            const response = await getDefaultFetch()(`${baseUrl}/json`)

            expect(await response.json()).toEqual(PAYLOAD)
            expect(proxied).toEqual([])
        })
    })
})

describe('getDefaultFetch outside Node', () => {
    it('uses the global fetch', async () => {
        vi.stubGlobal('process', undefined)
        const globalFetch = vi.fn(async () => new Response('{"id":"1"}'))
        vi.stubGlobal('fetch', globalFetch)

        try {
            const response = await getDefaultFetch()('https://example.com/tasks', {
                method: 'GET',
            })

            expect(await response.json()).toEqual({ id: '1' })
            expect(globalFetch).toHaveBeenCalledWith('https://example.com/tasks', { method: 'GET' })
        } finally {
            vi.unstubAllGlobals()
        }
    })
})

describe('routeDefaultFetchToGlobal', () => {
    it('sends Node requests through the global fetch until it is undone', async () => {
        const globalFetch = vi.fn(async () => new Response('{"id":"1"}'))
        vi.stubGlobal('fetch', globalFetch)
        const fetch = getDefaultFetch()
        const restore = routeDefaultFetchToGlobal()

        try {
            const routed = await fetch(`${baseUrl}/json`, { method: 'GET' })
            expect(await routed.json()).toEqual({ id: '1' })
            expect(globalFetch).toHaveBeenCalledWith(`${baseUrl}/json`, { method: 'GET' })

            restore()
            const direct = await fetch(`${baseUrl}/json`)
            expect(await direct.json()).toEqual(PAYLOAD)
            expect(globalFetch).toHaveBeenCalledTimes(1)
        } finally {
            restore()
            vi.unstubAllGlobals()
        }
    })

    it('stays routed until every caller has undone it, however often each one does', async () => {
        const globalFetch = vi.fn(async () => new Response('{"id":"1"}'))
        vi.stubGlobal('fetch', globalFetch)
        const fetch = getDefaultFetch()
        const restoreFirst = routeDefaultFetchToGlobal()
        const restoreSecond = routeDefaultFetchToGlobal()

        try {
            restoreFirst()
            restoreFirst()
            await fetch(`${baseUrl}/json`)
            expect(globalFetch).toHaveBeenCalledTimes(1)

            restoreSecond()
            const direct = await fetch(`${baseUrl}/json`)
            expect(await direct.json()).toEqual(PAYLOAD)
            expect(globalFetch).toHaveBeenCalledTimes(1)
        } finally {
            restoreFirst()
            restoreSecond()
            vi.unstubAllGlobals()
        }
    })
})

describe("getDefaultFetch when undici is a stand-in, as Bun's is", () => {
    it('uses the global fetch as it is, and has no dispatcher to close', async () => {
        const standInFetch = vi.fn()
        vi.resetModules()
        vi.doMock('undici', () => ({
            // Bun's agent is an empty shell: it can't dispatch or close.
            EnvHttpProxyAgent: class {},
            fetch: standInFetch,
            FormData,
        }))
        const globalFetch = vi.fn(async () => new Response('{"id":"1"}'))
        vi.stubGlobal('fetch', globalFetch)

        try {
            const transport = await import('./transport.js')
            const response = await transport.getDefaultFetch()('https://example.com/tasks', {
                method: 'GET',
            })

            expect(await response.json()).toEqual({ id: '1' })
            expect(globalFetch).toHaveBeenCalledWith('https://example.com/tasks', { method: 'GET' })
            expect(standInFetch).not.toHaveBeenCalled()
            await expect(transport.closeDefaultTransports()).resolves.toBeUndefined()
        } finally {
            vi.unstubAllGlobals()
            vi.doUnmock('undici')
            vi.resetModules()
        }
    })
})

describe('createApiClient over the default fetch in Node', () => {
    it('uploads a multipart body whose file is a stream', async () => {
        const encoder = new TextEncoder()
        const file = new ReadableStream<Uint8Array>({
            start(controller) {
                controller.enqueue(encoder.encode('file '))
                controller.enqueue(encoder.encode('contents'))
                controller.close()
            },
        })
        const multipart = createMultipartBody({
            file: toFilePart(file, { fileName: 'notes.txt', contentType: 'text/plain' }),
            fields: { note: 'Hello' },
        })

        await createApiClient({ baseUrl }).request({
            method: 'POST',
            path: 'upload',
            body: multipart,
            ignoreResponseBody: true,
        })

        expect(lastUpload?.contentType).toBe(multipart.contentType)
        expect(lastUpload?.body).toContain(
            'filename="notes.txt"\r\nContent-Type: text/plain\r\n\r\nfile contents\r\n',
        )
        expect(lastUpload?.body).toContain('name="note"\r\n\r\nHello\r\n')
    })

    it('follows a redirect itself, keeping the token on its own origin only', async () => {
        const other = createServer((request, response) => {
            response.writeHead(200, { 'content-type': 'text/plain' })
            response.end(`authorization=${request.headers.authorization ?? 'none'}`)
        })
        const otherUrl = `http://${await listen(other)}`
        const client = createApiClient({ baseUrl, token: 'secret' })

        try {
            const sameOrigin = await client.download({
                path: 'redirect',
                query: { to: '/whoami' },
            })
            const otherOrigin = await client.download({
                path: 'redirect',
                query: { to: `${otherUrl}/file` },
            })

            expect(await sameOrigin.text()).toBe('authorization=Bearer secret')
            expect(await otherOrigin.text()).toBe('authorization=none')
        } finally {
            await close(other)
        }
    })
})
