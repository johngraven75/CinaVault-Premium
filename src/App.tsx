// Build 140 Futuristic Application Shell compatibility retained by Build 170.
import "./styles/media-card.css";
import "./styles/cinematic-skin.css";
import "./styles/aurum-motion.css";
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FC, JSX, WheelEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { AnimatePresence, MotionConfig, motion } from "framer-motion";
import { useAppStore, type TabId } from "./store/appStore";
import { WINDOW_TITLE } from "./buildInfo";
import { applyTheme } from "./themes";
import "./data/pluginAdapterInitialize";
import Sidebar from "./components/Sidebar";
import Header from "./components/Header";
import ExperienceBackdrop from "./components/experience/ExperienceBackdrop";
import HomeTab from "./components/tabs/HomeTab";
import MediaSourcesTab from "./components/tabs/MediaSourcesTab";
import DownloadsTab from "./components/tabs/DownloadsTab";
import LiveTVTab from "./components/tabs/LiveTVTab";
import CastingTab from "./components/tabs/CastingTab";
import ServerTab from "./components/tabs/ServerTab";
import SecurityTab from "./components/tabs/SecurityTab";
import RemoteAccessTab from "./components/tabs/RemoteAccessTab";
import AdvancedTab from "./components/tabs/AdvancedTab";
import CloudNASTab from "./components/tabs/CloudNASTab";
import PluginsTab from "./components/tabs/PluginsTab";
import AIDiagnosticsTab from "./components/tabs/AIDiagnosticsTab";
import HFModelsTab from "./components/tabs/HFModelsTab";
import SettingsTab from "./components/tabs/SettingsTab";
import VaultLock from "./components/VaultLock";
import { getVaultStatus, type VaultStatus } from "./services/vault";
import FirstRunSetup from "./components/setup/FirstRunSetup";
import PremiereMode from "./components/experience/PremiereMode";
import AttractMode from "./components/experience/AttractMode";
import WhosWatchingGate from "./components/profiles/WhosWatchingGate";
import TvModeSuggestion from "./components/TvModeSuggestion";
import LibraryPlayer from "./components/player/LibraryPlayer";
// The agent (WebGL head + chat) loads only when it is switched on.
const HoloAgent = lazy(() => import("./components/agent/HoloAgent"));
import { pluginEngine } from "./data/pluginAdapter";
import { AI_MEDIA_AGENT_ENABLED } from "./services/aiMediaAgent";
import { startAiMediaAutopilot } from "./services/aiMediaAutopilot";
import {
  getWheelDeltaPixels,
  getWheelScrolledTop,
} from "./utils/pageWheelScroll";
import { requestStopPosterAutopilot, startPosterAutopilot } from "./services/aiPosterAutopilot";
import {
  requestStopMetadataVerificationAutopilot,
  startMetadataVerificationAutopilot,
} from "./services/metadataVerificationAutopilot";
import {
  requestStopVisionPass,
  startVisionPass,
  summarizeVisionPass,
} from "./services/posterVisionPass";
import { yieldToUI } from "./services/timeout";
import { getPreferredMediaServer } from "./services/serverProvider";
import { getEnabledCinaVaultFeatures } from "./features/cinavaultFeatureSuite";
import { isFeatureOn, syncFeatureSettingsFromBackend } from "./features/featureFlags";
import { useShellPreferences } from "./features/shellPreferences";
import { useTvMode } from "./features/tvMode";
import {
  ensurePermanentMediaPluginsAtStartup,
  initializePermanentMediaPluginsAtStartup,
} from "./services/startupMediaPluginService";

const TAB_COMPONENTS: Record<TabId, FC> = {
  home: HomeTab,
  sources: MediaSourcesTab,
  downloads: DownloadsTab,
  livetv: LiveTVTab,
  casting: CastingTab,
  server: ServerTab,
  security: SecurityTab,
  remote: RemoteAccessTab,
  advanced: AdvancedTab,
  cloud: CloudNASTab,
  plugins: PluginsTab,
  ai: AIDiagnosticsTab,
  "hf-models": HFModelsTab,
  settings: SettingsTab,
};

const TAB_TITLES: Record<
  TabId,
  { eyebrow: string; title: string; subtitle: string; mode: string }
