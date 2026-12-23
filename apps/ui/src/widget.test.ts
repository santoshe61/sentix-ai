import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { blockQuery, buildConstraintsFor, formEventTypeFor } from "./widget.js";
import type { AttachmentRequestBlock, OptionsBlock, TextInputBlock } from "@sentix-ai/protocol";

/**
 * Covers the wire-`UiBlock` → `FormEvent` mapping helpers in `widget.ts` — the collapsing rules
 * (`multiline`/`text` → `"text"`, `tel`/`mobile` → `"phone"`, `range` → `"slider"`) are easy to
 * get subtly wrong in a big switch statement, and a host page's `FormEvent` listener depends on
 * these exact values (see `WidgetEventMap.FormEvent`'s doc comment on `widget-events.ts`).
 */
describe("formEventTypeFor", () => {
  it("maps options blocks to select/multi-select by the multiple flag", () => {
    const single: OptionsBlock = { kind: "options", label: "L", options: [] };
    const multi: OptionsBlock = { kind: "options", label: "L", options: [], multiple: true };
    assert.equal(formEventTypeFor(single), "select");
    assert.equal(formEventTypeFor(multi), "multi-select");
  });

  it("collapses multiline and undefined inputType to 'text'", () => {
    const plain: TextInputBlock = { kind: "text_input", label: "L" };
    const multiline: TextInputBlock = { kind: "text_input", label: "L", inputType: "multiline" };
    assert.equal(formEventTypeFor(plain), "text");
    assert.equal(formEventTypeFor(multiline), "text");
  });

  it("collapses tel and mobile to 'phone'", () => {
    const tel: TextInputBlock = { kind: "text_input", label: "L", inputType: "tel" };
    const mobile: TextInputBlock = { kind: "text_input", label: "L", inputType: "mobile" };
    assert.equal(formEventTypeFor(tel), "phone");
    assert.equal(formEventTypeFor(mobile), "phone");
  });

  it("maps range to 'slider'", () => {
    const range: TextInputBlock = { kind: "text_input", label: "L", inputType: "range" };
    assert.equal(formEventTypeFor(range), "slider");
  });

  it("passes number/email/url/date/time/month/week straight through", () => {
    for (const inputType of ["number", "email", "url", "date", "time", "month", "week"] as const) {
      const block: TextInputBlock = { kind: "text_input", label: "L", inputType };
      assert.equal(formEventTypeFor(block), inputType);
    }
  });

  it("maps an attachment request to 'file'", () => {
    assert.equal(formEventTypeFor({ kind: "attachment_request", label: "L", accept: "any" }), "file");
  });

  it("returns undefined for block kinds FormEvent doesn't cover", () => {
    assert.equal(
      formEventTypeFor({ kind: "download_artifact", filename: "a", mimeType: "a", size: 1, url: "a" }),
      undefined,
    );
  });
});

describe("blockQuery", () => {
  it("returns the block's label", () => {
    const block: TextInputBlock = { kind: "text_input", label: "What's your pincode?" };
    assert.equal(blockQuery(block), "What's your pincode?");
  });
});

describe("buildConstraintsFor", () => {
  it("returns the options list for an options block", () => {
    const block: OptionsBlock = { kind: "options", label: "L", options: [{ label: "A", value: "a" }] };
    assert.deepEqual(buildConstraintsFor(block), { options: [{ label: "A", value: "a" }] });
  });

  it("returns undefined for a text_input block with no constraint fields set", () => {
    const block: TextInputBlock = { kind: "text_input", label: "L" };
    assert.equal(buildConstraintsFor(block), undefined);
  });

  it("returns the block's own validations, nothing renamed", () => {
    const block: TextInputBlock = { kind: "text_input", label: "L", validations: { min: 1, max: 10 } };
    assert.deepEqual(buildConstraintsFor(block), { min: 1, max: 10 });
  });

  it("adds required, and fills in the built-in rules of an input type", () => {
    const block: TextInputBlock = { kind: "text_input", label: "L", inputType: "mobile", required: false };
    assert.deepEqual(buildConstraintsFor(block), { pattern: "^[6-9][0-9]{9}$", minLength: 10, maxLength: 10, required: false });
  });

  it("covers an upload's file count and size limits", () => {
    const block: AttachmentRequestBlock = { kind: "attachment_request", label: "L", accept: "image", validations: { max: 3, maxSizeMB: 5 } };
    assert.deepEqual(buildConstraintsFor(block), { max: 3, maxSizeMB: 5 });
  });
});
