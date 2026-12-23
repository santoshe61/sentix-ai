import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { ChatEvent, ChatStreamMessage, ChatTurnRequest } from "@sentix-ai/protocol";
import { GUIDED_START_VALUE } from "@sentix-ai/protocol";
import type { ChatbotConfigOptions } from "@sentix-ai/types";
import type { Transport } from "./transport/types.js";
import { ChatbotWidgetImpl } from "./widget.js";

/**
 * Widget-side behaviour for guided mode and the R5 / retry fixes. Like `widget-attachments.test.ts`,
 * it runs the widget without a DOM (`autoInit: false`, `mount: false`) and drives each turn's
 * events by hand through a fake transport, so everything asserted here is visible state: the
 * requests the widget sent and the transcript it built.
 */
class FakeTransport implements Transport {
  calls: ChatTurnRequest[] = [];
  /** Every `cancelTurn` the widget made, in order. */
  cancelled: Array<{ turnId: string; token: unknown }> = [];
  private readonly handlers = new Map<string, (message: ChatStreamMessage) => void>();

  async sendTurn(request: ChatTurnRequest, onEvent: (message: ChatStreamMessage) => void): Promise<void> {
    this.calls.push(request);
    this.handlers.set(request.turnId, onEvent);
  }

  async cancelTurn(turnId: string, token: unknown): Promise<void> {
    this.cancelled.push({ turnId, token });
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
      connection: { apiUrl: "http://localhost" },
      appearance: { autoInit: false, mount: false },
      ...configOverrides,
    },
    transport,
  );
  return { widget, transport };
}

/** Puts an `options` block in the transcript the way a `ui` event would, and returns its item id. */
function showOptions(widget: ChatbotWidgetImpl, transport: FakeTransport, multiple = false): string {
  widget.submitUserText("hi");
  const turnId = transport.calls[transport.calls.length - 1].turnId;
  transport.emit(turnId, {
    type: "ui",
    block: {
      kind: "options",
      label: "Pick one",
      multiple,
      options: [
        { label: "Billing", value: "billing", description: "Invoices and payments" },
        { label: "Support", value: "support" },
      ],
    },
  });
  transport.emit(turnId, { type: "done", turnId });
  const items = widget.store.getState().transcript;
  const block = items.find((i) => i.kind === "ui_block");
  assert.ok(block, "the options block should be in the transcript");
  return block.id;
}

describe("ChatbotWidgetImpl — selection on option tap", () => {
  it("sends the tapped option's value as message.selection while the label stays the content", async () => {
    const { widget, transport } = makeWidget();
    const blockId = showOptions(widget, transport);

    await widget.answerUiBlock(blockId, "billing", "Billing");

    const request = transport.calls[transport.calls.length - 1];
    assert.equal(request.message.content, "Billing");
    assert.deepEqual(request.message.selection, { value: "billing" });
  });

  it("sends no selection for typed text", () => {
    const { widget, transport } = makeWidget();
    widget.submitUserText("billing please");
    assert.equal("selection" in transport.calls[0].message, false);
  });

  it("sends a multi-select answer as an array in message.selection.value", async () => {
    const { widget, transport } = makeWidget();
    const blockId = showOptions(widget, transport, true);

    await widget.answerUiBlock(blockId, ["billing", "support"], "Billing, Support");

    const request = transport.calls[transport.calls.length - 1];
    assert.equal(request.message.content, "Billing, Support");
    assert.deepEqual(request.message.selection, { value: ["billing", "support"] });
  });

  it("marks a card answer with message.answer, so an LLM server checks it against the question it sent", async () => {
    const { widget, transport } = makeWidget();
    const blockId = showOptions(widget, transport);

    await widget.answerUiBlock(blockId, "billing", "Billing");

    assert.equal(transport.calls[transport.calls.length - 1].message.answer, true);
  });

  it("does not mark typed text as an answer", async () => {
    const { widget, transport } = makeWidget();
    widget.submitUserText("hello");

    assert.equal("answer" in transport.calls[0].message, false);
  });
});

