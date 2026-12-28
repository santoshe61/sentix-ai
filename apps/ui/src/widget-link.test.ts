import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { ChatbotConfigOptions } from "@sentix-ai/types";
import type { Transport } from "./transport/types.js";
import { ChatbotWidgetImpl } from "./widget.js";

/**
 * `LinkEvent`: a host listener can take over a link the bot shows. The widget runs without a DOM
 * here (`autoInit: false`, `mount: false`), so these tests call `handleLinkClick` directly, the
 * method the link components call from their click handlers.
 */
const noTransport: Transport = {
  async sendTurn() {},
  async cancelTurn() {},
};

function makeWidget(overrides: Partial<ChatbotConfigOptions> = {}): ChatbotWidgetImpl {
  return new ChatbotWidgetImpl(
    {
      identity: { name: "Bot" },
      connection: { apiUrl: "http://localhost" },
      appearance: { autoInit: false, mount: false },
      ...overrides,
    } as ChatbotConfigOptions,
    noTransport,
  );
}

const link = { url: "/login", label: "Log in", newTab: false, display: "button" as const };

describe("LinkEvent", () => {
  it("does nothing special without a listener: the link is followed", () => {
    assert.equal(makeWidget().handleLinkClick(link), false);
  });

  it("hands the listener the url, label, newTab and display", () => {
    const widget = makeWidget();
    const seen: unknown[] = [];
    widget.on("LinkEvent", (e) => seen.push({ url: e.url, label: e.label, newTab: e.newTab, display: e.display }));
    widget.handleLinkClick({ ...link, display: "text", newTab: true });
    assert.deepEqual(seen, [{ url: "/login", label: "Log in", newTab: true, display: "text" }]);
  });

  it("preventDefault tells the caller to stop the browser's navigation", () => {
    const widget = makeWidget();
    let flagAfter: boolean | undefined;
    widget.on("LinkEvent", (e) => {
      assert.equal(e.defaultPrevented, false);
      e.preventDefault();
      flagAfter = e.defaultPrevented;
    });
    assert.equal(widget.handleLinkClick(link), true);
    assert.equal(flagAfter, true);
  });

  it("any one listener preventing is enough", () => {
    const widget = makeWidget();
    widget.on("LinkEvent", () => {});
    widget.on("LinkEvent", (e) => e.preventDefault());
    widget.on("LinkEvent", () => {});
    assert.equal(widget.handleLinkClick(link), true);
  });

  it("a listener that throws is logged and the link is followed as normal", () => {
    const widget = makeWidget();
    widget.on("LinkEvent", () => {
      throw new Error("boom");
    });
    const originalError = console.error;
    const logged: unknown[][] = [];
    console.error = (...args: unknown[]) => void logged.push(args);
    try {
      assert.equal(widget.handleLinkClick(link), false);
    } finally {
      console.error = originalError;
    }
    assert.equal(logged.length, 1);
  });
});
