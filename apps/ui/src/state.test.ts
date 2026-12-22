import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createInitialState, hasPendingForm, WidgetStore } from "./state.js";
import type { TranscriptItem } from "./state.js";

describe("createInitialState", () => {
  it("starts a fresh conversation with no transcript, not ended, rating not yet submitted", () => {
    const state = createInitialState("conv-1", { name: "Bot", type: "bot" }, "floating", true, 2000);
    assert.equal(state.conversationId, "conv-1");
    assert.equal(state.transcript.length, 0);
    assert.equal(state.ended, false);
    assert.equal(state.ratingSubmitted, false);
    assert.equal(state.activeTurnId, null);
    assert.equal(state.windowOpen, true);
  });
});

describe("hasPendingForm", () => {
  it("is false for an empty transcript", () => {
    assert.equal(hasPendingForm([]), false);
  });

  it("is true when an unanswered text_input/options block is present", () => {
    const transcript: TranscriptItem[] = [
      { id: "1", kind: "agent_text", content: "hi" },
      { id: "2", kind: "ui_block", block: { kind: "text_input", label: "Pincode" } as never, locked: false },
    ];
    assert.equal(hasPendingForm(transcript), true);
  });

  it("is false once that block is locked (answered)", () => {
    const transcript: TranscriptItem[] = [
      { id: "2", kind: "ui_block", block: { kind: "options", label: "Pick one", options: [] } as never, locked: true },
    ];
    assert.equal(hasPendingForm(transcript), false);
  });

  it("ignores download_artifact blocks — an offer, not a question", () => {
    const transcript: TranscriptItem[] = [
      { id: "3", kind: "ui_block", block: { kind: "download_artifact" } as never, locked: false },
    ];
    assert.equal(hasPendingForm(transcript), false);
  });

  it("B6: an unrecognized block kind never counts as pending, so it cannot lock the composer", () => {
    const transcript: TranscriptItem[] = [
      { id: "4", kind: "ui_block", block: { kind: "carousel_from_the_future", slides: [] }, locked: false },
    ];
    assert.equal(hasPendingForm(transcript), false);
  });

  it("ignores link_button blocks — a notice with nothing to answer", () => {
    const transcript: TranscriptItem[] = [
      { id: "5", kind: "ui_block", block: { kind: "link_button", label: "Log in", url: "https://example.com" }, locked: false },
    ];
    assert.equal(hasPendingForm(transcript), false);
  });

  it("still counts an unanswered attachment_request as a pending question", () => {
    const transcript: TranscriptItem[] = [
      { id: "6", kind: "ui_block", block: { kind: "attachment_request", label: "Photo", accept: "image" }, locked: false },
    ];
    assert.equal(hasPendingForm(transcript), true);
  });
});

describe("WidgetStore", () => {
  it("setState with a plain patch merges onto the current state and notifies subscribers", () => {
    const store = new WidgetStore(createInitialState("c", { name: "Bot", type: "bot" }, "floating", false, 2000));
    let notified = 0;
    store.subscribe(() => notified++);
    store.setState({ windowOpen: true });
    assert.equal(store.getState().windowOpen, true);
    assert.equal(notified, 1);
  });

  it("setState with an updater function receives the current state", () => {
    const store = new WidgetStore(createInitialState("c", { name: "Bot", type: "bot" }, "floating", false, 2000));
    store.setState((s) => ({ conversationId: s.conversationId + "-x" }));
    assert.equal(store.getState().conversationId, "c-x");
  });

  it("unsubscribe stops further notifications", () => {
    const store = new WidgetStore(createInitialState("c", { name: "Bot", type: "bot" }, "floating", false, 2000));
    let notified = 0;
    const unsubscribe = store.subscribe(() => notified++);
    unsubscribe();
    store.setState({ windowOpen: true });
    assert.equal(notified, 0);
  });

  it("getState() snapshots are never mutated by a later setState", () => {
    const store = new WidgetStore(createInitialState("c", { name: "Bot", type: "bot" }, "floating", false, 2000));
    const snapshot = store.getState();
    store.setState({ windowOpen: true });
    assert.equal(snapshot.windowOpen, false);
  });
});
