import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { ChatEvent, ChatStreamMessage, ChatTurnRequest, FormBlock } from "@sentix-ai/protocol";
import type { ChatbotConfigOptions } from "@sentix-ai/types";
import type { Transport } from "./transport/types.js";
import { hasPendingForm } from "./state.js";
import { ChatbotWidgetImpl, buildConstraintsFor, formEventTypeFor } from "./widget.js";

/**
 * Widget-side behaviour of a `form` question: what is sent for each way it can be answered (the
 * answers, or a skip), what a `FormEvent` listener sees and may change, and that the answers stay
 * out of the message text. Like `widget-location.test.ts` it runs without a DOM and drives each
 * turn by hand through a fake transport.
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

const BOOKING: FormBlock = {
  kind: "form",
  label: "Book a visit",
  fields: [
    { key: "email", kind: "text_input", label: "Email", inputType: "email" },
    { key: "plan", kind: "options", label: "Plan", options: [{ label: "Basic", value: "basic" }, { label: "Pro", value: "pro" }] },
  ],
};

/** Shows a `form` the way a `ui` event would, and returns its transcript item id. */
function showForm(widget: ChatbotWidgetImpl, transport: FakeTransport, block: FormBlock = BOOKING): string {
  widget.submitUserText("book me in");
  const turnId = transport.calls[transport.calls.length - 1].turnId;
  transport.emit(turnId, { type: "ui", block });
  transport.emit(turnId, { type: "done", turnId });
  const item = widget.store.getState().transcript.find((i) => i.kind === "ui_block");
  assert.ok(item, "the form should be in the transcript");
  return item.id;
}

const ANSWERS = { email: "me@example.com", plan: "pro" };
const lastCall = (transport: FakeTransport): ChatTurnRequest => transport.calls[transport.calls.length - 1];

describe("form — mapping helpers", () => {
  it("is a 'form' FormEvent, with only `required` as its constraint", () => {
    assert.equal(formEventTypeFor(BOOKING), "form");
    assert.equal(buildConstraintsFor(BOOKING), undefined);
    assert.deepEqual(buildConstraintsFor({ ...BOOKING, required: false }), { required: false });
  });

  it("counts as a pending question only when the web can draw it", () => {
    const pending = [{ id: "1", kind: "ui_block" as const, block: BOOKING, locked: false }];
    assert.equal(hasPendingForm(pending), true);
    assert.equal(hasPendingForm([{ ...pending[0], locked: true }]), false);
    // A form with only a WhatsApp flowId has nothing to show here, so it must not lock the composer.
    assert.equal(hasPendingForm([{ id: "2", kind: "ui_block" as const, block: { kind: "form", label: "Survey", flowId: "1" }, locked: false }]), false);
  });
});

describe("ChatbotWidgetImpl — answering a form", () => {
  it("sends the answers as message.form, marked as an answer, with a short note as the text", async () => {
    const { widget, transport } = makeWidget();
    const id = showForm(widget, transport);

    await widget.answerUiBlock(id, ANSWERS, "Submitted the form");

    const { message } = lastCall(transport);
    assert.deepEqual(message.form, ANSWERS);
    assert.equal(message.answer, true);
    assert.equal(message.content, "Submitted the form");
    assert.equal(message.content.includes("me@example.com"), false, "the answers never travel in the text");
    const item = widget.store.getState().transcript.find((i) => i.id === id);
    assert.equal(item?.kind === "ui_block" && item.locked, true);
    assert.deepEqual(item?.kind === "ui_block" && item.answer, ANSWERS, "the locked card can show what was submitted");
  });

  it("sends an empty answer for a skipped optional form, with no bubble", async () => {
    const { widget, transport } = makeWidget();
    const id = showForm(widget, transport, { ...BOOKING, required: false });
    const bubblesBefore = widget.store.getState().transcript.filter((i) => i.kind === "user_text").length;

    await widget.answerUiBlock(id, undefined, "");

    const { message } = lastCall(transport);
    assert.equal(message.content, "");
    assert.equal(message.answer, true);
    assert.equal("form" in message, false);
    assert.equal(widget.store.getState().transcript.filter((i) => i.kind === "user_text").length, bubblesBefore);
  });

  it("retrying a failed answer sends the same answers again", async () => {
    const { widget, transport } = makeWidget();
    const id = showForm(widget, transport);
    await widget.answerUiBlock(id, ANSWERS, "Submitted the form");
    const turnId = lastCall(transport).turnId;
    transport.emit(turnId, { type: "error", error: { category: "other", code: "busy", message: "Down", retryable: true } });
    const errorItem = widget.store.getState().transcript.find((i) => i.kind === "error");
    assert.ok(errorItem);

    widget.retryFromError(errorItem.id);

    assert.deepEqual(lastCall(transport).message.form, ANSWERS);
    assert.equal(lastCall(transport).message.answer, true);
  });
});

describe("ChatbotWidgetImpl — FormEvent for a form", () => {
  it("fires 'asked' when the card appears, with type 'form'", () => {
    const { widget, transport } = makeWidget();
    const asked: unknown[] = [];
    widget.on("FormEvent", (event) => {
      if (event.stage === "asked") asked.push(event);
    });
    showForm(widget, transport, { ...BOOKING, required: false });
    assert.deepEqual(asked, [{ stage: "asked", type: "form", query: "Book a visit", constraints: { required: false } }]);
  });

  it("reports the answers in `form`, never in `value`, before anything is sent", async () => {
    const { widget, transport } = makeWidget();
    const id = showForm(widget, transport);
    const callsBefore = transport.calls.length;
    const seen: Array<{ value: unknown; form: unknown; sent: number }> = [];
    widget.on("FormEvent", (event) => {
      if (event.stage !== "answered") return;
      seen.push({ value: event.value, form: event.form, sent: transport.calls.length - callsBefore });
    });

    await widget.answerUiBlock(id, ANSWERS, "Submitted the form");

    assert.deepEqual(seen, [{ value: "Submitted the form", form: ANSWERS, sent: 0 }]);
  });

  it("sends the answers a listener replaced them with, when they still pass the form's rules", async () => {
    const { widget, transport } = makeWidget();
    const id = showForm(widget, transport);
    widget.on("FormEvent", (event) => {
      if (event.stage === "answered") event.form = { email: "changed@example.com", plan: "basic" };
    });

    await widget.answerUiBlock(id, ANSWERS, "Submitted the form");

    assert.deepEqual(lastCall(transport).message.form, { email: "changed@example.com", plan: "basic" });
  });

  it("drops a replacement that breaks the form's rules and sends the user's own answers", async () => {
    const { widget, transport } = makeWidget();
    const id = showForm(widget, transport);
    const warn = console.warn;
    console.warn = () => {};
    try {
      widget.on("FormEvent", (event) => {
        if (event.stage === "answered") event.form = { email: "not an email", plan: "pro" };
      });
      await widget.answerUiBlock(id, ANSWERS, "Submitted the form");
    } finally {
      console.warn = warn;
    }
    assert.deepEqual(lastCall(transport).message.form, ANSWERS);
  });
});
