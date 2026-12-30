import type { IncomingMessage, RequestListener, ServerResponse } from "node:http";
import type { ChatStreamMessage, ChatTurnRequest, HandshakeInfo, RatingRequest, ResumeRequest, ResumeResponse } from "@sentix-ai/protocol";
import { encodeHandshake } from "@sentix-ai/protocol";
import type { AttachmentInput, RateLimitRule, SecurityConfig, Store } from "@sentix-ai/types";
import { WebChannelAdapter } from "../channel/web-channel.js";
import { ChatRuntimeError, toChatError, validationError } from "../errors/chat-error.js";
import { parseRatingRequest } from "../rating/rating.js";
import { parseMultipart } from "./multipart.js";

/** 2MB — generous for a plain-JSON turn request with no attachments, still a real bound so a
 *  malformed/hostile client can't make this handler buffer an unbounded request body into
 *  memory. A request carrying attachments arrives as `multipart/form-data` instead, bounded
 *  separately by `MAX_MULTIPART_BODY_BYTES`/`GatewayConfig.maxAttachmentRequestBytes`. */
const MAX_JSON_BODY_BYTES = 2 * 1024 * 1024;

/** Default ceiling for a multipart `/chat` request's total body size — see
 *  `GatewayConfig.maxAttachmentRequestBytes`'s doc comment, which overrides this per deployment.
 *  Exported so `server.ts`'s handshake closure reports the same effective default rather than
 *  duplicating the literal. */
export const DEFAULT_MAX_MULTIPART_BODY_BYTES = 25 * 1024 * 1024;

export interface MountedAdapterDeps<TAuthUser> {
  security?: SecurityConfig;
  /** `GatewayConfig.rateLimits?.perIp` — the one rate-limit tier that genuinely belongs at the
   *  HTTP layer (it needs the raw request's remote address, which `turn-pipeline.ts` never
   *  sees) rather than in the channel-agnostic turn pipeline. */
  perIpRateLimit?: RateLimitRule;
  /** `GatewayConfig.maxAttachmentRequestBytes`, falling back to `DEFAULT_MAX_MULTIPART_BODY_BYTES`
   *  when unset. Ignored for a plain-JSON turn (bounded separately by `MAX_JSON_BODY_BYTES`). */
  maxAttachmentRequestBytes?: number;
  store: Store;
  /** `attachmentFiles` is this turn's id → raw-bytes map, parsed from a multipart request body —
   *  absent entirely for a plain-JSON turn (the common case, no attachments). */
  runTurn: (
    request: ChatTurnRequest,
    emitMessage: (message: ChatStreamMessage) => void,
    signal: AbortSignal,
    attachmentFiles?: Map<string, AttachmentInput>,
  ) => Promise<void>;
  handleResume: (request: ResumeRequest) => Promise<ResumeResponse>;
  /** Receives a rating body that already passed `parseRatingRequest`. Throws a
   *  `ChatRuntimeError` to refuse it (unknown conversation, not the owner); the adapter turns
   *  that into a 4xx answer. */
  handleRating: (request: RatingRequest) => Promise<void>;
  /** Builds this deployment's current `HandshakeInfo` — called fresh on every `GET /handshake`
   *  request rather than cached, so a config value changed via a resolved-per-turn function
   *  (`SentixServerConfig.systemPrompt`/`AiConfig.model`, see `TurnResolutionContext`) doesn't
   *  need a separate cache-invalidation story; this only reads the static parts of `config`
   *  anyway (limits, feature flags), which don't vary per-turn. */
  getHandshakeInfo: () => HandshakeInfo;
  /** Wraps `emitMessage` with resume-state recording, keyed by `conversationId` — see
   *  `turn/resume.ts`. */
  wrapEmitForResume: (conversationId: string, emitMessage: (message: ChatStreamMessage) => void) => (message: ChatStreamMessage) => void;
  /**
   * When true, the `signal` handed to `runTurn` is aborted as soon as the client disconnects
   * before the response finished. Default false, which keeps the long-standing behavior of
   * never aborting on disconnect: aborting an LLM turn on any dropped connection would defeat
   * stream resume (`POST /chat/:turnId/resume`), so that decision belongs to the LLM server
   * (see the pending-work list B7). Guided turns are short and have no resumable model
   * call, so `createSentixGuidedServer` opts in and uses the signal to avoid starting new side effects
   * for a user who is already gone.
   */
  abortOnDisconnect?: boolean;
  /**
   * Decides whether the caller of `POST /chat/:turnId/cancel` may cancel a running turn of this
   * conversation (B7). Left out, anyone who holds the turn id may cancel; turn ids are random
   * UUIDs known only to the client that started the turn. The servers pass the same ownership
   * rule they use for resume.
   */
  authorizeCancel?: (conversationId: string, token: unknown) => Promise<boolean>;
}

