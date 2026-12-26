import { knownSpanClasses, type RichTextClass } from "@sentix-ai/protocol";

/**
 * Lightweight, zero-dependency Markdown-ish renderer for chat bubble text (see `CLAUDE.md` →
 * "## Code quality" — "almost no external dependencies", so a real Markdown parser library is
 * out). Two layers:
 *  - **Inline** (`parseInlineSegments`): `*bold*`/`**bold**`, `_italic_`, `~strike~`,
 *    `` `code` `` — covers both WhatsApp's own compose-time markup (what an end user might type
 *    in the composer) and standard Markdown's inline syntax (what an LLM actually produces),
 *    which overlap almost entirely except WhatsApp favors single-asterisk bold.
 *  - **Block** (`parseMessageMarkdown`): headings, ordered/unordered lists, GFM-style pipe
 *    tables, fenced code blocks, blockquotes, horizontal rules, and paragraphs — the shapes an
 *    LLM's own Markdown output actually uses (see `ui/FormattedText.tsx` for rendering).
 * - **Spans** (`[text]{.red}`, `[Paid]{.badge .green}`): the one extension beyond Markdown, for
 *   colour, muted text and badges. The allowed class names live in `@sentix-ai/protocol`
 *   (`rich-text.ts`), shared with the server, which also cleans model output. Unknown classes
 *   are dropped and their text kept; spans nest with bold/italic in both directions.
 * Deliberately a pure data transform (no Preact import here) so both layers can be unit tested
 * without a DOM/JSX runtime.
 */

/** One inline-formatted run within a line. `"text"` is unformatted; every other variant names
 *  the marker that produced it. */
export type FormatSegment =
  | { type: "text"; text: string }
  | { type: "bold"; text: string; children?: FormatSegment[] }
  | { type: "italic"; text: string; children?: FormatSegment[] }
  | { type: "strike"; text: string; children?: FormatSegment[] }
  | { type: "code"; text: string }
  /** A `[text]{.class}` span: only known classes, and `children` is its (possibly formatted) text. */
  | { type: "span"; classes: RichTextClass[]; children: FormatSegment[] };

/**
 * Matches exactly one inline marker pair per alternative, in priority order:
 * `**bold**` before `*bold*` (so a double-asterisk pair isn't consumed as two singles), then
 * `_italic_`, `~strike~`, and `` `code` ``. Two boundary rules, both borrowed from how WhatsApp
 * itself disambiguates markers from ordinary punctuation, keep this from misfiring on plain
 * text:
 *  - the wrapped content must start and end on a non-space character — `(?!\s)…(?<!\s)` — so
 *    `a * not bold * b` (space right after/before the asterisks) is left alone;
 *  - the marker itself must not be flanked by a word character —
 *    `(?<![A-Za-z0-9_])…(?![A-Za-z0-9_])` — so `user_name_field` isn't misread as
 *    `user` + italic("name") + `field`, and stray math like `3 * 4 * 5` (already excluded by
 *    the first rule too) can't accidentally pair up across a longer sentence.
 * Content itself excludes the wrapper's own character and newlines, so a marker never spans
 * across a line break or nests inside itself. `` `code` `` deliberately skips the word-boundary
 * rule — backtick isn't a character that shows up mid-identifier the way `_` does, so the extra
 * guard has nothing to protect against there.
 */
