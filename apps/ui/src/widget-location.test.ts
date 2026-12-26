import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { ChatEvent, ChatStreamMessage, ChatTurnRequest } from "@sentix-ai/protocol";
import type { ChatbotConfigOptions } from "@sentix-ai/types";
import type { Transport } from "./transport/types.js";
import { hasPendingForm } from "./state.js";
import { ChatbotWidgetImpl, buildConstraintsFor, formEventTypeFor } from "./widget.js";

/**
 * Widget-side behaviour of a `location_request` question: what is sent for each way the card can
 * be answered (a shared place, a typed address, a skip), what a `FormEvent` listener sees and may
 * change, and that the coordinates stay out of the message text. Like `widget-guided.test.ts` it
 * runs without a DOM and drives each turn by hand through a fake transport.
 */
class FakeTransport implements Transport {
  calls: ChatTurnRequest[] = [];
  private readonly handlers = new Map<string, (message: ChatStreamMessage) => void>();

  async sendTurn(request: ChatTurnRequest, onEvent: (message: ChatStreamMessage) => void): Promise<void> {
    this.calls.push(request);
    this.handlers.set(request.turnId, onEvent);
  }

  async cancelTurn(): Promise<void> {}

  emit(turnId: string, event: ChatEvent): void {
    this.handlers.get(turnId)?.({ conversationId: "conv-1", turnId, turnSequence: 1, timestamp: new Date().toISOString(), event });
  }
}

function makeWidget(configOverrides: Partial<ChatbotConfigOptions> = {}): { widget: ChatbotWidgetImpl; transport: FakeTransport } {
  const transport = new FakeTransport();
  const widget = new ChatbotWidgetImpl(
    { identity: { name: "Bot" }, connection: { apiUrl: "http://localhost" }, appearance: { autoInit: false, mount: false }, ...configOverrides },
    transport,
  );
  return { widget, transport };
}

/** Shows a `location_request` the way a `ui` event would, and returns its transcript item id. */
function showLocationRequest(widget: ChatbotWidgetImpl, transport: FakeTransport, required?: boolean): string {
  widget.submitUserText("deliver please");
  const turnId = transport.calls[transport.calls.length - 1].turnId;
  transport.emit(turnId, { type: "ui", block: { kind: "location_request", label: "Where should we deliver?", ...(required === undefined ? {} : { required }) } });
  transport.emit(turnId, { type: "done", turnId });
  const item = widget.store.getState().transcript.find((i) => i.kind === "ui_block");
  assert.ok(item, "the location request should be in the transcript");
  return item.id;
}

const PLACE = { latitude: 12.97, longitude: 77.59 };
const lastCall = (transport: FakeTransport): ChatTurnRequest => transport.calls[transport.calls.length - 1];

describe("location_request — mapping helpers", () => {
  it("is a 'location' FormEvent, with only `required` as its constraint", () => {
    assert.equal(formEventTypeFor({ kind: "location_request", label: "L" }), "location");
    assert.equal(buildConstraintsFor({ kind: "location_request", label: "L" }), undefined);
    assert.deepEqual(buildConstraintsFor({ kind: "location_request", label: "L", required: false }), { required: false });
  });

  it("counts as a pending question, so the composer stays locked until it is answered", () => {
    const pending = [{ id: "1", kind: "ui_block" as const, block: { kind: "location_request", label: "L" }, locked: false }];
    assert.equal(hasPendingForm(pending), true);
    assert.equal(hasPendingForm([{ ...pending[0], locked: true }]), false);
  });
});

