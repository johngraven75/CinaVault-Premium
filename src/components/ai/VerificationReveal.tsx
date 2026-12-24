// The Verification Reveal (UX review §4.5): Vision ID's flagged posters,
// staged on Home as a "Needs your eye" rail — artwork beside the stored
// title and year, the reason it was flagged, and one click to re-check.
import type { JSX } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { AlertTriangle, RefreshCw, X } from "lucide-react";

import type { MediaItem } from "../../store/appStore";
import type { MetadataFlag } from "../../services/metadataVerification";

function posterSrc(path?: string | null): string | undefined {
  if (!path) return undefined;
  if (/^(https?:|data:|asset:)/i.test(path)) return path;
  try {
    return convertFileSrc(path);
  } catch {
    return path;
  }
}

export default function VerificationReveal({
  flags,
  items,
  onRecheck,
  onDismiss,
  onSelect,
}: {
  flags: MetadataFlag[];
  items: Map<number, MediaItem>;
  onRecheck: (item: MediaItem) => void;
  onDismiss: (flag: MetadataFlag) => void;
  onSelect: (item: MediaItem) => void;
}): JSX.Element | null {
  if (flags.length === 0) return null;

  return (
    <section className="glass-panel p-5" aria-label="Posters that need your eye">
      <h2 className="flex items-center gap-2 text-base font-bold text-cv-text">
        <AlertTriangle size={17} className="text-amber-300" /> Needs your eye
      </h2>
      <p className="mt-1 text-sm text-cv-subtext">
        Vision ID thinks these posters may not match the title and year in
        your library. Re-check one to look it up again, or dismiss it if the
        poster is right.
      </p>
      <div className="mt-4 grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {flags.map((flag) => {
          const item = items.get(flag.itemId);
          const src = posterSrc(item?.poster_path || item?.backdrop_path);
          return (
            <article
              key={flag.itemId}
              className="flex gap-3 rounded-xl border border-amber-300/20 bg-amber-300/[0.04] p-3"
            >
              {src ? (
                <img
                  src={src}
                  alt={`Poster stored for ${flag.title}`}
                  className="h-28 w-[74px] shrink-0 rounded-lg object-cover"
                  loading="lazy"
                />
              ) : (
                <div className="grid h-28 w-[74px] shrink-0 place-items-center rounded-lg bg-black/30 text-[10px] text-cv-subtext">
                  No poster
                </div>
              )}
              <div className="min-w-0 flex-1">
                <h3 className="truncate text-sm font-bold text-cv-text">
                  {flag.title}
                  {item?.year ? <span className="text-cv-subtext"> ({item.year})</span> : null}
                </h3>
                <p className="mt-1 line-clamp-3 text-xs leading-5 text-cv-subtext">
                  {flag.reason}
                </p>
                <p className="mt-1 text-[11px] text-cv-subtext">
                  {Math.round(flag.confidence * 100)}% sure
                </p>
                <div className="mt-2 flex flex-wrap gap-2">
                  {item && (
                    <>
                      <button
                        type="button"
                        onClick={() => onRecheck(item)}
                        className="cv-btn cv-btn-primary text-[11px]"
                      >
                        <RefreshCw size={11} /> Re-check metadata
                      </button>
                      <button
                        type="button"
                        onClick={() => onSelect(item)}
                        className="cv-btn cv-btn-secondary text-[11px]"
                      >
                        Details
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    onClick={() => onDismiss(flag)}
                    className="cv-btn cv-btn-secondary text-[11px]"
                    aria-label={`Dismiss the Vision ID flag for ${flag.title}`}
                  >
                    <X size={11} /> Dismiss
                  </button>
                </div>
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}
