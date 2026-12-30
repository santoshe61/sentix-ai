import type { WidgetEventName } from "@sentix-ai/types";
import { SentixWidgetImpl as SentixAI } from "./widget.js";
import { MockTransport } from "./transport/mock-transport.js";

/** The scripted demo transport, used only when `VITE_API_URL` is unset. The widget itself no
 *  longer falls back to it (R5: real visitors must never get scripted replies), so this dev page
 *  opts in explicitly. */
const devTransport = import.meta.env.VITE_API_URL ? undefined : new MockTransport();

/** True when started with `npm run dev:guided` (repo root): the backend is the LLM-free guided dev
 *  server, so the widget asks it for its first menu on open instead of showing a local greeting. */
const guidedBackend = import.meta.env.VITE_GUIDED === "1";

/**
 * Dev-only harness entry (see `index.html`'s comment) — mounts two widget instances against
 * `index.html`'s stand-in host page: a floating launcher (the common case) and an embedded
 * instance, so both layout modes described in the design doc → "## Method surface" are
 * exercised without needing two separate dev builds. Never bundled into `sentix.js` itself —
 * `vite.config.ts`'s `lib.entry` points at `src/index.ts`, not this file.
 */

/** Every event name `WidgetEventMap` declares (`packages/types/src/widget-events.ts`) — kept as
 *  a literal array here (rather than `Object.keys` on some runtime value) since the widget event
 *  bus has no runtime registry to enumerate; the type itself is the only source of truth for
 *  "what events exist". If a new event is ever added to `WidgetEventMap` without adding it here,
 *  the `WidgetEventName[]` annotation below makes TypeScript flag the mismatch by requiring
 *  every array element to still be assignable to `WidgetEventName`, not by catching an omission. */
const ALL_EVENT_NAMES: WidgetEventName[] = [
  "TextEvent",
  "FormEvent",
  "ToolEvent",
  "ToolResultEvent",
  "SignalEvent",
  "LinkEvent",
  "RatingEvent",
  "ErrorEvent",
];

/** Wires a console.log listener onto every widget event, prefixed so output from the floating
 *  and embedded demo instances stays distinguishable in the console. Dev-only visibility — a
 *  real host page listens only to the specific events it cares about, this is a debugging
 *  convenience for exercising the mock-transport script end to end. */
function attachDebugListeners(label: string, chatbot: SentixAI): void {
  for (const eventName of ALL_EVENT_NAMES) {
    chatbot.on(eventName, (payload) => {
      console.log(`[sentix:${label}] ${eventName}`, payload);
    });
  }
}

const floating = new SentixAI({
  identity: { name: "Aria", description: "AI Assistant" },
  // Empty (MockTransport, the scripted demo) unless VITE_API_URL is set — the repo root's own
  // `npm run dev` sets it so the widget talks to `apps/api/src/dev-server.ts`'s real backend
  // instead; running `npm run dev` inside apps/ui directly (no env var) keeps today's zero-setup
  // mock-only behavior unchanged. See apps/api/src/dev-server.ts's own doc comment.
  connection: { apiUrl: import.meta.env.VITE_API_URL ?? "" },
  appearance: { primaryColor: "#6D5EF5", position: "bottom-right", mode: "floating" },
  features: { lockInputOnceUserResponded: false, startOnOpen: guidedBackend, attachments: { enabled: true, accept: "any", multiple: true, maxSizeMB: 10 } }
}, devTransport);
attachDebugListeners("floating", floating);
// Exposed for manual console poking during development (chatbot.on("TextEvent", console.log), etc.)
(window as unknown as { __sentix: SentixAI }).__sentix = floating;

// The embedded instance needs an explicit mount() (mount: false above) since it targets a
// specific element already on the page, not `document.body`.
const embedded = new SentixAI({
  identity: { name: "Aria", description: "AI Assistant" },
  // Empty (MockTransport, the scripted demo) unless VITE_API_URL is set — the repo root's own
  // `npm run dev` sets it so the widget talks to `apps/api/src/dev-server.ts`'s real backend
  // instead; running `npm run dev` inside apps/ui directly (no env var) keeps today's zero-setup
  // mock-only behavior unchanged. See apps/api/src/dev-server.ts's own doc comment.
  connection: { apiUrl: import.meta.env.VITE_API_URL ?? "" },
  appearance: { primaryColor: "#0EA5A4", mode: "embedded", mount: false, autoInit: false },
  features: { lockInputOnceUserResponded: true, startOnOpen: guidedBackend }
}, devTransport);
attachDebugListeners("embedded", embedded);
embedded.init();
embedded.mount("#embedded-demo");
