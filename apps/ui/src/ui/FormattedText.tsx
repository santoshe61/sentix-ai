import { Fragment, h } from "preact";
import { parseMessageMarkdown, type FormatSegment, type MarkdownBlock } from "../format-message.js";

/**
 * Renders a chat bubble's raw text as lightweight Markdown — see `format-message.ts` for the
 * parsing rules and the full list of supported block/inline shapes (headings, lists, GFM
 * tables, fenced code, blockquotes, `*bold*`/`_italic_`/`~strike~`/`` `code` ``). Used by
 * `MessageItem.tsx` for both `user_text` and `agent_text` bubbles, so a message the user typed
 * with markers renders formatted the same way once it's in the transcript, not just for agent
 * replies (agent replies are the case that actually needs the full block-level support — an
 * LLM's own responses routinely include real Markdown tables and lists, not just inline
 * emphasis).
 */
export function FormattedText({ text }: { text: string }) {
  const blocks = parseMessageMarkdown(text);
  return (
    <Fragment>
      {blocks.map((block, blockIndex) => renderBlock(block, blockIndex))}
    </Fragment>
  );
}

function renderBlock(block: MarkdownBlock, key: number) {
  switch (block.kind) {
    case "paragraph":
      return (
        <p class="cb-md-p" key={key}>
          {block.lines.map((segments, lineIndex) => (
            <Fragment key={lineIndex}>
              {lineIndex > 0 && "\n"}
              {segments.map((segment, segmentIndex) => renderSegment(segment, segmentIndex))}
            </Fragment>
          ))}
        </p>
      );

    case "heading": {
      // A capitalized *variable* referencing a lowercase tag-name string is intentional and
      // Preact-supported (unlike a literal lowercase JSX tag, which JSX always treats as a
      // fixed string) — the only way to pick the element type dynamically here.
      const Tag = (`h${Math.min(Math.max(block.level, 1), 6)}`) as "h1" | "h2" | "h3" | "h4" | "h5" | "h6";
      return (
        <Tag class="cb-md-heading" key={key}>
          {block.segments.map((segment, segmentIndex) => renderSegment(segment, segmentIndex))}
        </Tag>
      );
    }

    case "list": {
      const ListTag = (block.ordered ? "ol" : "ul") as "ol" | "ul";
      return (
        <ListTag class="cb-md-list" key={key}>
          {block.items.map((item, itemIndex) => (
            <li key={itemIndex}>{item.map((segment, segmentIndex) => renderSegment(segment, segmentIndex))}</li>
          ))}
        </ListTag>
      );
    }

    case "table":
      return (
        <div class="cb-md-table-wrap" key={key}>
          <table class="cb-md-table">
            <thead>
              <tr>
                {block.header.map((cell, cellIndex) => (
                  <th key={cellIndex} style={block.align[cellIndex] ? { textAlign: block.align[cellIndex] } : undefined}>
                    {cell.map((segment, segmentIndex) => renderSegment(segment, segmentIndex))}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, rowIndex) => (
                <tr key={rowIndex}>
                  {row.map((cell, cellIndex) => (
                    <td key={cellIndex} style={block.align[cellIndex] ? { textAlign: block.align[cellIndex] } : undefined}>
                      {cell.map((segment, segmentIndex) => renderSegment(segment, segmentIndex))}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );

    case "code":
      return (
        <pre class="cb-md-code" key={key}>
          <code>{block.code}</code>
        </pre>
      );

    case "quote":
      return (
        <blockquote class="cb-md-quote" key={key}>
          {block.lines.map((segments, lineIndex) => (
            <Fragment key={lineIndex}>
              {lineIndex > 0 && "\n"}
              {segments.map((segment, segmentIndex) => renderSegment(segment, segmentIndex))}
            </Fragment>
          ))}
        </blockquote>
      );

    case "hr":
      return <hr class="cb-md-hr" key={key} />;
  }
}

function renderSegment(segment: FormatSegment, key: number) {
  switch (segment.type) {
    case "bold":
      return <strong key={key}>{segment.text}</strong>;
    case "italic":
      return <em key={key}>{segment.text}</em>;
    case "strike":
      return <s key={key}>{segment.text}</s>;
    case "code":
      return <code key={key}>{segment.text}</code>;
    case "text":
      // Plain text needs no wrapper element — a bare string child renders fine unkeyed inside
      // the surrounding keyed Fragment/element above.
      return segment.text;
  }
}