const INLINE_PATTERN =
  /(?<![A-Za-z0-9_])\*\*(?!\s)([^*\n]+?)(?<!\s)\*\*(?![A-Za-z0-9_])|(?<![A-Za-z0-9_])\*(?!\s)([^*\n]+?)(?<!\s)\*(?![A-Za-z0-9_])|(?<![A-Za-z0-9_])_(?!\s)([^_\n]+?)(?<!\s)_(?![A-Za-z0-9_])|(?<![A-Za-z0-9_])~(?!\s)([^~\n]+?)(?<!\s)~(?![A-Za-z0-9_])|`([^`\n]+?)`|\[([^[\]\n]+?)\]\{((?:\s*\.[A-Za-z][\w-]*)+)\s*\}/g;

/**
 * The formatted content of a bold/italic/strike run, as a `children` property, or nothing when it
 * is plain text. Lets a span sit inside bold (`**[x]{.red}**`) and the other way round, while a
 * run without nesting keeps exactly the `{ type, text }` shape it always had.
 */
function nested(text: string): { children?: FormatSegment[] } {
  const children = parseInlineSegments(text);
  return children.length === 1 && children[0].type === "text" ? {} : { children };
}

/** Parses the inline markers within a single line (no newlines) into an ordered list of
 *  formatted/plain runs. Unmatched text between/around markers is preserved verbatim as
 *  `"text"` segments, so nothing in the original line is ever lost. An empty line still parses
 *  to a single empty `"text"` segment, not an empty array, so callers never need a special case
 *  for "nothing here". */
export function parseInlineSegments(line: string): FormatSegment[] {
  const segments: FormatSegment[] = [];
  let lastIndex = 0;

  for (const match of line.matchAll(INLINE_PATTERN)) {
    const index = match.index ?? 0;
    if (index > lastIndex) segments.push({ type: "text", text: line.slice(lastIndex, index) });

    const [full, boldDouble, boldSingle, italic, strike, code, spanText, spanClasses] = match;
    if (boldDouble !== undefined) segments.push({ type: "bold", text: boldDouble, ...nested(boldDouble) });
    else if (boldSingle !== undefined) segments.push({ type: "bold", text: boldSingle, ...nested(boldSingle) });
    else if (italic !== undefined) segments.push({ type: "italic", text: italic, ...nested(italic) });
    else if (strike !== undefined) segments.push({ type: "strike", text: strike, ...nested(strike) });
    else if (code !== undefined) segments.push({ type: "code", text: code });
    else if (spanText !== undefined && spanClasses !== undefined) {
      const classes = knownSpanClasses(spanClasses);
      const children = parseInlineSegments(spanText);
      // A span with no known class is only its text: the markup is dropped, the words kept.
      if (classes.length === 0) segments.push(...children);
      else segments.push({ type: "span", classes, children });
    }

    lastIndex = index + full.length;
  }

  if (lastIndex < line.length) segments.push({ type: "text", text: line.slice(lastIndex) });
  if (segments.length === 0) segments.push({ type: "text", text: line });
  return segments;
}

/** How a table column's cells should be aligned — from the `---`/`:--`/`--:`/`:-:` separator
 *  row GFM tables use. `undefined` means the separator didn't specify one (plain `---`). */
export type TableAlign = "left" | "center" | "right" | undefined;

/** One parsed block of message content, in source order — see this file's own doc comment for
 *  what each block kind corresponds to in Markdown source. */
export type MarkdownBlock =
  | { kind: "paragraph"; lines: FormatSegment[][] }
  | { kind: "heading"; level: number; segments: FormatSegment[] }
  | { kind: "list"; ordered: boolean; items: FormatSegment[][] }
  | { kind: "table"; header: FormatSegment[][]; align: TableAlign[]; rows: FormatSegment[][][] }
  | { kind: "code"; language?: string; code: string }
  | { kind: "quote"; lines: FormatSegment[][] }
  | { kind: "hr" };

const FENCE_PATTERN = /^```(\S*)\s*$/;
const HR_PATTERN = /^(-{3,}|\*{3,}|_{3,})$/;
const HEADING_PATTERN = /^(#{1,6})\s+(.*)$/;
const BULLET_PATTERN = /^\s*[-*]\s+(.*)$/;
const ORDERED_PATTERN = /^\s*\d+[.)]\s+(.*)$/;
const QUOTE_PATTERN = /^\s*>\s?(.*)$/;
const TABLE_SEPARATOR_CELL = /^:?-{1,}:?$/;

/** Splits one `| a | b |`-shaped row into its cell strings — tolerates a missing leading and/or
 *  trailing pipe (GFM allows both). No support for an escaped `\|` inside a cell; good enough
 *  for the LLM-generated tables this exists to render, not a full GFM implementation. */
function splitTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith("|")) trimmed = trimmed.slice(1);
  if (trimmed.endsWith("|")) trimmed = trimmed.slice(0, -1);
  return trimmed.split("|").map((cell) => cell.trim());
}

/** True when every cell of `line` looks like a table separator cell (`---`, `:--`, `--:`,
 *  `:-:`) — the row that follows a table's header and establishes it as a table rather than an
 *  ordinary paragraph that happens to contain a `|`. */
function isTableSeparatorLine(line: string): boolean {
  const cells = splitTableRow(line);
  return cells.length > 0 && cells.every((cell) => TABLE_SEPARATOR_CELL.test(cell));
}

function separatorCellAlign(cell: string): TableAlign {
  const left = cell.startsWith(":");
  const right = cell.endsWith(":");
  if (left && right) return "center";
  if (right) return "right";
  if (left) return "left";
  return undefined;
}

/** True for a line that starts some other block type — used by the paragraph-collection loop
 *  below to know when to stop absorbing lines into the current paragraph. Deliberately mirrors
 *  the same checks `parseMessageMarkdown`'s main loop makes, just as a yes/no predicate instead
 *  of a branch that also does the parsing. */
