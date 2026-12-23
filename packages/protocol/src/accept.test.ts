import { test } from "node:test";
import assert from "node:assert/strict";
import { acceptToMimePatterns, describeAccept, mimeMatchesAccept } from "./accept.js";

test("each shorthand stands for its MIME wildcard, and any means no restriction", () => {
  assert.deepEqual(acceptToMimePatterns("image"), ["image/*"]);
  assert.deepEqual(acceptToMimePatterns("pdf"), ["application/pdf"]);
  assert.deepEqual(acceptToMimePatterns("text"), ["text/*"]);
  assert.deepEqual(acceptToMimePatterns("audio"), ["audio/*"]);
  assert.deepEqual(acceptToMimePatterns("video"), ["video/*"]);
  assert.equal(acceptToMimePatterns("any"), undefined);
  assert.deepEqual(acceptToMimePatterns(["image/png", "application/pdf"]), ["image/png", "application/pdf"]);
});

test("mimeMatchesAccept: wildcards, exact types, parameters and case", () => {
  assert.equal(mimeMatchesAccept("image", "image/jpeg"), true);
  assert.equal(mimeMatchesAccept("image", "application/pdf"), false);
  assert.equal(mimeMatchesAccept("pdf", "application/pdf"), true);
  assert.equal(mimeMatchesAccept("audio", "audio/ogg; codecs=opus"), true, "a voice note carries codec parameters");
  assert.equal(mimeMatchesAccept("video", "VIDEO/MP4"), true);
  assert.equal(mimeMatchesAccept("any", "anything/at-all"), true);
  assert.equal(mimeMatchesAccept(["image/png"], "image/jpeg"), false);
  assert.equal(mimeMatchesAccept(["image/png", "image/*"], "image/jpeg"), true);
});

test("describeAccept gives plain words", () => {
  assert.equal(describeAccept("pdf"), "a PDF");
  assert.equal(describeAccept("audio"), "a voice note or audio file");
  assert.equal(describeAccept(["image/png"]), "image/png");
  assert.equal(describeAccept("any"), "a file");
});
