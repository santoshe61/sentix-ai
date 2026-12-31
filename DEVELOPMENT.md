# Development

For people working on Sentix-AI itself. If you only want to **use** the package, read the
[README](README.md). For how to propose a change see [CONTRIBUTING.md](CONTRIBUTING.md).

- [Repo layout](#repo-layout)
- [Setup and daily commands](#setup-and-daily-commands)
- [Running the real stack locally](#running-the-real-stack-locally)
- [Tests](#tests)
- [Packaging and the widget bundle](#packaging-and-the-widget-bundle)
- [Releasing](#releasing)
- [Skills](#skills)
- [CLAUDE.md](#claudemd)
- [License](#license)

## Repo layout

Turbo monorepo (`workspaces: packages/*, apps/*`).

```text
packages/
  protocol/   the versioned Chat Protocol contract (envelope, events, identifiers, UI schema)
  types/      customer-authored plug-in contracts: Tool, Store, StorageAdaptor, ChannelAdapter,
              VerifyAuth, GatewayConfig, GuardrailsConfig, SecurityConfig, backend/widget config
apps/
  ui/         the embeddable chat widget (Preact). Talks to the real backend over SSE; the scripted
              MockTransport is only used by its own dev page. Client-side attachment optimization:
              zero-dependency image re-encode (Canvas) and PDF structural recompression
  api/        createSentixServer() and createSentixGuidedServer(): Agent Runtime, flow engine,
              Execution/Security Gateway, Web and WhatsApp channels, Mounted and Standalone hosting
              (standalone-template/ ships a copyable Dockerfile), moderation, rate limits, events.
              This is the package published as `sentix-ai`; the built widget rides along inside it
skills/       Agent Skills that scaffold new plug-in implementations
docs/         how-tos and compliance docs, shipped inside the npm package
examples/     runnable examples (plain Node + one HTML file each)
changelog/    one dated file per change (gitignored, a local log; see CLAUDE.md)
scripts/      repo-level tooling: package-widget.mjs, verify-package.mjs
```

`@sentix-ai/protocol` and `@sentix-ai/types` are **internal workspace packages**, marked
`"private": true` and never published on their own. At pack time `scripts/package-widget.mjs` copies
their built output into the tarball (`bundleDependencies`), so installing `sentix-ai` is enough, and
`sentix-ai/types` / `sentix-ai/protocol` re-export them.

## Setup and daily commands

Node.js 22.5 or newer (`node:sqlite`); `.nvmrc` pins the version used day to day.

```bash
npm install
npm run build        # turbo run build across all packages
npm run typecheck    # turbo run typecheck across all packages
npm test             # turbo run test across all packages (apps/ui and apps/api)
```

Each package under `packages/*` also supports `npm run build` / `npm run typecheck` directly (they use
TypeScript project references, `tsc -b`).

## Running the real stack locally

```bash
npm run dev          # from the repo root: real backend + widget, both together
npm run dev:guided   # the same for guided mode (sample "Acme Shop" flow)
cd apps/ui && npm run dev   # widget only, against the scripted MockTransport
```

`npm run dev` starts `apps/api/src/dev-server.ts` (a real `createSentixServer()`) on `localhost:3001`
and `apps/ui`'s Vite dev server on `localhost:5173`, joined through `VITE_API_URL`. The real gateway,
attachment verification, multipart upload and SSE streaming all run, not just the widget's rendering.

By default it uses `MockLanguageModelV4` from `ai/test`, so no API key is needed. To use a real model,
create `apps/api/.env` (gitignored; picked up by `node --env-file-if-exists=.env`):

```bash
DEV_MODEL_PROVIDER=openai      # or groq
DEV_MODEL_NAME=gpt-4o
DEV_MODEL_SECRET_KEY=sk-...
```

`@ai-sdk/openai` and `@ai-sdk/groq` are `devDependencies` of `apps/api`, imported dynamically in
`dev-server.ts` only when selected. To add a provider: `npm install --save-dev @ai-sdk/<name>` in
`apps/api`, then add one line to `PROVIDER_LOADERS` in `dev-server.ts`. Missing or unknown variables
fall back to the mock model with a `console.warn`.

The dev server also loads an example multi-tenant tool registry (`dev-example-tools.ts` over in-memory
`dev-example-fixtures.ts`, the shape described in [docs/multi-tenant-backend.md](docs/multi-tenant-backend.md)).
Sign in as a fake tenant from the browser console, `window.__sentix.setAuth({ tenantId: "tenant-1" })`
(or `"tenant-2"`), then ask "which customers owe money". The mock model only echoes; use a real provider
to exercise tool calling. For guided mode, `window.__sentix.setAuth({ userId: "u1" })` logs in as a
sample user.

| Variable | Used by | Purpose |
|---|---|---|
| `DEV_MODEL_PROVIDER`, `DEV_MODEL_NAME`, `DEV_MODEL_SECRET_KEY` | `npm run dev` | Pick a real model |
| `PORT`, `VITE_API_URL`, `VITE_GUIDED` | `npm run dev`, `npm run dev:guided` | Local development only |
| `DEV_WIDGET_ORIGIN` | the dev server | Origin to allow when Vite is not on 5173 |

The [examples](examples) are the quickest way to try the *published* shape of the package
(`npm run example:faq`, `example:orders`, `example:ai`); they need `npm run package` once so the widget
bundle exists.

## Tests

- `npm test` in `apps/api` needs Node 22.5 or newer: the suite uses the real `TieredStore` and
  `SqliteStorageAdaptor` against `node:sqlite`, not a mock.
- `npm test` in `apps/ui` uses `node --test` (no test framework). It covers the DOM-free logic and,
  through a small DOM stand-in, widget behaviour: event bus, `deepMerge`, store, id generation, the
  UI-block to `FormEvent` mapping, PDF recompression (real `CompressionStream` round trips, checked
  against `node:zlib`), `FetchTransport`'s SSE parsing with a mocked `fetch`, and the widget flows.
  Canvas work (`optimizeImageFile`) needs a real browser: verify it with `npm run dev`.
- Run `npm run build` in `apps/ui` before `npm test` only if you need both: `vite build` empties
  `dist/`, and the `pretest` script (`tsc -b --force`) restores it.

## Packaging and the widget bundle

The whole project publishes as **one npm package, `sentix-ai`** (`apps/api`). The widget (`apps/ui`) is
a separate Turbo workspace with no runtime link to `apps/api`; `scripts/package-widget.mjs` is the seam:

- copies the built `apps/ui/dist/sentix.js` into `apps/api/dist/` as `sentix.js` and `sentix.min.js`
  (the same bytes, so the CDN serves the published file instead of minifying on its own and breaking
  the hash), and writes the SRI hashes to `dist/sentix.min.js.sri`;
- copies `docs/`, the root `LICENSE`, `NOTICE`, the README and the two internal packages into `apps/api`;
- prints the version-pinned, integrity-checked `<script>` tag for the release.

**Version guard.** The widget prints a console warning when its own version differs from the backend's
(see "Frontend" in the README), so the two must be the same number in every release. The widget gets its
version from `apps/ui/package.json` (injected by `vite.config.ts` as `__SENTIX_VERSION__`; its own file, so
Turbo's cache hash changes with it), the backend reads its own `package.json` at runtime. The release flow
builds after changesets have bumped the versions, and the changesets `fixed` group keeps all packages equal.
`package-widget.mjs` fails the pack if `apps/ui` and `apps/api` versions differ, or if `dist/sentix.js` does
not contain that version (for example a stale Turbo cache: rebuild with `npx turbo run build --force`).

It runs as `apps/api`'s `prepack` script, so a direct `npm publish` cannot ship a stale or missing
bundle; `postpack` removes the temporary copies. `unpkg` and `jsdelivr` in `apps/api/package.json` point
at `dist/sentix.min.js`, so the bare CDN URL `https://cdn.jsdelivr.net/npm/sentix-ai` also resolves to
the widget.

```bash
npm run package         # builds everything, then folds the widget bundle in
npm run release:verify  # packs, installs the tarball into an empty project, imports every entry
                        # point, type-checks a small consumer under modern and legacy module
                        # resolution, and fails if tests or dev fixtures leaked into the tarball.
                        # Needs network access.
```

Because the README is copied into the package, **links in the README to other files must be absolute
`https://github.com/santoshe61/sentix-ai/blob/master/...` URLs**; relative ones 404 on npmjs.com.

## Releasing

Published as [`sentix-ai`](https://www.npmjs.com/package/sentix-ai); source at
[github.com/santoshe61/sentix-ai](https://github.com/santoshe61/sentix-ai). Apache-2.0.
Releases use [Changesets](https://github.com/changesets/changesets).

**Every release after the first**

1. A change that affects package users adds a changeset: `npm run changeset` (patch, minor or major,
   plus a line of release notes). The file lands in `.changeset/`.
2. When changesets reach `master`, `.github/workflows/release.yml` opens a "Version Packages" pull
   request. It bumps `sentix-ai` and the three workspace packages together (one version group) and
   writes `apps/api/CHANGELOG.md`.
3. Merging that pull request publishes `sentix-ai` to npm with provenance and creates a GitHub
   release. CI has already run build, typecheck, tests and `release:verify`.
4. Fold the `changelog/` entries into one new version entry on top of `CHANGELOG.md` and delete those
   files (see CLAUDE.md, "On Release & Publish").

**The first release** needs a little setup, once:

1. Push the repository to GitHub. Add the repository secret `NPM_TOKEN` (an npm automation token for
   the account that owns `sentix-ai`), and under Settings > Actions > General allow "Actions to create
   and approve pull requests".
2. With no changesets pending, the first run of the release workflow on `master` publishes the
   version in `package.json` if it is not on npm yet. Do not push to `master` until the token is set if
   you want to control when that happens.
3. Or publish by hand: `npm login`, then `npm run release` (builds, then `changeset publish`; needs
   your 2FA code). The name is unscoped, so no npm organization is needed.
4. Afterwards check that `https://cdn.jsdelivr.net/npm/sentix-ai@<version>/dist/sentix.min.js` loads, and
   publish the SRI hash from `dist/sentix.min.js.sri`.

## Skills

Scaffolding generators for the plug-in shapes this project is built around. Each reads the real current
interface before generating and asks questions rather than guessing; see its `SKILL.md` for exactly what
it asks and produces.

| Skill | Generates |
|---|---|
| [`skills/create-tool`](skills/create-tool) | A customer tool (`defineSentixTool`) |
| [`skills/create-storage-adaptor`](skills/create-storage-adaptor) | A `StorageAdaptor` for a given database |
| [`skills/create-channel-adapter`](skills/create-channel-adapter) | A `ChannelAdapter` (WhatsApp-like, Telegram, WeChat, a custom web surface) |
| [`skills/create-flow`](skills/create-flow) | A guided-mode `GuidedFlow` |

Use the matching skill before hand-writing one of these.

## CLAUDE.md

[`CLAUDE.md`](CLAUDE.md) is the day-to-day rulebook for Claude Code or any agent working in the repo:
the changelog entry, changeset, README upkeep, skills, final self-check, and the code-quality rules
(strict TypeScript, JSDoc everywhere, detailed comments, almost no dependencies). Humans should follow
the same rules.

## License

Copyright 2026 Santosh Ojha. Licensed under the [Apache License, Version 2.0](LICENSE); see
[`NOTICE`](NOTICE). Contributions are accepted under the same license.
