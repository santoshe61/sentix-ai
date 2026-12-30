import type { z } from "zod";
import type { ConversationId, TurnId, ToolCallId } from "@sentix-ai/protocol";

/**
 * Every field a tool author needs, and nothing they'd have to reinvent: idempotency
 * (toolCallId), cancellation (signal), and the auth snapshot (token/authUser) — the tool
 * decides whether to trust authUser or re-verify token itself, since token can go stale
 * mid-turn across multiple calls. Both ride alongside each other; authUser is a snapshot,
 * not a live fact.
 *
 * A tool can also notify the host page. Return `signals: [{ name, payload? }]` next to (or
 * instead of) the usual result and each entry is sent as a `SignalEvent`, exactly like the
 * `{ ui: <block> }` convention: only a tool's own structured output can produce one, never the
 * model's free text. Include `signals` in the tool's `outputSchema` if it declares one.
 */
export interface ToolExecutionContext<TAuthUser = unknown> {
  conversationId: ConversationId;
  turnId: TurnId;
  toolCallId: ToolCallId;
  token?: unknown;
  authUser?: TAuthUser;
  /** Cooperative only — the framework cannot force-kill tool code that ignores this. */
  signal: AbortSignal;
}

/**
 * A tool's parameters and (optional) return value are both real Zod schemas, not a bare
 * `unknown` a customer fills in however they like — one schema now does three jobs at once:
 * `z.infer` gives `execute()` a fully-typed `input`/return value, the Execution/Security
 * Gateway calls `.parse()`/`.safeParse()` on it for runtime validation
 * (the design doc → "## Execution/Security Gateway"), and it's handed straight to the
 * Vercel AI SDK's `tool({ inputSchema, outputSchema, ... })` as the model-facing parameter
 * spec — the same schema the model is prompted against is the same one enforced server-side,
 * so there's no separate hand-maintained description of the shape to drift out of sync.
 *
 * `outputSchema` is optional (a tool with nothing meaningful to validate on the way out can
 * skip it) — `execute()`'s return type falls back to `unknown` when omitted.
 */
export interface ToolDefinition<
  TInputSchema extends z.ZodType = z.ZodType,
  TOutputSchema extends z.ZodType = z.ZodType,
  TAuthUser = unknown,
> {
  name: string;
  description: string;
  /** The tool's parameters, as a real Zod schema — see this interface's own doc comment for
   *  why one schema covers typing, validation, and the model-facing spec all at once. */
  inputSchema: TInputSchema;
  /** Optional — validates/types what `execute()` returns. Omit for a tool with no meaningful
   *  output shape to enforce. */
  outputSchema?: TOutputSchema;
  /** Extra prompt guidance scoped to this tool — merged into the system prompt whenever the
   *  tool is available for a turn (how/when to use it, tone, disclaimers, preconditions).
   *  Keep this short (a sentence or two): it's concatenated into every turn's system prompt
   *  for every tool in the registry, so verbose per-tool instructions here bloat every
   *  request regardless of whether this tool ends up being called. Field-level detail (e.g.
   *  "don't ask the user for city/district — resolved internally from pincode") belongs on
   *  the corresponding field's own Zod `.describe()` instead, not here. */
  instructions?: string;
  /**
   * Means "requires a successfully authenticated principal," not "requires a token to be
   * present." Gateway-enforced: rejects invocation before execute() runs unless authUser
   * exists. Only satisfiable when verifyAuth is configured and succeeds — a tool with
   * requiresAuth: true in a deployment with no verifyAuth configured always rejects.
   */
  requiresAuth?: boolean;
  /**
   * Keeps this tool available every turn regardless of what `SuggestTools` (if configured)
   * returns — an escape hatch so a gap in a customer's suggestion logic can't accidentally
   * hide something load-bearing, like a login tool. Irrelevant, and safe to leave unset, in
   * deployments that never configure `suggestTools` — the whole registry is offered every
   * turn by default anyway.
   */
  alwaysInclude?: boolean;
  /**
   * Overrides the turn's shared `GatewayConfig.timeouts.toolMs` for this one tool. Unset by
   * default — nearly every tool should just use the turn's shared budget; this exists because
   * some tools plausibly need a materially different one (the framework's own auto-registered
   * `processAttachment` tool uses `GatewayConfig.timeouts.attachmentProcessingMs` this way,
   * since OCR/virus-scanning/etc. can legitimately take longer than an average tool call).
   */
  timeoutMs?: number;
  /**
   * A tool that wants to hand the user a structured question (`text_input` / `options` /
   * `attachment_request` / `location_request` / `form`) or a downloadable file (`download_artifact`) does so by including a
   * `ui` property on its returned object — `{ ui: <UiBlock from @sentix-ai/protocol>, ...any
   * other fields the tool would normally return }`. Question blocks take an optional `hint` (a
   * muted line under the label) and `defaultValue` (a pre-filled answer the visitor can edit or
   * submit as is; it must itself pass the block's `validations`, or the gateway refuses the block).
   * A tool that knows a likely answer (from its input or the user's profile) should set it, so the
   * visitor confirms instead of retyping. The Execution/Security Gateway
   * (`ExecutionGateway.extractUiBlock`) recognizes that property, validates its shape, and the
   * Agent Runtime emits it as a `ui` `ChatEvent` right after this call's `tool_result`.
   *
   * This is the *only* way a `ui` block reaches the client — never the model's own freeform
   * text — because tool output is the one trust tier the framework is willing to let produce
   * something as consequential as a `download_artifact`'s `url` (the design doc →
   * "## Attachments" and "## Trust model"). A tool that's only ever posing a question, with no
   * other meaningful return value, can return just `{ ui: {...} }`.
   */
  execute(
    input: z.infer<TInputSchema>,
    context: ToolExecutionContext<TAuthUser>,
  ): Promise<TOutputSchema extends z.ZodType ? z.infer<TOutputSchema> : unknown>;
}

/**
 * Identity function — exists purely so a tool author gets full end-to-end type inference from
 * one call site: `defineSentixTool({ inputSchema: z.object({ pincode: z.string() }), execute(input) {
 * /* input.pincode: string, inferred, no manual generic *\/ } })`. Without this wrapper,
 * TypeScript can't infer `TInputSchema`/`TOutputSchema` from a plain object literal typed
 * against `ToolDefinition` directly — calling it through a generic function is what makes
 * inference from the argument actually happen.
 */
export function defineSentixTool<
  TInputSchema extends z.ZodType,
  TOutputSchema extends z.ZodType = z.ZodType,
  TAuthUser = unknown,
>(
  definition: ToolDefinition<TInputSchema, TOutputSchema, TAuthUser>,
): ToolDefinition<TInputSchema, TOutputSchema, TAuthUser> {
  return definition;
}
