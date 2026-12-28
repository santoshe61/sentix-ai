import { h } from "preact";
import { useRef, useState } from "preact/hooks";
import type { LocationAnswer, LocationRequestBlock } from "@sentix-ai/protocol";
import { requestPosition, type GeolocationFailure } from "../geolocation.js";
import { CheckIcon } from "./icons.js";
import { InlineText } from "./FormattedText.js";
import { CardHint } from "./CardHint.js";

/**
 * The `location_request` block: a question that is answered by sharing where you are.
 *
 * Flow, so the user can look before anything is sent (the same stance as the dropdown, which always
 * has its own Submit):
 * 1. "Share my location" asks the browser for the position (the browser shows its own permission
 *    prompt the first time). Nothing is sent yet.
 * 2. Once a position is found the card says so and offers "Send location" (or "Try again").
 * 3. If the browser cannot give a position (blocked, unavailable, too slow, no support) the card
 *    says why and offers a small field to type an address instead. A typed address is an ordinary
 *    message, not a place: an LLM server reads it as words, a guided `locate` node asks again.
 * 4. An optional question (`required: false`) also offers "Skip".
 *
 * The coordinates never appear on screen; the card only says a location was found.
 */
export interface LocationCardProps {
  /** The block exactly as sent: `label` and `required` are read from it. */
  block: LocationRequestBlock;
  /** What was submitted once the card is locked: the shared place, the address the user typed, or
   *  `undefined` when the question was skipped. */
  answer?: LocationAnswer | string;
  locked: boolean;
  /** Colour of the main buttons. */
  primaryColor: string;
  /** `i18n.strings` overrides; every key has a built-in English default (see `TEXT` below). */
  strings?: Record<string, string>;
  /**
   * @param value - The shared place, the typed address (a string), or `undefined` for a skip.
   * @param displayText - What becomes the turn's message text: a short note for a place (never the
   *   coordinates), the address for a typed one, empty for a skip.
   */
  onSubmit: (value: LocationAnswer | string | undefined, displayText: string) => void;
}

/** Built-in English copy, overridable one key at a time through `i18n.strings`. */
const TEXT = {
  locationShare: "Share my location",
  locationFinding: "Finding you…",
  locationFound: "Location found",
  locationSend: "Send location",
  locationRetry: "Try again",
  locationSkip: "Skip",
  locationSharedText: "Shared my location",
  locationAddressPlaceholder: "Type your address",
  locationDenied: "Location access is blocked. Allow it for this site, or type your address below.",
  locationUnavailable: "Your location could not be found. You can type your address instead.",
  locationTimeout: "Finding your location took too long. Try again, or type your address.",
  locationUnsupported: "This browser cannot share a location. You can type your address instead.",
} as const;

/** The `TEXT` key that explains each way a position can fail. */
const FAILURE_KEY: Record<GeolocationFailure, keyof typeof TEXT> = {
  denied: "locationDenied",
  unavailable: "locationUnavailable",
  timeout: "locationTimeout",
  unsupported: "locationUnsupported",
};

export function LocationCard({ block, answer, locked, primaryColor, strings, onSubmit }: LocationCardProps) {
  const text = (key: keyof typeof TEXT): string => strings?.[key] ?? TEXT[key];

  /** The position found by "Share my location", waiting for "Send location". */
  const [place, setPlace] = useState<LocationAnswer | undefined>(undefined);
  /** True while the browser is working out the position. */
  const [finding, setFinding] = useState(false);
  /** Why the last attempt failed; set means the typed-address field is offered. */
  const [failure, setFailure] = useState<GeolocationFailure | undefined>(undefined);
  const [address, setAddress] = useState("");
  /** Guards a card that was locked or unmounted while the browser was still answering. */
  const attempt = useRef(0);

  const findMe = (): void => {
    const mine = ++attempt.current;
    setFinding(true);
    setFailure(undefined);
    requestPosition().then(
      (found) => {
        if (mine !== attempt.current) return;
        setFinding(false);
        setPlace(found);
      },
      (reason: unknown) => {
        if (mine !== attempt.current) return;
        setFinding(false);
        setPlace(undefined);
        setFailure(reason === "denied" || reason === "timeout" || reason === "unsupported" ? reason : "unavailable");
      },
    );
  };

  if (locked) {
    // What was sent, in words: never the coordinates.
    const shown = typeof answer === "string" ? answer : answer ? text("locationSharedText") : "";
    return (
      <div class="sentix-card">
        <div class="sentix-card-label"><InlineText text={block.label} /></div>
        <div class="sentix-card-answer">
          <span>{shown === "" ? "—" : shown}</span>
          <CheckIcon color="oklch(65% 0.15 150)" />
        </div>
        <div class="sentix-card-footnote">{shown === "" ? "Skipped · locked" : "Sent · locked"}</div>
      </div>
    );
  }

  const typedAddress = address.trim();

  return (
    <div class="sentix-card">
      <div class="sentix-card-label"><InlineText text={block.label} /></div>
      <CardHint hint={block.hint} />
      <div class="sentix-attachment-picker">
        {place ? (
          <div class="sentix-card-answer">
            <span>{text("locationFound")}</span>
            <CheckIcon color="oklch(65% 0.15 150)" />
          </div>
        ) : null}

        {place ? (
          <button type="button" class="sentix-card-submit-wide" style={{ background: primaryColor }} onClick={() => onSubmit(place, text("locationSharedText"))}>
            {text("locationSend")}
          </button>
        ) : null}

        <button
          type="button"
          class={place ? "sentix-retry" : "sentix-card-submit-wide"}
          style={place ? { color: primaryColor, borderColor: primaryColor } : { background: primaryColor }}
          disabled={finding}
          onClick={findMe}
        >
          {finding ? text("locationFinding") : place ? text("locationRetry") : text("locationShare")}
        </button>

        {failure && (
          <div class="sentix-attachment-error" role="alert">
            {text(FAILURE_KEY[failure])}
          </div>
        )}

        {failure && (
          <form
            class="sentix-card-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (typedAddress !== "") onSubmit(typedAddress, typedAddress);
            }}
          >
            <input
              class="sentix-card-input"
              type="text"
              value={address}
              placeholder={text("locationAddressPlaceholder")}
              maxLength={300}
              onInput={(e) => setAddress((e.target as HTMLInputElement).value)}
            />
            <button type="submit" class="sentix-card-submit" title="Send address" disabled={typedAddress === ""}>
              <CheckIcon />
            </button>
          </form>
        )}

        {block.required === false && (
          <button type="button" class="sentix-retry" style={{ color: primaryColor, borderColor: primaryColor }} onClick={() => onSubmit(undefined, "")}>
            {text("locationSkip")}
          </button>
        )}
      </div>
    </div>
  );
}
