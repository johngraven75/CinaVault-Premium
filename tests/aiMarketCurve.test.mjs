import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  DEFAULT_LOCAL_MODEL,
  LOCAL_MODEL_REGISTRY,
  findLocalModel,
  modelSupportsVision,
  resolveLocalModel,
} from "../src/services/modelRegistry.ts";
import {
  LIBRARY_TOOL_DEFINITIONS,
  addToCollection,
  filterLibraryItems,
  parseLibraryIntent,
  parseUserCollections,
  validateLibraryToolCall,
} from "../src/services/libraryAgentTools.ts";
import {
  cosineSimilarity,
  embeddingTextForItem,
  parseSemanticIndex,
  rankByVector,
} from "../src/services/semanticSearch.ts";
import {
  buildVerificationPrompt,
  parseMetadataFlags,
  parseVerificationReply,
} from "../src/services/metadataVerification.ts";
import {
  buildTasteProfile,
  decadeOf,
  recommendFromProfile,
  scoreCandidate,
  splitGenres,
} from "../src/services/tasteProfile.ts";
import { parseSkipSegmentsStore, segmentAtPosition } from "../src/services/skipDetection.ts";

const read = (path) => readFileSync(path, "utf8");

const item = (overrides) => ({
  title: "Untitled",
  file_path: "/media/untitled.mkv",
  media_type: "movie",
  verified: false,
  watched: false,
  favorite: false,
  date_added: "2026-01-01",
  ...overrides,
});

// ── 6. Model registry ────────────────────────────────────────────────────

test("the model registry is config, and the default matches both providers", () => {
  assert.equal(DEFAULT_LOCAL_MODEL.id, "huihui_ai/qwen3-vl-abliterated:8b-thinking");
  assert.deepEqual(DEFAULT_LOCAL_MODEL.capabilities, { vision: true, thinking: true, tools: true });
  assert.equal(LOCAL_MODEL_REGISTRY[0], DEFAULT_LOCAL_MODEL);
  assert.equal(findLocalModel("huihui_ai/qwen2.5-abliterated:7b")?.capabilities.vision, false);
  assert.equal(resolveLocalModel("not-a-model").id, DEFAULT_LOCAL_MODEL.id);
  assert.equal(resolveLocalModel(null).id, DEFAULT_LOCAL_MODEL.id);
  assert.equal(modelSupportsVision(DEFAULT_LOCAL_MODEL.id), true);
  assert.equal(modelSupportsVision("huihui_ai/qwen2.5-abliterated:7b"), false);
  // TS and Rust registries name the same default — they cannot drift.
  const rust = read("src-tauri/src/local_ai.rs");
  assert.match(rust, /pub fn model_registry\(\)/);
  assert.match(rust, /huihui_ai\/qwen2\.5-abliterated:7b/);
  const localAi = read("src/services/localAi.ts");
  assert.match(localAi, /DEFAULT_LOCAL_MODEL\.id/);
});

// ── 1. Library-action agent tools ────────────────────────────────────────

test("library intents parse to the right tool calls", () => {
  assert.equal(parseLibraryIntent("show me unwatched horror movies")?.name, "library_search");
  assert.equal(parseLibraryIntent("show me unwatched horror movies")?.args.unwatchedOnly, true);
  assert.equal(parseLibraryIntent("find movies from 1999")?.args.year, 1999);
  const create = parseLibraryIntent('make a collection called "Movie Night" with comedies');
  assert.equal(create?.name, "collection_add");
  assert.equal(create?.args.collection, "Movie Night");
  assert.equal(parseLibraryIntent("list my collections")?.name, "collection_list");
  assert.equal(parseLibraryIntent("fix posters for Blade Runner")?.name, "queue_metadata_fix");
  // Chat questions are not library actions.
  assert.equal(parseLibraryIntent("find out who directed Dune"), null);
  assert.equal(parseLibraryIntent("what is the capital of France"), null);
  assert.equal(parseLibraryIntent(""), null);
});

test("tool definitions and validation cover exactly the four tools", () => {
  assert.deepEqual(
    LIBRARY_TOOL_DEFINITIONS.map((tool) => tool.name),
    ["library_search", "collection_add", "collection_list", "queue_metadata_fix"],
  );
  assert.equal(validateLibraryToolCall({ name: "library_search", args: { query: "dune" } })?.name, "library_search");
  assert.equal(validateLibraryToolCall({ name: "delete_library", args: {} }), null);
  assert.equal(validateLibraryToolCall(null), null);
});

test("library filtering honours type, year, watched state and terms", () => {
  const items = [
    item({ id: 1, title: "Scary Night", genre: "Horror", year: 1999 }),
    item({ id: 2, title: "Scary Day", genre: "Horror", year: 2001, watched: true }),
    item({ id: 3, title: "Funny Night", genre: "Comedy", year: 1999, media_type: "tv" }),
  ];
  assert.deepEqual(filterLibraryItems(items, { query: "horror", unwatchedOnly: true }).map((i) => i.id), [1]);
  assert.deepEqual(filterLibraryItems(items, { year: 1999 }).map((i) => i.id), [1, 3]);
  assert.deepEqual(filterLibraryItems(items, { mediaType: "tv" }).map((i) => i.id), [3]);
});

test("user collections parse, add and dedupe", () => {
  assert.deepEqual(parseUserCollections(null), []);
  assert.deepEqual(parseUserCollections("not json"), []);
  const start = parseUserCollections('[{"name":"Nights","itemIds":[1]}]');
  const next = addToCollection(start, "nights", [1, 2]);
  assert.deepEqual(next, [{ name: "Nights", itemIds: [1, 2] }]);
  const created = addToCollection(next, "Classics", [7]);
  assert.equal(created.length, 2);
});

