---
name: create-flow
description: Scaffold a guided-mode conversation flow (a GuidedFlow menu tree for createSentixGuidedServer) from a description of the branches, the questions to ask, the files to collect and which steps need a login.
---

# Create a guided flow

Scaffolds a `GuidedFlow` for `createSentixGuidedServer` (`sentix-ai/guided`): a fixed menu tree with
no LLM. Read `packages/types/src/guided-flow.ts` before generating anything. It is short, and the
exact field semantics (`targets`, option `set`, `requiresAuth`, `ActionResult`) matter enough that
this skill must never paraphrase them from memory. Skim `apps/api/src/dev-guided-flow.ts` too: it
is a worked, tested example of every node kind, and the generated flow should read like it.

Guided mode is for bots that must cost nothing per message and must never improvise. If the
caller wants free-form answers or tool calling, that is `createSentixServer`, not this.

## Before generating, ask

1. **The main menu.** What are the 3 to 6 top-level entries a visitor picks from? For each: a
   short label, an optional one-line description (shown muted under the label), and a few
   keywords visitors might type instead of tapping (`phrases`).
2. **For each branch, how does it end?** Information only (an `end` node), a question to answer
   (`ask`), files to collect (`attach`), a place to share (`locate`, saved as
   `{ latitude, longitude }` in `ctx.fields`), or something to run against the caller's own system
   (`action`)?
3. **Which branches need a login?** (`requiresAuth: true`.) If any, the flow needs
   `authRequired: { text, linkLabel, linkUrl }` (optional `reshow: false` = login link only, no menu
   under it; `newTab: false` = same tab), and the deployment needs a `verifyAuth` that
   returns a user with a stable `id`. Anonymous visitors are allowed everywhere else.
4. **Lists built at runtime?** (a user's orders, appointments, ...) These come from an `action`
   returning `options`, each with `set: { someId }` so the next node knows which one was picked.
5. **Files.** Which types (`accept`), how many, the size limit? Should several photos be merged
   into one picture (`combine`)? Can the visitor skip?
6. **Questions.** For each `ask`: the field key (`save`), the input type (`text`, `mobile`,
   `email`, ...), whether it is optional (`required: false`), and what makes an answer invalid:
   prefer the declarative `validations` (`pattern` matching the whole answer, `min`, `max`,
   `minLength`, `maxLength`, ...), which the widget and the server both enforce; use the `validate`
   message only for rules code must decide. Built-in types (`email`, `mobile`, `tel`) already carry
   their own pattern.
   For a pick from a long list, use a `message` node with `display: "select"` (and `searchable`);
   for several picks, `multiple: true` with `save` and `next`. Upload limits go in
   `validations: { min, max, maxSizeMB }` (there is no `maxFiles` any more).
   Also ask: does any question deserve a muted `hint` line (an example, why it is asked), and can an
   answer be prefilled (`defaultValue`, which must pass the same `validations`; a single-choice
   `message` with one gets a Confirm button)? `hint` is accepted on `message`, `end`, `attach`, `locate`,
   `ask` (as `input.hint`) and `ActionResult`.
7. **Text style.** Message text is Markdown plus `[text]{.class}` spans (`muted`, `red`, `green`,
   `blue`, `badge`, combinable, e.g. `[Paid]{.badge .green}`) and `#`/`##`/`###` headings. Use colour
   only where it carries meaning; never write HTML or other classes (they are dropped). Details:
   FEATURES.md "Rich text in messages".
8. **Where the file should go.** Default suggestion: `flows/<name>.ts` in the calling project.

## What to generate

```ts
import type { GuidedFlow } from "sentix-ai/types";

/** The shape of the signed-in user `verifyAuth` returns. Only needed when a node uses
 *  requiresAuth or a callback reads ctx.authUser. `id` must be stable per person. */
export interface <Name>User {
  id: string;
}

export const <name>Flow: GuidedFlow<<Name>User> = {
  start: "start",
  // Shown (after "Sorry, I couldn't get that") when typed text matches nothing. Usually the menu.
  onUnmatched: "start",
  // Only when some node sets requiresAuth.
  authRequired: { text: "<why log in>", linkLabel: "Log in", linkUrl: "<https url or /path>" },
  nodes: {
    start: {
      kind: "message",
      text: "<greeting>",
      options: [
        // label: unique in this node (case-insensitive), it comes back as the user's message.
        // value: unique in this node, never "__menu__", "__skip__" or "__start__".
        { label: "<label>", value: "<value>", description: "<muted line>", next: "<node id>", phrases: ["<keyword>"] },
      ],
    },
    // ... one entry per node, each `next`/`skip.next`/`targets` entry naming a node that exists
  },
};
```

Rules the generated flow must follow. `validateFlow`, which `createSentixGuidedServer` runs at startup,
catches most structural mistakes (unknown node ids, dead ends, duplicate labels or values,
unreachable nodes, `requiresAuth` without `authRequired`), so a wrong flow fails fast; the rest
(confirm steps, no secrets in messages) is on the author:

- Every node a visitor can reach leaves them somewhere: a `message` has options, an `end` offers
  the way back (`next`, default the start). There is always a built-in "Main menu" choice too.
- Every `action` and `attach` node, and every `message` whose `options` is a function, lists its
  possible next nodes in `targets` (use `[]` when it only shows text and the menu). This keeps the
  unreachable-node check on.
- An `action` runs only after a tap or an answered question, never from typed text, so put the side
  effect in an `action` behind a confirm step (a `message` with "Yes" / "No"), not in a node the
  visitor can reach by typing a keyword.
- Callbacks throw freely: the engine shows a generic apology and never shows the error text. Do not
  put secrets or internal ids in messages you return.
- `ctx.fields` is saved in the `Store`: JSON-compatible values only.
- Keep texts plain. The widget renders text and the option / link-button / input blocks, not HTML.

Finish by generating a test next to the flow, modelled on `apps/api/src/dev-guided-flow.test.ts`:
`validateFlow(flow)` passes, and each branch is walked through `GuidedEngine` (or `createSentixGuidedServer`
over HTTP, as `guided-server.test.ts` does) with one assertion per branch.

## Pictures and video (ask when relevant)

Ask whether a node should show pictures or a video. Add `media: [{ type: "image" | "video", url, caption?, poster?, fallback? }]` to the
`message` node (or `media` in an action's result): `https` addresses only, at most 10 per node, a caption on each picture, a
`fallback` text on anything important. See `guides/images-and-video.md`.

## Language and notifications (ask when relevant)

- **Several languages?** Ask which. Then make every user-visible string a function of `ctx` (`Localizable`: `text`,
  `hint`, `prompt`, `skip.label`, `authRequired.text` / `linkLabel`, option labels), keep option `value`s
  language-independent, add `phrases` in each script, and pass `strings` as a function. See
  `guides/localising-a-guided-flow.md`.
- **Does the page need to know something** (language changed, user signed out)? Return
  `signals: [{ name, payload }]` from the action; built-in `sentix.*` names are applied by the widget only when the
  host lists them in `features.signals.builtIn`.

## After generating

Follow `CLAUDE.md` → `## Every code change`: changelog entry, README update if this flow is part of
a documented example, and a point-by-point check against what was asked: every branch, login rule,
file request and question named above must be confirmed present, not assumed. Remind the caller to
set `features.startOnOpen: true` on the widget so the first menu appears when the chat opens.
