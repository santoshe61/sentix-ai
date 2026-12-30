import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { makeTranslate, toImageSrc } from "./strings.js";

describe("makeTranslate", () => {
  it("falls back to the English default", () => {
    assert.equal(makeTranslate()("sendLabel"), "Send message");
  });

  it("uses an override, even an empty one", () => {
    const t = makeTranslate({ sendLabel: "Envoyer", hidePopup: "" });
    assert.equal(t("sendLabel"), "Envoyer");
    assert.equal(t("hidePopup"), "");
  });

  it("fills placeholders and leaves unknown ones as written", () => {
    const t = makeTranslate({ ratingStars: "{n} étoiles {x}" });
    assert.equal(t("composerWaiting", { name: "Aria" }), "Waiting for Aria's reply…");
    assert.equal(t("ratingStars", { n: 3 }), "3 étoiles {x}");
  });
});

describe("toImageSrc", () => {
  it("passes an address through", () => {
    assert.equal(toImageSrc(" https://x.test/a.png "), "https://x.test/a.png");
    assert.equal(toImageSrc("data:image/png;base64,AAA"), "data:image/png;base64,AAA");
  });

  it("turns inline SVG into an image data URI, so a script in it can never run", () => {
    const out = toImageSrc('<svg viewBox="0 0 1 1"><script>alert(1)</script></svg>');
    assert.ok(out?.startsWith("data:image/svg+xml;charset=utf-8,%3Csvg"));
    assert.ok(!out?.includes("<"));
  });

  it("returns undefined for nothing", () => {
    assert.equal(toImageSrc(undefined), undefined);
    assert.equal(toImageSrc("   "), undefined);
  });
});
