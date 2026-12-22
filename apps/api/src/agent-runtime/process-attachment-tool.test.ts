import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { AttachmentInput, ToolExecutionContext } from "@sentix-ai/types";
import { PROCESS_ATTACHMENT_TOOL_NAME, buildProcessAttachmentTool } from "./process-attachment-tool.js";

function fakeContext(): ToolExecutionContext {
  return { conversationId: "c1", turnId: "t1", toolCallId: "call1", signal: new AbortController().signal };
}

describe("buildProcessAttachmentTool", () => {
  it("has the framework-reserved name and is always included", () => {
    const tool = buildProcessAttachmentTool(async () => ({}), new Map());
    assert.equal(tool.name, PROCESS_ATTACHMENT_TOOL_NAME);
    assert.equal(tool.name, "processAttachment");
    assert.equal(tool.alwaysInclude, true);
  });

  it("looks up the attachment by id and hands it to the customer's handler", async () => {
    const file: AttachmentInput = { filename: "photo.jpg", mimeType: "image/jpeg", size: 4, data: new Uint8Array([1, 2, 3, 4]) };
    const seen: AttachmentInput[] = [];
    const tool = buildProcessAttachmentTool(
      async (input) => {
        seen.push(input);
        return { stored: true };
      },
      new Map([["a1", file]]),
    );
    const result = await tool.execute({ attachmentId: "a1" }, fakeContext());
    assert.deepEqual(result, { stored: true });
    assert.deepEqual(seen, [file]);
  });

  it("returns a normal tool_result (not a throw) for an unknown attachmentId", async () => {
    const tool = buildProcessAttachmentTool(async () => ({}), new Map());
    const result = (await tool.execute({ attachmentId: "missing" }, fakeContext())) as { error: string };
    assert.match(result.error, /No attachment with id "missing"/);
  });

  it("passes the turn's timeoutMs through for the Gateway to apply", () => {
    const tool = buildProcessAttachmentTool(async () => ({}), new Map(), 5000);
    assert.equal(tool.timeoutMs, 5000);
  });
});