> = {
  home: { eyebrow: "Your library", title: "Home", subtitle: "Continue watching, discover something new, and browse everything in one place.", mode: "Watch" },
  sources: { eyebrow: "Library", title: "Media Sources", subtitle: "Connect folders, drives, cloud storage, and network libraries.", mode: "Add media" },
  downloads: { eyebrow: "Downloads", title: "Downloads", subtitle: "See what is downloading and what has been added to your library.", mode: "Queue" },
  livetv: { eyebrow: "Television", title: "Live TV", subtitle: "Browse channels, the guide, and live streams.", mode: "Watch live" },
  casting: { eyebrow: "Play elsewhere", title: "Casting", subtitle: "Find TVs and speakers on your network and play your library on them.", mode: "Cast" },
  server: { eyebrow: "Media server", title: "Server", subtitle: "Start, stop, and check the server that shares your library.", mode: "Server" },
  security: { eyebrow: "Privacy and safety", title: "Security", subtitle: "Manage sign-in, encryption, VPN protection, and privacy.", mode: "Security" },
  remote: { eyebrow: "Watch anywhere", title: "Remote Access", subtitle: "Set up secure access to your library away from home.", mode: "Remote" },
  advanced: { eyebrow: "Expert tools", title: "Advanced", subtitle: "Diagnostics, repair controls, and detailed settings for experienced users.", mode: "Advanced" },
  cloud: { eyebrow: "Storage", title: "Cloud & NAS", subtitle: "Connect cloud storage and network drives in one place.", mode: "Storage" },
  plugins: { eyebrow: "Add-ons", title: "Extensions", subtitle: "Manage extra sources, tools, and connections.", mode: "Extensions" },
  ai: { eyebrow: "On this PC", title: "AI", subtitle: "Automatic identification, posters, and library checks, done locally on this computer.", mode: "AI" },
  "hf-models": { eyebrow: "Advanced AI", title: "AI Models", subtitle: "Choose the model CinaVault uses for its AI features.", mode: "Models" },
  settings: { eyebrow: "Preferences", title: "Settings", subtitle: "Change appearance, playback, automation, and app preferences.", mode: "Settings" },
};


const TAB_MOTION_FLAT = {
  initial: { opacity: 0 },
  animate: { opacity: 1 },
  exit: { opacity: 0 },
};

const FLAT_TABS: TabId[] = ["sources", "downloads", "casting", "server", "security", "remote", "advanced", "cloud", "plugins", "ai", "hf-models", "settings"];

// Tab transitions animate only transform and opacity so they stay on the
// compositor; animating filter: blur() repainted the whole workspace each frame.
const TAB_MOTION = {
  initial: {
    opacity: 0,
    y: 28,
    scale: 0.975,
    rotateX: 2.2,
  },
  animate: {
    opacity: 1,
    y: 0,
    scale: 1,
    rotateX: 0,
  },
  exit: {
    opacity: 0,
    y: -16,
    scale: 0.988,
    rotateX: -1.5,
  },
};

function findScrollableAncestor(
  target: Element,
  root: HTMLElement,
): HTMLElement {
  let node: HTMLElement | null =
    target instanceof HTMLElement ? target : target.parentElement;

  while (node && node !== root) {
    const style = window.getComputedStyle(node);
    if (
      /(auto|scroll)/.test(style.overflowY) &&
      node.scrollHeight > node.clientHeight
    ) {
      return node;
    }
    node = node.parentElement;
  }

  return root;
}

function canScrollInDirection(
  element: HTMLElement,
  deltaPixels: number,
): boolean {
  if (deltaPixels > 0) {
    return element.scrollTop + element.clientHeight < element.scrollHeight - 1;
  }
  if (deltaPixels < 0) {
    return element.scrollTop > 0;
  }
  return false;
}

function readLocalPersistedState(): Record<string, string> {
  try {
    const raw = localStorage.getItem("cinavault_state");
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed
      : {};
  } catch {
    return {};
  }
}

async function saveAllSettingsToBackend(
  state: Record<string, string>,
): Promise<void> {
  try {
    localStorage.setItem("cinavault_state", JSON.stringify(state));
  } catch (error) {
    console.warn("Local settings backup failed:", error);
  }
  for (const [key, value] of Object.entries(state)) {
    await invoke("set_setting", { key, value });
  }
}

/**
 * AI fix: defer work to true idle. `requestIdleCallback` fires when the
 * main thread is idle, or at the latest after `timeoutMs` — so a boot pass
 * still runs even on a busy machine, just never ahead of idle work. Falls
 * back to a plain timer where the API is unavailable (older WebViews).
 * Mirrors `scheduleWhenIdle` in aiMediaAutopilot, which is not exported.
 */
