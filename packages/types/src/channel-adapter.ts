import type { ChatTurnRequest, ChatStreamMessage } from "@sentix-ai/protocol";

/**
 * One shape both Web (native) and WhatsApp (translation) conform to, so a third channel is a
 * new implementation, not a fork of the Agent Runtime. `target` carries whatever the channel
 * needs to route an outbound event (a WhatsApp phone number + session-window state, an SSE
 * response stream for Web, etc.) — deliberately opaque here, owned by each adapter.
 */
export interface ChannelAdapter<TTarget = unknown> {
  ingest(rawPayload: unknown): Promise<ChatTurnRequest>;
  send(event: ChatStreamMessage, target: TTarget): Promise<void>;
}
