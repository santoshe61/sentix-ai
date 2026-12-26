import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { FormBlock } from "@sentix-ai/protocol";
import { FLOW_JSON_VERSION, buildFlowJson, flowHash, formFallbackText, parseFlowResponse, publishFlow } from "./whatsapp-flow.js";

/** Builds a form and returns the components of its one screen, parsed back from the JSON text. */
function componentsOf(block: FormBlock): Array<Record<string, any>> {
  const built = buildFlowJson(block);
  assert.ok(built.ok, built.ok ? "" : built.reason);
  return JSON.parse(built.json).screens[0].layout.children;
}

const form = (fields: FormBlock["fields"]): FormBlock => ({ kind: "form", label: "Book a visit", fields });

describe("buildFlowJson", () => {
  it("makes one terminal screen whose Submit button hands every answer to the webhook by key", () => {
    const built = buildFlowJson(
      form([
        { key: "email", kind: "text_input", label: "Email", inputType: "email" },
        { key: "plan", kind: "options", label: "Plan", options: [{ label: "A", value: "a" }] },
      ]),
    );
    assert.ok(built.ok);
    const flow = JSON.parse(built.json);
    assert.equal(flow.version, FLOW_JSON_VERSION);
    assert.equal(built.screen, "FORM");
    assert.equal(flow.screens.length, 1);
    assert.equal(flow.screens[0].terminal, true);
    assert.equal(flow.screens[0].title, "Book a visit");
    const footer = flow.screens[0].layout.children.at(-1);
    assert.equal(footer.type, "Footer");
    assert.equal(footer["on-click-action"].name, "complete");
    assert.deepEqual(footer["on-click-action"].payload, { email: "${form.email}", plan: "${form.plan}" });
  });

  it("maps text inputs: input type, required, lengths, pattern with its helper text, default", () => {
    const [email, mobile, plain, pinned] = componentsOf(
      form([
        { key: "email", kind: "text_input", label: "Email", inputType: "email" },
        { key: "phone", kind: "text_input", label: "Phone", inputType: "mobile", required: false },
        { key: "name", kind: "text_input", label: "Name", validations: { minLength: 2, maxLength: 40 }, defaultValue: "Sam" },
        { key: "code", kind: "text_input", label: "Code", validations: { pattern: "^[A-Z]{3}$" } },
      ]),
    );
    assert.deepEqual(email, { type: "TextInput", name: "email", label: "Email", "input-type": "email", required: true });
    assert.equal(mobile!["input-type"], "phone");
    assert.equal(mobile!.required, false);
    assert.equal(plain!["input-type"], "text");
    assert.equal(plain!["min-chars"], "2");
    assert.equal(plain!["max-chars"], "40");
    assert.equal(plain!["init-value"], "Sam");
    assert.equal(pinned!.pattern, "^[A-Z]{3}$");
    assert.equal(pinned!["helper-text"], "Code", "Meta insists on a helper text next to a pattern");
  });

  it("does not send a pattern for an email box, since Meta checks those itself (the server still does)", () => {
    const [email] = componentsOf(form([{ key: "e", kind: "text_input", label: "Email", inputType: "email", validations: { pattern: "^x$" } }]));
    assert.equal("pattern" in email!, false);
  });

  it("maps multiline to a text area and date to the date picker with its bounds", () => {
    const [notes, day] = componentsOf(
      form([
        { key: "notes", kind: "text_input", label: "Notes", inputType: "multiline", validations: { maxLength: 300 } },
        { key: "day", kind: "text_input", label: "Day", inputType: "date", validations: { min: "2027-01-01", max: "not a date" } },
      ]),
    );
    assert.equal(notes!.type, "TextArea");
    assert.equal(notes!["max-length"], "300");
    assert.equal(day!.type, "DatePicker");
    assert.equal(day!["min-date"], "2027-01-01");
    assert.equal("max-date" in day!, false, "a bound that is not a day is left out");
  });

  it("maps a short single choice to radio buttons, a long or select one to a dropdown, multiple to checkboxes", () => {
    const opts = (n: number) => Array.from({ length: n }, (_, i) => ({ label: `Option ${i}`, value: `v${i}`, ...(i === 0 ? { description: "first" } : {}) }));
    const [radio, longList, select, boxes] = componentsOf(
      form([
        { key: "a", kind: "options", label: "A", options: opts(3) },
        { key: "b", kind: "options", label: "B", options: opts(8) },
        { key: "c", kind: "options", label: "C", options: opts(3), display: "select" },
        { key: "d", kind: "options", label: "D", options: opts(4), multiple: true, validations: { min: 1, max: 2 } },
      ]),
    );
    assert.equal(radio!.type, "RadioButtonsGroup");
    assert.deepEqual(radio!["data-source"][0], { id: "v0", title: "Option 0", description: "first" });
    assert.equal(longList!.type, "Dropdown");
    assert.equal(select!.type, "Dropdown");
    assert.equal(boxes!.type, "CheckboxGroup");
    assert.equal(boxes!["min-selected-items"], 1);
    assert.equal(boxes!["max-selected-items"], 2);
  });

  it("shows a label that is too long for its component as text above it, never half-asked", () => {
    const label = "Which day of the week suits you best for the visit?";
    const parts = componentsOf(form([{ key: "name", kind: "text_input", label }]));
    assert.deepEqual(parts[0], { type: "TextBody", text: label });
    assert.equal(parts[1]!.label.length, 20);
    assert.ok(parts[1]!.label.endsWith("…"));
  });

  it("refuses a form a Flow cannot express, saying which field and why", () => {
    const options = (n: number) => Array.from({ length: n }, (_, i) => ({ label: `O${i}`, value: `v${i}` }));
    const tooManyChecks = buildFlowJson(form([{ key: "d", kind: "options", label: "D", multiple: true, options: options(21) }]));
    assert.equal(tooManyChecks.ok, false);
    assert.match(tooManyChecks.ok ? "" : tooManyChecks.reason, /field "d".*at most 20/);

    const tooManyDrops = buildFlowJson(form([{ key: "d", kind: "options", label: "D", options: options(201) }]));
    assert.equal(tooManyDrops.ok, false);

    assert.equal(buildFlowJson({ kind: "form", label: "x", flowId: "1" }).ok, false, "no fields to build from");

    // 26 fields with labels too long for their component need two components each: over 50 in all.
    const long = "A label that is much too long to fit";
    const crowded = buildFlowJson(form(Array.from({ length: 26 }, (_, i) => ({ key: `f${i}`, kind: "text_input" as const, label: long }))));
    assert.equal(crowded.ok, false);
    assert.match(crowded.ok ? "" : crowded.reason, /do not fit one screen/);
  });

  it("is deterministic, so the same form always hashes to the same Flow", () => {
    const f = form([{ key: "n", kind: "text_input", label: "Name" }]);
    const a = buildFlowJson(f);
    const b = buildFlowJson(structuredClone(f));
    assert.ok(a.ok && b.ok);
    assert.equal(flowHash(a.json), flowHash(b.json));
    const changed = buildFlowJson(form([{ key: "n", kind: "text_input", label: "Full name" }]));
    assert.ok(changed.ok);
    assert.notEqual(flowHash(a.json), flowHash(changed.json));
  });
});

