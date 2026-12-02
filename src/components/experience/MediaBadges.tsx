// Honest media badges (4K / HDR / New) rendered from the pure derivation
// in services/cinematicSkin — only fields the library already stores.
import type { JSX } from "react";

import { deriveMediaBadges } from "../../services/cinematicSkin";
import type { MediaItem } from "../../store/appStore";

export default function MediaBadges({
  item,
  className = "",
}: Readonly<{
  item: MediaItem;
  className?: string;
}>): JSX.Element | null {
  const badges = deriveMediaBadges(item);
  if (badges.length === 0) return null;
  return (
    <span className={`cv-media-badges ${className}`}>
      {badges.map((badge) => (
        <span key={badge.id} className={`cv-media-badge is-${badge.id}`} title={badge.title}>
          {badge.label}
        </span>
      ))}
    </span>
  );
}
