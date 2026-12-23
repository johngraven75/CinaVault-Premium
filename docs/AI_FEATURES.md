# CinaVault Premium — AI Features

The AI in CinaVault Premium runs **locally and free**: an open-weight
model served by Ollama on your own PC. No account, no API key, no
credits, and your library data never leaves the machine. (The optional
Hugging Face router path still exists for users who prefer a cloud
model — see `docs/LOCAL_AI.md`. "Free" in this document always means
local inference; the HF router is not free beyond its own terms.)

## The six capabilities

### 1. Library-action agent tools
Ask the assistant in plain language and the app performs the action
itself (the same app-layer tool pattern as `web_search` / `web_fetch`):

- *"Show me unwatched horror movies"* — `library_search` filters the library.
- *"Make a collection called Movie Night with comedies"* — `collection_add`
  creates a user collection and adds the matches.
- *"List my collections"* — `collection_list`.
- *"Fix posters for Blade Runner"* — `queue_metadata_fix` runs metadata
  checks as a background queue (per-item timeout, stoppable).

Service: `src/services/libraryAgentTools.ts`, wired into the HoloAgent
ask path ahead of the chat model. User collections live in the local
app database.

### 2. Semantic search
Library items are embedded by the local model (Ollama `/api/embed`,
Rust command `local_ai_embed`) over title, year, genres, overview and
poster-derived descriptions. Vectors are stored in the local database;
a query is embedded the same way and ranked by cosine similarity, so
search works by meaning, not exact words. When Ollama or the model is
unavailable the service returns the structured provider codes
(`ollama_unavailable` / `local_model_missing` / `index_empty`) and the
UI falls back to ordinary text search.

Service: `src/services/semanticSearch.ts`.

### 3. Vision-verified metadata
A background pass asks the local vision model, per item, whether the
poster agrees with the stored title and year. Mismatches at confidence
≥ 0.6 are flagged with a reason and surfaced for review in diagnostics
— wrong-match artwork stops being displayed with silent confidence.
The pass is cancellable, per-item timed out, and never blocks the UI.

Service: `src/services/metadataVerification.ts`.

Triggering, stated precisely: on `main` today the pass is a service —
mismatch flags persist under the `ai_metadata_flags_v1` setting — but
the app does not start it automatically yet. Open PR #226 adds the
idle-time boot autopilot (setting `ai_metadata_autoverify`) plus the
AI Diagnostics toggle and Run Vision ID Check Now button; until that
PR merges, automatic verification is not part of the shipped app.

### 4. Local intro / credits detection
ffmpeg samples each file's head and tail with `blackdetect` +
`silencedetect`; the heuristic in `src-tauri/src/skip_detection.rs`
turns the detections into intro/credits skip segments with a
confidence, stored per item and exposed to the player layer
(`segmentAtPosition`). Detection is bounded (short windows, hard
timeout) and runs as a background pass.

Service: `src/services/skipDetection.ts` + Rust `detect_skip_segments`.

### 5. On-device taste profile
Recommendations are computed on this PC from your watch history:
genre, media-type and decade affinities (favorites and high ratings
weigh more), stored only in the local database, ranking unwatched
titles with a plain-words "Because you watch …" reason. No network
calls are made at any point.

Service: `src/services/tasteProfile.ts`.

### 6. Config-driven model registry
Every local model the app knows is one registry entry — id, display
name, capabilities (vision / thinking / tools), download size — in
`src/services/modelRegistry.ts`, mirrored by `model_registry()` in
`src-tauri/src/local_ai.rs` (command `local_ai_models`). The default is
`huihui_ai/qwen3-vl-abliterated:8b-thinking` (uncensored, vision,
thinking, tools, 6.1 GB). Swapping or adding a model is a registry
edit, not a code change.

## Discipline shared by every AI pass

Background job or loop, per-item timeout, a stop flag the caller
controls, progress callbacks, and a yield to the UI thread between
items. Nothing AI-shaped ever awaits a whole library inline — that was
the November lockup, and it is not coming back.
