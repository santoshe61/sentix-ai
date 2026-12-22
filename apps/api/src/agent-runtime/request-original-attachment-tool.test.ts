import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { AttachmentMetadata } from "@sentix-ai/protocol";
import type { ToolExecutionContext } from "@sentix-ai/types";
import { REQUEST_ORIGINAL_ATTACHMENT_TOOL_NAME, buildRequestOriginalAttachmentTool } from "./request-original-attachment-tool.js";

function fakeContext(): ToolExecutionContext {
  return { conversationId: "c1", turnId: "t1", toolCallId: "call1", signal: new AbortController().signal };
}

const withOriginal: AttachmentMetadata = {
  id: "a1",
  filename: "photo.webp",
  mimeType: "image/webp",
  size: 100,
  original: { size: 5_000_000, width: 4032, height: 3024, format: "image/jpeg" },
};

describe("buildRequestOriginalAttachmentTool", () => {
  it("has the framework-reserved name and is always included", () => {
    const tool = buildRequestOriginalAttachmentTool(new Map());
    assert.equal(tool.name, REQUEST_ORIGINAL_ATTACHMENT_TOOL_NAME);
    assert.equal(tool.name, "requestOriginalAttachment");
    assert.equal(tool.alwaysInclude, true);
  });

  it("returns a request_original_attachment ui block for an id that has an original", async () => {
    const tool = buildRequestOriginalAttachmentTool(new Map([["a1", withOriginal]]));
    const result = (await tool.execute({ attachmentId: "a1" }, fakeContext())) as { ui: { kind: string; attachmentId: string } };
    assert.deepEqual(result, { ui: { kind: "request_original_attachment", attachmentId: "a1" } });
  });

  it("returns a normal tool_result (not a throw, not a ui block) for an id with no original", async () => {
    const withoutOriginal: AttachmentMetadata = { id: "a2", filename: "note.txt", mimeType: "text/plain", size: 10 };
    const tool = buildRequestOriginalAttachmentTool(new Map([["a2", withoutOriginal]]));
    const result = (await tool.execute({ attachmentId: "a2" }, fakeContext())) as { error: string };
    assert.match(result.error, /No original is available for attachment "a2"/);
  });

  it("returns a normal tool_result for an unknown/hallucinated attachmentId", async () => {
    const tool = buildRequestOriginalAttachmentTool(new Map());
    const result = (await tool.execute({ attachmentId: "ghost" }, fakeContext())) as { error: string };
    assert.match(result.error, /No original is available for attachment "ghost"/);
  });
});
