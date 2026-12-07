import { buildHeaders, mergeHeaders, resolveCustomHeaders } from './headers.js'

describe('mergeHeaders', () => {
    it('lets a later record replace a header whatever its case', () => {
        expect(
            mergeHeaders(
                { 'Content-Type': 'application/json', Accept: 'application/json' },
                { 'content-type': 'text/plain' },
            ),
        ).toEqual({ Accept: 'application/json', 'content-type': 'text/plain' })
    })

    it('skips undefined records', () => {
        expect(mergeHeaders(undefined, { Accept: 'text/plain' }, undefined)).toEqual({
            Accept: 'text/plain',
        })
    })
})

describe('resolveCustomHeaders', () => {
    it('returns a record as-is', () => {
        expect(resolveCustomHeaders({ 'X-Client': 'cli' })).toEqual({ 'X-Client': 'cli' })
    })

    it('calls a function for its record', () => {
        expect(resolveCustomHeaders(() => ({ 'X-Command': 'add' }))).toEqual({
            'X-Command': 'add',
        })
    })

    it('returns undefined when there are no custom headers', () => {
        expect(resolveCustomHeaders(undefined)).toBeUndefined()
    })
})

describe('buildHeaders', () => {
    it('lets custom headers override the defaults', () => {
        expect(
            buildHeaders({
                defaults: { 'Content-Type': 'application/json' },
                custom: { 'content-type': 'application/x-www-form-urlencoded' },
            }),
        ).toEqual({ 'content-type': 'application/x-www-form-urlencoded' })
    })

    it('keeps the token over a custom authorization header in any case', () => {
        expect(
            buildHeaders({
                custom: { authorization: 'Bearer stolen', AUTHORIZATION: 'Basic abc' },
                authToken: 'token-1',
            }),
        ).toEqual({ Authorization: 'Bearer token-1' })
    })

    it('keeps the request id over a custom one', () => {
        expect(
            buildHeaders({
                custom: { 'x-request-id': 'custom-id' },
                requestId: 'request-1',
            }),
        ).toEqual({ 'X-Request-Id': 'request-1' })
    })

    it('keeps the token and request id over a custom headers function', () => {
        expect(
            buildHeaders({
                defaults: { 'Content-Type': 'application/json' },
                custom: () => ({
                    Authorization: 'Bearer stolen',
                    'X-Request-Id': 'custom-id',
                    'X-Client': 'cli',
                }),
                authToken: 'token-1',
                requestId: 'request-1',
            }),
        ).toEqual({
            'Content-Type': 'application/json',
            'X-Client': 'cli',
            Authorization: 'Bearer token-1',
            'X-Request-Id': 'request-1',
        })
    })

    it('calls a custom headers function once per call', () => {
        const custom = vi.fn(() => ({ 'X-Client': 'cli' }))

        const headers = buildHeaders({ custom })

        expect(headers).toEqual({ 'X-Client': 'cli' })
        expect(custom).toHaveBeenCalledTimes(1)
    })

    it('sends no Authorization or X-Request-Id when neither is given', () => {
        expect(buildHeaders({ defaults: { Accept: 'application/json' } })).toEqual({
            Accept: 'application/json',
        })
    })
})
