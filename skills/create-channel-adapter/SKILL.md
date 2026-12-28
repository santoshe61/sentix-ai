---
name: create-channel-adapter
description: Scaffold a new channel adapter — a "usage layer" like Telegram, WeChat, SMS, Slack, or a custom web surface — that translates a channel's native message format into the Chat Protocol, following the @sentix-ai/types ChannelAdapter contract.
---

# Create a Channel Adapter

WhatsApp already ships built-in — `apps/api/src/channel/whatsapp-channel.ts` (translation:
webhook signature verification, identity mapping, `ui`-block downgrade to buttons/lists,
inbound-media download) and `apps/api/src/hosting/whatsapp-adapter.ts` (the webhook's own HTTP
routes, composed into `createChatbotServer`'s handler by `server.ts`) — not something a customer
needs to scaffold. This skill is for every *other* channel; treat the WhatsApp pair as the
worked reference implementation to study before generating a new one, alongside the two docs
below.

Scaffolds an implementation of `ChannelAdapter<TTarget>` from
`packages/types/src/channel-adapter.ts`. Read that file first — it's a two-method contract on
purpose. Then read the design doc → `## Channel adapters` and
`## WhatsApp identity & webhook security`, and skim `whatsapp-channel.ts`/`whatsapp-adapter.ts`
themselves, before generating anything: every channel is **architecturally the same shape**,
"an adapter that translates protocol events, never a fork of the Agent Runtime" — the generated
code must never duplicate or reimplement any Agent Runtime / Execution Gateway logic, only
translate at the edges.

## Before generating, ask

1. **Channel name** (Telegram, WeChat, SMS, Slack, a custom web surface, ...).
2. **Inbound shape** — webhook push, or does the channel need polling? If webhook-based: does
   the channel sign its payloads (like Meta does for WhatsApp — see `verifyWebhookSignature` in
   `whatsapp-channel.ts` for a worked HMAC example, timing-safe comparison included)? If yes,
   signature verification is **not optional** — generate it and check it before any payload
   parsing happens, not left as a TODO. Quote the reasoning directly in a comment: an unverified
   webhook endpoint is a direct way to inject fake messages into a customer's conversations
   (the design doc, same section as above).
3. **Identity mapping** — what does this channel use to identify a sender (phone number, chat
   ID, user ID), and how should that map to a `conversationId`? Same open question the
   WhatsApp adapter answers via its optional `WhatsAppConfig.mapIdentity` hook (default: use the
   channel's own sender id directly as both `conversationId` and `token` when the customer
   hasn't supplied their own lookup) — ask, don't assume a shape, and consider offering the same
   kind of optional customer-supplied override rather than hardcoding one identity scheme.
4. **Channel constraints** worth downgrading for, analogous to WhatsApp's documented ones
   (24h session window — deliberately *not* mechanically enforced, see
   `WhatsAppChannelAdapter`'s own doc comment on why that's "LLM instructed" instead —
   template-message approval, buttons capped at 3, lists capped at 10 rows, no streaming):
   message length limits, rich-content support, rate limits, whether the
   channel supports anything like the protocol's `ui` blocks natively or needs everything
   downgraded to plain text/quick-replies.
5. **Where the file should live** — default: a new workspace package,
   `packages/channel-adapter-<name>/`, mirroring `packages/protocol` / `packages/types`
   (own `package.json` as `@sentix-ai/channel-adapter-<name>`, `tsconfig.json` extending
   `tsconfig.base.json`, `src/index.ts`).

## What to generate

```ts
import type { ChannelAdapter } from "sentix-ai/types";
import type { ChatTurnRequest, ChatStreamMessage } from "sentix-ai/protocol";

/**
 * Whatever this channel needs to route an outbound reply — a chat/session id, an access
 * token reference, anything send() needs that ingest() doesn't produce as part of the
 * ChatTurnRequest itself. Deliberately opaque to the rest of the framework; owned entirely
 * by this adapter, same as every other ChannelAdapter's TTarget.
 */
interface <Name>Target {
  // <real fields for this channel>
}

/**
 * Translates <Channel Name>'s native message format to/from the Chat Protocol. Native to
 * <Channel Name>, not a fork of the Agent Runtime — this adapter only ever translates at the
 * edges; all conversation/agent/tool logic stays upstream, untouched.
 */
export class <Name>ChannelAdapter implements ChannelAdapter<<Name>Target> {
  /**
   * @param config - <credentials/config this channel's API needs — access tokens, webhook
   *   secret for signature verification, etc. Never log or echo these back in any protocol
   *   event; see the design doc → "## Secrets boundary">
   */
  constructor(private readonly config: <ConfigType>) {}

  /**
   * Inbound: raw webhook payload (or polled message) → ChatTurnRequest. Runs before the
   * Chat Application layer even sees the request — this is the Transport Layer's job for
   * this channel, same role `/chat` plays for the Web channel.
   */
  async ingest(rawPayload: unknown): Promise<ChatTurnRequest> {
    // 1. <verify the payload's signature/authenticity here if the channel supports one —
    //    reject before doing anything else if verification fails>
    // 2. <parse the native payload into whatever fields it actually carries>
    // 3. <map this channel's sender identity to a conversationId — unguessable, not
    //    sequential/predictable, per the design doc → "## Identifiers">
    // 4. <construct and return the ChatTurnRequest>
  }

  /**
   * Outbound: a Chat Protocol event → this channel's native send call. Downgrades anything
   * the channel can't represent natively (e.g. a `ui` options block → quick replies within
   * this channel's own limits) rather than dropping it silently — always leave a plain-text
   * fallback path for content this channel has no rich representation for.
   */
  async send(event: ChatStreamMessage, target: <Name>Target): Promise<void> {
    // 1. <switch on event type; for each Chat Protocol event kind this channel can represent
    //    natively, map it directly>
    // 2. <for anything requiring downgrade, explain the specific downgrade rule and why —
    //    same pattern as the WhatsApp adapter's documented ui-block downgrade>
    // 3. <the actual outbound API call to this channel>
  }
}
```

Fill every placeholder with the real constraints gathered above — a channel adapter that
doesn't verify webhook signatures (when the channel supports them) or that silently drops
unsupported content instead of downgrading it is not acceptable output from this skill.

## Media blocks

Decide what the channel does with a `media` block (a picture or video): show it if it can, otherwise send the block's `fallback` text
(or its caption and `url`) so the visitor still gets the content. Do not drop it silently. See `guides/images-and-video.md`.

## After generating

Follow `CLAUDE.md` → `## Every code change`: changelog entry, README update (new channels are
exactly the kind of thing a reader of `README.md` needs to know about), and a final
point-by-point check — signature verification, identity mapping, and the downgrade rules all
need to be actually present, not stubbed, before the task is done.
