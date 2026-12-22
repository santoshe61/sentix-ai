import type { z } from "zod";
import type { UiBlock } from "@sentix-ai/protocol";
import { isUiBlock } from "@sentix-ai/protocol";
import type { GatewayConfig, GatewayContext, ExecutionGateway, IdempotencyCheck, Store, ToolDefinition } from "@sentix-ai/types";
import { ServerEventBus } from "../server-event-bus.js";
import { authzError, timeoutError, validationError } from "../errors/chat-error.js";

/** How long a recorded tool-call result stays available for idempotency lookups on
 *  resume/retry — generous enough to cover a realistic reconnect window without holding
 *  results indefinitely. */
const IDEMPOTENCY_TTL_SECONDS = 60 * 10;

const idempotencyKey = (toolCallId: string): string => `idempotency:${toolCallId}`;

/**
 * The concrete `ExecutionGateway` — the pipeline the design doc → "## Execution/Security
 * Gateway" describes between Agent Runtime and Tool Registry. `GatewayConfig` supplies
 * thresholds; this is the mechanism, framework-owned and not itself configurable.
 */
export class DefaultExecutionGateway<TAuthUser = unknown> implements ExecutionGateway<TAuthUser> {
  constructor(
    private readonly config: GatewayConfig,
    /** `null` when no `Store` is configured — idempotency becomes a no-op (see `checkIdempotency`'s
     *  doc comment), not an error. */
    private readonly store: Store | null,
    private readonly events: ServerEventBus,
  ) {}

  /**
   * `requiresAuth` means "requires a successfully authenticated principal," not "requires a
   * token to be present" — `if (requiresAuth && !authUser) reject()` is the only correct
   * reading (the design doc calls out the `if (token) execute()` reading as explicitly
   * wrong). A tool without `requiresAuth` always passes this check, regardless of `authUser`.
   */
  async authorize(tool: ToolDefinition, context: GatewayContext<TAuthUser>): Promise<void> {
    if (tool.requiresAuth && !context.authUser) {
      this.audit(context, "denied", `"${tool.name}" requires an authenticated principal`);
      throw authzError("requires_auth", `Tool "${tool.name}" requires an authenticated principal`);
    }
    this.audit(context, "authorized", tool.name);
  }

  /**
   * Without a `Store`: always reports "not already executed" — the framework provides
   * `toolCallId` as an identifier either way, but makes no duplicate-suppression guarantee
   * without somewhere to remember prior calls. With a `Store`: best-effort suppression of a
   * `toolCallId` this process has already recorded a result for — never an exactly-once
   * guarantee, and never a substitute for a side-effecting tool's own idempotency key against
   * its downstream provider (see `ToolDefinition`'s doc comments).
   */
  async checkIdempotency(toolCallId: string): Promise<IdempotencyCheck> {
    if (!this.store) return { alreadyExecuted: false };
    const result = await this.store.get(idempotencyKey(toolCallId));
    if (result === undefined) return { alreadyExecuted: false };
    return { alreadyExecuted: true, result };
  }

  async recordExecution(toolCallId: string, result: unknown): Promise<void> {
    if (!this.store) return;
    await this.store.set(idempotencyKey(toolCallId), result, IDEMPOTENCY_TTL_SECONDS);
  }

  /** No-op (returns `work` unchanged) when `timeoutMs` isn't a positive finite number — callers
   *  pass whichever `GatewayConfig.timeouts` field applies, which may be unset. */
  async withTimeout<T>(work: Promise<T>, timeoutMs: number): Promise<T> {
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return work;
    let timer: ReturnType<typeof setTimeout>;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(timeoutError("execution_timeout", `Exceeded ${timeoutMs}ms`)), timeoutMs);
    });
    try {
      return await Promise.race([work, timeout]);
    } finally {
      clearTimeout(timer!);
    }
  }

  /** Throws (never returns a value — see `ExecutionGateway`'s `void` signature) on a schema
   *  mismatch; the actual typed/parsed value tool authors' `execute()` receives comes from the
   *  AI SDK's own `inputSchema` validation on the same Zod schema, not from this call's return.
   *  This is the Gateway's own independent check + audit point, defense-in-depth rather than
   *  the sole enforcement path. */
  validateInput(tool: ToolDefinition, input: unknown): void {
    const result = (tool.inputSchema as z.ZodType).safeParse(input);
    if (!result.success) {
      throw validationError("invalid_tool_input", `"${tool.name}" input: ${result.error.message}`);
    }
  }

  /** Tool output is untrusted data (the design doc → "## Trust model") — validated the
   *  same way as input. No-op when the tool declared no `outputSchema`. */
  validateOutput(tool: ToolDefinition, output: unknown): void {
    if (!tool.outputSchema) return;
    const result = (tool.outputSchema as z.ZodType).safeParse(output);
    if (!result.success) {
      throw validationError("invalid_tool_output", `"${tool.name}" output: ${result.error.message}`);
    }
  }

  /** See `ExecutionGateway.extractUiBlock`'s doc comment for the `{ ui: <UiBlock> }` output
   *  convention this reads and the trust reasoning behind gating `ui` emission to this one
   *  extraction point. */
  extractUiBlock(tool: ToolDefinition, output: unknown): UiBlock | undefined {
    if (typeof output !== "object" || output === null || !("ui" in output)) return undefined;
    const candidate = (output as { ui?: unknown }).ui;
    if (candidate === undefined) return undefined;
    if (!isUiBlock(candidate)) {
      throw validationError("invalid_ui_block", `"${tool.name}" returned a malformed ui block`);
    }
    return candidate;
  }

  private audit(context: GatewayContext<TAuthUser>, decision: "authorized" | "denied", detail: string): void {
    this.events.emit("audit", {
      conversationId: context.conversationId,
      turnId: context.turnId,
      toolCallId: context.toolCallId,
      decision,
      detail,
    });
  }
}
