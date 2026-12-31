/**
 * The widget/backend version check. It runs FIRST, before any other widget code, and depends on
 * nothing else in the widget (no imports at all), on purpose.
 *
 * Why it is isolated: the whole point is to tell a consumer "your widget and your backend are on
 * different versions" in exactly the situation where a mismatch is most likely to have broken
 * something. If the check lived inside the widget's normal startup, a breaking change in that
 * startup would crash the widget before the warning could be printed, and the consumer would see
 * only an error with no hint that an upgrade is the cause. So `index.ts` calls
 * `checkVersionFirst(options)` as the argument of `super(...)`, which JavaScript evaluates before
 * the widget's constructor runs. The `fetch` it starts is already in flight by then, so the warning
 * is still printed after the widget (if it does) throws.
 *
 * It relies on two contracts that must never change between versions (they are also stated in
 * `CLAUDE.md`):
 *  1. the `connection.apiUrl` constructor option, and
 *  2. the first {@link VERSION_PREFIX_BYTES} bytes of `GET {apiUrl}/handshake`: a schema byte and the
 *     server's major / minor / patch as three little-endian uint16 values, every byte XOR'd with
 *     {@link MASK}. (`packages/protocol/src/handshake.ts` writes it; `version-check.test.ts` checks
 *     that the two stay in agreement.)
 *
 * It only ever prints a console warning. It never throws, never changes the widget's behaviour and
 * never blocks it.
 */

/** The widget's own version, injected at build time by `vite.config.ts` (`define`). It is
 *  undefined when the code is not built by Vite, for example in the unit tests. */
declare const __SENTIX_VERSION__: string | undefined;

/** What the widget version is when nothing was injected; the check is skipped for it. */
export const DEV_VERSION = "0.0.0-dev";

/** The version of this widget bundle. */
const WIDGET_VERSION: string = typeof __SENTIX_VERSION__ === "string" ? __SENTIX_VERSION__ : DEV_VERSION;

/** Number of leading handshake bytes this check reads (schema byte + three uint16). Same value as
 *  `VERSION_PREFIX_BYTES` in `packages/protocol/src/handshake.ts`, repeated here so this file has no imports. */
const VERSION_PREFIX_BYTES = 7;

/** The XOR mask the handshake bytes are obfuscated with (same as `MASK` in the protocol package). */
const MASK = 0xa5;

/** How far apart two versions are, from "identical" to a different major number. */
export type VersionDifference = "same" | "patch" | "minor" | "major";

/** The `apiUrl` values already checked on this page, so creating several widgets (or re-creating
 *  one) never prints the same warning twice or repeats the request. */
const checkedApiUrls = new Set<string>();

/**
 * Compares two `major.minor.patch` versions. A prerelease or build tag is ignored.
 *
 * @param a - The first version, for example `"0.3.0"`.
 * @param b - The second version.
 * @returns The most significant part that differs, or `"same"`. `null` when either is not a version.
 */
export function compareVersions(a: string, b: string): VersionDifference | null {
  const parse = (version: string): number[] | null => {
    const match = /^(\d+)\.(\d+)\.(\d+)/.exec(version);
    return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
  };
  const left = parse(a);
  const right = parse(b);
  if (!left || !right) return null;
  if (left[0] !== right[0]) return "major";
  if (left[1] !== right[1]) return "minor";
  if (left[2] !== right[2]) return "patch";
  return "same";
}

/**
 * Reads the server version out of the frozen handshake prefix.
 *
 * @param bytes - The raw `GET /handshake` response body.
 * @returns `major.minor.patch`, or `null` when the body is too short to hold the prefix.
 */
export function readServerVersion(bytes: Uint8Array): string | null {
  if (bytes.length < VERSION_PREFIX_BYTES) return null;
  // Undo the XOR mask byte by byte, then read the three little-endian uint16 values.
  const unmasked = (index: number): number => bytes[index] ^ MASK;
  const uint16 = (offset: number): number => unmasked(offset) | (unmasked(offset + 1) << 8);
  return `${uint16(1)}.${uint16(3)}.${uint16(5)}`;
}

/**
 * Builds the console message. Separate from the logging so tests can check the text.
 *
 * @param widgetVersion - The version of this widget bundle.
 * @param serverVersion - The version the backend reported.
 * @param difference - How they differ (never `"same"`).
 */
export function buildMismatchMessage(widgetVersion: string, serverVersion: string, difference: Exclude<VersionDifference, "same">): string {
  const severity = difference === "major" ? "incompatible major version" : `${difference} version difference`;
  return (
    `[sentix-ai] Widget ${widgetVersion} does not match server ${serverVersion} (${severity}). ` +
    `Update your script tag to: https://cdn.jsdelivr.net/npm/sentix-ai@${serverVersion}/dist/sentix.min.js`
  );
}

/**
 * Fetches the handshake, compares versions and prints one bold warning on a mismatch. Never
 * rejects: every failure (offline, 404, a body that is not a handshake) is silently ignored,
 * because a missing warning is harmless and a thrown error here would be worse than none.
 *
 * @param apiUrl - The backend base URL (`connection.apiUrl`).
 * @param widgetVersion - The version of this widget bundle.
 */
export async function runVersionCheck(apiUrl: string, widgetVersion: string): Promise<void> {
  try {
    if (widgetVersion === DEV_VERSION || checkedApiUrls.has(apiUrl)) return;
    checkedApiUrls.add(apiUrl);

    const response = await fetch(`${apiUrl.replace(/\/+$/, "")}/handshake`);
    if (!response.ok) return;
    const serverVersion = readServerVersion(new Uint8Array(await response.arrayBuffer()));
    if (!serverVersion) return;

    const difference = compareVersions(widgetVersion, serverVersion);
    if (difference === null || difference === "same") return;
    // `%c` applies the second argument as CSS to the text, which makes the line bold.
    console.warn(`%c${buildMismatchMessage(widgetVersion, serverVersion, difference)}`, "font-weight:bold");
  } catch {
    // Ignored on purpose, see the function comment.
  }
}

/**
 * Starts the check and hands the options straight back, so the call can sit inside
 * `super(checkVersionFirst(options))`.
 *
 * @param options - Whatever the page passed to `new SentixAI(...)`. Typed loosely because this runs
 *   before any validation; it is only read defensively, never changed.
 * @returns The same `options` object.
 */
export function checkVersionFirst<T>(options: T): T {
  try {
    const apiUrl = (options as { connection?: { apiUrl?: unknown } } | null | undefined)?.connection?.apiUrl;
    if (typeof apiUrl === "string" && apiUrl.length > 0) void runVersionCheck(apiUrl, WIDGET_VERSION);
  } catch {
    // Reading the options must never stop the widget from starting.
  }
  return options;
}

/** Forgets which URLs were checked. For tests only. */
export function resetVersionCheckForTests(): void {
  checkedApiUrls.clear();
}
