// CinaVault Premium — AI Diagnostics Tab
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { motion } from "framer-motion";
import {
  LibraryEnrichmentResult,
  MediaItem,
  useAppStore,
} from "../../store/appStore";
import {
  buildLibraryPageRequest,
  hasMoreLibraryPages,
  LIBRARY_PAGE_SIZE,
} from "../../utils/libraryLoadPolicy";
import AIVisualizer from "../effects/AIVisualizer";
import {
  formatMetadataTaskProgress,
  metadataTaskPopupVisible,
  MetadataTaskProgress,
} from "../../utils/metadataTaskProgress";
import {
  fetchEnrichmentJobStatus,
  isEnrichmentJobStart,
  pollEnrichmentJob,
  type EnrichmentJobStart,
} from "../../utils/enrichmentJob";
import {
  Brain,
  Send,
  Settings,
  Key,
  Cpu,
  Network,
  FolderSearch,
  Database,
  Loader,
  Sparkles,
  ExternalLink,
  Tag,
  ShieldCheck,
  Trash2,
  Square,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { IS_STORE_SAFE } from "../../config/edition";
import { TimeoutError, withTimeout, yieldToUI } from "../../services/timeout";
import {
  AI_METADATA_AUTOVERIFY_SETTING,
  beginMetadataVerificationPass,
  isMetadataVerificationAutopilotEnabled,
} from "../../services/metadataVerificationAutopilot";
import {
  loadMetadataFlags,
  type VerificationPassHandle,
} from "../../services/metadataVerification";

/** AI calls fail fast instead of hanging the tab: 45 s for a query/inference. */
const AI_CALL_TIMEOUT_MS = 45_000;
const AI_CALL_TIMEOUT_MESSAGE = "The AI took too long to answer — try again, or check your connection.";
/** One bulk-post item gets its own budget; a stuck provider must not stall the batch. */
const BULK_ITEM_TIMEOUT_MS = 30_000;

const DEFAULT_HF_MODEL = "huihui-ai/Qwen2.5-7B-Instruct-abliterated-v2";
const HF_FREE_MODELS = [
  { id: "huihui-ai/Qwen2.5-7B-Instruct-abliterated-v2", name: "Qwen2.5 7B Instruct (Uncensored)", reasoning: true, note: "Uncensored agent default — will not refuse adult metadata work" },
  { id: "Qwen/Qwen3-4B-Instruct-2507", name: "Qwen3 4B Instruct", reasoning: true, note: "Fast structured library automation" },
  { id: "HuggingFaceTB/SmolLM3-3B", name: "SmolLM3 3B", reasoning: true, note: "Compact open reasoning model" },
  { id: "deepseek-ai/DeepSeek-R1-Distill-Qwen-7B", name: "DeepSeek R1 Distill 7B", reasoning: true, note: "Deeper multi-step reasoning" },
  { id: "microsoft/Phi-3.5-mini-instruct", name: "Phi 3.5 Mini", reasoning: false, note: "Efficient instruction following" },
  { id: "katanemo/Arch-Router-1.5B:hf-inference", name: "Arch Router 1.5B", reasoning: true, note: "Routes tool and library tasks" },
] as const;
const BULK_METADATA_BATCH_LIMIT = 500;
const MAX_VISIBLE_PROVIDER_ERRORS = 40;

type QuickAction = {
  label: string;
  icon: LucideIcon;
  q: string;
  progressTask?: string;
  runNow?: () => Promise<any>;
};

type SourceDiscoveryResult = {
  type?: "source_discovery";
  status: string;
  roots_checked: number;
  discovered: number;
  added: number;
  existing: number;
  paths: string[];
  message: string;
};

type AiConfig = {
  model?: string;
  has_token?: boolean;
  default_model?: string;
  inference_url?: string;
};

type AdultMetadataGatherResult = {
  type: "adult_metadata_gather";
  status: string;
  configured_adult_providers?: string[];
  provider_count?: number;
  items_scanned?: number;
  items_reclassified_as_adult?: number;
  titles_refreshed_from_embedded?: number;
  metadata_items_enriched?: number;
  metadata_fields_updated?: number;
  sidecars_written?: number;
  posters_updated?: number;
  posters_from_chapter_frames?: number;
  chapter_sets_generated?: number;
  chapter_images_generated?: number;
  items_needing_metadata?: number;
  skipped_missing_files?: number;
  skipped_non_video_items?: number;
  errors?: string[];
  note?: string;
};

type AdultProviderSetting = {
  key: string;
  enabled: boolean;
  configured: boolean;
  masked_credential?: string;
};

const ADULT_PROVIDER_LABELS: Record<string, string> = {
  tpdb: "ThePornDB",
  stashdb: "StashDB",
  porn_site_nuxt: "Nuxt adult endpoint",
  iafd: "IAFD",
  phoenixadult: "PhoenixAdult",
  pgma: "PGMA",
};

type SingleItemMetadataCheckResult = {
  type: "single_item_metadata_check";
  status: string;
  item_id?: number;
  metadata_updated?: boolean;
  metadata_fields_updated?: number;
  provider_errors?: string[];
  message?: string;
  updated_item?: Partial<MediaItem>;
};

type BulkMetadataPostResult = {
  type: "bulk_metadata_post";
  status: string;
  items_scanned: number;
  candidates_considered: number;
  candidates_skipped_complete: number;
  batch_limit: number;
  metadata_items_enriched: number;
  metadata_fields_updated: number;
  posters_attached: number;
  provider_errors: string[];
  no_match: number;
  no_changes: number;
  failed: number;
  stopped_reason?: string;
};

function isLibraryEnrichmentResult(
  result: any,
): result is LibraryEnrichmentResult {
  return result?.type === "library_enrichment";
}

function isAdultMetadataGatherResult(
  result: any,
): result is AdultMetadataGatherResult {
  return result?.type === "adult_metadata_gather";
}

function isBulkMetadataPostResult(
  result: any,
): result is BulkMetadataPostResult {
  return result?.type === "bulk_metadata_post";
}

function itemNeedsMetadata(item: MediaItem): boolean {
  return (
    !item.overview?.trim() ||
    !item.poster_path?.trim() ||
    item.year == null ||
    item.rating == null ||
    !item.genre?.trim() ||
    !item.tmdb_id?.trim() ||
    !item.imdb_id?.trim()
  );
}

function trimProviderErrors(errors: string[]): string[] {
  if (errors.length <= MAX_VISIBLE_PROVIDER_ERRORS) return errors;
  return [
    ...errors.slice(0, MAX_VISIBLE_PROVIDER_ERRORS),
    `Additional provider messages hidden: ${errors.length - MAX_VISIBLE_PROVIDER_ERRORS}`,
  ];
}

function formatLibraryEnrichmentMessage(
  label: string,
  result: LibraryEnrichmentResult,
): string {
  return `${label}: scanned ${result.items_scanned || 0}, enriched ${result.metadata_items_enriched || 0}, updated ${result.metadata_fields_updated || 0} fields, renamed ${result.files_renamed || 0}`;
}

function formatAdultMetadataGatherMessage(
  label: string,
  result: AdultMetadataGatherResult,
): string {
  return `${label}: scanned ${result.items_scanned || 0}, enriched ${result.metadata_items_enriched || 0}, updated ${result.metadata_fields_updated || 0} fields, posters ${result.posters_updated || 0}, chapter-frame posters ${result.posters_from_chapter_frames || 0}, sidecars ${result.sidecars_written || 0}`;
}

function formatBulkMetadataPostMessage(
  label: string,
  result: BulkMetadataPostResult,
): string {
  const stop = result.stopped_reason ? ` (${result.stopped_reason})` : "";
  return `${label}: scanned ${result.items_scanned}, enriched ${result.metadata_items_enriched}, updated ${result.metadata_fields_updated} fields, posters attached ${result.posters_attached}${stop}`;
}

function formatResultSummary(result: any) {
  if (isBulkMetadataPostResult(result)) {
    return JSON.stringify(result, null, 2);
  }

  if (isAdultMetadataGatherResult(result)) {
    return JSON.stringify(
      {
        status: result.status,
        configured_adult_providers: result.configured_adult_providers,
        provider_count: result.provider_count,
        items_scanned: result.items_scanned,
        metadata_items_enriched: result.metadata_items_enriched,
        metadata_fields_updated: result.metadata_fields_updated,
        posters_updated: result.posters_updated,
        posters_from_chapter_frames: result.posters_from_chapter_frames,
        sidecars_written: result.sidecars_written,
        chapter_sets_generated: result.chapter_sets_generated,
        chapter_images_generated: result.chapter_images_generated,
        items_reclassified_as_adult: result.items_reclassified_as_adult,
        titles_refreshed_from_embedded: result.titles_refreshed_from_embedded,
        items_needing_metadata: result.items_needing_metadata,
        skipped_missing_files: result.skipped_missing_files,
        skipped_non_video_items: result.skipped_non_video_items,
        errors: trimProviderErrors(result.errors || []),
        note: result.note,
      },
      null,
      2,
    );
  }

  if (!isLibraryEnrichmentResult(result)) {
    return JSON.stringify(result, null, 2);
  }

  return JSON.stringify(
    {
      status: result.status,
      mode: result.mode,
      items_scanned: result.items_scanned,
      metadata_items_enriched: result.metadata_items_enriched,
      metadata_fields_updated: result.metadata_fields_updated,
      metadata_updated: result.metadata_updated,
      titles_improved: result.titles_improved,
      items_reclassified_as_adult: result.items_reclassified_as_adult,
      files_renamed: result.files_renamed,
      rename_collisions_skipped: result.rename_collisions_skipped,
      rename_failures: result.rename_failures,
      low_confidence_metadata_only: result.low_confidence_metadata_only,
      skipped_missing_files: result.skipped_missing_files,
      skipped_non_video_items: result.skipped_non_video_items,
      provider_errors: trimProviderErrors(result.provider_errors || []),
    },
    null,
    2,
  );
}

export default function AIDiagnosticsTab() {
  const {
    aiProcessing,
    setAiProcessing,
    aiResult,
    setAiResult,
    addStatusMessage,
    setMediaItems,
    settings,
  } = useAppStore();
  const [prompt, setPrompt] = useState("");
  const [imageUrl, setImageUrl] = useState("");
  const [hfToken, setHfToken] = useState("");
  const [hasHfToken, setHasHfToken] = useState(false);
  const [model, setModel] = useState(DEFAULT_HF_MODEL);
  const [inferenceUrl, setInferenceUrl] = useState(
    "https://router.huggingface.co/v1/chat/completions",
  );
  const [showConfig, setShowConfig] = useState(false);
  const [showModelCatalog, setShowModelCatalog] = useState(false);
  const [adultProviders, setAdultProviders] = useState<AdultProviderSetting[]>([]);
  const [adultProviderValues, setAdultProviderValues] = useState<Record<string, string>>({});
  const [adultProviderNotice, setAdultProviderNotice] = useState("");
  const [adultProviderBusy, setAdultProviderBusy] = useState<string | null>(null);
  const [visionIdAutoEnabled, setVisionIdAutoEnabled] = useState(true);
  const [visionIdRunning, setVisionIdRunning] = useState(false);
  const [visionIdProgress, setVisionIdProgress] = useState<{ done: number; total: number } | null>(null);
  const [visionIdSummary, setVisionIdSummary] = useState<{ checked: number; flagged: number; errorCode: string | null } | null>(null);
  const [visionIdFlagCount, setVisionIdFlagCount] = useState(0);
  const visionIdHandleRef = useRef<VerificationPassHandle | null>(null);
  const [history, setHistory] = useState<
    { query: string; result: any; time: string }[]
  >([]);
  const [metadataProgress, setMetadataProgress] =
    useState<MetadataTaskProgress | null>(null);
  // Issue 1: the id of a background enrichment job this tab is following.
  // While set, the tab's Query/quick-action buttons are NOT held disabled:
  // the job runs server-side and the user can navigate the library freely.
  // The Stop button stays available via this id.
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  // Monotonic token: bumping it invalidates any in-flight poll loop
  // (unmount, or a newer job superseding an older one).
  const jobPollTokenRef = useRef(0);
  const jobResumeAttemptedRef = useRef(false);
  // AI fix: the Stop button must actually stop the foreground work, not
  // just ask the backend to stop. Set by stopAiAgent and read before every
  // bulk-post item and after every awaited AI call (via aiRunTokenRef).
  const stopBulkRef = useRef(false);
  const aiRunTokenRef = useRef(0);

  const loadAiConfig = useCallback(async () => {
    try {
      // Recover a previously saved environment or Hugging Face CLI credential
      // before reading status. The backend persists any recovered token in the
      // app database so upgrades and reinstalls keep AI inference configured.
      await invoke("ensure_hf_token");
      const config = await invoke<AiConfig>("get_ai_config");
      setModel(config.model || config.default_model || DEFAULT_HF_MODEL);
      setHasHfToken(Boolean(config.has_token));
      setInferenceUrl(
        config.inference_url ||
          "https://router.huggingface.co/v1/chat/completions",
      );
    } catch (error) {
      addStatusMessage(`AI config load failed: ${error}`);
    }
  }, [addStatusMessage]);

  useEffect(() => {
    void loadAiConfig();
  }, [loadAiConfig]);

  useEffect(() => {
    if (showConfig) void loadAiConfig();
  }, [showConfig, loadAiConfig]);

  const loadAdultProviders = useCallback(async () => {
    try {
      const result = await invoke<{ providers: AdultProviderSetting[] }>("get_adult_provider_settings");
      setAdultProviders(result.providers);
    } catch (error) {
      setAdultProviderNotice(`Could not load adult provider status: ${error}`);
    }
  }, []);

  useEffect(() => {
    if (showConfig) void loadAdultProviders();
  }, [showConfig, loadAdultProviders]);

  const loadVisionIdState = useCallback(async () => {
    const setting = await invoke<string | null>("get_setting", {
      key: AI_METADATA_AUTOVERIFY_SETTING,
    }).catch(() => null);
    setVisionIdAutoEnabled(isMetadataVerificationAutopilotEnabled(setting));
    const flags = await loadMetadataFlags().catch(() => []);
    setVisionIdFlagCount(flags.length);
  }, []);

  useEffect(() => {
    void loadVisionIdState();
  }, [loadVisionIdState]);

  const setVisionIdAuto = async (enabled: boolean) => {
    setVisionIdAutoEnabled(enabled);
    await invoke("set_setting", {
      key: AI_METADATA_AUTOVERIFY_SETTING,
      value: enabled ? "true" : "false",
    }).catch(() => undefined);
  };

  const runVisionIdCheck = async () => {
    if (visionIdRunning) return;
    setVisionIdRunning(true);
    setVisionIdSummary(null);
    setVisionIdProgress(null);
    try {
      const handle = await beginMetadataVerificationPass((done, total) =>
        setVisionIdProgress({ done, total }),
      );
      visionIdHandleRef.current = handle;
      const outcome = await handle.promise;
      setVisionIdSummary({
        checked: outcome.checked,
        flagged: outcome.flagged.length,
        errorCode: outcome.errorCode,
      });
      const flags = await loadMetadataFlags().catch(() => []);
      setVisionIdFlagCount(flags.length);
    } catch (error) {
      addStatusMessage(`Vision ID check failed: ${error}`);
    } finally {
      visionIdHandleRef.current = null;
      setVisionIdRunning(false);
    }
  };

  const stopVisionIdCheck = () => {
    visionIdHandleRef.current?.stop();
  };

  const saveAdultProviders = async () => {
    setAdultProviderBusy("save");
    setAdultProviderNotice("");
    try {
      for (const provider of adultProviders) {
        const value = adultProviderValues[provider.key]?.trim();
        if (value) await invoke("set_api_key", { provider: provider.key, apiKey: value });
      }
      await invoke("save_adult_provider_settings", {
        enabledProviders: adultProviders.filter((provider) => provider.enabled).map((provider) => provider.key),
      });
      setAdultProviderValues({});
      setAdultProviderNotice("Adult provider settings saved. Credentials remain masked.");
      await loadAdultProviders();
    } catch (error) {
      setAdultProviderNotice(`Could not save adult provider settings: ${error}`);
    } finally {
      setAdultProviderBusy(null);
    }
  };

  const testAdultProvider = async (provider: AdultProviderSetting) => {
    const value = adultProviderValues[provider.key]?.trim();
    if (!value && provider.key !== "pgma") {
      setAdultProviderNotice(`Enter the ${ADULT_PROVIDER_LABELS[provider.key] || provider.key} credential or endpoint before testing.`);
      return;
    }
    setAdultProviderBusy(provider.key);
    setAdultProviderNotice("");
    try {
      const result = await invoke<{ valid: boolean }>("test_api_key", { provider: provider.key, apiKey: value || "local" });
      setAdultProviderNotice(`${ADULT_PROVIDER_LABELS[provider.key] || provider.key}: ${result.valid ? "connection accepted" : "connection was not accepted"}.`);
    } catch (error) {
      setAdultProviderNotice(`${ADULT_PROVIDER_LABELS[provider.key] || provider.key} test failed: ${error}`);
    } finally {
      setAdultProviderBusy(null);
    }
  };

  const refreshLoadedLibraryPage = useCallback(async () => {
    const items = await invoke<MediaItem[]>(
      "get_media_items",
      buildLibraryPageRequest({}),
    );
    setMediaItems(items);
  }, [setMediaItems]);

  const loadAllLibraryItems = useCallback(async () => {
    const allItems: MediaItem[] = [];
    let offset = 0;
    let guard = 0;

    while (guard < 1000) {
      const page = await invoke<MediaItem[]>(
        "get_media_items",
        buildLibraryPageRequest({ offset }),
      );
      allItems.push(...page);
      if (!hasMoreLibraryPages(page)) break;
      offset += LIBRARY_PAGE_SIZE;
      guard += 1;
    }

    return allItems;
  }, []);

  useEffect(() => {
    if (!aiProcessing) return;

    let cancelled = false;
    const pollProgress = async () => {
      try {
        const progress = await invoke<MetadataTaskProgress>(
          "get_metadata_task_progress",
        );
        if (!cancelled && metadataTaskPopupVisible(progress)) {
          setMetadataProgress(progress);
        }
      } catch {}
    };

    pollProgress();
    const timer = window.setInterval(pollProgress, 500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [aiProcessing]);

  const formattedProgress = useMemo(
    () => formatMetadataTaskProgress(metadataProgress, "Metadata Task"),
    [metadataProgress],
  );
  const showMetadataProgress = metadataTaskPopupVisible(metadataProgress);

  const showStartingProgress = (
    label: string,
    task = "metadata_task",
    total = 1,
  ) => {
    setMetadataProgress({
      active: true,
      task,
      label,
      current: 0,
      total,
      percent: 0,
      message: `Starting ${label}...`,
    });
  };

  const stopAiAgent = async () => {
    // The backend stop (stop_ai_agent) aborts a running server-side job;
    // the two flags below stop the foreground work too: the bulk-post loop
    // checks stopBulkRef before every item, and runQuery/runInference drop
    // a late result when aiRunTokenRef has moved on. Clear the processing
    // flag at once so the buttons unblock immediately instead of waiting
    // for the in-flight call to settle or time out; the stale run's own
    // cleanup is token-guarded and will not clear a newer run's flag.
    stopBulkRef.current = true;
    aiRunTokenRef.current += 1;
    setAiProcessing(false);
    try {
      await invoke("stop_ai_agent");
      addStatusMessage("AI agent stop requested; the current item will finish safely.");
    } catch (error) {
      addStatusMessage(`Unable to stop AI agent: ${error}`);
    }
  };

  const updateLocalProgress = (
    label: string,
    task: string,
    current: number,
    total: number,
    message: string,
  ) => {
    const percent =
      total > 0 ? Math.min(99, Math.floor((current * 100) / total)) : 0;
    setMetadataProgress({
      active: true,
      task,
      label,
      current,
      total,
      percent,
      message,
    });
  };

  const showFinishedProgress = (
    label: string,
    message = `${label} complete`,
  ) => {
    setMetadataProgress((prev) => ({
      ...prev,
      active: false,
      task: prev?.task || "metadata_task",
      label: prev?.label || label,
      current: prev?.total || 1,
      total: prev?.total || 1,
      percent: 100,
      message,
    }));
    window.setTimeout(() => {
      setMetadataProgress((current) => (current?.active ? current : null));
    }, 3500);
  };

  const runBulkMetadataPost =
    useCallback(async (): Promise<BulkMetadataPostResult> => {
      const label = "Post Metadata & Posters";
      const task = "bulk_metadata_post";
      const items = await loadAllLibraryItems();
      const eligible = items.filter((item) => typeof item.id === "number");
      const candidates = eligible
        .filter(itemNeedsMetadata)
        .slice(0, BULK_METADATA_BATCH_LIMIT);
      const skippedComplete =
        eligible.length - eligible.filter(itemNeedsMetadata).length;
      const result: BulkMetadataPostResult = {
        type: "bulk_metadata_post",
        status: "success",
        items_scanned: 0,
        candidates_considered: eligible.length,
        candidates_skipped_complete: skippedComplete,
        batch_limit: BULK_METADATA_BATCH_LIMIT,
        metadata_items_enriched: 0,
        metadata_fields_updated: 0,
        posters_attached: 0,
        provider_errors: [],
        no_match: 0,
        no_changes: 0,
        failed: 0,
        stopped_reason:
          candidates.length === 0
            ? "No incomplete metadata candidates found"
            : undefined,
      };

      if (candidates.length === 0) {
        return result;
      }

      // A Stop pressed before this run started must not cancel it.
      stopBulkRef.current = false;
      showStartingProgress(label, task, candidates.length);
      for (let index = 0; index < candidates.length; index += 1) {
        // The Stop button must actually stop this loop: check before every
        // item, not just between batches. A stopped run still reports the
        // items it already posted.
        if (stopBulkRef.current) {
          result.stopped_reason = "Stopped by user";
          break;
        }
        const item = candidates[index];
        updateLocalProgress(
          label,
          task,
          index + 1,
          candidates.length,
          `Posting metadata for ${index + 1} of ${candidates.length}`,
        );

        try {
          const check = await withTimeout(
            invoke<SingleItemMetadataCheckResult>(
              "check_media_item_metadata",
              { id: item.id },
            ),
            BULK_ITEM_TIMEOUT_MS,
            `Timed out checking metadata for ${item.title || item.file_path || item.id}`,
          );
          result.items_scanned += 1;
          const changed = check.metadata_fields_updated || 0;
          if (check.metadata_updated || changed > 0) {
            result.metadata_items_enriched += 1;
            result.metadata_fields_updated += changed;
          }
          if (
            !item.poster_path?.trim() &&
            check.updated_item?.poster_path?.trim()
          ) {
            result.posters_attached += 1;
          }
          if (check.status === "no_match") {
            result.no_match += 1;
          } else if (check.status === "no_changes") {
            result.no_changes += 1;
          }
          if (check.provider_errors?.length) {
            result.provider_errors.push(...check.provider_errors);
            result.provider_errors = trimProviderErrors(result.provider_errors);
          }
        } catch (error) {
          result.items_scanned += 1;
          result.failed += 1;
          result.provider_errors.push(
            `${item.title || item.file_path}: ${String(error)}`,
          );
          result.provider_errors = trimProviderErrors(result.provider_errors);
        }
        // Let the UI breathe between items so progress and Stop stay live.
        await yieldToUI();
      }

      if (
        !result.stopped_reason &&
        eligible.filter(itemNeedsMetadata).length > BULK_METADATA_BATCH_LIMIT
      ) {
        result.stopped_reason = `Batch limit reached; run again to continue remaining items`;
      }
      if (result.failed > 0 || result.stopped_reason === "Stopped by user") {
        result.status = "partial";
      }
      return result;
    }, [loadAllLibraryItems]);

  const handleTrackedResult = async (
    label: string,
    query: string,
    result: any,
  ) => {
    setAiResult(result);
    setHistory((prev) => [
      { query, result, time: new Date().toLocaleTimeString() },
      ...prev.slice(0, 19),
    ]);
    let message = `${label} complete`;
    if (isBulkMetadataPostResult(result)) {
      message = formatBulkMetadataPostMessage(label, result);
      await refreshLoadedLibraryPage();
    } else if (isLibraryEnrichmentResult(result)) {
      message = formatLibraryEnrichmentMessage(label, result);
      await refreshLoadedLibraryPage();
    } else if (isAdultMetadataGatherResult(result)) {
      message = formatAdultMetadataGatherMessage(label, result);
      await refreshLoadedLibraryPage();
    } else if (result?.type === "source_discovery" || result?.paths) {
      const discovery = result as SourceDiscoveryResult;
      message = `${label}: found ${discovery.discovered || 0}, added ${discovery.added || 0}, already configured ${discovery.existing || 0}`;
      await refreshLoadedLibraryPage();
    } else if (result?.type === "ai_library_manage") {
      message = `${label}: ${result.status || "complete"}, ${result.total_updated || 0} real updates`;
      await refreshLoadedLibraryPage();
    } else if (result?.type === "purge_photo_items") {
      message =
        result.message ||
        `Removed ${result.rows_removed ?? 0} photo/poster items from library`;
      await refreshLoadedLibraryPage();
    }
    addStatusMessage(message);
    showFinishedProgress(label, message);
  };

  // Issue 1: follow a started (or busy) enrichment job in the background.
  // The start invoke already returned, so this never blocks the UI: it is
  // a chain of 1s-apart status polls that mirrors progress into the popup
  // and, on completion, delivers the full report to handleTrackedResult
  // exactly as the old synchronous invoke used to.
  const trackEnrichmentJob = useCallback(
    async (start: EnrichmentJobStart, label: string, query: string) => {
      const token = ++jobPollTokenRef.current;
      setActiveJobId(start.job_id);
      if (start.status === "busy") {
        addStatusMessage(
          `${label} is already running; following the active job instead of starting a second one.`,
        );
      }
      try {
        const finished = await pollEnrichmentJob(invoke, start.job_id, {
          intervalMs: 1000,
          onProgress: (status) => {
            if (jobPollTokenRef.current !== token) return;
            setMetadataProgress({
              active: status.status === "running",
              task:
                status.kind === "adult_metadata"
                  ? "adult_metadata_gather"
                  : "library_enrichment",
              label,
              current: status.current,
              total: status.total,
              percent: status.percent,
              message: status.message,
            });
          },
        });
        if (jobPollTokenRef.current !== token) return;
        await handleTrackedResult(label, query, finished.result ?? finished);
      } catch (error) {
        if (jobPollTokenRef.current !== token) return;
        addStatusMessage(`${label} stopped: ${error}`);
        showFinishedProgress(label, `${label} stopped: ${error}`);
      } finally {
        if (jobPollTokenRef.current === token) setActiveJobId(null);
      }
    },
    [addStatusMessage, handleTrackedResult],
  );

  // Issue 1: a job outlives tab navigation (it runs server-side). When this
  // tab mounts, resume following a still-running job instead of leaving the
  // user with no completion signal. Runs once per mount.
  useEffect(() => {
    if (jobResumeAttemptedRef.current) return;
    jobResumeAttemptedRef.current = true;
    let cancelled = false;
    void (async () => {
      try {
        const status = await fetchEnrichmentJobStatus(invoke);
        if (cancelled || status.status !== "running" || !status.job_id) return;
        void trackEnrichmentJob(
          {
            job_id: status.job_id,
            kind: status.kind,
            status: "started",
            message: status.message,
          },
          status.kind === "adult_metadata"
            ? "Adult Metadata Gather"
            : "Enrich Library Metadata",
          status.kind === "adult_metadata"
            ? "Run adult metadata gather"
            : "Enrich Library Metadata",
        );
      } catch {
        // No job to resume; the tab simply starts clean.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [trackEnrichmentJob]);

  // Invalidate any in-flight poll loop when the tab unmounts. The job
  // itself keeps running server-side; remounting resumes following it.
  useEffect(() => {
    return () => {
      jobPollTokenRef.current += 1;
    };
  }, []);

  const runQuery = async () => {
    const cleanPrompt = prompt.trim();
    if (!cleanPrompt) return;

    // The Stop button bumps this token; a late result from a cancelled or
    // timed-out call is dropped instead of overwriting the log, and a stale
    // run's cleanup never clears a newer run's processing flag.
    const runToken = aiRunTokenRef.current;

    const wantsBulkMetadata =
      /(gather metadata|enrich metadata|post metadata|attach posters|poster artwork|metadata posters)/i.test(
        cleanPrompt,
      ) && !/adult metadata|adult providers|chapter images/i.test(cleanPrompt);

    if (wantsBulkMetadata) {
      const label = "Post Metadata & Posters";
      showStartingProgress(label, "bulk_metadata_post");
      setAiProcessing(true);
      addStatusMessage(`Running: ${label}...`);
      try {
        const result = await runBulkMetadataPost();
        await handleTrackedResult(label, cleanPrompt, result);
      } catch (e) {
        const errResult = { status: "error", message: String(e) };
        setAiResult(errResult);
        setHistory((prev) => [
          {
            query: cleanPrompt,
            result: errResult,
            time: new Date().toLocaleTimeString(),
          },
          ...prev.slice(0, 19),
        ]);
        addStatusMessage(`${label} failed: ${e}`);
        showFinishedProgress(label, `${label} failed: ${e}`);
      } finally {
        if (aiRunTokenRef.current === runToken) {
          setAiProcessing(false);
          setPrompt("");
        }
      }
      return;
    }

    const tracksAdultGather =
      !IS_STORE_SAFE &&
      /adult metadata|chapter images|adult providers/i.test(cleanPrompt);
    if (tracksAdultGather) {
      const label = "Adult Metadata Gather";
      showStartingProgress(label, "adult_metadata_gather");
      setAiProcessing(true);
      addStatusMessage(`Running: ${label}...`);
      try {
        const started = await withTimeout(
          invoke<EnrichmentJobStart>("gather_adult_metadata"),
          AI_CALL_TIMEOUT_MS,
          AI_CALL_TIMEOUT_MESSAGE,
        );
        // Issue 1: the invoke returns immediately with a job start now.
        // Do not hold the Query button (or the tab) hostage for the whole
        // gather; follow the job in the background instead. The finally
        // block below still clears aiProcessing and the prompt.
        if (isEnrichmentJobStart(started)) {
          void trackEnrichmentJob(started, label, cleanPrompt);
          return;
        }
        await handleTrackedResult(label, cleanPrompt, started);
      } catch (e) {
        const message = e instanceof TimeoutError ? AI_CALL_TIMEOUT_MESSAGE : String(e);
        const errResult = { status: "error", message };
        setAiResult(errResult);
        setHistory((prev) => [
          {
            query: cleanPrompt,
            result: errResult,
            time: new Date().toLocaleTimeString(),
          },
          ...prev.slice(0, 19),
        ]);
        addStatusMessage(`${label} failed: ${message}`);
        showFinishedProgress(label, `${label} failed: ${message}`);
      } finally {
        if (aiRunTokenRef.current === runToken) {
          setAiProcessing(false);
          setPrompt("");
        }
      }
      return;
    }

    setAiProcessing(true);
    addStatusMessage(`AI processing: ${cleanPrompt.substring(0, 50)}...`);
    try {
      const result = await withTimeout(
        invoke<any>("ai_query", { prompt: cleanPrompt }),
        AI_CALL_TIMEOUT_MS,
        AI_CALL_TIMEOUT_MESSAGE,
      );
      if (aiRunTokenRef.current !== runToken) return;
      // Issue 1: ai_query now returns a job start for whole-library work
      // (LibraryAutomation, same shape as the adult gather) instead of
      // awaiting the whole library. Release the buttons and follow the job
      // in the background; other routes return final results as before.
      if (isEnrichmentJobStart(result)) {
        const jobLabel = result.kind === "adult_metadata" ? "Adult Metadata Gather" : "Enrich Library Metadata";
        addStatusMessage(
          `${jobLabel} started in the background; library navigation stays available while it runs.`,
        );
        void trackEnrichmentJob(result, jobLabel, cleanPrompt);
        return;
      }
      setAiResult(result);
      setHistory((prev) => [
        { query: cleanPrompt, result, time: new Date().toLocaleTimeString() },
        ...prev.slice(0, 19),
      ]);
      addStatusMessage("AI query complete");
    } catch (e) {
      if (aiRunTokenRef.current !== runToken) return;
      const message = e instanceof TimeoutError ? AI_CALL_TIMEOUT_MESSAGE : String(e);
      const errResult = { status: "error", message };
      setAiResult(errResult);
      setHistory((prev) => [
        {
          query: cleanPrompt,
          result: errResult,
          time: new Date().toLocaleTimeString(),
        },
        ...prev.slice(0, 19),
      ]);
      addStatusMessage(`AI error: ${message}`);
    } finally {
      if (aiRunTokenRef.current === runToken) {
        setAiProcessing(false);
        setPrompt("");
      }
    }
  };

  const runInference = async () => {
    if (!prompt.trim()) return;
    setAiProcessing(true);
    // Same stop token as runQuery: Stop drops this run's late result and
    // a stale cleanup never clears a newer run's processing flag.
    const runToken = aiRunTokenRef.current;
    try {
      const result = await withTimeout(
        invoke<any>("ai_inference", {
          input: prompt,
          model,
          imageUrl: imageUrl.trim() || null,
        }),
        AI_CALL_TIMEOUT_MS,
        AI_CALL_TIMEOUT_MESSAGE,
      );
      if (aiRunTokenRef.current !== runToken) return;
      setAiResult(result);
      setHistory((prev) => [
        {
          query: `[Inference] ${prompt}`,
          result,
          time: new Date().toLocaleTimeString(),
        },
        ...prev.slice(0, 19),
      ]);
      addStatusMessage("AI inference complete");
      await loadAiConfig();
    } catch (e) {
      if (aiRunTokenRef.current !== runToken) return;
      const message = e instanceof TimeoutError ? AI_CALL_TIMEOUT_MESSAGE : String(e);
      addStatusMessage(`Inference failed: ${message}`);
    } finally {
      if (aiRunTokenRef.current === runToken) {
        setAiProcessing(false);
      }
    }
  };

  const saveToken = async () => {
    try {
      await invoke("set_hf_token", { token: hfToken });
      setHasHfToken(Boolean(hfToken.trim()));
      setHfToken("");
      addStatusMessage(
        "Hugging Face token saved and retained for AI inference",
      );
      await loadAiConfig();
    } catch (e) {
      addStatusMessage(`Failed: ${e}`);
    }
  };

  const saveModel = async () => {
    try {
      await invoke("set_ai_model", { model });
      addStatusMessage(`AI model set to: ${model}`);
      await loadAiConfig();
    } catch (e) {
      addStatusMessage(`Failed: ${e}`);
    }
  };

  const openLink = (url: string) => {
    window.open(url, "_blank", "noopener,noreferrer");
  };

  const runQuickAction = async (action: QuickAction) => {
    if (aiProcessing) return;
    setPrompt(action.q);
    if (!action.runNow) return;

    if (action.progressTask) {
      showStartingProgress(action.label, action.progressTask);
    }

    setAiProcessing(true);
    addStatusMessage(`Running: ${action.label}...`);
    try {
      const result = await action.runNow();
      // Issue 1: job-backed actions (Enrich Library Metadata, Enrich +
      // Normalize Filenames, Adult Metadata Gather) return a job start
      // immediately now. Release the buttons and follow the job in the
      // background instead of awaiting the whole library pass; the
      // finally block still clears aiProcessing. A second start while a
      // job runs returns "busy" and simply follows the active job.
      if (isEnrichmentJobStart(result)) {
        setAiProcessing(false);
        void trackEnrichmentJob(result, action.label, action.q);
        return;
      }
      await handleTrackedResult(action.label, action.q, result);
    } catch (e) {
      addStatusMessage(`${action.label} failed: ${e}`);
      if (action.progressTask) {
        showFinishedProgress(action.label, `${action.label} failed: ${e}`);
      }
    } finally {
      setAiProcessing(false);
    }
  };

  const quickActions: QuickAction[] = [
    {
      label: "Network Diagnostics",
      icon: Network,
      q: "Run network diagnostics",
      runNow: () => invoke("ai_query", { prompt: "Run network diagnostics" }),
    },
    {
      label: "Check Sources",
      icon: FolderSearch,
      q: "Check all media sources",
      runNow: () => invoke("ai_query", { prompt: "Check all media sources" }),
    },
    {
      label: "Discover Media Sources",
      icon: FolderSearch,
      q: "Discover media sources",
      runNow: () => invoke("discover_media_sources"),
    },
    {
      label: "Check Providers",
      icon: Database,
      q: "Check metadata providers",
      runNow: () => invoke("ai_query", { prompt: "Check metadata providers" }),
    },
    {
      label: "Run Full AI Library Management",
      icon: Brain,
      q: "Scan, enrich metadata, normalize titles and filenames, attach posters, write NFO files, and analyze duplicates",
      progressTask: "ai_library_manage",
      runNow: () => invoke("ai_library_manage", { tasks: null }),
    },
    {
      label: "Post Metadata & Posters",
      icon: Sparkles,
      q: "Post metadata and attach posters to all incomplete media files",
      progressTask: "bulk_metadata_post",
      runNow: runBulkMetadataPost,
    },
    {
      label: "Enrich Library Metadata",
      icon: Sparkles,
      q: "Enrich Library Metadata",
      progressTask: "library_enrichment",
      runNow: () => invoke("run_library_enrichment", { renameFiles: false }),
    },
    {
      label: "Apply Embedded Titles",
      icon: Tag,
      q: "Apply embedded titles to existing library",
      runNow: () => invoke("apply_embedded_titles"),
    },
    {
      label: "Enrich + Normalize Filenames",
      icon: Tag,
      q: "Enrich + Normalize Filenames",
      progressTask: "library_enrichment",
      runNow: () => invoke("run_library_enrichment", { renameFiles: true }),
    },
    {
      label: "Adult Metadata Gather",
      icon: Sparkles,
      q: "Run adult metadata gather for installed providers and save provider posters and metadata",
      progressTask: "adult_metadata_gather",
      runNow: () => invoke("gather_adult_metadata"),
    },
    {
      label: "Purge Photo Items",
      icon: Trash2,
      q: "Purge all photo/poster items incorrectly listed as standalone media",
      runNow: () => invoke("purge_photo_items"),
    },
  ].filter((action) => !IS_STORE_SAFE || action.progressTask !== "adult_metadata_gather");

  return (
    <div className="space-y-5">
      {showMetadataProgress && (
        <motion.div
          initial={{ opacity: 0, y: 16, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 16, scale: 0.98 }}
          className="fixed right-5 bottom-5 z-[90] w-[min(360px,calc(100vw-2rem))] glass-panel p-4 border border-cv-accent/25 shadow-2xl"
        >
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              <div className="text-sm font-bold text-cv-text truncate">
                {formattedProgress.label}
              </div>
              <div className="text-[11px] text-cv-subtext mt-1 truncate">
                {formattedProgress.message}
              </div>
            </div>
            <div className="text-xl font-bold text-cv-accent tabular-nums">
              {formattedProgress.percent}%
            </div>
          </div>
          <div className="mt-3 h-2 rounded-full bg-white/10 overflow-hidden">
            <motion.div
              className="h-full rounded-full"
              style={{
                background:
                  "linear-gradient(90deg, var(--cv-accent), var(--cv-neon-1))",
              }}
              animate={{ width: `${formattedProgress.percent}%` }}
              transition={{ duration: 0.25 }}
            />
          </div>
          {formattedProgress.total > 0 && (
            <div className="mt-2 text-[10px] text-cv-subtext tabular-nums">
              {formattedProgress.current} / {formattedProgress.total} items
            </div>
          )}
        </motion.div>
      )}

      <div
        className="glass-panel p-5 relative overflow-hidden"
        style={{ minHeight: 280 }}
      >
        <div className="absolute inset-0 z-0">
          {settings.ai_visualizer !== "false" && <AIVisualizer active={aiProcessing} />}
        </div>
        <div className="relative z-10">
          <div className="flex items-center justify-between mb-4">
            <h3 className="text-sm font-bold flex items-center gap-2">
              <Brain size={16} className="text-cv-accent" /> AI Agent
            </h3>
            <button
              onClick={() => setShowConfig(!showConfig)}
              className="cv-btn cv-btn-secondary text-xs"
            >
              <Settings size={12} /> Configure
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 mb-4">
            <div className="glass-panel-2 p-3 rounded-xl">
              <div className="text-[10px] uppercase tracking-[0.2em] text-cv-subtext">
                HF Token
              </div>
              <div className="mt-1 flex items-center gap-2 text-sm font-bold">
                <ShieldCheck
                  size={14}
                  className={hasHfToken ? "text-emerald-300" : "text-amber-300"}
                />
                {hasHfToken ? "Configured" : "Missing"}
              </div>
            </div>
            <div className="glass-panel-2 p-3 rounded-xl md:col-span-2">
              <div className="text-[10px] uppercase tracking-[0.2em] text-cv-subtext">
                Model
              </div>
              <div className="mt-1 truncate text-sm font-bold text-cv-text">
                {model}
              </div>
              <button onClick={() => setShowModelCatalog(true)} className="cv-btn cv-btn-gold mt-3 text-xs">
                <Sparkles size={12} /> Select Free HF Model
              </button>
            </div>
          </div>

          <div className="flex gap-3 mt-auto pt-20">
            <input
              type="text"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && runQuery()}
              placeholder="Ask AI anything... or type: gather metadata / attach posters"
              className="cv-input flex-1 bg-black/40"
            />
            <button
              onClick={runQuery}
              disabled={aiProcessing}
              className="cv-btn cv-btn-primary"
            >
              {aiProcessing ? (
                <Loader size={14} className="animate-spin" />
              ) : (
                <Send size={14} />
              )}
              Query
            </button>
            <button
              onClick={runInference}
              disabled={aiProcessing || !hasHfToken}
              className="cv-btn cv-btn-gold disabled:opacity-45 disabled:cursor-not-allowed"
              title={
                !hasHfToken
                  ? "Save a Hugging Face token before inference"
                  : undefined
              }
            >
              <Sparkles size={14} /> Inference
            </button>
            {(aiProcessing || activeJobId) && (
              <button
                onClick={() => void stopAiAgent()}
                className="cv-btn cv-btn-danger"
                title="Stop the active AI or metadata operation"
              >
                <Square size={14} /> Stop AI Agent
              </button>
            )}
          </div>
          <div className="mt-2">
            <input
              type="text"
              value={imageUrl}
              onChange={(e) => setImageUrl(e.target.value)}
              placeholder="Optional image URL for multimodal query (jpg/png/webp)"
              className="cv-input w-full bg-black/30 text-xs"
            />
          </div>

          <div className="flex flex-wrap gap-2 mt-3">
            {quickActions.map((action) => (
              <button
                key={action.label}
                disabled={aiProcessing}
                onClick={() => runQuickAction(action)}
                className="cv-btn cv-btn-secondary text-[10px] py-1 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <action.icon size={10} /> {action.label}
              </button>
            ))}
          </div>
          {!IS_STORE_SAFE && <button
            disabled={aiProcessing}
            onClick={async () => {
              if (!window.confirm("Mark every item currently indexed in CinaVault as adult? Existing poster and backdrop references will be preserved. Future imports will continue to use normal classification.")) return;
              setAiProcessing(true);
              try {
                const result = await invoke<any>("convert_entire_library_to_adult");
                await handleTrackedResult("Convert Entire Library to Adult", "Convert entire library to adult", result);
                await refreshLoadedLibraryPage();
              } catch (error) {
                addStatusMessage(`Adult library conversion failed: ${error}`);
              } finally {
                setAiProcessing(false);
              }
            }}
            className="cv-btn cv-btn-danger mt-3 text-xs disabled:opacity-50"
          >
            Mark Current Inventory Adult (CinaVault Only)
          </button>}
        </div>
      </div>

      {showConfig && (
        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          className="glass-panel p-5"
        >
          <h3 className="text-sm font-bold mb-4 flex items-center gap-2">
            <Cpu size={16} className="text-cv-accent" /> AI Model Configuration
          </h3>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="section-label">Hugging Face Token</label>
              <div className="flex gap-2">
                <input
                  type="password"
                  value={hfToken}
                  onChange={(e) => setHfToken(e.target.value)}
                  className="cv-input flex-1"
                  placeholder={
                    hasHfToken ? "Token already configured" : "hf_..."
                  }
                />
                <button
                  onClick={saveToken}
                  className="cv-btn cv-btn-primary text-xs"
                >
                  <Key size={12} /> Save
                </button>
                <button
                  onClick={() =>
                    openLink("https://huggingface.co/settings/tokens")
                  }
                  className="cv-btn cv-btn-secondary text-xs"
                >
                  <ExternalLink size={12} /> Get API Key
                </button>
              </div>
              <div className="text-[10px] text-cv-subtext mt-1">
                Status: {hasHfToken ? "configured and retained" : "missing"}.
                Existing tokens are never displayed.
              </div>
            </div>
            <div>
              <label className="section-label">AI Model</label>
              <div className="flex gap-2">
                <input
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                  className="cv-input flex-1"
                  placeholder={DEFAULT_HF_MODEL}
                />
                <button
                  onClick={saveModel}
                  className="cv-btn cv-btn-primary text-xs"
                >
                  <Cpu size={12} /> Set
                </button>
                <button
                  onClick={() => setShowModelCatalog(true)}
                  className="cv-btn cv-btn-gold text-xs"
                >
                  <Sparkles size={12} /> Browse Free Models
                </button>
              </div>
              <div className="text-[10px] text-cv-subtext mt-1">
                Default: {DEFAULT_HF_MODEL}
              </div>
            </div>
          </div>
          <div className="mt-3 text-[10px] text-cv-subtext">
            Inference URL: {inferenceUrl}
          </div>
          {!IS_STORE_SAFE && <div className="mt-5 border-t border-white/10 pt-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h4 className="text-xs font-bold">Adult metadata providers</h4>
                <p className="mt-1 text-[10px] text-cv-subtext">Only adult providers are used by Adult Metadata Gather. Saved credentials are never shown here.</p>
              </div>
              <button type="button" onClick={() => void saveAdultProviders()} disabled={adultProviderBusy !== null} className="cv-btn cv-btn-primary text-xs disabled:opacity-50"><Key size={12} /> {adultProviderBusy === "save" ? "Saving…" : "Save adult providers"}</button>
            </div>
            <div className="mt-3 grid gap-3">
              {adultProviders.map((provider) => {
                const label = ADULT_PROVIDER_LABELS[provider.key] || provider.key;
                const endpoint = provider.key === "porn_site_nuxt";
                const acceptsCredential = ["tpdb", "stashdb", "porn_site_nuxt"].includes(provider.key);
                return <div key={provider.key} className="glass-panel-2 rounded-lg border border-white/10 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <label className="flex items-center gap-2 text-xs font-semibold"><input type="checkbox" checked={provider.enabled} onChange={(event) => setAdultProviders((items) => items.map((item) => item.key === provider.key ? { ...item, enabled: event.target.checked } : item))} /> {label}</label>
                    <span className={`text-[10px] ${provider.enabled ? "text-cv-accent" : "text-cv-subtext"}`}>{provider.enabled ? (provider.configured || !acceptsCredential ? "enabled" : "enabled — needs setup") : "disabled"}</span>
                  </div>
                  {acceptsCredential && <div className="mt-2 flex flex-wrap gap-2"><input type={endpoint ? "url" : "password"} value={adultProviderValues[provider.key] || ""} onChange={(event) => setAdultProviderValues((values) => ({ ...values, [provider.key]: event.target.value }))} className="cv-input min-w-[14rem] flex-1 text-xs" placeholder={endpoint ? (provider.masked_credential ? "Endpoint saved — enter replacement" : "https://your-adult-provider.example/api") : (provider.masked_credential ? "Credential saved — enter replacement" : "Enter credential")} /><button type="button" onClick={() => void testAdultProvider(provider)} disabled={adultProviderBusy !== null} className="cv-btn cv-btn-secondary text-xs disabled:opacity-50">{adultProviderBusy === provider.key ? "Testing…" : "Live test"}</button></div>}
                  {!acceptsCredential && <p className="mt-2 text-[10px] text-cv-subtext">{provider.key === "pgma" ? "Local sidecar bridge; no credential required." : "This provider is used only when its installed integration is available."}</p>}
                </div>;
              })}
            </div>
            {adultProviderNotice && <p role="status" className="mt-3 text-[10px] text-cv-subtext">{adultProviderNotice}</p>}
          </div>}
        </motion.div>
      )}

      {showModelCatalog && (
        <div className="fixed inset-0 z-[120] flex items-center justify-center bg-black/80 p-4" role="dialog" aria-modal="true" aria-label="Hugging Face model selection">
          <motion.div initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} className="glass-panel w-full max-w-3xl p-5">
            <div className="mb-4 flex items-start justify-between gap-4">
              <div><h3 className="text-base font-bold">Hugging Face Free Model Catalog</h3><p className="mt-1 text-xs text-cv-subtext">Public, ungated choices only. Reasoning-capable models are labeled.</p></div>
              <button onClick={() => setShowModelCatalog(false)} className="cv-btn cv-btn-secondary text-xs">Close</button>
            </div>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {HF_FREE_MODELS.map((candidate) => (
                <button key={candidate.id} onClick={() => { setModel(candidate.id); setShowModelCatalog(false); }} className={`glass-panel-2 rounded-xl border p-4 text-left transition-colors ${model === candidate.id ? "border-cv-accent" : "border-white/10 hover:border-white/25"}`}>
                  <div className="flex items-center justify-between gap-2"><span className="text-sm font-bold">{candidate.name}</span>{candidate.reasoning && <span className="rounded bg-cv-accent/15 px-2 py-1 text-[9px] font-bold text-cv-accent">REASONING</span>}</div>
                  <div className="mt-2 break-all font-mono text-[10px] text-cv-subtext">{candidate.id}</div>
                  <div className="mt-2 text-xs text-cv-subtext">{candidate.note}</div>
                </button>
              ))}
            </div>
            <div className="mt-4 text-[10px] text-cv-subtext">Selecting a card fills the model field. Press Set to save it permanently.</div>
          </motion.div>
        </div>
      )}

      <div className="glass-panel p-5">
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-sm font-bold flex items-center gap-2">
            <ShieldCheck size={16} className="text-cv-accent" /> Vision ID — Poster Verification
          </h3>
          {visionIdRunning ? (
            <button onClick={stopVisionIdCheck} className="cv-btn cv-btn-danger text-xs">
              <Square size={12} /> Stop
            </button>
          ) : (
            <button onClick={() => void runVisionIdCheck()} className="cv-btn cv-btn-primary text-xs">
              <Sparkles size={12} /> Run Vision ID Check Now
            </button>
          )}
        </div>
        <p className="text-xs text-cv-subtext mb-4">
          The local vision model reads each poster and checks it against the stored title and
          year. Mismatches are flagged for review — nothing is changed or deleted.
        </p>
        <label className="flex items-center gap-2 text-xs font-semibold">
          <input
            type="checkbox"
            checked={visionIdAutoEnabled}
            onChange={(event) => void setVisionIdAuto(event.target.checked)}
          />
          Run automatically at startup
        </label>
        <div className="mt-3 text-[10px] text-cv-subtext">
          {visionIdFlagCount > 0
            ? `${visionIdFlagCount} poster${visionIdFlagCount === 1 ? "" : "s"} currently flagged as mismatched.`
            : "No posters are currently flagged as mismatched."}
        </div>
        {visionIdRunning && (
          <div className="mt-2 text-[10px] text-cv-subtext tabular-nums">
            {visionIdProgress
              ? `Checking ${visionIdProgress.done} / ${visionIdProgress.total} posters…`
              : "Starting…"}
          </div>
        )}
        {visionIdSummary && !visionIdRunning && (
          <div className="mt-2 text-[10px] text-cv-subtext">
            {visionIdSummary.errorCode
              ? "The check could not run — the local AI model is unavailable."
              : `Checked ${visionIdSummary.checked} posters: ${visionIdSummary.flagged} newly flagged as mismatched.`}
          </div>
        )}
      </div>

      {(aiResult || history.length > 0) && (
        <div className="glass-panel p-5">
          <h3 className="text-sm font-bold mb-3">AI Activity Log</h3>

          {aiResult && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              className="glass-panel-2 p-4 rounded-lg mb-3"
            >
              <div className="text-xs font-semibold mb-2 text-cv-accent">
                Latest Result
              </div>
              <pre className="text-xs text-cv-subtext whitespace-pre-wrap font-mono max-h-48 overflow-y-auto">
                {formatResultSummary(aiResult)}
              </pre>
            </motion.div>
          )}

          {history.length > 0 && (
            <div className="space-y-1 max-h-60 overflow-y-auto">
              {history.map((entry, i) => (
                <div
                  key={i}
                  className="flex items-start gap-3 py-2 px-3 rounded hover:bg-white/[0.02] text-xs"
                >
                  <span className="text-cv-subtext shrink-0">{entry.time}</span>
                  <div className="flex-1 min-w-0">
                    <div className="font-medium truncate">{entry.query}</div>
                    <div className="text-cv-subtext text-[10px] truncate">
                      {entry.result?.status || "completed"} —{" "}
                      {entry.result?.type || "inference"}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
