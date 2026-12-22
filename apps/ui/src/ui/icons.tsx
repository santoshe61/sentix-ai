import { h } from "preact";

/**
 * Small inline SVG icon components, hand-drawn to match `design/phase1-wireframes/*.dc.html`'s
 * icon style (1.8–2px stroke, rounded caps/joins, currentColor by default). Kept as plain
 * Preact components rather than an icon-font/icon-package — a dozen tiny paths is not a
 * dependency-worthy problem, per CLAUDE.md → "almost no external dependencies".
 */

interface IconProps {
  size?: number;
  color?: string;
}

/** The chat-bubble mark used by both the launcher and the conversation-window header avatar. */
export function ChatBubbleIcon({ size = 18, color = "currentColor" }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
      <path d="M4 5.5A2.5 2.5 0 0 1 6.5 3h11A2.5 2.5 0 0 1 20 5.5v8A2.5 2.5 0 0 1 17.5 16H9l-4.2 3.4a.5.5 0 0 1-.8-.4V16A2.5 2.5 0 0 1 4 13.5v-8Z" />
    </svg>
  );
}

export function CloseIcon({ size = 16, color = "currentColor" }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
      <path d="M6 6l12 12M18 6L6 18" />
    </svg>
  );
}

export function ExpandIcon({ size = 17, color = "currentColor" }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
      <path d="M8 3H5a2 2 0 0 0-2 2v3M21 8V5a2 2 0 0 0-2-2h-3M3 16v3a2 2 0 0 0 2 2h3M16 21h3a2 2 0 0 0 2-2v-3" />
    </svg>
  );
}

export function CollapseIcon({ size = 17, color = "currentColor" }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
      <path d="M9 3v4a2 2 0 0 1-2 2H3M21 9h-4a2 2 0 0 1-2-2V3M3 15h4a2 2 0 0 1 2 2v4M15 21v-4a2 2 0 0 1 2-2h4" />
    </svg>
  );
}

export function SendIcon({ size = 16, color = "currentColor" }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      <path d="M12 19V5M5 12l7-7 7 7" />
    </svg>
  );
}

export function CheckIcon({ size = 15, color = "currentColor" }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
      <path d="M5 13l4 4L19 7" />
    </svg>
  );
}

export function DownloadIcon({ size = 15, color = "currentColor" }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
      <path d="M12 3v12m0 0l-4-4m4 4l4-4M4 19h16" />
    </svg>
  );
}

export function StarIcon({ size = 22, filled = false, color = "currentColor" }: IconProps & { filled?: boolean }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill={filled ? color : "none"} stroke={color} stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
      <path d="M12 2.5l2.9 6.06 6.6.85-4.86 4.6 1.27 6.6L12 17.6l-5.91 3 1.27-6.6-4.86-4.6 6.6-.85L12 2.5Z" />
    </svg>
  );
}

/** Used for the header's "end chat" affordance — end user closing the chat is one of the three
 *  documented triggers for the rating prompt (the design doc → "## Rating & conversation
 *  close"), distinct from closeWindow's plain hide-the-popup action. */
export function EndChatIcon({ size = 16, color = "currentColor" }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
      <path d="M18 6L6 18M6 6l12 12" />
      <circle cx="12" cy="12" r="9.2" />
    </svg>
  );
}
