import type { MediaProvider } from "@sentix-ai/types";

/**
 * Video providers whose pages the widget can show as an embedded player.
 *
 * The widget never puts the address a flow gave it into an `<iframe>`. It reads the video's id
 * from that address with a strict pattern and builds the player address itself, on the provider's
 * own player host. A provider is therefore a small, reviewable table entry:
 *
 * - `hosts`: every host the entry may touch, both the hosts of the pages it recognises and the
 *   host of the player it builds. A page on any other host never matches, and an `embedUrl` that
 *   returns an address on a host outside this list is refused (see `resolveEmbed`), so a faulty
 *   or malicious provider function cannot embed an arbitrary page.
 * - `embedUrl(url)`: given the parsed page address, the player address (https), or `null` when
 *   the address is not a video this provider can play.
 * - `posterUrl(url)` (optional): a picture to show before the visitor presses play, when the flow
 *   gave none. Same rules as the player address: `https`, no credentials, on one of `hosts`.
 *
 * A host page can add providers (a self-hosted player, another service) or replace a built-in one
 * (same `id`) through the widget's `media.providers` setting.
 */

const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;
const VIMEO_ID = /^\d{1,12}$/;

/** Reads the video id out of a YouTube page address, or `null` when it is not a valid one. */
function youtubeId(url: URL): string | null {
  let id: string | null = null;
  if (url.hostname === "youtu.be") {
    id = url.pathname.split("/")[1] ?? null;
  } else if (url.pathname === "/watch") {
    id = url.searchParams.get("v");
  } else {
    const match = /^\/(?:embed|shorts|live)\/([^/]+)/.exec(url.pathname);
    id = match ? match[1] : null;
  }
  return id !== null && YOUTUBE_ID.test(id) ? id : null;
}

/**
 * YouTube: watch pages, short links, shorts and existing embed links, played through the
 * privacy-enhanced host. `i.ytimg.com` is listed because the thumbnail comes from there.
 */
const youtube: MediaProvider = {
  id: "youtube",
  hosts: ["youtube.com", "www.youtube.com", "m.youtube.com", "youtu.be", "youtube-nocookie.com", "www.youtube-nocookie.com", "i.ytimg.com"],
  embedUrl(url) {
    const id = youtubeId(url);
    return id === null ? null : `https://www.youtube-nocookie.com/embed/${id}`;
  },
  posterUrl(url) {
    const id = youtubeId(url);
    return id === null ? null : `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;
  },
};

/** Vimeo: `vimeo.com/<id>` pages and `player.vimeo.com/video/<id>` links. */
const vimeo: MediaProvider = {
  id: "vimeo",
  hosts: ["vimeo.com", "www.vimeo.com", "player.vimeo.com"],
  embedUrl(url) {
    const match = /^\/(?:video\/)?(\d+)(?:\/|$)/.exec(url.pathname);
    return match && VIMEO_ID.test(match[1]) ? `https://player.vimeo.com/video/${match[1]}` : null;
  },
};

/** The providers the widget knows without any setting. */
export const BUILTIN_MEDIA_PROVIDERS: readonly MediaProvider[] = [youtube, vimeo];

/**
 * The providers to try, in order: the host's own first, then the built-in ones. A host provider
 * with the same `id` as a built-in one replaces it.
 *
 * @param custom Providers from the widget's `media.providers` setting.
 * @returns The ordered list.
 */
export function mergeMediaProviders(custom: readonly MediaProvider[] = []): MediaProvider[] {
  const replaced = new Set(custom.map((provider) => provider.id));
  return [...custom, ...BUILTIN_MEDIA_PROVIDERS.filter((provider) => !replaced.has(provider.id))];
}

/**
 * Whether `host` is `allowed` or a subdomain of it (`cdn.example.com` is covered by `example.com`).
 *
 * @param host A lower-case host name.
 * @param allowed A lower-case host name from `media.allowedHosts`.
 */
function hostMatches(host: string, allowed: string): boolean {
  return host === allowed || host.endsWith(`.${allowed}`);
}

/**
 * Whether a media address may be shown at all, given the host page's optional `media.allowedHosts`.
 * With no list, any `https` host is allowed (the protocol already requires `https`).
 *
 * @param url The media or poster address.
 * @param allowedHosts The host page's list, if any.
 * @returns `true` when it may be loaded.
 */
export function isMediaHostAllowed(url: string, allowedHosts: readonly string[] | undefined): boolean {
  if (allowedHosts === undefined) return true;
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return false;
  }
  return allowedHosts.some((allowed) => hostMatches(host, allowed.trim().toLowerCase()));
}

/** A video address the widget can play in an embedded player. */
export interface ResolvedEmbed {
  /** The provider that recognised the address. */
  providerId: string;
  /** The player address the widget builds, always `https`, on one of the provider's own hosts. */
  embedUrl: string;
  /** A thumbnail the provider supplied, already checked like `embedUrl`; absent when it has none. */
  posterUrl?: string;
}

/**
 * The provider's own thumbnail for a page address, when it has one and it passes the same checks as
 * a player address (`https`, no credentials, host in the provider's list). A provider that throws
 * or returns anything else simply has no thumbnail.
 */
function safePoster(provider: MediaProvider, page: URL, hosts: readonly string[]): { posterUrl?: string } {
  if (typeof provider.posterUrl !== "function") return {};
  try {
    const built = provider.posterUrl(page);
    if (typeof built !== "string") return {};
    const poster = new URL(built);
    const ok = poster.protocol === "https:" && poster.username === "" && poster.password === "" && hosts.includes(poster.hostname.toLowerCase());
    return ok ? { posterUrl: poster.href } : {};
  } catch {
    return {};
  }
}

/**
 * Finds the provider that recognises `url` and the player address it builds, or `null` when none
 * does (then the video is treated as a plain video file).
 *
 * The result is checked: it must be an `https` address with no credentials, on a host that is in
 * the provider's own `hosts` list. A provider that throws, or returns anything else, is skipped.
 *
 * @param url The video's address (already checked as an `https` media URL by the protocol).
 * @param providers The ordered providers, from `mergeMediaProviders`.
 * @returns The embed, or `null`.
 */
export function resolveEmbed(url: string, providers: readonly MediaProvider[]): ResolvedEmbed | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  for (const provider of providers) {
    const hosts = provider.hosts.map((h) => h.toLowerCase());
    if (!hosts.includes(host)) continue;
    let built: unknown;
    try {
      built = provider.embedUrl(parsed);
    } catch {
      continue;
    }
    if (typeof built !== "string") continue;
    let player: URL;
    try {
      player = new URL(built);
    } catch {
      continue;
    }
    const playerOk = player.protocol === "https:" && player.username === "" && player.password === "" && hosts.includes(player.hostname.toLowerCase());
    if (!playerOk) continue;
    return { providerId: provider.id, embedUrl: player.href, ...safePoster(provider, parsed, hosts) };
  }
  return null;
}
