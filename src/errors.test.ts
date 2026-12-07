import {
    ApiRequestError,
    type ApiRequestErrorInit,
    ArgumentError,
    type ErrorFactory,
    NetworkError,
} from './errors.js'

describe('ApiRequestError', () => {
    it('keeps the status, body and headers it was given', () => {
        const headers = new Headers({ 'content-type': 'application/json' })
        const error = new ApiRequestError('Not found', {
            httpStatusCode: 404,
            responseData: { error: 'Task not found' },
            headers,
        })

        expect(error).toBeInstanceOf(Error)
        expect(error.name).toBe('ApiRequestError')
        expect(error.message).toBe('Not found')
        expect(error.httpStatusCode).toBe(404)
        expect(error.responseData).toEqual({ error: 'Task not found' })
        expect(error.headers).toBe(headers)
    })

    it('reads the request id from the response headers, whatever their case', () => {
        const error = new ApiRequestError('Server error', {
            httpStatusCode: 500,
            headers: new Headers({ 'X-Request-ID': 'request-1' }),
        })

        expect(error.requestId).toBe('request-1')
    })

    it('has no request id when the response carried none', () => {
        const error = new ApiRequestError('Server error', { httpStatusCode: 500 })

        expect(error.requestId).toBeUndefined()
    })

    it('keeps the cause', () => {
        const cause = new Error('socket hang up')
        const error = new ApiRequestError('Request failed', { cause })

        expect(error.cause).toBe(cause)
    })

    it('has no cause property when none was given', () => {
        const error = new ApiRequestError('Request failed')

        expect('cause' in error).toBe(false)
    })

    it('keeps name out of the enumerable fields', () => {
        const error = new ApiRequestError('Not found', { httpStatusCode: 404 })

        expect(Object.keys(error)).not.toContain('name')
    })

    it.each([
        [401, true],
        [403, true],
        [404, false],
        [429, false],
        [undefined, false],
    ])('isAuthenticationError() for status %s is %s', (httpStatusCode, expected) => {
        const error = new ApiRequestError('Failed', { httpStatusCode })

        expect(error.isAuthenticationError()).toBe(expected)
    })

    it.each([
        [429, true],
        [403, false],
        [503, false],
        [undefined, false],
    ])('isRateLimitError() for status %s is %s', (httpStatusCode, expected) => {
        const error = new ApiRequestError('Failed', { httpStatusCode })

        expect(error.isRateLimitError()).toBe(expected)
    })

    describe('retryAfterMs', () => {
        afterEach(() => {
            vi.useRealTimers()
        })

        function errorWithRetryAfter(value: string): ApiRequestError {
            return new ApiRequestError('Too many requests', {
                httpStatusCode: 429,
                headers: new Headers({ 'Retry-After': value }),
            })
        }

        it('reads a number of seconds', () => {
            expect(errorWithRetryAfter('120').retryAfterMs).toBe(120_000)
        })

        it('reads an HTTP date as the time left until it', () => {
            vi.useFakeTimers({ now: new Date('2026-01-01T12:00:00Z') })

            expect(errorWithRetryAfter('Thu, 01 Jan 2026 12:00:30 GMT').retryAfterMs).toBe(30_000)
        })

        it('reads an HTTP date in the past as 0', () => {
            vi.useFakeTimers({ now: new Date('2026-01-01T12:00:00Z') })

            expect(errorWithRetryAfter('Thu, 01 Jan 2026 11:59:00 GMT').retryAfterMs).toBe(0)
        })

        it.each(['soon', '-5', '1.5', ''])(
            'is undefined for the unreadable value "%s"',
            (value) => {
                expect(errorWithRetryAfter(value).retryAfterMs).toBeUndefined()
            },
        )

        it('is undefined when the header is missing', () => {
            const error = new ApiRequestError('Too many requests', {
                httpStatusCode: 429,
                headers: new Headers(),
            })

            expect(error.retryAfterMs).toBeUndefined()
        })
    })
})

describe('NetworkError', () => {
    it('is a request error with no status, recording the attempts and the cause', () => {
        const cause = new TypeError('fetch failed')
        const error = new NetworkError('fetch failed after 4 attempts', {
            cause,
            attempts: 4,
            timedOut: false,
        })

        expect(error).toBeInstanceOf(ApiRequestError)
        expect(error.name).toBe('NetworkError')
        expect(error.httpStatusCode).toBeUndefined()
        expect(error.attempts).toBe(4)
        expect(error.timedOut).toBe(false)
        expect(error.cause).toBe(cause)
    })

    it('defaults to one attempt that did not time out', () => {
        const error = new NetworkError('fetch failed')

        expect(error.attempts).toBe(1)
        expect(error.timedOut).toBe(false)
    })
})

describe('ArgumentError', () => {
    it('is an Error with its own name', () => {
        const error = new ArgumentError('Invalid path segment: ".."')

        expect(error).toBeInstanceOf(Error)
        expect(error).not.toBeInstanceOf(ApiRequestError)
        expect(error.name).toBe('ArgumentError')
        expect(error.message).toBe('Invalid path segment: ".."')
    })
})

describe('ErrorFactory', () => {
    // How an SDK keeps its own error class: a subclass that names itself, and a
    // factory the core hands each error it builds.
    class ExampleRequestError extends ApiRequestError {
        constructor(message: string, init?: ApiRequestErrorInit) {
            super(message, init)
            this.name = 'ExampleRequestError'
        }
    }

    const toExampleError: ErrorFactory = (error) =>
        new ExampleRequestError(error.message, {
            httpStatusCode: error.httpStatusCode,
            responseData: error.responseData,
            headers: error.headers,
            cause: error,
        })

    it("builds the SDK's own class, keeping its name and the core error's fields", () => {
        const coreError = new ApiRequestError('Too many requests', {
            httpStatusCode: 429,
            responseData: { error: 'Slow down' },
            headers: new Headers({ 'Retry-After': '5', 'X-Request-Id': 'request-1' }),
        })

        const error = toExampleError(coreError)

        expect(error).toBeInstanceOf(ExampleRequestError)
        expect(error).toBeInstanceOf(ApiRequestError)
        expect(error.name).toBe('ExampleRequestError')
        expect(error).toMatchObject({
            message: 'Too many requests',
            httpStatusCode: 429,
            responseData: { error: 'Slow down' },
            requestId: 'request-1',
            retryAfterMs: 5000,
        })
        expect(Object.keys(error)).not.toContain('name')
    })

    it('keeps the core error as the cause, so a network failure stays recognisable', () => {
        const coreError = new NetworkError('fetch failed', { attempts: 2 })

        const error = toExampleError(coreError)

        expect(error.cause).toBe(coreError)
        expect(error.cause).toBeInstanceOf(NetworkError)
    })
})
