import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { AttachmentRequestBlock, OptionsBlock, TextInputBlock } from "@sentix-ai/protocol";
import type { WhatsAppWords } from "@sentix-ai/types";
import {
  WHATSAPP_WORDS,
  attachmentRequestText,
  defaultNote,
  interpretReply,
  locationRequestText,
  numberedOptionsText,
  resolveWhatsAppWords,
  textInputText,
} from "./whatsapp-reply.js";
import { formFallbackText } from "./whatsapp-flow.js";

/**
 * `WhatsAppConfig.words`: every phrase the channel writes itself can be translated per message.
 * The English defaults must stay byte-for-byte what they were, a translated word is used in the
 * text, and a reply is read against the translated word AND the English one.
 */
const HINDI: Partial<WhatsAppWords> = {
  skipWord: "छोड़ें",
  acceptWord: "ठीक",
  cancelWord: "रद्द",
  replyWithNumber: "एक नंबर लिखें।",
  replyWithNumbers: "नंबर लिखें, जैसे 1, 3।",
  orReplySkip: (skip) => ` या ${skip} लिखें।`,
  suggested: (shown, accept) => `सुझाव: ${shown}। उपयोग के लिए ${accept} लिखें।`,
  sendFile: (what) => `${what} भेजें`,
  upToMB: (mb) => `${mb} MB तक`,
  exitRequired: (cancel) => `रोकने के लिए ${cancel} लिखें।`,
  exitOptional: (skip, cancel) => `वैकल्पिक: छोड़ने के लिए ${skip}, रोकने के लिए ${cancel} लिखें।`,
  inputKind: { email: "ईमेल पता", tel: "फ़ोन नंबर", number: "एक संख्या", url: "वेब पता", date: "एक तारीख" },
  pleaseSend: (kind, range) => `कृपया ${kind} भेजें${range}।`,
  atLeast: (n) => `कम से कम ${n}`,
  noStickers: "स्टिकर नहीं ले सकता।",
  flowSubmit: "भेजें",
  answerInOneMessage: "कृपया एक ही संदेश में उत्तर दें।",
};

const hindi = resolveWhatsAppWords(HINDI);

const options = (extra: Partial<OptionsBlock> = {}): OptionsBlock => ({
  kind: "options",
  label: "Pick",
  options: [
    { label: "One", value: "1" },
    { label: "Two", value: "2" },
  ],
  ...extra,
});

describe("resolveWhatsAppWords", () => {
  it("returns exactly the English defaults when nothing is given, and never modifies them", () => {
    const words = resolveWhatsAppWords();
    assert.deepEqual(words, WHATSAPP_WORDS);
    words.inputKind.email = "changed";
    assert.equal(WHATSAPP_WORDS.inputKind.email, "an email address");
  });

  it("takes valid overrides and ignores values of the wrong kind or empty strings", () => {
    const words = resolveWhatsAppWords({
      skipWord: "salta",
      acceptWord: "",
      cancelWord: 5 as unknown as string,
      orReplySkip: "not a function" as unknown as WhatsAppWords["orReplySkip"],
      inputKind: { email: "correo", tel: "", number: 3 as unknown as string, url: "web", date: "fecha" },
    });
    assert.equal(words.skipWord, "salta");
    assert.equal(words.acceptWord, "ok");
    assert.equal(words.cancelWord, "cancel");
    assert.equal(words.orReplySkip("x"), " Or reply x.");
    assert.deepEqual(words.inputKind, { email: "correo", tel: "a phone number", number: "a number", url: "web", date: "fecha" });
  });

  it("copes with null, a non-object and unknown keys", () => {
    assert.deepEqual(resolveWhatsAppWords(null), WHATSAPP_WORDS);
    assert.deepEqual(resolveWhatsAppWords("hi" as unknown as Partial<WhatsAppWords>), WHATSAPP_WORDS);
    assert.deepEqual(resolveWhatsAppWords({ nonsense: "x" } as unknown as Partial<WhatsAppWords>), WHATSAPP_WORDS);
  });
});

