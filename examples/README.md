# Examples

Three small, runnable examples. Each one is a plain Node script (`server.js`) plus one HTML page
(`index.html`). No build step, no framework. Node 22.5 or newer.

| Example | What it shows | Needs a key? | Run it |
|---|---|---|---|
| [`guided-faq`](guided-faq) | A menu bot with no AI: menu, typed questions, a validated answer, a bit of code | No | `node examples/guided-faq/server.js` |
| [`guided-orders`](guided-orders) | Login from the page (`setAuth`), a login-only branch, a list built from the visitor's own data | No | `node examples/guided-orders/server.js` |
| [`ai-assistant`](ai-assistant) | An AI agent with two tools, one of which shows a form | Optional | `node examples/ai-assistant/server.js` |

Then open <http://localhost:3000>. Set `PORT=4000` to use another port.

From the repo root there are shortcuts: `npm run example:faq`, `npm run example:orders`,
`npm run example:ai`. The repo needs `npm install` and `npm run build && npm run package` once, so the
widget bundle exists.

`ai-assistant` works offline with a scripted stand-in for a model. For a real one:

```bash
npm install @ai-sdk/openai
OPENAI_API_KEY=sk-... node examples/ai-assistant/server.js
```

## Using an example in your own project

```bash
mkdir my-bot && cd my-bot
npm init -y && npm pkg set type=module
npm install sentix-ai ai zod          # `ai` and `zod` only for the AI example
```

Copy the example folder and `serve.js` next to it, then run it. `serve.js` is about 50 lines of
plain `node:http`: it serves `index.html`, serves the widget file from the installed package, and
mounts the bot under `/api`. In your own server you only need the last part, for example
`app.use("/api", bot.handler)`.
