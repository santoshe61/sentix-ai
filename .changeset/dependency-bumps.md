---
"sentix-ai": patch
---

The widget is rebuilt on Preact 11 and Vite 8, and the package is built with TypeScript 7. The `zod` peer range is now ^4.6.7, because earlier 4.x releases can exhaust memory validating oversized collections; `ai` stays ^7.0.84 (tested against 7.1). Development tooling (Vite 8) no longer carries the open Vite, esbuild and undici advisories.
