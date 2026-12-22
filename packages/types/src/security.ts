/**
 * Transport-layer security, separate from `GatewayConfig` (which governs auth/rate/timeout
 * policy deeper in the pipeline, between Agent Runtime and Tool Registry). Origin checking
 * has to happen at the Transport Layer, before a request is even treated as a chat turn.
 *
 * Only applies to the Web transport (`/chat`, `/chat/:turnId/resume`) — the WhatsApp
 * adapter's webhook ingress is not browser-originated and is secured separately via Meta
 * signature verification (see `architecture.md` → `## WhatsApp identity & webhook security`).
 */
export interface SecurityConfig {
  /**
   * Origins allowed to call the Web transport. Fails closed: leaving this unset is treated
   * as "no origins allowed" once the server isn't in an explicit local-dev mode, not as
   * "allow all" — a brand embedding the widget on their own site must name it explicitly.
   * Pass `"*"` only for an intentionally public/no-auth deployment.
   */
  allowedOrigins?: string[] | "*";

  /**
   * How the per-IP rate limit (`GatewayConfig.rateLimits.perIp`) finds the caller's address when
   * the server sits behind a reverse proxy or load balancer. Unset (the default): the socket
   * address is used, which behind a proxy is the proxy itself, so every visitor shares one
   * bucket. Only set this when a proxy you control really sits in front of the server, because
   * the `X-Forwarded-For` header can be forged by anyone who reaches the server directly.
   *
   *  - a number N: the number of trusted proxies in front of the server. The address N entries
   *    from the right of `X-Forwarded-For` is used (each trusted proxy appends the address it
   *    saw, so entries to the left of that point are client-supplied and ignored). With fewer
   *    entries than N the socket address is used.
   *  - a function: returns the address to use, or `undefined` to fall back to the socket
   *    address. Gets the request headers and the socket address.
   */
  trustedProxy?:
    | number
    | ((request: { headers: Record<string, string | string[] | undefined>; remoteAddress?: string }) => string | undefined);

  /**
   * HMAC key used to sign every backend-authored (assistant/tool) transcript message when no
   * `storageAdaptor` is configured — see the design doc → "## Decision: who holds
   * conversation history across turns". A client-resent transcript is untrusted input; the
   * signature is what lets the backend detect a tampered/forged/reordered prior message on the
   * next turn and drop it rather than feed it to the model as real history.
   *
   * If unset, the server generates a random ephemeral secret at startup (flagged via
   * `console.warn` — see the startup validation pass) — harmless for a single instance, since
   * that instance signs and verifies with the same key all turn long. **Multi-instance
   * deployments must set this explicitly**: two instances with two different ephemeral keys
   * reject each other's signed messages, which silently breaks client-held history the moment a
   * request lands on a different instance than the one that signed it.
   */
  transcriptSigningSecret?: string;
}
