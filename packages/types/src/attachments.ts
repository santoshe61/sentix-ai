import type { ToolExecutionContext } from "./tool.js";

export interface AttachmentInput {
  filename: string;
  mimeType: string;
  size: number;
  /** Already client-optimized (re-encoded image, or optimized PDF) before it reaches here. */
  data: Uint8Array;
}

/**
 * Reserved tool contract — same pattern as verifyAuth: the framework defines the hook shape,
 * the customer supplies the behavior (store it, OCR it, reject it). Auto-registered into the
 * Agent Runtime whenever features.attachments is enabled. accept/multiple constraints are UX
 * only; this handler must independently validate type/size/content — never trust the
 * client-declared MIME type as fact. Also responsible for resource limits: decompression
 * bombs, malformed files, image pixel-dimension bounds, archive files.
 */
export type ProcessAttachmentHandler<TOutput = unknown, TAuthUser = unknown> = (
  input: AttachmentInput,
  context: ToolExecutionContext<TAuthUser>,
) => Promise<TOutput>;
