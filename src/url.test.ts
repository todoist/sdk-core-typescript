import { ArgumentError } from './errors.js'
import { buildPath, encodePathSegment, joinUrl, resolveEndpoint } from './url.js'

describe('encodePathSegment', () => {
    it.each([
        ['6X7rM8997g3RQmvh', '6X7rM8997g3RQmvh'],
        ['a/b', 'a%2Fb'],
        ['a?b#c', 'a%3Fb%23c'],
        ['100%', '100%25'],
        ['../projects/123', '..%2Fprojects%2F123'],
        ['my label', 'my%20label'],
        ['1,2,3', '1,2,3'],
    ])('encodes %s as %s', (segment, expected) => {
        expect(encodePathSegment(segment)).toBe(expected)
    })

    it.each(['', '.', '..'])('rejects the segment "%s"', (segment) => {
        expect(() => encodePathSegment(segment)).toThrow(
            new ArgumentError(`Invalid path segment: "${segment}"`),
        )
    })
})

describe('buildPath', () => {
    it('keeps the endpoint as-is and encodes each segment after it', () => {
        expect(buildPath('projects/archived', 'a/b', 'close')).toBe('projects/archived/a%2Fb/close')
    })

    it('returns the endpoint alone when there are no segments', () => {
        expect(buildPath('tasks')).toBe('tasks')
    })

    it('rejects a dot segment', () => {
        expect(() => buildPath('tasks', '..')).toThrow(ArgumentError)
    })
})

describe('joinUrl', () => {
    it.each([
        ['https://example.com/api/v1', 'tasks', 'https://example.com/api/v1/tasks'],
        ['https://example.com/api/v1/', 'tasks', 'https://example.com/api/v1/tasks'],
        ['https://example.com/api/v1', '/tasks', 'https://example.com/api/v1/tasks'],
        ['https://example.com/api/v1/', '/tasks', 'https://example.com/api/v1/tasks'],
        ['https://example.com/', 'tasks/123', 'https://example.com/tasks/123'],
        ['https://example.com', 'tasks?limit=5', 'https://example.com/tasks?limit=5'],
        ['https://example.com/api/v1/', '', 'https://example.com/api/v1'],
    ])('joins %s and %s', (baseUrl, path, expected) => {
        expect(joinUrl(baseUrl, path)).toBe(expected)
    })

    it('keeps an absolute URL passed as the path under the base URL', () => {
        expect(joinUrl('https://example.com/api', 'https://elsewhere.example.com/x')).toBe(
            'https://example.com/api/https://elsewhere.example.com/x',
        )
    })
})

describe('resolveEndpoint', () => {
    it.each([
        ['oauth/token/', 'https://example.com/oauth/token/'],
        ['/oauth/token', 'https://example.com/oauth/token'],
        ['https://api.example.com/revoke/?v=1', 'https://api.example.com/revoke/?v=1'],
        ['HTTP://api.example.com/revoke', 'HTTP://api.example.com/revoke'],
    ])('resolves %s', (endpoint, expected) => {
        expect(resolveEndpoint('https://example.com/', endpoint)).toBe(expected)
    })
})
