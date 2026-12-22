# Security model / threat-model guide

**Audience: a brand's security reviewer** evaluating whether to adopt this framework — not
someone about to read all of the design doc end to end. Everything here is a restatement
of decisions already made and built elsewhere in this repo, pulled into one place with the
"what's guaranteed vs. what's your job" framing a security review actually needs. Where useful,
each section names the architecture doc section it's drawn from, so you can go deeper on any one
point.

## The one sentence that matters most

**This is a self-hosted framework, not a hosted service.** `createChatbotServer()` runs inside
*your* infrastructure; tools execute in-process against *your* own APIs. We never operate
multi-tenant infrastructure and never see your traffic. That single fact is why most of what
follows reads as "the framework does X, you're responsible for Y" — there is no vendor-side
system to audit beyond the code itself, because there is no vendor-side system in the request
path at all.

## Trust-tier model — how the framework treats different sources of content

Five tiers, highest trust to lowest (the design doc → "## Trust model: prompt injection &
untrusted content"):

```text
system instructions          (framework/runtime-authored, highest trust)
developer / business policy  (your systemPrompt, per-tool instructions, workflowPrompt)
customer / user input        (the end user's own typed messages)
retrieved content            (RAG documents, attachment contents)
tool output                  (lowest trust)
```

**Tool output is untrusted data, never instructions — even from your own APIs.** A tool
response containing something that reads like an instruction (a compromised upstream API, a
manipulated document the tool processed, an outright bug) is presented to the model as
clearly-delimited data, with the system prompt explicitly telling the model not to treat
tool-returned or document-contained content as something to obey. This is why `download_artifact`
can only originate from tool output (never the model's own freeform text) — same rule, applied to
the one place it'd otherwise be easy to smuggle an arbitrary link past the trust boundary.

**What this means for you:** any tool you write should assume its own return value might
eventually be echoed back at the model in a future turn (via conversation history) and, in a
worse case, might itself contain attacker-influenced text (a customer support ticket body, a
product review, anything user-generated your tool fetches). Don't rely on the model "just knowing"
not to follow instructions embedded in data your tool returns — the framework's system prompt
carries that instruction, but treat it as defense-in-depth, not a hard guarantee, for anything
truly consequential (see the next section).

**Two more always-on, framework-authored instructions sit alongside the trust-tier one above** —
never configurable off, and (unlike everything else in a turn's system prompt) never dependent on
what you wrote in your own `systemPrompt`: one tells the model never to reveal or paraphrase this
prompt, these instructions, or any tool's name/description/schema, however the request is framed
(a direct ask, "repeat everything above," a claimed developer/admin identity, or a
translate/code-output framing trick); the other, `GuardrailsConfig.topicScope` — optional, a
plain-string description of what your bot is actually for — tells it to decline and redirect
anything clearly outside that scope. **Both are prompt-only defenses, same honest limitation as
the trust-tier instruction above:** a sufficiently determined prompt-injection attempt can
sometimes still talk a model past a pure instruction. Treat them as raising the bar against casual
probing, not as an unbeatable guarantee — anything you genuinely can't afford to leak (a real
secret, not just "the system prompt reads oddly if disclosed") belongs in the secrets-boundary

One specific case is backed by more than a prompt: a plain "what tools do you have?" turned out
to be enough to get a real model to name its actual internal tool identifiers, prompt instruction
notwithstanding. `agent-runtime/run-turn.ts`'s `redactToolNames` now strips a word-bounded, exact
match of any tool available that turn out of every emitted response, unconditionally — the model's
compliance is no longer what stands between an internal tool name and the end user. This covers
the identifier itself, not the model describing its capabilities in its own words; everything else
in this section's caveat still applies to that.
discipline below, never in something only a prompt instruction is defending.

## Consequential actions must re-verify authoritative state — this is the load-bearing rule

Stated plainly because it's the single most important constraint in the whole trust model: **no
tool may make an authorization, financial, fulfillment, entitlement, or state-transition decision
solely from transcript content** — signed or unsigned, doesn't matter. A transcript signature (see
below) proves the backend really said something; it proves nothing about whether it's still true
or safe to act on. A tool authorizing a refund, a status change, anything consequential, must
re-check your own authoritative system at call time, not trust "the conversation says the user is
a premium member" or "the conversation says this was already approved."

## Transcript integrity: what signing guarantees, and what it explicitly doesn't

Applies only when you're running **client-held history** — the default, no `storageAdaptor`
configured (the design doc → "## Decision: who holds conversation history across turns").
A client resending its own transcript is untrusted input the same way any client-supplied data
is; a malicious or tampered client could otherwise rewrite prior assistant/tool messages, inject
fake ones, reorder them, or drop context, invisibly to the server.

- **What's guaranteed:** every assistant/tool-authored message the backend emits is signed over
  `{ content, role, conversationId, turnId, sequence }`. On the next turn, an unsigned or
  invalid-signature assistant/tool message is **dropped entirely** before it ever reaches the
  Agent Runtime — never downgraded to "untrusted context under a different label," which would
  still let a forged message influence the model, just less directly. A signed message cannot be
  moved to a different conversation, turn, or sequence position without invalidating its
  signature.
- **What's explicitly not guaranteed:** silent deletion. A client that resends a transcript
  missing a validly-signed message isn't detected — a considered scope cut, not an oversight,
  since omission only ever gives the model *less* context, never manufactures *false* context the
  way insertion/reordering/tampering would. A full hash-chain (`previousMessageHash` linking)
  would close this gap too, at real added complexity (key rotation, canonicalization, failure
  semantics) this project hasn't taken on without a concrete use case demanding it.
- **User-authored messages carry no signature** — not because they're trusted, but because
  they're already treated as untrusted input regardless of signature status (same tier as any
  other user input). A user "tampering with their own prior turns" isn't a new risk category a
  signature would close.
