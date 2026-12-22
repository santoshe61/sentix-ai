import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { WidgetEventBus } from "./events.js";

/**
 * Covers `WidgetEventBus` — the hand-written pub/sub backing `chatbot.on`/`off`/`emit`
 * (see `events.ts`'s own doc comment for why it's hand-written rather than a package). These
 * are the properties every consumer of `ChatbotWidget.on/off/emit` implicitly relies on: ordered
 * delivery, reference-equality removal, safe self-unsubscribe mid-emit, and — the reason this
 * suite exists — that `destroy()` (`widget.ts`) actually drops every listener via `clear()`.
 */
describe("WidgetEventBus", () => {
  it("delivers a payload to every listener registered for that event, in registration order", () => {
    const bus = new WidgetEventBus();
    const seen: string[] = [];
    bus.on("TextEvent", (p) => seen.push(`a:${p.content}`));
    bus.on("TextEvent", (p) => seen.push(`b:${p.content}`));
    bus.emit("TextEvent", { content: "hi", source: "agent" });
    assert.deepEqual(seen, ["a:hi", "b:hi"]);
  });

  it("never calls a listener registered for a different event", () => {
    const bus = new WidgetEventBus();
    let called = false;
    bus.on("RatingEvent", () => {
      called = true;
    });
    bus.emit("TextEvent", { content: "hi", source: "agent" });
    assert.equal(called, false);
  });

  it("off() removes a listener by reference equality only", () => {
    const bus = new WidgetEventBus();
    const seen: string[] = [];
    const listener = (p: { content: string }) => seen.push(p.content);
    bus.on("TextEvent", listener as never);
    // A structurally identical but distinct function reference must NOT remove the original —
    // same contract as EventTarget.removeEventListener (see events.ts's doc comment).
    bus.off("TextEvent", ((p: { content: string }) => seen.push(p.content)) as never);
    bus.emit("TextEvent", { content: "one", source: "agent" });
    assert.deepEqual(seen, ["one"]);

    bus.off("TextEvent", listener as never);
    bus.emit("TextEvent", { content: "two", source: "agent" });
    assert.deepEqual(seen, ["one"]);
  });

  it("a listener that calls off() on itself mid-emit does not corrupt that emit's iteration", () => {
    const bus = new WidgetEventBus();
    const seen: string[] = [];
    const self = (p: { content: string }) => {
      seen.push(`self:${p.content}`);
      bus.off("TextEvent", self as never);
    };
    bus.on("TextEvent", self as never);
    bus.on("TextEvent", (p) => seen.push(`other:${p.content}`));
    bus.emit("TextEvent", { content: "x", source: "agent" });
    assert.deepEqual(seen, ["self:x", "other:x"]);
    // Second emit: self already removed itself, only "other" should fire.
    bus.emit("TextEvent", { content: "y", source: "agent" });
    assert.deepEqual(seen, ["self:x", "other:x", "other:y"]);
  });

  it("clear() drops every listener for every event — the destroy()-time cleanup", () => {
    const bus = new WidgetEventBus();
    let textCalls = 0;
    let ratingCalls = 0;
    bus.on("TextEvent", () => textCalls++);
    bus.on("RatingEvent", () => ratingCalls++);
    bus.clear();
    bus.emit("TextEvent", { content: "hi", source: "agent" });
    bus.emit("RatingEvent", { score: 5 });
    assert.equal(textCalls, 0);
    assert.equal(ratingCalls, 0);
  });

  it("on() still works normally after clear() — a fresh mount reusing the same bus instance", () => {
    const bus = new WidgetEventBus();
    let calls = 0;
    bus.on("TextEvent", () => calls++);
    bus.clear();
    bus.on("TextEvent", () => calls++);
    bus.emit("TextEvent", { content: "hi", source: "agent" });
    assert.equal(calls, 1);
  });
});