describe("ChatbotWidgetImpl — FormEvent answered runs first and may change the answer", () => {
  it("reports the raw answer before anything is sent or locked, and sends what a listener changed", async () => {
    const { widget, transport } = makeWidget();
    const blockId = showOptions(widget, transport);
    const callsBefore = transport.calls.length;
    let lockedWhileListening: boolean | undefined;
    let sentWhileListening = -1;

    widget.on("FormEvent", (event) => {
      if (event.stage !== "answered") return;
      const item = widget.store.getState().transcript.find((i) => i.id === blockId);
      lockedWhileListening = item?.kind === "ui_block" ? item.locked : undefined;
      sentWhileListening = transport.calls.length - callsBefore;
      assert.equal(event.value, "billing");
      event.value = "support";
    });
    await widget.answerUiBlock(blockId, "billing", "Billing");

    // The listener ran before the card was locked and before the turn was sent.
    assert.equal(lockedWhileListening, false);
    assert.equal(sentWhileListening, 0);
    const request = transport.calls[transport.calls.length - 1];
    assert.equal(request.message.content, "Support");
    assert.deepEqual(request.message.selection, { value: "support" });
  });

  it("waits for an async listener, in registration order", async () => {
    const { widget, transport } = makeWidget();
    const blockId = showOptions(widget, transport);
    const order: string[] = [];

    widget.on("FormEvent", async (event) => {
      if (event.stage !== "answered") return;
      await new Promise((resolve) => setTimeout(resolve, 5));
      order.push("first");
      event.value = "support";
    });
    widget.on("FormEvent", (event) => {
      if (event.stage !== "answered") return;
      order.push(`second saw ${String(event.value)}`);
    });
    await widget.answerUiBlock(blockId, "billing", "Billing");

    assert.deepEqual(order, ["first", "second saw support"]);
  });

  it("drops a change that fails the question's rules and sends the user's own answer", async () => {
    const { widget, transport } = makeWidget();
    const blockId = showOptions(widget, transport);
    const warn = console.warn;
    console.warn = () => {};
    try {
      widget.on("FormEvent", (event) => {
        if (event.stage === "answered") event.value = "not-an-offered-option";
      });
      await widget.answerUiBlock(blockId, "billing", "Billing");
    } finally {
      console.warn = warn;
    }
    assert.deepEqual(transport.calls[transport.calls.length - 1].message.selection, { value: "billing" });
  });

  it("skips a listener that throws and still sends the answer", async () => {
    const { widget, transport } = makeWidget();
    const blockId = showOptions(widget, transport);
    const error = console.error;
    console.error = () => {};
    try {
      widget.on("FormEvent", () => {
        throw new Error("host bug");
      });
      await widget.answerUiBlock(blockId, "billing", "Billing");
    } finally {
      console.error = error;
    }
    assert.deepEqual(transport.calls[transport.calls.length - 1].message.selection, { value: "billing" });
  });

  it("answers a block once even when Submit is pressed twice while a listener is still running", async () => {
    const { widget, transport } = makeWidget();
    const blockId = showOptions(widget, transport);
    const callsBefore = transport.calls.length;
    widget.on("FormEvent", async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });

    await Promise.all([widget.answerUiBlock(blockId, "billing", "Billing"), widget.answerUiBlock(blockId, "billing", "Billing")]);

    assert.equal(transport.calls.length - callsBefore, 1);
  });
});

describe("ChatbotWidgetImpl — reviewFiles", () => {
  /** Puts an `attachment_request` in the transcript and returns its item id. */
  function showUpload(widget: ChatbotWidgetImpl, transport: FakeTransport, validations?: { max?: number; maxSizeMB?: number }): string {
    widget.submitUserText("hi");
    const turnId = transport.calls[transport.calls.length - 1].turnId;
    transport.emit(turnId, { type: "ui", block: { kind: "attachment_request", label: "Photos", accept: "image", multiple: true, validations } });
    transport.emit(turnId, { type: "done", turnId });
    const block = widget.store.getState().transcript.find((i) => i.kind === "ui_block");
    assert.ok(block);
    return block.id;
  }
  const file = (name: string, size = 10) => new File([new Uint8Array(size)], name, { type: "image/png" });

  it("reports the raw files as a 'file' answer and returns a listener's replacement", async () => {
    const { widget, transport } = makeWidget();
    const blockId = showUpload(widget, transport);
    const picked = [file("a.png"), file("b.png")];
    let seen: unknown;

    widget.on("FormEvent", (event) => {
      if (event.stage !== "answered") return;
      seen = { type: event.type, query: event.query, value: event.value, same: event.files === picked };
      event.files = [file("joined.png")];
    });
    const result = await widget.reviewFiles(blockId, picked);

    assert.deepEqual(seen, { type: "file", query: "Photos", value: ["a.png", "b.png"], same: true });
    assert.deepEqual(result.map((f) => f.name), ["joined.png"]);
  });

  it("returns the user's own files when there is no listener or the replacement breaks a rule", async () => {
    const { widget, transport } = makeWidget();
    const blockId = showUpload(widget, transport, { max: 1 });
    const picked = [file("a.png")];
    assert.equal(await widget.reviewFiles(blockId, picked), picked);

    const warn = console.warn;
    console.warn = () => {};
    try {
      widget.on("FormEvent", (event) => {
        if (event.stage === "answered") event.files = [file("x.png"), file("y.png")]; // over max: 1
      });
      assert.equal(await widget.reviewFiles(blockId, picked), picked);
    } finally {
      console.warn = warn;
    }
  });
});

