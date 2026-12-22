import type { ChatbotServerConfig } from "./backend-config.js";

/**
 * One shape both Mounted (returns a request handler the customer wires into their own
 * router) and Standalone (starts its own listener) conform to. The Mounted handler's exact
 * runtime shape (Express RequestHandler vs a Next.js route handler vs raw http.RequestListener)
 * is a Phase 3/4 implementation choice, not fixed here — kept generic on purpose.
 */
export interface HostingAdapter<THandler = unknown> {
  createHandler(config: ChatbotServerConfig): THandler;
}
