// Background vision metadata verification that runs at boot with no user input.
//
// The poster autopilot confirms a poster belongs to its title with CLIP; this
// pass is the second opinion: the local vision model reads each poster and
// checks it against the stored title and year (see metadataVerification.ts).
// Disagreements are persisted as flags for review — nothing is rewritten or
// deleted. The diagnostics tab also drives this module for its manual
// "Run Vision ID Check Now" button, so boot and UI share one implementation.

import { invoke } from "@tauri-apps/api/core";
import type { MediaItem } from "../store/appStore";
import {
  startMetadataVerificationPass,
  type MetadataFlag,
  type VerificationPassHandle,
} from "./metadataVerification.ts";

export const AI_METADATA_AUTOVERIFY_SETTING = "ai_metadata_autoverify";
/** Library page size for the fetch; the pass pages until a short page comes back. */
export const METADATA_VERIFY_PAGE_SIZE = 2000;

export interface MetadataVerificationOutcome {
  checked: number;
  flagged: MetadataFlag[];
  errorCode: string | null;
}

/** Setting value → enabled. Anything but an explicit "false" keeps the autopilot on. */
export function isMetadataVerificationAutopilotEnabled(settingValue: string | null | undefined): boolean {
  return (settingValue ?? "").trim().toLowerCase() !== "false";
}

/** Items worth verifying: have an id and a poster the vision model can read. */
export function selectMetadataVerificationCandidates(items: readonly MediaItem[]): MediaItem[] {
  return items.filter(
    (item) =>
      typeof item.id === "number" &&
      typeof item.poster_path === "string" &&
      item.poster_path.trim().length > 0,
  );
}

/** Local poster files go through the existing authorized `get_poster_data_url`. */
function posterSourceFor(item: MediaItem): Promise<string | null> {
  const poster = item.poster_path?.trim();
  if (!poster) return Promise.resolve(null);
  if (/^https?:\/\//i.test(poster) || poster.startsWith("data:")) return Promise.resolve(poster);
  return invoke<string>("get_poster_data_url", { path: poster });
}

/** Pages the whole library in; a failed page ends the fetch with what we have. */
export async function fetchAllMediaItems(): Promise<MediaItem[]> {
  const items: MediaItem[] = [];
  let offset = 0;
  for (let guard = 0; guard < 1000; guard += 1) {
    const page = await invoke<MediaItem[]>("get_media_items", {
      mediaType: null,
      limit: METADATA_VERIFY_PAGE_SIZE,
      offset,
    }).catch(() => [] as MediaItem[]);
    items.push(...page);
    if (page.length < METADATA_VERIFY_PAGE_SIZE) break;
    offset += METADATA_VERIFY_PAGE_SIZE;
  }
  return items;
}

/**
 * Starts a verification pass over every library item that has a poster.
 * Shared by the boot autopilot and the diagnostics tab's manual run; the
 * caller owns the returned handle (progress + stop).
 */
export async function beginMetadataVerificationPass(
  onProgress?: (done: number, total: number) => void,
): Promise<VerificationPassHandle> {
  const items = selectMetadataVerificationCandidates(await fetchAllMediaItems());
  return startMetadataVerificationPass(items, posterSourceFor, onProgress);
}

let running = false;
let activeHandle: VerificationPassHandle | null = null;

/** Asks a running autopilot pass to stop at the next item boundary. */
export function requestStopMetadataVerificationAutopilot(): void {
  activeHandle?.stop();
}

/** Boot entry point: runs one pass when the setting allows it. Never throws. */
export async function startMetadataVerificationAutopilot(
  onProgress?: (done: number, total: number) => void,
): Promise<MetadataVerificationOutcome | null> {
  if (running) return null;
  running = true;
  try {
    const setting = await invoke<string | null>("get_setting", {
      key: AI_METADATA_AUTOVERIFY_SETTING,
    }).catch(() => null);
    if (!isMetadataVerificationAutopilotEnabled(setting)) return null;
    activeHandle = await beginMetadataVerificationPass(onProgress);
    return await activeHandle.promise;
  } catch {
    return null;
  } finally {
    activeHandle = null;
    running = false;
  }
}
