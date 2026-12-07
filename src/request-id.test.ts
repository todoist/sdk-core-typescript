import { generateRequestId, resolveRequestId } from './request-id.js'

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

describe('resolveRequestId', () => {
    it('generates one for a POST by default', () => {
        expect(resolveRequestId({ method: 'POST', url: 'https://example.com/tasks' })).toMatch(
            UUID_V4,
        )
    })

    it.each(['GET', 'PUT', 'PATCH', 'DELETE'] as const)(
        'generates none for a %s by default',
        (method) => {
            expect(resolveRequestId({ method, url: 'https://example.com/tasks' })).toBeUndefined()
        },
    )

    it('generates one for each method the policy lists', () => {
        const policy = { methods: ['POST', 'DELETE'] as const }

        expect(
            resolveRequestId({ method: 'DELETE', url: 'https://example.com/tasks/1', policy }),
        ).toMatch(UUID_V4)
        expect(
            resolveRequestId({ method: 'GET', url: 'https://example.com/tasks/1', policy }),
        ).toBeUndefined()
    })

    it('generates none for a URL the policy skips', () => {
        const policy = { skip: [/\/api\/v1(\.\d+)?\//] }

        expect(
            resolveRequestId({ method: 'POST', url: 'https://example.com/api/v1/tasks', policy }),
        ).toBeUndefined()
        expect(
            resolveRequestId({ method: 'POST', url: 'https://example.com/api/v1.6/tasks', policy }),
        ).toBeUndefined()
        expect(
            resolveRequestId({ method: 'POST', url: 'https://example.com/api/v2/tasks', policy }),
        ).toMatch(UUID_V4)
    })

    it('skips a URL on every request when the pattern has the g flag', () => {
        const policy = { skip: [/\/api\/v1\//g] }
        const resolve = () =>
            resolveRequestId({ method: 'POST', url: 'https://example.com/api/v1/tasks', policy })

        expect([resolve(), resolve(), resolve()]).toEqual([undefined, undefined, undefined])
    })

    it("sends the caller's own request id, even where none would be generated", () => {
        expect(
            resolveRequestId({
                method: 'GET',
                url: 'https://example.com/api/v1/tasks',
                requestId: 'request-1',
                policy: { skip: [/\/api\/v1\//] },
            }),
        ).toBe('request-1')
    })

    it('generates none when the policy is false', () => {
        expect(
            resolveRequestId({ method: 'POST', url: 'https://example.com/tasks', policy: false }),
        ).toBeUndefined()
    })

    it("still sends the caller's own when the policy is false", () => {
        expect(
            resolveRequestId({
                method: 'POST',
                url: 'https://example.com/tasks',
                requestId: 'request-1',
                policy: false,
            }),
        ).toBe('request-1')
    })
})

describe('generateRequestId', () => {
    it('returns a version 4 UUID', () => {
        expect(generateRequestId()).toMatch(UUID_V4)
    })

    it('returns a different id each time', () => {
        expect(generateRequestId()).not.toBe(generateRequestId())
    })

    it('sets the version and variant bits whatever the random bytes are', () => {
        vi.spyOn(crypto, 'getRandomValues').mockImplementation((array) => {
            new Uint8Array(array.buffer).fill(0xff)
            return array
        })

        expect(generateRequestId()).toBe('ffffffff-ffff-4fff-bfff-ffffffffffff')
    })
})
