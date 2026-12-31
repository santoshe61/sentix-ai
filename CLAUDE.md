# CLAUDE.md

Project instructions for Claude Code (or any agent) working in this repo. Read `README.md` (what the
project is and what is built, written for people who use the package) and `DEVELOPMENT.md` (repo
layout, dev servers, tests, packaging, releasing) first. This file only covers *how* to work in the
repo day to day. README links to other files must be absolute GitHub `master` URLs, because the
README is also the npm package page.

## Repo shape

Turbo monorepo (`workspaces: packages/*, apps/*`).

- `packages/protocol` — the versioned Chat Protocol contract (envelope, events, identifiers,
  UI schema). Shared by widget, backend, and every channel adapter.
- `packages/types` — customer-authored plug-in contracts: `Tool`, `Store`, `StorageAdaptor`,
  `ChannelAdapter`, `VerifyAuth`, `GatewayConfig`, `GuardrailsConfig`, `SecurityConfig`,
  backend/widget config.
- `apps/*` — widget (`ui`, not published on its own) and backend (`api`, published as the single
  npm package `sentix-ai`, which also carries the built widget and bundles `packages/*`).
- `docs/` — how-tos and compliance docs, shipped inside the npm package and linked from the README.
- `examples/` — runnable plain-Node examples (`node examples/<name>/server.js`).
- `skills/` — Agent Skills that scaffold new plug-in implementations (see `## Skills` below).
- `changelog/` — one dated file per change (see `## Every code change` below). Gitignored: a local log for developers and AI agents only. The public record is the single `CHANGELOG.md`.

## Every code change

Five checks, every time code changes — not for pure discussion/planning turns:

1. **Changelog entry.** Create `changelog/yyyy-mm-dd-v{n}.md`, today's date. `{n}` increments
   per entry made *that day*: list existing files under `changelog/` matching today's date,
   take the highest `n`, add 1 — start at `v1` if none exist yet today. Content: a short
   summary of what changed and why, and the list of files touched. One entry per logical
   change, not one giant entry batching an unrelated pile of edits.
2. **Changeset.** If the change affects people who install `sentix-ai` (API, behavior, the
   widget, docs shipped in the package), add one with `npm run changeset` (pick `sentix-ai`,
   patch/minor/major, one or two lines of release notes). It is the short, user-facing release
   note; the `changelog/` entry stays the detailed development log. Tests-only, CI and internal-doc
   changes need none. Never bump versions by hand: the release workflow does it.
3. **README.md.** If the change affects anything a reader of `README.md` needs to know (new
   package, new public API, new setup step, changed usage, a new skill), update `README.md`
   in the same change. Skip this for internal-only refactors that don't change documented
   behavior.
4. **Use skills when one fits.** Before hand-writing a new `StorageAdaptor`, `Tool`, or
   `ChannelAdapter` implementation, check `skills/` first (see `## Skills` below) and use the
   matching one instead of writing the boilerplate from scratch — they already encode the
   correct contract, file layout, and doc/comment conventions for that kind of file.
5. **Final self-check.** Before declaring a coding task done, re-read the user's original
   request in full and confirm — explicitly, point by point — that every part of it was
   addressed. State what was done for each point; don't silently drop one because the rest
   went smoothly.

## On Release & Publish

1. Club all the `changelog/` entries and add a next release version entry in `CHANGELOG.md` on top of the versions section. Then remove those files from `changelog/`

## Frozen contracts (never move, rename or reorder)

The widget's version check (`apps/ui/src/version-check.ts`) runs before any other widget code, so it can
warn about a widget/backend version mismatch even when a breaking change makes the rest of the widget
crash. It only works while these two things stay exactly as they are, in every future version:

1. The `connection.apiUrl` option of `new SentixAI(...)`.
2. The first 7 bytes of the `GET /handshake` body (schema byte, then major / minor / patch as
   little-endian uint16, all XOR-masked). Add new handshake fields only after them. A golden-bytes test in
   `packages/protocol/src/handshake.test.ts` guards this; never "fix" that test by changing its expected bytes.

## Code quality

- **TypeScript strict, always.** `tsconfig.base.json` already sets `"strict": true` for every
  package — never weaken it, and never reach for `any` as a shortcut past a real type error.
- **JSDoc on every method, property, and class.** Document parameters, return value, and —
  when it isn't obvious from the name — *why* the thing exists, not just a restatement of the
  signature.
- **Comment logic in detail**, the way a large, well-maintained open-source project does:
  enough that a first-time contributor can follow non-obvious control flow without asking.
  This is a deliberate, repo-specific override of a terser default style — apply it to every
  file in this repo, including generated scaffolding.
- **Almost no external dependencies.** Default to Node built-ins (`node:sqlite`,
  `node:crypto`, etc.) and zero-dependency implementations — consistent with decisions
  already made in the DONE doc (bundled `node:sqlite` `Store`/`storageAdaptor`
  defaults, zero-dependency Canvas image re-encoding). The two already-approved exceptions
  are the Vercel AI SDK (agent runtime) and Preact (widget). Anything beyond those two needs
  a real, stated justification — never add a dependency purely for convenience, and prefer
  the smallest, most narrowly-scoped package when one is genuinely required.

## Skills

Scaffolding generators for the plug-in shapes this project is built around — see each
`skills/<name>/SKILL.md` for the exact contract it targets and the questions it asks before
generating:

- `skills/create-storage-adaptor` — a new `StorageAdaptor` implementation (conversation
  persistence: messages, feedback, deletion) for a specific backing store.
- `skills/create-tool` — a new customer-authored tool (`defineSentixTool`) for the Agent Runtime.
- `skills/create-channel-adapter` — a new channel/"usage layer" (WhatsApp, Telegram, WeChat,
  a custom web surface, ...) that translates a channel's native format into the Chat Protocol.
- `skills/create-flow` — a new guided-mode conversation flow (`GuidedFlow`) for
  `createSentixGuidedServer`, the LLM-free menu-tree server.

Each generated file follows the `## Code quality` rules above — strict TypeScript, full
JSDoc, detailed inline comments, minimal dependencies — as part of what the skill produces,
not as a separate manual pass afterward.
