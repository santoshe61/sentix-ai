import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { describeUiBlockForHistory } from "./ui-history.js";

describe("describeUiBlockForHistory", () => {
  it("describes a text question, with its input type when it is not plain text", () => {
    assert.equal(describeUiBlockForHistory({ kind: "text_input", label: "Pincode?" }), '[Asked the visitor: "Pincode?"]');
    assert.equal(
      describeUiBlockForHistory({ kind: "text_input", label: "Pincode?", inputType: "number" }),
      '[Asked the visitor: "Pincode?" (number field)]',
    );
  });

  it("lists options with their values, and says whether one or several may be chosen", () => {
    const text = describeUiBlockForHistory({
      kind: "options",
      label: "Which plan?",
      options: [
        { label: "Basic", value: "basic" },
        { label: "Same", value: "Same" },
      ],
    });
    assert.equal(text, '[Asked the visitor: "Which plan?" (choose one of: Basic [basic]; Same)]');
    assert.match(describeUiBlockForHistory({ kind: "options", label: "x", multiple: true, options: [] }) ?? "", /choose any/);
  });

  it("caps a long option list and a long label", () => {
    const options = Array.from({ length: 20 }, (_, i) => ({ label: `O${i}`, value: `v${i}` }));
    assert.match(describeUiBlockForHistory({ kind: "options", label: "x", options }) ?? "", /and 8 more/);
    const long = describeUiBlockForHistory({ kind: "text_input", label: "a".repeat(5000) }) ?? "";
    assert.ok(long.length <= 602);
  });

  it("keeps the note on one line", () => {
    assert.ok(!/\n/.test(describeUiBlockForHistory({ kind: "text_input", label: "a\nb\n\nc" }) ?? ""));
  });

  it("describes a file request, a download and a link button", () => {
    assert.match(describeUiBlockForHistory({ kind: "attachment_request", label: "Send the bill", accept: "pdf" }) ?? "", /attach a file \(pdf\)/);
    assert.match(describeUiBlockForHistory({ kind: "download_artifact", url: "u", filename: "a.pdf", mimeType: "application/pdf" }) ?? "", /a\.pdf/);
    assert.match(describeUiBlockForHistory({ kind: "link_button", label: "Pay", url: "https://x.test" }) ?? "", /link button: "Pay"/);
  });

  it("stores nothing for a silent block or an unknown kind", () => {
    assert.equal(describeUiBlockForHistory({ kind: "request_original_attachment", attachmentId: "a" } as never), undefined);
    assert.equal(describeUiBlockForHistory({ kind: "something_new" }), undefined);
  });
});

describe("describeUiBlockForHistory: hint", () => {
  it("adds the muted hint to the note, and nothing when there is none", () => {
    const withHint = describeUiBlockForHistory({ kind: "text_input", label: "Pincode", hint: "Six digits" }) ?? "";
    assert.match(withHint, /Pincode/);
    assert.match(withHint, /note shown under it: "Six digits"/);
    assert.ok(!/note shown/.test(describeUiBlockForHistory({ kind: "text_input", label: "Pincode" }) ?? ""));
  });

  it("describes a picture and a video for the model, with their captions", () => {
    assert.equal(describeUiBlockForHistory({ kind: "media", type: "image", url: "https://e.com/a.jpg", caption: "Front" } as never), '[Showed the visitor a picture: "Front"]');
    assert.equal(describeUiBlockForHistory({ kind: "media", type: "video", url: "https://e.com/a.mp4" } as never), "[Showed the visitor a video]");
  });
});
