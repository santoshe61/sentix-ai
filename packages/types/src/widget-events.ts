import type { ChatError, FormAnswer, LocationAnswer, Validations } from "@sentix-ai/protocol";

/**
 * Payloads of the signals this library defines (`sentix.*`) plus, through declaration merging,
 * your own. To type a signal of your application, augment this interface:
 *
 * ```ts
 * declare module "@sentix-ai/types" {
 *   interface SignalMap { "cart.updated": { items: number } }
 * }
 * ```
 *
 * `widget.onSignal("cart.updated", (signal) => ...)` then types `signal.payload` as `{ items: number }`.
 * A plain `widget.on("SignalEvent", ...)` listener sees every signal, so its `payload` is a union
 * you narrow yourself (or validate: it is untrusted input). A name that is not in the map is still
 * delivered, typed `unknown`.
 */
export interface SignalMap {
  /** The conversation language changed. `locale` is a short BCP-47-style tag. */
  "sentix.locale": { locale: string };
  /** The authentication state changed. From a server it only ever means signed out (`isAuth: false`). */
  "sentix.auth": { isAuth: boolean };
}

/** One notification, with `payload` typed by `name` for every name in `SignalMap`. */
export type SignalEventPayload = {
  [K in keyof SignalMap]: { name: K; payload: SignalMap[K]; origin: "server" | "widget"; preventDefault(): void; readonly defaultPrevented: boolean };
}[keyof SignalMap] | {
  /** Any other name: yours. */
  name: string;
  payload: unknown;
  origin: "server" | "widget";
  /** Skips the built-in handling (if the name is a listed built-in). */
  preventDefault(): void;
  readonly defaultPrevented: boolean;
};

/** Which kind of question a `ui` block represents, collapsed from the wire-level block shape —
 *  see `FormEvent`'s doc comment for the exact collapsing rules. Shared between `FormEvent`'s
 *  `"asked"` and `"answered"` stages so both always agree on what kind of question this was. */
export type FormAnswerType =
  | "select"
  | "multi-select"
  | "text"
  | "number"
  | "email"
  | "phone"
  | "url"
  | "date"
  | "time"
  | "month"
  | "week"
  | "slider"
  | "file"
  | "location"
  | "form";

/**
 * The constraints a `"asked"`-stage `FormEvent` carries — everything a custom validator would
 * need to check a value *before* the user submits it, without having to reverse-engineer them
 * from the rendered DOM. It is the block's own `Validations` (the same keys a flow or tool wrote,
 * with the input type's built-in defaults filled in) plus `required` and, for a choice, the
 * offered `options`. All optional because most fields only apply to some `type`s — see
 * `TextInputBlock`/`OptionsBlock`/`AttachmentRequestBlock` on `@sentix-ai/protocol` for which
 * combination applies to which `type`.
 */
export interface FormFieldConstraints extends Validations {
  /** Whether an answer is needed before Submit is enabled. */
  required?: boolean;
  /** `"select"`/`"multi-select"` only — the exact choices the user can pick from. */
  options?: Array<{ label: string; value: string }>;
}

/** Widget-facing event names/payloads — distinct from the wire-level ChatEvent union in
 *  @sentix-ai/protocol, this is what a host page's `on()` listener actually receives. */
