import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { SentixConfigOptions } from "@sentix-ai/types";
import type { Transport } from "./transport/types.js";
import { SentixWidgetImpl } from "./widget.js";

/**
 * `init()` / `reInit()` / `destroy()` with configs. Runs without a DOM (nothing is mounted): it
 * checks the config, the store and the listeners, which is where these methods' behaviour lives.
 */
class IdleTransport implements Transport {
  async sendTurn(): Promise<void> {}
  async cancelTurn(): Promise<void> {}
}

function makeWidget(): SentixWidgetImpl {
  return new SentixWidgetImpl(
    { identity: { name: "Bot" }, connection: { apiUrl: "http://localhost" }, appearance: { autoInit: false, mount: false } } as SentixConfigOptions,
    new IdleTransport(),
  );
}

type Peek = { config: SentixConfigOptions; store: { getState(): { conversationId: string; isAuth: boolean; mode: string; agentIdentity: { name: string; type: string } } } };
const peek = (widget: SentixWidgetImpl) => widget as unknown as Peek;

describe("init with a config", () => {
  it("merges the override and refreshes identity and mode in the store", () => {
    const widget = makeWidget();
    widget.init({ identity: { name: "Asha" }, appearance: { mode: "embedded" } });
    assert.equal(peek(widget).config.identity.name, "Asha");
    assert.equal(peek(widget).store.getState().agentIdentity.name, "Asha");
    assert.equal(peek(widget).store.getState().mode, "embedded");
  });

  it("does not undo a human agent set with setAgentIdentity()", () => {
    const widget = makeWidget();
    widget.setAgentIdentity({ name: "Sam", type: "human" });
    widget.init({ i18n: { locale: "hi" } });
    assert.equal(peek(widget).store.getState().agentIdentity.name, "Sam");
  });
});

describe("reInit", () => {
  it("starts a new conversation, keeps auth and listeners, and applies the config", () => {
    const widget = makeWidget();
    widget.setAuth("token");
    let heard = 0;
    widget.on("TextEvent", () => heard++);
    const before = peek(widget).store.getState().conversationId;
    widget.reInit({ i18n: { locale: "hi" } });
    assert.notEqual(peek(widget).store.getState().conversationId, before);
    assert.equal(peek(widget).store.getState().isAuth, true);
    assert.equal(peek(widget).config.i18n?.locale, "hi");
    widget.emit("TextEvent", { content: "x", source: "agent" });
    assert.equal(heard, 1);
  });

  it("keepConversation leaves the conversation id alone", () => {
    const widget = makeWidget();
    const before = peek(widget).store.getState().conversationId;
    widget.reInit({ identity: { name: "Asha" } }, { keepConversation: true });
    assert.equal(peek(widget).store.getState().conversationId, before);
    assert.equal(peek(widget).config.identity.name, "Asha");
  });

  it("replaceConfig builds from the defaults, dropping earlier overrides", () => {
    const widget = makeWidget();
    widget.init({ appearance: { primaryColor: "#ff0000" } });
    widget.reInit({ connection: { apiUrl: "http://localhost" }, appearance: { mount: false } }, { replaceConfig: true });
    assert.equal(peek(widget).config.appearance.primaryColor, "#6D5EF5");
  });
});

describe("destroy with options", () => {
  it("is a safe no-op when nothing is mounted, and isMounted() says so", () => {
    const widget = makeWidget();
    assert.equal(widget.isMounted(), false);
    widget.destroy({ keepListeners: true });
    assert.equal(widget.isMounted(), false);
  });
});

describe("turn request", () => {
  it("declares the optional block kinds this widget can draw", async () => {
    const sent: Array<{ uiKinds?: string[] }> = [];
    const recording: Transport = {
      async sendTurn(request) {
        sent.push(request);
      },
      async cancelTurn() {},
    };
    const widget = new SentixWidgetImpl(
      { identity: { name: "Bot" }, connection: { apiUrl: "http://localhost" }, appearance: { autoInit: false, mount: false } } as SentixConfigOptions,
      recording,
    );
    widget.submitUserText("hello");
    await new Promise((r) => setTimeout(r, 0));
    assert.deepEqual(sent[0]?.uiKinds, ["media"]);
  });
});
