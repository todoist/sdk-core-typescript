/** A PKCE pair: keep `codeVerifier` for the code exchange, and send `codeChallenge` in the authorization URL. */
export type Pkce = {
    codeVerifier: string
    codeChallenge: string
}

/**
 * A random `state` for an authorization URL, to match against the one the
 * redirect comes back with: 16 random bytes (128 bits) as hex.
 */
export function generateState(): string {
    return Array.from(randomBytes(16), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

/**
 * A PKCE code verifier and its S256 challenge
 * ({@link https://datatracker.ietf.org/doc/html/rfc7636 RFC 7636}).
 *
 * The verifier is 48 random bytes in base64url: 64 characters from `A-Z`,
 * `a-z`, `0-9`, `-` and `_`. That is a subset of what the RFC allows, without
 * `.` and `~`, which every server accepts.
 *
 * Uses Web Crypto, which a browser only offers to a secure context (a page
 * served over HTTPS, or from `localhost`).
 */
export async function generatePkce(): Promise<Pkce> {
    const codeVerifier = toBase64Url(randomBytes(48))
    return { codeVerifier, codeChallenge: await createCodeChallenge(codeVerifier) }
}

/** The S256 challenge for a code verifier: the base64url SHA-256 of it. */
export async function createCodeChallenge(codeVerifier: string): Promise<string> {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(codeVerifier))
    return toBase64Url(new Uint8Array(digest))
}

function randomBytes(length: number): Uint8Array {
    return crypto.getRandomValues(new Uint8Array(length))
}

function toBase64Url(bytes: Uint8Array): string {
    return toBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/** Base64 of raw bytes, without `Buffer`, which browsers don't have. */
export function toBase64(bytes: Uint8Array): string {
    let binary = ''
    for (const byte of bytes) binary += String.fromCharCode(byte)
    return btoa(binary)
}
