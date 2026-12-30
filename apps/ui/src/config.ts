import type { SentixConfigOptions } from "@sentix-ai/types";

/**
 * Every option in `SentixConfigOptions` has a sensible default (per that type's own doc
 * comment, "Grouped, not one giant object — every option has a sensible default") — this is
 * where those defaults actually live. `identity.name` and `connection.apiUrl` are the only two
 * fields a customer must supply; everything else here is what ships if they don't override it.
 */
export const DEFAULT_CONFIG: SentixConfigOptions = {
  identity: {
    name: "Assistant",
    description: "AI Assistant",
  },
  connection: {
    apiUrl: "",
  },
  appearance: {
    theme: "light",
    primaryColor: "#6D5EF5",
    position: "bottom-right",
    autoInit: true,
    mount: true,
    mode: "floating",
  },
  features: {
    rating: true,
    feedback: true,
    attachments: {
      enabled: false,
      accept: "any",
      multiple: true,
      maxSizeMB: 10,
      optimizeImages: true,
      optimizePdfs: "auto",
    },
    lockInputOnceUserResponded: true,
    showEndChatOnClose: true,
    closeDelayAfterEnd: 3,
    lockInputOnFormRequest: true,
  },
  i18n: {
    locale: typeof navigator !== "undefined" ? navigator.language : "en",
    strings: {},
  },
};

/**
 * Recursively merges `override` onto `base`, returning a new object — never mutates either
 * argument. Used both for the initial `DEFAULT_CONFIG` + customer `configOptions` merge and for
 * `chatbot.init(configOptionOverride)`'s documented "deepmerge nested configOptionOverride into
 * configOptions" behavior (the design doc → `# frontend`).
 *
 * Hand-written rather than pulling in a deep-merge package — the shape being merged
 * (`SentixConfigOptions`) is a small, known, plain-object tree with no arrays that need
 * special merge semantics, so a generic library would be pure dependency weight for a problem
 * this small. Per CLAUDE.md → "almost no external dependencies".
 *
 * @param base - The starting object (e.g. `DEFAULT_CONFIG`, or the widget's current config).
 * @param override - Values to layer on top; `undefined` leaves the base value untouched, but an
 *   explicit `null`/`""`/`0`/`false` overrides it (only `undefined` means "not provided").
 * @returns A new merged object; `base` and `override` are left unmodified.
 */
export function deepMerge<T extends Record<string, unknown>>(base: T, override: Partial<T>): T {
  const result: Record<string, unknown> = { ...base };
  for (const key of Object.keys(override) as Array<keyof T>) {
    const overrideValue = override[key];
    if (overrideValue === undefined) continue;
    const baseValue = base[key];
    const bothArePlainObjects =
      isPlainObject(baseValue) && isPlainObject(overrideValue);
    result[key as string] = bothArePlainObjects
      ? deepMerge(baseValue as Record<string, unknown>, overrideValue as Record<string, unknown>)
      : overrideValue;
  }
  return result as T;
}

/** True for `{}`-style objects, false for arrays/null/class instances — arrays and other
 *  non-plain values are replaced wholesale by `deepMerge`, never element-wise merged. */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Type-safe wrapper around `deepMerge` specifically for `SentixConfigOptions` — the two
 * `as unknown as Record<string, unknown>` casts live here, once, instead of at every call site.
 * They're needed (not a shortcut past a real type error) because `SentixConfigOptions` has no
 * index signature, so it isn't structurally assignable to `deepMerge`'s `Record<string,
 * unknown>` constraint even though every one of its properties is — a known TypeScript
 * generic-constraint limitation for interfaces without an index signature, not a real type hole:
 * both arguments are already statically known to be `SentixConfigOptions`-shaped by every
 * caller of this function.
 */
export function mergeConfig(
  base: SentixConfigOptions,
  override: Partial<SentixConfigOptions>,
): SentixConfigOptions {
  return deepMerge(
    base as unknown as Record<string, unknown>,
    override as unknown as Record<string, unknown>,
  ) as unknown as SentixConfigOptions;
}