/**
 * The Mounted hosting adapter: a plain `http.RequestListener` the customer wires into their own
 * server (the design doc → "## Hosting modes" — "who can reach the endpoint at all" is
 * entirely the customer's job in both hosting modes; this only ever decides "who the end user
 * is," via `security.allowedOrigins` and the protocol's own `verifyAuth`). Raw Node `http`
 * primitives, no router/framework dependency — reusable as-is by a future Standalone adapter
 * (`http.createServer(handler).listen(port)`), which is why it's built this way now even though
 * Standalone itself is out of scope for this pass.
 *
 * Routes, matched by hand (no router dependency):
 * - `POST /chat` — one turn, streamed response.
 * - `POST /chat/:turnId/resume` — resume a turn's stream after a disconnect.
 * - `POST /chat/:turnId/cancel` — stop a running turn (B7); always answers 204.
 * - `POST /chat/rating` — a `RatingSubmission` (plus an optional `token`), validated first (S5).
 * - `GET /handshake` — the one-time, at-init connectivity + config-sync check
 *   (`@sentix-ai/protocol`'s `handshake.ts`) the widget performs before starting the chat flow.
 *   Distinct from protocol-version negotiation (`version.ts`'s "no separate handshake" is about
 *   that, unchanged) — this exists so server-authoritative limits (starting with
 *   `maxUserInputTokens`) are defined once, here, instead of duplicated in widget config.
 */
