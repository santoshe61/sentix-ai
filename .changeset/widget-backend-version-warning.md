---
"sentix-ai": minor
---

The widget now warns when it does not match the backend version. `GET /handshake` carries the backend's version; the widget compares it with its own at startup, before anything else runs, and prints a bold console warning with the exact script tag to use. It only warns, never blocks. The handshake payload layout changed (no action needed; update the widget and the backend together).
