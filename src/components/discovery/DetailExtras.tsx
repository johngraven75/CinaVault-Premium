// Detail-panel extras for the cinematic skin: a cast rail and a
// taste-profile "More like this" row.
//
// The cast rail renders only when the item's metadata actually carries
// cast names (parseCastList) — the current back end does not produce cast
// yet, so the rail stays hidden instead of inventing people. The taste
// row ranks the loaded library with rankMoreLikeThis: genre overlap with
// the open title, tie-broken by the on-device taste profile from
// services/tasteProfile; with no profile and no overlap it renders
// nothing and the back-end MoreLikeThis row remains the only list.
import { useEffect, useState } from "react";
import type { JSX } from "react";
import { Clapperboard, Users } from "lucide-react";

import { parseCastList } from "../../services/cinematicSkin";
import { playMedia } from "../../services/playback";
import {
  loadTasteProfile,
  rankMoreLikeThis,
  type TasteProfile,
} from "../../services/tasteProfile";
import { useAppStore, type MediaItem } from "../../store/appStore";
import { canPlayMediaItem } from "../../utils/mediaPlaybackSafety";
import { DiscoveryPoster } from "./DiscoveryCard";

export function CastRail({ item }: Readonly<{ item: MediaItem }>): JSX.Element | null {
  const cast = parseCastList(item.cast);
  if (cast.length === 0) return null;
  return (
    <section className="cv-cast-rail" aria-label={`Cast of ${item.title}`}>
      <h4><Users size={13} /> Cast</h4>
      <div className="cv-cast-rail__row">
        {cast.map((name) => (
          <span key={name} className="cv-cast-chip">{name}</span>
        ))}
      </div>
    </section>
  );
}

export default function DetailExtras({
  item,
  onSelect,
}: Readonly<{
  item: MediaItem;
  onSelect: (item: MediaItem) => void;
}>): JSX.Element | null {
  const mediaItems = useAppStore((state) => state.mediaItems);
  const addStatusMessage = useAppStore((state) => state.addStatusMessage);
  const [profile, setProfile] = useState<TasteProfile | null>(null);
  const [profileLoaded, setProfileLoaded] = useState(false);

  useEffect(() => {
    let active = true;
    setProfileLoaded(false);
    loadTasteProfile()
      .then((loaded) => {
        if (active) {
          setProfile(loaded);
          setProfileLoaded(true);
        }
      })
      .catch(() => {
        if (active) setProfileLoaded(true);
      });
    return () => {
      active = false;
    };
  }, [item.id]);

  const similar = profileLoaded ? rankMoreLikeThis(profile, item, mediaItems, 8) : [];

  const play = (entry: MediaItem) => {
    if (!canPlayMediaItem(entry)) {
      addStatusMessage(`${entry.title} is not playable`);
      return;
    }
    playMedia([entry], 0, { source: "taste_more_like_this" }).catch((error) =>
      addStatusMessage(`Playback failed: ${String(error)}`),
    );
  };

  return (
    <>
      <CastRail item={item} />
      {similar.length > 0 && (
        <section className="cv-taste-row" aria-label={`More like ${item.title} for your taste`}>
          <h4>
            <Clapperboard size={13} /> More like this
            {profile && profile.watchedCount > 0 ? <span className="cv-taste-row__note"> · tuned to your taste</span> : null}
          </h4>
          <div className="cv-taste-row__grid">
            {similar.map((entry) => (
              <div key={entry.work_key ?? entry.id ?? entry.file_path} className="cv-taste-card">
                <button type="button" className="cv-taste-card__open" aria-label={`Open ${entry.title}`} onClick={() => onSelect(entry)}>
                  <DiscoveryPoster item={entry} className="cv-taste-card__poster" />
                  <span className="cv-taste-card__title">{entry.title}</span>
                  {entry.year ? <span className="cv-taste-card__year">{entry.year}</span> : null}
                </button>
                <button type="button" className="cv-taste-card__play" aria-label={`Play ${entry.title}`} onClick={() => play(entry)}>
                  Play
                </button>
              </div>
            ))}
          </div>
        </section>
      )}
    </>
  );
}