describe("ChatbotWidgetImpl — features.startOnOpen", () => {
  it("sends one silent programmatic start turn on first open, with no user bubble", () => {
    const { widget, transport } = makeWidget({ features: { startOnOpen: true } });

    widget.openWindow();

    assert.equal(transport.calls.length, 1);
    const message = transport.calls[0].message;
    assert.equal(message.content, "");
    assert.equal(message.source, "programmatic");
    assert.deepEqual(message.selection, { value: GUIDED_START_VALUE });
    // No local greeting either: the server's start node is the greeting.
    assert.deepEqual(widget.store.getState().transcript, []);
  });

  it("does not send it a second time when the window is closed and reopened", () => {
    const { widget, transport } = makeWidget({ features: { startOnOpen: true } });
    widget.openWindow();
    widget.closeWindow();
    widget.openWindow();
    widget.toggleWindow();
    widget.toggleWindow();
    assert.equal(transport.calls.length, 1);
  });

  it("sends it again for the new conversation after resetConversation", () => {
    const { widget, transport } = makeWidget({ features: { startOnOpen: true } });
    widget.openWindow();
    widget.resetConversation();
    assert.equal(transport.calls.length, 2);
    assert.notEqual(transport.calls[0].conversationId, transport.calls[1].conversationId);
  });

  it("does nothing when startOnOpen is off: the normal greeting is shown and nothing is sent", () => {
    const { widget, transport } = makeWidget();
    widget.openWindow();
    assert.equal(transport.calls.length, 0);
    assert.equal(widget.store.getState().transcript[0]?.kind, "agent_text");
  });
});

/**
 * Runs `body` with a just-enough fake `document` for `mount("body")` to succeed and with the Preact
 * render step stubbed out, so the opening behaviour of a window that is already open at mount time
 * can be tested without a DOM library.
 */
function withFakeDocument(widget: ChatbotWidgetImpl, body: () => void): void {
  const fakeElement = (): Record<string, unknown> => ({
    style: {},
    appendChild: () => undefined,
    remove: () => undefined,
  });
  const fakeBody = fakeElement();
  const original = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: {
      body: fakeBody,
      head: fakeBody,
      getElementById: () => ({}),
      createElement: fakeElement,
      querySelector: () => fakeBody,
    },
  });
  try {
    Object.assign(widget, { renderTree: () => undefined });
    body();
  } finally {
    if (original) Object.defineProperty(globalThis, "document", original);
    else Reflect.deleteProperty(globalThis, "document");
  }
}

