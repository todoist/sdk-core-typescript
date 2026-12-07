import { fileURLToPath } from 'node:url'
import { rolldown } from 'rolldown'

// The package root, so the bundler reads this package's `browser` field the way
// a consumer's bundler does when it bundles the package from node_modules.
const PACKAGE_ROOT = fileURLToPath(new URL('..', import.meta.url))

describe('browser bundle', () => {
    it.each([
        // The default fetch is still exported, so undici was left out rather than the transport.
        ['root', 'src/index.ts', 'getDefaultFetch'],
        ['./oauth', 'src/oauth/index.ts', 'createOAuthClient'],
    ])('bundles the %s entry for the browser, leaving undici out', async (_, input, exported) => {
        // Without the `browser` field, undici's files end up in the bundle, and
        // its `node:` imports can't be resolved for a browser, so a consumer's
        // bundler fails the build on them.
        const unresolvedImports: string[] = []
        const bundle = await rolldown({
            cwd: PACKAGE_ROOT,
            input,
            platform: 'browser',
            resolve: { extensionAlias: { '.js': ['.ts', '.js'] } },
            onLog(_level, log) {
                if (log.code === 'UNRESOLVED_IMPORT') {
                    unresolvedImports.push(log.message)
                }
            },
        })
        const { output } = await bundle.generate({ format: 'esm' })
        await bundle.close()

        const modules = output.flatMap((file) => (file.type === 'chunk' ? file.moduleIds : []))
        expect(unresolvedImports).toEqual([])
        expect(modules.filter((id) => id.includes('/node_modules/undici/'))).toEqual([])
        expect(output[0].exports).toContain(exported)
    })
})
