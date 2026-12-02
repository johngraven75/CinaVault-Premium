// CinaVault Premium — local intro / credits skip segments.
//
// Detection runs on this PC only: the Rust `detect_skip_segments`
// command samples the head and tail of the file with ffmpeg
// (silence + black-frame detection) and returns intro/credits segments
// with a confidence. Segments are stored per item in the local app
// database and exposed to the player layer, which offers the skip.
//
// The command is bounded (short head/tail windows, hard timeout), so a
// detection pass over many items is run as a background loop with a
// stop flag and progress — never an inline blocking await.
import { invoke } from "@tauri-apps/api/core";

import { yieldToUI } from "./timeout.ts";

export const SKIP_SEGMENTS_SETTING = "ai_skip_segments_v1";

export interface SkipSegment {
  kind: "intro" | "credits";
  startSeconds: number;
  endSeconds: number;
  confidence: number;
}

export interface ItemSkipSegments {
  itemId: number;
  durationSeconds: number;
  segments: SkipSegment[];
  detectedAt: string;
}

export function parseSkipSegmentsStore(raw: string | null | undefined): Record<number, ItemSkipSegments> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as Record<string, ItemSkipSegments>;
    if (!parsed || typeof parsed !== "object") return {};
    const out: Record<number, ItemSkipSegments> = {};
    for (const [key, value] of Object.entries(parsed)) {
      const id = Number(key);
      if (Number.isFinite(id) && value && Array.isArray(value.segments)) out[id] = { ...value, itemId: id };
    }
    return out;
  } catch {
    return {};
  }
}

/** The segment the player should offer to skip at `positionSeconds`, if any. */
export function segmentAtPosition(segments: SkipSegment[], positionSeconds: number): SkipSegment | null {
  return segments.find((segment) => positionSeconds >= segment.startSeconds && positionSeconds < segment.endSeconds) ?? null;
}

interface DetectReply {
  status?: string;
  message?: string;
  durationSeconds?: number;
  segments?: SkipSegment[];
}

export async function detectAndStoreSkipSegments(itemId: number, filePath: string): Promise<ItemSkipSegments | null> {
  const reply = await invoke<DetectReply>("detect_skip_segments", { filePath }).catch(() => null);
  if (!reply || reply.status === "error" || !Array.isArray(reply.segments)) return null;
  const record: ItemSkipSegments = {
    itemId,
    durationSeconds: reply.durationSeconds ?? 0,
    segments: reply.segments,
    detectedAt: new Date().toISOString(),
  };
  const raw = await invoke<string | null>("get_setting", { key: SKIP_SEGMENTS_SETTING }).catch(() => null);
  const store = parseSkipSegmentsStore(raw);
  store[itemId] = record;
  await invoke("set_setting", { key: SKIP_SEGMENTS_SETTING, value: JSON.stringify(store) }).catch(() => undefined);
  return record;
}

export async function loadSkipSegments(itemId: number): Promise<SkipSegment[]> {
  const raw = await invoke<string | null>("get_setting", { key: SKIP_SEGMENTS_SETTING }).catch(() => null);
  return parseSkipSegmentsStore(raw)[itemId]?.segments ?? [];
}

export interface SkipDetectionPassHandle {
  promise: Promise<{ detected: number; withSegments: number }>;
  stop: () => void;
}

/** Background detection pass over items (id + file path), cancellable. */
export function startSkipDetectionPass(
  items: { id: number; file_path: string }[],
  onProgress?: (done: number, total: number) => void,
): SkipDetectionPassHandle {
  let stopped = false;
  const promise = (async () => {
    let detected = 0;
    let withSegments = 0;
    for (const item of items) {
      if (stopped) break;
      const record = await detectAndStoreSkipSegments(item.id, item.file_path);
      if (record) {
        detected += 1;
        if (record.segments.length) withSegments += 1;
      }
      onProgress?.(detected, items.length);
      await yieldToUI();
    }
    return { detected, withSegments };
  })();
  return { promise, stop: () => { stopped = true; } };
}
