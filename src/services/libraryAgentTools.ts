// CinaVault Premium — library-action agent tools.
//
// The local agent can do more than chat: these tools let a plain-language
// request perform real library operations, executed by the app (the same
// app-layer tool pattern as web_search / web_fetch in the Rust provider):
//
//   library_search        — search / filter the library
//   collection_add        — create a user collection and/or add titles
//   collection_list       — list user collections and their titles
//   queue_metadata_fix    — queue poster/metadata checks for titles
//
// Execution goes through the existing Tauri commands (get_media_items,
// check_media_item_metadata) and the settings store (user collections) —
// no new backend surface. The metadata-fix queue is a background loop:
// per-item timeout, a stop flag the caller controls, and progress
// callbacks; it never blocks the UI thread on a whole-library await.
//
// The intent parser and tool-call validation are pure and import-free of
// Tauri so node tests cover them; the executor sits at the bottom.
import { invoke } from "@tauri-apps/api/core";

import type { MediaItem } from "../store/appStore";
import { withTimeout } from "./timeout.ts";

export interface LibraryToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, string>;
}

export const LIBRARY_TOOL_DEFINITIONS: LibraryToolDefinition[] = [
  {
    name: "library_search",
    description: "Search and filter the user's library by text, genre, media type, year or watched state.",
    parameters: { query: "string", genre: "string?", mediaType: "string?", year: "number?", unwatchedOnly: "boolean?" },
  },
  {
    name: "collection_add",
    description: "Create a user collection (if new) and add matching library titles to it.",
    parameters: { collection: "string", query: "string", genre: "string?", mediaType: "string?" },
  },
  {
    name: "collection_list",
    description: "List the user's collections and how many titles each holds.",
    parameters: {},
  },
  {
    name: "queue_metadata_fix",
    description: "Queue poster/metadata checks for matching titles (background, cancellable).",
    parameters: { query: "string", genre: "string?", mediaType: "string?" },
  },
];

export interface LibraryToolCall {
  name: string;
  args: Record<string, unknown>;
}

const KNOWN_TOOLS = new Set(LIBRARY_TOOL_DEFINITIONS.map((tool) => tool.name));

/** Validate a structured tool call (e.g. decoded from a model reply). */
export function validateLibraryToolCall(value: unknown): LibraryToolCall | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const name = typeof record.name === "string" ? record.name : "";
  if (!KNOWN_TOOLS.has(name)) return null;
  const args = record.args && typeof record.args === "object" ? (record.args as Record<string, unknown>) : {};
  return { name, args };
}

