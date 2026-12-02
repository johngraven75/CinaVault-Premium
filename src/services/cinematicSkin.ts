// CinaVault Premium — cinematic skin logic (pure, node-testable).
//
// The math behind the forward-facing skin overhaul: dominant-color
// extraction from poster pixels, WCAG contrast/scrim computation so text
// over artwork always stays readable, honest badges derived only from
// fields the library already stores, the hover-dwell state machine, the
// spatial focus model for lean-back (TV) navigation, and the dynamic
// accent variables derived from the focused poster's color.
//
// Nothing here touches Tauri, the DOM, or React — components feed it data.
import type { MediaItem } from "../store/appStore";

export const TV_MODE_SETTING = "tv_mode";
export const DYNAMIC_ACCENT_SETTING = "dynamic_accent";
/** Hover/focus dwell before the preview bloom opens. */
export const PREVIEW_DWELL_MS = 600;

export function isTvModeEnabled(settings: Record<string, string>): boolean {
  return settings[TV_MODE_SETTING] === "true";
}

export function isDynamicAccentEnabled(settings: Record<string, string>): boolean {
  return settings[DYNAMIC_ACCENT_SETTING] === "true";
}

// ── Color ────────────────────────────────────────────────────────────────

export interface RgbColor {
  r: number;
  g: number;
  b: number;
}

