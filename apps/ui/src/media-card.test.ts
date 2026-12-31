import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { h, render } from "preact";
import type { MediaBlock } from "@sentix-ai/protocol";
import type { SentixConfigOptions } from "@sentix-ai/types";
import { MediaCard, MediaConfigContext } from "./ui/MediaCard.js";
import { FakeNode, attr, byTag, fire, settle, withFakeDom } from "./test-dom.js";

/**
 * `MediaCard` rendered for real into a fake DOM: the safety rules of the media block (the player
 * address is built by the widget, third-party players load on a tap, hosts can be restricted,
 * a failed load falls back to words and a link).
 */
async function show(block: MediaBlock, media?: SentixConfigOptions["media"], strings?: Record<string, string>): Promise<FakeNode> {
  const root = new FakeNode(1, "DIV");
  render(h(MediaConfigContext.Provider, { value: media, children: h(MediaCard, { block, strings }) }), root as unknown as Element);
  await settle();
  return root;
}

const image: MediaBlock = { kind: "media", type: "image", url: "https://example.com/a.jpg", caption: "Front view" };
const youtube: MediaBlock = { kind: "media", type: "video", url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", caption: "Tour", poster: "https://example.com/p.jpg" };
const file: MediaBlock = { kind: "media", type: "video", url: "https://cdn.example.com/tour.mp4", poster: "https://example.com/p.jpg" };

describe("MediaCard: pictures", () => {
  it("draws a lazy image with the caption as its alternative text, and the caption under it", () =>
    withFakeDom(async () => {
      const root = await show(image);
      const [img] = byTag(root, "img");
      assert.equal(attr(img, "src"), "https://example.com/a.jpg");
      assert.equal(attr(img, "alt"), "Front view");
      assert.equal(attr(img, "loading"), "lazy");
      assert.equal(attr(img, "referrerpolicy"), "no-referrer");
      assert.match(root.textContent, /Front view/);
    }));

  it("opens a larger view on tap and closes it again", () =>
    withFakeDom(async () => {
      const root = await show(image);
      assert.equal(byTag(root, "img").length, 1);
      fire(byTag(root, "button")[0], "click");
      await settle();
      assert.equal(byTag(root, "img").length, 2, "the larger picture");
      const dialog = byTag(root, "div").find((n) => attr(n, "role") === "dialog");
      assert.ok(dialog);
      fire(dialog, "click");
      await settle();
      assert.equal(byTag(root, "img").length, 1);
    }));

  it("falls back to the caption and a safe link when the picture fails to load", () =>
    withFakeDom(async () => {
      const root = await show(image, undefined, { mediaLoadFailed: "Could not load.", mediaOpen: "Open it" });
      fire(byTag(root, "img")[0], "error");
      await settle();
      assert.equal(byTag(root, "img").length, 0);
      assert.match(root.textContent, /Front view/);
      assert.match(root.textContent, /Could not load\./);
      const [link] = byTag(root, "a");
      assert.equal(attr(link, "href"), "https://example.com/a.jpg");
      assert.equal(attr(link, "rel"), "noopener noreferrer");
      assert.equal(link.textContent, "Open it");
    }));
});

describe("MediaCard: video files", () => {
  it("draws a video that never starts by itself", () =>
    withFakeDom(async () => {
      const root = await show(file);
      const [video] = byTag(root, "video");
      assert.equal(attr(video, "src"), "https://cdn.example.com/tour.mp4");
      assert.equal(attr(video, "preload"), "none");
      assert.ok("controls" in video.attrs || video.props.controls === true);
      assert.ok(!("autoplay" in video.attrs) && video.props.autoplay === undefined);
      assert.equal(byTag(root, "iframe").length, 0);
    }));

  it("falls back to a link when the file cannot be played", () =>
    withFakeDom(async () => {
      const root = await show(file);
      fire(byTag(root, "video")[0], "error");
      await settle();
      assert.equal(byTag(root, "video").length, 0);
      assert.equal(attr(byTag(root, "a")[0], "href"), "https://cdn.example.com/tour.mp4");
    }));
});

describe("MediaCard: embedded players", () => {
  it("shows a poster and contacts no third party until the visitor taps", () =>
    withFakeDom(async () => {
      const root = await show(youtube);
      assert.equal(byTag(root, "iframe").length, 0, "no player yet");
      const sources = byTag(root, "img").map((img) => attr(img, "src"));
      assert.deepEqual(sources, ["https://example.com/p.jpg"], "only the poster is loaded");
    }));

  it("builds the player address itself, never using the flow's address, in a sandboxed frame", () =>
    withFakeDom(async () => {
      const root = await show(youtube);
      fire(byTag(root, "button")[0], "click");
      await settle();
      const [frame] = byTag(root, "iframe");
      assert.equal(attr(frame, "src"), "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ");
      assert.equal(attr(frame, "sandbox"), "allow-scripts allow-same-origin allow-presentation");
      // YouTube refuses to play without a Referer, so the frame sends the origin (not the full address).
      assert.equal(attr(frame, "referrerpolicy"), "strict-origin-when-cross-origin");
      assert.equal(attr(frame, "loading"), "lazy");
    }));

  it("uses the service thumbnail when the flow gave no poster, and the flow poster when it did", () =>
    withFakeDom(async () => {
      const { poster: _unused, ...noPoster } = youtube;
      const bare = await show(noPoster as MediaBlock);
      assert.deepEqual(byTag(bare, "img").map((img) => attr(img, "src")), ["https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg"]);
      const own = await show(youtube);
      assert.deepEqual(byTag(own, "img").map((img) => attr(img, "src")), ["https://example.com/p.jpg"]);
    }));

  it("does not load the service thumbnail from a host outside media.allowedHosts", () =>
    withFakeDom(async () => {
      const { poster: _unused, ...noPoster } = youtube;
      const root = await show(noPoster as MediaBlock, { allowedHosts: ["youtube.com", "youtube-nocookie.com"] });
      assert.equal(byTag(root, "img").length, 0);
    }));

  it("a hostile address that only looks like a video page is played as a plain file, never as a frame", () =>
    withFakeDom(async () => {
      const hostile: MediaBlock = { kind: "media", type: "video", url: "https://youtube.com.evil.example/watch?v=dQw4w9WgXcQ" };
      const root = await show(hostile);
      assert.equal(byTag(root, "iframe").length, 0);
      assert.equal(byTag(root, "video").length, 1);
    }));

  it("uses a host-added provider, but only inside its own hosts", () =>
    withFakeDom(async () => {
      const media = {
        providers: [
          { id: "own", hosts: ["videos.example.com", "player.example.com"], embedUrl: (url: URL) => (url.pathname === "/v/abc123" ? "https://player.example.com/e/abc123" : "https://evil.example/x") },
        ],
      };
      const ok = await show({ kind: "media", type: "video", url: "https://videos.example.com/v/abc123" }, media);
      fire(byTag(ok, "button")[0], "click");
      await settle();
      assert.equal(attr(byTag(ok, "iframe")[0], "src"), "https://player.example.com/e/abc123");

      const refused = await show({ kind: "media", type: "video", url: "https://videos.example.com/v/other" }, media);
      assert.equal(byTag(refused, "iframe").length, 0);
      assert.equal(byTag(refused, "button").length, 0, "treated as a plain file, not as a playable embed");
    }));
});

describe("MediaCard: media.allowedHosts", () => {
  it("shows a plain link instead of loading a host that is not allowed", () =>
    withFakeDom(async () => {
      const root = await show(image, { allowedHosts: ["trusted.example.org"] }, { mediaBlocked: "Not shown." });
      assert.equal(byTag(root, "img").length, 0, "nothing is loaded from the other host");
      assert.match(root.textContent, /Not shown\./);
      assert.equal(attr(byTag(root, "a")[0], "href"), "https://example.com/a.jpg");
    }));

  it("loads an allowed host (subdomains included) and drops a poster from another host", () =>
    withFakeDom(async () => {
      const root = await show({ ...youtube, url: "https://cdn.example.com/tour.mp4", poster: "https://other.example.net/p.jpg" }, { allowedHosts: ["example.com"] });
      assert.equal(byTag(root, "video").length, 1);
      assert.equal(attr(byTag(root, "video")[0], "poster"), undefined, "a poster from another host is not used");
    }));
});