export interface WidgetEventMap {
  /** Fires for *every* plain-text message in the conversation, either direction — `source`
   *  tells a listener which. `"user"`: the end user's own message, at the moment it's actually
   *  sent (composer submit, an answered `ui` block's display text, or `sendMessage`) — a
   *  `sendMessage(msg, null)` system notice does not count, it was never a conversation message.
   *  `"agent"`: a streamed `text` event from the backend. One event name for both, not two,
   *  since most listeners (transcript logging, analytics) want the full exchange regardless of
   *  who said it; `source` is there for the listeners that do care. */
  TextEvent: { content: string; source: "user" | "agent" };
  /**
   * Everything about an agent-posed `text_input`/`options` `ui` block — both what's asked and
   * what's answered — collapsed into one event name (previously two separate events, `FormEvent`
   * for `text_input` and `OptionsEvent` for `options`; merged since a listener almost always
   * wants "what's happening with this question" regardless of which widget shape asked it).
   * `stage` splits the one event into its two moments:
   * - `"asked"` — fires the instant the block is rendered, *before* the user has done anything.
   *   Exists specifically so a host page can register its own client-side validation against
   *   `constraints` ahead of the user submitting anything, rather than only finding out what was
   *   asked after the fact.
   * - `"answered"` — fires once the user submits a value (Submit is only enabled once it passes
   *   the block's rules), BEFORE the widget does anything with it: before it locks the card,
   *   before an upload is compressed or merged, before anything is sent. The payload is the raw
   *   answer and it is mutable. A listener (it may be `async`; the widget waits for each in
   *   registration order) can replace `value`, or `files` for an upload (to compress or join
   *   pictures its own way), and everything after works on the changed values. A change that no
   *   longer passes the block's rules is dropped and the user's own answer is sent instead, and
   *   the server checks the answer again whatever a listener did. A listener that throws is
   *   logged and skipped.
   *
   * `type` collapses every `TextInputBlock.inputType` onto one of `FormAnswerType`'s values
   * (`"multiline"`/text-or-undefined → `"text"`; `"tel"`/`"mobile"` → `"phone"`; `"range"`
   * → `"slider"`), every `OptionsBlock` onto `"select"`/`"multi-select"` per its own
   * `multiple` flag, a `location_request` block onto `"location"` and a `form` block onto
   * `"form"` — identically for both stages. `query` is the block's own `label`, i.e. the
   * actual question the agent asked (`"What's your preferred visit date?"`, not `"Preferred
   * date"`'s field name) — also identical for both stages, so a listener can correlate an
   * `"asked"` and its later `"answered"` by `query` (plus arrival order) without a shared id.
   */
  FormEvent:
    | { stage: "asked"; type: FormAnswerType; query: string; constraints?: FormFieldConstraints }
    | {
        stage: "answered";
        type: FormAnswerType;
        query: string;
        /** A real `number` for `"number"`/`"slider"` answers; `string[]` only for
         *  `"multi-select"`; a plain string for every other `type` — including date/month/week/
         *  time, deliberately kept as their native ISO string rather than converted to a JS
         *  `Date` (see the widget's own coercion comment on why: timezone ambiguity). */
        value: string | number | string[];
        /** `"file"` answers only: the picked `File`s exactly as the user chose them (`value` is
         *  their names). Replace the array to send other files, for example ones compressed by
         *  your own code. The widget still applies its own compression and `combine` on top. */
        files?: File[];
        /** `"location"` answers only: the place the user shared, exactly as the browser gave it
         *  (`value` is a short readable note such as "Shared location", never the coordinates).
         *  Replace it to send another place, for example one snapped to a service area. Absent
         *  when the user skipped an optional question or typed an address instead. A replacement
         *  that is not a valid place is dropped. Personal data: handle it as such. */
        location?: LocationAnswer;
        /** `"form"` answers only: every field's answer by its `key` (`value` is a short readable
         *  note, never the answers). Replace it to send other answers; a replacement that breaks
         *  the form's rules is dropped. Absent when the user skipped an optional form. Personal
         *  data: handle it as such. */
        form?: FormAnswer;
      };
  /**
   * Fires when the visitor clicks a link the bot shows (a `link_button` block, as a button or as
   * a text link), **before** the browser follows it. Lets a host page handle the navigation itself:
   * a single-page app can route to the path through its own router instead of a full page load
   * that would destroy the running widget. Call `preventDefault()` to stop the widget from
   * following the link; otherwise nothing changes.
   *
   * The listener runs **synchronously** (not awaited): a browser follows a link in the same tick,
   * so it cannot wait. A listener that throws is logged and the link is followed as normal.
   *
   * Not fired when the visitor already asked the browser for something else (a click with
   * Ctrl, Cmd, Shift or Alt held, or a non-primary button, for example "open in new tab"): the
   * browser's own handling is respected. `url` has already passed the widget's safety check
   * (an `https:` URL or a same-origin path); a link the widget refuses is never rendered as a
   * link and fires nothing.
   */
  LinkEvent: {
    /** The safe URL the link points to: absolute `https:` or a same-origin path such as `/login`. */
    url: string;
    /** The visible text of the link. */
    label: string;
    /** Whether the link was set to open in a new tab (`link_button.newTab`, default `true`). */
    newTab: boolean;
    /** How it is drawn: a filled button or an inline text link. */
    display: "button" | "text";
    /** Stops the widget from following the link. The host then handles the navigation. */
    preventDefault(): void;
    /** `true` once any listener has called `preventDefault()`. */
    readonly defaultPrevented: boolean;
  };
  ToolEvent: { toolCallId: string; name: string };
  ToolResultEvent: { toolCallId: string; output: unknown };
  /**
   * One generic notification channel between the backend (or the widget itself) and the host page.
   * It replaces the former `AuthenticationEvent`: an authentication change is now the built-in
   * signal `sentix.auth`.
   *
   * - `origin: "server"`: the backend sent it (a flow's `ActionResult.signals`, a tool's `signals`,
   *   or the server noticing that the token it was sent is no longer valid).
   * - `origin: "widget"`: the widget raised it itself (for example `setAuth()` fires
   *   `sentix.auth`), so a host listens in one place for changes from either side.
   *
   * Names starting with `sentix.` are built-ins; any other name belongs to your application. The
   * widget applies a built-in itself **only** if you list its name in `features.signals.builtIn`,
   * and only after the listeners ran: call `preventDefault()` to skip the built-in. Listeners run
   * synchronously and a listener that throws is logged and skipped.
   *
   * Treat `payload` as untrusted input from your own backend: validate it before using it.
   * Add your own names to `SignalMap` and listen with `widget.onSignal(name, ...)` to get a typed `payload`.
   */
  SignalEvent: SignalEventPayload;
  RatingEvent: { score: 1 | 2 | 3 | 4 | 5; feedback?: string };
  ErrorEvent: ChatError;
}

export type WidgetEventName = keyof WidgetEventMap;
