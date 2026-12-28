import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { ChatEvent, ChatStreamMessage, ChatTurnRequest } from "@sentix-ai/protocol";
import type { ChatbotConfigOptions } from "@sentix-ai/types";
import type { Transport } from "./transport/types.js";
import { ChatbotWidgetImpl } from "./widget.js";

/**
 * `SignalEvent`: the one generic notification channel from the backend (or the widget itself) to
 * the host page, plus the opt-in built-in handling (`features.signals.builtIn`). Runs without a
 * DOM, driving turns by hand through a fake transport and reading back what the widget sent.
 */
class FakeTransport implements Transport {
  calls: ChatTurnRequest[] = [];
  private readonly handlers = new Map<string, (message: ChatStreamMessage) => void>();

  async sendTurn(request: ChatTurnRequest, onEvent: (message: ChatStreamMessage) => void): Promise<void> {
    this.calls.push(request);
    this.handlers.set(request.turnId, onEvent);
  }

  async cancelTurn(): Promise<void> {}

  /** Delivers `event` as part of the most recent turn. */
  emit(event: ChatEvent): void {
    const turnId = this.calls[this.calls.length - 1].turnId;
    this.handlers.get(turnId)?.({ conversationId: "conv-1", turnId, turnSequence: 1, timestamp: new Date().toISOString(), event });
  }
}

function makeWidget(builtIn?: string[] | true, locale = "en"): { widget: ChatbotWidgetImpl; transport: FakeTransport } {
  const transport = new FakeTransport();
  const widget = new ChatbotWidgetImpl(
    {
      identity: { name: "Bot" },
      connection: { apiUrl: "http://localhost" },
      appearance: { autoInit: false, mount: false },
      i18n: { locale },
      ...(builtIn === undefined ? {} : { features: { signals: { builtIn } } }),
    } as ChatbotConfigOptions,
    transport,
  );
  return { widget, transport };
}

/** Starts a turn so a signal can arrive on it, and returns the request the widget sent. */
function startTurn(widget: ChatbotWidgetImpl, transport: FakeTransport): ChatTurnRequest {
  widget.submitUserText("hello");
  return transport.calls[transport.calls.length - 1];
}

/** What the next turn's request carries (the observable result of a built-in being applied). */
function nextRequest(widget: ChatbotWidgetImpl, transport: FakeTransport): ChatTurnRequest {
  widget.submitUserText("again");
  return transport.calls[transport.calls.length - 1];
}

/** Runs `fn` with console.warn and console.error silenced (the code under test logs on purpose). */
function quiet<T>(fn: () => T): T {
  const original = { warn: console.warn, error: console.error };
  console.warn = () => {};
  console.error = () => {};
  try {
    return fn();
  } finally {
    console.warn = original.warn;
    console.error = original.error;
  }
}

describe("SignalEvent: delivery", () => {
  it("hands a server signal to the listener with its name, payload and origin", () => {
    const { widget, transport } = makeWidget();
    const seen: unknown[] = [];
    widget.on("SignalEvent", (s) => seen.push({ name: s.name, payload: s.payload, origin: s.origin }));
    startTurn(widget, transport);
    transport.emit({ type: "signal", name: "cart.updated", payload: { items: 3 } });
    assert.deepEqual(seen, [{ name: "cart.updated", payload: { items: 3 }, origin: "server" }]);
  });

  it("a host-defined name is delivered and nothing is applied, even with every built-in on", () => {
    const { widget, transport } = makeWidget(true);
    let calls = 0;
    widget.on("SignalEvent", () => calls++);
    startTurn(widget, transport);
    transport.emit({ type: "signal", name: "locale", payload: { locale: "hi" } });
    assert.equal(calls, 1);
    assert.equal(nextRequest(widget, transport).locale, "en");
  });

  it("a malformed signal never reaches a listener", () => {
    const { widget, transport } = makeWidget();
    let calls = 0;
    widget.on("SignalEvent", () => calls++);
    startTurn(widget, transport);
    quiet(() => {
      transport.emit({ type: "signal", name: "bad name" });
      transport.emit({ type: "signal", name: "x", payload: "a".repeat(5000) });
    });
    assert.equal(calls, 0);
  });

  it("a throwing listener is logged and skipped; the next listener and the built-in still run", () => {
    const { widget, transport } = makeWidget(["sentix.locale"]);
    const order: string[] = [];
    widget.on("SignalEvent", () => {
      order.push("first");
      throw new Error("boom");
    });
    widget.on("SignalEvent", () => order.push("second"));
    startTurn(widget, transport);
    quiet(() => transport.emit({ type: "signal", name: "sentix.locale", payload: { locale: "hi" } }));
    assert.deepEqual(order, ["first", "second"]);
    assert.equal(nextRequest(widget, transport).locale, "hi");
  });

  it("onSignal filters by name and returns an unsubscribe", () => {
    const { widget, transport } = makeWidget();
    const seen: string[] = [];
    const stop = widget.onSignal("a.one", (s) => seen.push(`${s.name}:${JSON.stringify(s.payload)}`));
    startTurn(widget, transport);
    transport.emit({ type: "signal", name: "a.one", payload: 1 });
    transport.emit({ type: "signal", name: "a.two", payload: 2 });
    stop();
    transport.emit({ type: "signal", name: "a.one", payload: 3 });
    assert.deepEqual(seen, ["a.one:1"]);
  });
});

