import { camelCaseKeys, snakeCaseKeys } from './case-conversion.js'

describe('camelCaseKeys', () => {
    it('converts snake_case keys in nested objects and arrays', () => {
        const input = {
            user_id: 1,
            user_data: { first_name: 'Ada', is_active: true },
            recent_items: [{ item_id: 'a', child_order: 1 }, 'plain', 2, null],
        }

        expect(camelCaseKeys(input)).toEqual({
            userId: 1,
            userData: { firstName: 'Ada', isActive: true },
            recentItems: [{ itemId: 'a', childOrder: 1 }, 'plain', 2, null],
        })
    })

    it.each([
        ['_private', '_private'],
        ['FOO_BAR', 'fooBar'],
        ['Item_ID', 'itemId'],
        ['foo-bar', 'fooBar'],
        ['foo__bar', 'fooBar'],
        ['parent_id', 'parentId'],
        ['item_2_id', 'item2Id'],
        ['userId', 'userId'],
    ])('converts %s to %s', (key, expected) => {
        expect(camelCaseKeys({ [key]: 1 })).toEqual({ [expected]: 1 })
    })

    it('converts keys the same way when the host locale is Turkish', () => {
        // camelcase upper-cases through `toLocaleUpperCase()`, which follows the
        // host's locale unless told not to. Node can't change its own default
        // locale, so emulate one whose `i` upper-cases to `İ`.
        const toLocaleUpperCase = String.prototype.toLocaleUpperCase
        const toLocaleLowerCase = String.prototype.toLocaleLowerCase
        vi.spyOn(String.prototype, 'toLocaleUpperCase').mockImplementation(function (
            this: string,
            locales?: Intl.LocalesArgument,
        ) {
            return toLocaleUpperCase.call(this, locales ?? 'tr-TR')
        })
        vi.spyOn(String.prototype, 'toLocaleLowerCase').mockImplementation(function (
            this: string,
            locales?: Intl.LocalesArgument,
        ) {
            return toLocaleLowerCase.call(this, locales ?? 'tr-TR')
        })

        try {
            expect(camelCaseKeys({ parent_id: 1, is_inbox_project: true })).toEqual({
                parentId: 1,
                isInboxProject: true,
            })
        } finally {
            vi.restoreAllMocks()
        }
    })

    it('keeps keys with non-ASCII characters as received', () => {
        const input = {
            reactions: {
                '\u{1F44D}': [1],
                '\u24C2\uFE0F': [2],
                '\u{1F44D}\u{1F3FD}': [3],
                café_id: 4,
            },
        }

        expect(camelCaseKeys(input)).toEqual({
            reactions: {
                '\u{1F44D}': [1],
                '\u24C2\uFE0F': [2],
                '\u{1F44D}\u{1F3FD}': [3],
                café_id: 4,
            },
        })
    })

    it('returns Dates, Blobs, typed arrays and class instances as they are', () => {
        class Point {
            constructor(readonly x_value: number) {}
        }
        const date = new Date('2026-12-07T10:00:00Z')
        const blob = new Blob(['data'])
        const bytes = new Uint8Array([1, 2])
        const point = new Point(1)

        const result = camelCaseKeys({ due_date: date, file_blob: blob, raw_bytes: bytes, point })

        expect(result).toEqual({ dueDate: date, fileBlob: blob, rawBytes: bytes, point })
        const converted = result as Record<string, unknown>
        expect(converted.dueDate).toBe(date)
        expect(converted.fileBlob).toBe(blob)
        expect(converted.rawBytes).toBe(bytes)
        expect(converted.point).toBe(point)
    })

    it('converts objects without a prototype', () => {
        const input = Object.assign(Object.create(null) as object, { child_order: 1 })

        expect(camelCaseKeys(input)).toEqual({ childOrder: 1 })
    })

    it('keeps a __proto__ identifier as its own key rather than as the prototype', () => {
        const input: unknown = JSON.parse('{"user_map": {"__proto__": {"is_admin": true}}}')

        const result = camelCaseKeys(input, { opaqueKeyMaps: ['user_map'] }) as { userMap: object }

        expect(Object.getPrototypeOf(result.userMap)).toBe(Object.prototype)
        expect(Object.entries(result.userMap)).toEqual([['__proto__', { isAdmin: true }]])
    })

    it('returns primitives, null and undefined as they are', () => {
        expect(camelCaseKeys('user_id')).toBe('user_id')
        expect(camelCaseKeys(1)).toBe(1)
        expect(camelCaseKeys(false)).toBe(false)
        expect(camelCaseKeys(null)).toBe(null)
        expect(camelCaseKeys(undefined)).toBe(undefined)
    })

    describe('verbatimKeys', () => {
        it('converts the field name but not its value, at any depth', () => {
            const input = {
                property_settings: { 'field:6Jf8VQXx': { is_visible: true } },
                view_options: [{ property_settings: { due_date: { is_visible: false } } }],
            }

            expect(camelCaseKeys(input, { verbatimKeys: ['property_settings'] })).toEqual({
                propertySettings: { 'field:6Jf8VQXx': { is_visible: true } },
                viewOptions: [{ propertySettings: { due_date: { is_visible: false } } }],
            })
        })

        it('accepts a Set', () => {
            const input = { ids_to_orders: { '6Jf8VQXx': 1 } }

            expect(camelCaseKeys(input, { verbatimKeys: new Set(['ids_to_orders']) })).toEqual({
                idsToOrders: { '6Jf8VQXx': 1 },
            })
        })
    })

    describe('opaqueKeyMaps', () => {
        it('keeps the identifiers a top-level map is keyed by and converts its values', () => {
            const input = {
                temp_id_mapping: { 'temp_a1-b2': '6Jf8VQXx' },
                sync_status: {
                    '9a1c4e2b-uuid': 'ok',
                    'f3b0d1aa-uuid': { error_code: 15, error_tag: 'INVALID_ARGUMENT' },
                },
                day_orders: { '6X7rM8997g3RQmvh': 1 },
            }

            const result = camelCaseKeys(input, {
                opaqueKeyMaps: ['temp_id_mapping', 'sync_status', 'day_orders'],
            })

            expect(result).toEqual({
                tempIdMapping: { 'temp_a1-b2': '6Jf8VQXx' },
                syncStatus: {
                    '9a1c4e2b-uuid': 'ok',
                    'f3b0d1aa-uuid': { errorCode: 15, errorTag: 'INVALID_ARGUMENT' },
                },
                dayOrders: { '6X7rM8997g3RQmvh': 1 },
            })
        })

        it('converts a field of the same name below the top level as usual', () => {
            const input = {
                projects: { '6Jf8VQXx': { child_order: 1 } },
                items: [{ projects: { parent_id: '6Jf8VQXx' } }],
            }

            expect(camelCaseKeys(input, { opaqueKeyMaps: ['projects'] })).toEqual({
                projects: { '6Jf8VQXx': { childOrder: 1 } },
                items: [{ projects: { parentId: '6Jf8VQXx' } }],
            })
        })

        it('converts the entries of a map that is not an object as usual', () => {
            expect(
                camelCaseKeys({ day_orders: [{ item_id: 1 }] }, { opaqueKeyMaps: ['day_orders'] }),
            ).toEqual({ dayOrders: [{ itemId: 1 }] })
        })
    })
})

