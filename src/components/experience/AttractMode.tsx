// Poster-Wall Attract Loop (UX review §4.3): after 60 idle seconds on
// Home — and only when the attract_mode switch is on — the app drifts
// across its own poster wall while a Vision ID scan beam sweeps the rows
// and checked posters tick. Any input dismisses it instantly.
import { useEffect, useMemo, useState } from "react";
import type { JSX } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { CheckCircle } from "lucide-react";

import { isFeatureOn } from "../../features/featureFlags";
import { useAppStore } from "../../store/appStore";

const IDLE_MS = 60_000;

function posterSrc(path?: string | null): string | undefined {
  if (!path) return undefined;
  if (/^(https?:|data:|asset:)/i.test(path)) return path;
  try {
    return convertFileSrc(path);
  } catch {
    return path;
  }
}

export default function AttractMode(): JSX.Element | null {
  const activeTab = useAppStore((state) => state.activeTab);
  const mediaItems = useAppStore((state) => state.mediaItems);
  const featureSettings = useAppStore((state) => state.featureSettings);
  const enabled = isFeatureOn(featureSettings, "attract_mode");
  const [attracting, setAttracting] = useState(false);

  const posters = useMemo(
    () =>
      mediaItems
        .filter((item) => item.poster_path?.trim())
        .slice(0, 36)
        .map((item) => ({ item, src: posterSrc(item.poster_path) }))
        .filter((entry) => entry.src),
    [mediaItems],
  );

  useEffect(() => {
    if (!enabled || activeTab !== "home" || posters.length < 6) {
      setAttracting(false);
      return;
    }
    let timer = window.setTimeout(() => setAttracting(true), IDLE_MS);
    const reset = () => {
      setAttracting(false);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setAttracting(true), IDLE_MS);
    };
    const events: (keyof WindowEventMap)[] = ["pointerdown", "keydown", "wheel", "touchstart"];
    for (const name of events) window.addEventListener(name, reset, { passive: true });
    return () => {
      window.clearTimeout(timer);
      for (const name of events) window.removeEventListener(name, reset);
    };
  }, [enabled, activeTab, posters.length]);

  if (!attracting) return null;

  const wall = [...posters, ...posters];
  return (
    <div
      className="fixed inset-0 z-[80] overflow-hidden bg-black"
      role="presentation"
      aria-label="Poster wall attract loop"
    >
      <div className="cv-attract-track flex h-full items-center gap-4 px-6">
        {wall.map(({ item, src }, index) => (
          <figure key={`${item.id ?? item.title}-${index}`} className="relative shrink-0">
            <img
              src={src}
              alt=""
              className="h-[46vh] w-auto rounded-xl object-cover shadow-2xl"
              loading="lazy"
            />
            {item.verified && (
              <span className="absolute right-2 top-2 grid h-7 w-7 place-items-center rounded-full bg-black/60 text-cyan-200">
                <CheckCircle size={15} />
              </span>
            )}
            <figcaption className="mt-2 max-w-[180px] truncate text-xs text-white/70">
              {item.title}
            </figcaption>
          </figure>
        ))}
      </div>
      <div className="cv-attract-beam" aria-hidden="true" />
      <p className="absolute bottom-6 left-1/2 -translate-x-1/2 text-xs font-bold uppercase tracking-[0.3em] text-white/60">
        Vision ID is checking your library
      </p>
    </div>
  );
}