describe("SignalEvent: built-in handling is opt-in", () => {
  it("sentix.locale changes nothing by default (no builtIn configured)", () => {
    const { widget, transport } = makeWidget();
    startTurn(widget, transport);
    transport.emit({ type: "signal", name: "sentix.locale", payload: { locale: "hi" } });
    assert.equal(nextRequest(widget, transport).locale, "en");
  });

  it("sentix.locale is applied when listed, and later turns carry it", () => {
    const { widget, transport } = makeWidget(["sentix.locale"]);
    startTurn(widget, transport);
    transport.emit({ type: "signal", name: "sentix.locale", payload: { locale: "pa-IN" } });
    assert.equal(nextRequest(widget, transport).locale, "pa-IN");
  });

  it("a built-in that is not listed stays off even if another is listed", () => {
    const { widget, transport } = makeWidget(["sentix.auth"]);
    startTurn(widget, transport);
    transport.emit({ type: "signal", name: "sentix.locale", payload: { locale: "hi" } });
    assert.equal(nextRequest(widget, transport).locale, "en");
  });

  it("builtIn: true applies every built-in this version defines", () => {
    const { widget, transport } = makeWidget(true);
    startTurn(widget, transport);
    transport.emit({ type: "signal", name: "sentix.locale", payload: { locale: "hi" } });
    assert.equal(nextRequest(widget, transport).locale, "hi");
  });

  it("preventDefault in a listener skips the built-in", () => {
    const { widget, transport } = makeWidget(["sentix.locale"]);
    widget.on("SignalEvent", (s) => s.preventDefault());
    startTurn(widget, transport);
    transport.emit({ type: "signal", name: "sentix.locale", payload: { locale: "hi" } });
    assert.equal(nextRequest(widget, transport).locale, "en");
  });

  it("an invalid sentix.locale payload is ignored", () => {
    const { widget, transport } = makeWidget(["sentix.locale"]);
    startTurn(widget, transport);
    quiet(() => {
      for (const payload of [{}, { locale: 5 }, { locale: "<script>" }, { locale: "x" }, null, "hi"]) {
        transport.emit({ type: "signal", name: "sentix.locale", payload });
      }
    });
    assert.equal(nextRequest(widget, transport).locale, "en");
  });

  it("sentix.auth { isAuth: false } signs the user out when listed", () => {
    const { widget, transport } = makeWidget(["sentix.auth"]);
    widget.setAuth("token-1");
    assert.equal(startTurn(widget, transport).token, "token-1");
    transport.emit({ type: "signal", name: "sentix.auth", payload: { isAuth: false } });
    assert.equal(nextRequest(widget, transport).token, null);
  });

  it("sentix.auth does not sign out when not listed", () => {
    const { widget, transport } = makeWidget();
    widget.setAuth("token-1");
    startTurn(widget, transport);
    transport.emit({ type: "signal", name: "sentix.auth", payload: { isAuth: false } });
    assert.equal(nextRequest(widget, transport).token, "token-1");
  });

  it("a server can never sign a user in: { isAuth: true } is ignored", () => {
    const { widget, transport } = makeWidget(["sentix.auth"]);
    startTurn(widget, transport);
    transport.emit({ type: "signal", name: "sentix.auth", payload: { isAuth: true } });
    assert.equal(nextRequest(widget, transport).token, null);
  });
});

describe("SignalEvent: the widget's own auth notification", () => {
  it("setAuth fires sentix.auth with origin widget and applies nothing", () => {
    const { widget } = makeWidget(true);
    const seen: unknown[] = [];
    widget.on("SignalEvent", (s) => seen.push({ name: s.name, payload: s.payload, origin: s.origin }));
    widget.setAuth("t");
    widget.setAuth(null);
    assert.deepEqual(seen, [
      { name: "sentix.auth", payload: { isAuth: true }, origin: "widget" },
      { name: "sentix.auth", payload: { isAuth: false }, origin: "widget" },
    ]);
  });
});
