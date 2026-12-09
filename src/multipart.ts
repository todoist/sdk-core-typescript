import { ArgumentError } from './errors.js'
import { generateRequestId } from './request-id.js'

/**
 * A file to upload: a `Blob` or `File`, raw bytes (a Node `Buffer` is a
 * `Uint8Array`), or a web `ReadableStream` of bytes. Each works in Node and in
 * browsers, so nothing here loads a Node module.
 */
export type UploadFile = Blob | Uint8Array | ReadableStream<Uint8Array>

/** A file ready to go into a multipart body, with its name, type and size resolved. */
export type FilePart = {
    content: Blob | ReadableStream<Uint8Array>
    name: string
    /** The media type sent with the file. */
    type: string
    /** In bytes. `undefined` for a stream, whose length isn't known up front. */
    size: number | undefined
}

export type FilePartOptions = {
    /** Required for bytes and a stream. Defaults to a `File`'s name, then `upload`. */
    fileName?: string
    /**
     * The media type. Defaults to the `Blob`'s type, then one inferred from the
     * file name's extension, then `application/octet-stream`.
     */
    contentType?: string
}

export type MultipartBodyOptions = {
    file: FilePart
    /** The form field the file goes in. Defaults to `file`. */
    fileField?: string
    /** Other form fields, sent before the file with their names as given. `null` and `undefined` are left out. */
    fields?: Record<string, string | number | boolean | null | undefined>
}

/**
 * A `multipart/form-data` request body. Pass it as a client request's `body`,
 * which sends it as it is, with its `Content-Type`.
 */
export class MultipartBody {
    readonly body: Blob | ReadableStream<Uint8Array>
    /** `multipart/form-data` with the body's boundary. */
    readonly contentType: string

    /** @internal Use {@link createMultipartBody}. */
    constructor(body: Blob | ReadableStream<Uint8Array>, contentType: string) {
        this.body = body
        this.contentType = contentType
    }
}

/**
 * Resolves a file's name, media type and size, and turns bytes into a `Blob`.
 *
 * @throws {@link ArgumentError} for anything other than an {@link UploadFile},
 * bytes or a stream without `fileName`, or a media type that can't be written
 * into a header.
 */
export function toFilePart(file: UploadFile, options: FilePartOptions = {}): FilePart {
    if (file instanceof Blob) {
        // Read the name rather than check `instanceof File`, so a File from
        // another realm or from `node:buffer` keeps its name too.
        const blobName = (file as { name?: unknown }).name
        const name = options.fileName || (typeof blobName === 'string' ? blobName : '') || 'upload'
        const type = options.contentType || file.type || contentTypeFromFileName(name)
        return { content: file, name, type: checkedType(type), size: file.size }
    }

    const isBytes = file instanceof Uint8Array
    if (!isBytes && !isReadableStream(file)) {
        throw new ArgumentError(
            'Unsupported file to upload: expected a Blob, a Uint8Array or a ReadableStream',
        )
    }
    if (!options.fileName) {
        throw new ArgumentError('fileName is required when uploading bytes or a stream')
    }
    const name = options.fileName
    const type = checkedType(options.contentType || contentTypeFromFileName(name))
    if (isBytes) {
        // A Blob copies any view at runtime; its types only take one over an
        // `ArrayBuffer`, not a `SharedArrayBuffer`.
        return {
            content: new Blob([file as Uint8Array<ArrayBuffer>]),
            name,
            type,
            size: file.byteLength,
        }
    }
    return { content: file, name, type, size: undefined }
}

/**
 * Lays out a `multipart/form-data` body: the other fields first, then the file
 * part. A presigned S3 POST needs that order: S3 ignores any field after the
 * file, so a policy field sent after it is missing and the upload is refused.
 *
 * The body is a `Blob`, or a stream when the file is one, rather than a
 * `FormData`. A `FormData` only holds a file that is already a `Blob`, so a
 * stream would be read into memory first, and only a `fetch` that knows its
 * class encodes it: undici sends one from another copy of undici, such as
 * Node's global `FormData`, as the text `[object FormData]`. A `Blob` or a
 * stream goes through any `fetch`, a host's own included.
 *
 * A name in a part header is escaped as the platform's `FormData` encoder
 * escapes it (`"`, CR and LF), so a file or field name can't end the header and
 * add one of its own.
 */
