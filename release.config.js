/**
 * @type {import('semantic-release').GlobalConfig}
 *
 * A release publishes to npm, pushes a `v<version>` tag and writes the notes to a GitHub release.
 * The release workflow then publishes the same tarball to GitHub Packages. It commits nothing back
 * to `main`: the branch requires signed commits, which the release bot's commit would not be.
 * `package.json` keeps `0.0.0-development`, and the version comes from the tags.
 */
export default {
    branches: ['main', { name: 'next', prerelease: true }],
    plugins: [
        ['@semantic-release/commit-analyzer', { preset: 'conventionalcommits' }],
        ['@semantic-release/release-notes-generator', { preset: 'conventionalcommits' }],
        // Keeps the tarball it packs, which the release workflow then publishes to GitHub
        // Packages too, so that copy never waits for npm to serve the version.
        ['@semantic-release/npm', { tarballDir: '.tmp/release' }],
        '@semantic-release/github',
    ],
}
