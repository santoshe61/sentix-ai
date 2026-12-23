import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { AttachmentRequestBlock, OptionsBlock, TextInputBlock } from "@sentix-ai/protocol";
import { attachmentRequestText, interpretReply, numberedOptionsText, presentOptions, textInputText } from "./whatsapp-reply.js";

const opts = (labels: string[], extra: Partial<OptionsBlock> = {}): OptionsBlock => ({
  kind: "options",
  label: "Pick",
  options: labels.map((label, i) => ({ label, value: `v${i + 1}` })),
  ...extra,
});

const twelve = Array.from({ length: 12 }, (_, i) => `Option ${i + 1}`);

describe("presentOptions", () => {
  it("uses buttons for up to 3 short labels", () => {
    assert.equal(presentOptions(opts(["Yes", "No"])), "buttons");
  });
  it("uses a list for 4 to 10 options, or a label too long for a button", () => {
    assert.equal(presentOptions(opts(["A", "B", "C", "D"])), "list");
    assert.equal(presentOptions(opts(["A label of twenty-two", "B"])), "list");
  });
  it("uses numbered text for more than 10 options, a label too long for a row, or multiple", () => {
    assert.equal(presentOptions(opts(twelve)), "text");
    assert.equal(presentOptions(opts(["This label is far too long for a list row"])), "text");
    assert.equal(presentOptions(opts(["A", "B"], { multiple: true })), "text");
  });
});

describe("question text", () => {
  it("numbers the options, shows descriptions, and says how to answer", () => {
    const block = opts(["Red", "Blue"], { multiple: true, required: false });
    block.options[0]!.description = "warm";
    const text = numberedOptionsText(block);
    assert.match(text, /1\. Red \(warm\)/);
    assert.match(text, /2\. Blue/);
    assert.match(text, /Reply with the numbers, for example 1, 3\./);
    assert.match(text, /reply skip/);
  });

  it("tells a text question's format and the way out", () => {
    const required: TextInputBlock = { kind: "text_input", label: "Your email?", inputType: "email" };
    assert.match(textInputText(required), /Please send an email address\./);
    assert.match(textInputText(required), /Reply cancel to stop\./);
    const optional: TextInputBlock = { kind: "text_input", label: "Nickname?", required: false };
    assert.match(textInputText(optional), /reply skip to skip, or cancel to stop/);
  });

  it("says what file, how big, and one per message for a multiple request", () => {
    const block: AttachmentRequestBlock = { kind: "attachment_request", label: "Send your ID", accept: "image", multiple: true, validations: { maxSizeMB: 5 } };
    const text = attachmentRequestText(block);
    assert.match(text, /Send a photo or image, up to 5 MB, one file per message\./);
  });
});

describe("interpretReply", () => {
  const text: TextInputBlock = { kind: "text_input", label: "Q" };
  const optionalText: TextInputBlock = { kind: "text_input", label: "Q", required: false };
  const files: AttachmentRequestBlock = { kind: "attachment_request", label: "F", accept: "pdf" };

  it("treats a message as normal when nothing is waiting", () => {
    assert.deepEqual(interpretReply({ text: "hello" }, undefined), { kind: "turn", content: "hello", answer: false });
  });

  it("treats a tap as an answer", () => {
    assert.deepEqual(interpretReply({ text: "Yes", selectionValue: "y" }, undefined), {
      kind: "turn",
      content: "Yes",
      selection: { value: "y" },
      answer: true,
    });
  });

  it("treats a typed reply to a text question as the answer", () => {
    assert.deepEqual(interpretReply({ text: " 42 " }, text), { kind: "turn", content: "42", answer: true });
  });

  it("skip answers an optional question with nothing, but is plain text for a required one", () => {
    assert.deepEqual(interpretReply({ text: "Skip" }, optionalText), { kind: "turn", content: "", answer: true });
    assert.deepEqual(interpretReply({ text: "skip" }, text), { kind: "turn", content: "skip", answer: true });
  });

  it("cancel ends the waiting question", () => {
    assert.deepEqual(interpretReply({ text: "Cancel" }, text), { kind: "cancel" });
  });

  it("maps a number to the option value when the options were drawn as numbered text", () => {
    const block = opts(twelve);
    assert.deepEqual(interpretReply({ text: "3" }, block), { kind: "turn", content: "3", selection: { value: "v3" }, answer: true });
  });

  it("maps several numbers for a multiple question, once each", () => {
    const block = opts(["A", "B", "C"], { multiple: true });
    assert.deepEqual(interpretReply({ text: "1, 3, 3" }, block), { kind: "turn", content: "1, 3, 3", selection: { value: ["v1", "v3"] }, answer: true });
  });

  it("hands an unmappable number over as an answer so the server refuses it", () => {
    const block = opts(twelve);
    assert.deepEqual(interpretReply({ text: "99" }, block), { kind: "turn", content: "99", answer: true });
    assert.deepEqual(interpretReply({ text: "1 2" }, block), { kind: "turn", content: "1 2", answer: true }, "two numbers for a single choice");
  });

  it("does not read numbers for options drawn as buttons", () => {
    const block = opts(["Yes", "No"]);
    assert.deepEqual(interpretReply({ text: "1" }, block), { kind: "turn", content: "1", answer: false });
  });

  it("maps an exact label, in any case, to its value", () => {
    const block = opts(["Yes", "No"]);
    assert.deepEqual(interpretReply({ text: "no" }, block), { kind: "turn", content: "no", selection: { value: "v2" }, answer: true });
  });

  it("treats other words as a normal message while options wait", () => {
    const block = opts(["Yes", "No"]);
    assert.deepEqual(interpretReply({ text: "what are your hours?" }, block), { kind: "turn", content: "what are your hours?", answer: false });
  });

  it("accepts a file of the asked type, with its caption", () => {
    assert.deepEqual(interpretReply({ text: "my id", media: { mimeType: "application/pdf", type: "document" } }, files), {
      kind: "turn",
      content: "my id",
      answer: true,
    });
  });

  it("refuses a file of the wrong type and keeps asking", () => {
    const result = interpretReply({ media: { mimeType: "image/png", type: "image" } }, files);
    assert.equal(result.kind, "refuse");
    assert.match((result as { message: string }).message, /a PDF/);
  });

  it("refuses a file nobody asked for, and any sticker", () => {
    assert.equal(interpretReply({ media: { mimeType: "image/png", type: "image" } }, undefined).kind, "refuse");
    assert.equal(interpretReply({ media: { mimeType: "image/png", type: "image" } }, text).kind, "refuse");
    assert.equal(interpretReply({ media: { mimeType: "image/webp", type: "sticker" } }, { ...files, accept: "any" }).kind, "refuse");
  });

  it("takes a voice note when audio is asked for", () => {
    const audio: AttachmentRequestBlock = { kind: "attachment_request", label: "Voice note?", accept: "audio" };
    assert.equal(interpretReply({ media: { mimeType: "audio/ogg; codecs=opus", type: "audio" } }, audio).kind, "turn");
  });
});
