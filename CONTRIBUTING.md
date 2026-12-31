# Contributing to Sentix-AI

Thanks for helping. This file covers how to get set up, what a good change looks like, and how it
gets released. By taking part you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md).
Security problems go through [SECURITY.md](SECURITY.md), not a public issue.

## Before you start

- Open an issue first for anything larger than a small fix, so the direction can be agreed before
  you spend time on it.
- Read the [README](README.md) to see what exists and what is not built yet. Its last section
  ("Not built yet") is a good place to look for something to pick up. [`DEVELOPMENT.md`](DEVELOPMENT.md)
  covers the repo layout, dev servers, tests, packaging and releasing.
- Several things are deliberately left out (tenant ids, distributed locks, mandatory Redis, scopes
  beyond `requiresAuth`, exactly-once tool execution). A change that adds them will be declined
  unless it comes with a real use case.

## Setup

You need Node.js 22.5 or newer (the default store uses `node:sqlite`); `.nvmrc` pins the version
used day to day.

```bash
git clone https://github.com/santoshe61/sentix-ai.git
cd sentix-ai
npm install
npm run build        # builds every package
npm run typecheck
npm test
npm run dev          # real backend + widget together; see DEVELOPMENT.md
```

For a real model in `npm run dev`, create `apps/api/.env` (it is gitignored) with
`DEV_MODEL_PROVIDER`, `DEV_MODEL_NAME` and `DEV_MODEL_SECRET_KEY`. Without them the dev server
uses a built-in mock model. Never commit keys.

## Repository layout

| Path | What it is |
|---|---|
| `apps/api` | The published package, `sentix-ai`: backend framework and guided mode |
| `apps/ui` | The chat widget (Preact); folded into the package as `dist/sentix.js` |
| `packages/protocol`, `packages/types` | Shared contracts, bundled into `sentix-ai`, never published alone |
| `skills/` | Generators for new storage adaptors, tools, channel adapters and guided flows |
| `docs/` | How-tos and compliance docs (shipped in the package, linked from the README) |
| `examples/` | Runnable plain-Node examples |

## What a change needs

1. **Code quality.** TypeScript stays strict and `any` is not a way past a type error. Every
   class, method and property has JSDoc, and non-obvious logic has comments a first-time reader
   can follow. Prefer Node built-ins; a new runtime dependency needs a stated reason. Use the
   matching skill in `skills/` before hand-writing a storage adaptor, tool or channel adapter.
2. **Tests.** Add or update tests next to the code. `npm test` must pass.
3. **A changeset**, if the change affects people who install the package (API, behavior, the
   widget, shipped docs). Run `npm run changeset`, pick `sentix-ai`, choose patch, minor or major,
   and write one or two lines for the release notes. Tests-only, CI and internal-doc changes need
   none.
4. **A `changelog/` entry**, `changelog/yyyy-mm-dd-v{n}.md`: what changed and why, and the files
   touched. This is the project's detailed development log; the changeset is the short note users
   read.
5. **README, `DEVELOPMENT.md` and the other docs** updated when the change alters documented
   behavior, so they never contradict the code.

## Pull requests

- Keep one logical change per pull request, and say what it does and why.
- Make sure `npm run build`, `npm run typecheck`, `npm test` and `npm run release:verify` pass.
  CI runs the same.
- Mention the issue it closes, if any.

## How releases work

Maintainers release with [Changesets](https://github.com/changesets/changesets). When pull
requests with changesets reach `master`, a "Version Packages" pull request is opened automatically;
merging it bumps the version, updates `apps/api/CHANGELOG.md` and publishes `sentix-ai` to npm.
The four workspace packages share one version. Contributors never need to bump versions by hand.

## License

Contributions are accepted under the project's [Apache-2.0](LICENSE) license.
