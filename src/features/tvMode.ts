// Lean-back TV mode: while the persisted `tv_mode` setting is on, the
// document carries the `cv-tv` class (scaled type, poster rails, strong
// focus ring from cinematic-skin.css) and arrow keys move focus spatially
// across every visible focusable element using the pure model in
// services/cinematicSkin. Escape exits TV mode. Text entry keeps its
// caret keys, and controls that spend arrows natively (selects, range
// sliders) keep theirs — arrows are only hijacked elsewhere. While a
// modal overlay is open (the player, a dialog), navigation is scoped to
// the modal's own controls so focus never lands behind it.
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

/** Controls that consume the arrow keys themselves: a focused select
 *  changes its option, a range slider changes its value. */
function usesNativeArrows(element: Element | null): boolean {
  if (element instanceof HTMLSelectElement) return true;
  if (element instanceof HTMLInputElement) return element.type === "range";
  return false;
}

/** Whether an element is actually on screen. offsetParent cannot be
 *  the test: it is null for position:fixed elements (the agent orb,
 *  fixed player chrome) that are fully visible and focusable. Client
 *  rects + computed visibility are the robust pair — display:none
 *  yields no rects, and visibility:hidden keeps rects but must not
 *  receive focus. */
function isShown(element: HTMLElement): boolean {
  return element.getClientRects().length > 0 && window.getComputedStyle(element).visibility === "visible";
}

function visibleFocusable(): HTMLElement[] {
  // An open modal (aria-modal) owns the screen: scope navigation to its
  // subtree so background controls can't take focus behind it. If the
  // modal somehow has no focusable controls, fall back to the document
  // rather than stranding the remote.
  const modals = [...document.querySelectorAll<HTMLElement>('[aria-modal="true"]')].filter((element) => {
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && isShown(element);
  });
  const modal = modals.length > 0 ? modals[modals.length - 1] : null;
  if (modal && modal.querySelector(FOCUSABLE_SELECTOR)) {
    return [...modal.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)].filter((element) => {
      const rect = element.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && isShown(element);
    });
  }
  return [...document.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)].filter((element) => {
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && isShown(element);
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
      if (isTextEntry(document.activeElement) || usesNativeArrows(document.activeElement)) return;
      const elements = visibleFocusable();
      if (elements.length === 0) return;
      const current = elements.indexOf(document.activeElement as HTMLElement);
      const rects: FocusRect[] = elements.map((element) => {
        const rect = element.getBoundingClientRect();
        return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
      });
      let next: number;
      if (current < 0) {
        next = direction === "left" || direction === "up" ? elements.length - 1 : 0;
      } else {
        next = nextFocusIndex(rects, current, direction);
      }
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
