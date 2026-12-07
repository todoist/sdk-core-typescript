import { ArgumentError } from './errors.js'

/**
 * Encodes a caller-supplied value (an ID, a name) for use as one URL path segment.
 *
 * Without this, a value such as `../projects/123` would be joined into the path
 * as-is and the URL would resolve to a different endpoint. `encodeURIComponent`
 * escapes `/`, `?`, `#` and `%`, but leaves `.` alone, so the dot segments `.`
 * and `..` (and the empty segment) are rejected outright. `,` is kept literal,
 * as it is a valid path character and joins lists of IDs.
 *
 * @throws {ArgumentError} When the value is empty, `.` or `..`.
 */
export function encodePathSegment(segment: string): string {
    if (segment === '' || segment === '.' || segment === '..') {
        throw new ArgumentError(`Invalid path segment: "${segment}"`)
    }
    return encodeURIComponent(segment).replace(/%2C/gi, ',')
}

/**
 * Builds a relative path from an endpoint and the values that follow it.
 *
 * The endpoint is the SDK's own and is used as-is (it may contain `/`). Every
 * segment after it is encoded with {@link encodePathSegment}, so an ID can never
 * address another resource.
 *
 * @example
 * ```ts
 * buildPath('tasks', taskId, 'close') // 'tasks/6X7rM8997g3RQmvh/close'
 * ```
 */
export function buildPath(endpoint: string, ...segments: string[]): string {
    return [endpoint, ...segments.map(encodePathSegment)].join('/')
}

/**
 * Joins a base URL and a relative path, keeping the base URL's own path.
 *
 * `new URL('/tasks', 'https://example.com/api/v1/')` drops `/api/v1`, which
 * breaks a base URL behind a proxy or installed under a sub-path. This keeps it,
 * whether or not the base ends in `/` and the path starts with one.
 *
 * @example
 * ```ts
 * joinUrl('https://example.com/api/v1', '/tasks') // 'https://example.com/api/v1/tasks'
 * ```
 */
export function joinUrl(baseUrl: string, path: string): string {
    const base = baseUrl.replace(/\/+$/, '')
    const relative = path.replace(/^\/+/, '')
    return relative === '' ? base : `${base}/${relative}`
}

/**
 * An endpoint as a full URL: an `http:` or `https:` URL as it is, and a path
 * joined onto `baseUrl` with {@link joinUrl}.
 */
export function resolveEndpoint(baseUrl: string, endpoint: string): string {
    return /^https?:\/\//i.test(endpoint) ? endpoint : joinUrl(baseUrl, endpoint)
}
