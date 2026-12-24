// Vision ID, presented for people rather than engineers: what it does,
// how much of the library it has covered, and one button to run it.
// The deep controls stay in the AI diagnostics tab; this card is the
// consumer surface the UX review asks for on Home and in Settings → AI.
import { useCallback, useEffect, useRef, useState } from "react";
import type { JSX } from "react";
import { invoke } from "@tauri-apps/api/core";
import { AlertTriangle, Play, ShieldCheck, Square } from "lucide-react";

import { useAppStore } from "../../store/appStore";
import {
  loadMetadataFlags,
  type MetadataFlag,
  type VerificationPassHandle,
} from "../../services/metadataVerification";
import {
  AI_METADATA_AUTOVERIFY_SETTING,
  beginMetadataVerificationPass,
  isMetadataVerificationAutopilotEnabled,
} from "../../services/metadataVerificationAutopilot";

interface VisionIdSummary {
  checked: number;
  flagged: number;
  errorCode: string | null;
}

export default function VisionIdCard({
  onReviewFlagged,
}: {
  onReviewFlagged?: () => void;
}): JSX.Element {
  const mediaItems = useAppStore((state) => state.mediaItems);
  const setSetting = useAppStore((state) => state.setSetting);
  const setActiveTab = useAppStore((state) => state.setActiveTab);
  const addStatusMessage = useAppStore((state) => state.addStatusMessage);

  const [flags, setFlags] = useState<MetadataFlag[]>([]);
  const [autoEnabled, setAutoEnabled] = useState(true);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [summary, setSummary] = useState<VisionIdSummary | null>(null);
  const handleRef = useRef<VerificationPassHandle | null>(null);

  const loadState = useCallback(async () => {
    const [setting, loadedFlags] = await Promise.all([
      invoke<string | null>("get_setting", {
        key: AI_METADATA_AUTOVERIFY_SETTING,
      }).catch(() => null),
      loadMetadataFlags().catch(() => [] as MetadataFlag[]),
    ]);
    setAutoEnabled(isMetadataVerificationAutopilotEnabled(setting));
    setFlags(loadedFlags);
  }, []);

  useEffect(() => {
    void loadState();
    const reload = () => void loadState();
    window.addEventListener("cinavault:library-refresh", reload);
    return () => window.removeEventListener("cinavault:library-refresh", reload);
  }, [loadState]);

  const totalTitles = mediaItems.length;
  const postersFound = mediaItems.filter((item) => item.poster_path?.trim()).length;
  const checkedCount = mediaItems.filter((item) => item.verified).length;

  const setAuto = async (enabled: boolean) => {
    setAutoEnabled(enabled);
    setSetting(AI_METADATA_AUTOVERIFY_SETTING, enabled ? "true" : "false");
    await invoke("set_setting", {
      key: AI_METADATA_AUTOVERIFY_SETTING,
      value: enabled ? "true" : "false",
    }).catch(() => undefined);
  };

  const runCheck = async () => {
    if (running) return;
    setRunning(true);
    setSummary(null);
    setProgress(null);
    try {
      const handle = await beginMetadataVerificationPass((done, total) =>
        setProgress({ done, total }),
      );
      handleRef.current = handle;
      const outcome = await handle.promise;
      setSummary({
        checked: outcome.checked,
        flagged: outcome.flagged.length,
        errorCode: outcome.errorCode,
      });
      await loadState();
      window.dispatchEvent(
        new CustomEvent("cinavault:library-refresh", {
          detail: { reason: "vision-id-check" },
        }),
      );
    } catch (error) {
      addStatusMessage(`Vision ID check failed: ${String(error)}`);
    } finally {
      handleRef.current = null;
      setRunning(false);
    }
  };

  const reviewFlagged = () => {
    if (onReviewFlagged) onReviewFlagged();
    else setActiveTab("ai");
  };

  return (
    <section className="glass-panel p-5" aria-label="Vision ID">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-base font-bold text-cv-text">
            <ShieldCheck size={18} className="text-cv-accent" /> Vision ID
          </h2>
          <p className="mt-1 max-w-2xl text-sm leading-6 text-cv-subtext">
            Vision ID reads each poster on this PC and checks that it matches
            the title and year in your library. It flags anything that looks
            wrong — it never changes or deletes your files.
          </p>
        </div>
        {running ? (
          <button
            type="button"
            onClick={() => handleRef.current?.stop()}
            className="cv-btn cv-btn-danger text-xs"
          >
            <Square size={12} /> Stop
          </button>
        ) : (
          <button
            type="button"
            onClick={() => void runCheck()}
            className="cv-btn cv-btn-primary text-xs"
          >
            <Play size={12} /> Run check now
          </button>
        )}
      </div>

      <dl className="mt-4 grid gap-3 sm:grid-cols-3">
        <div className="rounded-xl bg-white/[0.04] p-3">
          <dt className="text-xs text-cv-subtext">Posters found</dt>
          <dd className="mt-1 text-lg font-black text-cv-text">
            {postersFound.toLocaleString()}{" "}
            <span className="text-xs font-semibold text-cv-subtext">
              of {totalTitles.toLocaleString()} titles
            </span>
          </dd>
        </div>
        <div className="rounded-xl bg-white/[0.04] p-3">
          <dt className="text-xs text-cv-subtext">Checked</dt>
          <dd className="mt-1 text-lg font-black text-cv-text">
            {checkedCount.toLocaleString()}
          </dd>
        </div>
        <div className="rounded-xl bg-white/[0.04] p-3">
          <dt className="text-xs text-cv-subtext">Needs review</dt>
          <dd className="mt-1 text-lg font-black text-cv-text">
            {flags.length.toLocaleString()}
          </dd>
        </div>
      </dl>

      <div className="mt-4 flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-2 text-sm font-semibold text-cv-text">
          <input
            type="checkbox"
            checked={autoEnabled}
            onChange={(event) => void setAuto(event.target.checked)}
          />
          Check new posters automatically
        </label>
        {flags.length > 0 && (
          <button
            type="button"
            onClick={reviewFlagged}
            className="cv-btn cv-btn-secondary text-xs"
          >
            <AlertTriangle size={12} /> Review {flags.length} flagged poster
            {flags.length === 1 ? "" : "s"}
          </button>
        )}
      </div>

      {running && (
        <p className="mt-3 text-xs text-cv-subtext" role="status">
          {progress
            ? `Checking ${progress.done} of ${progress.total} posters…`
            : "Starting…"}
        </p>
      )}
      {summary && !running && (
        <p className="mt-3 text-xs text-cv-subtext" role="status">
          {summary.errorCode
            ? "The check could not run — the local AI model is unavailable."
            : `Checked ${summary.checked} posters: ${summary.flagged} newly flagged for review.`}
        </p>
      )}
    </section>
  );
}
