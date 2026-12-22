/**
 * Builds the widget's opening greeting, so the first thing a visitor sees is not the same fixed
 * sentence every time.
 *
 * The salutation is picked at random from a small pool: the plain ones ("Hi", "Hello", "Hey")
 * plus the one time-of-day greeting that is true right now ("Good morning", "Good afternoon" or
 * "Good evening"). Only the matching time-of-day greeting is in the pool, so a visitor is never
 * told "Good morning" in the evening. Between midnight and 05:00 no time-of-day greeting is
 * offered at all ("Good night" is a farewell, and "Good evening" at 3am reads oddly).
 *
 * Pure and dependency-free: the clock and the random source are parameters so tests can pin both.
 */

/** The salutations that are always allowed, whatever the time. */
const PLAIN_SALUTATIONS: readonly string[] = ["Hi", "Hello", "Hey"];

/**
 * The time-of-day greeting for an hour of the day, or `null` when none fits.
 *
 * @param hour Hour of the day in the visitor's local time, 0-23.
 * @returns "Good morning" (05-11), "Good afternoon" (12-16), "Good evening" (17-23), else `null`.
 */
export function timeOfDayGreeting(hour: number): string | null {
  if (hour >= 5 && hour < 12) return "Good morning";
  if (hour >= 12 && hour < 17) return "Good afternoon";
  if (hour >= 17 && hour < 24) return "Good evening";
  return null;
}

/** Inputs for {@link pickGreeting}; everything has a real-world default. */
export interface GreetingOptions {
  /** The agent's display name, used in the second sentence. */
  name: string;
  /** The current time; defaults to now. Only the local hour is read. */
  now?: Date;
  /** A random source returning a number in [0, 1); defaults to `Math.random`. */
  random?: () => number;
}

/**
 * Builds the opening greeting, e.g. `"Good evening! I'm Aria. How can I help today?"`.
 *
 * @param options The agent name, plus an optional clock and random source for tests.
 * @returns The full greeting text.
 */
export function pickGreeting(options: GreetingOptions): string {
  const now = options.now ?? new Date();
  const random = options.random ?? Math.random;
  const timeOfDay = timeOfDayGreeting(now.getHours());
  // The pool is the plain salutations plus, when one fits, the time-of-day greeting.
  const pool = timeOfDay === null ? PLAIN_SALUTATIONS : [...PLAIN_SALUTATIONS, timeOfDay];
  // Clamp the index so a source returning exactly 1 (or a bad value) can never run off the end.
  const index = Math.min(pool.length - 1, Math.max(0, Math.floor(random() * pool.length)));
  return `${pool[index]}! I'm ${options.name}. How can I help today?`;
}
