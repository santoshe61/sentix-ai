import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseInlineSegments, parseMessageMarkdown } from "./format-message.js";

describe("parseInlineSegments", () => {
  it("returns one plain text segment for unformatted text", () => {
    assert.deepEqual(parseInlineSegments("hello world"), [{ type: "text", text: "hello world" }]);
  });

  it("parses *bold* markers", () => {
    assert.deepEqual(parseInlineSegments("say *hello* now"), [
      { type: "text", text: "say " },
      { type: "bold", text: "hello" },
      { type: "text", text: " now" },
    ]);
  });

  it("parses **bold** as bold too, without leaking a leftover single asterisk", () => {
    assert.deepEqual(parseInlineSegments("say **hello** now"), [
      { type: "text", text: "say " },
      { type: "bold", text: "hello" },
      { type: "text", text: " now" },
    ]);
  });

  it("parses _italic_, ~strike~ and `code` markers", () => {
    assert.deepEqual(parseInlineSegments("_a_ ~b~ `c`"), [
      { type: "italic", text: "a" },
      { type: "text", text: " " },
      { type: "strike", text: "b" },
      { type: "text", text: " " },
      { type: "code", text: "c" },
    ]);
  });

  it("does not treat a stray/unpaired asterisk as formatting", () => {
    assert.deepEqual(parseInlineSegments("3 * 4 * 5 is not bold"), [{ type: "text", text: "3 * 4 * 5 is not bold" }]);
  });

  it("does not treat an internal underscore (snake_case) as italic", () => {
    assert.deepEqual(parseInlineSegments("check user_name_field"), [{ type: "text", text: "check user_name_field" }]);
  });

  it("requires content adjacent to the marker to be non-space", () => {
    assert.deepEqual(parseInlineSegments("a * not bold * b"), [{ type: "text", text: "a * not bold * b" }]);
  });

  it("treats empty input as a single empty text segment", () => {
    assert.deepEqual(parseInlineSegments(""), [{ type: "text", text: "" }]);
  });
});

