/**
 * Decides whether a `link_button` URL is safe for the widget to open. The URL comes from a
 * consumer's flow or tool output, so the widget never trusts it blindly: a `javascript:` or
 * `data:` URL in a clickable link would run script in the host page.
 *
 * Allowed:
 *  - absolute `https:` URLs;
 *  - same-origin relative paths that start with a single `/` (for example `/login?next=%2Fhelp`).
 *
 * Everything else is refused: `http:`, `javascript:`, `data:`, `blob:`, `file:`, protocol-
 * relative `//host/path` (which would leave the origin), backslash tricks (`/\evil.com`), and
 * anything with control characters or whitespace that browsers normalise in surprising ways.
 *
 * @param url The URL from the block.
 * @returns The URL to use, or `null` when it must not be opened.
 */
export function safeLinkUrl(url: unknown): string | null {
  if (typeof url !== "string") return null;
  const trimmed = url.trim();
  if (trimmed.length === 0 || trimmed.length > 2048) return null;
  // Browsers strip tabs/newlines inside URLs and treat backslashes like slashes, which is how
  // "java\nscript:" and "/\evil.com" slip past naive prefix checks. Refuse them outright.
  if (/[\u0000-\u0020\u007f\\]/.test(trimmed)) return null;

  if (trimmed.startsWith("/")) {
    // A single leading slash is a path on this origin; "//" would be a different host.
    return trimmed.startsWith("//") ? null : trimmed;
  }

  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" ? parsed.href : null;
  } catch {
    return null;
  }
}
