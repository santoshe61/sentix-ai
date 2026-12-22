import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { generateId } from "./id.js";

describe("generateId", () => {
  it("returns a UUIDv4-shaped string", () => {
    const id = generateId();
    assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
  });

  it("never returns the same value twice in a row", () => {
    assert.notEqual(generateId(), generateId());
  });
});