describe("ChatbotWidgetImpl — a window that is already open when it mounts (B9, B10)", () => {
  it("floating + autoInit + startOnOpen sends exactly one start turn at mount", () => {
    const { widget, transport } = makeWidget({ features: { startOnOpen: true } });
    // `makeWidget` turns autoInit off; the window itself must still begin open, as it does by default.
    widget.store.setState({ windowOpen: true });

    withFakeDocument(widget, () => widget.mount("body"));

    assert.equal(transport.calls.length, 1);
    assert.deepEqual(transport.calls[0].message.selection, { value: GUIDED_START_VALUE });

    // Closing and reopening must not send a second one.
    widget.closeWindow();
    widget.openWindow();
    assert.equal(transport.calls.length, 1);
  });

  it("a closed floating window sends nothing at mount, only on first open", () => {
    const { widget, transport } = makeWidget({ features: { startOnOpen: true } });
    widget.store.setState({ windowOpen: false });

    withFakeDocument(widget, () => widget.mount("body"));
    assert.equal(transport.calls.length, 0);

    widget.openWindow();
    assert.equal(transport.calls.length, 1);
  });

  it("shows the normal greeting at mount when the window starts open and startOnOpen is off", () => {
    const { widget, transport } = makeWidget();
    widget.store.setState({ windowOpen: true });

    withFakeDocument(widget, () => widget.mount("body"));

    assert.equal(transport.calls.length, 0);
    assert.equal(widget.store.getState().transcript[0]?.kind, "agent_text");
  });

  it("shows a configured i18n greeting above the start turn instead of dropping it", () => {
    const { widget, transport } = makeWidget({
      features: { startOnOpen: true },
      i18n: { strings: { greeting: "Welcome to Acme" } },
    });

    widget.openWindow();

    const [first] = widget.store.getState().transcript;
    assert.equal(first.kind, "agent_text");
    assert.equal(first.kind === "agent_text" ? first.content : "", "Welcome to Acme");
    assert.equal(transport.calls.length, 1);

    // Reopening does not repeat the bubble.
    widget.closeWindow();
    widget.openWindow();
    assert.equal(widget.store.getState().transcript.length, 1);
  });

  it("shows the configured greeting again for the new conversation after a reset", () => {
    const { widget, transport } = makeWidget({
      features: { startOnOpen: true },
      i18n: { strings: { greeting: "Welcome to Acme" } },
    });
    widget.openWindow();
    widget.resetConversation();

    assert.equal(transport.calls.length, 2);
    const items = widget.store.getState().transcript;
    assert.equal(items.length, 1);
    assert.equal(items[0].kind === "agent_text" ? items[0].content : "", "Welcome to Acme");
  });
});

describe("ChatbotWidgetImpl — remembering a signed question (B5)", () => {
  it("sends the backend's signed note about a ui block back with the next turn", () => {
    const { widget, transport } = makeWidget();
    widget.submitUserText("hi");
    const turnId = transport.calls[0].turnId;
    const signed = {
      role: "assistant" as const,
      content: '[Asked the visitor: "Pincode?"]',
      conversationId: "conv-1",
      turnId,
      sequence: 2,
      signature: "sig",
    };
    transport.emit(turnId, { type: "ui", block: { kind: "text_input", label: "Pincode?" }, signed });
    transport.emit(turnId, { type: "done", turnId });

    widget.submitUserText("560001");

    const sent = transport.calls[1].transcriptSoFar ?? [];
    assert.ok(sent.some((entry) => entry.role === "assistant" && entry.content.includes("Pincode?")));
  });
});

