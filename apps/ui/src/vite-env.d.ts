/// <reference types="vite/client" />

/** `dev-main.ts`'s own opt-in real-backend switch — see that file's doc comment. Never read
 *  outside dev-only files; the shipped `chatbot.js` bundle (built from `src/index.ts`) never
 *  references `import.meta.env` at all. */
interface ImportMetaEnv {
  readonly VITE_API_URL?: string;
  /** `"1"` when started with `npm run dev:guided`: the backend is the LLM-free guided server. */
  readonly VITE_GUIDED?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
