import type { UiBlock } from "@sentix-ai/protocol";

/** Longest stored description. A label or option list is author-written and short in practice;
 *  the cap only stops one huge block from filling the model's context on every later turn. */
const MAX_DESCRIPTION_LENGTH = 600;

/** Most options listed in a description. The rest are summarised as a count. */
const MAX_OPTIONS_LISTED = 12;

/**
 * The question's muted `hint`, as a suffix of the history line, so the model also knows what the
 * visitor was told next to the question. Empty when the block has none.
 */
function hintNote(block: UiBlock): string {
  const hint = (block as { hint?: unknown }).hint;
  return typeof hint === "string" && hint !== "" ? ` — note shown under it: "${hint}"` : "";
}

/**
 * Turns a `ui` block the visitor was shown into one short line of plain text for the
 * conversation history (B5).
 *
 * Why it exists: a question rendered as a form is not assistant text, and the system prompt tells
 * the model not to repeat a question the interface already shows. So the stored history held the
 * visitor's answer (`560001`) and nothing that said what it answered. This line puts the question
 * back into the history, in the same place the model will look for it on the next turn.
 *
 * Only blocks that say something to the visitor or ask them for something are described. Blocks
 * the widget handles silently (`request_original_attachment`) and kinds this server does not know
 * return `undefined`, so nothing is stored for them.
 *
 * The wording is fixed and starts with a bracket so it reads as a note about what was on screen,
 * not as something the assistant said. The system prompt tells the model the same.
 *
 * @param block - The block exactly as it was sent to the widget.
 * @returns A single-line description, or `undefined` when the block should not appear in history.
 */
export function describeUiBlockForHistory(block: UiBlock): string | undefined {
  let description: string | undefined;

  switch (block.kind) {
    case "text_input": {
      const input = block as { label?: string; inputType?: string };
      const type = input.inputType && input.inputType !== "text" ? ` (${input.inputType} field)` : "";
      description = `Asked the visitor: "${input.label ?? ""}"${type}${hintNote(block)}`;
      break;
    }
    case "options": {
      const options = block as { label?: string; multiple?: boolean; options?: Array<{ label: string; value: string }> };
      const all = options.options ?? [];
      const shown = all.slice(0, MAX_OPTIONS_LISTED).map((o) => (o.label === o.value ? o.label : `${o.label} [${o.value}]`));
      const more = all.length > MAX_OPTIONS_LISTED ? `, and ${all.length - MAX_OPTIONS_LISTED} more` : "";
      const pick = options.multiple ? "choose any" : "choose one";
      description = `Asked the visitor: "${options.label ?? ""}" (${pick} of: ${shown.join("; ")}${more})${hintNote(block)}`;
      break;
    }
    case "attachment_request": {
      const request = block as { label?: string; accept?: string | string[] };
      const accept = Array.isArray(request.accept) ? request.accept.join(", ") : request.accept;
      description = `Asked the visitor to attach a file${accept ? ` (${accept})` : ""}: "${request.label ?? ""}"${hintNote(block)}`;
      break;
    }
    case "location_request": {
      const request = block as { label?: string };
      description = `Asked the visitor to share their location: "${request.label ?? ""}"${hintNote(block)}`;
      break;
    }
    case "form": {
      const request = block as { label?: string; fields?: Array<{ key: string; label?: string }> };
      // The field labels tell the model what the answers that follow are about.
      const fields = (request.fields ?? []).map((f) => f.label ?? f.key).join(", ");
      description = `Asked the visitor to fill in a form${fields ? ` (${fields})` : ""}: "${request.label ?? ""}"${hintNote(block)}`;
      break;
    }
    case "download_artifact": {
      const file = block as { filename?: string };
      description = `Offered the visitor a file to download${file.filename ? `: ${file.filename}` : ""}`;
      break;
    }
    case "media": {
      const media = block as { type?: string; caption?: string };
      description = `Showed the visitor ${media.type === "video" ? "a video" : "a picture"}${media.caption ? `: "${media.caption}"` : ""}`;
      break;
    }
    case "link_button": {
      const link = block as { label?: string };
      description = `Showed the visitor a link button: "${link.label ?? ""}"`;
      break;
    }
    default:
      return undefined;
  }

  // One line only: a label with a line break could otherwise look like a separate instruction.
  const oneLine = description.replace(/\s+/g, " ").trim();
  const capped = oneLine.length > MAX_DESCRIPTION_LENGTH ? `${oneLine.slice(0, MAX_DESCRIPTION_LENGTH - 1)}…` : oneLine;
  return `[${capped}]`;
}
