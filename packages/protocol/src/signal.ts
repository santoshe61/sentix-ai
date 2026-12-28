/**
 * Signals: one generic, one-way notification from the backend to the host page.
 *
 * A server often needs to tell the page something that is not a conversation message: the user
 * picked a language, their session is no longer valid, a login finished, a cart changed. Instead
 * of one protocol event per purpose, a `SignalEvent` (see `envelope.ts`) carries a `name` and an
 * optional JSON `payload` whose meaning the application defines.
 *
 * Names that start with `sentix.` are **built-ins** reserved by the library; the widget can
 * apply them itself when the host opts in (`features.signals.builtIn`). Every other name belongs
 * to the host application and is only ever delivered to the host's own listeners.
 */

/** Prefix reserved for names the library defines. Host applications must not use it. */
export const BUILTIN_SIGNAL_PREFIX = "sentix.";

/** Built-in: the conversation language changed. Payload: `{ locale: string }` (BCP-47 style). */
export const SIGNAL_LOCALE = "sentix.locale";

/** Built-in: the authentication state changed. Payload: `{ isAuth: boolean }`. From a server it can
 *  only mean "signed out" (`isAuth: false`): only the host page holds a token. */
export const SIGNAL_AUTH = "sentix.auth";

/** Names the widget knows how to apply itself, in the order they are documented. */
export const BUILTIN_SIGNAL_NAMES = [SIGNAL_LOCALE, SIGNAL_AUTH] as const;

/** A name: starts with a letter, then letters, digits and `. _ : -`, at most 64 characters. */
export const SIGNAL_NAME_PATTERN = /^[a-z][a-z0-9._:-]{0,63}$/i;

/** Largest serialised payload accepted, in bytes (UTF-8 JSON). Keeps a signal a notification, not a data channel. */
export const MAX_SIGNAL_PAYLOAD_BYTES = 4096;

/** Deepest nesting of objects and arrays accepted in a payload (the payload itself is depth 1). */
export const MAX_SIGNAL_PAYLOAD_DEPTH = 5;

/**
 * Whether `name` is one of the library's reserved built-in signal names.
 *
 * @param name A signal name.
 * @returns `true` for any name starting with `sentix.` (reserved, even if this version does not
 *   define it yet).
 */
export function isBuiltinSignalName(name: string): boolean {
  return name.startsWith(BUILTIN_SIGNAL_PREFIX);
}

/**
 * Checks that a value is plain JSON data: `null`, booleans, finite numbers, strings, arrays and
 * plain objects, nested at most `maxDepth` levels, with no `undefined`, functions, symbols,
 * bigints, class instances or cycles (a cycle always exceeds the depth limit).
 *
 * @param value The value to check.
 * @param depth Nesting level of `value` (the payload itself is 1).
 * @param maxDepth Deepest level allowed.
 * @returns `true` when the value is acceptable.
 */
function isPlainJson(value: unknown, depth: number, maxDepth: number): boolean {
  if (value === null || typeof value === "boolean" || typeof value === "string") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value !== "object") return false; // undefined, function, symbol, bigint
  if (depth > maxDepth) return false;
  if (Array.isArray(value)) return value.every((item) => isPlainJson(item, depth + 1, maxDepth));
  const prototype = Object.getPrototypeOf(value);
  // Only plain objects: a Date, Map or class instance would not survive JSON as the author expects.
  if (prototype !== Object.prototype && prototype !== null) return false;
  return Object.values(value as Record<string, unknown>).every((item) => isPlainJson(item, depth + 1, maxDepth));
}

/**
 * Validates a signal before the server sends it (and before the widget trusts one it received).
 *
 * @param name The signal name.
 * @param payload The optional payload.
 * @returns `null` when valid, otherwise a short reason: the name is malformed, the payload is not
 *   plain JSON (or too deep), or it serialises to more than `MAX_SIGNAL_PAYLOAD_BYTES`.
 */
export function signalProblem(name: unknown, payload: unknown): string | null {
  if (typeof name !== "string" || !SIGNAL_NAME_PATTERN.test(name)) return "invalid signal name";
  if (payload === undefined) return null;
  if (!isPlainJson(payload, 1, MAX_SIGNAL_PAYLOAD_DEPTH)) return "signal payload must be plain JSON, nested at most 5 levels";
  const bytes = new TextEncoder().encode(JSON.stringify(payload)).length;
  if (bytes > MAX_SIGNAL_PAYLOAD_BYTES) return `signal payload is ${bytes} bytes, over the ${MAX_SIGNAL_PAYLOAD_BYTES} byte limit`;
  return null;
}

/**
 * Whether a locale string is acceptable for the built-in `sentix.locale` signal: a short
 * BCP-47-style tag such as `en`, `hi`, `en-IN`, `zh-Hant-TW`.
 *
 * @param value The candidate locale.
 * @returns `true` for 2 to 35 characters of letters, digits and hyphens, starting with a letter.
 */
export function isLocaleTag(value: unknown): value is string {
  return typeof value === "string" && /^[a-z][a-z0-9-]{1,34}$/i.test(value);
}
