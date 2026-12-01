import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  LOCAL_AI_DOWNLOAD_GB,
  LOCAL_AI_MODEL,
  OLLAMA_INSTALL_MESSAGE,
  formatPullProgress,
  isLocalModelMissing,
  isOllamaUnavailable,
  localAiGate,
  localAiResultCode,
  pullProgressPercent,
} from "../src/services/localAi.ts";

const read = (path) => readFileSync(path, "utf8");

test("the out-of-the-box model is the verified uncensored vision + thinking build", () => {
  // One model, all three traits: abliterated (uncensored) Qwen3-VL
  // Thinking (vision + reasoning), verified on the Ollama registry.
  assert.equal(LOCAL_AI_MODEL, "huihui_ai/qwen3-vl-abliterated:8b-thinking");
  assert.equal(LOCAL_AI_DOWNLOAD_GB, 6.1);
  // The Rust provider must name the same model — the two cannot drift.
  const rust = read("src-tauri/src/local_ai.rs");
  assert.match(rust, /huihui_ai\/qwen3-vl-abliterated:8b-thinking/);
  assert.match(rust, /127\.0\.0\.1:11434/);
});

test("the gate maps provider states to what the chat must do first", () => {
  const base = { model: LOCAL_AI_MODEL, models: [], downloadGb: 6.1, baseUrl: "http://127.0.0.1:11434" };
  assert.equal(localAiGate({ ...base, reachable: true, modelInstalled: true }), "ready");
  assert.equal(localAiGate({ ...base, reachable: true, modelInstalled: false }), "needs-pull");
  assert.equal(localAiGate({ ...base, reachable: false, modelInstalled: false }), "needs-ollama");
  assert.equal(localAiGate(null), "needs-ollama");
  assert.equal(localAiGate(undefined), "needs-ollama");
});

test("pull progress becomes a percentage and a plain-words line", () => {
  assert.equal(pullProgressPercent({ status: "downloading", percent: null, completed: 50, total: 200 }), 25);
  assert.equal(pullProgressPercent({ status: "downloading", percent: 42.4, completed: null, total: null }), 42);
  assert.equal(pullProgressPercent({ status: "downloading", percent: null, completed: null, total: null }), null);
  assert.equal(pullProgressPercent({ status: "downloading", percent: null, completed: 300, total: 200 }), 100);
  assert.match(formatPullProgress({ status: "downloading", percent: null, completed: 1, total: 4 }), /25%/);
  assert.match(formatPullProgress({ status: "success", percent: null, completed: null, total: null }), /ready/i);
  assert.match(
    formatPullProgress({ status: "pulling manifest", percent: null, completed: null, total: null }),
    /pulling manifest/,
  );
});

test("backend provider codes are recognised without reading prose", () => {
  assert.equal(localAiResultCode({ status: "error", code: "local_model_missing" }), "local_model_missing");
  assert.equal(localAiResultCode({ status: "error", code: "ollama_unavailable" }), "ollama_unavailable");
  assert.equal(localAiResultCode({ status: "success", message: "hi" }), null);
  assert.equal(localAiResultCode(null), null);
  assert.equal(localAiResultCode("error"), null);
  assert.equal(isLocalModelMissing({ status: "error", code: "local_model_missing" }), true);
  assert.equal(isLocalModelMissing({ status: "error", code: 401 }), false);
  assert.equal(isOllamaUnavailable({ status: "error", code: "ollama_unavailable" }), true);
  assert.match(OLLAMA_INSTALL_MESSAGE, /Ollama/);
  assert.match(OLLAMA_INSTALL_MESSAGE, /ollama\.com/);
});

test("the local provider is wired end to end", () => {
  const lib = read("src-tauri/src/lib.rs");
  for (const command of ["local_ai_status", "local_ai_pull", "local_ai_pull_cancel"]) {
    assert.match(lib, new RegExp(`local_ai::${command},`), `${command} is registered`);
  }
  const ai = read("src-tauri/src/ai.rs");
  assert.match(ai, /crate::local_ai::probe\(\)\.await/);
  assert.match(ai, /crate::local_ai::chat\(/);
  assert.match(ai, /local_model_missing/);
  assert.match(ai, /ollama_unavailable/);

  const panel = read("src/components/agent/HoloAgent.tsx");
  assert.match(panel, /ensureLocalAiReady/);
  assert.match(panel, /OLLAMA_INSTALL_MESSAGE/);
  assert.match(panel, /cancelLocalAiPull/);
  // The 45-second ask discipline from the responsiveness fix is intact.
  assert.match(panel, /const ASK_TIMEOUT_MS = 45_000/);
});

test("web tools live in the app layer, not in claims about the model", () => {
  const rust = read("src-tauri/src/local_ai.rs");
  assert.match(rust, /"web_search"/);
  assert.match(rust, /"web_fetch"/);
  assert.match(rust, /html\.duckduckgo\.com/);
  // The system prompt must be honest that the app runs the tools.
  assert.match(rust, /You do not browse yourself/);
});
