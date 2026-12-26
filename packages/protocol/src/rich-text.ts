/**
 * The rich-text grammar for a message: the one definition the widget (rendering), the server
 * (normalising model/flow output, the system prompt) and the text channels (downgrading) share, so
 * they cannot drift apart.
 *
 * The text is ordinary Markdown for structure, plus one generic span for everything Markdown has
 * no mark for:
 *
 * - `**bold**`, `_italic_`, `~strike~`, `` `code` ``, `# H1`, `## H2`, `### H3` (deeper headings
 *   draw as H3), lists, tables, fenced code, `> quotes`. Unchanged from before.
 * - `[text]{.class}`: a styled span. `class` is one or more of {@link RICH_TEXT_CLASSES}, e.g.
 *   `[Paid]{.badge .green}`, `[optional]{.muted}`, `[Overdue]{.red}`.
 *
 * Strictness is "render safely, never fail": a class outside the list is dropped and its text is
 * kept, a malformed span is plain text, and raw HTML is never interpreted (the widget builds text
 * nodes, never HTML). The colours themselves come from CSS variables, so a host page restyles
 * them (see FEATURES.md, "Theming").
 *
 * Everything here is a pure string function with no dependencies.
 */

/** The style names a `[text]{.name}` span may use. Anything else is ignored. */
export const RICH_TEXT_CLASSES = ["muted", "red", "green", "blue", "badge"] as const;

/** One of {@link RICH_TEXT_CLASSES}. */
export type RichTextClass = (typeof RICH_TEXT_CLASSES)[number];

/**
 * A fresh global regex for one `[text]{.a .b}` span. Group 1 is the text (no brackets or newline
 * inside, so spans never nest in each other or run across lines) and group 2 the raw class list.
 * A new instance each call, because a shared global regex keeps `lastIndex` between uses.
 *
 * @returns A new `RegExp` with the `g` flag.
 */
export function richTextSpanPattern(): RegExp {
  return /\[([^[\]\n]+?)\]\{((?:\s*\.[A-Za-z][\w-]*)+)\s*\}/g;
}

/**
 * Reads the class list of a span (`.badge .green`) and keeps only the known names, in order and
 * without repeats.
 *
 * @param raw - The text between the braces, e.g. `.badge .green .purple`.
 * @returns The known classes, e.g. `["badge", "green"]`; empty when none is known.
 */
export function knownSpanClasses(raw: string): RichTextClass[] {
  const known = new Set<RichTextClass>();
  for (const name of raw.split(".")) {
    const clean = name.trim().toLowerCase();
    if ((RICH_TEXT_CLASSES as readonly string[]).includes(clean)) known.add(clean as RichTextClass);
  }
  return [...known];
}

/**
 * Applies `transform` only to the parts of `text` that are not code (fenced blocks and inline
 * backtick runs), so code is never rewritten.
 */
function outsideCode(text: string, transform: (part: string) => string): string {
  const code = /```[\s\S]*?(?:```|$)|`[^`\n]*`/g;
  let result = "";
  let last = 0;
  for (const match of text.matchAll(code)) {
    const index = match.index ?? 0;
    result += transform(text.slice(last, index)) + match[0];
    last = index + match[0].length;
  }
  return result + transform(text.slice(last));
}

/**
 * Cleans the spans of a message so only known styles reach a client: unknown classes are dropped,
 * a span left with no known class becomes its plain text, and the class list is written in the
 * canonical form (`[x]{.badge .green}`). Everything else, including code, is left byte-for-byte.
 * Safe to run twice (the result is a fixed point).
 *
 * @param text - A model or flow message.
 * @returns The same message with only valid spans.
 */
export function normalizeRichText(text: string): string {
  if (!text.includes("]{")) return text;
  return outsideCode(text, (part) =>
    part.replace(richTextSpanPattern(), (_all, inner: string, raw: string) => {
      const classes = knownSpanClasses(raw);
      return classes.length === 0 ? inner : `[${inner}]{${classes.map((c) => `.${c}`).join(" ")}}`;
    }),
  );
}

/**
 * The message as plain words: every span becomes its text and the `**`, `_`, `~` and heading marks
 * are left alone (they read fine as text). For places that compare or show a label without
 * formatting, such as matching a typed reply to an option.
 *
 * @param text - A message that may contain spans.
 * @returns The text without span markup.
 */
export function stripRichText(text: string): string {
  if (!text.includes("]{")) return text;
  return outsideCode(text, (part) => part.replace(richTextSpanPattern(), (_all, inner: string) => inner));
}

/**
 * The message for WhatsApp, which has its own marks (`*bold*`, `_italic_`, `~strike~`) and no
 * colours, badges or headings: `**x**` becomes `*x*`, a heading becomes a bold line, a `.muted`
 * span becomes italic, and every other span becomes its plain text. Code is left alone.
 *
 * @param text - A message that may contain Markdown and spans.
 * @returns Text that reads well on WhatsApp.
 */
export function richTextToWhatsApp(text: string): string {
  return outsideCode(text, (part) =>
    part
      .replace(richTextSpanPattern(), (_all, inner: string, raw: string) =>
        knownSpanClasses(raw).includes("muted") ? `_${inner}_` : inner,
      )
      .replace(/^#{1,6}[ \t]+(.+)$/gm, "*$1*")
      .replace(/\*\*(?=\S)([^*\n]+?)(?<=\S)\*\*/g, "*$1*"),
  );
}

/**
 * The instructions that teach a model the grammar. Added to the system prompt so a model writes
 * the markup the widget draws, and nothing else.
 */
export const RICH_TEXT_PROMPT =
  "Format replies with light Markdown: **bold**, _italic_, # / ## / ### headings, lists and tables. " +
  `For emphasis beyond that, use a span: [text]{.class} with a class from: ${RICH_TEXT_CLASSES.join(", ")} ` +
  "(for example [Paid]{.badge .green}, [optional]{.muted}, [Overdue]{.red}). Use colour and badges " +
  "sparingly, only where they carry meaning. Never write HTML, and never invent other classes.";
