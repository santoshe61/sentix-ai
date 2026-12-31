# Pictures and video in a conversation

A flow, or a tool, can show pictures and videos next to its text: a product tour, a how-to
video, a photo to confirm, a menu with images. This guide shows how to send them, what the web
widget and WhatsApp do with them, and the extension points for your own video service.

Nothing here depends on an industry or a particular application.

## 1. Sending media

### From a guided flow

On a `message` node (shown after its text, before its options), or in an action's result:

```ts
nodes: {
  confirm: {
    kind: "message",
    text: "Is this your product?",
    media: [
      { type: "image", url: "https://cdn.example.com/p/1.jpg", caption: "Front" },
      { type: "image", url: "https://cdn.example.com/p/2.jpg", caption: "Back" },
    ],
    options: [{ label: "Yes", value: "yes", next: "next" }, { label: "No", value: "no", next: "start" }],
  },
  tour: {
    kind: "action",
    run: async (ctx) => ({
      messages: ["Here is a short tour."],
      media: [{ type: "video", url: "https://cdn.example.com/tour.mp4", poster: "https://cdn.example.com/tour.jpg", caption: "Tour" }],
      next: "start",
    }),
  },
}
```

`media` can also be a function of the turn (`(ctx) => [...]`, async allowed) so the pictures can
depend on the user, their choices or their language. Each entry has no `kind`: the engine adds it.

### From a tool (LLM mode)

Return the block in the tool's `ui` output, like any other block:

```ts
return { ui: { kind: "media", type: "image", url: "https://cdn.example.com/p/1.jpg", caption: "Front" } };
```

## 2. The rules

| Field | Rule |
|---|---|
| `type` | `"image"` or `"video"`. |
| `url` | `https` only, at most 2048 characters, no user name or password, no spaces or control characters. Relative paths and `http:`, `data:`, `javascript:` are refused. |
| `caption` | Optional, at most 300 characters. The image's alternative text. |
| `poster` | Optional still picture for a video, `https` under the same rules. |
| `fallback` | Optional plain text (at most 1000 characters) for places that cannot show the media. May contain the link. |

- At most **10** media blocks per node or action result; extras are dropped with a warning.
- The server **never fetches** a media address: the visitor's browser (or Meta, on WhatsApp) does.
- A block that breaks these rules is **not sent**; the flow sends its `fallback` text (or the
  caption) instead and logs a warning, so a bad address costs the picture, never the conversation.
  Static media on a node is checked when the server starts (`validateFlow`), so a typo fails at boot.
- A media block is not a question: it never waits for an answer and never locks the input box.

## 3. On the web widget

- **Pictures:** shown lazily with their caption; a tap opens a larger view (Escape or a tap closes it).
- **Video files:** a player with controls. It never starts by itself and loads nothing until played.
- **Videos from a video service** (YouTube and Vimeo are built in): shown as a poster card; the
  player is created only **after the visitor taps it**, so no third-party site is contacted before
  then. The widget builds the player address itself from the video's id (YouTube plays on its
  privacy-enhanced domain); the address your flow gave is never placed in the frame. The frame is
  sandboxed and sends no referrer.
- **When it cannot load:** the caption and a safe link are shown instead.

### Add or replace a video service

```js
new window.SentixAI({
  /* ... */
  media: {
    providers: [
      {
        id: "my-videos",
        // Every host this provider may touch: the pages it recognises AND its player's host.
        hosts: ["videos.example.com", "player.example.com"],
        embedUrl(url) {
          const id = /^\/v\/([a-z0-9]{6})$/.exec(url.pathname)?.[1];
          return id ? `https://player.example.com/embed/${id}` : null;   // build it from the id only
        },
      },
    ],
  },
});
```

The widget accepts the result only if it is `https`, has no credentials, and is on one of that
provider's own `hosts`, so a faulty provider cannot embed an arbitrary page. A provider with the
id `youtube` or `vimeo` replaces the built-in one.

### Limit which hosts may load

```js
media: { allowedHosts: ["cdn.example.com", "example.com"] }   // a host also covers its subdomains
```

With a list, media from any other host is not loaded: the visitor sees a plain link instead.
Without it, any `https` host is allowed.

### Text the widget shows

Override through `i18n.strings`: `mediaLoadFailed`, `mediaBlocked`, `mediaOpen`, `mediaPlay`, `mediaClose`.

### Content Security Policy

If your page sets a CSP, allow what you use: `img-src` for pictures and posters, `media-src` for
video files, and `frame-src https://www.youtube-nocookie.com https://player.vimeo.com` (plus your
own providers' player hosts) for embedded players. A YouTube video with no `poster` of its own shows
YouTube's thumbnail, so also allow `img-src https://i.ytimg.com`; without it (or if `media.allowedHosts`
leaves it out) the card shows a plain box with the play button. The player frame sends your page's origin
as its referrer (not the full address): YouTube refuses to play without one.

## 4. On WhatsApp

| Block | What is sent |
|---|---|
| picture | An image message with the caption (cut to 1024 characters). Several pictures are several messages, in order. |
| video file (`.mp4`, `.3gp`) | A video message with the caption. Meta accepts videos up to 16 MB. |
| any other video address | A text message with the caption and the link (WhatsApp shows its own preview). |

Meta fetches the file from its address. If Meta refuses it (unreachable, wrong type, too large),
the caption and the link are sent as text instead, using the block's `fallback` text when it has
one. A refusal that Meta reports later, after accepting the message, cannot be retried.

To send media your own way (for example upload it to Meta and send it by media id, for a file that
a public link cannot serve):

```ts
whatsapp: {
  /* ... */
  renderMedia: async (block, { waPhoneNumber, conversationId }) => {
    const sent = await myUploader.send(waPhoneNumber, block);
    return sent;          // true: you sent it, skip the built-in delivery; false: let it run
  },
}
```

A hook that throws is logged and the built-in delivery runs.

## 5. Other channels

A custom `ChannelAdapter` receives `media` blocks like any other. If it cannot show them it should
send the block's `fallback` text (or the caption and `url`) rather than drop the block silently.

## 6. Checklist

- [ ] Every address is `https` and reachable by the viewer's browser (and by Meta, for WhatsApp).
- [ ] Captions on every picture (they are the alternative text).
- [ ] Widgets released before `media` existed show only "this version can't display this" for the block. While some are still in use, set `legacyMediaFallback: true` on `createSentixGuidedServer`: each block is then also sent as text (caption and address) to any client that did not list `media` in `ChatTurnRequest.uiKinds`. The current widget and WhatsApp declare support and get no extra line; a custom channel that draws media itself should send `uiKinds: ["media"]` too.
- [ ] `fallback` set on anything important, in case the media cannot be shown.
- [ ] CSP allows `img-src`, `media-src` and `frame-src` for what you use.
- [ ] `media.allowedHosts` set if you want to limit where media may come from.
- [ ] Videos for WhatsApp are `.mp4` under 16 MB, or sent through `renderMedia`.
