import { z } from "zod";
import type { AttachmentMetadata } from "@sentix-ai/protocol";
import type { ToolDefinition } from "@sentix-ai/types";

/** Fixed, framework-owned name, same convention as `PROCESS_ATTACHMENT_TOOL_NAME` — exported so
 *  `turn-pipeline.ts` and `system-prompt.ts` share one literal instead of two copies that could
 *  drift apart. */
export const REQUEST_ORIGINAL_ATTACHMENT_TOOL_NAME = "requestOriginalAttachment";

const requestOriginalAttachmentInputSchema = z.object({
  attachmentId: z.string().describe(
    "The 'id' of an attachment this turn listed as having an original (higher-resolution) version available.",
  ),
});

/**
 * Builds the auto-registered `requestOriginalAttachment` tool for one turn — entirely
 * framework-owned, unlike `processAttachment`: there's no customer handler to plug in here, this
 * tool's only job is to ask the widget for a specific attachment's original bytes back. See
 * `RequestOriginalAttachmentBlock` (`@sentix-ai/protocol`'s `ui-schema.ts`) for the trust-boundary
 * reasoning on why this goes through a `ui` block rather than, say, a plain `tool_result` string.
 *
 * `metadataById` is this turn's own `AttachmentMetadata.id → metadata` map — used only to
 * validate that the requested id actually had an `original` reported for it, so a hallucinated
 * or stale id gets a normal `tool_result` the model can react to (e.g. tell the user it can't get
 * a higher-resolution version) rather than emitting a `ui` block for something that doesn't
 * exist. Only registered per-turn when at least one attachment actually carries `original`
 * metadata — `turn-pipeline.ts`'s own conditional registration, mirroring
 * `buildProcessAttachmentTool`'s.
 *
 * `alwaysInclude: true` — same "load-bearing tool a `suggestTools` gap shouldn't be able to
 * hide" reasoning `ToolDefinition.alwaysInclude`'s own doc comment gives, and
 * `buildProcessAttachmentTool` already applies for the same category of tool.
 */
export function buildRequestOriginalAttachmentTool<TAuthUser>(
  metadataById: Map<string, AttachmentMetadata>,
): ToolDefinition<typeof requestOriginalAttachmentInputSchema, z.ZodType, TAuthUser> {
  return {
    name: REQUEST_ORIGINAL_ATTACHMENT_TOOL_NAME,
    description:
      "Requests the full-resolution/original version of an attachment that was optimized (compressed/re-encoded) before " +
      "it reached you — call this only when the optimized version you were given is genuinely insufficient (e.g. text in " +
      "an image is too blurry to read reliably) and the attachment listing said an original is available for this id.",
    inputSchema: requestOriginalAttachmentInputSchema,
    alwaysInclude: true,
    instructions:
      "Only call this if you actually need more detail than the version you already have — most of the time the " +
      "optimized version is enough, and this triggers a real re-upload round trip on the user's end.",
    async execute(input) {
      const metadata = metadataById.get(input.attachmentId);
      if (!metadata?.original) {
        // Same "normal tool_result, not a thrown error" stance buildProcessAttachmentTool takes
        // for an unknown id — the model was only ever told about ids that had an original when
        // the turn started, so this is a defensive fallback, not something to happen normally.
        return { error: `No original is available for attachment "${input.attachmentId}".` };
      }
      // The only path a ui block may originate from — see this tool's own doc comment.
      return { ui: { kind: "request_original_attachment", attachmentId: input.attachmentId } };
    },
  };
}
