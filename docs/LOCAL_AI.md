# Local AI (chat agent and vision)

CinaVault's AI runs locally and free. The chat agent answers through a
free, open-weight model served by Ollama on this PC — no account, no API
key, no credits — and poster/film identification uses a bundled CLIP
vision model inside the app. Both work with no setup beyond the one-time
automatic model download described below.

## Chat agent (local Ollama model, default)

- **Default model:** `huihui_ai/qwen3-vl-abliterated:8b-thinking` — one
  model with all three traits the agent needs:
  - **Uncensored:** an abliterated build of Qwen3-VL-8B-Thinking, so it
    does not refuse adult metadata/poster work the way aligned models
    can. (The publisher abliterated the text stack; the vision stack is
    the base model's.)
  - **Vision:** Qwen3-VL — text + image input, 256K context. Attached
    images in the agent panel are answered by this model when it is
    ready.
  - **Thinking:** the Qwen3-VL "Thinking" reasoning edition. The
    registry also lists the family as tool-capable, which the web tools
    below rely on.
  - Open-weight (Apache-2.0 lineage). Verified against the live Ollama
    registry: the `:8b-thinking` tag is digest `bda3299c5a28`, a 6.1 GB
    download — the same digest as the family's `:8b` and `:latest`.
    The publisher asks for Ollama v0.12.7 or later.
- **Preinstalled by download, not by bundling:** the weights are not in
  the installer — 6.1 GB would multiply its size ~40×, and a single
  asset that large exceeds GitHub's 2 GiB per-asset release limit.
  Instead, the first time the assistant is used, CinaVault pulls the
  model through Ollama automatically: progress shows on the activity
  line, the chat's Cancel button stops the pull, and asking again
  resumes it (Ollama keeps completed layers, so nothing downloads
  twice). After that one download the agent works fully offline.
- **If Ollama itself is missing:** the agent says so in plain words —
  install Ollama free from https://ollama.com and open it — instead of
  hanging. Nothing else is required: no token, no credits.
- **Web tools (app layer):** the model does not browse. The app gives
  it two tools — `web_search` (DuckDuckGo's keyless HTML endpoint) and
  `web_fetch` (fetch a page, return readable text) — and runs them
  itself when the model asks, up to four tool rounds per question.
- **Timeouts:** the status probe allows 2 seconds, each local chat
  request 300 seconds at the back end, and the front end keeps the
  45-second ask budget with a Cancel button from the responsiveness
  fix, so a slow machine reports a timeout in plain words instead of
  freezing.

## Chat agent (Hugging Face router, opt-in alternative)

The router path still exists for callers that name an HF model (AI
Configure, the HF Models tab, the cloud poster read) and as a fallback
when Ollama is absent but a token is configured. It is **not** free out
of the box and is no longer the default.

- **Default HF model:** `huihui-ai/Qwen2.5-7B-Instruct-abliterated-v2`.
- **What it needs:** a free Hugging Face token **plus** Inference
  credits or a PRO account. Free HF accounts get **$0 monthly Inference
  Providers credits**, so a free token alone cannot run the router.
  Without a token the app fails fast with that explanation instead of
  sending a request that can only come back 401; without credits the
  router answers 402 and the app reports the credits step in plain
  words.
- **What works offline, with no token:** everything in the local
  sections — the Ollama chat agent above and the CLIP vision path
  below. The cloud poster read (`Qwen/Qwen3-VL-8B-Instruct`) needs a
  token and is skipped silently when there is none.

## Local vision (poster and film identification)

- **Model:** `Xenova/clip-vit-base-patch32`. This is OpenAI CLIP ViT-B/32 exported to ONNX with 8-bit quantization. MIT licensed.
- **Files used:** `onnx/vision_model_quantized.onnx` (85 MB), `onnx/text_model_quantized.onnx` (61.5 MB), plus tokenizer and config JSON (about 2.2 MB). The total is about **149 MB**.
- **Runtime:** [Transformers.js](https://github.com/huggingface/transformers.js) (`@huggingface/transformers`, pinned to an exact version in `package.json`) running on ONNX Runtime Web in the WebView. It uses WebGPU when the GPU adapter supports it. Otherwise it uses WASM (single-threaded, because the WebView is not cross-origin isolated). If WebGPU fails to initialize, it falls back to WASM automatically.

## Where it is stored and how it is bundled

1. `npm run fetch:ai-models` (`scripts/fetch-ai-models.mjs`) downloads the files into `public/models/Xenova/clip-vit-base-patch32/`.
   - Files come from one pinned Hub commit, and each file is checked against a digest recorded in the script (SHA-256 for the ONNX weights, the git blob id for the JSON files). A file that doesn't match is discarded and the build fails. The runtime download fallback pins the same commit.
   - It is idempotent: files that already match their digest are skipped.
   - It resumes interrupted downloads from `*.part` files using HTTP Range requests. `--force` re-downloads everything.
   - `npm run check:ai-models` only checks the files and exits 1 if any are missing.
   - `HF_ENDPOINT` selects a Hub mirror; its files must still match the pinned digests.
   - To move to a newer model revision, update `REVISION` and `MODEL_FILES` in the script and `VISION_MODEL_REVISION` in `src/services/localVision.ts` together.
2. `vite build` copies `public/` into `dist/`, and Tauri packs `dist/` into the installer. At runtime the app loads the model from `/models/...` on its own origin.
3. Vite emits the ONNX Runtime WASM binary (about 26 MB) from `node_modules/onnxruntime-web` as a hashed asset in `dist/assets/`. Its JS loader is inlined in the lazily loaded Transformers.js chunk (about 584 kB, 170 kB gzip). Neither one is fetched from a CDN in production builds.
4. `public/models/` is in `.gitignore`. Model weights are never committed. Release CI must run `npm run fetch:ai-models` before `tauri build` to ship an installer that works offline.

## Offline behavior

| Situation | What happens |
|---|---|
| Installer built with the bundled model | Fully offline from first launch. |
| Dev build or installer without bundled weights | The model downloads once from `huggingface.co` (public, no token needed). The WebView Cache API keeps it, so later launches are offline. |
| No network and no bundled weights | Vision features report `state: "error"` through `getVisionStatus()`. The rest of the app is unaffected, and `warmUpVision()` never throws. |
| `vite` dev server | ONNX Runtime WASM loads from the Transformers.js default CDN (jsDelivr). This is needed because Vite's dependency pre-bundling breaks ORT's `new URL(..., import.meta.url)`. |

## Code map

- `src/services/localVision.ts` contains the loader and embeddings. It loads the model once even when several callers ask at the same time (single-flight), and caches image embeddings per `src` in an LRU cache.
  - `warmUpVision()` is called at boot. It does not block startup and never throws.
  - Other exports: `isVisionReady()`, `embedImage(src)`, `embedText(text)`, `embedTexts(texts)`, `classifyImage(src, labels)`, `getVisionStatus()`, `onVisionStatus(fn)`.
- `src/services/visionMath.ts` holds pure math with no model dependency: `cosineSimilarity`, `normalize`, `softmax`, `rankCandidates`, `decideMatch`.
- `src/services/posterIdentification.ts`:
  - `verifyPoster(item)` checks whether a poster belongs to the title, using CLIP zero-shot classification against generic negatives.
  - `pickBestPoster(reference, urls)` picks the candidate poster closest to a reference frame or poster.
  - `identifyFromCandidates(item, candidates)` ranks the results of the `search_metadata` command by title, year and poster similarity. It returns `autoApply: true` only when the best score is at least 0.82 and leads the runner-up by at least 0.08.
  - `searchAndIdentify(item, provider)` calls `search_metadata` and then `identifyFromCandidates`.
  - All scoring rules are pure functions and are tested in `tests/localVision.test.mjs` (`npm run test:local-vision`).
- `src/services/posterVisionPass.ts` runs the boot vision tagging pass, and `src/services/aiPosterAutopilot.ts` the boot poster verification pass (see "At boot"). `src/services/metadataVerification.ts` holds the title/year verification pass and its flag store.

## Platform requirements

- The Tauri CSP `script-src` must allow `'wasm-unsafe-eval'`. Otherwise the WebView refuses to compile ONNX Runtime's WebAssembly.
- For the remote fallback, `connect-src` must allow `https://huggingface.co`, `https://*.hf.co` and `https://cdn-lfs.huggingface.co`. The current `https:` wildcard already covers them.
- To embed local poster files on macOS and Linux, `connect-src` must also allow `asset:` and `http://asset.localhost`. On Windows, `http:` already covers `http://asset.localhost`.
- `onnxruntime-node` is an install-time dependency of Transformers.js, but the app never uses it. On Linux x64 its postinstall step downloads CUDA libraries from NuGet. Set `ONNXRUNTIME_NODE_INSTALL=skip` (or add `onnxruntime-node-install=skip` to `.npmrc`) on Linux CI to skip that download.

## Timeouts and responsiveness

- The vision loader has a 60-second timeout: a load that never settles
  reports an error and can be retried (the single-flight promise resets on
  failure instead of staying pending forever). Load progress is surfaced
  through `getVisionStatus()` / `onVisionStatus()`.
- Poster and vision passes yield to the UI thread between items, honor
  their stop flag, and cap first-run work, so they can no longer freeze the
  window in bursts. The bulk metadata post in AI Diagnostics checks its
  stop flag before every item with a 30-second per-item timeout.
- The library-automation query (`ai_query` → LibraryAutomation) starts a
  background enrichment job and returns the job start immediately; the
  frontend polls `get_enrichment_job_status` for progress and the final
  report — the same pattern as the adult metadata gather. Scan/duplicates
  only prompts still run synchronously.

## At boot

`src/services/aiPosterAutopilot.ts` waits for true idle (not a fixed timer)
after launch. It warms the model and then checks unverified library items that already have a poster:

- A poster that matches its title marks the item verified.
- A poster that is clearly art for a different title is counted as mismatched.

It never deletes or rewrites anything. To turn it off, set `ai_poster_autoverify` to `false`. The app CSP allows `'wasm-unsafe-eval'` so ONNX Runtime can compile its WASM.

The same idle effect then runs the poster vision pass
(`src/services/posterVisionPass.ts`, `startVisionPass`): every title
with a poster and no vision record gets CLIP insights (kind, genres,
moods, era, tags), and empty genre/year fields are filled — values
from TMDB/OMDb/NFO are never replaced. The pass is governed by the
`ai_vision_tags` setting, and its optional cloud poster read
(`ai_vision_cloud_read`) is capped per pass. The effect cleanup stops
both passes at their next item boundary.

The vision-verified metadata pass (`src/services/metadataVerification.ts`)
cross-checks stored title/year against each poster with the local
vision model and stores mismatch flags under `ai_metadata_flags_v1`.
Since PR #226 (merged 2026-12-23) the app starts that pass
automatically at boot via the autopilot, with the AI Diagnostics
controls; it ships in v2.1.7 Beta 7.

## Beyond chat

The local provider also powers library-action agent tools, semantic
search (Ollama `/api/embed`), vision-verified metadata, intro/credits
detection, and on-device recommendations, and the model itself is
chosen through the config-driven registry in
`src/services/modelRegistry.ts` / `model_registry()` in
`src-tauri/src/local_ai.rs`. See `docs/AI_FEATURES.md`.
