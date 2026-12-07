import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const PACKAGE_ROOT = fileURLToPath(new URL('..', import.meta.url))
const CONSUMER = fileURLToPath(new URL('./test-support/packed-consumer.mjs', import.meta.url))

/**
 * This process's environment without the `npm_*` variables `npm test` sets, so the npm commands
 * below read their configuration the way a consumer's npm does.
 */
function consumerEnv(): NodeJS.ProcessEnv {
    return Object.fromEntries(
        Object.entries(process.env).filter(([name]) => !name.toLowerCase().startsWith('npm_')),
    )
}

function run(command: string, args: string[], cwd: string): string {
    const result = spawnSync(command, args, {
        cwd,
        env: consumerEnv(),
        encoding: 'utf8',
        timeout: 60_000,
    })
    expect(result.status, `${command} ${args.join(' ')}\n${result.stderr}`).toBe(0)
    return result.stdout
}

// Packs dist/ as npm publishes it and installs the tarball into a project of its own, so the
// package's exports, its dependencies as npm resolves them and the undici they bring are tested as
// an SDK gets them, on whichever Node runs the tests. CI and `npm run verify` build first; on its
// own, `npm test` packs whatever dist/ holds.
describe('the packed package', () => {
    let project: string

    beforeAll(() => {
        project = mkdtempSync(join(tmpdir(), 'sdk-core-consumer-'))
    })

    afterAll(() => {
        rmSync(project, { recursive: true, force: true })
    })

    it('sends requests through undici in a project that installs it', { timeout: 120_000 }, () => {
        expect(existsSync(join(PACKAGE_ROOT, 'dist/index.js')), 'run `npm run build` first').toBe(
            true,
        )

        const [packed] = JSON.parse(
            run(
                'npm',
                ['pack', '--json', '--ignore-scripts', '--pack-destination', project],
                PACKAGE_ROOT,
            ),
        ) as [{ filename: string }]
        writeFileSync(
            join(project, 'package.json'),
            JSON.stringify({ name: 'consumer', private: true, type: 'module' }),
        )
        // npm ci has already put the dependencies in npm's cache, so this rarely needs the network.
        run(
            'npm',
            [
                'install',
                '--prefer-offline',
                '--ignore-scripts',
                '--no-audit',
                '--no-fund',
                join(project, packed.filename),
            ],
            project,
        )
        copyFileSync(CONSUMER, join(project, 'consumer.mjs'))

        const report = JSON.parse(run(process.execPath, ['consumer.mjs'], project)) as unknown

        expect(report).toEqual({ failures: [], warnings: [], globalFetchCalls: 0 })
    })
})
