/**
 * Versioned independently of the npm package version — a widget released months ago
 * shouldn't break when the backend changes, as long as changes stay additive within a range.
 */
export const PROTOCOL_VERSION = "0.1.0";

/** Backend's declared support range. No separate *negotiation* handshake for this — each
 *  `/chat` request declares the version it speaks in its own envelope; the backend
 *  accepts/rejects inline, per request. (A different, real handshake — `GET /handshake`,
 *  `handshake.ts` in this same package — does exist, but for connectivity + config-sync, not
 *  protocol-version negotiation; see the design doc → "## Hosting modes".) */
export interface ProtocolVersionRange {
  min: string;
  max: string;
}