describe("ChatbotWidgetImpl — answering a location_request", () => {
  it("sends the place as message.location, marked as an answer, with no coordinates in the text", async () => {
    const { widget, transport } = makeWidget();
    const id = showLocationRequest(widget, transport);

    await widget.answerUiBlock(id, PLACE, "Shared my location");

    const { message } = lastCall(transport);
    assert.deepEqual(message.location, PLACE);
    assert.equal(message.answer, true);
    assert.equal(message.content, "Shared my location");
    assert.equal(JSON.stringify(message.content).includes("12.97"), false);
    const item = widget.store.getState().transcript.find((i) => i.id === id);
    assert.equal(item?.kind === "ui_block" && item.locked, true);
  });

  it("sends a typed address as an ordinary message: no place, not an answer", async () => {
    const { widget, transport } = makeWidget();
    const id = showLocationRequest(widget, transport);

    await widget.answerUiBlock(id, "12 Main St, Bengaluru", "12 Main St, Bengaluru");

    const { message } = lastCall(transport);
    assert.equal(message.content, "12 Main St, Bengaluru");
    assert.equal("location" in message, false);
    assert.equal("answer" in message, false);
  });

  it("sends an empty answer for a skipped optional question, with no bubble", async () => {
    const { widget, transport } = makeWidget();
    const id = showLocationRequest(widget, transport, false);
    const bubblesBefore = widget.store.getState().transcript.filter((i) => i.kind === "user_text").length;

    await widget.answerUiBlock(id, undefined, "");

    const { message } = lastCall(transport);
    assert.equal(message.content, "");
    assert.equal(message.answer, true);
    assert.equal("location" in message, false);
    assert.equal(widget.store.getState().transcript.filter((i) => i.kind === "user_text").length, bubblesBefore);
  });

  it("retrying a failed answer sends the same place again", async () => {
    const { widget, transport } = makeWidget();
    const id = showLocationRequest(widget, transport);
    await widget.answerUiBlock(id, PLACE, "Shared my location");
    const turnId = lastCall(transport).turnId;
    transport.emit(turnId, { type: "error", error: { category: "other", code: "busy", message: "Down", retryable: true } });
    const errorItem = widget.store.getState().transcript.find((i) => i.kind === "error");
    assert.ok(errorItem);

    widget.retryFromError(errorItem.id);

    assert.deepEqual(lastCall(transport).message.location, PLACE);
    assert.equal(lastCall(transport).message.answer, true);
  });
});

describe("ChatbotWidgetImpl — FormEvent for a location", () => {
  it("fires 'asked' when the card appears, with type 'location'", () => {
    const { widget, transport } = makeWidget();
    const asked: unknown[] = [];
    widget.on("FormEvent", (event) => {
      if (event.stage === "asked") asked.push(event);
    });
    showLocationRequest(widget, transport, false);
    assert.deepEqual(asked, [{ stage: "asked", type: "location", query: "Where should we deliver?", constraints: { required: false } }]);
  });

  it("reports the place in `location`, never in `value`, before anything is sent", async () => {
    const { widget, transport } = makeWidget();
    const id = showLocationRequest(widget, transport);
    const callsBefore = transport.calls.length;
    const seen: Array<{ value: unknown; location: unknown; sent: number }> = [];
    widget.on("FormEvent", (event) => {
      if (event.stage !== "answered") return;
      seen.push({ value: event.value, location: event.location, sent: transport.calls.length - callsBefore });
    });

    await widget.answerUiBlock(id, PLACE, "Shared my location");

    assert.deepEqual(seen, [{ value: "Shared my location", location: PLACE, sent: 0 }]);
  });

  it("sends the place a listener replaced it with, when that is a valid place", async () => {
    const { widget, transport } = makeWidget();
    const id = showLocationRequest(widget, transport);
    widget.on("FormEvent", (event) => {
      if (event.stage === "answered") event.location = { latitude: 1, longitude: 2, name: "Depot" };
    });

    await widget.answerUiBlock(id, PLACE, "Shared my location");

    assert.deepEqual(lastCall(transport).message.location, { latitude: 1, longitude: 2, name: "Depot" });
  });

  it("drops a replacement that is not a valid place and sends the user's own", async () => {
    const { widget, transport } = makeWidget();
    const id = showLocationRequest(widget, transport);
    const warn = console.warn;
    console.warn = () => {};
    try {
      widget.on("FormEvent", (event) => {
        if (event.stage === "answered") event.location = { latitude: 999, longitude: 0 };
      });
      await widget.answerUiBlock(id, PLACE, "Shared my location");
    } finally {
      console.warn = warn;
    }
    assert.deepEqual(lastCall(transport).message.location, PLACE);
  });
});

describe("text event hint", () => {
  it("is kept on the agent_text transcript item, and left off when absent", () => {
    const { widget, transport } = makeWidget();
    widget.submitUserText("hello");
    const turnId = lastCall(transport).turnId;
    transport.emit(turnId, { type: "text", content: "Found it", hint: "Only used for delivery" });
    transport.emit(turnId, { type: "text", content: "Anything else?" });
    transport.emit(turnId, { type: "done", turnId });
    const agent = widget.store.getState().transcript.filter((i) => i.kind === "agent_text");
    assert.equal(agent[0].kind === "agent_text" ? agent[0].hint : "x", "Only used for delivery");
    assert.ok(agent[1] && !("hint" in agent[1]));
  });
});