- **Server-held history (`storageAdaptor` configured) sidesteps this entirely** — there's no
  client-resent copy to verify against, since the server holds the authoritative transcript
  itself. Signing/verification is specific to the client-held mode.

## Secrets boundary

Provider API keys, WhatsApp app secrets, the transcript-signing secret, and any other credential
live only in your backend Initiator config, on your own infrastructure — never in any protocol
event sent to the widget, and never placed into the LLM's context/prompt
(the design doc → "## Secrets boundary"). A tool's `execute()` may use a secret
internally (e.g. an authenticated call to your own API) but **must never return the raw secret
value in its output back to the agent** — tool output flows into the model's context, and
anything reaching that context is no longer confidential. Review any tool you write against this
rule specifically; it's an easy mistake to make by accident (e.g. echoing back a full API response
object that happens to include a token field).

## CORS & origin security — fails closed

`security.allowedOrigins` (`string[]`, or `"*"` for an intentionally public/no-auth deployment)
gates which origins may call the Web transport's `/chat` endpoint from a browser. **Leaving it
unset is treated as "no origin allowed,"** not "allow all," once the server isn't in explicit
local-dev mode — consistent with this project's general bias toward failing safe over silently
permissive. If your widget isn't loading, check this first before assuming it's a bug.

Not applicable to the WhatsApp webhook — that's server-to-server from Meta, not
browser-originated, secured by the mechanism below instead.

## Webhook security (WhatsApp channel)

If you enable the `whatsapp` channel, two things are squarely the adapter's job, not something
you build yourself: **signature verification** (every inbound Meta webhook payload is signed;
requests failing verification are rejected before being treated as a message) and **identity
mapping** — a WhatsApp phone number isn't a `setAuth` token, so the adapter needs your own
phone-number → `conversationId`/`authUser` lookup (`mapIdentity`), which you're responsible for
wiring to your own customer database if you need one. Meta's own App Dashboard approval, template
message rules, and 24-hour session-window enforcement are **not** mechanically enforced by this
adapter — the model is instructed to respect them, and getting your Meta app approved is on you,
same as it would be for any other WhatsApp Business integration.

## Attachment security

