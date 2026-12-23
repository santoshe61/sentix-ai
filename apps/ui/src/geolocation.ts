import type { LocationAnswer } from "@sentix-ai/protocol";

/**
 * Asks the browser for the user's current position, for the `location_request` card.
 *
 * It is a thin, promise-shaped wrapper around `navigator.geolocation.getCurrentPosition` with two
 * choices made here instead of in the card:
 * - the reason a position could not be had is reduced to four stable codes, so the card can show
 *   its own (translatable) wording instead of the browser's English message;
 * - coordinates are rounded to 5 decimals (about a metre). The browser reports 15 decimals of
 *   precision it does not really have, and a position is personal data: sending more digits than
 *   the sensor can back up would only make it more identifying.
 *
 * The browser itself asks the user for permission the first time, and only on a secure page
 * (https or localhost); an insecure page reports `"denied"`.
 */

/** Why a position could not be had. */
export type GeolocationFailure = "denied" | "unavailable" | "timeout" | "unsupported";

/** How long the browser may take to find a position before it gives up, in milliseconds. */
export const GEOLOCATION_TIMEOUT_MS = 15_000;

/** Decimal places kept in a reported coordinate (5 is roughly one metre). */
const COORDINATE_DECIMALS = 5;

/** Rounds a coordinate to `COORDINATE_DECIMALS` places. */
function roundCoordinate(value: number): number {
  const factor = 10 ** COORDINATE_DECIMALS;
  return Math.round(value * factor) / factor;
}

/**
 * Gets the current position once.
 *
 * @param geolocation - The browser's geolocation service. Defaults to `navigator.geolocation`;
 *   a test passes a fake, and a page without the API passes (or finds) `undefined`.
 * @returns The place, as a `LocationAnswer` with no name or address (the browser has neither).
 * @throws A `GeolocationFailure` string, never an `Error`: `"unsupported"` when there is no
 *   geolocation service, `"denied"` when the user (or the page's permissions policy) refused,
 *   `"timeout"` when no position arrived in time, `"unavailable"` for anything else.
 */
export function requestPosition(
  geolocation: Pick<Geolocation, "getCurrentPosition"> | undefined = typeof navigator === "undefined" ? undefined : navigator.geolocation,
): Promise<LocationAnswer> {
  return new Promise<LocationAnswer>((resolve, reject) => {
    if (!geolocation) {
      reject("unsupported" satisfies GeolocationFailure);
      return;
    }
    geolocation.getCurrentPosition(
      (position) => {
        resolve({ latitude: roundCoordinate(position.coords.latitude), longitude: roundCoordinate(position.coords.longitude) });
      },
      (error) => {
        // 1 = PERMISSION_DENIED, 3 = TIMEOUT; 2 (POSITION_UNAVAILABLE) and anything unknown are
        // reported as unavailable. The numbers are the standard's own, used here instead of the
        // `GeolocationPositionError` constants so a fake in a test needs no browser class.
        reject((error.code === 1 ? "denied" : error.code === 3 ? "timeout" : "unavailable") satisfies GeolocationFailure);
      },
      // A coarse fix is plenty for "where should we deliver" and is far quicker and kinder to a
      // battery than high accuracy. `maximumAge` accepts a fix from the last minute.
      { enableHighAccuracy: false, timeout: GEOLOCATION_TIMEOUT_MS, maximumAge: 60_000 },
    );
  });
}
