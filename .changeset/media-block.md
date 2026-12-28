---
"sentix-ai": minor
---

New `media` block: show pictures and videos in a conversation. A guided flow adds `media: [{ type: "image" | "video", url, caption?, poster?, fallback? }]` to a `message` node (or an action's result), and a tool returns it as a `ui` block. The web widget shows pictures (tap for a larger view), video files with controls, and YouTube/Vimeo players that load only after a tap; add your own video services with `media.providers` and limit hosts with `media.allowedHosts`. WhatsApp sends images and `.mp4` videos as media messages (a text link otherwise, and as a fallback if Meta refuses the file); `whatsapp.renderMedia` lets you send them yourself. Addresses must be `https`; a bad block is replaced by its `fallback` text, never an error. See `guides/images-and-video.md`.
