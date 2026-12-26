import { test } from "node:test";
import assert from "node:assert/strict";
import {
  RICH_TEXT_CLASSES,
  knownSpanClasses,
  normalizeRichText,
  richTextSpanPattern,
  richTextToWhatsApp,
  stripRichText,
} from "./rich-text.js";

test("knownSpanClasses keeps only known names, in order, once", () => {
  assert.deepEqual(knownSpanClasses(".badge .green"), ["badge", "green"]);
  assert.deepEqual(knownSpanClasses(".purple .red .red"), ["red"]);
  assert.deepEqual(knownSpanClasses(".nope"), []);
  assert.deepEqual([...RICH_TEXT_CLASSES], ["muted", "red", "green", "blue", "badge"]);
});

test("richTextSpanPattern matches one-line spans only", () => {
  assert.equal("[a]{.red}".match(richTextSpanPattern())?.length, 1);
  assert.equal("[a\nb]{.red}".match(richTextSpanPattern()), null);
  assert.equal("[a]{red}".match(richTextSpanPattern()), null);
  assert.equal("[a]{.red} and [b]{.blue}".match(richTextSpanPattern())?.length, 2);
});

test("normalizeRichText drops unknown classes, unwraps spans with none, leaves the rest alone", () => {
  assert.equal(normalizeRichText("a [x]{.purple .red} b"), "a [x]{.red} b");
  assert.equal(normalizeRichText("a [x]{.purple} b"), "a x b");
  assert.equal(normalizeRichText("[x]{.BADGE   .Green}"), "[x]{.badge .green}");
  assert.equal(normalizeRichText("no spans **here**"), "no spans **here**");
  // Idempotent.
  const once = normalizeRichText("[x]{.purple .red}");
  assert.equal(normalizeRichText(once), once);
});

test("normalizeRichText never touches code", () => {
  assert.equal(normalizeRichText("`[x]{.purple}` and [y]{.purple}"), "`[x]{.purple}` and y");
  assert.equal(normalizeRichText("```\n[x]{.purple}\n```"), "```\n[x]{.purple}\n```");
});

test("stripRichText leaves the words of every span", () => {
  assert.equal(stripRichText("Status: [Paid]{.badge .green}!"), "Status: Paid!");
  assert.equal(stripRichText("plain"), "plain");
});

test("richTextToWhatsApp maps bold and headings, muted to italic, other spans to words", () => {
  assert.equal(richTextToWhatsApp("**Total** [Paid]{.badge .green} [fine print]{.muted}"), "*Total* Paid _fine print_");
  assert.equal(richTextToWhatsApp("# Title\ntext\n### Sub"), "*Title*\ntext\n*Sub*");
  assert.equal(richTextToWhatsApp("`**x**`"), "`**x**`");
});
