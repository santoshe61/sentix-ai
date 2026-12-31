/**
 * The primary language of a BCP-47 style locale tag, lower-cased: `hi-IN` becomes `hi`, `pa_Guru`
 * becomes `pa`, `EN` becomes `en`. Hosts use it to pick a catalog or a `strings` table from the
 * `locale` a turn carries, which may be a full browser tag such as `en-GB`. Every host would
 * otherwise write this same split, so it is shared.
 *
 * @param tag A locale tag (for example `ctx.locale`, `navigator.language`), or anything else.
 * @returns The part before the first `-` or `_`, lower-cased, or `undefined` when `tag` is not a
 *   string or has no leading language part (empty, or starts with a separator).
 */
export function primaryLanguage(tag: unknown): string | undefined {
  if (typeof tag !== "string") return undefined;
  const primary = tag.trim().split(/[-_]/, 1)[0]?.toLowerCase();
  return primary ? primary : undefined;
}
