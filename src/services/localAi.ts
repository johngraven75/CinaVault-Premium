// CinaVault Premium — local AI provider (Ollama) front-end service.
//
// The out-of-the-box chat agent runs on a free, open-weight, uncensored
// (abliterated) vision + thinking model served by Ollama on this PC — no
// account, no API key, no credits. This module is the front-end half:
// status checks, the automatic first-use model download (progress,
// cancel, resume), and the plain-words messages used when something the
// user must do is missing.
//
// The pure decision/formatting helpers are kept free of Tauri imports so
// they can be unit tested under node; the invoke wrappers sit at the
// bottom of the file.
import { Channel, invoke } from "@tauri-apps/api/core";

import { DEFAULT_LOCAL_MODEL } from "./modelRegistry.ts";

export { DEFAULT_LOCAL_MODEL, LOCAL_MODEL_REGISTRY, findLocalModel, resolveLocalModel } from "./modelRegistry.ts";
export type { LocalModelCapabilities, LocalModelEntry } from "./modelRegistry.ts";

/** The one out-of-the-box model — the registry default. Verified on the
 *  Ollama registry: uncensored (abliterated) Qwen3-VL-8B-Thinking —
 *  vision + thinking + tool calling, 6.1 GB, same digest as the family's
 *  :8b / :latest. */
export const LOCAL_AI_MODEL = DEFAULT_LOCAL_MODEL.id;
export const LOCAL_AI_DOWNLOAD_GB = DEFAULT_LOCAL_MODEL.downloadGb;

export const OLLAMA_INSTALL_MESSAGE =
  "The free local AI runs through Ollama, which isn't running on this PC. Install Ollama free from https://ollama.com and open it, then ask again — CinaVault downloads the AI model automatically. (Or add a Hugging Face token in AI Configure to use the cloud model instead.)";

export const LOCAL_MODEL_DOWNLOAD_MESSAGE =
  "Downloading the free local AI model (one time, about 6.1 GB)…";

export interface LocalAiStatus {
  reachable: boolean;
  modelInstalled: boolean;
  model: string;
  models: string[];
  downloadGb: number;
  baseUrl: string;
}

export interface PullProgress {
  status: string;
  percent: number | null;
  completed: number | null;
  total: number | null;
}

/** What the chat path must do before it can ask the local provider. */
export type LocalAiGate = "ready" | "needs-pull" | "needs-ollama";

export function localAiGate(status: LocalAiStatus | null | undefined): LocalAiGate {
  if (!status || !status.reachable) return "needs-ollama";
  return status.modelInstalled ? "ready" : "needs-pull";
}

/** Percentage for one pull progress event; byte counts win, then the
 *  event's own percent, else null (spinner territory). */
export function pullProgressPercent(event: PullProgress): number | null {
  if (typeof event.total === "number" && event.total > 0 && typeof event.completed === "number") {
    return Math.min(100, Math.max(0, Math.round((event.completed / event.total) * 100)));
  }
  if (typeof event.percent === "number" && Number.isFinite(event.percent)) {
    return Math.min(100, Math.max(0, Math.round(event.percent)));
  }
  return null;
}

export function formatPullProgress(event: PullProgress): string {
  const percent = pullProgressPercent(event);
  if (event.status === "success") return "Local AI model ready.";
  if (percent !== null) {
    return `Downloading the free local AI model — ${percent}% (one time, about ${LOCAL_AI_DOWNLOAD_GB} GB). Cancel stops it; asking again resumes.`;
  }
  const status = event.status.trim();
  return status
    ? `Preparing the free local AI model — ${status}…`
    : LOCAL_MODEL_DOWNLOAD_MESSAGE;
}

/** The backend's machine-readable reason when the local provider could
 *  not answer, so the UI can react (pull, or explain) instead of guessing
 *  from prose. */
export function localAiResultCode(result: unknown): string | null {
  if (!result || typeof result !== "object") return null;
  const record = result as Record<string, unknown>;
  if (record.status !== "error") return null;
  return typeof record.code === "string" ? record.code : null;
}

export function isLocalModelMissing(result: unknown): boolean {
  return localAiResultCode(result) === "local_model_missing";
}

export function isOllamaUnavailable(result: unknown): boolean {
  return localAiResultCode(result) === "ollama_unavailable";
}

// ── Invoke wrappers ──────────────────────────────────────────────────────

export function getLocalAiStatus(): Promise<LocalAiStatus> {
  return invoke<LocalAiStatus>("local_ai_status");
}

export function pullLocalAiModel(
  onProgress: (event: PullProgress) => void,
): Promise<{ status: string; model: string }> {
  const channel = new Channel<PullProgress>();
  channel.onmessage = onProgress;
  return invoke<{ status: string; model: string }>("local_ai_pull", {
    onProgress: channel,
  });
}

export function cancelLocalAiPull(): Promise<void> {
  return invoke<void>("local_ai_pull_cancel");
}

interface AiConfigShape {
  has_token?: boolean;
}

/**
 * Make the local provider ready to answer, downloading the model first
 * if needed. Returns the gate the chat path ended in:
 *  - "ready": ask away (locally, or via the HF fallback when a token
 *    exists and Ollama is absent — the back end makes that call).
 *  - "needs-ollama": no Ollama and no fallback credential; the caller
 *    should show OLLAMA_INSTALL_MESSAGE and stop.
 * A failed status probe (plain browser preview, no back end) reports
 * "ready" so the normal ai_query path still runs, exactly as before.
 */
export async function ensureLocalAiReady(
  onProgress: (text: string) => void,
): Promise<LocalAiGate> {
  let status: LocalAiStatus | null = null;
  try {
    status = await getLocalAiStatus();
  } catch {
    return "ready";
  }
  const gate = localAiGate(status);
  if (gate === "ready") return "ready";
  if (gate === "needs-ollama") {
    // Ollama is absent. A configured HF token is a working fallback —
    // the back end falls through to the router on its own — so only
    // report the missing piece when there is no fallback either.
    try {
      const config = await invoke<AiConfigShape>("get_ai_config");
      if (config?.has_token) return "ready";
    } catch {
      /* no config back end: fall through to the honest message */
    }
    return "needs-ollama";
  }
  // needs-pull: the preinstall step. Progress is reported in plain
  // words; cancelling is the chat's existing Cancel button (it calls
  // cancelLocalAiPull), and an interrupted pull resumes next time.
  onProgress(LOCAL_MODEL_DOWNLOAD_MESSAGE);
  await pullLocalAiModel((event) => onProgress(formatPullProgress(event)));
  const after = await getLocalAiStatus().catch(() => null);
  return localAiGate(after);
}
