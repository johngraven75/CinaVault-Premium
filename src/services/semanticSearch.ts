// CinaVault Premium — semantic library search.
//
// A local embedding index over the library: each item's title, year,
// genres, overview and poster-derived description are embedded by the
// local model through Ollama's /api/embed endpoint (the Rust
// `local_ai_embed` command), and the vectors are stored in the app
// database (settings store). A query is embedded the same way and ranked
// by cosine similarity — so "that movie where the cover is a red car at
// night" finds titles by meaning, not exact words.
//
// Everything degrades gracefully: when Ollama or the model is
// unavailable the service returns the same structured error codes the
// chat path uses (ollama_unavailable / local_model_missing) instead of
// throwing, and callers fall back to ordinary text search.
//
// Pure math + index shaping are import-free of Tauri for node tests.
import { invoke } from "@tauri-apps/api/core";

import type { MediaItem } from "../store/appStore";
import { localAiResultCode } from "./localAi.ts";

export const SEMANTIC_INDEX_SETTING = "ai_semantic_index_v1";

export interface SemanticIndexEntry {
  itemId: number;
  text: string;
  vector: number[];
}

export interface SemanticIndex {
  model: string;
  entries: SemanticIndexEntry[];
}

export interface SemanticHit {
  itemId: number;
  score: number;
}

export type SemanticSearchResult =
  | { status: "ok"; hits: SemanticHit[] }
  | { status: "error"; code: string; message: string };

/** The text that represents one item to the embedding model. */
export function embeddingTextForItem(item: MediaItem, posterDescription?: string | null): string {
  const parts = [
    item.title,
    item.year ? `(${item.year})` : "",
    item.media_type,
    item.genre ?? "",
    item.overview ?? "",
    posterDescription ?? "",
  ];
  return parts.map((part) => part.trim()).filter(Boolean).join(" — ");
}

export function cosineSimilarity(a: number[], b: number[]): number {
  if (!a.length || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

export function rankByVector(index: SemanticIndex, queryVector: number[], limit = 20): SemanticHit[] {
  return index.entries
    .map((entry) => ({ itemId: entry.itemId, score: cosineSimilarity(queryVector, entry.vector) }))
    .filter((hit) => hit.score > 0)
    .sort((x, y) => y.score - x.score)
    .slice(0, limit);
}

export function parseSemanticIndex(raw: string | null | undefined): SemanticIndex {
  if (!raw) return { model: "", entries: [] };
  try {
    const parsed = JSON.parse(raw) as SemanticIndex;
    if (!parsed || !Array.isArray(parsed.entries)) return { model: "", entries: [] };
    return {
      model: typeof parsed.model === "string" ? parsed.model : "",
      entries: parsed.entries.filter(
        (entry) => entry && typeof entry.itemId === "number" && Array.isArray(entry.vector),
      ),
    };
  } catch {
    return { model: "", entries: [] };
  }
}

interface EmbedReply {
  status?: string;
  code?: string;
  message?: string;
  embeddings?: number[][];
  model?: string;
}

async function embedTexts(texts: string[]): Promise<EmbedReply> {
  return invoke<EmbedReply>("local_ai_embed", { inputs: texts }).catch((error) => ({
    status: "error",
    code: "ollama_unavailable",
    message: String(error),
  }));
}

/** (Re)build the index for the given items. Returns counts or the structured error. */
export async function buildSemanticIndex(
  items: MediaItem[],
  posterDescriptions?: Map<number, string>,
): Promise<{ status: "ok"; indexed: number; model: string } | { status: "error"; code: string; message: string }> {
  const usable = items.filter((item) => item.id != null);
  const texts = usable.map((item) => embeddingTextForItem(item, item.id != null ? posterDescriptions?.get(item.id) : undefined));
  const entries: SemanticIndexEntry[] = [];
  let model = "";
  // Batch so one failure does not discard the whole pass.
  for (let start = 0; start < texts.length; start += 16) {
    const batch = texts.slice(start, start + 16);
    const reply = await embedTexts(batch);
    if (reply.status === "error" || !Array.isArray(reply.embeddings)) {
      return { status: "error", code: reply.code ?? "ollama_unavailable", message: reply.message ?? "The local AI could not embed the library." };
    }
    model = reply.model ?? model;
    reply.embeddings.forEach((vector, offset) => {
      const item = usable[start + offset];
      if (item?.id != null && Array.isArray(vector)) entries.push({ itemId: item.id, text: batch[offset], vector });
    });
  }
  const index: SemanticIndex = { model, entries };
  await invoke("set_setting", { key: SEMANTIC_INDEX_SETTING, value: JSON.stringify(index) }).catch(() => undefined);
  return { status: "ok", indexed: entries.length, model };
}

export async function loadSemanticIndex(): Promise<SemanticIndex> {
  const raw = await invoke<string | null>("get_setting", { key: SEMANTIC_INDEX_SETTING }).catch(() => null);
  return parseSemanticIndex(raw);
}

/** UI-facing semantic search: query → ranked library items. */
export async function semanticSearch(query: string, items: MediaItem[], limit = 20): Promise<SemanticSearchResult & { items?: MediaItem[] }> {
  const index = await loadSemanticIndex();
  if (!index.entries.length) {
    return { status: "error", code: "index_empty", message: "The semantic index is empty — build it from AI Diagnostics first." };
  }
  const reply = await embedTexts([query]);
  const code = localAiResultCode(reply);
  if (reply.status === "error" || code || !reply.embeddings?.length) {
    return { status: "error", code: code ?? reply.code ?? "ollama_unavailable", message: reply.message ?? "The local AI is unavailable for semantic search." };
  }
  const hits = rankByVector(index, reply.embeddings[0], limit);
  const byId = new Map(items.map((item) => [item.id, item]));
  return { status: "ok", hits, items: hits.map((hit) => byId.get(hit.itemId)).filter((item): item is MediaItem => !!item) };
}
