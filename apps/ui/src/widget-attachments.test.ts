import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { ChatEvent, ChatStreamMessage, ChatTurnRequest } from "@sentix-ai/protocol";
import type { ChatbotConfigOptions } from "@sentix-ai/types";
import type { Transport } from "./transport/types.js";
import { ChatbotWidgetImpl } from "./widget.js";

/**
 * `ChatbotWidgetImpl` normally needs a DOM (mount/render) — see README's own "component
 * rendering isn't covered" carve-out — but with `appearance.autoInit: false` the constructor
 * never touches `document` at all, so the retention/eviction/on-demand-resend logic under test
 * here (none of which is UI rendering) is fully testable under plain `node --test`.
 *
 * Records every `sendTurn` call and lets a test manually drive each turn's events via `emit` —
 * a real, black-box way to observe `originalAttachments` retention/eviction (a private field)
 * without reaching into private state: whether a synthetic resend turn actually happens, and
 * with which bytes, is the only thing that matters to a caller of this widget anyway.
 */
class FakeTransport implements Transport {
  calls: { request: ChatTurnRequest; attachmentFiles?: Map<string, File> }[] = [];
  private readonly handlers = new Map<string, (message: ChatStreamMessage) => void>();

  async sendTurn(request: ChatTurnRequest, onEvent: (message: ChatStreamMessage) => void, _signal: AbortSignal, attachmentFiles?: Map<string, File>): Promise<void> {
    this.calls.push({ request, attachmentFiles });
    this.handlers.set(request.turnId, onEvent);
  }

  emit(turnId: string, event: ChatEvent): void {
    this.handlers.get(turnId)?.({ conversationId: "conv-1", turnId, turnSequence: 1, timestamp: new Date().toISOString(), event });
  }
}

function makeWidget(configOverrides: Partial<ChatbotConfigOptions> = {}): { widget: ChatbotWidgetImpl; transport: FakeTransport } {
  const transport = new FakeTransport();
  const widget = new ChatbotWidgetImpl(
    {
      identity: { name: "Bot" },
      connection: { apiUrl: "" },
      appearance: { autoInit: false, mount: false },
      ...configOverrides,
    },
    transport,
  );
  return { widget, transport };
}

function jpeg(bytes: number, name = "photo.jpg"): File {
  return new File([new Uint8Array(bytes)], name, { type: "image/jpeg" });
}