describe("ChatbotWidgetImpl — R5 missing apiUrl", () => {
  it("shows a visible configuration error, locks the composer and never answers", () => {
    const originalError = console.error;
    console.error = () => {};
    try {
      const widget = new ChatbotWidgetImpl({
        identity: { name: "Bot" },
        connection: { apiUrl: "" },
        appearance: { autoInit: false, mount: false },
      });
      const state = widget.store.getState();
      assert.equal(state.composerLocked, true);
      const [notice] = state.transcript;
      assert.equal(notice.kind, "error");
      assert.match(notice.kind === "error" ? notice.message : "", /isn't set up/);

      // A host calling sendMessage(..., true) must not produce a bubble or an answer either.
      widget.sendMessage("hello", true);
      assert.equal(widget.store.getState().transcript.length, 1);
    } finally {
      console.error = originalError;
    }
  });

  it("uses the configErrorMessage string override", () => {
    const originalError = console.error;
    console.error = () => {};
    try {
      const widget = new ChatbotWidgetImpl({
        identity: { name: "Bot" },
        connection: { apiUrl: "" },
        appearance: { autoInit: false, mount: false },
        i18n: { strings: { configErrorMessage: "Chat is offline." } },
      });
      const [notice] = widget.store.getState().transcript;
      assert.equal(notice.kind === "error" ? notice.message : "", "Chat is offline.");
    } finally {
      console.error = originalError;
    }
  });

  it("an explicit transport still works without an apiUrl (tests and the dev page rely on it)", () => {
    const { widget, transport } = makeWidget({ connection: { apiUrl: "" } });
    widget.submitUserText("hello");
    assert.equal(transport.calls.length, 1);
  });
});

describe("ChatbotWidgetImpl — retry on a retryable error", () => {
  it("marks a retryable error and resends the same turn without a second user bubble", () => {
    const { widget, transport } = makeWidget();
    widget.submitUserText("where is my order");
    const first = transport.calls[0];
    transport.emit(first.turnId, { type: "error", error: { category: "other", code: "busy", message: "Busy, try again.", retryable: true } });
    transport.emit(first.turnId, { type: "done", turnId: first.turnId });

    const errorItem = widget.store.getState().transcript.find((i) => i.kind === "error");
    assert.ok(errorItem && errorItem.kind === "error" && errorItem.retryable);

    widget.retryFromError(errorItem.id);

    assert.equal(transport.calls.length, 2);
    assert.equal(transport.calls[1].message.content, "where is my order");
    const userBubbles = widget.store.getState().transcript.filter((i) => i.kind === "user_text");
    assert.equal(userBubbles.length, 1, "the retry must not add a second copy of the user's message");
    // The old error no longer offers a button once a newer turn is running.
    const stale = widget.store.getState().transcript.find((i) => i.id === errorItem.id);
    assert.ok(stale && stale.kind === "error" && !stale.retryable);
  });

  it("retries a tapped option with its selection value", async () => {
    const { widget, transport } = makeWidget();
    const blockId = showOptions(widget, transport);
    await widget.answerUiBlock(blockId, "billing", "Billing");
    const tapped = transport.calls[transport.calls.length - 1];
    transport.emit(tapped.turnId, { type: "error", error: { category: "other", code: "busy", message: "Busy.", retryable: true } });
    transport.emit(tapped.turnId, { type: "done", turnId: tapped.turnId });

    const errorItem = widget.store.getState().transcript.find((i) => i.kind === "error");
    assert.ok(errorItem);
    widget.retryFromError(errorItem.id);

    const retried = transport.calls[transport.calls.length - 1];
    assert.equal(retried.message.content, "Billing");
    assert.deepEqual(retried.message.selection, { value: "billing" });
  });

  it("offers no retry for a non-retryable error", () => {
    const { widget, transport } = makeWidget();
    widget.submitUserText("hi");
    const first = transport.calls[0];
    transport.emit(first.turnId, { type: "error", error: { category: "other", code: "nope", message: "No.", retryable: false } });
    const errorItem = widget.store.getState().transcript.find((i) => i.kind === "error");
    assert.ok(errorItem && errorItem.kind === "error");
    assert.equal(errorItem.retryable, false);
    widget.retryFromError(errorItem.id);
    assert.equal(transport.calls.length, 1);
  });

  it("offers no retry for a turn that carried files, since the bytes are not kept", () => {
    const { widget, transport } = makeWidget();
    widget.submitUserText("photo", [{ file: new File([new Uint8Array(2)], "p.webp", { type: "image/webp" }) }]);
    const first = transport.calls[0];
    transport.emit(first.turnId, { type: "error", error: { category: "other", code: "busy", message: "Busy.", retryable: true } });
    const errorItem = widget.store.getState().transcript.find((i) => i.kind === "error");
    assert.ok(errorItem && errorItem.kind === "error");
    assert.equal(errorItem.retryable, false);
  });

  it("a retryable failure of the silent start turn can be retried as another start turn", () => {
    const { widget, transport } = makeWidget({ features: { startOnOpen: true } });
    widget.openWindow();
    const first = transport.calls[0];
    transport.emit(first.turnId, { type: "error", error: { category: "other", code: "busy", message: "Busy.", retryable: true } });
    transport.emit(first.turnId, { type: "done", turnId: first.turnId });

    const errorItem = widget.store.getState().transcript.find((i) => i.kind === "error");
    assert.ok(errorItem);
    widget.retryFromError(errorItem.id);

    assert.equal(transport.calls.length, 2);
    assert.deepEqual(transport.calls[1].message.selection, { value: GUIDED_START_VALUE });
    assert.equal(widget.store.getState().transcript.filter((i) => i.kind === "user_text").length, 0);
  });
});

describe("ChatbotWidgetImpl — telling the server to cancel (B7)", () => {
  it("cancels a turn that is still running when the conversation is reset, with the auth token", () => {
    const { widget, transport } = makeWidget();
    widget.setAuth("tok-1");
    widget.submitUserText("hi");
    const turnId = transport.calls[0].turnId;

    widget.resetConversation();

    assert.deepEqual(transport.cancelled, [{ turnId, token: "tok-1" }]);
  });

  it("cancels on end chat too", () => {
    const { widget, transport } = makeWidget();
    widget.submitUserText("hi");
    widget.endConversation();
    assert.equal(transport.cancelled.length, 1);
  });

  it("does not cancel a turn that already finished", () => {
    const { widget, transport } = makeWidget();
    widget.submitUserText("hi");
    const turnId = transport.calls[0].turnId;
    transport.emit(turnId, { type: "done", turnId });

    widget.resetConversation();

    assert.deepEqual(transport.cancelled, []);
  });
});
