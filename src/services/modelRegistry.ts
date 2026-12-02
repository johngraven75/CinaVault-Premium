// CinaVault Premium — local AI model registry.
//
// The local provider is config-driven: every model the app knows how to
// run is one entry here (id, display name, capabilities, download size),
// and the provider, the first-run download, and the feature gates all
// read the registry instead of hard-coding a model string. Swapping the
// default model — or adding an alternative — is a registry edit, not a
// code change across the app.
//
// Pure and import-free so node tests cover it directly. The Rust provider
// (src-tauri/src/local_ai.rs) carries the same registry; tests pin the
// two to the same default id so they cannot drift.

export interface LocalModelCapabilities {
  vision: boolean;
  thinking: boolean;
  tools: boolean;
}

export interface LocalModelEntry {
  /** Ollama model id, exactly as pulled. */
  id: string;
  displayName: string;
  capabilities: LocalModelCapabilities;
  /** Approximate download size in GB (0 when unknown). */
  downloadGb: number;
  /** Why this model is in the registry — shown in settings/diagnostics. */
  notes: string;
}

export const LOCAL_MODEL_REGISTRY: LocalModelEntry[] = [
  {
    id: "huihui_ai/qwen3-vl-abliterated:8b-thinking",
    displayName: "Qwen3-VL 8B Thinking (abliterated)",
    capabilities: { vision: true, thinking: true, tools: true },
    downloadGb: 6.1,
    notes:
      "Default. Free, open-weight, uncensored (abliterated) — vision, thinking and tool calling in one model; verified on the Ollama registry.",
  },
  {
    id: "huihui_ai/qwen2.5-abliterated:7b",
    displayName: "Qwen2.5 7B (abliterated)",
    capabilities: { vision: false, thinking: false, tools: true },
    downloadGb: 4.7,
    notes:
      "Text-only fallback for machines that cannot run the vision build. No poster/vision features while this is the active model.",
  },
];

/** The registry entry used out of the box. */
export const DEFAULT_LOCAL_MODEL: LocalModelEntry = LOCAL_MODEL_REGISTRY[0];

export function findLocalModel(id: string | null | undefined): LocalModelEntry | null {
  if (!id) return null;
  const wanted = id.trim();
  return LOCAL_MODEL_REGISTRY.find((entry) => entry.id === wanted) ?? null;
}

/** Resolve a stored/active model id to its entry, falling back to the default. */
export function resolveLocalModel(id: string | null | undefined): LocalModelEntry {
  return findLocalModel(id) ?? DEFAULT_LOCAL_MODEL;
}

/** Capability gate used by vision features (verification, poster reads). */
export function modelSupportsVision(id: string | null | undefined): boolean {
  return resolveLocalModel(id).capabilities.vision;
}

export function modelSupportsTools(id: string | null | undefined): boolean {
  return resolveLocalModel(id).capabilities.tools;
}