describe("parseMessageMarkdown", () => {
  it("parses plain text as a single paragraph", () => {
    assert.deepEqual(parseMessageMarkdown("hello world"), [
      { kind: "paragraph", lines: [[{ type: "text", text: "hello world" }]] },
    ]);
  });

  it("parses a multi-line paragraph, preserving each line's inline formatting", () => {
    assert.deepEqual(parseMessageMarkdown("line one\n*line two*"), [
      {
        kind: "paragraph",
        lines: [[{ type: "text", text: "line one" }], [{ type: "bold", text: "line two" }]],
      },
    ]);
  });

  it("parses a heading", () => {
    assert.deepEqual(parseMessageMarkdown("### Section *title*"), [
      {
        kind: "heading",
        level: 3,
        segments: [{ type: "text", text: "Section " }, { type: "bold", text: "title" }],
      },
    ]);
  });

  it("parses a '- ' bullet list, stopping at the first non-list line", () => {
    assert.deepEqual(parseMessageMarkdown("- one\n- two\nafter"), [
      {
        kind: "list",
        ordered: false,
        items: [[{ type: "text", text: "one" }], [{ type: "text", text: "two" }]],
      },
      { kind: "paragraph", lines: [[{ type: "text", text: "after" }]] },
    ]);
  });

  it("parses an ordered list ('1.'/'2.')", () => {
    assert.deepEqual(parseMessageMarkdown("1. first\n2. second"), [
      {
        kind: "list",
        ordered: true,
        items: [[{ type: "text", text: "first" }], [{ type: "text", text: "second" }]],
      },
    ]);
  });

  it("parses a blockquote", () => {
    assert.deepEqual(parseMessageMarkdown("> quoted line"), [
      { kind: "quote", lines: [[{ type: "text", text: "quoted line" }]] },
    ]);
  });

  it("parses a horizontal rule", () => {
    assert.deepEqual(parseMessageMarkdown("above\n---\nbelow"), [
      { kind: "paragraph", lines: [[{ type: "text", text: "above" }]] },
      { kind: "hr" },
      { kind: "paragraph", lines: [[{ type: "text", text: "below" }]] },
    ]);
  });

  it("parses a fenced code block verbatim, without inline-parsing its content", () => {
    assert.deepEqual(parseMessageMarkdown("```js\nconst x = *not bold*;\n```"), [
      { kind: "code", language: "js", code: "const x = *not bold*;" },
    ]);
  });

  it("parses an unterminated fenced code block as code through the end of input", () => {
    assert.deepEqual(parseMessageMarkdown("```\nline one\nline two"), [
      { kind: "code", language: undefined, code: "line one\nline two" },
    ]);
  });

  it("parses a GFM pipe table with header, alignment row, and body rows", () => {
    const text = "| Name | Tool |\n|:---|---:|\n| **Dues** | `getDuesStatus` |\n| Check-in | `checkInMember` |";
    assert.deepEqual(parseMessageMarkdown(text), [
      {
        kind: "table",
        header: [[{ type: "text", text: "Name" }], [{ type: "text", text: "Tool" }]],
        align: ["left", "right"],
        rows: [
          [[{ type: "bold", text: "Dues" }], [{ type: "code", text: "getDuesStatus" }]],
          [[{ type: "text", text: "Check-in" }], [{ type: "code", text: "checkInMember" }]],
        ],
      },
    ]);
  });

  it("tolerates a table with no leading/trailing pipes", () => {
    const text = "Name | Tool\n---|---\nA | B";
    assert.deepEqual(parseMessageMarkdown(text), [
      {
        kind: "table",
        header: [[{ type: "text", text: "Name" }], [{ type: "text", text: "Tool" }]],
        align: [undefined, undefined],
        rows: [[[{ type: "text", text: "A" }], [{ type: "text", text: "B" }]]],
      },
    ]);
  });

  it("does not treat a lone '|' line without a following separator row as a table", () => {
    assert.deepEqual(parseMessageMarkdown("just | some | text"), [
      {
        kind: "paragraph",
        lines: [[{ type: "text", text: "just | some | text" }]],
      },
    ]);
  });

  it("treats empty (or all-blank) input as no blocks at all — nothing to render", () => {
    assert.deepEqual(parseMessageMarkdown(""), []);
    assert.deepEqual(parseMessageMarkdown("\n\n"), []);
  });

  it("parses a realistic mixed response (heading, paragraph, table)", () => {
    const text = "### Tools\n\nHere you go:\n\n| A | B |\n|---|---|\n| 1 | 2 |";
    assert.deepEqual(parseMessageMarkdown(text), [
      { kind: "heading", level: 3, segments: [{ type: "text", text: "Tools" }] },
      { kind: "paragraph", lines: [[{ type: "text", text: "Here you go:" }]] },
      {
        kind: "table",
        header: [[{ type: "text", text: "A" }], [{ type: "text", text: "B" }]],
        align: [undefined, undefined],
        rows: [[[{ type: "text", text: "1" }], [{ type: "text", text: "2" }]]],
      },
    ]);
  });
});

describe("parseInlineSegments: spans", () => {
  it("parses [text]{.class} with known classes, in order", () => {
    assert.deepEqual(parseInlineSegments("a [Paid]{.badge .green} b"), [
      { type: "text", text: "a " },
      { type: "span", classes: ["badge", "green"], children: [{ type: "text", text: "Paid" }] },
      { type: "text", text: " b" },
    ]);
  });

  it("drops unknown classes and keeps the words; a span with none known is plain text", () => {
    assert.deepEqual(parseInlineSegments("[x]{.purple .red}"), [
      { type: "span", classes: ["red"], children: [{ type: "text", text: "x" }] },
    ]);
    assert.deepEqual(parseInlineSegments("[x]{.purple}"), [{ type: "text", text: "x" }]);
  });

  it("leaves malformed spans as literal text", () => {
    assert.deepEqual(parseInlineSegments("[x]{red} [y](.red) [z]{.red"), [{ type: "text", text: "[x]{red} [y](.red) [z]{.red" }]);
  });

  it("nests inside bold and holds bold inside a span", () => {
    assert.deepEqual(parseInlineSegments("**[x]{.red}**"), [
      { type: "bold", text: "[x]{.red}", children: [{ type: "span", classes: ["red"], children: [{ type: "text", text: "x" }] }] },
    ]);
    assert.deepEqual(parseInlineSegments("[a *b*]{.muted}"), [
      { type: "span", classes: ["muted"], children: [{ type: "text", text: "a " }, { type: "bold", text: "b" }] },
    ]);
  });

  it("does not read a span inside code, and keeps plain bold as it was", () => {
    assert.deepEqual(parseInlineSegments("`[x]{.red}`"), [{ type: "code", text: "[x]{.red}" }]);
    assert.deepEqual(parseInlineSegments("*b*"), [{ type: "bold", text: "b" }]);
  });
});
