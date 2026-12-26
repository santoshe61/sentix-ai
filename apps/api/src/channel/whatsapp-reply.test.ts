import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { AttachmentRequestBlock, FormBlock, LocationRequestBlock, OptionsBlock, TextInputBlock } from "@sentix-ai/protocol";
import { attachmentRequestText, interpretReply, numberedOptionsText, presentOptions, textInputText, withHint } from "./whatsapp-reply.js";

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

  describe("a shared location", () => {
    const where: LocationRequestBlock = { kind: "location_request", label: "Where are you?" };
    const place = { latitude: 12.97, longitude: 77.59 };

    it("answers a waiting location request", () => {
      assert.deepEqual(interpretReply({ location: place }, where), { kind: "turn", content: "", location: place, answer: true });
    });

    it("is a normal message, still carrying the place, when nothing or another question waits", () => {
      assert.deepEqual(interpretReply({ location: place }, undefined), { kind: "turn", content: "", location: place, answer: false });
      assert.deepEqual(interpretReply({ location: place }, text), { kind: "turn", content: "", location: place, answer: false });
    });

    it("lets a typed address through as a normal message and skip/cancel work as for other questions", () => {
      assert.deepEqual(interpretReply({ text: "12 Main St" }, where), { kind: "turn", content: "12 Main St", answer: false });
      assert.deepEqual(interpretReply({ text: "skip" }, { ...where, required: false }), { kind: "turn", content: "", answer: true });
      assert.deepEqual(interpretReply({ text: "cancel" }, where), { kind: "cancel" });
    });

    it("refuses a file while only a location is asked for", () => {
      assert.equal(interpretReply({ media: { mimeType: "image/jpeg", type: "image" } }, where).kind, "refuse");
    });
  });

  describe("a submitted Flow", () => {
    const booking: FormBlock = { kind: "form", label: "Book a visit", fields: [{ key: "email", kind: "text_input", label: "Email" }] };
    const answers = { email: "me@example.com" };

    it("answers a waiting form, as structured answers and never as text", () => {
      assert.deepEqual(interpretReply({ form: answers }, booking), { kind: "turn", content: "", form: answers, answer: true });
    });

    it("is passed on as a normal message when no form is waiting", () => {
      assert.deepEqual(interpretReply({ form: answers }, undefined), { kind: "turn", content: "", form: answers, answer: false });
      assert.deepEqual(interpretReply({ form: answers }, text), { kind: "turn", content: "", form: answers, answer: false });
    });

    it("lets typed words through as a normal message, and skip/cancel work as for other questions", () => {
      assert.deepEqual(interpretReply({ text: "what is this for?" }, booking), { kind: "turn", content: "what is this for?", answer: false });
      assert.deepEqual(interpretReply({ text: "skip" }, { ...booking, required: false }), { kind: "turn", content: "", answer: true });
      assert.deepEqual(interpretReply({ text: "skip" }, booking), { kind: "turn", content: "skip", answer: false }, "a required form cannot be skipped");
      assert.deepEqual(interpretReply({ text: "cancel" }, booking), { kind: "cancel" });
    });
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

describe("whatsapp-reply: hint", () => {
  it("puts a question's hint on its own line under the label", () => {
    const options: OptionsBlock = { kind: "options", label: "Plan?", hint: "You can change it later", options: [{ label: "A", value: "a" }] };
    assert.equal(numberedOptionsText(options).split("\n").slice(0, 2).join("|"), "Plan?|You can change it later");
    assert.equal(textInputText({ kind: "text_input", label: "Pincode", hint: "Six digits" }).split("\n").slice(0, 2).join("|"), "Pincode|Six digits");
    assert.equal(attachmentRequestText({ kind: "attachment_request", label: "Bill", accept: "pdf", hint: "PDF only" }).split("\n")[1], "PDF only");
    assert.equal(withHint("Hi", undefined), "Hi");
    assert.equal(withHint("Hi", "there"), "Hi\nthere");
  });
});

describe("whatsapp-reply: suggested answer (defaultValue)", () => {
  const text: TextInputBlock = { kind: "text_input", label: "Pincode", defaultValue: "560001" };
  const choice: OptionsBlock = {
    kind: "options",
    label: "Plan?",
    defaultValue: "pro",
    options: [
      { label: "Basic", value: "basic" },
      { label: "Pro", value: "pro" },
    ],
  };

  it("names the suggestion in the question text and says ok accepts it", () => {
    assert.match(textInputText(text), /Suggested: 560001\. Reply ok to use it\./);
    // The numbered list shows the label, not the value.
    assert.match(numberedOptionsText({ ...choice, options: [...choice.options, { label: "C", value: "c" }, { label: "D", value: "d" }, { label: "E", value: "e" }] }), /Suggested: Pro\./);
    assert.ok(!/Suggested/.test(textInputText({ kind: "text_input", label: "Pincode" })));
  });

  it("ok answers with the default; without a default it is an ordinary answer", () => {
    assert.deepEqual(interpretReply({ text: "OK" }, text), { kind: "turn", content: "560001", answer: true });
    assert.deepEqual(interpretReply({ text: "ok" }, choice), { kind: "turn", content: "Pro", selection: { value: "pro" }, answer: true });
    const multi: OptionsBlock = { ...choice, multiple: true, defaultValue: ["basic", "pro"] };
    assert.deepEqual(interpretReply({ text: "ok" }, multi), { kind: "turn", content: "Basic, Pro", selection: { value: ["basic", "pro"] }, answer: true });
    assert.deepEqual(interpretReply({ text: "ok" }, { kind: "text_input", label: "Name" }), { kind: "turn", content: "ok", answer: true });
  });
});

describe("whatsapp-reply: rich text", () => {
  it("turns Markdown and spans into WhatsApp marks in a label and hint", () => {
    assert.equal(withHint("**Plan** [new]{.badge}", "[fine print]{.muted}"), "*Plan* new\n_fine print_");
    assert.match(textInputText({ kind: "text_input", label: "# Pincode", hint: "[six digits]{.red}" }), /^\*Pincode\*\nsix digits/);
  });
});
