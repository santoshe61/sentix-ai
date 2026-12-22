import type { ChatStreamMessage, ChatTurnRequest } from "@sentix-ai/protocol";
import type { Transport } from "./types.js";

/**
 * The transport used when the widget has no `connection.apiUrl` and the host did not supply a
 * transport of its own (R5). It never produces an answer: a visitor must never be handed
 * scripted demo replies because someone forgot to configure the widget. The widget also shows a
 * visible configuration notice and locks the composer, so this is only the last line of defence
 * for any turn that still reaches the transport (for example `sendMessage(..., true)` from the
 * host page).
 *
 * The scripted `MockTransport` still exists for the dev page, which passes it explicitly.
 */
export class MisconfiguredTransport implements Transport {
  async sendTurn(
    _request: ChatTurnRequest,
    _onEvent: (message: ChatStreamMessage) => void,
    _signal: AbortSignal,
    _attachmentFiles?: Map<string, File>,
  ): Promise<void> {
    // Rejecting makes the widget report a transport failure and finish the turn, exactly as for
    // a network error; nothing is sent anywhere.
    throw new Error("The chat is not configured: connection.apiUrl is empty.");
  }
}
