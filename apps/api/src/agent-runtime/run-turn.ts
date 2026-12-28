import { tool, streamText, stepCountIs } from "ai";
import type { LanguageModel, ModelMessage, ToolSet } from "ai";
import { normalizeRichText, type ChatEvent } from "@sentix-ai/protocol";
import type { ExecutionGateway, GatewayContext, ToolDefinition, TokenUsage } from "@sentix-ai/types";
import { toChatError } from "../errors/chat-error.js";
import { normalizeUsage } from "./usage.js";
import { toSignalEvents } from "../signals.js";

export interface TurnContext<TAuthUser> {
  conversationId: string;
  turnId: string;
  token?: unknown;
  authUser?: TAuthUser;
}

export interface RunTurnParams<TAuthUser> {
  model: LanguageModel;
  temperature?: number;
  systemPrompt: string;
  /** Prior conversation turns, already mapped to AI SDK's message format — see this file's
   *  `mapHistoryToModelMessages`. Does not include the current turn's user message. */
  history: ModelMessage[];
  userMessage: string;
  availableTools: ToolDefinition<any, any, TAuthUser>[];
  gateway: ExecutionGateway<TAuthUser>;
  /** `GatewayConfig.timeouts.toolMs` — applied per tool call via `gateway.withTimeout`. */
  toolTimeoutMs?: number;
  /** `GuardrailsConfig.executionLimits.maxToolCallIterations` — bounds the AI SDK's own
   *  tool-calling loop via `stopWhen: stepCountIs(...)`. */
  maxToolCallIterations: number;
  /** `GuardrailsConfig.executionLimits.maxResponseTokens` — bounds one generation call's
   *  output length via the AI SDK's own `maxOutputTokens`. `undefined` leaves it unbounded
   *  (only `turn-pipeline.ts` ever leaves this undefined; it always resolves a default before
   *  calling here). */
  maxResponseTokens?: number;
  turnContext: TurnContext<TAuthUser>;
  signal: AbortSignal;
  /** Called (and awaited — needed since `turn-pipeline.ts`'s implementation signs and persists
   *  each `text` event, which are both async Store/StorageAdaptor operations) for every
   *  `text | status | tool_call | tool_result | ui | error` event this turn produces, in order.
   *  Does **not** emit `done` — `turn/turn-pipeline.ts` owns that, once this function's returned
   *  promise resolves. `ui` follows immediately after the `tool_result` for a tool call whose
   *  output carried a `ui` field (`ExecutionGateway.extractUiBlock`) — never emitted on its own,
   *  and never derived from the model's own text. */
  emit: (event: ChatEvent) => void | Promise<void>;
  /** Called once, after the model's response — and every tool-calling step, since `stopWhen:
   *  stepCountIs(...)` can drive more than one — has fully streamed. Usage is summed across every
   *  step, matching the Vercel AI SDK's own `StreamTextResult.usage` semantics ("when there are
   *  multiple steps, the usage is the sum of all step usages"). A distinct channel from `emit`
   *  above: this feeds `turn-pipeline.ts`'s `ServerEventMap.llmCall` (server-side observability),
   *  never the client-facing `ChatEvent` stream. */
  onUsage?: (usage: TokenUsage, durationMs: number) => void;
  /** Called once per tool call, success or failure, after this call's own `tool_result`/`ui` (if
   *  any) have already gone through `emit` above. Same "distinct channel from the client stream"
   *  reasoning as `onUsage` — feeds `ServerEventMap.toolCall`. */
  onToolCall?: (payload: { toolCallId: string; name: string; durationMs: number; error?: string }) => void;
  /** Called once, alongside `onUsage` (same "after the stream is fully consumed" timing) — the
   *  opt-in debug-logging hook behind `ServerEventMap.promptExchange`. `messages` mirrors what
   *  was actually sent to the model (`params.history` plus the current turn's user message);
   *  `responseText` is every `text` segment this turn produced, concatenated in order. */
  onPromptExchange?: (data: { systemPrompt: string; messages: Array<{ role: string; content: string }>; responseText: string }) => void;
}

/**
 * Deterministic, framework-level backstop for `system-prompt.ts`'s anti-disclosure instruction.
 * A system-prompt instruction is advisory only — the design doc → "## Guardrails"
 * documents this as a known limitation, not a hard guarantee — so a model that ignores it (or
 * is simply talked past it, e.g. by an innocent-sounding "what tools do you have?") can still
 * echo this turn's actual tool identifiers verbatim into the user-visible response. Unlike the
 * prompt instruction, this runs unconditionally on every emitted text segment regardless of
 * whether the model complied: an exact, word-bounded match of any *available* tool's name is
 * replaced with a neutral placeholder before it ever reaches `params.emit`. It can't (and isn't
 * meant to) stop the model from *describing* what it can help with in its own words — only from
 * naming the internal tool identifier itself, which is the actual implementation-detail leak
 * this exists to close.
 */