describe('snakeCaseKeys', () => {
    it('converts camelCase keys in nested objects and arrays', () => {
        const input = {
            userId: 1,
            userData: { firstName: 'Ada', isActive: true },
            recentItems: [{ itemId: 'a', childOrder: 1 }, 'plain', 2, null],
        }

        expect(snakeCaseKeys(input)).toEqual({
            user_id: 1,
            user_data: { first_name: 'Ada', is_active: true },
            recent_items: [{ item_id: 'a', child_order: 1 }, 'plain', 2, null],
        })
    })

    it.each([
        ['parentId', 'parent_id'],
        ['newer_than_ts', 'newer_than_ts'],
        ['_private', '_private'],
        ['FooBar', 'foo_bar'],
        ['userID', 'user_i_d'],
        ['item2Id', 'item2_id'],
    ])('converts %s to %s', (key, expected) => {
        expect(snakeCaseKeys({ [key]: 1 })).toEqual({ [expected]: 1 })
    })

    it('keeps keys with non-ASCII characters as they are', () => {
        expect(
            snakeCaseKeys({ reactions: { '\u{1F44D}': [1], '\u24C2\uFE0F': [2], caféId: 3 } }),
        ).toEqual({
            reactions: { '\u{1F44D}': [1], '\u24C2\uFE0F': [2], caféId: 3 },
        })
    })

    it('returns Dates and Blobs as they are, so a Date is still sent as its ISO string', () => {
        const date = new Date('2026-12-07T10:00:00Z')
        const blob = new Blob(['data'])

        const result = snakeCaseKeys({ dueDate: date, fileBlob: blob }) as Record<string, unknown>

        expect(result.due_date).toBe(date)
        expect(result.file_blob).toBe(blob)
        expect(JSON.stringify(snakeCaseKeys({ dueDate: date }))).toBe(
            '{"due_date":"2026-12-07T10:00:00.000Z"}',
        )
    })

    it('keeps a __proto__ key as its own property rather than as the prototype', () => {
        const input: unknown = JSON.parse('{"__proto__": {"isAdmin": true}}')

        const result = snakeCaseKeys(input) as object

        expect(Object.getPrototypeOf(result)).toBe(Object.prototype)
        expect(Object.entries(result)).toEqual([['__proto__', { is_admin: true }]])
    })

    it('names verbatimKeys by their snake_case name', () => {
        const input = {
            idOrderMapping: { '6Jf8VQXx': 1 },
            args: { idsToOrders: { '6X7rM8997g3RQmvh': 2 } },
        }

        expect(
            snakeCaseKeys(input, { verbatimKeys: ['id_order_mapping', 'ids_to_orders'] }),
        ).toEqual({
            id_order_mapping: { '6Jf8VQXx': 1 },
            args: { ids_to_orders: { '6X7rM8997g3RQmvh': 2 } },
        })
    })

    it('names opaqueKeyMaps by their snake_case name and keeps their identifiers', () => {
        const input = { dayOrders: { '6Jf8VQXx': { childOrder: 1 } } }

        expect(snakeCaseKeys(input, { opaqueKeyMaps: ['day_orders'] })).toEqual({
            day_orders: { '6Jf8VQXx': { child_order: 1 } },
        })
    })
})
