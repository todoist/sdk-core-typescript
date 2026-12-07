# @todoist/sdk-core

Shared core for the Doist TypeScript SDKs: [`@todoist/sdk`](https://github.com/todoist/todoist-sdk-typescript), [`@todoist/comms-sdk`](https://github.com/todoist/comms-sdk-typescript), [`@todoist/twist-sdk`](https://github.com/todoist/twist-sdk-typescript) and [`@todoist/automations-sdk`](https://www.npmjs.com/package/@todoist/automations-sdk).

Each of those SDKs carries its own copy of much the same plumbing today, such as the HTTP transport, authentication, error types and case conversion. This package is where that code moves, so a fix made once reaches every SDK. Anything specific to one product (base URLs, endpoints, resource types, error codes) stays in its SDK and reaches the core through options.

> **Status:** new. Nothing has moved in yet, and the package is not published.

## Requirements

- Node.js 24 or later, or a browser bundle.
- ESM only.

## Install

```bash
npm install @todoist/sdk-core
```

You won't usually install it yourself: the SDKs depend on it.

## Development

See [CONTRIBUTING.md](CONTRIBUTING.md) for setup, scripts and the release process, and [AGENTS.md](AGENTS.md) for the rules that apply to every change.

## Licence

[MIT](LICENSE)