function redactToolNames(text: string, toolNames: string[]): string {
  if (toolNames.length === 0) return text;
  const pattern = new RegExp(`\\b(${toolNames.map(escapeRegExp).join("|")})\\b`, "g");
  return text.replace(pattern, "an internal tool");
}

/** Escapes every regex metacharacter in `value` so it can be dropped into a `RegExp` pattern as
 *  a literal string — tool names are customer-authored (`ToolDefinition.name`) and not
 *  guaranteed to be regex-safe as-is. */
function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Runs one turn's model call end-to-end: builds an AI SDK tool for every available
 * `ToolDefinition` (each wrapping the real `execute()` in the Execution/Security Gateway
 * pipeline — `authorize → checkIdempotency → withTimeout(validateInput → execute →
 * validateOutput) → recordExecution`, exactly the order the design doc specifies),
 * streams the model's response, and translates the AI SDK's own stream events into this
 * package's `ChatEvent` union.
 */
export async function runTurn<TAuthUser>(params: RunTurnParams<TAuthUser>): Promise<void> {
  const tools: ToolSet = {};
  for (const toolDef of params.availableTools) {
    tools[toolDef.name] = tool({
      description: toolDef.description,
      inputSchema: toolDef.inputSchema,
      outputSchema: toolDef.outputSchema,
      execute: async (input: unknown, options) => {
        const toolCallId = options.toolCallId;
        const signal = options.abortSignal ?? params.signal;
        const startedAt = Date.now();
        try {
          const gatewayContext: GatewayContext<TAuthUser> = {
            conversationId: params.turnContext.conversationId,
            turnId: params.turnContext.turnId,
            toolCallId,
            token: params.turnContext.token,
            authUser: params.turnContext.authUser,
            signal,
          };

          await params.emit({ type: "tool_call", toolCallId, name: toolDef.name, input });

          await params.gateway.authorize(toolDef, gatewayContext);

          const idempotency = await params.gateway.checkIdempotency(toolCallId);
          let output: unknown;
          if (idempotency.alreadyExecuted) {
            output = idempotency.result;
          } else {
            params.gateway.validateInput(toolDef, input);
            const work = toolDef.execute(input as never, {
              conversationId: gatewayContext.conversationId,
              turnId: gatewayContext.turnId,
              toolCallId,
              token: gatewayContext.token,
              authUser: gatewayContext.authUser,
              signal,
            });
            // A tool's own `timeoutMs` (e.g. the auto-registered `processAttachment` tool's
            // `GatewayConfig.timeouts.attachmentProcessingMs`) overrides the turn's shared
            // `toolTimeoutMs` — see `ToolDefinition.timeoutMs`'s doc comment.
            const timeoutMs = toolDef.timeoutMs ?? params.toolTimeoutMs;
            output = timeoutMs ? await params.gateway.withTimeout(work, timeoutMs) : await work;
            params.gateway.validateOutput(toolDef, output);
            await params.gateway.recordExecution(toolCallId, output);
          }

          // Applies uniformly whether output just came from execute() or from an idempotent
          // replay above — either way it's the tool's own structured return value, the only
          // thing allowed to produce a `ui` block (see `ExecutionGateway.extractUiBlock`).
          const uiBlock = params.gateway.extractUiBlock(toolDef, output);

          await params.emit({ type: "tool_result", toolCallId, output });
          if (uiBlock) {
            await params.emit({ type: "ui", block: uiBlock });
          }
          // Notifications for the host page, from the tool's own structured output only (never the
          // model's text), same trust rule as the `ui` block above. Invalid entries are dropped.
          if (typeof output === "object" && output !== null && "signals" in output) {
            for (const signal of toSignalEvents((output as { signals?: unknown }).signals, `tool "${toolDef.name}"`)) {
              await params.emit(signal);
            }
          }
          params.onToolCall?.({ toolCallId, name: toolDef.name, durationMs: Date.now() - startedAt });
          return output;
        } catch (caught) {
          params.onToolCall?.({
            toolCallId,
            name: toolDef.name,
            durationMs: Date.now() - startedAt,
            error: caught instanceof Error ? caught.message : String(caught),
          });
          throw caught;
        }
      },
    });
  }

  // Computed once per turn — every tool actually offered this turn (`selectAvailableTools`'s
  // already-narrowed list, same set `system-prompt.ts` names in its own tool-instructions
  // section), not the customer's full registry. A tool the model was never offered this turn
  // can't have been called anyway, so there's nothing to leak by naming it; scoping the redact
  // list this way also keeps the regex small.
  const toolNames = params.availableTools.map((t) => t.name);

  const startedAt = Date.now();
  const messages: ModelMessage[] = [...params.history, { role: "user", content: params.userMessage }];
  const result = streamText({
    model: params.model,
    temperature: params.temperature,
    system: params.systemPrompt,
    messages,
    tools,
    stopWhen: stepCountIs(params.maxToolCallIterations),
    maxOutputTokens: params.maxResponseTokens,
    abortSignal: params.signal,
  });

  // Text streams in start/delta/end triples, potentially more than one per turn across
  // multi-step tool-calling — accumulated per `id` and flushed as one `text` ChatEvent per
  // segment on its `text-end`, matching the widget's contract of "one text event = one message
  // bubble" (apps/ui/src/widget.ts's `case "text"` pushes a brand-new transcript item per
  // event, not an in-place delta append).
  const textById = new Map<string, string>();
  // Every text segment this turn produces, concatenated in order — feeds `onPromptExchange`
  // below, a distinct concern from `textById` (which is per-segment, keyed by AI SDK `id` for
  // the client-facing `text` ChatEvent, and cleared as each segment flushes).
  const responseSegments: string[] = [];

  for await (const part of result.fullStream) {
    switch (part.type) {
      case "text-delta":
        textById.set(part.id, (textById.get(part.id) ?? "") + part.text);
        break;
      case "text-end": {
        const content = textById.get(part.id);
        textById.delete(part.id);
        if (content) {
          // `responseSegments` (feeds `onPromptExchange`, a server-side debug hook) keeps the
          // model's real, unredacted output — redaction is a user-facing protection, not
          // something an operator debugging a prompt wants hidden from them too.
          responseSegments.push(content);
          await params.emit({ type: "text", content: normalizeRichText(redactToolNames(content, toolNames)) });
        }
        break;
      }
      case "error":
        await params.emit({ type: "error", error: toChatError(part.error) });
        break;
      case "abort":
        // The AI SDK's own abort handling: `result.fullStream` emits this part and then simply
        // ends the loop — it does NOT throw. Left unhandled, an aborted turn (a client
        // disconnect, or `turn-pipeline.ts`'s own turn-budget timeout) would silently fall
        // through to `default` and this function would return normally, letting the turn get
        // reported as `outcome: "success"` even though generation never actually finished.
        // Throwing here turns it into a real rejection `turn-pipeline.ts`'s own try/catch
        // already handles (it distinguishes "our own budget fired" from any other abort via its
        // `turnTimedOut` flag).
        throw new Error(part.reason ?? "Turn aborted");
      // tool-call/tool-result: intentionally not handled here — the tool wrapper above already
      // emitted both, with our own toolCallId/input/output shape rather than the AI SDK's.
      default:
        break;
    }
  }

  // Any text segment whose `text-end` never arrived (e.g. the stream ended mid-segment) still
  // gets flushed rather than silently dropped.
  for (const content of textById.values()) {
    if (content) {
      responseSegments.push(content);
      await params.emit({ type: "text", content: normalizeRichText(redactToolNames(content, toolNames)) });
    }
  }

  params.onPromptExchange?.({
    systemPrompt: params.systemPrompt,
    messages: messages.map((m) => ({ role: m.role, content: typeof m.content === "string" ? m.content : JSON.stringify(m.content) })),
    responseText: responseSegments.join(""),
  });

  // `result.usage` only resolves once the stream is fully consumed — the `for await` loop above
  // has already done that by this point, so this never adds an extra wait.
  if (params.onUsage) {
    const usage = await result.usage;
    params.onUsage(normalizeUsage(usage), Date.now() - startedAt);
  }
}

/**
 * Maps client-held `transcriptSoFar` (see `ChatTurnRequest`) to AI SDK message format. A known,
 * deliberate simplification for this pass: `TranscriptEntry`'s `role: "tool"` case has no
 * stored `toolCallId`/tool name to reconstruct a real structured AI SDK tool-result message
 * from, so it's folded into a plain assistant-authored note instead of a proper `ToolModelMessage`.
 * Good enough for the model to have the *content* of a past tool result as context; loses the
 * structured linkage a live, in-turn tool call has. Revisit if a future pass needs faithful
 * tool-call replay across turns.
 */
export function mapHistoryToModelMessages(history: Array<{ role: "user" | "assistant" | "tool"; content: string }>): ModelMessage[] {
  return history.map((entry) =>
    entry.role === "user"
      ? { role: "user", content: entry.content }
      : entry.role === "assistant"
        ? { role: "assistant", content: entry.content }
        : { role: "assistant", content: `[tool result] ${entry.content}` },
  );
}
