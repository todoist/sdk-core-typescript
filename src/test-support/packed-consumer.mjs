// Run by packed-package.test.ts in a project that installed the packed tarball, so every import
// resolves the way it does in an SDK: through the package's exports, with the undici npm installed
// for it. Prints a JSON report.
import { createServer } from 'node:http'
import { brotliCompressSync, deflateSync, gzipSync, zstdCompressSync } from 'node:zlib'

const warnings = []
process.on('warning', (warning) => warnings.push(`${warning.name}: ${warning.message}`))

// The global fetch runs on the undici build inside Node, so the default fetch must never use it.
let globalFetchCalls = 0
const globalFetch = globalThis.fetch
globalThis.fetch = (...args) => {
    globalFetchCalls++
    return globalFetch(...args)
}

const { closeDefaultTransports, createApiClient, getDefaultFetch } =
    await import('@todoist/sdk-core')
await import('@todoist/sdk-core/oauth')

const PAYLOAD = {
    results: Array.from({ length: 200 }, (_, index) => ({
        id: `item-${index}`,
        content: `Item number ${index}, padded out so the body spans more than one chunk`,
    })),
}

const ENCODERS = {
    identity: (raw) => raw,
    gzip: gzipSync,
    deflate: deflateSync,
    br: brotliCompressSync,
    zstd: zstdCompressSync,
}

let upload

const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost')

    if (url.pathname === '/upload') {
        const parts = []
        request.on('data', (part) => parts.push(part))
        request.on('end', () => {
            upload = {
                contentType: request.headers['content-type'] ?? '',
                body: Buffer.concat(parts).toString('latin1'),
            }
            response.writeHead(204).end()
        })
        return
    }

    if (url.pathname === '/empty') {
        response.writeHead(200, { 'content-encoding': 'gzip', 'content-length': '0' }).end()
        return
    }

    if (url.pathname === '/no-content') {
        response.writeHead(204, { 'content-encoding': 'gzip' }).end()
        return
    }

    const encoding = url.searchParams.get('encoding') ?? 'identity'
    const body = ENCODERS[encoding](Buffer.from(JSON.stringify(PAYLOAD)))
    const headers = {
        'content-type': 'application/json',
        ...(encoding === 'identity' ? {} : { 'content-encoding': encoding }),
    }
    if (url.searchParams.get('framing') === 'chunked') {
        const half = Math.floor(body.length / 2)
        response.writeHead(200, headers)
        response.write(body.subarray(0, half))
        response.end(body.subarray(half))
        return
    }
    response.writeHead(200, { ...headers, 'content-length': String(body.length) })
    response.end(body)
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const baseUrl = `http://127.0.0.1:${server.address().port}`

const failures = []

/** Runs `run`, which returns a problem to report, or nothing when the check passes. */
async function check(name, run) {
    try {
        const problem = await run()
        if (problem) failures.push(`${name}: ${problem}`)
    } catch (error) {
        const cause = error.cause ? ` (${error.cause.code ?? error.cause.message})` : ''
        failures.push(`${name}: ${error.name}: ${error.message}${cause}`)
    }
}

const fetch = getDefaultFetch()

for (const encoding of Object.keys(ENCODERS)) {
    for (const framing of ['content-length', 'chunked']) {
        await check(`a ${encoding} body sent with ${framing}`, async () => {
            const response = await fetch(`${baseUrl}/json?encoding=${encoding}&framing=${framing}`)
            const data = await response.json()
            return data.results?.length === PAYLOAD.results.length ? undefined : 'wrong body'
        })
    }
}

for (const path of ['/empty', '/no-content']) {
    await check(`an empty ${path} body that names a content-encoding`, async () => {
        const text = await (await fetch(`${baseUrl}${path}`)).text()
        return text === '' ? undefined : `read ${JSON.stringify(text)}`
    })
}

await check('a global FormData sent as multipart', async () => {
    const form = new FormData()
    form.append('file', new Blob(['file contents'], { type: 'text/plain' }), 'notes.txt')
    const response = await fetch(`${baseUrl}/upload`, { method: 'POST', body: form })
    if (response.status !== 204) return `status ${response.status}`
    return upload?.contentType.startsWith('multipart/form-data') &&
        upload.body.includes('file contents')
        ? undefined
        : `sent ${upload?.contentType}: ${upload?.body.slice(0, 60)}`
})

await check('a request through createApiClient', async () => {
    const data = await createApiClient({ baseUrl }).request({
        method: 'GET',
        path: 'json',
        query: { encoding: 'gzip' },
    })
    return data.results?.length === PAYLOAD.results.length ? undefined : 'wrong data'
})

await check('closing the open connections', () => closeDefaultTransports())

server.closeAllConnections()
server.close()

console.log(JSON.stringify({ failures, warnings, globalFetchCalls }))
