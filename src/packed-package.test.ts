import { spawnSync } from 'node:child_process'
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const PACKAGE_ROOT = fileURLToPath(new URL('..', import.meta.url))
const CONSUMER = fileURLToPath(new URL('./test-support/packed-consumer.mjs', import.meta.url))

// npm adds these to every tarball, whatever `files` lists.
const ALWAYS_PACKED = ['package.json', 'README.md', 'LICENSE']

const PROXY_VARIABLES = [
    'http_proxy',
    'HTTP_PROXY',
    'https_proxy',
    'HTTPS_PROXY',
    'no_proxy',
    'NO_PROXY',
]

/**
 * This process's environment without the `npm_*` variables `npm test` sets, so npm reads its
 * configuration the way a consumer's npm does, and without `omit`.
 */
function cleanEnv(omit: string[] = []): NodeJS.ProcessEnv {
    return Object.fromEntries(
        Object.entries(process.env).filter(
            ([name]) => !name.toLowerCase().startsWith('npm_') && !omit.includes(name),
        ),
    )
}

function run(command: string, args: string[], cwd: string, env = cleanEnv()): string {
    const result = spawnSync(command, args, { cwd, env, encoding: 'utf8', timeout: 60_000 })
    expect(
        result.status,
        `${command} ${args.join(' ')}\n${result.error?.message ?? ''}\n${result.stderr}`,
    ).toBe(0)
    return result.stdout
}

/**
 * Builds the current source into a copy of the package and packs it as npm publishes it, so the
 * test never packs a dist/ left over from earlier source, or finds none.
 */
function packCurrentSource(into: string): string {
    const staging = join(into, 'package')
    mkdirSync(staging)
    for (const file of ALWAYS_PACKED) copyFileSync(join(PACKAGE_ROOT, file), join(staging, file))
    run(
        join(PACKAGE_ROOT, 'node_modules/.bin/tsc'),
        ['-p', 'tsconfig.build.json', '--outDir', join(staging, 'dist')],
        PACKAGE_ROOT,
    )
    const [packed] = JSON.parse(
        run('npm', ['pack', '--json', '--ignore-scripts', '--pack-destination', into], staging),
    ) as [{ filename: string }]
    return join(into, packed.filename)
}

/**
 * Copies `name`, and in turn the dependencies its package.json declares, from this repository's
 * node_modules: the versions package-lock.json pins, with no registry or cache involved.
 */
function copyDependency(name: string, project: string, copied: Set<string>): void {
    if (copied.has(name)) return
    copied.add(name)
    const source = join(PACKAGE_ROOT, 'node_modules', name)
    cpSync(source, join(project, 'node_modules', name), { recursive: true })
    copyDependencies(join(source, 'package.json'), project, copied)
}

function copyDependencies(manifest: string, project: string, copied: Set<string>): void {
    const { dependencies = {} } = JSON.parse(readFileSync(manifest, 'utf8')) as {
        dependencies?: Record<string, string>
    }
    for (const name of Object.keys(dependencies)) copyDependency(name, project, copied)
}

// Installs the packed package into a project of its own, with only the dependencies it declares,
// so its exports and dependencies are tested as an SDK gets them, on whichever Node runs the tests.
describe('the packed package', () => {
    let project: string

    beforeAll(() => {
        project = mkdtempSync(join(tmpdir(), 'sdk-core-consumer-'))
    })

    afterAll(() => {
        rmSync(project, { recursive: true, force: true })
    })

    it('sends requests through undici in a project that installs it', { timeout: 120_000 }, () => {
        const tarball = packCurrentSource(project)
        const installed = join(project, 'node_modules/@todoist/sdk-core')
        mkdirSync(installed, { recursive: true })
        run('tar', ['-xzf', tarball, '-C', installed, '--strip-components=1'], project)
        copyDependencies(join(installed, 'package.json'), project, new Set())
        copyFileSync(CONSUMER, join(project, 'consumer.mjs'))

        // Without the proxy variables, so requests to the local server can't go through a proxy
        // set on the machine running the tests.
        const report = JSON.parse(
            run(process.execPath, ['consumer.mjs'], project, cleanEnv(PROXY_VARIABLES)),
        ) as unknown

        expect(report).toEqual({ failures: [], warnings: [], globalFetchCalls: 0 })
    })
})