describe("formFallbackText", () => {
  it("lists the questions and how to answer or leave", () => {
    const text = formFallbackText(form([{ key: "n", kind: "text_input", label: "Your name" }, { key: "e", kind: "text_input", label: "Your email" }]));
    assert.equal(text, "Book a visit\n- Your name\n- Your email\nPlease answer in one message.\nReply cancel to stop.");
  });

  it("offers skip for an optional form", () => {
    assert.match(formFallbackText({ ...form([{ key: "n", kind: "text_input", label: "Name" }]), required: false }), /Optional: reply skip to skip, or cancel to stop\./);
  });
});

describe("parseFlowResponse", () => {
  it("reads the JSON string Meta sends, drops flow_token, and keeps text and lists of text", () => {
    const answers = parseFlowResponse(JSON.stringify({ flow_token: "t", email: "me@example.com", days: ["mon", "tue"], age: 30 }));
    assert.deepEqual(answers, { email: "me@example.com", days: ["mon", "tue"], age: "30" });
  });

  it("also accepts an already parsed object", () => {
    assert.deepEqual(parseFlowResponse({ flow_token: "t", a: "b" }), { a: "b" });
  });

  it("leaves out what a form cannot hold (a file picker's references, nested objects)", () => {
    const answers = parseFlowResponse({ name: "Sam", photo: [{ id: "1", sha256: "x" }], nested: { a: 1 }, ok: true });
    assert.deepEqual(answers, { name: "Sam" });
  });

  it("is undefined for anything that is not an object of answers", () => {
    assert.equal(parseFlowResponse("not json"), undefined);
    assert.equal(parseFlowResponse("[1]"), undefined);
    assert.equal(parseFlowResponse(undefined), undefined);
    assert.equal(parseFlowResponse(42), undefined);
  });
});

