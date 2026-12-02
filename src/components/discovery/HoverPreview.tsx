// The hover preview bloom: after the dwell (services/cinematicSkin
// createDwellTimer, driven by DiscoveryCard), the card grows a glass panel
// with the synopsis, key facts, honest badges, Continue Watching progress
// and quick actions. It is a plain group, not a dialog — focus is never
// trapped or moved; keyboard focus dwelling on the card opens it too, and
// it closes only when both the pointer and focus have left the card, so
// it stays open while the bloom itself is hovered or focused.
import type { JSX } from "react";
import { Play } from "lucide-react";

import { previewText, type ShelfItem } from "../../services/discovery";
import type { MediaItem } from "../../store/appStore";
import MediaBadges from "../experience/MediaBadges";
import WatchlistButton from "./WatchlistButton";

export default function HoverPreview({
  entry,
  open,
  onSelect,
  onPlay,
}: Readonly<{
  entry: ShelfItem;
  open: boolean;
  onSelect: (item: MediaItem) => void;
  onPlay: (entry: ShelfItem) => void;
}>): JSX.Element | null {
  if (!open) return null;
  const { item, progress, reason } = entry;
  const meta = [
    item.year,
    item.media_type,
    item.genre,
    item.rating ? `★ ${item.rating.toFixed(1)}` : null,
  ].filter(Boolean).join(" · ");
  const synopsis = previewText(item.overview, 220);
  return (
    <fieldset className="cv-bloom" aria-label={`Preview of ${item.title}`}>
      <div className="cv-bloom__head">
        <h4 className="cv-bloom__title">{item.title}</h4>
        <MediaBadges item={item} />
      </div>
      {meta && <p className="cv-bloom__meta">{meta}</p>}
      <p className="cv-bloom__synopsis">{synopsis || "No synopsis yet. Check Metadata to fetch one."}</p>
      {typeof progress === "number" && (
        <div className="cv-bloom__progress-wrap">
          <progress
            className="cv-disc-progress"
            aria-label="Watched"
            max={100}
            value={Math.round(progress * 100)}
          />
          {reason && <span className="cv-bloom__progress-label">{reason}</span>}
        </div>
      )}
      <div className="cv-bloom__actions">
        <button
          type="button"
          className="cv-bloom__action is-primary"
          onClick={(event) => {
            event.stopPropagation();
            onPlay(entry);
          }}
        >
          <Play size={13} fill="currentColor" /> {entry.resumeAt ? "Resume" : "Play"}
        </button>
        <button
          type="button"
          className="cv-bloom__action"
          onClick={(event) => {
            event.stopPropagation();
            onSelect(item);
          }}
        >
          Details
        </button>
        <WatchlistButton item={item} compact className="cv-bloom__action" />
      </div>
    </fieldset>
  );
}