export function createMountedHandler<TAuthUser>(deps: MountedAdapterDeps<TAuthUser>): RequestListener {
  const channel = new WebChannelAdapter();

  /**
   * Turns running in THIS process, by turn id, so `POST /chat/:turnId/cancel` can abort one (B7).
   * In memory on purpose: an abort controller cannot live in a `Store`. With several server
   * processes, a cancel that reaches a different process than the one running the turn finds
   * nothing and does nothing (the turn then simply finishes), so put cancel and chat requests of
   * one client on the same process (sticky routing) if that matters.
   */
  const runningTurns = new Map<string, { conversationId: string; controller: AbortController }>();

  return (req, res) => {
    void handleRequest(req, res).catch((caught) => {
      if (!res.headersSent) res.writeHead(500, { "Content-Type": "application/json" });
      if (!res.writableEnded) res.end(JSON.stringify({ error: toChatError(caught) }));
    });
  };

  async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const origin = req.headers.origin;
    // Browsers omit `Origin` on same-origin GET requests, so a page served from the same origin
    // as the API would be refused its own `GET /handshake` whenever `allowedOrigins` is a list
    // (B8). The handshake carries no secret and no user data (only limits and feature flags), so
    // an `Origin`-less GET to exactly that route is allowed; every other route still requires
    // an allowed origin.
    const isOriginlessHandshake = req.method === "GET" && !origin && (req.url ?? "").split("?")[0] === "/handshake";
    if (!isOriginlessHandshake && !isOriginAllowed(origin, deps.security?.allowedOrigins)) {
      res.writeHead(403, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { category: "authz", code: "origin_not_allowed", message: "Origin not allowed", retryable: false } }));
      return;
    }
    if (origin) res.setHeader("Access-Control-Allow-Origin", origin);

    if (req.method === "OPTIONS") {
      res.writeHead(204, { "Access-Control-Allow-Methods": "GET, POST, OPTIONS", "Access-Control-Allow-Headers": "content-type" });
      res.end();
      return;
    }

    if (deps.perIpRateLimit && !(await checkIpRateLimit(deps.store, deps.perIpRateLimit, req, deps.security?.trustedProxy))) {
      res.writeHead(429, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { category: "rate_limit", code: "ip_rate_limit_exceeded", message: "Too many requests", retryable: true } }));
      return;
    }

    const url = new URL(req.url ?? "/", "http://internal");
    const resumeMatch = url.pathname.match(/^\/chat\/([^/]+)\/resume$/);
    const cancelMatch = url.pathname.match(/^\/chat\/([^/]+)\/cancel$/);

    if (req.method === "POST" && url.pathname === "/chat") {
      await handleChatTurn(req, res);
      return;
    }
    if (req.method === "POST" && resumeMatch) {
      await handleResumeRequest(req, res, resumeMatch[1]);
      return;
    }
    if (req.method === "POST" && cancelMatch) {
      await handleCancelRequest(req, res, decodeURIComponent(cancelMatch[1]));
      return;
    }
    if (req.method === "POST" && url.pathname === "/chat/rating") {
      await handleRatingSubmission(req, res);
      return;
    }
    if (req.method === "GET" && url.pathname === "/handshake") {
      handleHandshakeRequest(res);
      return;
    }
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: { category: "other", code: "not_found", message: "No route for this request", retryable: false } }));
  }

  async function handleChatTurn(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const contentType = req.headers["content-type"] ?? "";
    let rawBody: unknown;
    let attachmentFiles: Map<string, AttachmentInput> | undefined;

    if (contentType.toLowerCase().startsWith("multipart/form-data")) {
      const maxBytes = deps.maxAttachmentRequestBytes ?? DEFAULT_MAX_MULTIPART_BODY_BYTES;
      const parsed = await parseMultipart(req, contentType, maxBytes);
      rawBody = parsed.fields.request ? JSON.parse(parsed.fields.request) : undefined;
      // Keyed by the multipart field `name`, which the frontend sets to the attachment's own
      // `AttachmentMetadata.id` (`fetch-transport.ts`) — a plain id → bytes lookup, no
      // positional correlation to get wrong.
      attachmentFiles = new Map(
        parsed.files.map((file) => [file.name, { filename: file.filename, mimeType: file.mimeType, size: file.data.length, data: file.data }]),
      );
    } else {
      rawBody = await readJsonBody(req);
    }

    const request = await channel.ingest(rawBody);

    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      "X-Accel-Buffering": "no",
    });

    const controller = new AbortController();
    // Watch the *response*, not the request: the request stream closes as soon as its body has
    // been read, which says nothing about the client still being there. The response's `close`
    // without a finished write means the client really went away. Opt-in, see
    // `MountedAdapterDeps.abortOnDisconnect`.
    if (deps.abortOnDisconnect) {
      res.on("close", () => {
        if (!res.writableFinished) controller.abort();
      });
    } else {
      // Unchanged legacy listener (attached after the body was read, so in practice it does not
      // fire on a client disconnect; see B7 in the pending-work list).
      req.on("close", () => controller.abort());
    }

    const emitMessage = deps.wrapEmitForResume(request.conversationId, (message) => {
      void channel.send(message, res);
    });

    runningTurns.set(request.turnId, { conversationId: request.conversationId, controller });
    try {
      await deps.runTurn(request, emitMessage, controller.signal, attachmentFiles);
    } finally {
      // Only remove our own entry: a client that reuses a turn id must not unregister the newer turn.
      if (runningTurns.get(request.turnId)?.controller === controller) runningTurns.delete(request.turnId);
    }
    res.end();
  }

  /**
   * `POST /chat/:turnId/cancel`: stops a running turn (B7). The widget calls it on Cancel, reset
   * and End chat, because simply closing the connection must NOT cancel (that is what lets a
   * dropped connection resume).
   *
   * Always answers 204, whether the turn was found, had already finished, or the caller was not
   * allowed to cancel it, so the route cannot be used to find out which turn ids exist.
   */
  async function handleCancelRequest(req: IncomingMessage, res: ServerResponse, turnId: string): Promise<void> {
    const rawBody = await readJsonBody(req);
    const token = rawBody && typeof rawBody === "object" ? (rawBody as Record<string, unknown>).token : undefined;
    const running = runningTurns.get(turnId);
    if (running && (!deps.authorizeCancel || (await deps.authorizeCancel(running.conversationId, token)))) {
      running.controller.abort();
    }
    res.writeHead(204);
    res.end();
  }

  async function handleResumeRequest(req: IncomingMessage, res: ServerResponse, turnId: string): Promise<void> {
    const rawBody = await readJsonBody(req);
    const token = rawBody && typeof rawBody === "object" ? (rawBody as Record<string, unknown>).token : undefined;
    const response = await deps.handleResume({ turnId, token });
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(response));
  }

  async function handleRatingSubmission(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const rawBody = await readJsonBody(req);
    // S5: the body used to be cast without any check.
    const parsed = parseRatingRequest(rawBody);
    if (!parsed.ok) {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: validationError("invalid_rating", parsed.reason).chatError }));
      return;
    }
    try {
      await deps.handleRating(parsed.request);
    } catch (caught) {
      // A deliberate refusal (unknown conversation, someone else's conversation) is a 4xx with
      // its authored message; anything else is a real failure and falls to the 500 handler.
      if (!(caught instanceof ChatRuntimeError)) throw caught;
      res.writeHead(caught.chatError.category === "authz" || caught.chatError.category === "auth" ? 403 : 400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: caught.chatError }));
      return;
    }
    res.writeHead(204);
    res.end();
  }

  /** Encodes this deployment's current `HandshakeInfo` via `encodeHandshake` (masked binary, not
   *  JSON — see that function's own doc comment for why) and returns it as an opaque octet
   *  stream. No request body to read — `GET`, no parsing needed. */
  function handleHandshakeRequest(res: ServerResponse): void {
    const bytes = encodeHandshake(deps.getHandshakeInfo());
    res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": bytes.byteLength });
    res.end(Buffer.from(bytes));
  }
}

