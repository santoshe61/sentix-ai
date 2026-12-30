import type { ConversationId, TurnId, ToolCallId, UiBlock } from "@sentix-ai/protocol";
import type { ToolDefinition } from "./tool.js";

export interface GatewayContext<TAuthUser = unknown> {
  conversationId: ConversationId;
  turnId: TurnId;
  toolCallId: ToolCallId;
  token?: unknown;
  authUser?: TAuthUser;
  signal: AbortSignal;
}

export interface IdempotencyCheck {
  alreadyExecuted: boolean;
  /** Present when alreadyExecuted is true and Store is configured — a recorded prior result.
   *  Best-effort duplicate suppression, never an exactly-once guarantee. */
  result?: unknown;
}

/**
 * The pipeline itself, sitting between Agent Runtime and Tool Registry — consolidates what
 * every defineSentixTool() would otherwise have to reinvent. `GatewayConfig` (gateway.ts) supplies
 * the thresholds this reads; this is the mechanism, framework-owned, not customer-authored.
 */
export interface ExecutionGateway<TAuthUser = unknown> {
  /** Rejects before execute() runs if tool.requiresAuth and context.authUser is absent. */
  authorize(tool: ToolDefinition, context: GatewayContext<TAuthUser>): Promise<void>;
  checkIdempotency(toolCallId: ToolCallId): Promise<IdempotencyCheck>;
  recordExecution(toolCallId: ToolCallId, result: unknown): Promise<void>;
  withTimeout<T>(work: Promise<T>, timeoutMs: number): Promise<T>;
  validateInput(tool: ToolDefinition, input: unknown): void;
  /** Tool output is untrusted data — see the Trust model decision. Also the enforcement point
   *  for download_artifact only ever originating from tool output, never model freeform text. */
  validateOutput(tool: ToolDefinition, output: unknown): void;
  /**
   * Pulls a `UiBlock` out of tool output, if the tool posed one. Convention: a tool that wants
   * to hand back a structured question (`text_input`/`options`/`attachment_request`/`location_request`/`form`) or a file
   * (`download_artifact`) includes a `ui` property on its returned object — `{ ui: <UiBlock>,
   * ...anything else the tool normally returns }` — documented on `ToolDefinition.execute`.
   *
   * Returns `undefined` when the output carries no `ui` field at all, the overwhelmingly common
   * case (most tools have nothing to render). Throws the same way `validateOutput` does when a
   * `ui` field is present but malformed — this is the actual enforcement point for "a `ui`
   * block may only originate from tool output, never the model's freeform text"
   * (the design doc → "## Attachments"): only a tool's own structured return value can
   * ever produce one, and its shape is checked here before the Agent Runtime turns it into a
   * `ui` `ChatEvent`.
   */
  extractUiBlock(tool: ToolDefinition, output: unknown): UiBlock | undefined;
}
