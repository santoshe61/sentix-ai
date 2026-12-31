/**
 * The one-time, at-init connectivity + config-sync handshake a widget performs against the
 * Mounted adapter's `GET /handshake` route before starting the chat flow proper — distinct from
 * `version.ts`'s "no separate handshake" statement, which is specifically about *protocol-version
 * negotiation* before every `/chat` request (still true, unchanged: each turn still declares its
 * own version inline). This module is the **single** shared source of truth for the wire format,
 * imported by both `apps/api` (encodes) and `apps/ui` (decodes), so the two sides can never
 * independently drift on the byte layout the way two hand-copied config values could.
 *
 * The server-authoritative limits/flags a widget needs to mirror for UX — starting with
 * `maxUserInputTokens` — so they're defined once, on the backend, instead of being duplicated
 * as a separate widget config field that could silently go stale.
 */
export interface HandshakeInfo {
  /** The `sentix-ai` package version the server runs (`major.minor.patch`; a prerelease tag is
   *  dropped on the wire). The widget compares it with its own build version and prints a console
   *  warning when they differ. It travels in the frozen prefix of the payload (see
   *  `VERSION_PREFIX_BYTES`), so it stays readable even if the rest of the layout changes. */
  version: string;
  /** `GuardrailsConfig.executionLimits.maxUserInputTokens`, defaulted if unset — the composer's
   *  live token counter/limit is driven by this, not a widget config field. */
  maxUserInputTokens: number;
  /** `GuardrailsConfig.executionLimits.maxResponseTokens`, defaulted if unset. Informational —
   *  lets a widget explain "responses may be capped" if it chooses to. */
  maxResponseTokens: number;
  /** `GatewayConfig.timeouts.turnBudgetMs`, defaulted if unset. Informational — a widget could
   *  use this to decide when to show a "this is taking a while" indicator. */
  turnBudgetMs: number;
  /** `GatewayConfig.maxAttachmentRequestBytes`, defaulted if unset. */
  maxAttachmentRequestBytes: number;
  /** Whether `SentixServerConfig.processAttachment` is configured — a widget could hide its
   *  attachment affordance entirely when this is `false` rather than offering one that always
   *  fails server-side. */
  attachmentsEnabled: boolean;
  /** Whether any content-moderation category is active. Informational only. */
  moderationEnabled: boolean;
  /** Whether `GuardrailsConfig.topicScope` is set. Informational only. */
  topicScopeConfigured: boolean;
  /** Whether `SentixServerConfig.storageAdaptor` is configured — server-held history mode. */
  serverHeldHistory: boolean;
}

/** Bumped only when the byte layout changes; a mismatch on decode means "talking to an
 *  incompatible handshake version," handled by falling back to built-in defaults (see
 *  `apps/ui`'s handshake client), never by guessing at a different layout. The first
 *  `VERSION_PREFIX_BYTES` bytes (schema byte + the server version) are a FROZEN contract that
 *  never changes between schema versions: the widget's standalone `version-check.ts` reads only
 *  those, so it can still warn about a version mismatch when everything after them is unreadable. */
const SCHEMA_VERSION = 2;

/** Layout of the frozen prefix: byte 0 the schema version, bytes 1-2 / 3-4 / 5-6 the server's
 *  major / minor / patch as little-endian uint16. */
export const VERSION_PREFIX_BYTES = 7;

/** Every byte is XOR'd with this constant before being sent, and un-XOR'd on decode — makes the
 *  wire bytes look like noise to a generic tool/casual observer instead of recognizable numbers,
 *  per the "hard, not simple JSON" ask. This is obfuscation, not a security boundary: the
 *  widget's own public JS bundle contains this exact constant and the decode logic, so anyone
 *  reading the published widget can always reverse it. Never treat this as hiding anything from
 *  a determined reader of the widget's own source. */
const MASK = 0xa5;

const PAYLOAD_BYTES = 24;