describe("publishFlow", () => {
  const args = { accessToken: "tok", businessAccountId: "waba-1", name: "Sentix form abc", json: '{"version":"7.3"}' };

  it("creates and publishes in one call and returns the Flow id", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchImpl = (async (url: unknown, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      return new Response(JSON.stringify({ id: "flow-9", success: true, validation_errors: [] }), { status: 200 });
    }) as typeof fetch;

    assert.equal(await publishFlow({ ...args, fetchImpl }), "flow-9");
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.url, "https://graph.facebook.com/v20.0/waba-1/flows");
    assert.equal((calls[0]!.init!.headers as Record<string, string>).Authorization, "Bearer tok");
    assert.deepEqual(JSON.parse(calls[0]!.init!.body as string), { name: "Sentix form abc", categories: ["OTHER"], flow_json: '{"version":"7.3"}', publish: true });
  });

  it("throws with Meta's status and text when the call fails", async () => {
    const fetchImpl = (async () => new Response("Business not verified", { status: 400 })) as typeof fetch;
    await assert.rejects(publishFlow({ ...args, fetchImpl }), /Flows API returned 400: Business not verified/);
  });

  it("throws with the first validation error and removes the draft", async () => {
    const deleted: string[] = [];
    const fetchImpl = (async (url: unknown, init?: RequestInit) => {
      if (init?.method === "DELETE") {
        deleted.push(String(url));
        return new Response("{}", { status: 200 });
      }
      return new Response(JSON.stringify({ id: "flow-bad", validation_errors: [{ message: "Missing property 'name'.", pointers: [{ path: "screens[0].layout.children[1]" }] }] }), { status: 200 });
    }) as typeof fetch;
    await assert.rejects(publishFlow({ ...args, fetchImpl }), /Meta rejected the Flow: Missing property 'name'\. \(at screens\[0\]\.layout\.children\[1\]\)/);
    assert.deepEqual(deleted, ["https://graph.facebook.com/v20.0/flow-bad"]);
  });

  it("throws when no Flow id comes back", async () => {
    const fetchImpl = (async () => new Response("{}", { status: 200 })) as typeof fetch;
    await assert.rejects(publishFlow({ ...args, fetchImpl }), /no Flow id was returned/);
  });
});

describe("buildFlowJson: prefilled choices", () => {
  it("sends a choice defaultValue as init-value (one id, or a list for checkboxes) and ignores unknown ids", () => {
    const opts = (n: number) => Array.from({ length: n }, (_, i) => ({ label: `Option ${i}`, value: `v${i}` }));
    const parts = componentsOf(
      form([
        { key: "a", kind: "options", label: "A", options: opts(3), defaultValue: "v1" },
        { key: "b", kind: "options", label: "B", options: opts(4), multiple: true, defaultValue: ["v0", "v2", "nope"] },
        { key: "c", kind: "options", label: "C", options: opts(3), display: "select", defaultValue: "v2" },
        { key: "d", kind: "options", label: "D", options: opts(3), defaultValue: "nope" },
      ]),
    );
    const byName = (name: string) => parts.find((p) => p.name === name)!;
    assert.equal(byName("a")["init-value"], "v1");
    assert.deepEqual(byName("b")["init-value"], ["v0", "v2"]);
    assert.equal(byName("c")["init-value"], "v2");
    assert.ok(!("init-value" in byName("d")));
  });
});
