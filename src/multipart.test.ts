import { ArgumentError } from './errors.js'
import { createMultipartBody, MultipartBody, toFilePart, type FilePart } from './multipart.js'

function streamOf(...chunks: string[]): ReadableStream<Uint8Array> {
    const encoder = new TextEncoder()
    return new ReadableStream({
        start(controller) {
            for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
            controller.close()
        },
    })
}

function boundaryOf(multipart: MultipartBody): string {
    const match = /^multipart\/form-data; boundary=(.+)$/.exec(multipart.contentType)
    if (!match) throw new Error(`Not a multipart content type: ${multipart.contentType}`)
    return match[1]
}

async function textOf(multipart: MultipartBody): Promise<string> {
    return new Response(multipart.body).text()
}

/** The body as a platform `FormData` parser reads it. */
async function parse(multipart: MultipartBody): Promise<FormData> {
    return new Response(multipart.body, {
        headers: { 'Content-Type': multipart.contentType },
    }).formData()
}

describe('toFilePart', () => {
    it('takes a File’s name, type and size', () => {
        const file = new File(['hello'], 'notes.txt', { type: 'text/plain' })

        expect(toFilePart(file)).toEqual({
            content: file,
            name: 'notes.txt',
            type: 'text/plain',
            size: 5,
        })
    })

    it('names a Blob `upload` and infers no type for it', () => {
        const blob = new Blob(['hello'])

        expect(toFilePart(blob)).toEqual({
            content: blob,
            name: 'upload',
            type: 'application/octet-stream',
            size: 5,
        })
    })

    it('prefers the given name and type, and infers a type from the given name', () => {
        const file = new File(['hello'], 'notes.txt', { type: 'text/plain' })

        expect(toFilePart(file, { fileName: 'report.md', contentType: 'text/x-custom' })).toEqual(
            expect.objectContaining({ name: 'report.md', type: 'text/x-custom' }),
        )
        expect(toFilePart(new Blob(['hello']), { fileName: 'Photo.PNG' }).type).toBe('image/png')
    })

    it('turns bytes into a Blob of the same bytes', async () => {
        const part = toFilePart(new Uint8Array([1, 2, 3]), { fileName: 'data.bin' })

        expect(part.name).toBe('data.bin')
        expect(part.type).toBe('application/octet-stream')
        expect(part.size).toBe(3)
        expect(part.content).toBeInstanceOf(Blob)
        expect(new Uint8Array(await (part.content as Blob).arrayBuffer())).toEqual(
            new Uint8Array([1, 2, 3]),
        )
    })

    it('takes only the bytes a view covers, as in a pooled Node Buffer', async () => {
        const bytes = new Uint8Array([9, 1, 2, 3, 9]).subarray(1, 4)

        const part = toFilePart(bytes, { fileName: 'data.bin' })

        expect(part.size).toBe(3)
        expect(new Uint8Array(await (part.content as Blob).arrayBuffer())).toEqual(
            new Uint8Array([1, 2, 3]),
        )
        expect(
            await (toFilePart(Buffer.from('hello'), { fileName: 'a.txt' }).content as Blob).text(),
        ).toBe('hello')
    })

    it('keeps a stream as it is, with no size', () => {
        const stream = streamOf('hello')

        expect(toFilePart(stream, { fileName: 'archive.zip' })).toEqual({
            content: stream,
            name: 'archive.zip',
            type: 'application/zip',
            size: undefined,
        })
    })

    it.each([
        ['bytes', () => new Uint8Array([1])],
        ['a stream', () => streamOf('a')],
    ])('requires a file name for %s', (_, file) => {
        expect(() => toFilePart(file())).toThrow(
            new ArgumentError('fileName is required when uploading bytes or a stream'),
        )
    })

    it.each([
        ['a string', 'hello'],
        ['an ArrayBuffer', new ArrayBuffer(1)],
        ['a Node-style stream', { pipe: () => undefined }],
    ])('rejects %s', (_, file) => {
        expect(() => toFilePart(file as never, { fileName: 'a.txt' })).toThrow(
            new ArgumentError(
                'Unsupported file to upload: expected a Blob, a Uint8Array or a ReadableStream',
            ),
        )
    })

    it.each(['notes', 'notes.unknown', 'archive.', 'x.constructor', 'x.__proto__', 'x.toString'])(
        'falls back to application/octet-stream for %s',
        (fileName) => {
            expect(toFilePart(new Blob(['a']), { fileName }).type).toBe('application/octet-stream')
        },
    )

    it.each(['text/plain\r\nX-Injected: 1', 'text/plaîn'])(
        'rejects the content type %j',
        (contentType) => {
            expect(() => toFilePart(new Blob(['a']), { contentType })).toThrow(ArgumentError)
        },
    )
})