describe("English output is unchanged without a words table", () => {
  it("numbered options, text input, attachment, location and defaults", () => {
    assert.equal(numberedOptionsText(options({ required: false })), "Pick\n1. One\n2. Two\nReply with a number. Or reply skip.");
    assert.equal(numberedOptionsText(options({ multiple: true })), "Pick\n1. One\n2. Two\nReply with the numbers, for example 1, 3.");
    const email: TextInputBlock = { kind: "text_input", label: "Email?", inputType: "email", validations: { min: 3 } };
    assert.equal(textInputText(email), "Email?\nPlease send an email address (at least 3).\nReply cancel to stop.");
    const file: AttachmentRequestBlock = { kind: "attachment_request", label: "Photo", accept: "image", multiple: true, required: false, validations: { maxSizeMB: 5 } };
    assert.equal(attachmentRequestText(file), "Photo\nSend a photo or image, up to 5 MB, one file per message.\nOptional: reply skip to skip, or cancel to stop.");
    assert.equal(locationRequestText({ kind: "location_request", label: "Where?" }), "Where?\nReply cancel to stop.");
    assert.equal(defaultNote({ kind: "text_input", label: "Pin", defaultValue: "560001" }), "Suggested: 560001. Reply ok to use it.");
  });
});

describe("translated words reach the text", () => {
  it("numbered options and the optional skip", () => {
    assert.equal(numberedOptionsText(options({ required: false }), hindi), "Pick\n1. One\n2. Two\nएक नंबर लिखें। या छोड़ें लिखें।");
    assert.equal(numberedOptionsText(options({ multiple: true }), hindi), "Pick\n1. One\n2. Two\nनंबर लिखें, जैसे 1, 3।");
  });

  it("a text input: kind, range, suggestion and the way out", () => {
    const block: TextInputBlock = { kind: "text_input", label: "ईमेल?", inputType: "email", validations: { min: 3 }, defaultValue: "a@b.co" };
    assert.equal(textInputText(block, hindi), "ईमेल?\nकृपया ईमेल पता भेजें (कम से कम 3)।\nसुझाव: a@b.co। उपयोग के लिए ठीक लिखें।\nरोकने के लिए रद्द लिखें।");
  });

  it("an attachment request uses the host's describeAccept when given", () => {
    const file: AttachmentRequestBlock = { kind: "attachment_request", label: "फ़ोटो", accept: "image", validations: { maxSizeMB: 5 } };
    const words = resolveWhatsAppWords({ ...HINDI, describeAccept: () => "एक फ़ोटो" });
    assert.equal(attachmentRequestText(file, words), "फ़ोटो\nएक फ़ोटो भेजें, 5 MB तक.\nरोकने के लिए रद्द लिखें।");
  });

  it("the fallback of a form sent as plain questions", () => {
    const text = formFallbackText({ kind: "form", label: "Details", fields: [{ key: "a", kind: "text_input", label: "Name" }] }, hindi);
    assert.equal(text, "Details\n- Name\nकृपया एक ही संदेश में उत्तर दें।\nरोकने के लिए रद्द लिखें।");
  });
});

describe("interpretReply reads the translated word and the English one", () => {
  const optional: TextInputBlock = { kind: "text_input", label: "Nick", required: false, defaultValue: "dev" };

  it("skip: both the Hindi word and English skip", () => {
    for (const word of ["छोड़ें", "skip", "SKIP"]) {
      assert.deepEqual(interpretReply({ text: word }, optional, hindi), { kind: "turn", content: "", answer: true }, word);
    }
  });

  it("cancel: both words", () => {
    for (const word of ["रद्द", "cancel"]) assert.deepEqual(interpretReply({ text: word }, optional, hindi), { kind: "cancel" }, word);
  });

  it("accept the suggestion: both words", () => {
    for (const word of ["ठीक", "ok"]) {
      assert.deepEqual(interpretReply({ text: word }, optional, hindi), { kind: "turn", content: "dev", answer: true }, word);
    }
  });

  it("a translated word does nothing when no question is waiting, and an ordinary answer stays an answer", () => {
    assert.deepEqual(interpretReply({ text: "रद्द" }, undefined, hindi), { kind: "turn", content: "रद्द", answer: false });
    assert.deepEqual(interpretReply({ text: "Asha" }, optional, hindi), { kind: "turn", content: "Asha", answer: true });
  });

  it("refusals use the translated text", () => {
    assert.deepEqual(interpretReply({ media: { mimeType: "image/webp", type: "sticker" } }, undefined, hindi), { kind: "refuse", message: "स्टिकर नहीं ले सकता।" });
  });

  it("with no table the English words still work as before", () => {
    assert.deepEqual(interpretReply({ text: "cancel" }, optional), { kind: "cancel" });
  });
});
