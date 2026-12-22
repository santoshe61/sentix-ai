import { z } from "zod";
import type { AttachmentInput, ProcessAttachmentHandler, ToolDefinition } from "@sentix-ai/types";

/** Fixed, framework-owned name — the design doc → "## Attachments" calls this out as
 *  "a conventional tool (`processAttachment`, naming TBD)"; this is that name, settled. Exported
 *  so `turn-pipeline.ts` and `system-prompt.ts` share one literal instead of two copies that
 *  could drift apart. */
export const PROCESS_ATTACHMENT_TOOL_NAME = "processAttachment";

const processAttachmentInputSchema = z.object({
  attachmentId: z.string().describe(
    "The 'id' of the attachment to inspect, from the attachment list you were given for this turn.",
  ),
});

/**
 * Builds the auto-registered `processAttachment` tool for one turn — "a reserved tool contract,
 * not something the customer builds from scratch" (the design doc → "## Attachments"):
 * the framework owns the tool's shape (name, input schema, wiring into the Gateway/Agent
 * Runtime pipeline like any other tool), the customer's own `handler` owns the behavior (store
 * it, OCR it, reject it, ...).
 *
 * `attachmentFiles` is this turn's own id → raw-bytes map, built by `mounted-adapter.ts` from
 * the multipart request and threaded down through `runTurnPipeline` — captured here in a
 * closure rather than added to `ToolExecutionContext` generically, since only this one
 * framework-owned tool ever needs access to raw attachment bytes; every customer-authored tool
 * still sees the same `ToolExecutionContext` shape as before.
 *
 * `alwaysInclude: true` unconditionally — the same "load-bearing tool a `suggestTools` gap
 * shouldn't be able to hide" reasoning `ToolDefinition.alwaysInclude`'s own doc comment gives
 * for something like a login tool applies here too.
 */
export function buildProcessAttachmentTool<TAuthUser>(
  handler: ProcessAttachmentHandler<unknown, TAuthUser>,
  attachmentFiles: Map<string, AttachmentInput>,
  timeoutMs?: number,
): ToolDefinition<typeof processAttachmentInputSchema, z.ZodType, TAuthUser> {
  return {
    name: PROCESS_ATTACHMENT_TOOL_NAME,
    description:
      "Inspects/processes one attachment the user included with their message (a photo, a document, ...). " +
      "Call this once per attachment you actually need to look at before answering — not for every attachment " +
      "reflexively if its content isn't relevant to what the user asked.",
    inputSchema: processAttachmentInputSchema,
    alwaysInclude: true,
    timeoutMs,
    instructions:
      "Only call this for an attachmentId that was actually listed for this turn. If the user's message didn't " +
      "need the attachment's content to answer, you don't have to call this at all.",
    async execute(input, context) {
      const file = attachmentFiles.get(input.attachmentId);
      if (!file) {
        // A normal tool_result the model can react to in its own reply (e.g. ask the user to
        // resend) — not a thrown error. The model was only ever told about ids that existed
        // when the turn started, so this path is a defensive fallback (a stale id from a
        // confused multi-step call), not something to happen in ordinary use.
        return { error: `No attachment with id "${input.attachmentId}" on this turn.` };
      }
      // Resource-limit enforcement (decompression bombs, malformed files, unreasonable image
      // dimensions, archive files, ...) is the handler's own responsibility per
      // the design doc → "## Attachments" — this wrapper's only job is the id → bytes
      // lookup; timeout/cancellation already ride through the same Gateway pipeline every other
      // tool call gets (`timeoutMs` above, `context.signal`).
      return handler(file, context);
    },
  };
}
