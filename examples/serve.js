/**
 * Tiny helper shared by the examples: one Node server that
 *
 *   - serves the example's `index.html` at `/`,
 *   - serves the chat widget bundle from the installed `sentix-ai` package at `/sentix.js`,
 *   - mounts the Sentix handler under `/api` (the widget's `connection.apiUrl` is just "/api").
 *
 * Because the page and the API share one origin there is no CORS to set up. It is plain
 * `node:http` on purpose: your own server does the same thing with `app.use("/api", bot.handler)`.
 */
import http from "node:http";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";

/**
 * Starts the example server.
 *
 * @param {object} options
 * @param {string} options.name - Shown in the startup log line.
 * @param {string} options.dir - The example's folder (pass `import.meta.dirname`); `index.html` lives there.
 * @param {(req: http.IncomingMessage, res: http.ServerResponse) => void} options.handler - `bot.handler`.
 * @param {number} [options.port] - Defaults to `PORT` or 3000.
 */
export function startExample({ name, dir, handler, port = Number(process.env.PORT ?? 3000) }) {
  // The widget script ships inside the npm package as dist/sentix.min.js.
  let widgetPath;
  try {
    widgetPath = createRequire(import.meta.url).resolve("sentix-ai/dist/sentix.min.js");
  } catch {
    console.error('Could not find the widget bundle. Run "npm run package" once in the repo root (or "npm install sentix-ai" in your own project).');
    process.exit(1);
  }
  const indexPath = path.join(dir, "index.html");

  http
    .createServer(async (req, res) => {
      const url = req.url ?? "/";

      // Everything under /api goes to Sentix, which routes at its own root (/chat, /handshake, ...).
      if (url === "/api" || url.startsWith("/api/") || url.startsWith("/api?")) {
        req.url = url.slice("/api".length) || "/";
        return handler(req, res);
      }

      try {
        if (url === "/" || url.startsWith("/?")) {
          res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
          return res.end(await readFile(indexPath));
        }
        if (url === "/sentix.js") {
          res.writeHead(200, { "content-type": "text/javascript; charset=utf-8" });
          return res.end(await readFile(widgetPath));
        }
      } catch (error) {
        res.writeHead(500, { "content-type": "text/plain" });
        return res.end(`Could not read a file: ${error.message}`);
      }
      res.writeHead(404, { "content-type": "text/plain" });
      res.end("Not found");
    })
    .listen(port, () => console.log(`${name} is running: open http://localhost:${port}`));
}
