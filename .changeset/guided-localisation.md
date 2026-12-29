---
"sentix-ai": minor
---

Guided mode can follow the user's language. `strings` can be a function called every turn (`({ locale, authUser, conversationId }) => Partial<GuidedStrings>`). Every piece of flow text (`message.hint`, `ask.prompt` and `input`, `attach.prompt` / `hint` / `skip.label`, `locate.prompt` / `hint`, `end.text` / `hint`, `authRequired.text` / `linkLabel`) can be a function of the turn's context. New `commands` option adds your own "back to the start" phrases. New `describeIssue` hook words the message of an answer that broke its question's own rules (a minimum length, a pattern, a file limit) per turn, from the issue's stable `code` and its `limit`. On WhatsApp, `resolveLocale(phone)` gives the turn a language, and `words(context)` translates the channel's own words (list button, "Reply with a number.", skip / ok / cancel, form and file instructions); a reply is read against the translated word and the English one. See `guides/localising-a-guided-flow.md`.