export function rgbToCss(color: RgbColor, alpha = 1): string {
  const { r, g, b } = color;
  return alpha >= 1 ? `rgb(${r}, ${g}, ${b})` : `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/**
 * Dominant color of an RGBA pixel buffer (canvas ImageData shape).
 * Pixels are bucketed to 5 bits per channel; the winning bucket's real
 * pixels are averaged so the result is a true poster color, not a bucket
 * center. Transparent pixels are ignored. Returns null for empty input.
 */
export function dominantColorFromPixels(data: ArrayLike<number>, step = 4): RgbColor | null {
  if (!data || data.length < 4) return null;
  const buckets = new Map<number, { count: number; r: number; g: number; b: number }>();
  const stride = Math.max(1, Math.floor(step)) * 4;
  for (let i = 0; i + 3 < data.length; i += stride) {
    const alpha = data[i + 3];
    if (alpha < 128) continue;
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    const bucket = buckets.get(key) ?? { count: 0, r: 0, g: 0, b: 0 };
    bucket.count += 1;
    bucket.r += r;
    bucket.g += g;
    bucket.b += b;
    buckets.set(key, bucket);
  }
  let best: { count: number; r: number; g: number; b: number } | null = null;
  for (const bucket of buckets.values()) {
    if (!best || bucket.count > best.count) best = bucket;
  }
  if (!best || best.count === 0) return null;
  return {
    r: Math.round(best.r / best.count),
    g: Math.round(best.g / best.count),
    b: Math.round(best.b / best.count),
  };
}

/** WCAG relative luminance, 0 (black) to 1 (white). */
export function relativeLuminance(color: RgbColor): number {
  const channel = (value: number) => {
    const s = value / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * channel(color.r) + 0.7152 * channel(color.g) + 0.0722 * channel(color.b);
}

/** WCAG contrast ratio between two luminances, 1..21. */
export function contrastRatio(lumA: number, lumB: number): number {
  const [hi, lo] = lumA >= lumB ? [lumA, lumB] : [lumB, lumA];
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * Alpha of a black scrim that guarantees white text over a backdrop of
 * the given luminance reaches at least `target` contrast (WCAG AA = 4.5).
 * A floor of 0.35 keeps the cinematic gradient look even over dark art.
 */
export function scrimAlphaForLuminance(luminance: number, target = 4.5): number {
  const maxLumForTarget = 1.05 / target - 0.05;
  if (luminance <= maxLumForTarget) return 0.35;
  const needed = 1 - maxLumForTarget / luminance;
  return Math.min(0.88, Math.max(0.35, needed));
}

/** CSS gradient for the hero scrim, derived from the poster's luminance. */
export function heroScrimGradient(color: RgbColor | null): string {
  const alpha = color ? scrimAlphaForLuminance(relativeLuminance(color)) : 0.72;
  const edge = Math.min(0.95, alpha + 0.18);
  return `linear-gradient(90deg, rgba(3,4,8,${edge.toFixed(2)}), rgba(3,4,8,${alpha.toFixed(2)}) 46%, rgba(3,4,8,${(alpha * 0.55).toFixed(2)}))`;
}

/** Ambient glow color: the dominant color at a soft alpha for box-shadow/background use. */
export function glowCss(color: RgbColor): string {
  return rgbToCss(color, 0.38);
}

export function rgbToHsl(color: RgbColor): { h: number; s: number; l: number } {
  const r = color.r / 255;
  const g = color.g / 255;
  const b = color.b / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l };
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h: number;
  if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
  else if (max === g) h = ((b - r) / d + 2) * 60;
  else h = ((r - g) / d + 4) * 60;
  return { h, s, l };
}

/**
 * A usable accent from any poster color: hue preserved, saturation and
 * lightness clamped into the vivid-but-readable band the skin uses.
 */
export function accentCssFromColor(color: RgbColor): string {
  const { h, s } = rgbToHsl(color);
  const sat = Math.min(0.92, Math.max(0.55, s));
  return `hsl(${Math.round(h)}, ${Math.round(sat * 100)}%, 62%)`;
}

/** CSS variables the dynamic accent overrides on the document root. */
export function dynamicAccentVars(color: RgbColor): Record<string, string> {
  const accent = accentCssFromColor(color);
  return {
    "--cv-accent": accent,
    "--cv-neon-2": accent,
  };
}

// ── Honest badges ────────────────────────────────────────────────────────

export interface MediaBadge {
  id: "4k" | "hdr" | "unwatched";
  label: string;
  title: string;
}

/**
 * Badges derived ONLY from fields the library already stores
 * (resolution, codec, file path tokens, watched flag). Nothing is
 * guessed: no resolution string, no 4K badge; no HDR token, no HDR badge.
 */
export function deriveMediaBadges(
  item: Pick<MediaItem, "resolution" | "codec" | "file_path" | "watched">,
): MediaBadge[] {
  const badges: MediaBadge[] = [];
  const resolution = (item.resolution ?? "").toLowerCase();
  const dims = resolution.match(/(\d{3,4})\s*[x×]\s*(\d{3,4})/);
  const heightFromDims = dims ? Number(dims[2]) : 0;
  const widthFromDims = dims ? Number(dims[1]) : 0;
  const pMatch = resolution.match(/(\d{3,4})\s*p\b/);
  const height = Math.max(heightFromDims, pMatch ? Number(pMatch[1]) : 0);
  if (height >= 2000 || widthFromDims >= 3800 || /\b(4k|uhd|2160p)\b/.test(resolution)) {
    badges.push({ id: "4k", label: "4K", title: "Ultra HD (4K) resolution" });
  }
  const haystack = `${item.resolution ?? ""} ${item.codec ?? ""} ${item.file_path ?? ""}`.toLowerCase();
  if (/(^|[^a-z0-9])hdr(10\+)?([^a-z0-9]|$)/.test(haystack) || /dolby[\s_-]?vision/.test(haystack) || /(^|[^a-z0-9])hlg([^a-z0-9]|$)/.test(haystack)) {
    badges.push({ id: "hdr", label: "HDR", title: "High dynamic range" });
  }
  if (!item.watched) {
    badges.push({ id: "unwatched", label: "New", title: "Not watched yet" });
  }
  return badges;
}

// ── Cast ─────────────────────────────────────────────────────────────────

/**
 * Cast names from whatever shape metadata supplied: an array of names or
 * one delimited string. Empty/absent metadata yields an empty list — the
 * rail renders nothing rather than inventing names.
 */
export function parseCastList(cast: unknown): string[] {
  if (Array.isArray(cast)) {
    return cast.filter((name): name is string => typeof name === "string").map((name) => name.trim()).filter(Boolean);
  }
  if (typeof cast === "string") {
    return cast.split(/[,;]/).map((name) => name.trim()).filter(Boolean);
  }
  return [];
}

// ── Hover dwell ──────────────────────────────────────────────────────────

export interface DwellTimers {
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
}

const DEFAULT_TIMERS: DwellTimers = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export interface DwellTimer {
  /** Start (or restart) the countdown to firing. */
  arm: () => void;
  /** Cancel a pending fire; a no-op once fired. */
  cancel: () => void;
  readonly pending: boolean;
}

/**
 * The preview bloom's dwell: opens only after the pointer/focus has
 * rested on a card for `delayMs`, and a quick pass-over never fires it.
 */
export function createDwellTimer(
  delayMs: number,
  onFire: () => void,
  timers: DwellTimers = DEFAULT_TIMERS,
): DwellTimer {
  let handle: unknown = null;
  return {
    arm() {
      this.cancel();
      handle = timers.setTimeout(() => {
        handle = null;
        onFire();
      }, delayMs);
    },
    cancel() {
      if (handle !== null) {
        timers.clearTimeout(handle);
        handle = null;
      }
    },
    get pending() {
      return handle !== null;
    },
  };
}

// ── TV (lean-back) spatial navigation ────────────────────────────────────

export interface FocusRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export type NavDirection = "up" | "down" | "left" | "right";

function center(rect: FocusRect): { x: number; y: number } {
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
}

/**
 * Spatial focus movement for arrow keys / remotes: among the elements in
 * the requested direction, the winner minimizes primary-axis distance
 * with perpendicular misalignment weighted heavily, so focus travels in
 * clean rows and columns. Returns `current` when nothing lies that way.
 */
export function nextFocusIndex(rects: readonly FocusRect[], current: number, direction: NavDirection): number {
  if (current < 0 || current >= rects.length) return current;
  const from = center(rects[current]);
  let best = -1;
  let bestScore = Number.POSITIVE_INFINITY;
  for (let i = 0; i < rects.length; i += 1) {
    if (i === current) continue;
    const to = center(rects[i]);
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    let primary: number;
    let perpendicular: number;
    if (direction === "right") { primary = dx; perpendicular = Math.abs(dy); }
    else if (direction === "left") { primary = -dx; perpendicular = Math.abs(dy); }
    else if (direction === "down") { primary = dy; perpendicular = Math.abs(dx); }
    else { primary = -dy; perpendicular = Math.abs(dx); }
    if (primary <= 1) continue;
    const score = primary + perpendicular * 2.5;
    if (score < bestScore) {
      bestScore = score;
      best = i;
    }
  }
  return best >= 0 ? best : current;
}

/** Arrow-key name to nav direction; null for any other key. */
export function navDirectionForKey(key: string): NavDirection | null {
  switch (key) {
    case "ArrowRight": return "right";
    case "ArrowLeft": return "left";
    case "ArrowDown": return "down";
    case "ArrowUp": return "up";
    default: return null;
  }
}