function isOriginAllowed(origin: string | undefined, allowedOrigins: SecurityConfig["allowedOrigins"]): boolean {
  if (allowedOrigins === "*") return true;
  if (!allowedOrigins) return process.env.NODE_ENV !== "production"; // matches config/validate.ts's own local-dev carve-out
  if (!origin) return false;
  return allowedOrigins.includes(origin);
}

/**
 * Works out which address the per-IP rate limit should count a request against.
 *
 * @param req The incoming request.
 * @param trustedProxy `SecurityConfig.trustedProxy`: a trusted-proxy hop count, a function, or
 *   unset (use the socket address).
 * @returns The address to use. Falls back to the socket address whenever the configured source
 *   is missing or unusable, so a bad header can never make the limit disappear.
 */
export function resolveClientIp(req: IncomingMessage, trustedProxy: SecurityConfig["trustedProxy"]): string {
  const socketIp = req.socket.remoteAddress ?? "unknown";
  if (trustedProxy === undefined) return socketIp;

  if (typeof trustedProxy === "function") {
    try {
      return trustedProxy({ headers: req.headers, remoteAddress: req.socket.remoteAddress }) ?? socketIp;
    } catch {
      return socketIp;
    }
  }

  if (!Number.isInteger(trustedProxy) || trustedProxy < 1) return socketIp;
  const header = req.headers["x-forwarded-for"];
  const raw = Array.isArray(header) ? header.join(",") : header;
  if (!raw) return socketIp;
  // Each trusted proxy appends the address it saw to the right end of the list, so counting
  // `trustedProxy` entries from the right lands on the first address a trusted proxy vouches
  // for. Anything further left was supplied by the client and is ignored.
  const hops = raw.split(",").map((entry) => entry.trim()).filter((entry) => entry.length > 0);
  const index = hops.length - trustedProxy;
  return index >= 0 ? hops[index] : socketIp;
}

async function checkIpRateLimit(
  store: Store,
  rule: RateLimitRule,
  req: IncomingMessage,
  trustedProxy: SecurityConfig["trustedProxy"],
): Promise<boolean> {
  const ip = resolveClientIp(req, trustedProxy);
  const count = await store.incr(`rateLimit:ip:${ip}`, rule.windowSeconds);
  return count <= rule.limit;
}

function readJsonBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_JSON_BODY_BYTES) {
        reject(new Error("Request body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (chunks.length === 0) {
        resolve(undefined);
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch (caught) {
        reject(caught);
      }
    });
    req.on("error", reject);
  });
}
