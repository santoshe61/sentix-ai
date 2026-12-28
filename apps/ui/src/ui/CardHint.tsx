import { h } from "preact";
import { InlineText } from "./FormattedText.js";

/**
 * The muted second line a server can put under a question's label (`block.hint`): guidance, an
 * example or why the question is asked. Renders nothing when there is no hint.
 *
 * Plain text only (Preact escapes it), drawn in the same muted style as the other card hints.
 *
 * @param props.hint - The block's optional `hint`.
 */
export function CardHint({ hint }: { hint?: string }) {
  if (!hint) return null;
  return <div class="sentix-card-hint sentix-card-hint-under"><InlineText text={hint} /></div>;
}
