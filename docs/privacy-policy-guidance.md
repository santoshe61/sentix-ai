# Privacy policy guidance

**Audience: whoever owns your privacy policy** (legal/compliance, or the founder wearing that
hat) — not a developer doc. If you're implementing, see `README.md` instead; this doc exists
because this framework is self-hosted and open to any use case, so it can't ship a privacy policy
for you the way a SaaS vendor's own ToS would cover their service. This tells you what to check in
*your own* policy for the data your specific bot/tools end up handling.

## The framework itself is not a data processor

`createChatbotServer()` runs inside your own infrastructure — see the design doc →
"## Foundational decision". We (the framework's authors) never see your conversations, your
tools' data, or your end users' information; there is no hosted service in the loop to name in a
"third parties who process your data" section. What *does* need naming there is whatever *you*
plugged in — see "Third parties in your own data path" below.

## No retention by default — but check which mode you're actually running

- **Client-held history (default, no `storageAdaptor` configured):** the widget keeps the
  transcript in the end user's own browser and resends it each turn; your backend holds no
  long-term conversation history at all. If this is your setup, "how long do you retain chat
  transcripts" is genuinely "we don't" — but say so accurately, don't just assume it without
  checking.
- **Server-held history (opt-in via `storageAdaptor`):** if you've configured one, your backend
  *does* persist conversations — for however long your `storageAdaptor` implementation keeps
  them. This is now a real retention period your policy needs to state, and (depending on
  jurisdiction) may need its own deletion/export mechanism.
- **`letUserDownloadTranscript`:** if enabled, your policy should mention that end users can
  export their own conversation — a data-portability feature worth naming, not just a UX detail.
- **The `done`/close event:** every conversation ends with an event carrying the full transcript,
  which your own backend code can persist or discard — whatever you choose to do with it in your
  own event listener is *your* retention decision, and needs to be reflected in your policy
  regardless of what `storageAdaptor` does or doesn't do.

## Disclose AI involvement to your end users

A growing legal requirement in several jurisdictions, not just good practice: end users should be
able to tell they're talking to an AI, not a human, unless you've explicitly handed the
conversation to a human agent (`setAgentIdentity({ type: "human" })` — the widget already renders
a distinct notice for that transition). If your bot can ever claim or imply a human identity
without that call, fix that before worrying about the policy wording.

## Third parties in your own data path

Everything below is *your* configuration choice, and each one is a real third party your privacy
policy needs to name if you use it — the framework doesn't pick any of these for you:

- **Your LLM provider** — whatever you passed to `ai.model` (OpenAI, Anthropic, a self-hosted
  model, ...). Every user message, and depending on your tools, potentially business data too,
  is sent to this provider. Check their own data-use/training policy, not just their marketing
  page — providers differ on whether API traffic is used for model training by default.
  Content-moderation classification (`guardrails.moderation`, on by default) reuses this same
  provider — mention it's the same data path, not a separate one.
- **Meta / WhatsApp Business API** — if you've configured the `whatsapp` channel, message content
  passes through Meta's infrastructure under their own terms, separate from your LLM provider's.
- **Wherever `processAttachment` uploads files** — your own implementation decides where attached
  files end up (your own storage, a third-party bucket, ...). Name whatever you actually chose.
- **`scanAttachment`, if configured** — a malware-scanning service you've wired in
  (`guardrails.attachmentSecurity.scanAttachment`) typically receives the file's bytes to do its
  job; another third party to name if it's an external service rather than something running
  entirely on your own infra.

## Attachments: what happens before a file reaches you

The widget's client-side optimization (image re-encoding, PDF structural recompression) and
original-quality retention both happen **in the end user's own browser** — nothing about that
step touches your infrastructure or a third party; it's worth a line in your policy only if your
audience cares about that level of detail. The optimized (and, if the model asks for it, later
the original) file is what actually reaches your backend and, from there, your own
`processAttachment` handler — same disclosure obligations as any other file upload feature you'd
build yourself.

## A short checklist for updating your actual policy

- [ ] State which history mode you're running (client-held vs. `storageAdaptor`) and, if
      server-held, an actual retention period.
- [ ] Name every LLM/AI provider your `ai.model` config actually sends data to.
- [ ] Name the WhatsApp channel, if enabled.
- [ ] Name wherever `processAttachment` stores uploaded files.
- [ ] Name any `scanAttachment` third-party service, if configured.
- [ ] Confirm your bot discloses its AI identity to end users (see above) — a policy statement
      doesn't substitute for the disclosure itself.
- [ ] If `letUserDownloadTranscript` is on, mention the export capability.
- [ ] Re-check this list whenever you add a new tool that talks to a new external system — a
      tool calling your own CRM/ERP is exactly the kind of "third party in the data path" this
      whole doc is about, just one the framework has no way to know about ahead of time.

See also `docs/security-threat-model.md` for the security side of the same surface area (what the
framework guarantees vs. what's your responsibility) and `docs/guardrails-options.md` for the
content-moderation/attachment-security config this doc references.
