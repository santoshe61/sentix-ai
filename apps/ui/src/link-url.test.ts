import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { safeLinkUrl } from "./link-url.js";

describe("safeLinkUrl", () => {
  it("allows https URLs and same-origin relative paths", () => {
    assert.equal(safeLinkUrl("https://example.com/login?next=%2Fhelp"), "https://example.com/login?next=%2Fhelp");
    assert.equal(safeLinkUrl("/login"), "/login");
    assert.equal(safeLinkUrl("/login?next=/help#top"), "/login?next=/help#top");
  });

  it("refuses http, javascript, data, blob and file URLs", () => {
    for (const url of ["http://example.com", "javascript:alert(1)", "data:text/html,<script>1</script>", "blob:https://example.com/x", "file:///etc/passwd"]) {
      assert.equal(safeLinkUrl(url), null, url);
    }
  });

  it("refuses protocol-relative URLs and backslash tricks that would leave the origin", () => {
    assert.equal(safeLinkUrl("//evil.example.com/x"), null);
    assert.equal(safeLinkUrl("/\\evil.example.com"), null);
    assert.equal(safeLinkUrl("https:\\\\evil.example.com"), null);
  });

  it("refuses URLs hiding a scheme behind whitespace or control characters", () => {
    assert.equal(safeLinkUrl("java\nscript:alert(1)"), null);
    assert.equal(safeLinkUrl("java\tscript:alert(1)"), null);
    assert.equal(safeLinkUrl("https://exa mple.com"), null);
  });

  it("refuses empty, non-string, relative-without-slash and over-long values", () => {
    assert.equal(safeLinkUrl(""), null);
    assert.equal(safeLinkUrl("   "), null);
    assert.equal(safeLinkUrl(undefined), null);
    assert.equal(safeLinkUrl(42), null);
    assert.equal(safeLinkUrl("login"), null);
    assert.equal(safeLinkUrl("https://example.com/" + "a".repeat(3000)), null);
  });
});
