import { type ArrayFormat, appendQuery, serializeQuery } from './query.js'

describe('serializeQuery', () => {
    it.each<[ArrayFormat, string]>([
        ['json', 'ids=%5B%22a%22%2C%22b%22%5D'],
        ['comma', 'ids=a%2Cb'],
        ['repeat', 'ids=a&ids=b'],
    ])('writes an array in the %s format', (arrayFormat, expected) => {
        expect(serializeQuery({ ids: ['a', 'b'] }, { arrayFormat })).toBe(expected)
    })

    it.each<[ArrayFormat, string]>([
        ['json', 'ids=%5B%5D'],
        ['comma', 'ids='],
        ['repeat', ''],
    ])('writes an empty array in the %s format', (arrayFormat, expected) => {
        expect(serializeQuery({ ids: [] }, { arrayFormat })).toBe(expected)
    })

    it.each<[ArrayFormat, string]>([
        ['json', 'ids=%5B1%2C3%5D'],
        ['comma', 'ids=1%2C3'],
        ['repeat', 'ids=1&ids=3'],
    ])('leaves null and undefined items out of a %s array', (arrayFormat, expected) => {
        expect(serializeQuery({ ids: [1, null, 3, undefined] }, { arrayFormat })).toBe(expected)
    })

    it('leaves out parameters that are null or undefined', () => {
        expect(
            serializeQuery(
                { projectId: '123', sectionId: null, label: undefined, limit: 10 },
                { arrayFormat: 'json' },
            ),
        ).toBe('projectId=123&limit=10')
    })

    it('writes strings, numbers and booleans as text', () => {
        expect(
            serializeQuery(
                { query: 'today & p1', limit: 0, archived: false },
                { arrayFormat: 'json' },
            ),
        ).toBe('query=today+%26+p1&limit=0&archived=false')
    })

    it('writes a Date as its ISO string', () => {
        expect(
            serializeQuery({ since: new Date('2026-01-02T03:04:05Z') }, { arrayFormat: 'json' }),
        ).toBe('since=2026-01-02T03%3A04%3A05.000Z')
    })

    it.each<ArrayFormat>(['json', 'comma', 'repeat'])(
        'writes an object as JSON with the %s format',
        (arrayFormat) => {
            expect(serializeQuery({ filter: { due: 'today' } }, { arrayFormat })).toBe(
                'filter=%7B%22due%22%3A%22today%22%7D',
            )
        },
    )

    it('writes objects inside a comma array as JSON', () => {
        expect(serializeQuery({ items: [{ id: 1 }] }, { arrayFormat: 'comma' })).toBe(
            'items=%7B%22id%22%3A1%7D',
        )
    })

    it('returns an empty string when every parameter is left out', () => {
        expect(serializeQuery({ a: undefined, b: null }, { arrayFormat: 'json' })).toBe('')
    })
})

describe('appendQuery', () => {
    it('starts a query string', () => {
        expect(
            appendQuery('https://example.com/tasks', { limit: 5 }, { arrayFormat: 'json' }),
        ).toBe('https://example.com/tasks?limit=5')
    })

    it('adds to an existing query string', () => {
        expect(
            appendQuery(
                'https://example.com/tasks?cursor=abc',
                { limit: 5 },
                { arrayFormat: 'json' },
            ),
        ).toBe('https://example.com/tasks?cursor=abc&limit=5')
    })

    it('adds the query before a fragment', () => {
        expect(
            appendQuery('https://example.com/tasks#section', { limit: 5 }, { arrayFormat: 'json' }),
        ).toBe('https://example.com/tasks?limit=5#section')
        expect(
            appendQuery('https://example.com/tasks?a=1#s?x', { limit: 5 }, { arrayFormat: 'json' }),
        ).toBe('https://example.com/tasks?a=1&limit=5#s?x')
    })

    it('adds no separator after a trailing ? or &', () => {
        expect(
            appendQuery('https://example.com/tasks?', { limit: 5 }, { arrayFormat: 'json' }),
        ).toBe('https://example.com/tasks?limit=5')
        expect(
            appendQuery('https://example.com/tasks?a=1&', { limit: 5 }, { arrayFormat: 'json' }),
        ).toBe('https://example.com/tasks?a=1&limit=5')
    })

    it('keeps an existing query string exactly as it was encoded', () => {
        expect(
            appendQuery('https://example.com/tasks?q=a%20b', { limit: 5 }, { arrayFormat: 'json' }),
        ).toBe('https://example.com/tasks?q=a%20b&limit=5')
    })

    it('leaves the URL alone when every parameter is left out', () => {
        expect(
            appendQuery('https://example.com/tasks', { limit: undefined }, { arrayFormat: 'json' }),
        ).toBe('https://example.com/tasks')
    })
})