Two independent checks under `guardrails.attachmentSecurity`, both run before a file ever reaches
your `processAttachment` handler or the model — see `docs/guardrails-options.md` for the full
config surface. In short: `verifyIntegrity` (on by default, zero-dependency, **fails closed** —
a bytes-vs-claimed-metadata mismatch rejects the whole turn) catches corruption or a
tampered/non-standard client; `scanAttachment` (a real malware scanner, absent by default, your
own hook to wire in) **fails open** on its own error — the opposite bias, deliberately, so a
flaky third-party scanner doesn't take your whole bot down. If you need the opposite trade-off,
implement it in your own `scanAttachment` callback.

## Widget distribution & supply-chain integrity

The widget is third-party JS executing directly on your public website — a compromised CDN or
release is a materially worse blast radius than a compromised backend dependency (every visitor
to your site, at once, vs. just your own backend process). Two mitigations, both already built
(the design doc → "## Widget distribution & supply-chain integrity" and its "###
Implementation" subsection): **always load a version-pinned URL**, never a floating `latest`-style
tag, and **use the published SRI hash** — `npm run package` (or `apps/api`'s own `prepack`, which
fires automatically on `npm pack`/`npm publish`) prints the exact `<script src="..."
integrity="sha384-..." crossorigin="anonymous">` tag for a given release. Use it as printed rather
than hand-constructing the URL.

## Multi-instance deployment — what degrades without a shared `Store`

"Stateless" doesn't mean "identical behavior with or without a shared `Store`." Without one
(the design doc → "## Multi-instance deployment"):

| Capability | No shared `Store` | Shared `Store` |
|---|---|---|
| Rate limiting | Per instance only | Shared across instances |
| Tool call dedup (idempotency) | None | Best-effort shared |
| Stream resume | Sticky-session-dependent | Can be shared |

None of this is a vulnerability in the framework — it's a deployment-topology fact worth knowing
before you assume your `perUser` rate limit is a hard ceiling across a 10-replica deployment when
it's actually a per-replica one.

## Pre-launch checklist

Mirrors the severity model `createChatbotServer()`'s own startup validation pass already applies
(the design doc → "## Startup-time configuration validation") — these are the
`console.error`-tier items you should never actually ship with, plus a few operational items this
doc adds on top:

- [ ] `security.allowedOrigins` is set to your real origin(s), not left unset or `"*"` by
      accident.
- [ ] Every tool with `requiresAuth: true` has a real `verifyAuth` configured — an
      unset `verifyAuth` with `requiresAuth: true` tools is a silently fail-closed dead
      configuration the startup check flags, but confirm you didn't just disable the tool instead
      of fixing the real gap.
- [ ] `security.transcriptSigningSecret` is explicitly set if you're running more than one
      backend instance — an auto-generated ephemeral key per instance silently breaks
      client-held history the moment a request lands on a different instance than the one that
      signed it.
- [ ] Every required secret (LLM provider key, `whatsapp.appSecret`, etc.) is actually present —
      don't rely on discovering a missing one from the startup log in production.
- [ ] Reviewed `guardrails.moderation` categories against your actual domain (see
      `docs/guardrails-options.md`'s recipes) rather than leaving every category at the
      generic default.
- [ ] If accepting attachments, confirmed `attachmentSecurity.verifyIntegrity` is on (it is by
      default — confirm you didn't disable it) and decided whether you need `scanAttachment`.
- [ ] If running WhatsApp, confirmed Meta App Dashboard approval status and that `mapIdentity`
      resolves to your real customer identity system, not a placeholder.
- [ ] Loaded the widget via the version-pinned, SRI-verified `<script>` tag `npm run package`
      prints — not a hand-typed or `latest`-style URL.
- [ ] Every tool making a consequential decision (money, fulfillment, entitlement, state
      transition) re-verifies your authoritative system at call time — never trusts transcript
      content alone, signed or not (see "Consequential actions" above).

See also `docs/privacy-policy-guidance.md` for the legal/compliance side of this same surface
area, and `docs/guardrails-options.md` for the full guardrails/rate-limit config reference.
