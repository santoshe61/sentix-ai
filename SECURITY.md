# Security policy

Sentix-AI runs inside your own infrastructure, handles end-user conversations, and can call tools
that touch your systems, so security reports are taken seriously.

## Supported versions

Only the latest published release of [`sentix-ai`](https://www.npmjs.com/package/sentix-ai)
receives security fixes. While the version is below 1.0.0, fixes ship as a new patch or minor
release rather than being backported.

## Reporting a vulnerability

**Please do not open a public issue or pull request for a security problem.**

Use GitHub's private reporting instead: on the repository page, go to **Security > Advisories >
Report a vulnerability**. Include:

- what the issue is and which part is affected (backend, widget, a channel adapter, a skill's
  generated code),
- the version of `sentix-ai`,
- steps or a minimal example that reproduces it, and the impact you expect.

You can expect an acknowledgement within a few days. If the report is confirmed we will work on a
fix privately, publish a release, and credit you in the advisory unless you prefer not to be named.

## What is in scope

Anything in this repository that ships in the `sentix-ai` package: the Agent Runtime and
Execution/Security Gateway, hosting adapters, the Web and WhatsApp channels, content moderation and
attachment checks, history signing, and the widget (`dist/chatbot.js`).

The threat model and the protections the framework does and does not claim are written down in
[`docs/security-threat-model.md`](docs/security-threat-model.md). Prompt injection and model
misbehavior are mitigated, not eliminated, and that document says where; a report that a
determined prompt can still get past a prompt-based defense is a known limitation, but one that
shows a gap in the stated protections is welcome.

Vulnerabilities in a dependency (the Vercel AI SDK, Preact, a model provider's package) should be
reported to that project; tell us as well if Sentix-AI needs a change to avoid the problem.

## For people who run it

- Keep `security.allowedOrigins` to the origins that really embed the widget.
- Never put provider keys in source or in the widget config. They belong in the backend's
  environment.
- Pin the widget to an exact version and add the Subresource Integrity hash printed at release
  time (see "Distribution" in the README).
