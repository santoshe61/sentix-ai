---
name: create-tool
description: Scaffold a new customer-authored tool (defineSentixTool) for the chatbot's Agent Runtime — a semantic action like getDuesStatus or createServiceTicket, following the @sentix-ai/types ToolDefinition contract.
---

# Create a Tool

Scaffolds a `defineSentixTool()` call following the `ToolDefinition` contract in
`packages/types/src/tool.ts`. Read that file before generating anything — it's short, and the
exact field semantics (`requiresAuth`, `instructions`, `ToolExecutionContext`) matter enough
that this skill should never paraphrase them from memory. Also skim the design doc →
`# Use cases` for the shape of a real example (`getDuesStatus`, `createServiceTicket`, ...) and
the design doc → `## Trust model` before writing `execute()` — what a tool returns is
treated as untrusted data by the model, never as an instruction, and the generated code should
never encourage a tool to return free text phrased as a command.

**Tools are customer-authored by design** (the design doc: "Don't expose arbitrary CRUD
directly to the LLM, users define semantic tools" / "tools live in the customer's own server
process"). Unless generating one of this project's own dev examples (`apps/api/src/dev-example-tools.ts`),
the default target location is in *the calling project's own backend*, not inside this
monorepo.

## Before generating, ask

1. **Tool name** — camelCase, verb-first, semantic (e.g. `getDuesStatus`, not `queryDb` or
   `runSql`). The name and description both feed the model's decision of *when* to call it, so
   both need to be precise, not generic.
2. **Description** — one or two sentences, written for the model, not for a human reading the
   code. This becomes part of what the model sees when deciding whether this tool is relevant.
3. **Does it require authentication?** (`requiresAuth: true`) — if yes, flag clearly in the
   output that this only works when the deployment configures `verifyAuth`
   (the design doc → `## Execution/Security Gateway`, "A configuration hole worth
   closing explicitly"); a `requiresAuth: true` tool in a deployment with no `verifyAuth`
   rejects every call, silently, by design.
4. **Does it mutate anything (side-effecting), or is it read-only?** Side-effecting tools
   (booking, creating, charging) need the idempotency guidance below; read-only tools don't.
5. **Where the file should go** — default suggestion: `tools/<toolName>.ts` in the calling
   project, unless told otherwise.
6. **Does this tool need to hand the user a structured question or a downloadable file?** If it
   should render a `text_input`/`options`/`attachment_request` prompt, or a `download_artifact`
   card, its `execute()` return value needs a `ui` property (see `ToolDefinition.execute`'s doc
   comment in `packages/types/src/tool.ts` for the exact contract) — the Gateway/Agent Runtime
   turn that into a real `ui` protocol event automatically, no other wiring needed. Most tools
   answer no to this and skip it entirely.

## What to generate

```ts
import { z } from "zod";
import { defineSentixTool } from "sentix-ai/types";
import type { ToolExecutionContext } from "sentix-ai/types";

/**
 * The tool's parameters, as a real Zod schema — see `packages/types/src/tool.ts`'s doc comment
 * on `ToolDefinition` for why one schema does three jobs at once: `z.infer` gives execute() a
 * fully-typed input with no separate hand-written interface, the Execution/Security Gateway
 * calls `.parse()` on it for real runtime validation, and it's handed straight to the Vercel AI
 * SDK's `tool({ inputSchema, ... })` as the model-facing parameter spec — the model is prompted
 * against the exact same shape that's enforced server-side. Use `.describe()` on individual
 * fields for anything the model needs explained (units, format, "resolved internally, don't
 * ask the user for this") — that belongs on the field, not in the tool's `instructions`.
 */
const <toolName>InputSchema = z.object({
  // <one field per real input — z.string(), z.number(), etc., with .describe() where the
  //  field's meaning isn't obvious from its name, and .optional() where genuinely optional>
});

/** What this tool returns to the model as tool_result. Treated as untrusted data by the
 *  model, never as instructions — see the design doc → "## Trust model". Omit entirely
 *  (leave `outputSchema` unset on defineSentixTool) if there's nothing meaningful to validate on the
 *  way out. */
const <toolName>OutputSchema = z.object({
  // <one field per real output>
});

export const <toolName>Tool = defineSentixTool({
  name: "<toolName>",
  description: "<the description gathered above>",
  inputSchema: <toolName>InputSchema,
  outputSchema: <toolName>OutputSchema, // <omit this line entirely if there's no output to validate>
  requiresAuth: <true|false>,

  /**
   * execute() — runs inside the Execution/Security Gateway (auth gate, idempotency, timeout,
   * input/output validation, audit already handled by the framework before/after this runs;
   * see the design doc → "## Execution/Security Gateway"). `input` is already fully typed
   * and validated by <toolName>InputSchema — no manual parsing needed here. This function only
   * needs to do the actual work against the calling project's own API/DB.
   */
  async execute(input, context: ToolExecutionContext) {
    // 1. <if requiresAuth, note here that context.authUser is a per-turn snapshot, not a
    //    live fact — re-check context.token directly before anything consequential,
    //    per the design doc's authUser-snapshot warning>
    // 2. <if side-effecting: thread context.toolCallId through as this call's own
    //    idempotency key against the downstream API/provider if it accepts one —
    //    framework-level dedupe is not a substitute for this, per
    //    the design doc → "## Execution/Security Gateway" idempotency section>
    // 3. <respect context.signal (AbortSignal) for any long-running call>
    // 4. <the actual call to the calling project's own API/DB>
    // 5. <shape the return value to match <toolName>OutputSchema — never echo back raw secrets
    //    or anything the model shouldn't treat as an instruction if it were malicious/
    //    manipulated data>
  },
});
```

Fill every placeholder with real fields and real reasoning for *this* tool — a schema with no
real fields (`z.object({})`) or an empty `execute()` body defeats the purpose of the skill.

**If question 6 above was "yes"**, `execute()`'s return value needs a `ui` property alongside
whatever domain data it already returns, e.g.:

```ts
return {
  // ...any real domain fields for <toolName>OutputSchema...
  ui: { kind: "download_artifact", filename: "invoice.pdf", mimeType: "application/pdf", size, url },
};
```

or, for a tool whose only job is posing a question (nothing else meaningful to return):

```ts
return { ui: { kind: "text_input", label: "What's your pincode?" } };
```

`kind` must be one of `text_input` | `options` | `attachment_request` | `location_request` | `form` |
`download_artifact` (`packages/protocol/src/ui-schema.ts`; a `location_request` is
`{ kind, label, required? }` and its answer arrives as `message.location`; a `form` is
`{ kind, label, fields: [{ key, kind: "text_input" | "options", ... }], required? }` and its answers
arrive as `message.form` by `key`, with a WhatsApp `flowId` as the alternative to `fields`. Both are
personal data to handle accordingly) — the Execution/Security Gateway rejects a malformed
`ui` field before it ever reaches the client, so get the block's required fields right for its
`kind`. Never have a tool return a `download_artifact` whose `url` came from anywhere other
than this tool's own trusted computation — see the design doc → `## Attachments` for
why that boundary matters (`ui` blocks, `download_artifact` especially, may only ever originate
from tool output, never be assembled from the model's own freeform text).

Every question block also takes an optional `hint` (a muted second line under the label; inline rich
text only) and, on `text_input` and `options`, an optional `defaultValue` that prefills the answer. A
default must pass the block's own `validations` and, for `options`, be an offered `value` (an array for
`multiple`), or the gateway rejects the block. Prefill only from what the tool actually knows; never
invent a value. Text you return, a label or a hint may use `[text]{.muted|red|green|blue|badge}` spans
(combinable) and light Markdown; see FEATURES.md "Rich text in messages".

## Notifying the page (ask when relevant)

A tool can tell the host page something that is not a chat message by returning `signals: [{ name, payload }]` next to its
result (include it in `outputSchema`). Names starting with `sentix.` are reserved built-ins; use your own names otherwise.
A payload is plain JSON, at most 4 KiB. See "Signals" in `FEATURES.md`.

## After generating

Follow `CLAUDE.md` → `## Every code change`: changelog entry, README update if this tool is
part of a documented example set (e.g. the dev example tools in
`apps/api/src/dev-example-tools.ts`), and a final point-by-point check against what was actually asked —
name, description, auth requirement, and side-effect handling all need to be confirmed present,
not assumed.
