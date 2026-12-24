// Premiere Mode (UX review §4.2): the CinaVault ident before a feature.
// A "cinavault:premiere" event carrying the item fades the chrome to
// black, slides letterbox bars in, holds the local logo ident for about
// three seconds, then starts playback. Gated by the existing cinema_mode
// switch — with Cinema Mode off, the event plays the title immediately.
import { useEffect, useRef, useState } from "react";
import type { JSX } from "react";

import { useFeature } from "../../features/featureFlags";
import { playMedia } from "../../services/playback";
import { useAppStore, type MediaItem } from "../../store/appStore";
import { canPlayMediaItem } from "../../utils/mediaPlaybackSafety";

const IDENT_MS = 2800;

export default function PremiereMode(): JSX.Element | null {
  const cinema = useFeature("cinema_mode");
  const addStatusMessage = useAppStore((state) => state.addStatusMessage);
  const [item, setItem] = useState<MediaItem | null>(null);
  const [staged, setStaged] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    const startPlayback = (target: MediaItem) => {
      if (!canPlayMediaItem(target)) {
        addStatusMessage(`${target.title} is not playable`);
        return;
      }
      void playMedia([target], 0, { source: "premiere" })
        .then(() => addStatusMessage(`Playing ${target.title}`))
        .catch((error) => addStatusMessage(`Playback failed: ${String(error)}`));
    };

    const onPremiere = (event: Event) => {
      const target = (event as CustomEvent<MediaItem>).detail;
      if (!target) return;
      if (!cinema.enabled) {
        startPlayback(target);
        return;
      }
      setItem(target);
      setStaged(false);
      // Next frame: bars slide in and the ident fades up.
      requestAnimationFrame(() => requestAnimationFrame(() => setStaged(true)));
      if (timerRef.current) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => {
        setItem(null);
        setStaged(false);
        startPlayback(target);
      }, IDENT_MS);
    };

    window.addEventListener("cinavault:premiere", onPremiere);
    return () => {
      window.removeEventListener("cinavault:premiere", onPremiere);
      if (timerRef.current) window.clearTimeout(timerRef.current);
    };
  }, [cinema.enabled, addStatusMessage]);

  if (!item) return null;

  return (
    <div
      className="fixed inset-0 z-[130] flex items-center justify-center bg-black"
      role="presentation"
      aria-label={`Premiere: ${item.title}`}
      onClick={() => {
        if (timerRef.current) window.clearTimeout(timerRef.current);
        const target = item;
        setItem(null);
        setStaged(false);
        if (canPlayMediaItem(target)) {
          void playMedia([target], 0, { source: "premiere" }).catch(() => undefined);
        }
      }}
    >
      <div
        className="absolute inset-x-0 top-0 bg-black transition-all duration-700"
        style={{ height: staged ? "12vh" : "0vh" }}
        aria-hidden="true"
      />
      <div
        className="absolute inset-x-0 bottom-0 bg-black transition-all duration-700"
        style={{ height: staged ? "12vh" : "0vh" }}
        aria-hidden="true"
      />
      <div
        className="text-center transition-opacity duration-700"
        style={{ opacity: staged ? 1 : 0 }}
      >
        <img
          src="/branding/cinavault-logo.png"
          alt="CinaVault Premium"
          className="mx-auto w-56 max-w-[60vw] rounded-2xl"
        />
        <p className="mt-5 text-xs font-bold uppercase tracking-[0.35em] text-white/70">
          CinaVault presents
        </p>
        <p className="mt-2 px-6 text-2xl font-black tracking-tight text-white">
          {item.title}
          {item.year ? <span className="text-white/60"> ({item.year})</span> : null}
        </p>
      </div>
    </div>
  );
}