function scheduleWhenIdle(callback: () => void, timeoutMs: number): () => void {
  const idleWindow = window as Window & {
    requestIdleCallback?: (
      callback: () => void,
      options?: { timeout: number },
    ) => number;
    cancelIdleCallback?: (id: number) => void;
  };
  if (typeof idleWindow.requestIdleCallback === "function") {
    const id = idleWindow.requestIdleCallback(callback, { timeout: timeoutMs });
    return () => {
      idleWindow.cancelIdleCallback?.(id);
    };
  }
  const timer = window.setTimeout(callback, timeoutMs);
  return () => window.clearTimeout(timer);
}

export default function App(): JSX.Element {
  const {
    activeTab,
    currentTheme,
    sidebarCollapsed,
    settings,
    featureSettings,
    metadataProviders,
    scheduledTasks,
    cloudServices,
    libraryView,
    mediaItems,
    setMediaItems,
    addStatusMessage,
    getPersistedState,
    restorePersistedState,
  } = useAppStore();

  const isSaving = useRef(false);
  const hasRestoredSettings = useRef(false);
  const mainScrollRef = useRef<HTMLDivElement | null>(null);
  const activeTitle = TAB_TITLES[activeTab];
  const featureCount = useMemo(() => getEnabledCinaVaultFeatures().length, []);
  const serverName = useMemo(() => getPreferredMediaServer().primary, []);
  // initializePermanentMediaPluginsAtStartup() re-derives its result from a
  // static plugin bundle check (not reactive state), so it belongs behind
  // useMemo like the two calls above it — calling it bare in the render body
  // re-ran it on every activeTab/theme/etc. change instead of once.
  const startupPluginsReady = useMemo(
    () => initializePermanentMediaPluginsAtStartup().ready,
    [],
  );
  const [vaultGate, setVaultGate] = useState<VaultStatus | null>(null);

  useEffect(() => {
    let cancelled = false;
    getVaultStatus()
      .then((status) => {
        if (cancelled) return;
        // Gate only on a true first run or a configured, locked vault.
        // Legacy plaintext libraries keep opening normally.
        if (status.needsSetup || (status.configured && !status.unlocked)) {
          setVaultGate(status);
        }
      })
      .catch(() => {
        // If the vault commands are unavailable, do not block the app.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const saveState = useCallback(async () => {
    if (isSaving.current || !hasRestoredSettings.current) return;
    isSaving.current = true;
    try {
      await saveAllSettingsToBackend(getPersistedState());
    } catch (error) {
      console.error("Save state error:", error);
      addStatusMessage("Failed to save settings");
    } finally {
      isSaving.current = false;
    }
  }, [getPersistedState, addStatusMessage]);

  useEffect(() => {
    let cancelled = false;

    const initializeApplication = async () => {
      try {
        restorePersistedState(readLocalPersistedState());
        const localState = readLocalPersistedState();
        let persistedState = localState;
        try {
          const backendState =
            await invoke<Record<string, string>>("get_all_settings");
          persistedState = { ...localState, ...backendState };
        } catch (error) {
          console.warn("Backend settings unavailable; using local state:", error);
        }

        restorePersistedState(persistedState);
        try {
          await syncFeatureSettingsFromBackend();
        } catch (error) {
          console.warn("Saved feature switches unavailable; using defaults:", error);
        }
        hasRestoredSettings.current = true;
        if (cancelled) return;

        // These two don't depend on each other's results, so run them
        // concurrently instead of back to back — the media-tools check in
        // particular is a real network/subprocess round trip on the Rust
        // side and was previously the dominant cost in cold-start time.
        const [, mediaTools] = await Promise.all([
          pluginEngine.initialize(),
          ensurePermanentMediaPluginsAtStartup(),
        ]);
        if (!mediaTools.ready) {
          const missing = mediaTools.tools
            .filter((tool) => !tool.installed)
            .map((tool) => tool.id)
            .join(", ");
          console.warn("Media tools need attention:", missing || "unknown tools");
          addStatusMessage(
            "Some library tools need attention. Open Advanced to run a repair.",
          );
        } else {
          addStatusMessage("Your library tools are ready");
        }

        const appWindow = getCurrentWindow();
        await appWindow.setTitle(WINDOW_TITLE);
      } catch (error) {
        console.error("Initialization error:", error);
        addStatusMessage("Failed to initialize application");
      }
    };

    void initializeApplication();
    return () => {
      cancelled = true;
    };
  }, [restorePersistedState, addStatusMessage]);

  useEffect(() => {
    return startAiMediaAutopilot({
      enabled: () =>
        useAppStore.getState().settings.ai_media_autopilot_enabled !== "false",
      addStatusMessage,
      setMediaItems,
      intervalMinutes: Number(settings.ai_media_autopilot_interval_minutes || 30),
    });
  }, [addStatusMessage, setMediaItems, settings.ai_media_autopilot_interval_minutes]);

  // Local AI vision: warm the bundled CLIP model once the UI is idle, then
  // check unverified posters and read new ones in the background. No user
  // input; a Hugging Face token only adds printed-text reading.
  //
  // AI fix: the passes used to fire 8 s after launch and run chained on
  // the main thread, freezing the UI in bursts. They now wait for true idle
  // (30 s at the latest), yield between passes, and surface progress through
  // the status messages. The effect cleanup is the stop: it cancels the
  // deferred start and asks any running pass to stop at its next item
  // boundary (requestStopPosterAutopilot / requestStopVisionPass /
  // requestStopMetadataVerificationAutopilot).
  useEffect(() => {
    let cancelled = false;
    const cancelIdle = scheduleWhenIdle(() => {
      void (async () => {
        if (cancelled) return;
        const result = await startPosterAutopilot();
        if (cancelled) return;
        if (result && (result.verified.length > 0 || result.flagged.length > 0)) {
          addStatusMessage(
            `AI vision checked ${result.checked} posters: ${result.verified.length} confirmed, ${result.flagged.length} look mismatched.`,
          );
        }
        // Yield so the two main-thread passes never run back-to-back
        // without letting the UI thread breathe.
        await yieldToUI();
        if (cancelled) return;
        const vision = await startVisionPass();
        if (cancelled) return;
        const summary = vision && summarizeVisionPass(vision);
        if (summary) addStatusMessage(summary);
        // Yield again before the third pass so the UI breathes.
        await yieldToUI();
        if (cancelled) return;
        const verification = await startMetadataVerificationAutopilot();
        if (cancelled) return;
        if (verification?.errorCode) {
          addStatusMessage("Vision ID check could not run — the local AI model is unavailable.");
        } else if (verification && verification.flagged.length > 0) {
          addStatusMessage(
            `Vision ID checked ${verification.checked} posters: ${verification.flagged.length} look mismatched and were flagged for review.`,
          );
        }
      })();
    }, 30_000);
    return () => {
      cancelled = true;
      cancelIdle();
      requestStopPosterAutopilot();
      requestStopVisionPass();
      requestStopMetadataVerificationAutopilot();
    };
  }, [addStatusMessage]);

  useEffect(() => {
    applyTheme(currentTheme);
  }, [currentTheme]);

  // Appearance mode: dark keeps the chosen theme; light and system-light
  // use the light preset (emby_sdk); system-dark keeps the chosen theme.
  useEffect(() => {
    const mode = settings.appearance_mode || "dark";
    if (mode === "dark") {
      applyTheme(currentTheme);
      return;
    }
    if (mode === "light") {
      applyTheme("emby_sdk");
      return;
    }
    const query = window.matchMedia("(prefers-color-scheme: light)");
    const applySystem = () => applyTheme(query.matches ? "emby_sdk" : currentTheme);
    applySystem();
    query.addEventListener("change", applySystem);
    return () => query.removeEventListener("change", applySystem);
  }, [settings.appearance_mode, currentTheme]);

  // Text size: a root font-size scale (100 / 112 / 125 percent).
  useEffect(() => {
    const scale = Number(settings.text_scale || "100");
    document.documentElement.style.fontSize = `${Number.isFinite(scale) ? scale : 100}%`;
  }, [settings.text_scale]);

  useEffect(() => {
    const timer = window.setTimeout(() => void saveState(), 1000);
    return () => window.clearTimeout(timer);
  }, [
    activeTab,
    currentTheme,
    sidebarCollapsed,
    settings,
    featureSettings,
    metadataProviders,
    scheduledTasks,
    cloudServices,
    libraryView,
    saveState,
  ]);

  const handleWheel = useCallback((event: WheelEvent<HTMLDivElement>) => {
    if (!(event.target instanceof Element)) return;
    const root = mainScrollRef.current;
    if (!root) return;
    const scrollable = findScrollableAncestor(event.target, root);
    const deltaPixels = getWheelDeltaPixels(
      event.deltaY,
      event.deltaMode,
      root.clientHeight,
    );

    if (!canScrollInDirection(scrollable, deltaPixels)) {
      const parentScroll = findScrollableAncestor(
        scrollable.parentElement || root,
        root,
      );
      if (canScrollInDirection(parentScroll, deltaPixels)) {
        parentScroll.scrollTop = getWheelScrolledTop(
          parentScroll.scrollTop,
          deltaPixels,
          parentScroll.scrollHeight,
          parentScroll.clientHeight,
        );
        event.preventDefault();
      }
    }
  }, []);

  const shell = useShellPreferences(settings, featureSettings);
  useTvMode();
  const CurrentTabComponent = TAB_COMPONENTS[activeTab];

  let workspaceContent: JSX.Element;
  if (vaultGate) {
    workspaceContent = (
      <VaultLock
        status={vaultGate}
        onUnlocked={() => window.location.reload()}
      />
    );
  } else if (CurrentTabComponent) {
    workspaceContent = <CurrentTabComponent />;
  } else {
    workspaceContent = <div>Tab not found</div>;
  }

  return (
    <MotionConfig reducedMotion={shell.reduceMotion ? "always" : "user"}>
    <div className="app-shell cv-app min-h-screen overflow-hidden text-cv-text" style={{ background: "color-mix(in srgb, var(--cv-bg) 92%, transparent)" }}>
      <ExperienceBackdrop />

      <motion.div
        className="cv-shell-frame"
        initial={{ opacity: 0, scale: 0.992 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={{ duration: 0.65, ease: [0.16, 1, 0.3, 1] }}
      >
        <Sidebar />

        <div data-testid="cinavault-permanent-media-plugins" style={{ display: "none" }}>
          {startupPluginsReady
            ? "Permanent media plugins ready"
            : "Permanent media plugins not ready"}
        </div>
        <div data-testid="cinavault-feature-suite" style={{ display: "none" }}>
          {featureCount} enabled media server features
        </div>
        <div data-testid="cinavault-proprietary-server" style={{ display: "none" }}>
          {serverName}
        </div>
        <div data-testid="cinavault-ai-media-agent" style={{ display: "none" }}>
          {AI_MEDIA_AGENT_ENABLED
            ? "AI Media Agent Enabled"
            : "AI Media Agent Disabled"}
        </div>

        <main className="cv-command-deck">
          <Header />

          <section className="cv-page-heading cv-context-stage" aria-label={`${activeTitle.title} heading`}>
            <motion.div
              key={`${activeTab}-title`}
              initial={{ opacity: 0, x: -12 }}
              animate={{ opacity: 1, x: 0 }}
              transition={{ duration: 0.25, ease: [0.16, 1, 0.3, 1] }}
            >
              <div className="cv-page-eyebrow">{activeTitle.eyebrow}</div>
              <h1 className="cv-page-title">{activeTitle.title}</h1>
              <p className="cv-page-subtitle">{activeTitle.subtitle}</p>
            </motion.div>

            <div className="cv-stage-telemetry" aria-label="Server status">
              <div className="cv-telemetry-card">
                <div className="cv-telemetry-value">
                  {AI_MEDIA_AGENT_ENABLED ? "Enabled" : "Disabled"}
                </div>
                <div className="cv-telemetry-label">AI media agent</div>
              </div>
              <div className="cv-telemetry-card">
                <div className="cv-telemetry-value">{featureCount}</div>
                <div className="cv-telemetry-label">Features enabled</div>
              </div>
              <div className="cv-telemetry-card">
                <div className="cv-telemetry-value">{serverName}</div>
                <div className="cv-telemetry-label">Media server</div>
              </div>
            </div>
          </section>

          <div
            ref={mainScrollRef}
            className="cv-workspace-scroll"
            onWheel={handleWheel}
          >
            <AnimatePresence mode="wait">
              <motion.section
                key={activeTab}
                initial={(FLAT_TABS.includes(activeTab) ? TAB_MOTION_FLAT : TAB_MOTION).initial}
                animate={(FLAT_TABS.includes(activeTab) ? TAB_MOTION_FLAT : TAB_MOTION).animate}
                exit={(FLAT_TABS.includes(activeTab) ? TAB_MOTION_FLAT : TAB_MOTION).exit}
                transition={{ duration: FLAT_TABS.includes(activeTab) ? 0.18 : 0.4, ease: [0.16, 1, 0.3, 1] }}
                className="cv-workspace-panel"
                style={{ transformPerspective: 1200 }}
              >
                <span className="holo-route-veil" aria-hidden="true" />
                {workspaceContent}
              </motion.section>
            </AnimatePresence>
          </div>
        </main>
      </motion.div>

      <FirstRunSetup />
      <PremiereMode />
      <AttractMode />
      <WhosWatchingGate />
      <TvModeSuggestion />
      <LibraryPlayer />
      {isFeatureOn(featureSettings, "holo_agent") && (
        <Suspense fallback={null}>
          <HoloAgent />
        </Suspense>
      )}
    </div>
    </MotionConfig>
  );
}
