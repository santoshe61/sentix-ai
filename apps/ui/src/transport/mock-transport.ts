import type { ChatEvent, ChatStreamMessage, ChatTurnRequest } from "@sentix-ai/protocol";
import type { Transport } from "./types.js";

/**
 * Resolves after `ms` milliseconds, or immediately (without ever resolving late) if `signal` is
 * aborted first — lets `MockTransport` simulate network latency while still honoring
 * cancellation the same way a real fetch/EventSource-backed transport would.
 */
function delay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      resolve();
    }, { once: true });
  });
}

/**
 * Phase 3's stand-in backend: a scripted, in-memory conversation that exercises every event
 * type a real transport can produce (`status`, `text`, each kind of `ui` block, `done`) without
 * a network call or an Agent Runtime — see the design doc → "Phase 3 — Frontend with
 * mock transport". The first two turns reproduce the exact order-status conversation from
 * `design/phase1-wireframes/Main.dc.html`, so the built widget can be visually checked against
 * that reference; the turns after that deliberately walk through every input shape the current
 * protocol can express — single-select, multi-select, every `TextInputBlock.inputType`
 * (text/multiline/number/date/month/time/range/email/tel/mobile/url), each with a representative
 * rule (`validations: { pattern, min, max, step, maxLength, minLength }`), image/PDF/any-file
 * attachment requests (each with `validations: { max, maxSizeMB }`), and a download artifact — so all of
 * them get exercised in one sitting instead of only ever being reachable by hand-crafting a
 * specific conversation. Replaced by a real SSE/WebSocket-backed `Transport` in Phase 4/5 —
 * nothing outside this file needs to change when that happens (see `transport/types.ts`).
 */
export class MockTransport implements Transport {
  /** How many turns this conversation has already completed — the script advances by turn,
   *  not by parsing what the user actually typed (a real backend would parse content; this is
   *  a fixed demo script). Keyed by conversationId so multiple widget instances in one page
   *  don't interfere with each other. */
  private readonly turnCountByConversation = new Map<string, number>();