function quoted(text: string): string | null {
  const match = text.match(/["“]([^"”]+)["”]/);
  return match ? match[1].trim() : null;
}

/**
 * Deterministic natural-language → tool call mapping for the phrasings
 * users actually type at the agent ("show me unwatched horror movies",
 * "make a collection called Movie Night with comedies", "fix posters for
 * blade runner"). Returns null when the text is not a library action, so
 * the caller falls through to the chat model.
 */
export function parseLibraryIntent(raw: string): LibraryToolCall | null {
  const text = (raw ?? "").trim();
  if (!text) return null;
  const lower = text.toLowerCase();

  const collectionMatch = lower.match(/(?:make|create|start|add to|new)\s+(?:a\s+)?collection/);
  if (collectionMatch || lower.startsWith("collection ")) {
    const name = quoted(text) ?? text.match(/collection\s+(?:called\s+|named\s+)?([a-z0-9 '&-]+?)(?:\s+with\b|\s+of\b|$)/i)?.[1]?.trim();
    if (!name) return { name: "collection_list", args: {} };
    const withPart = text.match(/\bwith\b(.+)$/i)?.[1]?.trim() ?? "";
    return { name: "collection_add", args: { collection: name, query: withPart } };
  }
  if (/\b(list|show|what are)\b.*\bcollections?\b/.test(lower)) {
    return { name: "collection_list", args: {} };
  }

  if (/\b(fix|repair|check|refresh|update)\b.*\b(poster|posters|metadata|artwork)\b/.test(lower) || /\bfix\b.*\bfor\b/.test(lower)) {
    const forPart = text.match(/\bfor\b(.+)$/i)?.[1]?.trim() ?? "";
    return { name: "queue_metadata_fix", args: { query: forPart } };
  }

  // Search only when the phrasing carries a library signal — a bare
  // "find out who directed…" is a chat question, not a library action.
  const hasLibrarySignal =
    /\bmy library\b|\bunwatched\b|\bshow me\b|\blist\b|\bmovies?\b|\bfilms?\b|\btv\b|\bshows?\b|\bseries\b|\b(19|20)\d{2}\b/.test(lower);
  if (hasLibrarySignal && /\b(find|search|show|list|any|got)\b/.test(lower)) {
    const args: Record<string, unknown> = { query: text };
    if (/\bunwatched\b|\bhaven'?t (seen|watched)\b/.test(lower)) args.unwatchedOnly = true;
    const yearMatch = lower.match(/\b(19|20)\d{2}\b/);
    if (yearMatch) args.year = Number(yearMatch[0]);
    if (/\bmovies?\b|\bfilms?\b/.test(lower)) args.mediaType = "movie";
    if (/\b(tv|shows?|series)\b/.test(lower)) args.mediaType = "tv";
    return { name: "library_search", args };
  }
  return null;
}

// ── Filtering (pure) ─────────────────────────────────────────────────────

export interface LibraryFilter {
  query?: string;
  genre?: string;
  mediaType?: string;
  year?: number;
  unwatchedOnly?: boolean;
}

const SEARCH_NOISE = /\b(find|search|show|list|me|any|got|the|a|an|in|my|library|movies?|films?|tv|shows?|series|unwatched|from|year|please)\b/gi;

export function filterLibraryItems(items: MediaItem[], filter: LibraryFilter): MediaItem[] {
  const queryText = (filter.query ?? "").replace(SEARCH_NOISE, " ").replace(/\b(19|20)\d{2}\b/g, " ").trim().toLowerCase();
  const terms = queryText.split(/\s+/).filter((term) => term.length > 1);
  const genre = (filter.genre ?? terms.join(" ")).toLowerCase();
  return items.filter((item) => {
    if (filter.mediaType && item.media_type !== filter.mediaType) return false;
    if (filter.year && item.year !== filter.year) return false;
    if (filter.unwatchedOnly && item.watched) return false;
    const haystack = `${item.title} ${item.genre ?? ""} ${item.overview ?? ""}`.toLowerCase();
    if (terms.length && !terms.some((term) => haystack.includes(term))) {
      // A single remaining term usually IS the genre or title fragment.
      if (!haystack.includes(genre)) return false;
    }
    if (filter.genre && !(item.genre ?? "").toLowerCase().includes(filter.genre.toLowerCase())) return false;
    return true;
  });
}

// ── User collections (settings-backed) ───────────────────────────────────

export const USER_COLLECTIONS_SETTING = "ai_user_collections_v1";

export interface UserCollection {
  name: string;
  itemIds: number[];
}

export function parseUserCollections(raw: string | null | undefined): UserCollection[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((entry): entry is UserCollection => !!entry && typeof entry === "object" && typeof (entry as UserCollection).name === "string")
      .map((entry) => ({ name: entry.name, itemIds: Array.isArray(entry.itemIds) ? entry.itemIds.filter((id) => typeof id === "number") : [] }));
  } catch {
    return [];
  }
}

export function addToCollection(collections: UserCollection[], name: string, itemIds: number[]): UserCollection[] {
  const next = collections.map((entry) => ({ ...entry, itemIds: [...entry.itemIds] }));
  let target = next.find((entry) => entry.name.toLowerCase() === name.toLowerCase());
  if (!target) {
    target = { name, itemIds: [] };
    next.push(target);
  }
  for (const id of itemIds) if (!target.itemIds.includes(id)) target.itemIds.push(id);
  return next;
}

// ── Executor (Tauri) ─────────────────────────────────────────────────────

export interface LibraryToolResult {
  tool: string;
  summary: string;
  items: MediaItem[];
}

async function loadLibraryPage(): Promise<MediaItem[]> {
  return invoke<MediaItem[]>("get_media_items", { mediaType: null, limit: 2000, offset: 0 }).catch(() => []);
}

async function loadCollections(): Promise<UserCollection[]> {
  const raw = await invoke<string | null>("get_setting", { key: USER_COLLECTIONS_SETTING }).catch(() => null);
  return parseUserCollections(raw);
}

export interface MetadataFixHandle {
  promise: Promise<{ checked: number; updated: number }>;
  stop: () => void;
}

/** Background metadata-fix loop: per-item timeout, stop flag, progress. */
export function startMetadataFixQueue(
  items: MediaItem[],
  onProgress?: (done: number, total: number) => void,
): MetadataFixHandle {
  let stopped = false;
  const promise = (async () => {
    let checked = 0;
    let updated = 0;
    for (const item of items) {
      if (stopped) break;
      if (item.id == null) continue;
      const result = await withTimeout(
        invoke<{ metadata_updated?: boolean }>("check_media_item_metadata", { itemId: item.id }).catch(() => null),
        30_000,
      ).catch(() => null);
      checked += 1;
      if (result?.metadata_updated) updated += 1;
      onProgress?.(checked, items.length);
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    return { checked, updated };
  })();
  return { promise, stop: () => { stopped = true; } };
}

export async function executeLibraryToolCall(call: LibraryToolCall): Promise<LibraryToolResult> {
  const items = await loadLibraryPage();
  switch (call.name) {
    case "collection_list": {
      const collections = await loadCollections();
      const summary = collections.length
        ? collections.map((entry) => `${entry.name} (${entry.itemIds.length})`).join(", ")
        : "No collections yet.";
      return { tool: call.name, summary: `Your collections: ${summary}`, items: [] };
    }
    case "collection_add": {
      const name = String(call.args.collection ?? "").trim();
      const matched = filterLibraryItems(items, { query: String(call.args.query ?? ""), genre: call.args.genre as string | undefined, mediaType: call.args.mediaType as string | undefined });
      const ids = matched.map((item) => item.id).filter((id): id is number => typeof id === "number");
      const updated = addToCollection(await loadCollections(), name, ids);
      await invoke("set_setting", { key: USER_COLLECTIONS_SETTING, value: JSON.stringify(updated) }).catch(() => undefined);
      return { tool: call.name, summary: `Added ${ids.length} title(s) to “${name}”.`, items: matched.slice(0, 12) };
    }
    case "queue_metadata_fix": {
      const matched = filterLibraryItems(items, { query: String(call.args.query ?? ""), genre: call.args.genre as string | undefined, mediaType: call.args.mediaType as string | undefined });
      const handle = startMetadataFixQueue(matched.slice(0, 200));
      const outcome = await handle.promise;
      return { tool: call.name, summary: `Checked metadata for ${outcome.checked} title(s); ${outcome.updated} updated.`, items: matched.slice(0, 12) };
    }
    default: {
      const matched = filterLibraryItems(items, {
        query: String(call.args.query ?? ""),
        genre: call.args.genre as string | undefined,
        mediaType: call.args.mediaType as string | undefined,
        year: typeof call.args.year === "number" ? call.args.year : undefined,
        unwatchedOnly: call.args.unwatchedOnly === true,
      });
      const top = matched.slice(0, 12);
      const summary = matched.length
        ? `Found ${matched.length} title(s): ${top.map((item) => item.title).join(", ")}${matched.length > top.length ? ", …" : ""}`
        : "No titles in your library match that.";
      return { tool: call.name, summary, items: top };
    }
  }
}

/** Parse + execute in one step; null when the text is not a library action. */
export async function tryRunLibraryIntent(raw: string): Promise<LibraryToolResult | null> {
  const call = parseLibraryIntent(raw);
  if (!call) return null;
  return executeLibraryToolCall(call);
}
