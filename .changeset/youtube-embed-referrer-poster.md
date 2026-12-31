---
"sentix-ai": patch
---

Widget: embedded YouTube videos now play (the player frame sends the page origin as referrer; YouTube refused to start with none). A YouTube video with no `poster` shows YouTube's thumbnail; custom `media.providers` can supply one with the new optional `posterUrl(url)`. If you set a CSP, allow `img-src https://i.ytimg.com`.
