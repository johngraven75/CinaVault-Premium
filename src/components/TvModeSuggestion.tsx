// TV mode suggestion (UX review F4): on a large display, offer the
// lean-back layout once. The offer is a quiet corner card — never a
// modal — and "Not now" is remembered in the persisted settings.
import { useEffect, useState } from "react";
import type { JSX } from "react";
import { MonitorUp, X } from "lucide-react";

import { useAppStore } from "../store/appStore";
import { TV_MODE_SETTING } from "../services/cinematicSkin";

const LARGE_DISPLAY_MIN_WIDTH = 1600;

export default function TvModeSuggestion(): JSX.Element | null {
  const settings = useAppStore((state) => state.settings);
  const setSetting = useAppStore((state) => state.setSetting);
  const [largeDisplay, setLargeDisplay] = useState(false);

  useEffect(() => {
    const update = () => setLargeDisplay(window.innerWidth >= LARGE_DISPLAY_MIN_WIDTH);
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);

  const tvModeOn = settings[TV_MODE_SETTING] === "true";
  const dismissed = settings.tv_mode_suggestion_dismissed === "true";
  if (!largeDisplay || tvModeOn || dismissed) return null;

  return (
    <div
      className="glass-panel fixed bottom-5 right-5 z-[90] w-80 p-4"
      role="complementary"
      aria-label="TV mode suggestion"
    >
      <div className="flex items-start gap-3">
        <MonitorUp size={18} className="mt-0.5 shrink-0 text-cv-accent" />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-bold text-cv-text">This is a big screen</p>
          <p className="mt-1 text-xs leading-5 text-cv-subtext">
            TV mode gives you larger text, poster rails and full arrow-key /
            remote navigation.
          </p>
          <div className="mt-3 flex gap-2">
            <button
              type="button"
              className="cv-btn cv-btn-primary text-xs"
              onClick={() => setSetting(TV_MODE_SETTING, "true")}
            >
              Turn on TV mode
            </button>
            <button
              type="button"
              className="cv-btn cv-btn-secondary text-xs"
              onClick={() => setSetting("tv_mode_suggestion_dismissed", "true")}
            >
              Not now
            </button>
          </div>
        </div>
        <button
          type="button"
          aria-label="Dismiss TV mode suggestion"
          className="text-cv-subtext hover:text-cv-text"
          onClick={() => setSetting("tv_mode_suggestion_dismissed", "true")}
        >
          <X size={14} />
        </button>
      </div>
    </div>
  );
}
