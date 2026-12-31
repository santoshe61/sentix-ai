import { createContext, h } from "preact";
import { useContext, useEffect, useMemo, useState } from "preact/hooks";
import type { MediaBlock } from "@sentix-ai/protocol";
import type { SentixConfigOptions } from "@sentix-ai/types";
import { isMediaHostAllowed, mergeMediaProviders, resolveEmbed } from "../media-providers.js";
import { safeLinkUrl } from "../link-url.js";
import { CloseIcon } from "./icons.js";

/**
 * The widget's `media` setting (`SentixConfigOptions.media`), made available to every
 * `MediaCard` without passing it through each component in between.
 */
export const MediaConfigContext = createContext<SentixConfigOptions["media"]>(undefined);

interface MediaCardProps {
  block: MediaBlock;
  /** `i18n.strings`: `mediaLoadFailed`, `mediaOpen`, `mediaPlay`, `mediaClose`, `mediaBlocked`. */
  strings?: Record<string, string>;
}

/** A play triangle in a circle, drawn inline (no icon dependency). */
function PlayIcon() {
  return (
    <svg width="44" height="44" viewBox="0 0 48 48" aria-hidden="true">
      <circle cx="24" cy="24" r="23" fill="rgba(0,0,0,.55)" />
      <path d="M19 15.5v17l14-8.5z" fill="#fff" />
    </svg>
  );
}

/**
 * Shows one `media` block: a picture (tap to see it larger), a video file with its own controls,
 * or an embedded player for a recognised video service.
 *
 * Safety rules, all enforced here and not trusted from the flow:
 * - The address is the protocol's `https` media URL; with `media.allowedHosts` set, a host outside
 *   it is not loaded at all and a plain link is shown instead.
 * - An embedded player's address is built by the widget from a strict parse of the video id
 *   (`media-providers.ts`); the address the flow gave is never put in the `<iframe>`.
 * - A third-party player is created only after the visitor taps it (click to load), so nothing
 *   from that service is contacted before then.
 * - A video never starts by itself (`preload="none"`, no `autoplay`).
 * - When the media cannot load, the caption and a safe link are shown instead.
 */
export function MediaCard({ block, strings }: MediaCardProps) {
  const config = useContext(MediaConfigContext);
  const providers = useMemo(() => mergeMediaProviders(config?.providers), [config?.providers]);
  const [failed, setFailed] = useState(false);
  const [lightbox, setLightbox] = useState(false);
  const [playing, setPlaying] = useState(false);

  const allowed = isMediaHostAllowed(block.url, config?.allowedHosts);
  const embed = block.type === "video" && allowed ? resolveEmbed(block.url, providers) : null;
  // The flow's own poster wins; a recognised video service's thumbnail fills in when it gave none.
  // Both go through `media.allowedHosts` like any other picture.
  const posterCandidate = block.poster ?? embed?.posterUrl;
  const poster = posterCandidate !== undefined && isMediaHostAllowed(posterCandidate, config?.allowedHosts) ? posterCandidate : undefined;
  const link = safeLinkUrl(block.url);

  // Escape closes the larger picture.
  useEffect(() => {
    if (!lightbox) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape") setLightbox(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [lightbox]);

  /** What shows when the media cannot be shown or failed to load: the words and a safe link. */
  const fallbackCard = (message: string) => (
    <div class="sentix-card sentix-media-fallback">
      {block.caption ? <div class="sentix-media-caption">{block.caption}</div> : null}
      <div class="sentix-card-hint">{message}</div>
      {link ? (
        <a href={link} target="_blank" rel="noopener noreferrer" class="sentix-link-text">
          {strings?.mediaOpen ?? "Open"}
        </a>
      ) : null}
    </div>
  );

  if (!allowed) return fallbackCard(strings?.mediaBlocked ?? "This media can't be shown here.");
  if (failed) return fallbackCard(strings?.mediaLoadFailed ?? "This media couldn't be loaded.");

  const caption = block.caption ? <div class="sentix-media-caption">{block.caption}</div> : null;

  if (block.type === "image") {
    return (
      <figure class="sentix-media">
        <button type="button" class="sentix-media-open" onClick={() => setLightbox(true)} aria-label={block.caption ?? strings?.mediaOpen ?? "Open"}>
          <img class="sentix-media-img" src={block.url} alt={block.caption ?? ""} loading="lazy" referrerpolicy="no-referrer" onError={() => setFailed(true)} />
        </button>
        {caption}
        {lightbox ? (
          <div class="sentix-lightbox" role="dialog" aria-modal="true" onClick={() => setLightbox(false)}>
            <button type="button" class="sentix-lightbox-close" aria-label={strings?.mediaClose ?? "Close"} onClick={() => setLightbox(false)}>
              <CloseIcon size={20} color="#fff" />
            </button>
            <img class="sentix-lightbox-img" src={block.url} alt={block.caption ?? ""} referrerpolicy="no-referrer" onClick={(event) => event.stopPropagation()} />
          </div>
        ) : null}
      </figure>
    );
  }

  if (embed) {
    return (
      <figure class="sentix-media">
        {playing ? (
          <iframe
            class="sentix-media-frame"
            src={embed.embedUrl}
            title={block.caption ?? "Video"}
            sandbox="allow-scripts allow-same-origin allow-presentation"
            // Not `no-referrer`: YouTube's player refuses to start without a Referer ("Video player
            // configuration error 153"). Only the page's origin is sent, never its path or query.
            referrerpolicy="strict-origin-when-cross-origin"
            allow="fullscreen"
            allowFullScreen
            loading="lazy"
          />
        ) : (
          <button type="button" class="sentix-media-poster" onClick={() => setPlaying(true)} aria-label={strings?.mediaPlay ?? "Play video"}>
            {poster ? <img class="sentix-media-img" src={poster} alt="" loading="lazy" referrerpolicy="no-referrer" /> : <span class="sentix-media-poster-blank" />}
            <span class="sentix-media-play">
              <PlayIcon />
            </span>
          </button>
        )}
        {caption}
      </figure>
    );
  }

  return (
    <figure class="sentix-media">
      <video class="sentix-media-video" src={block.url} poster={poster} controls playsInline preload="none" onError={() => setFailed(true)} />
      {caption}
    </figure>
  );
}
