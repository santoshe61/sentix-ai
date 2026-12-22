import { test } from "node:test";
import assert from "node:assert/strict";
import { detectGreeting } from "./greetings.js";

test("greetings: hi in its stretched and shortened forms", () => {
  for (const text of ["hi", "Hi", "HI!", "hii", "hiii", "hiiiii", "hy", "hyy"]) assert.equal(detectGreeting(text), "Hi", text);
});

test("greetings: hey and hello families", () => {
  for (const text of ["hey", "heyy", "Heyyy!"]) assert.equal(detectGreeting(text), "Hey", text);
  for (const text of ["hello", "Hello!", "helo", "hellooo", "hellow", "hallo"]) assert.equal(detectGreeting(text), "Hello", text);
});

test("greetings: time-of-day greetings, including the common 'gud' spelling", () => {
  assert.equal(detectGreeting("Good Morning"), "Good morning");
  assert.equal(detectGreeting("good evening!!"), "Good evening");
  assert.equal(detectGreeting("gud afternoon"), "Good afternoon");
  assert.equal(detectGreeting("good mornin"), "Good morning");
  assert.equal(detectGreeting("Good night"), "Good night");
  assert.equal(detectGreeting("good day"), "Good day");
});

test("greetings: regional greetings", () => {
  assert.equal(detectGreeting("Namaste"), "Namaste");
  assert.equal(detectGreeting("namaskar"), "Namaste");
  assert.equal(detectGreeting("salaam"), "Salaam");
});

test("greetings: harmless fillers are allowed, and the time of day wins in a combined greeting", () => {
  assert.equal(detectGreeting("hi there"), "Hi");
  assert.equal(detectGreeting("hello team"), "Hello");
  assert.equal(detectGreeting("hi, good evening"), "Good evening");
  assert.equal(detectGreeting("good morning sir"), "Good morning");
});

test("greetings: anything with real content is not a greeting", () => {
  for (const text of ["", "   ", "hello I lost my parcel", "hi can you help", "good product", "morning", "good", "thanks", "this is a hi", "high", "hill"]) {
    assert.equal(detectGreeting(text), null, text);
  }
});

test("greetings: a long text is never a greeting", () => {
  assert.equal(detectGreeting("hi hi hi hi hi hi hi"), null);
});
