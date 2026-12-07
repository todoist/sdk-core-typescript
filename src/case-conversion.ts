import camelcase from 'camelcase'

/** Field names, as the API spells them (snake_case). */
export type FieldNames = ReadonlySet<string> | readonly string[]

export type KeyConversionOptions = {
    /**
     * Fields whose value crosses unconverted, at any depth. Only the field's
     * own name is converted. For values keyed by data rather than by field
     * names, such as a map of IDs to positions, or settings holding attributes
     * the SDK doesn't know.
     */
    verbatimKeys?: FieldNames
    /**
     * Fields of the top-level object whose value is a map keyed by identifiers,
     * such as IDs or UUIDs. The identifiers are kept as they are; each entry's
     * value is still converted.
     */
    opaqueKeyMaps?: FieldNames
}

/**
 * Converts snake_case keys to camelCase, deeply. Only plain objects and arrays
 * are walked: a `Date`, `Blob`, typed array or class instance is returned as
 * it is.
 *
 * A key with any non-ASCII character, such as an emoji in a reactions map, is
 * data rather than a field name and is kept as received.
 */
export function camelCaseKeys(value: unknown, options: KeyConversionOptions = {}): unknown {
    return convertKeys(value, toCamelCase, 'original', options, true)
}

/**
 * Converts camelCase keys to snake_case, deeply. Only plain objects and arrays
 * are walked: a `Date`, `Blob`, typed array or class instance is returned as
 * it is, so it can still be serialised or uploaded.
 *
 * A key that is already snake_case is left as it is, as is a key with any
 * non-ASCII character.
 */
export function snakeCaseKeys(value: unknown, options: KeyConversionOptions = {}): unknown {
    return convertKeys(value, toSnakeCase, 'converted', options, true)
}

// API field names are ASCII. A key with anything else in it is data, and
// converting it would change it: camel-casing lowercases its first letter,
// which turns the circled M emoji (`\u24C2\uFE0F`) into a different one
// (`\u24DC\uFE0F`) that the API doesn't accept back.
const NON_ASCII = /[\u0080-\uFFFF]/

function toCamelCase(key: string): string {
    if (NON_ASCII.test(key)) return key
    // Field names aren't text in the user's language. With the host's locale, a
    // Turkish or Azerbaijani browser turns `parent_id` into `parentİd`.
    return camelcase(key, { locale: false })
}

function toSnakeCase(key: string): string {
    if (NON_ASCII.test(key)) return key
    return key.replace(/[A-Z]/g, (letter, offset: number) =>
        offset === 0 ? letter.toLowerCase() : `_${letter.toLowerCase()}`,
    )
}

/**
 * Which key names the options: the key as received when converting from the
 * API's case, the converted key when converting to it.
 */
type WireName = 'original' | 'converted'

function convertKeys(
    value: unknown,
    convertKey: (key: string) => string,
    wireName: WireName,
    options: KeyConversionOptions,
    isTopLevel: boolean,
): unknown {
    if (Array.isArray(value)) {
        return value.map((item) => convertKeys(item, convertKey, wireName, options, false))
    }
    if (!isPlainObject(value)) return value

    const convertNested = (nested: unknown) =>
        convertKeys(nested, convertKey, wireName, options, false)

    // Built with `fromEntries`, which defines each key as its own property: assigning
    // a `__proto__` key from a parsed response would replace the object's prototype.
    return Object.fromEntries(
        Object.entries(value).map(([key, entry]) => {
            const convertedKey = convertKey(key)
            const name = wireName === 'original' ? key : convertedKey
            if (includes(options.verbatimKeys, name)) return [convertedKey, entry]
            if (isTopLevel && includes(options.opaqueKeyMaps, name) && isPlainObject(entry)) {
                const entries = Object.entries(entry).map(([id, item]) => [id, convertNested(item)])
                return [convertedKey, Object.fromEntries(entries)]
            }
            return [convertedKey, convertNested(entry)]
        }),
    )
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    if (typeof value !== 'object' || value === null) return false
    const prototype: unknown = Object.getPrototypeOf(value)
    return prototype === Object.prototype || prototype === null
}

function includes(names: FieldNames | undefined, name: string): boolean {
    if (names === undefined) return false
    return 'has' in names ? names.has(name) : names.includes(name)
}
