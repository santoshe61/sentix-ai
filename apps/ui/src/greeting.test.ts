import { test } from "node:test";
import assert from "node:assert/strict";
import { pickGreeting, timeOfDayGreeting } from "./greeting.js";

/** A date whose local hour is `hour`. */
const at = (hour: number): Date => new Date(2026, 0, 15, hour, 30);

test("timeOfDayGreeting: covers the day, with a gap overnight", () => {
  assert.equal(timeOfDayGreeting(5), "Good morning");
  assert.equal(timeOfDayGreeting(11), "Good morning");
  assert.equal(timeOfDayGreeting(12), "Good afternoon");
  assert.equal(timeOfDayGreeting(16), "Good afternoon");
  assert.equal(timeOfDayGreeting(17), "Good evening");
  assert.equal(timeOfDayGreeting(23), "Good evening");
  assert.equal(timeOfDayGreeting(0), null);
  assert.equal(timeOfDayGreeting(4), null);
});

test("pickGreeting: picks each salutation in the pool, in order, for a pinned random source", () => {
  // At 09:30 the pool is Hi, Hello, Hey, Good morning.
  const pick = (r: number): string => pickGreeting({ name: "Aria", now: at(9), random: () => r });
  assert.equal(pick(0), "Hi! I'm Aria. How can I help today?");
  assert.equal(pick(0.3), "Hello! I'm Aria. How can I help today?");
  assert.equal(pick(0.6), "Hey! I'm Aria. How can I help today?");
  assert.equal(pick(0.9), "Good morning! I'm Aria. How can I help today?");
});

test("pickGreeting: never says a time of day that is not true", () => {
  for (let i = 0; i < 200; i += 1) {
    assert.ok(!pickGreeting({ name: "A", now: at(20) }).startsWith("Good morning"));
    assert.ok(!pickGreeting({ name: "A", now: at(20) }).startsWith("Good afternoon"));
    assert.ok(!pickGreeting({ name: "A", now: at(9) }).startsWith("Good evening"));
  }
});

test("pickGreeting: overnight offers only the plain salutations", () => {
  for (let i = 0; i < 200; i += 1) {
    assert.ok(!pickGreeting({ name: "A", now: at(2) }).startsWith("Good"));
  }
});

test("pickGreeting: a random source of exactly 1 stays inside the pool", () => {
  assert.equal(pickGreeting({ name: "A", now: at(14), random: () => 1 }), "Good afternoon! I'm A. How can I help today?");
});

test("pickGreeting: the real random source gives more than one greeting over many runs", () => {
  const seen = new Set<string>();
  for (let i = 0; i < 200; i += 1) seen.add(pickGreeting({ name: "A", now: at(9) }));
  assert.ok(seen.size > 1);
});