describe('createMultipartBody', () => {
    // A presigned S3 POST ignores any field after the file, so the file goes last.
    it('lays out the fields, then the file, with null and undefined left out', async () => {
        const multipart = createMultipartBody({
            file: toFilePart(new File(['hello'], 'notes.txt', { type: 'text/plain' })),
            fields: {
                project_id: '42',
                file_size: 5,
                is_public: false,
                skipped: undefined,
                cleared: null,
            },
        })
        const boundary = boundaryOf(multipart)

        expect(multipart).toBeInstanceOf(MultipartBody)
        expect(multipart.body).toBeInstanceOf(Blob)
        expect(await textOf(multipart)).toBe(
            [
                `--${boundary}`,
                'Content-Disposition: form-data; name="project_id"',
                '',
                '42',
                `--${boundary}`,
                'Content-Disposition: form-data; name="file_size"',
                '',
                '5',
                `--${boundary}`,
                'Content-Disposition: form-data; name="is_public"',
                '',
                'false',
                `--${boundary}`,
                'Content-Disposition: form-data; name="file"; filename="notes.txt"',
                'Content-Type: text/plain',
                '',
                'hello',
                `--${boundary}--`,
                '',
            ].join('\r\n'),
        )
    })

    it('is read by a FormData parser, the file field named as asked', async () => {
        const multipart = createMultipartBody({
            file: toFilePart(new Uint8Array([0, 255, 13, 10]), { fileName: 'raw.bin' }),
            fileField: 'attachment',
            fields: { note: 'Hello' },
        })

        const form = await parse(multipart)

        const file = form.get('attachment') as File
        expect(file.name).toBe('raw.bin')
        expect(file.type).toBe('application/octet-stream')
        expect(new Uint8Array(await file.arrayBuffer())).toEqual(new Uint8Array([0, 255, 13, 10]))
        expect(form.get('note')).toBe('Hello')
    })

    it('escapes quotes and line breaks in names, so a name cannot add a header', async () => {
        const multipart = createMultipartBody({
            file: toFilePart(new Blob(['a']), { fileName: 'a"b\r\nX-Injected: 1.txt' }),
            fields: { 'note"\r\n': 'x' },
        })

        const text = await textOf(multipart)

        expect(text).toContain('filename="a%22b%0D%0AX-Injected: 1.txt"')
        expect(text).toContain('name="note%22%0D%0A"')
        expect(text).not.toContain('\r\nX-Injected')
    })

    it('rejects a hand-built part whose type would break the part header', () => {
        const file: FilePart = {
            content: new Blob(['a']),
            name: 'a.txt',
            type: 'text/plain\r\nX-Injected: 1',
            size: 1,
        }

        expect(() => createMultipartBody({ file })).toThrow(ArgumentError)
    })

    it('uses a new boundary for each body', () => {
        const file = toFilePart(new Blob(['a']))

        expect(boundaryOf(createMultipartBody({ file }))).not.toBe(
            boundaryOf(createMultipartBody({ file })),
        )
    })

    it('streams a stream file between the same head and tail a Blob gets', async () => {
        const fromStream = createMultipartBody({
            file: toFilePart(streamOf('hel', 'lo'), {
                fileName: 'notes.txt',
                contentType: 'text/plain',
            }),
            fields: { note: 'Hello' },
        })

        expect(fromStream.body).toBeInstanceOf(ReadableStream)
        const form = await parse(fromStream)
        const file = form.get('file') as File
        expect(file.name).toBe('notes.txt')
        expect(file.type).toBe('text/plain')
        expect(await file.text()).toBe('hello')
        expect(form.get('note')).toBe('Hello')
    })

    it('leaves the file’s stream unlocked until the body is read', async () => {
        const source = new ReadableStream<Uint8Array>()

        createMultipartBody({ file: toFilePart(source, { fileName: 'a.bin' }) })
        await new Promise((resolve) => setTimeout(resolve, 0))

        expect(source.locked).toBe(false)
    })

    it.each([
        ['before', false],
        ['after', true],
    ])('cancels the file’s stream when the body is cancelled %s it is read', async (_, read) => {
        const cancel = vi.fn()
        const source = new ReadableStream<Uint8Array>({ cancel })
        const body = createMultipartBody({ file: toFilePart(source, { fileName: 'a.bin' }) })
            .body as ReadableStream<Uint8Array>
        const reader = body.getReader()
        if (read) await reader.read()
        const reason = new Error('Upload cancelled')

        await reader.cancel(reason)

        expect(cancel).toHaveBeenCalledWith(reason)
    })

    it('errors the body when the file’s stream fails', async () => {
        const failure = new Error('disk read failed')
        const source = new ReadableStream<Uint8Array>({
            pull(controller) {
                controller.error(failure)
            },
        })
        const multipart = createMultipartBody({
            file: toFilePart(source, { fileName: 'a.bin' }),
        })

        await expect(textOf(multipart)).rejects.toBe(failure)
    })
})