export function createMultipartBody(options: MultipartBodyOptions): MultipartBody {
    const { file, fileField = 'file', fields = {} } = options
    const boundary = `----sdk-core-${generateRequestId()}`
    let head = ''
    for (const [name, value] of Object.entries(fields)) {
        if (value === null || value === undefined) continue
        head +=
            `--${boundary}\r\n` +
            `Content-Disposition: form-data; name="${escapeName(name)}"\r\n\r\n` +
            `${String(value)}\r\n`
    }
    head +=
        `--${boundary}\r\n` +
        `Content-Disposition: form-data; name="${escapeName(fileField)}"; filename="${escapeName(file.name)}"\r\n` +
        `Content-Type: ${checkedType(file.type)}\r\n\r\n`
    const tail = `\r\n--${boundary}--\r\n`

    const body =
        file.content instanceof Blob
            ? new Blob([head, file.content, tail])
            : streamAround(head, file.content, tail)
    return new MultipartBody(body, `multipart/form-data; boundary=${boundary}`)
}

/** Checked so that a runtime without streams, where `ReadableStream` is undefined, doesn't throw. */
export function isReadableStream(value: unknown): value is ReadableStream<Uint8Array> {
    return typeof ReadableStream !== 'undefined' && value instanceof ReadableStream
}

function escapeName(value: string): string {
    return value.replace(/"/g, '%22').replace(/\r/g, '%0D').replace(/\n/g, '%0A')
}

/**
 * The media type, once it is known to be safe in a part header: printable
 * ASCII only, so no CR or LF can end the header. Rejected rather than
 * rewritten, so a caller passing something unusable finds out.
 */
function checkedType(type: string): string {
    if (!/^[\x20-\x7e]*$/.test(type)) {
        throw new ArgumentError(
            'contentType must contain only printable ASCII characters, without CR or LF',
        )
    }
    return type
}

/** `head`, then the stream's bytes, then `tail`, read as the request is sent. */
function streamAround(
    head: string,
    content: ReadableStream<Uint8Array>,
    tail: string,
): ReadableStream<Uint8Array> {
    const encoder = new TextEncoder()
    // Taken on the first read rather than now, so a body that is never sent
    // leaves the file's stream unlocked, for the caller to cancel.
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
    return new ReadableStream<Uint8Array>(
        {
            async pull(controller) {
                if (!reader) {
                    reader = content.getReader()
                    controller.enqueue(encoder.encode(head))
                    return
                }
                const { value, done } = await reader.read()
                if (!done) {
                    controller.enqueue(value)
                    return
                }
                controller.enqueue(encoder.encode(tail))
                controller.close()
            },
            cancel(reason) {
                return reader ? reader.cancel(reason) : content.cancel(reason)
            },
        },
        // Nothing is pulled ahead of a read, which would take the reader early.
        { highWaterMark: 0 },
    )
}

const DEFAULT_CONTENT_TYPE = 'application/octet-stream'

function contentTypeFromFileName(fileName: string): string {
    const dot = fileName.lastIndexOf('.')
    const extension = fileName.slice(dot + 1).toLowerCase()
    // Own keys only, so `x.constructor` doesn't find `Object.prototype.constructor`.
    return dot !== -1 && Object.hasOwn(CONTENT_TYPES, extension)
        ? CONTENT_TYPES[extension]
        : DEFAULT_CONTENT_TYPE
}

/** Media types for the extensions commonly attached to tasks and messages. */
const CONTENT_TYPES: Readonly<Record<string, string>> = {
    // Images
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    webp: 'image/webp',
    svg: 'image/svg+xml',
    bmp: 'image/bmp',
    ico: 'image/x-icon',
    tif: 'image/tiff',
    tiff: 'image/tiff',
    heic: 'image/heic',
    heif: 'image/heif',
    avif: 'image/avif',
    // Documents and text
    pdf: 'application/pdf',
    txt: 'text/plain',
    md: 'text/markdown',
    csv: 'text/csv',
    json: 'application/json',
    xml: 'application/xml',
    html: 'text/html',
    htm: 'text/html',
    rtf: 'application/rtf',
    doc: 'application/msword',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    xls: 'application/vnd.ms-excel',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    ppt: 'application/vnd.ms-powerpoint',
    pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    // Archives
    zip: 'application/zip',
    gz: 'application/gzip',
    tar: 'application/x-tar',
    '7z': 'application/x-7z-compressed',
    rar: 'application/vnd.rar',
    // Audio
    mp3: 'audio/mpeg',
    wav: 'audio/wav',
    ogg: 'audio/ogg',
    m4a: 'audio/mp4',
    flac: 'audio/flac',
    aac: 'audio/aac',
    // Video
    mp4: 'video/mp4',
    m4v: 'video/mp4',
    mov: 'video/quicktime',
    avi: 'video/x-msvideo',
    webm: 'video/webm',
    mkv: 'video/x-matroska',
}
