import type { ChatError } from "@sentix-ai/protocol";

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
  | "slider";

/**
 * The constraints a `"asked"`-stage `FormEvent` carries — everything a custom validator would
 * need to check a value *before* the user submits it, without having to reverse-engineer them
 * from the rendered DOM. All optional because most fields only apply to some `type`s (e.g.
 * `options` is only present for `"select"`/`"multi-select"`) — see `TextInputBlock`/
 * `OptionsBlock` on `@sentix-ai/protocol` for which combination applies to which `type`.
 */
export interface FormFieldConstraints {
  min?: number | string;
  max?: number | string;
  step?: number;
  maxLength?: number;
  minLength?: number;
  pattern?: string;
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
   * - `"answered"` — fires once the user actually submits a value, same as the original
   *   `FormEvent`/`OptionsEvent` behavior.
   *
   * `type` collapses every `TextInputBlock.inputType` onto one of `FormAnswerType`'s twelve
   * values (`"multiline"`/text-or-undefined → `"text"`; `"tel"`/`"mobile"` → `"phone"`; `"range"`
   * → `"slider"`) and every `OptionsBlock` onto `"select"`/`"multi-select"` per its own
   * `multiple` flag — identically for both stages. `query` is the block's own `label`, i.e. the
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
      };
  ToolEvent: { toolCallId: string; name: string };
  ToolResultEvent: { toolCallId: string; output: unknown };
  AuthenticationEvent: { isAuth: boolean };
  RatingEvent: { score: 1 | 2 | 3 | 4 | 5; feedback?: string };
  ErrorEvent: ChatError;
}

export type WidgetEventName = keyof WidgetEventMap;
