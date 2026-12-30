import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { SentixConfigOptions } from "@sentix-ai/types";
import type { Transport } from "./transport/types.js";
import { SentixWidgetImpl } from "./widget.js";

/**
 * The header's close button, the "End chat" choice, and the popup hiding itself a few seconds after
 * a chat ended. Runs without a DOM: it drives the widget's methods and reads back its state.
 */
class IdleTransport implements Transport {
  async sendTurn(): Promise<void> {}
  async cancelTurn(): Promise<void> {}
}

function makeWidget(features: NonNullable<SentixConfigOptions["features"]> = {}, mode: "floating" | "embedded" = "floating"): SentixWidgetImpl {
  return new SentixWidgetImpl(
    {
      identity: { name: "Bot" },
      connection: { apiUrl: "http://localhost" },
      appearance: { autoInit: false, mount: false, mode },
      features,
    } as SentixConfigOptions,
    new IdleTransport(),
  );
}

/** Reads the widget's store, which the class keeps private on purpose. */
const stateOf = (widget: SentixWidgetImpl) => (widget as unknown as { store: { getState(): { windowOpen: boolean; ended: boolean; closePrompting: boolean; confirmingEndChat: boolean; fullscreen: boolean } } }).store.getState();

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("close button", () => {
  it("opens the Hide popup / End chat choice by default", () => {
    const widget = makeWidget();
    widget.openWindow();
    widget.requestCloseFromUi();
    assert.equal(stateOf(widget).closePrompting, true);
    assert.equal(stateOf(widget).windowOpen, true);
  });

  it("only hides the popup when showEndChatOnClose is false", () => {
    const widget = makeWidget({ showEndChatOnClose: false });
    widget.openWindow();
    widget.requestCloseFromUi();
    assert.equal(stateOf(widget).closePrompting, false);
    assert.equal(stateOf(widget).windowOpen, false);
  });

  it("only hides the popup once the chat has ended", () => {
    const widget = makeWidget({ closeDelayAfterEnd: -1 });
    widget.openWindow();
    widget.endConversation();
    widget.requestCloseFromUi();
    assert.equal(stateOf(widget).windowOpen, false);
  });

  it("hiding leaves fullscreen too", () => {
    const widget = makeWidget();
    widget.openWindow();
    widget.enterFullscreen();
    widget.closeWindow();
    assert.equal(stateOf(widget).fullscreen, false);
  });

  it("can be dismissed without choosing", () => {
    const widget = makeWidget();
    widget.requestCloseFromUi();
    widget.cancelCloseFromUi();
    assert.equal(stateOf(widget).closePrompting, false);
  });
});

describe("End chat", () => {
  it("ends at once by default, with no second question", () => {
    const widget = makeWidget();
    widget.requestCloseFromUi();
    widget.requestEndConversationFromUi();
    assert.equal(stateOf(widget).ended, true);
    assert.equal(stateOf(widget).closePrompting, false);
  });

  it("asks first with confirmBeforeEndingChat, and Keep chatting backs out", () => {
    const widget = makeWidget({ confirmBeforeEndingChat: true });
    widget.requestEndConversationFromUi();
    assert.equal(stateOf(widget).confirmingEndChat, true);
    assert.equal(stateOf(widget).ended, false);
    widget.cancelEndConversationFromUi();
    assert.equal(stateOf(widget).ended, false);
    widget.requestEndConversationFromUi();
    widget.confirmEndConversationFromUi();
    assert.equal(stateOf(widget).ended, true);
  });

});

describe("popup hiding after the chat ended", () => {
  it("waits for the rating when it is on, then hides after the delay", async () => {
    const widget = makeWidget({ closeDelayAfterEnd: 0.03 });
    widget.openWindow();
    widget.endConversation();
    await sleep(60);
    assert.equal(stateOf(widget).windowOpen, true, "still open: the rating has not been submitted");
    widget.submitRating(5);
    assert.equal(stateOf(widget).windowOpen, true, "not at once");
    await sleep(80);
    assert.equal(stateOf(widget).windowOpen, false);
  });

  it("starts at the end when the rating prompt is off", async () => {
    const widget = makeWidget({ rating: false, closeDelayAfterEnd: 0.03 });
    widget.openWindow();
    widget.endConversation();
    await sleep(80);
    assert.equal(stateOf(widget).windowOpen, false);
  });

  it("never hides with a negative delay", async () => {
    const widget = makeWidget({ rating: false, closeDelayAfterEnd: -1 });
    widget.openWindow();
    widget.endConversation();
    await sleep(40);
    assert.equal(stateOf(widget).windowOpen, true);
  });

  it("leaves an embedded widget alone", async () => {
    const widget = makeWidget({ rating: false, closeDelayAfterEnd: 0 }, "embedded");
    widget.openWindow();
    widget.endConversation();
    await sleep(40);
    assert.equal(stateOf(widget).windowOpen, true);
  });

  it("is cancelled when the visitor hides the popup first", async () => {
    const widget = makeWidget({ rating: false, closeDelayAfterEnd: 0.05 });
    widget.openWindow();
    widget.endConversation();
    widget.closeWindow();
    widget.openWindow();
    await sleep(90);
    assert.equal(stateOf(widget).windowOpen, true);
  });
});
