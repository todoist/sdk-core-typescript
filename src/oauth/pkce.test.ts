import { createHash } from 'node:crypto'
import { createCodeChallenge, generatePkce, generateState } from './pkce.js'

describe('generateState', () => {
    it('returns 16 random bytes as hex', () => {
        const state = generateState()

        expect(state).toMatch(/^[0-9a-f]{32}$/)
        expect(generateState()).not.toBe(state)
    })
})

describe('generatePkce', () => {
    it('returns a 64-character base64url verifier and its S256 challenge', async () => {
        const { codeVerifier, codeChallenge } = await generatePkce()

        expect(codeVerifier).toMatch(/^[A-Za-z0-9_-]{64}$/)
        expect(codeChallenge).toBe(createHash('sha256').update(codeVerifier).digest('base64url'))
        expect((await generatePkce()).codeVerifier).not.toBe(codeVerifier)
    })
})

describe('createCodeChallenge', () => {
    it('matches the example in RFC 7636', async () => {
        await expect(
            createCodeChallenge('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'),
        ).resolves.toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM')
    })
})
