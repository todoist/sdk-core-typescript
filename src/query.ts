/**
 * How an array value goes into a query string. The APIs disagree:
 *
 * - `json`: `ids=["a","b"]`
 * - `comma`: `ids=a,b`
 * - `repeat`: `ids=a&ids=b`
 *
 * (Shown unencoded: the query string percent-encodes `[`, `"` and `,`.)
 */
export type ArrayFormat = 'json' | 'comma' | 'repeat'

export type QueryParams = Record<string, unknown>

export type SerializeQueryOptions = {
    arrayFormat: ArrayFormat
}

/**
 * Serialises query parameters, leaving out any that are `null` or `undefined`.
 *
 * Strings, numbers and booleans go in as text and a `Date` as its ISO string.
 * Arrays follow `arrayFormat`, and any other object is sent as JSON.
 *
 * @returns The query string, without a leading `?`. Empty when nothing is left.
 */
export function serializeQuery(params: QueryParams, options: SerializeQueryOptions): string {
    const query = new URLSearchParams()
    for (const [key, value] of Object.entries(params)) {
        if (value === null || value === undefined) continue
        if (Array.isArray(value)) {
            appendArray(query, key, value, options.arrayFormat)
        } else {
            query.append(key, toQueryValue(value))
        }
    }
    return query.toString()
}

/**
 * Adds query parameters to a URL that may already have a query string or a
 * fragment. The URL is otherwise left as it is: parsing it with `URL` would
 * re-encode an existing query string.
 *
 * @returns The URL unchanged when every parameter is left out.
 */
export function appendQuery(
    url: string,
    params: QueryParams,
    options: SerializeQueryOptions,
): string {
    const query = serializeQuery(params, options)
    if (query === '') return url
    const hashIndex = url.indexOf('#')
    const beforeHash = hashIndex === -1 ? url : url.slice(0, hashIndex)
    const hash = hashIndex === -1 ? '' : url.slice(hashIndex)
    let separator = '&'
    if (!beforeHash.includes('?')) separator = '?'
    else if (beforeHash.endsWith('?') || beforeHash.endsWith('&')) separator = ''
    return `${beforeHash}${separator}${query}${hash}`
}

function appendArray(
    query: URLSearchParams,
    key: string,
    values: readonly unknown[],
    arrayFormat: ArrayFormat,
): void {
    switch (arrayFormat) {
        case 'json':
            query.append(key, JSON.stringify(presentValues(values)))
            return
        case 'comma':
            query.append(key, presentValues(values).map(toQueryValue).join(','))
            return
        case 'repeat':
            for (const item of presentValues(values)) {
                query.append(key, toQueryValue(item))
            }
            return
    }
}

function presentValues(values: readonly unknown[]): unknown[] {
    return values.filter((item) => item !== null && item !== undefined)
}

function toQueryValue(value: unknown): string {
    if (value instanceof Date) return value.toISOString()
    if (typeof value === 'object') return JSON.stringify(value)
    return String(value)
}