const FLAG_ATTACHMENTS_ENABLED = 1 << 0;
const FLAG_MODERATION_ENABLED = 1 << 1;
const FLAG_TOPIC_SCOPE_CONFIGURED = 1 << 2;
const FLAG_SERVER_HELD_HISTORY = 1 << 3;

/**
 * Splits a `major.minor.patch` string into three numbers for the wire. A prerelease or build tag
 * (`0.3.0-beta.1`) is ignored; anything that is not a version becomes `0.0.0`, and each part is
 * clamped to the uint16 range so a strange version string can never make encoding throw.
 */
function parseVersion(version: string): [number, number, number] {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(version);
  if (!match) return [0, 0, 0];
  const clamp = (part: string): number => Math.min(Number(part), 0xffff);
  return [clamp(match[1]), clamp(match[2]), clamp(match[3])];
}

/** Encodes `info` into the masked binary wire format — the response body
 *  `hosting/mounted-adapter.ts`'s `GET /handshake` route sends as
 *  `Content-Type: application/octet-stream`. */
export function encodeHandshake(info: HandshakeInfo): Uint8Array {
  const buffer = new ArrayBuffer(PAYLOAD_BYTES);
  const view = new DataView(buffer);

  // Bytes 0-6: the frozen prefix (schema + server version). Never move these.
  view.setUint8(0, SCHEMA_VERSION);
  const [major, minor, patch] = parseVersion(info.version);
  view.setUint16(1, major, true);
  view.setUint16(3, minor, true);
  view.setUint16(5, patch, true);

  let flags = 0;
  if (info.attachmentsEnabled) flags |= FLAG_ATTACHMENTS_ENABLED;
  if (info.moderationEnabled) flags |= FLAG_MODERATION_ENABLED;
  if (info.topicScopeConfigured) flags |= FLAG_TOPIC_SCOPE_CONFIGURED;
  if (info.serverHeldHistory) flags |= FLAG_SERVER_HELD_HISTORY;
  view.setUint8(7, flags);

  view.setUint32(8, info.maxUserInputTokens, true);
  view.setUint32(12, info.maxResponseTokens, true);
  view.setUint32(16, info.turnBudgetMs, true);
  view.setUint32(20, info.maxAttachmentRequestBytes, true);

  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < bytes.length; i++) bytes[i] ^= MASK;
  return bytes;
}

/** Decodes a `GET /handshake` response body back into a `HandshakeInfo`. Throws on anything it
 *  doesn't recognize (wrong length, unknown schema version) rather than guessing — the caller
 *  (`apps/ui`'s handshake client) treats a throw exactly like a network failure: fail open, fall
 *  back to a conservative built-in default, never block the widget from working. */
export function decodeHandshake(bytes: ArrayBuffer | Uint8Array): HandshakeInfo {
  const raw = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (raw.length !== PAYLOAD_BYTES) {
    throw new Error(`decodeHandshake: expected ${PAYLOAD_BYTES} bytes, got ${raw.length}`);
  }

  const unmasked = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) unmasked[i] = raw[i] ^ MASK;
  const view = new DataView(unmasked.buffer, unmasked.byteOffset, unmasked.byteLength);

  const schema = view.getUint8(0);
  if (schema !== SCHEMA_VERSION) {
    throw new Error(`decodeHandshake: unsupported schema version ${schema}`);
  }

  const flags = view.getUint8(7);

  return {
    version: `${view.getUint16(1, true)}.${view.getUint16(3, true)}.${view.getUint16(5, true)}`,
    maxUserInputTokens: view.getUint32(8, true),
    maxResponseTokens: view.getUint32(12, true),
    turnBudgetMs: view.getUint32(16, true),
    maxAttachmentRequestBytes: view.getUint32(20, true),
    attachmentsEnabled: (flags & FLAG_ATTACHMENTS_ENABLED) !== 0,
    moderationEnabled: (flags & FLAG_MODERATION_ENABLED) !== 0,
    topicScopeConfigured: (flags & FLAG_TOPIC_SCOPE_CONFIGURED) !== 0,
    serverHeldHistory: (flags & FLAG_SERVER_HELD_HISTORY) !== 0,
  };
}
