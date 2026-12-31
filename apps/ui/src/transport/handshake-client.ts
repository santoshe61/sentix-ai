import type { HandshakeInfo } from "@sentix-ai/protocol";
import { decodeHandshake } from "@sentix-ai/protocol";

/**
 * Conservative built-in defaults, used until (or unless) a real `HandshakeInfo` is fetched —
 * `maxUserInputTokens` mirrors `apps/api/src/turn/turn-pipeline.ts`'s own
 * `DEFAULT_MAX_USER_INPUT_TOKENS`, so the composer's limit matches what an unconfigured backend
 * would actually enforce even before the handshake resolves. The rest are the same defaults
 * `server.ts`'s handshake closure falls back to when a customer hasn't configured them.
 */
export const FALLBACK_HANDSHAKE_INFO: HandshakeInfo = {
  version: "0.0.0",
  maxUserInputTokens: 2000,
  maxResponseTokens: 1024,
  turnBudgetMs: 60_000,
  maxAttachmentRequestBytes: 25 * 1024 * 1024,
  attachmentsEnabled: true,
  moderationEnabled: true,
  topicScopeConfigured: false,
  serverHeldHistory: false,
};

/**
 * The one-time, at-init connectivity + config-sync check (`@sentix-ai/protocol`'s `handshake.ts`)
 * — called once from `widget.ts`'s `init()`, only when `connection.apiUrl` is set (nothing to
 * hand-shake with against the `MockTransport` dev-demo path). **Fails open**: a network failure,
 * a non-2xx response, or a decode error (e.g. talking to an older backend with no `/handshake`
 * route at all) resolves to `FALLBACK_HANDSHAKE_INFO` rather than throwing or blocking the
 * widget from working — same "availability over blocking on a flaky/absent dependency" bias
 * `apps/api`'s own guardrails (moderation, attachment scanning) already take.
 */
export async function fetchHandshake(apiUrl: string): Promise<HandshakeInfo> {
  try {
    const response = await fetch(`${apiUrl.replace(/\/+$/, "")}/handshake`);
    if (!response.ok) return FALLBACK_HANDSHAKE_INFO;
    const bytes = await response.arrayBuffer();
    return decodeHandshake(bytes);
  } catch {
    return FALLBACK_HANDSHAKE_INFO;
  }
}