test("the agent tools are wired into the HoloAgent ask path", () => {
  const panel = read("src/components/agent/HoloAgent.tsx");
  assert.match(panel, /tryRunLibraryIntent/);
  const tools = read("src/services/libraryAgentTools.ts");
  assert.match(tools, /check_media_item_metadata/);
  assert.match(tools, /set_setting/);
});

// ── 2. Semantic search ───────────────────────────────────────────────────

test("embedding text and cosine ranking behave", () => {
  const text = embeddingTextForItem(item({ title: "Red Car", year: 2001, genre: "Action", overview: "A chase." }), "a red car at night");
  assert.match(text, /Red Car/);
  assert.match(text, /red car at night/);
  assert.equal(cosineSimilarity([1, 0], [1, 0]), 1);
  assert.equal(cosineSimilarity([1, 0], [0, 1]), 0);
  assert.equal(cosineSimilarity([], []), 0);
  const index = {
    model: "m",
    entries: [
      { itemId: 1, text: "a", vector: [1, 0] },
      { itemId: 2, text: "b", vector: [0.5, 0.5] },
      { itemId: 3, text: "c", vector: [0, 1] },
    ],
  };
  assert.deepEqual(rankByVector(index, [1, 0]).map((hit) => hit.itemId), [1, 2]);
  assert.deepEqual(parseSemanticIndex("junk"), { model: "", entries: [] });
  assert.equal(parseSemanticIndex(JSON.stringify(index)).entries.length, 3);
});

test("semantic search is backed by the Rust embed command", () => {
  const rust = read("src-tauri/src/local_ai.rs");
  assert.match(rust, /pub async fn local_ai_embed/);
  assert.match(rust, /\/api\/embed/);
  const lib = read("src-tauri/src/lib.rs");
  assert.match(lib, /local_ai::local_ai_embed,/);
  assert.match(lib, /local_ai::local_ai_models,/);
});

// ── 3. Vision-verified metadata ──────────────────────────────────────────

test("verification prompts and verdict parsing are strict", () => {
  const prompt = buildVerificationPrompt(item({ title: "Dune", year: 2021 }));
  assert.match(prompt, /"Dune" \(2021\)/);
  assert.match(prompt, /ONLY a JSON object/);
  assert.deepEqual(parseVerificationReply('{"match": false, "confidence": 0.9, "reason": "poster says Dune Part Two"}'), {
    match: false,
    confidence: 0.9,
    reason: "poster says Dune Part Two",
  });
  assert.equal(parseVerificationReply('prefix {"match": true, "confidence": 2} suffix')?.confidence, 1);
  assert.equal(parseVerificationReply("no json here"), null);
  assert.equal(parseVerificationReply('{"confidence": 0.5}'), null);
  assert.deepEqual(parseMetadataFlags("[]"), []);
  assert.equal(parseMetadataFlags('[{"itemId": 3}]').length, 1);
});

test("the verification pass is a background loop with a stop flag", () => {
  const source = read("src/services/metadataVerification.ts");
  assert.match(source, /startMetadataVerificationPass/);
  assert.match(source, /stop: \(\) =>/);
  assert.match(source, /yieldToUI/);
});

// ── 4. Intro / credits detection ─────────────────────────────────────────

test("skip segments store and position lookup behave", () => {
  const store = parseSkipSegmentsStore(
    JSON.stringify({ 5: { itemId: 5, durationSeconds: 3600, segments: [{ kind: "intro", startSeconds: 0, endSeconds: 42, confidence: 0.9 }], detectedAt: "x" } }),
  );
  assert.equal(store[5].segments[0].kind, "intro");
  assert.equal(segmentAtPosition(store[5].segments, 10)?.kind, "intro");
  assert.equal(segmentAtPosition(store[5].segments, 100), null);
  assert.deepEqual(parseSkipSegmentsStore("junk"), {});
});

test("skip detection is a bounded Rust command using ffmpeg detection filters", () => {
  const rust = read("src-tauri/src/skip_detection.rs");
  assert.match(rust, /blackdetect/);
  assert.match(rust, /silencedetect/);
  assert.match(rust, /segments_from_detections/);
  const lib = read("src-tauri/src/lib.rs");
  assert.match(lib, /skip_detection::detect_skip_segments,/);
});

// ── 5. Taste profile ─────────────────────────────────────────────────────

test("taste profile scores affinities and ranks unwatched titles", () => {
  assert.deepEqual(splitGenres("Action, Sci-Fi;Drama"), ["action", "sci-fi", "drama"]);
  assert.equal(decadeOf(1994), "1990s");
  assert.equal(decadeOf(null), null);
  const items = [
    item({ id: 1, title: "Watched Horror", genre: "Horror", watched: true, favorite: true }),
    item({ id: 2, title: "Watched Scare", genre: "Horror", watched: true }),
    item({ id: 3, title: "New Horror", genre: "Horror" }),
    item({ id: 4, title: "New Comedy", genre: "Comedy" }),
    item({ id: 5, title: "Seen Comedy", genre: "Comedy", watched: true }),
  ];
  const profile = buildTasteProfile(items, new Date("2026-12-01T00:00:00Z"));
  assert.equal(profile.watchedCount, 3);
  assert.ok((profile.genreAffinity.horror ?? 0) > (profile.genreAffinity.comedy ?? 0));
  assert.ok(scoreCandidate(profile, items[2]) > scoreCandidate(profile, items[3]));
  const recs = recommendFromProfile(profile, items);
  assert.equal(recs[0].item.id, 3);
  assert.match(recs[0].because, /horror/);
  assert.ok(recs.every((rec) => !rec.item.watched));
});