function startsNewBlock(lines: string[], i: number): boolean {
  const line = lines[i];
  if (line.trim() === "") return true;
  if (FENCE_PATTERN.test(line.trim())) return true;
  if (HR_PATTERN.test(line.trim())) return true;
  if (HEADING_PATTERN.test(line)) return true;
  if (BULLET_PATTERN.test(line)) return true;
  if (ORDERED_PATTERN.test(line)) return true;
  if (QUOTE_PATTERN.test(line)) return true;
  if (line.includes("|") && i + 1 < lines.length && isTableSeparatorLine(lines[i + 1])) return true;
  return false;
}

/**
 * Parses `text` into an ordered list of block-level `MarkdownBlock`s. Line-oriented (splits on
 * `\n` up front, like `parseInlineSegments` per-line below it) rather than a full recursive-
 * descent parser — Markdown's block grammar is line-prefix-driven enough that this stays simple
 * without giving up correctness on the shapes this actually needs to handle (see this file's
 * own doc comment for the supported list).
 */
export function parseMessageMarkdown(text: string): MarkdownBlock[] {
  const lines = text.split("\n");
  const blocks: MarkdownBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (line.trim() === "") {
      i++;
      continue;
    }

    const fenceMatch = FENCE_PATTERN.exec(line.trim());
    if (fenceMatch) {
      const language = fenceMatch[1] || undefined;
      const codeLines: string[] = [];
      i++;
      // An unterminated fence (no closing ``` before the text ends) still renders everything
      // after the opening fence as code rather than losing it or throwing — the same
      // "never lose what was actually typed" principle `parseInlineSegments` follows.
      while (i < lines.length && lines[i].trim() !== "```") {
        codeLines.push(lines[i]);
        i++;
      }
      i++; // skip the closing fence line itself (or run past the end if there wasn't one)
      blocks.push({ kind: "code", language, code: codeLines.join("\n") });
      continue;
    }

    if (HR_PATTERN.test(line.trim())) {
      blocks.push({ kind: "hr" });
      i++;
      continue;
    }

    const headingMatch = HEADING_PATTERN.exec(line);
    if (headingMatch) {
      blocks.push({ kind: "heading", level: headingMatch[1].length, segments: parseInlineSegments(headingMatch[2].trim()) });
      i++;
      continue;
    }

    if (line.includes("|") && i + 1 < lines.length && isTableSeparatorLine(lines[i + 1])) {
      const header = splitTableRow(line).map(parseInlineSegments);
      const align = splitTableRow(lines[i + 1]).map(separatorCellAlign);
      i += 2;
      const rows: FormatSegment[][][] = [];
      while (i < lines.length && lines[i].includes("|") && lines[i].trim() !== "") {
        rows.push(splitTableRow(lines[i]).map(parseInlineSegments));
        i++;
      }
      blocks.push({ kind: "table", header, align, rows });
      continue;
    }

    const bulletMatch = BULLET_PATTERN.exec(line);
    if (bulletMatch) {
      const items: FormatSegment[][] = [];
      while (i < lines.length) {
        const m = BULLET_PATTERN.exec(lines[i]);
        if (!m) break;
        items.push(parseInlineSegments(m[1]));
        i++;
      }
      blocks.push({ kind: "list", ordered: false, items });
      continue;
    }

    const orderedMatch = ORDERED_PATTERN.exec(line);
    if (orderedMatch) {
      const items: FormatSegment[][] = [];
      while (i < lines.length) {
        const m = ORDERED_PATTERN.exec(lines[i]);
        if (!m) break;
        items.push(parseInlineSegments(m[1]));
        i++;
      }
      blocks.push({ kind: "list", ordered: true, items });
      continue;
    }

    const quoteMatch = QUOTE_PATTERN.exec(line);
    if (quoteMatch) {
      const quoteLines: FormatSegment[][] = [];
      while (i < lines.length) {
        const m = QUOTE_PATTERN.exec(lines[i]);
        if (!m) break;
        quoteLines.push(parseInlineSegments(m[1]));
        i++;
      }
      blocks.push({ kind: "quote", lines: quoteLines });
      continue;
    }

    // Paragraph — the fallback for any line that didn't start one of the block kinds above.
    // Consumes consecutive lines until a blank line or the start of a different block kind, so
    // a paragraph never accidentally swallows the list/table/heading that follows it.
    const paraLines: FormatSegment[][] = [];
    while (i < lines.length && !startsNewBlock(lines, i)) {
      paraLines.push(parseInlineSegments(lines[i]));
      i++;
    }
    blocks.push({ kind: "paragraph", lines: paraLines });
  }

  return blocks;
}
