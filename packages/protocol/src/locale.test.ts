import { test } from "node:test";
import assert from "node:assert/strict";
import { primaryLanguage } from "./locale.js";

test("primaryLanguage: takes the language part, lower-cased", () => {
  assert.equal(primaryLanguage("hi-IN"), "hi");
  assert.equal(primaryLanguage("pa_Guru_IN"), "pa");
  assert.equal(primaryLanguage("EN"), "en");
  assert.equal(primaryLanguage(" fr-CA "), "fr");
  assert.equal(primaryLanguage("haw"), "haw");
});

test("primaryLanguage: anything that is not a usable tag gives undefined", () => {
  assert.equal(primaryLanguage(undefined), undefined);
  assert.equal(primaryLanguage(null), undefined);
  assert.equal(primaryLanguage(42), undefined);
  assert.equal(primaryLanguage(""), undefined);
  assert.equal(primaryLanguage("-IN"), undefined);
});
