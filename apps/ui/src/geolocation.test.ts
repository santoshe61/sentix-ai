import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { requestPosition } from "./geolocation.js";

/** A fake browser geolocation service that answers with `position` or fails with `code`. */
function fakeGeolocation(result: { position: { latitude: number; longitude: number } } | { code: number }): {
  service: Pick<Geolocation, "getCurrentPosition">;
  options: PositionOptions[];
} {
  const options: PositionOptions[] = [];
  const service = {
    getCurrentPosition(success: PositionCallback, error?: PositionErrorCallback | null, opts?: PositionOptions): void {
      if (opts) options.push(opts);
      if ("position" in result) success({ coords: { ...result.position } } as unknown as GeolocationPosition);
      else error?.({ code: result.code, message: "browser text" } as GeolocationPositionError);
    },
  };
  return { service, options };
}

describe("requestPosition", () => {
  it("returns the position rounded to about a metre, with no name or address", async () => {
    const { service } = fakeGeolocation({ position: { latitude: 12.971598712345678, longitude: 77.594562987654321 } });
    assert.deepEqual(await requestPosition(service), { latitude: 12.9716, longitude: 77.59456 });
  });

  it("asks for a coarse, recent-enough fix with a timeout", async () => {
    const { service, options } = fakeGeolocation({ position: { latitude: 1, longitude: 2 } });
    await requestPosition(service);
    assert.equal(options[0]?.enableHighAccuracy, false);
    assert.equal(options[0]?.timeout, 15_000);
    assert.equal(options[0]?.maximumAge, 60_000);
  });

  it("reduces the browser's error to four stable reasons", async () => {
    await assert.rejects(requestPosition(fakeGeolocation({ code: 1 }).service), (reason) => reason === "denied");
    await assert.rejects(requestPosition(fakeGeolocation({ code: 2 }).service), (reason) => reason === "unavailable");
    await assert.rejects(requestPosition(fakeGeolocation({ code: 3 }).service), (reason) => reason === "timeout");
    await assert.rejects(requestPosition(fakeGeolocation({ code: 99 }).service), (reason) => reason === "unavailable");
  });

  it("reports 'unsupported' when the page has no geolocation service", async () => {
    // Passing `undefined` would take the default (`navigator.geolocation`), which also does not
    // exist under Node, so this covers both the explicit and the default path.
    await assert.rejects(requestPosition(undefined), (reason) => reason === "unsupported");
  });
});
