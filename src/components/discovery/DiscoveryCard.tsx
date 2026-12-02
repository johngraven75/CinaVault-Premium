// A poster card for the discovery shelves, styled for the default (holo) or
// Kodi skin. Shows why the title is on the shelf, a progress bar for Continue
// Watching, the watchlist toggle, honest metadata badges, a shimmer while
// artwork loads, and the dwell-triggered hover preview bloom.
import { useEffect, useRef, useState } from "react";
import type { JSX } from "react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { Film, Play } from "lucide-react";

import { isFeatureOn } from "../../features/featureFlags";
import {
  createDwellTimer,
  PREVIEW_DWELL_MS,
  type DwellTimer,
} from "../../services/cinematicSkin";
import { useAppStore, type MediaItem } from "../../store/appStore";
import type { ShelfItem } from "../../services/discovery";
import HoverPreview from "./HoverPreview";
import MediaBadges from "../experience/MediaBadges";
import WatchlistButton from "./WatchlistButton";

export type DiscoverySkin = "holo" | "kodi";

/** Poster from a URL, a data URL, or a local file read through get_poster_data_url. */
export function DiscoveryPoster({ item, className = "" }: { item: MediaItem; className?: string }): JSX.Element {
  const path = item.poster_path || item.backdrop_path || null;
  const direct = path && /^(https?:|data:|asset:)/i.test(path) ? path : undefined;
  const [src, setSrc] = useState<string | undefined>(direct);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    setFailed(false);
    if (!path || direct) {
      setSrc(direct);
      return () => { active = false; };
    }
    setSrc(undefined);
    invoke<string>("get_poster_data_url", { path })
      .then((value) => { if (active) setSrc(value); })
      .catch(() => {
        if (!active) return;
        try {
          setSrc(convertFileSrc(path));
        } catch {
          setFailed(true);
        }
      });
    return () => { active = false; };
  }, [path, direct]);

  if (failed || !path) {
    return (
      <div className={`cv-disc-poster-fallback ${className}`} data-poster-fallback="true">
        <Film size={26} />
      </div>
    );
  }
  if (!src) {
    // Artwork is on its way: shimmer, never a blank tile.
    return <div className={`cv-poster-shimmer ${className}`} data-poster-loading="true" aria-hidden="true" />;
  }
  return <img src={src} alt="" className={className} loading="lazy" decoding="async" draggable={false} onError={() => setFailed(true)} />;
}

export default function DiscoveryCard({
  entry,
  skin,
  onSelect,
  onPlay,
  onFocusItem,
  compact = false,
}: {
  entry: ShelfItem;
  skin: DiscoverySkin;
  onSelect: (item: MediaItem) => void;
  onPlay: (entry: ShelfItem) => void;
  onFocusItem?: (item: MediaItem) => void;
  compact?: boolean;
}): JSX.Element {
  const { item, reason, progress } = entry;
  const meta = [item.year, item.media_type].filter(Boolean).join(" · ");
  const yearText = item.year ? ` (${item.year})` : "";
  const openLabel = `${item.title}${yearText}${reason ? `. ${reason}` : ""}`;
  const bloomEnabled = useAppStore((state) => isFeatureOn(state.featureSettings, "poster_hover")) && !compact;
  const [bloomOpen, setBloomOpen] = useState(false);
  const dwellRef = useRef<DwellTimer | null>(null);
  // The bloom belongs to whichever input is still inside the card: it
  // closes only when BOTH the pointer and keyboard focus have left —
  // a mouse drifting off must not unmount a panel the keyboard is
  // using, and tabbing away must not close one the pointer still holds.
  const hoverRef = useRef(false);
  const focusRef = useRef(false);
  useEffect(() => {
    dwellRef.current = createDwellTimer(PREVIEW_DWELL_MS, () => setBloomOpen(true));
    return () => dwellRef.current?.cancel();
  }, []);
  const armBloom = () => {
    if (bloomEnabled) dwellRef.current?.arm();
  };
  const closeBloom = () => {
    dwellRef.current?.cancel();
    setBloomOpen(false);
  };
  const closeBloomWhenBothLeft = () => {
    if (!hoverRef.current && !focusRef.current) closeBloom();
  };
  return (
    <article
      className={`cv-disc-card is-${skin} ${compact ? "is-compact" : ""}`}
      onMouseEnter={() => {
        hoverRef.current = true;
        onFocusItem?.(item);
        armBloom();
      }}
      onMouseLeave={() => {
        hoverRef.current = false;
        closeBloomWhenBothLeft();
      }}
      onFocus={() => {
        focusRef.current = true;
        onFocusItem?.(item);
        armBloom();
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          focusRef.current = false;
          closeBloomWhenBothLeft();
        }
      }}
    >
      {/* Covers the whole card so a click or Enter anywhere opens the title;
          the Play and Watchlist buttons sit above it. */}
      <button type="button" className="cv-disc-open" aria-label={openLabel} onClick={() => onSelect(item)} />
      <div className="cv-disc-poster">
        <DiscoveryPoster item={item} className="cv-disc-poster-img" />
        {typeof progress === "number" && (
          <div
            className="cv-disc-progress"
            role="progressbar"
            aria-label="Watched"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(progress * 100)}
          >
            <span style={{ width: `${Math.max(2, progress * 100)}%` }} />
          </div>
        )}
        {!compact && <HoverPreview entry={entry} open={bloomOpen} onSelect={onSelect} onPlay={onPlay} />}
        <MediaBadges item={item} className="cv-disc-badges" />
        <div className="cv-disc-actions">
          <button
            type="button"
            className="cv-disc-play"
            onClick={(event) => {
              event.stopPropagation();
              onPlay(entry);
            }}
            aria-label={`${entry.resumeAt ? "Resume" : "Play"} ${item.title}`}
          >
            <Play size={13} fill="currentColor" /> {entry.resumeAt ? "Resume" : "Play"}
          </button>
          <WatchlistButton item={item} compact className="cv-disc-icon-btn" />
        </div>
      </div>
      <div className="cv-disc-info">
        <h4 className="cv-disc-title" title={item.title}>{item.title}</h4>
        {meta && <p className="cv-disc-meta">{meta}</p>}
        {reason && <p className="cv-disc-reason" title={reason}>{reason}</p>}
      </div>
    </article>
  );
}
