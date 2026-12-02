// CinaVault Premium — vision-verified metadata.
//
// Wrong matches are the quiet killer in a media library: the poster and
// synopsis of a different film displayed with total confidence. This
// pass asks the local vision model, per item, whether the poster
// actually agrees with the stored title and year. Disagreements are
// flagged with a confidence and a plain-words reason, and the flags are
// surfaced through the diagnostics/automation surface for review.
//
// Discipline (the Nov 1 lockup lesson): the pass is a background loop —
// per-item timeout, stop flag, progress callbacks, a yield to the UI
// thread between items — never an inline whole-library await. When the
// local model is unavailable the pass reports the structured provider
// code and flags nothing.
import { invoke } from "@tauri-apps/api/core";

import type { MediaItem } from "../store/appStore";
import { localAiResultCode } from "./localAi.ts";
import { withTimeout, yieldToUI } from "./timeout.ts";

export const METADATA_FLAGS_SETTING = "ai_metadata_flags_v1";

export interface MetadataFlag {
  itemId: number;
  title: string;
  confidence: number;
  reason: string;
  checkedAt: string;
}

export interface VerificationVerdict {
  match: boolean;
  confidence: number;
  reason: string;
}

export function buildVerificationPrompt(item: MediaItem): string {
  return [
    `Look at this movie poster image. The library says this item is "${item.title}"${item.year ? ` (${item.year})` : ""}.`,
    "Does the poster agree with that title and year? Read any title text on the poster and compare.",
    'Reply with ONLY a JSON object: {"match": true or false, "confidence": 0.0 to 1.0, "reason": "short plain-words reason"}.',
  ].join(" ");
}

/** Parse the model's JSON verdict; null when the reply is unusable. */
export function parseVerificationReply(reply: unknown): VerificationVerdict | null {
  const text = typeof reply === "string" ? reply : (reply as { message?: unknown })?.message;
  if (typeof text !== "string") return null;
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>;
    if (typeof parsed.match !== "boolean") return null;
    const confidence = typeof parsed.confidence === "number" ? Math.min(1, Math.max(0, parsed.confidence)) : 0.5;
    return { match: parsed.match, confidence, reason: typeof parsed.reason === "string" ? parsed.reason : "" };
  } catch {
    return null;
  }
}

export function parseMetadataFlags(raw: string | null | undefined): MetadataFlag[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (flag): flag is MetadataFlag =>
        !!flag && typeof flag === "object" && typeof (flag as MetadataFlag).itemId === "number",
    );
  } catch {
    return [];
  }
}

export interface VerificationPassHandle {
  promise: Promise<{ checked: number; flagged: MetadataFlag[]; errorCode: string | null }>;
  stop: () => void;
}

/**
 * Background verification pass over items that have a poster on disk.
 * `posterDataUrl` resolves an item's poster to a data URL the local
 * vision model can read (callers pass the app's poster loader).
 */
export function startMetadataVerificationPass(
  items: MediaItem[],
  posterDataUrl: (item: MediaItem) => Promise<string | null>,
  onProgress?: (done: number, total: number) => void,
): VerificationPassHandle {
  let stopped = false;
  const promise = (async () => {
    const flagged: MetadataFlag[] = [];
    let checked = 0;
    let errorCode: string | null = null;
    for (const item of items) {
      if (stopped) break;
      if (item.id == null || !item.poster_path) continue;
      const image = await posterDataUrl(item).catch(() => null);
      if (!image) continue;
      const reply = await withTimeout(
        invoke<unknown>("ai_inference", { input: buildVerificationPrompt(item), model: null, imageUrl: image }).catch(() => null),
        60_000,
      ).catch(() => null);
      const code = localAiResultCode(reply);
      if (code) {
        errorCode = code;
        break;
      }
      const verdict = parseVerificationReply(reply);
      checked += 1;
      if (verdict && !verdict.match && verdict.confidence >= 0.6) {
        flagged.push({
          itemId: item.id,
          title: item.title,
          confidence: verdict.confidence,
          reason: verdict.reason || "The poster does not appear to match the stored title/year.",
          checkedAt: new Date().toISOString(),
        });
      }
      onProgress?.(checked, items.length);
      await yieldToUI();
    }
    if (flagged.length) {
      const existing = parseMetadataFlags(
        await invoke<string | null>("get_setting", { key: METADATA_FLAGS_SETTING }).catch(() => null),
      );
      const merged = [...existing.filter((flag) => !flagged.some((fresh) => fresh.itemId === flag.itemId)), ...flagged];
      await invoke("set_setting", { key: METADATA_FLAGS_SETTING, value: JSON.stringify(merged) }).catch(() => undefined);
    }
    return { checked, flagged, errorCode };
  })();
  return { promise, stop: () => { stopped = true; } };
}

export async function loadMetadataFlags(): Promise<MetadataFlag[]> {
  const raw = await invoke<string | null>("get_setting", { key: METADATA_FLAGS_SETTING }).catch(() => null);
  return parseMetadataFlags(raw);
}
