import { test } from "node:test";
import assert from "node:assert/strict";
import { MAX_MEDIA_CAPTION_LENGTH, MAX_MEDIA_FALLBACK_LENGTH, MAX_MEDIA_URL_LENGTH, isHttpsMediaUrl, isUiBlock } from "./ui-schema.js";

test("isHttpsMediaUrl accepts plain https URLs, with ports, paths and queries", () => {
  for (const url of [
    "https://example.com/a.png",
    "https://cdn.example.com:8443/p/a%20b.jpg?w=200&h=100#top",
    "https://example.com",
    "https://[2001:db8::1]/a.png",
    "HTTPS://EXAMPLE.COM/A.PNG",
  ]) {
    assert.equal(isHttpsMediaUrl(url), true, url);
  }
});

test("isHttpsMediaUrl refuses every other scheme, relative paths and protocol-relative URLs", () => {
  for (const url of [
    "http://example.com/a.png",
    "javascript:alert(1)",
    "data:image/png;base64,AAAA",
    "blob:https://example.com/x",
    "file:///etc/passwd",
    "ftp://example.com/a.png",
    "//example.com/a.png",
    "/a.png",
    "a.png",
    "",
  ]) {
    assert.equal(isHttpsMediaUrl(url), false, url);
  }
});

test("isHttpsMediaUrl refuses credentials, whitespace, control characters and backslashes", () => {
  for (const url of [
    "https://user:pw@example.com/a.png",
    "https://user@example.com/a.png",
    "https://example.com/a b.png",
    "https://example.com/a\n.png",
    "https://example.com/a\t.png",
    "https://example.com/\u0000.png",
    "https://example.com\\evil.com/a.png",
    " https://example.com/a.png",
    "https://example.com/a.png ",
    "https://",
  ]) {
    assert.equal(isHttpsMediaUrl(url), false, JSON.stringify(url));
  }
});

test("isHttpsMediaUrl enforces the length limit and rejects non-strings", () => {
  const prefix = "https://example.com/";
  assert.equal(isHttpsMediaUrl(prefix + "a".repeat(MAX_MEDIA_URL_LENGTH - prefix.length)), true);
  assert.equal(isHttpsMediaUrl(prefix + "a".repeat(MAX_MEDIA_URL_LENGTH - prefix.length + 1)), false);
  for (const value of [undefined, null, 5, {}, ["https://example.com/a.png"]]) assert.equal(isHttpsMediaUrl(value), false);
});

test("isUiBlock: a valid image and a valid video", () => {
  assert.equal(isUiBlock({ kind: "media", type: "image", url: "https://example.com/a.png" }), true);
  assert.equal(
    isUiBlock({ kind: "media", type: "video", url: "https://example.com/a.mp4", caption: "How to", poster: "https://example.com/p.jpg", fallback: "Watch: https://example.com/a.mp4" }),
    true,
  );
});

test("isUiBlock: a media block needs a known type and a valid url", () => {
  for (const bad of [
    { kind: "media", url: "https://example.com/a.png" },
    { kind: "media", type: "audio", url: "https://example.com/a.mp3" },
    { kind: "media", type: "image" },
    { kind: "media", type: "image", url: "http://example.com/a.png" },
    { kind: "media", type: "image", url: "javascript:alert(1)" },
    { kind: "media", type: "image", url: "/relative.png" },
    { kind: "media", type: "video", url: "https://user:pw@example.com/a.mp4" },
  ]) {
    assert.equal(isUiBlock(bad), false, JSON.stringify(bad));
  }
});

test("isUiBlock: caption, poster and fallback have their own limits", () => {
  const base = { kind: "media", type: "image", url: "https://example.com/a.png" } as const;
  assert.equal(isUiBlock({ ...base, caption: "a".repeat(MAX_MEDIA_CAPTION_LENGTH) }), true);
  assert.equal(isUiBlock({ ...base, caption: "a".repeat(MAX_MEDIA_CAPTION_LENGTH + 1) }), false);
  assert.equal(isUiBlock({ ...base, caption: 5 }), false);
  assert.equal(isUiBlock({ ...base, poster: "http://example.com/p.jpg" }), false);
  assert.equal(isUiBlock({ ...base, poster: "data:image/png;base64,AAAA" }), false);
  assert.equal(isUiBlock({ ...base, fallback: "a".repeat(MAX_MEDIA_FALLBACK_LENGTH) }), true);
  assert.equal(isUiBlock({ ...base, fallback: "a".repeat(MAX_MEDIA_FALLBACK_LENGTH + 1) }), false);
  assert.equal(isUiBlock({ ...base, fallback: 5 }), false);
});