describe("ChatbotWidgetImpl — original attachment retention", () => {
  it("sends original metadata, retains the original, and resends it when the agent requests it back", () => {
    const { widget, transport } = makeWidget();
    const optimized = new File([new Uint8Array(2)], "photo.webp", { type: "image/webp" });
    const original = jpeg(5000);

    widget.submitUserText("here's a photo", [{ file: optimized, original: { file: original, width: 100, height: 80 } }]);

    assert.equal(transport.calls.length, 1);
    const first = transport.calls[0];
    assert.equal(first.request.attachments?.length, 1);
    const attachmentId = first.request.attachments![0].id;
    assert.deepEqual(first.request.attachments![0].original, { size: 5000, width: 100, height: 80, format: "image/jpeg" });
    // The optimized file is what actually rides along on the wire, not the original.
    assert.equal(first.attachmentFiles?.get(attachmentId), optimized);

    transport.emit(first.request.turnId, { type: "ui", block: { kind: "request_original_attachment", attachmentId } });

    assert.equal(transport.calls.length, 2, "the agent's request should trigger an automatic second turn");
    const second = transport.calls[1];
    assert.equal(second.request.message.source, "programmatic");
    assert.equal(second.attachmentFiles?.size, 1);
    assert.equal([...second.attachmentFiles!.values()][0], original, "the resend must carry the true original's bytes");
  });

  it("does not include `original` metadata for a file that wasn't actually transformed", () => {
    const { widget, transport } = makeWidget();
    const file = jpeg(1000);
    widget.submitUserText("here", [{ file }]); // no `original` — nothing changed
    assert.equal(transport.calls[0].request.attachments![0].original, undefined);
  });

  it("silently ignores a request_original_attachment for an id with no retained original", () => {
    const { widget, transport } = makeWidget();
    widget.submitUserText("hello, no attachments here");
    transport.emit(transport.calls[0].request.turnId, { type: "ui", block: { kind: "request_original_attachment", attachmentId: "ghost" } });
    assert.equal(transport.calls.length, 1, "no resend turn should have been triggered for an unknown id");
  });

  it("evicts a retained original once its resend turn reaches done — a second request for the same id gets no further resend", () => {
    const { widget, transport } = makeWidget();
    const original = jpeg(5000);
    widget.submitUserText("photo", [{ file: new File([new Uint8Array(2)], "p.webp", { type: "image/webp" }), original: { file: original } }]);
    const attachmentId = transport.calls[0].request.attachments![0].id;
    const firstTurnId = transport.calls[0].request.turnId;

    transport.emit(firstTurnId, { type: "ui", block: { kind: "request_original_attachment", attachmentId } });
    assert.equal(transport.calls.length, 2);
    const resendTurnId = transport.calls[1].request.turnId;

    // A status event during the resend turn must not clobber the turnMeta bookkeeping that
    // remembers which attachment id this turn is resending (the merge-not-replace fix) —
    // otherwise the eviction below silently wouldn't happen.
    transport.emit(resendTurnId, { type: "status", label: "Thinking…" });
    transport.emit(resendTurnId, { type: "done", turnId: resendTurnId });

    transport.emit(firstTurnId, { type: "ui", block: { kind: "request_original_attachment", attachmentId } });
    assert.equal(transport.calls.length, 2, "the original should have been evicted after its one resend, so this second ask gets no new turn");
  });

  it("evicts every retained original as soon as the next user-authored turn is sent", () => {
    const { widget, transport } = makeWidget();
    const original = jpeg(5000);
    widget.submitUserText("photo", [{ file: new File([new Uint8Array(2)], "p.webp", { type: "image/webp" }), original: { file: original } }]);
    const attachmentId = transport.calls[0].request.attachments![0].id;
    const firstTurnId = transport.calls[0].request.turnId;
    transport.emit(firstTurnId, { type: "done", turnId: firstTurnId });

    // The user moves the conversation forward before the agent ever asks for the original.
    widget.submitUserText("actually never mind");
    assert.equal(transport.calls.length, 2);

    transport.emit(firstTurnId, { type: "ui", block: { kind: "request_original_attachment", attachmentId } });
    assert.equal(transport.calls.length, 2, "the original should already be gone once a new user turn was sent");
  });

  it("evicts the oldest retained original within one turn once retainOriginalsMaxBytes is exceeded", () => {
    // Deliberately a *single* turn carrying two attachments — a second submitUserText call would
    // itself evict everything from the prior turn (the "next user-authored turn" rule tested
    // above), which would make this test pass for the wrong reason. Isolating the byte-cap
    // eviction specifically requires multiple originals coexisting within one turn.
    const { widget, transport } = makeWidget({
      features: { attachments: { enabled: true, retainOriginalsMaxBytes: 6000 } },
    });
    const firstOriginal = jpeg(5000, "first.jpg");
    const secondOriginal = jpeg(5000, "second.jpg");

    widget.submitUserText("two photos", [
      { file: new File([new Uint8Array(2)], "a.webp", { type: "image/webp" }), original: { file: firstOriginal } },
      { file: new File([new Uint8Array(2)], "b.webp", { type: "image/webp" }), original: { file: secondOriginal } },
    ]);

    const [firstId, secondId] = transport.calls[0].request.attachments!.map((a) => a.id);
    const turnId = transport.calls[0].request.turnId;

    // Combined (10000 bytes) exceeds the 6000-byte cap — the first-inserted (older) original
    // should have been evicted to make room for the second.
    transport.emit(turnId, { type: "ui", block: { kind: "request_original_attachment", attachmentId: firstId } });
    assert.equal(transport.calls.length, 1, "the older original should have been evicted to stay under the cap");

    transport.emit(turnId, { type: "ui", block: { kind: "request_original_attachment", attachmentId: secondId } });
    assert.equal(transport.calls.length, 2, "the newer original should still be retained");
  });
});
