// Lean-back TV mode: while the persisted `tv_mode` setting is on, the
// document carries the `cv-tv` class (scaled type, poster rails, strong
// focus ring from cinematic-skin.css) and arrow keys move focus spatially
// across every visible focusable element using the pure model in
// services/cinematicSkin. Escape exits TV mode. Text entry keeps its
// caret keys — arrows are only hijacked outside text fields.
import { useEffect } from "react";

import { useAppStore } from "../store/appStore";
import {
  isTvModeEnabled,
  navDirectionForKey,
  nextFocusIndex,
  TV_MODE_SETTING,
  type FocusRect,
} from "../services/cinematicSkin";

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function isTextEntry(element: Element | null): boolean {
  if (!(element instanceof HTMLElement)) return false;
  if (element.isContentEditable) return true;
  if (element instanceof HTMLTextAreaElement) return true;
  if (element instanceof HTMLInputElement) {
    return ["text", "search", "password", "email", "url", "tel", "number", ""].includes(element.type);
  }
  return false;
}

function visibleFocusable(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)].filter((element) => {
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && element.offsetParent !== null;
  });
}

export function useTvMode(): boolean {
  const settings = useAppStore((state) => state.settings);
  const setSetting = useAppStore((state) => state.setSetting);
  const enabled = isTvModeEnabled(settings);

  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle("cv-tv", enabled);
    if (!enabled) return;

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setSetting(TV_MODE_SETTING, "false");
        return;
      }
      const direction = navDirectionForKey(event.key);
      if (!direction || event.altKey || event.ctrlKey || event.metaKey) return;
      if (isTextEntry(document.activeElement)) return;
      const elements = visibleFocusable();
      if (elements.length === 0) return;
      const current = elements.indexOf(document.activeElement as HTMLElement);
      const rects: FocusRect[] = elements.map((element) => {
        const rect = element.getBoundingClientRect();
        return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
      });
      const next = current < 0
        ? (direction === "left" || direction === "up" ? elements.length - 1 : 0)
        : nextFocusIndex(rects, current, direction);
      if (next !== current || current < 0) {
        event.preventDefault();
        elements[next].focus();
        elements[next].scrollIntoView({ block: "nearest", inline: "nearest" });
      }
    };

    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      root.classList.remove("cv-tv");
    };
  }, [enabled, setSetting]);

  return enabled;
}