  async sendTurn(
    request: ChatTurnRequest,
    onEvent: (message: ChatStreamMessage) => void,
    signal: AbortSignal,
  ): Promise<void> {
    const turnIndex = this.turnCountByConversation.get(request.conversationId) ?? 0;
    this.turnCountByConversation.set(request.conversationId, turnIndex + 1);

    // Wraps every emit with the envelope fields a real transport would attach (conversationId,
    // turnId, turnSequence, timestamp) so onEvent's shape is identical to the real thing —
    // ChatbotWidgetImpl never needs to know it's talking to a mock.
    let sequence = 0;
    const emit = (event: ChatEvent): void => {
      if (signal.aborted) return;
      onEvent({
        conversationId: request.conversationId,
        turnId: request.turnId,
        turnSequence: sequence++,
        timestamp: new Date().toISOString(),
        event,
      });
    };

    await delay(350, signal);
    if (signal.aborted) return;

    switch (turnIndex) {
      // Turn 1: "I want to check my order status" → search, then ask for a pincode via a
      // text_input UI block.
      case 0: {
        emit({ type: "status", label: "Searching your order…" });
        await delay(900, signal);
        if (signal.aborted) return;
        emit({ type: "text", content: "Found it: [order #1042]{.badge .green}, **[in transit]{.blue}**. Could you confirm your delivery pincode?", hint: "We only use it to check delivery times." });
        emit({
          type: "ui",
          block: {
            kind: "text_input",
            label: "Delivery pincode",
            hint: "Six digits, no spaces.",
            placeholder: "e.g. 400001",
            // Example rules: exactly 6 digits. The widget keeps Submit disabled until the answer
            // passes, and a server re-checks it (the pattern must match the whole answer).
            validations: { maxLength: 6, minLength: 6, pattern: "[0-9]{6}" },
          },
        });
        break;
      }
      // Turn 2: pincode submitted → ask how to deliver via an options UI block.
      case 1: {
        emit({ type: "status", label: "Typing…" });
        await delay(700, signal);
        if (signal.aborted) return;
        emit({ type: "text", content: "Great — and how would you like it delivered?" });
        emit({
          type: "ui",
          block: {
            kind: "options",
            label: "Delivery method",
            hint: "[Standard]{.muted} is free; express costs extra.",
            // Pre-selected: the card also shows a Confirm button that sends it as is.
            defaultValue: "standard",
            options: [
              { label: "Standard · 3–5 days", value: "standard" },
              { label: "Express · 1–2 days", value: "express" },
            ],
          },
        });
        break;
      }
      // Turn 3: delivery method chosen → multi-select options block (distinct from turn 2's
      // single-select, so both selection modes are reachable in the same script).
      case 2: {
        emit({ type: "status", label: "Checking your order items…" });
        await delay(600, signal);
        if (signal.aborted) return;
        emit({ type: "text", content: "Which of these items need a replacement, not just a repair?" });
        emit({
          type: "ui",
          block: {
            kind: "options",
            label: "Affected items",
            multiple: true,
            options: [
              { label: "Compressor unit", value: "compressor" },
              { label: "Door seal", value: "door_seal" },
              { label: "Control panel", value: "control_panel" },
            ],
          },
        });
        break;
      }
      // Turn 4: number input.
      case 3: {
        emit({ type: "status", label: "Typing…" });
        await delay(500, signal);
        if (signal.aborted) return;
        emit({ type: "text", content: "How many units are affected?" });
        emit({
          type: "ui",
          block: { kind: "text_input", label: "Unit count", placeholder: "e.g. 2", inputType: "number", validations: { min: 1, max: 50, step: 1 } },
        });
        break;
      }
      // Turn 5: date input.
      case 4: {
        emit({ type: "status", label: "Typing…" });
        await delay(500, signal);
        if (signal.aborted) return;
        emit({ type: "text", content: "What's your preferred visit date?" });
        emit({
          type: "ui",
          block: { kind: "text_input", label: "Preferred date", inputType: "date" },
        });
        break;
      }
      // Turn 6: multiline ("large text") input.
      case 5: {
        emit({ type: "status", label: "Typing…" });
        await delay(500, signal);
        if (signal.aborted) return;
        emit({ type: "text", content: "Anything else we should know before the visit?" });
        emit({
          type: "ui",
          block: {
            kind: "text_input",
            label: "Additional details",
            placeholder: "Describe the issue in your own words…",
            inputType: "multiline",
          },
        });
        break;
      }
      // Turn 7: attachment request — photo.
      case 6: {
        emit({ type: "status", label: "Typing…" });
        await delay(500, signal);
        if (signal.aborted) return;
        emit({ type: "text", content: "Could you attach a photo of the issue?" });
        emit({
          type: "ui",
          block: { kind: "attachment_request", label: "Photo of the issue", accept: "image", multiple: true, validations: { max: 3, maxSizeMB: 5 } },
        });
        break;
      }
      // Turn 8: attachment request — PDF.
      case 7: {
        emit({ type: "status", label: "Typing…" });
        await delay(500, signal);
        if (signal.aborted) return;
        emit({ type: "text", content: "And your original invoice, if you still have it?" });
        emit({
          type: "ui",
          block: { kind: "attachment_request", label: "Invoice (PDF)", accept: "pdf", validations: { max: 1, maxSizeMB: 10 } },
        });
        break;
      }
      // Turn 9: attachment request — any file, multiple, an explicit-extension example.
      case 8: {
        emit({ type: "status", label: "Typing…" });
        await delay(500, signal);
        if (signal.aborted) return;
        emit({ type: "text", content: "Anything else worth attaching — warranty card, screenshots, etc.?" });
        emit({
          type: "ui",
          block: {
            kind: "attachment_request",
            label: "Other supporting files",
            accept: [".pdf", ".docx", ".zip", ".jpg", ".png"],
            multiple: true,
            validations: { max: 5, maxSizeMB: 15 },
          },
        });
        break;
      }
      // Turn 10: email input.
      case 9: {
        emit({ type: "status", label: "Typing…" });
        await delay(500, signal);
        if (signal.aborted) return;
        emit({ type: "text", content: "What's the best email to send updates to?" });
        emit({
          type: "ui",
          block: { kind: "text_input", label: "Email", placeholder: "you@example.com", inputType: "email" },
        });
        break;
      }
      // Turn 11: tel input, with a pattern restricting it to a plausible phone-number shape.
      case 10: {
        emit({ type: "status", label: "Typing…" });
        await delay(500, signal);
        if (signal.aborted) return;
        emit({ type: "text", content: "And a phone number, in case we need to reach you?" });
        emit({
          type: "ui",
          block: {
            kind: "text_input",
            label: "Phone number",
            placeholder: "+91 98765 43210",
            inputType: "tel",
            validations: { pattern: "[0-9+ -]{7,15}" },
          },
        });
        break;
      }
      // Turn 12: url input.
      case 11: {
        emit({ type: "status", label: "Typing…" });
        await delay(500, signal);
        if (signal.aborted) return;
        emit({ type: "text", content: "If you found this issue in a review or forum post, mind sharing the link?" });
        emit({
          type: "ui",
          block: { kind: "text_input", label: "Reference link (optional)", placeholder: "https://…", inputType: "url" },
        });
        break;
      }
      // Turn 13: month input.
      case 12: {
        emit({ type: "status", label: "Typing…" });
        await delay(500, signal);
        if (signal.aborted) return;
        emit({ type: "text", content: "Roughly which month was this purchased, for warranty purposes?" });
        emit({
          type: "ui",
          block: { kind: "text_input", label: "Purchase month", inputType: "month" },
        });
        break;
      }
      // Turn 14: range input — min/max/step all set explicitly.
      case 13: {
        emit({ type: "status", label: "Typing…" });
        await delay(500, signal);
        if (signal.aborted) return;
        emit({ type: "text", content: "On a scale of 1–10, how urgent is this for you?" });
        emit({
          type: "ui",
          block: { kind: "text_input", label: "Urgency", inputType: "range", validations: { min: 1, max: 10, step: 1 } },
        });
        break;
      }
      // Turn 15: time input, with a min/max restricting it to business hours.
      case 14: {
        emit({ type: "status", label: "Typing…" });
        await delay(500, signal);
        if (signal.aborted) return;
        emit({ type: "text", content: "Last one — what time works best for a visit?" });
        emit({
          type: "ui",
          block: { kind: "text_input", label: "Preferred time", inputType: "time", validations: { min: "09:00", max: "18:00" } },
        });
        break;
      }
      // Turn 16: mobile input — a dedicated 10-digit-starting-6-9 shape, distinct from the split
      // tel field above (this is deliberately the "just one WhatsApp-reachable number" case).
      case 15: {
        emit({ type: "status", label: "Typing…" });
        await delay(500, signal);
        if (signal.aborted) return;
        emit({ type: "text", content: "Last thing — what's a mobile number we can WhatsApp updates to?" });
        emit({
          type: "ui",
          block: { kind: "text_input", label: "Mobile number", placeholder: "98765 43210", inputType: "mobile" },
        });
        break;
      }
      // Turn 17: week input.
      case 16: {
        emit({ type: "status", label: "Typing…" });
        await delay(500, signal);
        if (signal.aborted) return;
        emit({ type: "text", content: "And which week should we schedule the technician's visit for?" });
        emit({
          type: "ui",
          block: { kind: "text_input", label: "Visit week", inputType: "week" },
        });
        break;
      }
      // Turn 18: tool-call-flavored status, then a download_artifact offering a generated report.
      case 17: {
        emit({ type: "tool_call", toolCallId: `mock-${request.turnId}`, name: "generateServiceReport", input: {} });
        await delay(700, signal);
        if (signal.aborted) return;
        emit({ type: "tool_result", toolCallId: `mock-${request.turnId}`, output: { ok: true } });
        emit({ type: "text", content: "Here's your service report — everything we discussed, in one file." });
        emit({
          type: "ui",
          block: {
            kind: "download_artifact",
            filename: "service-report.pdf",
            mimeType: "application/pdf",
            size: 284_672,
            url: "data:text/plain,Mock%20service%20report",
          },
        });
        break;
      }
      // Turn 19: a location request (the browser's own geolocation prompt, typed-address fallback).
      case 18: {
        emit({ type: "status", label: "Typing…" });
        await delay(500, signal);
        if (signal.aborted) return;
        emit({ type: "text", content: "Where should the technician come?" });
        emit({ type: "ui", block: { kind: "location_request", label: "Share the visit location", required: false } });
        break;
      }
      // Turn 20: a form, i.e. several questions with one Submit (an optional one, so Skip shows).
      case 19: {
        emit({ type: "status", label: "Typing…" });
        await delay(500, signal);
        if (signal.aborted) return;
        emit({ type: "text", content: "Please fill in these contact details." });
        emit({
          type: "ui",
          block: {
            kind: "form",
            label: "Contact details",
            required: false,
            fields: [
              { key: "email", kind: "text_input", label: "Email", inputType: "email" },
              { key: "visit", kind: "text_input", label: "Visit date", inputType: "date" },
              { key: "notes", kind: "text_input", label: "Notes", inputType: "multiline", required: false, validations: { maxLength: 200 } },
              { key: "plan", kind: "options", label: "Plan", options: [{ label: "Basic", value: "basic" }, { label: "Pro", value: "pro" }] },
              { key: "extras", kind: "options", label: "Extras", multiple: true, required: false, options: [{ label: "Express", value: "express" }, { label: "Weekend", value: "weekend" }] },
            ],
          },
        });
        break;
      }
      // Turn 21: single pick as a dropdown (always has its own Submit, so the pick can be checked).
      case 20: {
        emit({ type: "status", label: "Typing…" });
        await delay(500, signal);
        if (signal.aborted) return;
        emit({ type: "text", content: "Which city is the visit in?" });
        emit({
          type: "ui",
          block: {
            kind: "options",
            label: "City (dropdown)",
            display: "select",
            options: [
              { label: "Bengaluru", value: "blr" },
              { label: "Mumbai", value: "bom" },
              { label: "Delhi", value: "del" },
              { label: "Chennai", value: "maa" },
            ],
          },
        });
        break;
      }
      // Turn 22: single pick as a type-to-filter combobox, with a pre-selected default.
      case 21: {
        emit({ type: "status", label: "Typing…" });
        await delay(500, signal);
        if (signal.aborted) return;
        emit({ type: "text", content: "And which country?" });
        emit({
          type: "ui",
          block: {
            kind: "options",
            label: "Country (searchable)",
            display: "select",
            searchable: true,
            defaultValue: "in",
            options: [
              { label: "India", value: "in" },
              { label: "Indonesia", value: "id" },
              { label: "Ireland", value: "ie" },
              { label: "Italy", value: "it" },
              { label: "Japan", value: "jp" },
              { label: "Singapore", value: "sg" },
            ],
          },
        });
        break;
      }
      // Turn 23: several picks in a searchable dropdown (removable pills), with a min and a max.
      case 22: {
        emit({ type: "status", label: "Typing…" });
        await delay(500, signal);
        if (signal.aborted) return;
        emit({ type: "text", content: "Which languages can the technician speak? Pick two or three." });
        emit({
          type: "ui",
          block: {
            kind: "options",
            label: "Languages (searchable, multiple)",
            display: "select",
            searchable: true,
            multiple: true,
            validations: { min: 2, max: 3 },
            options: [
              { label: "English", value: "en" },
              { label: "Hindi", value: "hi" },
              { label: "Kannada", value: "kn" },
              { label: "Tamil", value: "ta" },
              { label: "Telugu", value: "te" },
            ],
          },
        });
        break;
      }
      // Turn 24: tap-to-answer list with a muted description under each option.
      case 23: {
        emit({ type: "status", label: "Typing…" });
        await delay(500, signal);
        if (signal.aborted) return;
        emit({ type: "text", content: "How should we contact you about the visit?" });
        emit({
          type: "ui",
          block: {
            kind: "options",
            label: "Contact method (list with descriptions)",
            options: [
              { label: "WhatsApp", value: "whatsapp", description: "Fastest, replies within minutes" },
              { label: "Phone call", value: "call", description: "Between 9 am and 6 pm" },
              { label: "Email", value: "email", description: "Within one working day" },
            ],
          },
        });
        break;
      }
      // Turn 25: an optional text question with a pre-filled default (shows Skip).
      case 24: {
        emit({ type: "status", label: "Typing…" });
        await delay(500, signal);
        if (signal.aborted) return;
        emit({ type: "text", content: "Is there a name we should ask for on arrival?" });
        emit({
          type: "ui",
          block: { kind: "text_input", label: "Name on the door (optional)", required: false, defaultValue: "Reception", validations: { maxLength: 30 } },
        });
        break;
      }
      // Turn 26: photos that the widget joins into one picture before sending.
      case 25: {
        emit({ type: "status", label: "Typing…" });
        await delay(500, signal);
        if (signal.aborted) return;
        emit({ type: "text", content: "Add up to four photos. We will join them into one picture." });
        emit({
          type: "ui",
          block: {
            kind: "attachment_request",
            label: "Photos to join",
            accept: "image",
            multiple: true,
            validations: { max: 4, maxSizeMB: 10 },
            combine: { maxFiles: 4, format: "webp", direction: "vertical", gap: 8, numbered: true },
          },
        });
        break;
      }
      // Turn 27: the two looks of a link (button and plain text link), in one reply.
      case 26: {
        emit({ type: "status", label: "Typing…" });
        await delay(500, signal);
        if (signal.aborted) return;
        emit({ type: "text", content: "Some links that might help." });
        emit({ type: "ui", block: { kind: "link_button", label: "Open the help centre", url: "https://example.com/help", display: "button" } });
        emit({ type: "ui", block: { kind: "link_button", label: "Read the warranty terms", url: "https://example.com/warranty", display: "text", newTab: true } });
        // Media demo: a picture, a video file and an embedded player (it loads only after a tap).
        emit({ type: "text", content: "And a few pictures and a video." });
        emit({ type: "ui", block: { kind: "media", type: "image", url: "https://picsum.photos/seed/sentix/600/400", caption: "A sample picture" } });
        emit({ type: "ui", block: { kind: "media", type: "video", url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", caption: "A sample video (tap to play)" } });
        break;
      }
      // Turn 28+: everything above answered (or any further message) → final confirmation, no
      // further UI block — a plain conversational close.
      default: {
        emit({ type: "status", label: "Confirming…" });
        await delay(600, signal);
        if (signal.aborted) return;
        emit({
          type: "text",
          content: "All set — your service request is on its way. Anything else I can help with?",
        });
        break;
      }
    }

    emit({ type: "done", turnId: request.turnId });
  }
}
