import { test } from "node:test";
import assert from "node:assert/strict";
import type { MediaProvider } from "@sentix-ai/types";
import { BUILTIN_MEDIA_PROVIDERS, isMediaHostAllowed, mergeMediaProviders, resolveEmbed } from "./media-providers.js";

const builtins = mergeMediaProviders();
const embed = (url: string, providers: readonly MediaProvider[] = builtins) => resolveEmbed(url, providers)?.embedUrl ?? null;

test("YouTube pages become a privacy-enhanced player address built from the id alone", () => {
  const expected = "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ";
  for (const url of [
    "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    "https://youtube.com/watch?v=dQw4w9WgXcQ&t=42s&list=PL1",
    "https://m.youtube.com/watch?v=dQw4w9WgXcQ",
    "https://youtu.be/dQw4w9WgXcQ",
    "https://youtu.be/dQw4w9WgXcQ?si=abc",
    "https://www.youtube.com/embed/dQw4w9WgXcQ",
    "https://www.youtube.com/shorts/dQw4w9WgXcQ",
    "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ",
  ]) {
    assert.equal(embed(url), expected, url);
  }
});

test("a YouTube address with a bad id, or no id, is not embedded", () => {
  for (const url of [
    "https://www.youtube.com/watch?v=short",
    "https://www.youtube.com/watch?v=dQw4w9WgXcQextra",
    "https://www.youtube.com/watch?v=\"><script>alert(1)</script>",
    "https://www.youtube.com/watch",
    "https://www.youtube.com/",
    "https://www.youtube.com/channel/UC1234567890123456789012",
    "https://youtu.be/",
  ]) {
    assert.equal(embed(url), null, url);
  }
});

test("Vimeo pages and player links become the player address", () => {
  for (const url of ["https://vimeo.com/123456789", "https://www.vimeo.com/123456789", "https://player.vimeo.com/video/123456789", "https://vimeo.com/123456789/abcdef"]) {
    assert.equal(embed(url), "https://player.vimeo.com/video/123456789", url);
  }
  for (const url of ["https://vimeo.com/channels/staffpicks", "https://vimeo.com/abc", "https://vimeo.com/"]) assert.equal(embed(url), null, url);
});

test("a look-alike host is never matched", () => {
  for (const url of [
    "https://youtube.com.evil.example/watch?v=dQw4w9WgXcQ",
    "https://evilyoutube.com/watch?v=dQw4w9WgXcQ",
    "https://www.youtube.com.evil.example/embed/dQw4w9WgXcQ",
    "https://example.com/watch?v=dQw4w9WgXcQ",
    "https://vimeo.com.evil.example/123456789",
  ]) {
    assert.equal(embed(url), null, url);
  }
});

test("a direct video file is not an embed", () => {
  assert.equal(embed("https://cdn.example.com/tour.mp4"), null);
});

test("a host's own provider is used, and replaces a built-in with the same id", () => {
  const selfHosted: MediaProvider = {
    id: "tube",
    hosts: ["videos.example.com", "player.example.com"],
    embedUrl(url) {
      const id = /^\/v\/([a-z0-9]{6})$/.exec(url.pathname)?.[1];
      return id ? `https://player.example.com/embed/${id}` : null;
    },
  };
  const providers = mergeMediaProviders([selfHosted]);
  assert.equal(embed("https://videos.example.com/v/abc123", providers), "https://player.example.com/embed/abc123");
  assert.equal(embed("https://youtu.be/dQw4w9WgXcQ", providers), "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ", "built-ins stay");

  const stricter: MediaProvider = { id: "youtube", hosts: ["youtube.com"], embedUrl: () => null };
  const replaced = mergeMediaProviders([stricter]);
  assert.equal(embed("https://youtube.com/watch?v=dQw4w9WgXcQ", replaced), null, "same id replaces the built-in");
  assert.equal(replaced.filter((p) => p.id === "youtube").length, 1);
});

