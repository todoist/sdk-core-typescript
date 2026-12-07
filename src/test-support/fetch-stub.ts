import { ApiRequestError, type ApiRequestErrorInit, type ErrorFactory } from '../errors.js'
import type { Fetch, FetchInit } from '../fetch.js'

export type StubCall = { url: string; init: FetchInit }

/** A fetch that records each call and answers with the next of `answers`. */
export function stubFetch(...answers: (Response | Error)[]) {
    const calls: StubCall[] = []
    const fetch = vi.fn<Fetch>(async (url, init = {}) => {
        calls.push({ url, init })
        const answer = answers.shift()
        if (answer === undefined) throw new Error('No answer left for the stub fetch')
        if (answer instanceof Error) throw answer
        return answer
    })
    return { fetch, calls }
}

/** An SDK's own error class, as an SDK passes one through `createError`. */
export class ExampleRequestError extends ApiRequestError {
    constructor(message: string, init?: ApiRequestErrorInit) {
        super(message, init)
        this.name = 'ExampleRequestError'
    }
}

export const toExampleError: ErrorFactory = (error) =>
    new ExampleRequestError(error.message, {
        httpStatusCode: error.httpStatusCode,
        responseData: error.responseData,
        headers: error.headers,
        cause: error,
    })

/** The error undici's fetch rejects with when the connection drops. */
export function fetchFailed(): TypeError {
    return new TypeError('fetch failed', {
        cause: Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }),
    })
}
