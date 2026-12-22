import { test } from "node:test";
import assert from "node:assert/strict";
import { computeScrollTop, findScrollAnchorIndex } from "./scroll-anchor.js";
import type { TranscriptItem } from "./state.js";

const user = (id: string): TranscriptItem => ({ id, kind: "user_text", content: "hi" });
const bot = (id: string): TranscriptItem => ({ id, kind: "agent_text", content: "hello" });
const status = (id: string): TranscriptItem => ({ id, kind: "status", label: "Thinking" });

test("anchor: empty transcript has no anchor", () => {
  assert.equal(findScrollAnchorIndex([]), -1);
});

test("anchor: a trailing user message anchors on itself", () => {
  assert.equal(findScrollAnchorIndex([bot("a"), user("b")]), 1);
});

test("anchor: a single bot message anchors on itself", () => {
  assert.equal(findScrollAnchorIndex([user("a"), bot("b")]), 1);
});

test("anchor: a multi-item bot reply anchors on its first item", () => {
  assert.equal(findScrollAnchorIndex([bot("a"), user("b"), bot("c"), bot("d"), status("e")]), 2);
});

test("anchor: a bot-only transcript anchors on the first item", () => {
  assert.equal(findScrollAnchorIndex([bot("a"), bot("b")]), 0);
});

test("scroll: short content scrolls to the bottom", () => {
  assert.equal(computeScrollTop({ scrollHeight: 900, clientHeight: 500, anchorTop: 700, margin: 8 }), 400);
});

test("scroll: a tall message stops at its own top", () => {
  // Anchor starts at 300 but the bottom would be 1500: stop 8px above the anchor.
  assert.equal(computeScrollTop({ scrollHeight: 2000, clientHeight: 500, anchorTop: 300, margin: 8 }), 292);
});

test("scroll: never negative and never past the bottom", () => {
  assert.equal(computeScrollTop({ scrollHeight: 300, clientHeight: 500, anchorTop: 0, margin: 8 }), 0);
  assert.equal(computeScrollTop({ scrollHeight: 1000, clientHeight: 500, anchorTop: 5000, margin: 8 }), 500);
});