test("a provider cannot embed a page outside its own hosts, or anything but https", () => {
  const url = "https://videos.example.com/v/abc123";
  const make = (built: unknown): MediaProvider[] => [{ id: "bad", hosts: ["videos.example.com"], embedUrl: () => built as string }];
  assert.equal(embed(url, make("https://evil.example/phish")), null, "a host outside its list");
  assert.equal(embed(url, make("http://videos.example.com/embed/x")), null, "not https");
  assert.equal(embed(url, make("https://user:pw@videos.example.com/embed/x")), null, "credentials");
  assert.equal(embed(url, make("javascript:alert(1)")), null);
  assert.equal(embed(url, make("not a url")), null);
  assert.equal(embed(url, make(undefined)), null);
  assert.equal(embed(url, make("https://videos.example.com/embed/x")), "https://videos.example.com/embed/x", "inside its own hosts it works");
});

test("a provider that throws is skipped, and the next one still gets its turn", () => {
  const throwing: MediaProvider = { id: "boom", hosts: ["youtu.be"], embedUrl: () => { throw new Error("bug"); } };
  assert.equal(embed("https://youtu.be/dQw4w9WgXcQ", mergeMediaProviders([throwing])), "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ");
});

test("the built-in providers keep their own hosts inside their lists", () => {
  for (const provider of BUILTIN_MEDIA_PROVIDERS) {
    assert.ok(provider.hosts.every((host) => host === host.toLowerCase()), provider.id);
  }
  assert.ok(BUILTIN_MEDIA_PROVIDERS.find((p) => p.id === "youtube")?.hosts.includes("www.youtube-nocookie.com"));
  assert.ok(BUILTIN_MEDIA_PROVIDERS.find((p) => p.id === "vimeo")?.hosts.includes("player.vimeo.com"));
});

test("allowedHosts: unset allows any https host; a listed host also covers its subdomains", () => {
  assert.equal(isMediaHostAllowed("https://anything.example.org/a.png", undefined), true);
  assert.equal(isMediaHostAllowed("https://cdn.example.com/a.png", ["example.com"]), true);
  assert.equal(isMediaHostAllowed("https://example.com/a.png", ["example.com"]), true);
  assert.equal(isMediaHostAllowed("https://EXAMPLE.com/a.png", ["Example.com"]), true);
  assert.equal(isMediaHostAllowed("https://evilexample.com/a.png", ["example.com"]), false);
  assert.equal(isMediaHostAllowed("https://example.com.evil.net/a.png", ["example.com"]), false);
  assert.equal(isMediaHostAllowed("https://other.org/a.png", []), false);
  assert.equal(isMediaHostAllowed("not a url", ["example.com"]), false);
});

test("a provider may supply a thumbnail; it is checked like the player address", () => {
  const page = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
  assert.equal(resolveEmbed(page, builtins)?.posterUrl, "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg");
  assert.equal(resolveEmbed("https://vimeo.com/123456", builtins)?.posterUrl, undefined, "no thumbnail from a provider without one");
  const make = (posterUrl: () => unknown): MediaProvider => ({
    id: "own",
    hosts: ["video.example.org"],
    embedUrl: () => "https://video.example.org/p/1",
    posterUrl: posterUrl as MediaProvider["posterUrl"],
  });
  const page2 = "https://video.example.org/watch/1";
  assert.equal(resolveEmbed(page2, [make(() => "https://video.example.org/t.jpg")])?.posterUrl, "https://video.example.org/t.jpg");
  for (const bad of ["http://video.example.org/t.jpg", "https://evil.example.net/t.jpg", "https://u:p@video.example.org/t.jpg", 5]) {
    const result = resolveEmbed(page2, [make(() => bad)]);
    assert.ok(result, "the player still resolves");
    assert.equal(result.posterUrl, undefined, `refused: ${String(bad)}`);
  }
  const thrown = resolveEmbed(page2, [make(() => { throw new Error("boom"); })]);
  assert.ok(thrown && thrown.posterUrl === undefined);
});
