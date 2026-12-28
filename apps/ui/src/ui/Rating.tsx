import { h } from "preact";
import { useState } from "preact/hooks";
import { StarIcon } from "./icons.js";

interface RatingProps {
  primaryColor: string;
  submitted: boolean;
  /** `features.feedback` (default `true`) — gates the optional free-text field only, not the
   *  star rating itself, which has no separate flag of its own to disable. */
  showFeedback: boolean;
  onSubmit: (score: 1 | 2 | 3 | 4 | 5, feedback?: string) => void;
}

/**
 * Replaces the composer once `endConversation()` fires (see the design doc → "## Rating
 * & conversation close"). Shown exactly once — `submitted` comes straight from
 * `WidgetState.ratingSubmitted`, which `ChatbotWidgetImpl.submitRating` makes a one-way flip.
 * 1–5 stars + optional feedback text, no dedicated backend interface — the rating is only ever
 * emitted as a `RatingEvent` for the host page's own listener to persist if it wants to.
 */
export function Rating({ primaryColor, submitted, showFeedback, onSubmit }: RatingProps) {
  const [hovered, setHovered] = useState<number | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [feedback, setFeedback] = useState("");

  if (submitted) {
    return <div class="sentix-rating sentix-rating-done">Thanks for the feedback!</div>;
  }

  return (
    <div class="sentix-rating">
      <div class="sentix-rating-prompt">How was this conversation?</div>
      <div class="sentix-rating-stars">
        {[1, 2, 3, 4, 5].map((n) => (
          <button
            type="button"
            key={n}
            class="sentix-star-btn"
            title={`${n} star${n > 1 ? "s" : ""}`}
            aria-label={`${n} star${n > 1 ? "s" : ""}`}
            onMouseEnter={() => setHovered(n)}
            onMouseLeave={() => setHovered(null)}
            onClick={() => setSelected(n)}
          >
            <StarIcon filled={(hovered ?? selected ?? 0) >= n} color={(hovered ?? selected ?? 0) >= n ? primaryColor : "oklch(80% 0.01 75)"} />
          </button>
        ))}
      </div>
      {selected !== null && (
        <div class="sentix-rating-form">
          {showFeedback && (
            <input
              class="sentix-rating-feedback"
              placeholder="Anything else to add? (optional)"
              value={feedback}
              onInput={(e) => setFeedback((e.target as HTMLInputElement).value)}
            />
          )}
          <button
            type="button"
            class="sentix-rating-submit"
            style={{ background: primaryColor }}
            onClick={() => onSubmit(selected as 1 | 2 | 3 | 4 | 5, feedback.trim() || undefined)}
          >
            Submit
          </button>
        </div>
      )}
    </div>
  );
}
