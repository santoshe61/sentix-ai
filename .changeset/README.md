# Changesets

Every pull request that changes what a `sentix-ai` user sees (API, behavior, widget, docs shipped
in the package) adds a changeset: run `npm run changeset`, pick `sentix-ai`, choose
patch / minor / major, and write one or two lines for the release notes.

The four workspace packages are versioned together (`fixed` in `config.json`), and only
`sentix-ai` is published; the others are bundled into it. Pull requests that only touch tests,
CI or internal docs need no changeset.

When changesets reach `master`, the release workflow opens a "Version Packages" pull request that
bumps the version and writes `apps/api/CHANGELOG.md`. Merging that pull request publishes to npm.
