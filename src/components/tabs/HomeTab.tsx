// CinaVault Premium — v2 Build 1.04 authoritative real-library HUD
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { JSX } from "react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { AnimatePresence, motion } from "framer-motion";
import { useAppStore, type MediaItem } from "../../store/appStore";
import KodiHomeLayout from "../kodi/KodiHomeLayout";
import {
  filterItemsByTitleInitial,
  TITLE_LETTERS,
  type TitleInitialFilter,
} from "../../utils/libraryAlphabetFilter";
import {
  buildLibraryPageRequest,
  hasMoreLibraryPages,
  LIBRARY_PAGE_SIZE,
  mergeLibraryPage,
  shouldAutoLoadNextLibraryPage,
} from "../../utils/libraryLoadPolicy";
import {
  canPlayMediaItem,
  isLibraryDisplayableMediaItem,
} from "../../utils/mediaPlaybackSafety";
import MeteorShower from "../effects/MeteorShower";
import { isFeatureOn } from "../../features/featureFlags";
import { playMedia } from "../../services/playback";
import HoloCard from "../holo/HoloCard";
import CardCornerMenu from "../CardCornerMenu";
import MetadataLookupDialog from "../MetadataLookupDialog";
import {
  HoloProgressBar,
  HoloSkeletonCard,
  OrbitalSpinner,
  StatusBeacon,
} from "../holo/CinematicLoaders";
import {
  Activity,
  AlertTriangle,
  ChevronDown,
  CheckCircle,
  Clock,
  Film,
  Grid3X3,
  Heart,
  List,
  Play,
  RefreshCw,
  Search,
  Sparkles,
  Star,
  Trash2,
  Unlink,
  X,
  Zap,
  type LucideIcon,
} from "lucide-react";
import { IS_STORE_SAFE } from "../../config/edition";
import { loadUnifiedLibrary } from "../../services/unifiedLibrary";
import { CopiesList, CopyCountBadge } from "../library/UnifiedCopies";
import type { MediaCopyInfo } from "../../store/appStore";
import DiscoveryShelves from "../discovery/DiscoveryShelves";
import VisionIdCard from "../ai/VisionIdCard";
import VerificationReveal from "../ai/VerificationReveal";
import { applyNaturalQuery, hasNaturalIntent, parseNaturalQuery } from "../../services/naturalSearch";
import { loadMetadataFlags, METADATA_FLAGS_SETTING, parseMetadataFlags, type MetadataFlag } from "../../services/metadataVerification";
import DetailExtras from "../discovery/DetailExtras";
import MediaBadges from "../experience/MediaBadges";
import CinematicBackdrop from "../experience/CinematicBackdrop";
import {
  dynamicAccentVars,
  isDynamicAccentEnabled,
  type RgbColor,
} from "../../services/cinematicSkin";
import { applyTheme } from "../../themes";
import MoreLikeThis from "../discovery/MoreLikeThis";
import PosterPreview from "../discovery/PosterPreview";
import WatchlistButton from "../discovery/WatchlistButton";

type Shelf = "recent" | "favorites";
type StatusFilter = "all" | "verified" | "unverified";

interface ShelfOption {
  id: Shelf;
  label: string;
  icon: LucideIcon;
}

interface LibraryCount {
  total: number;
  mediaType?: string | null;
  capped: boolean;
}

interface MetadataCheckResult {
  message?: string;
  updated_item?: Partial<MediaItem> & { id?: number };
}

interface ChapterThumb {
  timestamp: number;
  path: string;
  label: string;
}

const SHELF_OPTIONS: ShelfOption[] = [
  { id: "recent", label: "Recently Added", icon: Clock },
  { id: "favorites", label: "Favorites", icon: Heart },
];

function resolveMediaImageSrc(path?: string | null): string | undefined {
  if (!path) return undefined;
  if (/^(https?:|data:|asset:)/i.test(path)) return path;
  try {
    return convertFileSrc(path);
  } catch {
    return path;
  }
}

// F7: bounded in-memory cache of resolved poster data URLs. Every mounted
// card used to re-fetch its poster through `get_poster_data_url` (full file
// read + base64 per poster, one IPC call per card), so remounts and tab
// switches re-fetched everything. Module-level so it survives remounts.
// Bounded at 200 entries (FIFO eviction on insert); data URLs are large,
// so the cap also bounds memory. Failures are never cached.
const POSTER_DATA_URL_CACHE_LIMIT = 200;
const posterDataUrlCache = new Map<string, string>();

function cachePosterDataUrl(path: string, dataUrl: string): void {
  if (posterDataUrlCache.has(path)) {
    posterDataUrlCache.delete(path);
  }
  posterDataUrlCache.set(path, dataUrl);
  while (posterDataUrlCache.size > POSTER_DATA_URL_CACHE_LIMIT) {
    const oldest = posterDataUrlCache.keys().next().value;
    if (oldest === undefined) break;
    posterDataUrlCache.delete(oldest);
  }
}

function MediaPosterImage({
  path,
  alt,
  className,
  fallbackClassName,
  fallbackSize = 32,
}: {
  path?: string | null;
  alt: string;
  className?: string;
  fallbackClassName: string;
  fallbackSize?: number;
}): JSX.Element {
  const directSrc = resolveMediaImageSrc(path);
  const [imageSrc, setImageSrc] = useState<string | undefined>(directSrc);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    setFailed(false);
    if (!path || /^(https?:|data:|asset:)/i.test(path)) {
      setImageSrc(directSrc);
      return () => { active = false; };
    }
    const cached = posterDataUrlCache.get(path);
    if (cached !== undefined) {
      setImageSrc(cached);
      return () => { active = false; };
    }
    setImageSrc(undefined);
    void invoke<string>("get_poster_data_url", { path })
      .then((value) => { if (active) { cachePosterDataUrl(path, value); setImageSrc(value); } })
      .catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [path, directSrc]);

  if (failed || !path) {
    return (
      <div className={fallbackClassName} data-poster-fallback="true">
        <Film size={fallbackSize} className="text-cv-subtext/30" />
      </div>
    );
  }

  if (!imageSrc) {
    // Artwork is on its way: shimmer at the poster's aspect, never blank.
    return <div className={`${fallbackClassName} cv-poster-shimmer`} data-poster-loading="true" aria-hidden="true" />;
  }

  return (
    <img
      src={imageSrc}
      alt={alt}
      className={className}
      loading="lazy"
      decoding="async"
      onError={() => setFailed(true)}
      data-poster-source={path?.startsWith("http") ? "remote" : "cached-local"}
    />
  );
}

function formatRuntime(minutes?: number): string {
  if (!minutes) return "N/A";
  const hours = Math.floor(minutes / 60);
  const mins = Math.round(minutes % 60);
  return hours > 0 ? `${hours}h ${mins}m` : `${mins}m`;
}

function calculateWatchtimeHours(items: MediaItem[]): number {
  const minutes = items.reduce((total, item) => total + (item.duration || 0), 0);
  return Math.max(0, Math.round(minutes / 60));
}

function sortRecent(items: MediaItem[]): MediaItem[] {
  return [...items].sort((a, b) => {
    const aTime = Date.parse(a.date_added || "") || 0;
    const bTime = Date.parse(b.date_added || "") || 0;
    return bTime - aTime;
  });
}

export default function HomeTab(): JSX.Element {
  const {
    mediaItems,
    setMediaItems,
    selectedMedia,
    setSelectedMedia,
    libraryView,
    setLibraryView,
    searchQuery,
    addStatusMessage,
    currentTheme,
    featureSettings,
    settings,
  } = useAppStore();

  const unifiedLibraryOn = useAppStore((state) => state.settings.unified_library !== "false");
  const [activeShelf, setActiveShelf] = useState<Shelf>("recent");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [typeFilter, setTypeFilter] = useState("all");
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [autoLoadingLibrary, setAutoLoadingLibrary] = useState(false);
  const [libraryOffset, setLibraryOffset] = useState(0);
  const [libraryHasMore, setLibraryHasMore] = useState(false);
  const [authoritativeCount, setAuthoritativeCount] = useState<number | null>(null);
  const [titleInitialFilter, setTitleInitialFilter] =
    useState<TitleInitialFilter>("all");
  const [metadataCheckId, setMetadataCheckId] = useState<number | null>(null);
  const [cardActionId, setCardActionId] = useState<number | null>(null);
  const [pendingDelete, setPendingDelete] = useState<MediaItem | null>(null);
  const [lookupItem, setLookupItem] = useState<MediaItem | null>(null);
  const [libraryLoadError, setLibraryLoadError] = useState<string | null>(null);
  const [unifiedView, setUnifiedView] = useState(false);
  const [focusedItem, setFocusedItem] = useState<MediaItem | null>(null);
  const [heroColor, setHeroColor] = useState<RgbColor | null>(null);
  const [visionFlags, setVisionFlags] = useState<MetadataFlag[]>([]);
  const libraryLoadGenerationRef = useRef(0);

  useEffect(() => {
    let active = true;
    const loadFlags = async () => {
      const flags = await loadMetadataFlags().catch(() => [] as MetadataFlag[]);
      if (active) setVisionFlags(flags);
    };
    void loadFlags();
    const reload = () => void loadFlags();
    window.addEventListener("cinavault:library-refresh", reload);
    return () => {
      active = false;
      window.removeEventListener("cinavault:library-refresh", reload);
    };
  }, []);

  const visionFlaggedIds = useMemo(
    () => new Set(visionFlags.map((flag) => flag.itemId)),
    [visionFlags],
  );

  const requestMediaPage = useCallback(
    (offset: number) =>
      invoke<MediaItem[]>(
        "get_media_items",
        buildLibraryPageRequest({ mediaType: typeFilter, offset }),
      ),
    [typeFilter],
  );

  const requestAuthoritativeCount = useCallback(async (): Promise<number> => {
    const result = await invoke<LibraryCount>("get_library_count", {
      mediaType: typeFilter === "all" ? null : typeFilter,
    });
    if (result.capped) {
      throw new Error("Library count contract unexpectedly reported a capped total");
    }
    const total = Number(result.total);
    if (!Number.isSafeInteger(total) || total < 0) {
      throw new Error("Library count contract returned an invalid total");
    }
    return total;
  }, [typeFilter]);

  const refreshAuthoritativeCount = useCallback(async () => {
    try {
      setAuthoritativeCount(await requestAuthoritativeCount());
    } catch (error) {
      setAuthoritativeCount(null);
      addStatusMessage(`Authoritative library count unavailable: ${String(error)}`);
    }
  }, [addStatusMessage, requestAuthoritativeCount]);

  const applyUpdatedMediaItem = useCallback(
    (updated: Partial<MediaItem> & { id?: number }) => {
      if (!updated.id) return;
      setMediaItems((current) =>
        current.map((item) =>
          item.id === updated.id ? { ...item, ...updated } : item,
        ),
      );
      if (selectedMedia?.id === updated.id) {
        setSelectedMedia({ ...selectedMedia, ...updated });
      }
    },
    [selectedMedia, setMediaItems, setSelectedMedia],
  );

  const loadMedia = useCallback(async () => {
    const generation = libraryLoadGenerationRef.current + 1;
    libraryLoadGenerationRef.current = generation;
    setLoading(true);
    setAutoLoadingLibrary(false);
    setLibraryLoadError(null);

    try {
      // Unified library first (one card per work, duplicates folded into
      // copies); falls back to the paged get_media_items bridge.
      // The count is informational: if it fails, still show the library.
      const [libraryLoad, exactCount] = await Promise.all([
        // Settings > Library > Unified Library off shows every file on its own.
        unifiedLibraryOn
          ? loadUnifiedLibrary(typeFilter, () => requestMediaPage(0))
          : requestMediaPage(0).then((items) => ({ items, unified: false })),
        requestAuthoritativeCount().catch(() => null),
      ]);
      if (generation !== libraryLoadGenerationRef.current) return;

      const items = libraryLoad.items;
      const unified = libraryLoad.unified;
      const hasMore = !unified && hasMoreLibraryPages(items);
      setUnifiedView(unified);
      setMediaItems(items);
      setLibraryOffset(items.length);
      setLibraryHasMore(hasMore);
      setAuthoritativeCount(exactCount);
      setAutoLoadingLibrary(!unified && shouldAutoLoadNextLibraryPage(items));
      const countLabel = exactCount === null ? null : exactCount.toLocaleString();
      addStatusMessage(
        unified
          ? `Library ready: ${items.length.toLocaleString()} titles${countLabel ? ` from ${countLabel} files` : ""}`
          : hasMore
            ? `Loaded the first ${items.length} titles; the rest of your library is loading`
            : `Library ready: ${countLabel ?? items.length.toLocaleString()} titles`,
      );
    } catch (error) {
      if (generation !== libraryLoadGenerationRef.current) return;
      setMediaItems([]);
      setSelectedMedia(null);
      setLibraryOffset(0);
      setLibraryHasMore(false);
      setAutoLoadingLibrary(false);
      setAuthoritativeCount(null);
      const message = error instanceof Error ? error.message : String(error);
      setLibraryLoadError(message);
      addStatusMessage(`Library unavailable: ${message}`);
    } finally {
      if (generation === libraryLoadGenerationRef.current) setLoading(false);
    }
  }, [
    addStatusMessage,
    requestAuthoritativeCount,
    requestMediaPage,
    setMediaItems,
    setSelectedMedia,
    typeFilter,
    unifiedLibraryOn,
  ]);

  const loadMoreMedia = useCallback(
    async (automatic = false) => {
      if (loading || loadingMore || !libraryHasMore) return;
      const generation = libraryLoadGenerationRef.current;
      setLoadingMore(true);
      try {
        const items = await requestMediaPage(libraryOffset);
        if (generation !== libraryLoadGenerationRef.current) return;
        const mergedItems = mergeLibraryPage(mediaItems, items);
        const hasMore = hasMoreLibraryPages(items);
        setMediaItems(mergedItems);
        setLibraryOffset(libraryOffset + items.length);
        setLibraryHasMore(hasMore);
        setAutoLoadingLibrary(
          automatic && shouldAutoLoadNextLibraryPage(items),
        );
        if (!hasMore) {
          await refreshAuthoritativeCount();
          addStatusMessage(
            `HUD library compile complete: ${mergedItems.length.toLocaleString()} records loaded`,
          );
        } else if (!automatic) {
          addStatusMessage(
            `Loaded ${items.length} more records (${mergedItems.length.toLocaleString()} currently in view memory)`,
          );
        }
      } catch (error) {
        setAutoLoadingLibrary(false);
        addStatusMessage(`HUD compile failed: ${String(error)}`);
      } finally {
        setLoadingMore(false);
      }
    },
    [
      addStatusMessage,
      libraryHasMore,
      libraryOffset,
      loading,
      loadingMore,
      mediaItems,
      refreshAuthoritativeCount,
      requestMediaPage,
      setMediaItems,
    ],
  );

  useEffect(() => {
    void loadMedia();
  }, [loadMedia]);

  useEffect(() => {
    if (!autoLoadingLibrary || loading || loadingMore || !libraryHasMore) return;
    const timer = window.setTimeout(() => void loadMoreMedia(true), 0);
    return () => window.clearTimeout(timer);
  }, [autoLoadingLibrary, libraryHasMore, loading, loadingMore, loadMoreMedia]);

  useEffect(() => {
    const refresh = () => {
      void loadMedia();
    };
    window.addEventListener("cinavault:library-refresh", refresh);
    return () => window.removeEventListener("cinavault:library-refresh", refresh);
  }, [loadMedia]);

  const displayableMediaItems = useMemo(
    () => mediaItems.filter(isLibraryDisplayableMediaItem),
    [mediaItems],
  );

  const filteredItems = useMemo(() => {
    let items = displayableMediaItems;
    if (searchQuery) {
      // Conversational search (F2): phrases like "funny movies from the
      // 90s" parse into genre/decade/type/rating filters locally; plain
      // text keeps the original substring behaviour.
      const parsed = parseNaturalQuery(searchQuery);
      if (hasNaturalIntent(parsed, searchQuery)) {
        items = applyNaturalQuery(items, parsed);
      } else {
        const q = searchQuery.toLowerCase();
        items = items.filter(
          (item) =>
            item.title.toLowerCase().includes(q) ||
            item.genre?.toLowerCase().includes(q) ||
            item.resolution?.toLowerCase().includes(q) ||
            item.codec?.toLowerCase().includes(q),
        );
      }
    }
    if (typeFilter !== "all") {
      items = items.filter((item) => item.media_type === typeFilter);
    }
    if (statusFilter === "verified") items = items.filter((item) => item.verified);
    else if (statusFilter === "unverified") items = items.filter((item) => !item.verified);
    if (activeShelf === "favorites") items = items.filter((item) => item.favorite);
    items = sortRecent(items);
    return filterItemsByTitleInitial(items, titleInitialFilter);
  }, [activeShelf, displayableMediaItems, searchQuery, statusFilter, titleInitialFilter, typeFilter]);

  // The remembered focus item is a snapshot object: a metadata refresh
  // replaces the library's copy, and a delete removes it outright, so
  // the hero must resolve it against the live library instead of
  // trusting the snapshot — otherwise hero actions (Quick Play, Check
  // Metadata) point at stale or deleted media. Resolution matches by
  // id, work key, or file path (a unified row represents a work under
  // its representative file). While more pages are outstanding an
  // unmatched item may simply not be loaded yet (shelf hover), so it is
  // kept; once the whole library is in, absence means it was deleted.
  const resolvedFocusedItem = useMemo(() => {
    if (!focusedItem) return null;
    const live = mediaItems.find(
      (item) =>
        (focusedItem.id != null && item.id === focusedItem.id) ||
        (focusedItem.work_key != null && item.work_key === focusedItem.work_key) ||
        item.file_path === focusedItem.file_path,
    );
    if (live) return live;
    return libraryHasMore ? focusedItem : null;
  }, [focusedItem, mediaItems, libraryHasMore]);

  // An explicit selection outranks the remembered focus item: several
  // selection paths (keyboard row activation, "More like this", detail
  // extras) never update focusedItem, and the hero must stay in sync
  // with the detail panel, which renders the selection. Hover/focus
  // drives the hero while nothing is selected.
  const heroItem = selectedMedia || resolvedFocusedItem || filteredItems[0] || null;
  const heroImageSrc = heroItem
    ? resolveMediaImageSrc(heroItem.backdrop_path || heroItem.poster_path)
    : undefined;

  // Dynamic accent: while enabled, the focused poster's dominant color
  // drives --cv-accent; turning it off (or leaving Home) restores the theme.
  const dynamicAccentOn = isDynamicAccentEnabled(settings);
  useEffect(() => {
    if (!dynamicAccentOn || !heroColor) {
      applyTheme(currentTheme);
      return;
    }
    const root = document.documentElement;
    for (const [name, value] of Object.entries(dynamicAccentVars(heroColor))) {
      root.style.setProperty(name, value);
    }
    return () => applyTheme(currentTheme);
  }, [dynamicAccentOn, heroColor, currentTheme]);
  const watchtimeHours = calculateWatchtimeHours(displayableMediaItems);
  const verifiedCount = filteredItems.filter((item) => item.verified).length;
  const movieCount = filteredItems.filter((item) => item.media_type === "movie").length;
  const inventoryLabel = authoritativeCount === null ? "Unavailable" : authoritativeCount.toLocaleString();

  const handleDismissVisionFlag = async (flag: MetadataFlag) => {
    setVisionFlags((current) => current.filter((entry) => entry.itemId !== flag.itemId));
    try {
      const raw = await invoke<string | null>("get_setting", { key: METADATA_FLAGS_SETTING }).catch(() => null);
      const remaining = parseMetadataFlags(raw).filter((entry) => entry.itemId !== flag.itemId);
      await invoke("set_setting", { key: METADATA_FLAGS_SETTING, value: JSON.stringify(remaining) });
    } catch (error) {
      addStatusMessage(`Could not dismiss the Vision ID flag for ${flag.title}: ${String(error)}`);
    }
  };

  const handlePlay = async (item: MediaItem) => {
    if (!canPlayMediaItem(item)) {
      addStatusMessage(`${item.title} is not playable`);
      return;
    }
    try {
      const queue = filteredItems.filter(canPlayMediaItem);
      const index = queue.findIndex((entry) => entry.file_path === item.file_path);
      await playMedia(index >= 0 ? queue : [item], Math.max(0, index), { source: "library" });
      addStatusMessage(`Playing ${item.title}`);
    } catch (error) {
      addStatusMessage(`Playback failed: ${String(error)}`);
    }
  };

  const handlePlayCopy = (item: MediaItem, copy: MediaCopyInfo) =>
    void handlePlay({ ...item, file_path: copy.file_path, resolution: copy.resolution ?? item.resolution });

  const handleVerify = async (item: MediaItem) => {
    if (!item.id) return;
    try {
      await invoke("verify_media_item", { id: item.id });
      addStatusMessage(`Marked as checked: ${item.title}`);
      await loadMedia();
    } catch (error) {
      addStatusMessage(`Could not mark ${item.title} as checked: ${String(error)}`);
    }
  };

  const handleCheckMetadata = async (item: MediaItem) => {
    if (!item.id) {
      addStatusMessage(`Metadata scan skipped: ${item.title} has no vault id yet`);
      return;
    }
    setMetadataCheckId(item.id);
    try {
      const result = await invoke<MetadataCheckResult>("check_media_item_metadata", {
        id: item.id,
      });
      if (result.updated_item) applyUpdatedMediaItem(result.updated_item);
      addStatusMessage(result.message || `Metadata scan complete: ${item.title}`);
    } catch (error) {
      addStatusMessage(`Metadata scan failed for ${item.title}: ${String(error)}`);
    } finally {
      setMetadataCheckId(null);
    }
  };

  const removeMediaItemFromList = useCallback(
    (id: number) => {
      setMediaItems((current) => current.filter((item) => item.id !== id));
      // A deleted card also removed its row from the DB, so the paging offset
      // (the count of rows already consumed) must drop by one too, or the next
      // "Load Next" page skips the row that shifted up into the deleted item's
      // position. Only ever called for a displayed item, after a successful
      // delete, so the decrement always matches a real removed row.
      setLibraryOffset((offset) => Math.max(0, offset - 1));
      if (selectedMedia?.id === id) setSelectedMedia(null);
      if (focusedItem?.id === id) setFocusedItem(null);
    },
    [selectedMedia, focusedItem, setMediaItems, setSelectedMedia, setLibraryOffset, setFocusedItem],
  );

  const handleUnmatch = async (item: MediaItem) => {
    if (!item.id) {
      addStatusMessage(`Unmatch skipped: ${item.title} has no vault id yet`);
      return;
    }
    if (!window.confirm(`Unmatch "${item.title}" and keep the file?`)) return;
    setCardActionId(item.id);
    try {
      const result = await invoke<{ fallback_title?: string }>("metadata_unmatch_item", {
        id: item.id,
      });
      applyUpdatedMediaItem({
        id: item.id,
        title: result.fallback_title || item.title,
        overview: undefined,
        poster_path: undefined,
        backdrop_path: undefined,
        year: undefined,
        rating: undefined,
        genre: undefined,
        tmdb_id: undefined,
        imdb_id: undefined,
      });
      addStatusMessage(`Unmatched ${item.title}; it falls back to its filename now.`);
    } catch (error) {
      addStatusMessage(`Unmatch failed for ${item.title}: ${String(error)}`);
    } finally {
      setCardActionId(null);
    }
  };

  // Issue 5: Lookup entry point shared by the card corner menu and the
  // detail panel. Items without a vault id cannot save a match, so they never
  // open the dialog — same guard shape as handleUnmatch/handleCheckMetadata.
  const handleLookup = (item: MediaItem) => {
    if (!item.id) {
      addStatusMessage(`Lookup skipped: ${item.title} has no vault id yet`);
      return;
    }
    setLookupItem(item);
  };

  // Issue 5: an applied Lookup candidate refreshes exactly like a Check
  // result, through applyUpdatedMediaItem.
  const handleLookupApplied = (updated: Partial<MediaItem> & { id?: number }) => {
    applyUpdatedMediaItem(updated);
    addStatusMessage(
      `Applied metadata match${updated.title ? ` for ${updated.title}` : ""}.`,
    );
  };

  const handleConfirmDelete = async (item: MediaItem, removeFile: boolean) => {
    if (!item.id) {
      addStatusMessage(`Delete skipped: ${item.title} has no vault id yet`);
      setPendingDelete(null);
      return;
    }
    setCardActionId(item.id);
    try {
      const result = await invoke<{ file_removed?: boolean }>("library_delete_item", {
        id: item.id,
        removeFile,
      });
      removeMediaItemFromList(item.id);
      addStatusMessage(
        result.file_removed
          ? `Deleted ${item.title} and sent its file to the trash.`
          : `Removed ${item.title} from the library; the file is untouched.`,
      );
    } catch (error) {
      addStatusMessage(`Delete failed for ${item.title}: ${String(error)}`);
    } finally {
      setCardActionId(null);
      setPendingDelete(null);
    }
  };

  if (currentTheme?.startsWith("kodi_")) return <KodiHomeLayout />;

  return (
    <div className="cyber-home space-y-5">
      <section className="cyber-hero">
        {isFeatureOn(featureSettings, "particle_bg") && <MeteorShower meteorCount={34} />}
        <CinematicBackdrop imageSrc={heroImageSrc} onColor={setHeroColor} living={isFeatureOn(featureSettings, "living_hero") && settings.motion_enabled !== "false"} />
        <div className="relative z-10 grid min-h-[310px] gap-5 p-5 lg:grid-cols-[minmax(0,1fr)_320px]">
          <div className="flex min-w-0 flex-col justify-end">
            <div className="cyber-eyebrow mb-2 flex items-center gap-2">
              <Zap size={14} /> {heroItem ? "Featured" : libraryLoadError ? "Library unavailable" : "Your library"}
            </div>
            {heroItem ? (
              <>
                {heroItem.logo_path || heroItem.logo_url ? (
                  <motion.img key={heroItem.id ?? heroItem.title} src={resolveMediaImageSrc(heroItem.logo_path || heroItem.logo_url)} alt={heroItem.title} initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.5, ease: [0.16, 1, 0.3, 1] }} className="max-h-28 w-auto max-w-xl object-contain object-left" />
                ) : (
                  <motion.h2 key={heroItem.id ?? heroItem.title} initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.5, ease: [0.16, 1, 0.3, 1] }} className="cyber-title max-w-4xl text-4xl font-black tracking-tight lg:text-6xl">{heroItem.title}</motion.h2>
                )}
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  {heroItem.year && <span className="cyber-chip">{heroItem.year}</span>}
                  <span className="cyber-chip">{heroItem.media_type || "media"}</span>
                  {heroItem.resolution && <span className="cyber-chip">{heroItem.resolution}</span>}
                  {heroItem.rating && <span className="cyber-chip is-hot"><Star size={12} /> {heroItem.rating}</span>}
                </div>
                {heroItem.overview && <p className="mt-4 max-w-3xl text-sm leading-7 text-cv-subtext">{heroItem.overview}</p>}
              </>
            ) : (
              <>
                <h2 className="cyber-title max-w-4xl text-4xl font-black tracking-tight lg:text-6xl">{libraryLoadError ? "Library Unavailable" : "No Titles Yet"}</h2>
                <p className="mt-4 max-w-3xl text-sm leading-7 text-cv-subtext">{libraryLoadError ? "CinaVault could not load your library. Your files have not been changed." : "Add a media source and scan to build your library."}</p>
              </>
            )}
            <div className="mt-5 flex flex-wrap gap-2">
              {heroItem ? (
                <>
                  <button type="button" onClick={() => void handlePlay(heroItem)} className="cyber-button"><Play size={15} /> Play</button>
                  <button type="button" onClick={() => window.dispatchEvent(new CustomEvent("cinavault:premiere", { detail: heroItem }))} className="cyber-button" aria-label={`Premiere ${heroItem.title}`}>Premiere</button>
                  <button type="button" onClick={() => setSelectedMedia(heroItem)} className="cyber-button"><Sparkles size={15} /> Details</button>
                  <button type="button" onClick={() => void handleCheckMetadata(heroItem)} className="cyber-button is-amber"><Search size={15} /> Check metadata</button>
                </>
              ) : (
                <button type="button" onClick={() => void loadMedia()} className="cyber-button"><RefreshCw size={15} className={loading ? "animate-spin" : ""} /> Refresh Library</button>
              )}
            </div>
          </div>
          <div className="cyber-terminal-panel hidden bg-black/35 p-4 lg:block">
            <div className="cyber-eyebrow mb-3 flex items-center justify-between gap-2"><span className="flex items-center gap-2"><Activity size={13} /> At a glance</span><StatusBeacon status={libraryLoadError ? "offline" : loading || autoLoadingLibrary ? "syncing" : "online"} /></div>
            <TerminalLine label="Watch time" value={`${watchtimeHours}h`} />
            <TerminalLine label="Titles in library" value={inventoryLabel} />
            <TerminalLine label="Loaded" value={displayableMediaItems.length.toLocaleString()} />
            <TerminalLine label="Showing" value={filteredItems.length.toLocaleString()} />
            <TerminalLine label="Checked" value={verifiedCount.toLocaleString()} />
            <TerminalLine label="Total count" value={authoritativeCount === null ? "Unavailable" : authoritativeCount.toLocaleString()} />
          </div>
        </div>
      </section>

      <DiscoveryShelves skin="holo" onSelect={setSelectedMedia} onFocusItem={setFocusedItem} />

      <VisionIdCard />

      <VerificationReveal
        flags={visionFlags}
        items={new Map(displayableMediaItems.filter((item) => item.id != null).map((item) => [item.id as number, item]))}
        onRecheck={(item) => void handleCheckMetadata(item)}
        onDismiss={(flag) => void handleDismissVisionFlag(flag)}
        onSelect={setSelectedMedia}
      />

      <section className="cyber-control-core" aria-label="Browse all titles">
        <div className="relative z-10 mb-4">
          <h2 className="text-xl font-black text-cv-text">All titles</h2>
          <p className="mt-1 text-sm text-cv-subtext">Browse everything in your library. Check status is a filter here, not a separate shelf.</p>
        </div>
        <div className="relative z-10 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap gap-2">
            {SHELF_OPTIONS.map((shelf) => {
              const Icon = shelf.icon;
              return (
                <button key={shelf.id} type="button" onClick={() => setActiveShelf(shelf.id)} className={`cyber-button text-xs ${activeShelf === shelf.id ? "is-amber" : ""}`}>
                  <Icon size={13} /> {shelf.label}
                </button>
              );
            })}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value as StatusFilter)} className="cyber-select" aria-label="Filter by check status">
              <option value="all">Any status</option>
              <option value="verified">Checked</option>
              <option value="unverified">Needs a check</option>
            </select>
            <select value={typeFilter} onChange={(event) => setTypeFilter(event.target.value)} className="cyber-select">
              <option value="all">All types</option>
              <option value="movie">Movies</option>
              <option value="episode">Episodes</option>
              <option value="video">Videos</option>
              <option value="tvshow">TV Shows</option>
              <option value="music">Music</option>
            </select>
            <div className="flex overflow-hidden border border-cyan-300/20 bg-black/40">
              <button type="button" onClick={() => setLibraryView("card")} className={`cyber-button h-10 w-10 px-0 ${libraryView === "card" ? "is-amber" : ""}`} title="Card view"><Grid3X3 size={14} /></button>
              <button type="button" onClick={() => setLibraryView("list")} className={`cyber-button h-10 w-10 px-0 ${libraryView === "list" ? "is-amber" : ""}`} title="List view"><List size={14} /></button>
            </div>
            <button type="button" onClick={() => void loadMedia()} className="cyber-button text-xs"><RefreshCw size={13} className={loading ? "animate-spin" : ""} /> Refresh</button>
          </div>
        </div>
        <div className="relative z-10 mt-4 alphabet-filter" role="tablist" aria-label="Filter library by title initial" tabIndex={0}>
          {(["all", ...TITLE_LETTERS, "#"] as TitleInitialFilter[]).map((letter) => (
            <button key={letter} type="button" role="tab" aria-selected={titleInitialFilter === letter} onClick={() => setTitleInitialFilter(letter)} className={`alphabet-filter-button ${titleInitialFilter === letter ? "active" : ""}`} title={letter === "all" ? "Show all titles" : `Show ${letter} titles`}>
              {letter === "all" ? "All" : letter}
            </button>
          ))}
        </div>
      </section>

      <section className={`grid gap-4 ${selectedMedia ? "xl:grid-cols-[minmax(0,1fr)_360px]" : ""}`}>
        <div>
          {loading ? (
            <div className="holo-grid" role="status" aria-label="Loading library">{Array.from({ length: 16 }).map((_, index) => <HoloSkeletonCard key={index} index={index} />)}</div>
          ) : filteredItems.length === 0 ? (
            <div className="cyber-panel rounded-[18px] p-12 text-center">
              <Film size={48} className="mx-auto mb-4 text-cv-subtext/40" />
              <h3 className="text-lg font-black text-cv-text">{libraryLoadError ? "Library Unavailable" : "No Titles Found"}</h3>
              <p className="mt-2 text-sm text-cv-subtext">{libraryLoadError ? "CinaVault could not load your library. Your files have not been changed." : "Try a different search or filter, or add a media source and scan."}</p>
            </div>
          ) : libraryView === "card" ? (
            <div className="holo-grid">
              {filteredItems.map((item, index) => (
                <MediaCard key={`${item.id || item.title}-${index}`} item={item} visionFlagged={item.id != null && visionFlaggedIds.has(item.id)} index={index} selected={selectedMedia !== null && (selectedMedia.id != null ? selectedMedia.id === item.id : selectedMedia === item)} checking={metadataCheckId === item.id} busy={cardActionId === item.id} onSelect={() => setSelectedMedia(item)} onFocusItem={() => setFocusedItem(item)} onPlay={() => void handlePlay(item)} onCheckMetadata={() => void handleCheckMetadata(item)} onUnmatch={() => void handleUnmatch(item)} onDelete={() => setPendingDelete(item)} onLookup={() => handleLookup(item)} />
              ))}
            </div>
          ) : (
            <div className="cyber-table">
              <div className="cyber-table-row with-metadata-action cyber-stat-label bg-cyan-300/[0.06]"><span>Title</span><span>Type</span><span>Year</span><span>Rating</span><span>Status</span><span>Metadata</span></div>
              {filteredItems.map((item, index) => {
                const checking = metadataCheckId === item.id;
                return (
                  <div key={`${item.id || item.title}-row-${index}`} role="button" tabIndex={0} onClick={() => setSelectedMedia(item)} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); setSelectedMedia(item); } else if (event.key === "Delete") { event.preventDefault(); setPendingDelete(item); } }} className="cyber-table-row with-metadata-action w-full text-left text-sm">
                    <span className="flex min-w-0 items-center gap-2"><span className="truncate font-semibold">{item.title}</span><CopyCountBadge item={item} className="shrink-0" /></span>
                    <span className="text-xs capitalize text-cv-subtext">{item.media_type}</span>
                    <span className="text-xs text-cv-subtext">{item.year || "—"}</span>
                    <span className="flex items-center gap-1 text-xs">{item.rating ? <><Star size={11} className="text-[var(--cyber-amber)]" />{item.rating}</> : "—"}</span>
                    <span>{item.verified ? <CheckCircle size={15} className="text-cyan-200" /> : <Clock size={15} className="text-cv-subtext/50" />}</span>
                    <span className="flex items-center gap-1">
                      <button type="button" onClick={(event) => { event.stopPropagation(); void handleCheckMetadata(item); }} disabled={checking} className="cyber-button library-row-metadata-action disabled:opacity-60" title={`Check metadata for ${item.title}`} aria-label={`Check metadata for ${item.title}`}>
                        {checking ? <RefreshCw size={12} className="animate-spin" /> : <Search size={12} />} {checking ? "Checking..." : "Check Metadata"}
                      </button>
                      <button type="button" onClick={(event) => { event.stopPropagation(); void handleUnmatch(item); }} disabled={cardActionId === item.id} className="cyber-button h-9 w-9 px-0 disabled:opacity-60" title={`Unmatch ${item.title}`} aria-label={`Unmatch ${item.title}`}><Unlink size={12} /></button>
                      <button type="button" onClick={(event) => { event.stopPropagation(); setPendingDelete(item); }} disabled={cardActionId === item.id} className="cyber-button h-9 w-9 px-0 disabled:opacity-60" title={`Delete ${item.title}`} aria-label={`Delete ${item.title}`}><Trash2 size={12} /></button>
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <AnimatePresence mode="wait">
        {selectedMedia && (
          <motion.aside key={selectedMedia.id || selectedMedia.title} initial={{ opacity: 0, x: 36, scale: 0.97 }} animate={{ opacity: 1, x: 0, scale: 1 }} exit={{ opacity: 0, x: 36, scale: 0.97 }} transition={{ duration: 0.38, ease: [0.16, 1, 0.3, 1] }} className="cyber-terminal-panel holo-glass-panel p-4" style={heroColor ? { background: `linear-gradient(160deg, rgba(${heroColor.r}, ${heroColor.g}, ${heroColor.b}, 0.20), rgba(0, 0, 0, 0.35) 58%)`, borderColor: `rgba(${heroColor.r}, ${heroColor.g}, ${heroColor.b}, 0.45)` } : undefined}>
            <div className="mb-4 flex items-start justify-between gap-3">
              <div><div className="cyber-eyebrow flex items-center gap-2"><Sparkles size={13} /> Details</div>{selectedMedia.logo_path || selectedMedia.logo_url ? <img src={resolveMediaImageSrc(selectedMedia.logo_path || selectedMedia.logo_url)} alt={selectedMedia.title} className="mt-2 max-h-16 w-auto max-w-[240px] object-contain object-left" /> : <h3 className="mt-1 text-xl font-black leading-tight text-cv-text">{selectedMedia.title}</h3>}</div>
              <button type="button" onClick={() => setSelectedMedia(null)} className="cyber-button h-10 w-10 px-0" title="Close details"><X size={15} /></button>
            </div>
            <MediaPosterImage path={selectedMedia.poster_path || selectedMedia.backdrop_path} alt={selectedMedia.title} className="mb-4 max-h-72 w-full rounded border border-cyan-300/25 object-cover opacity-90" fallbackClassName="mb-4 flex h-56 w-full items-center justify-center rounded border border-cyan-300/25 bg-black/40" fallbackSize={46} />
            <div className="space-y-1">
              <TerminalLine label="Type" value={selectedMedia.media_type || "Unknown"} />
              <TerminalLine label="Year" value={selectedMedia.year ? `${selectedMedia.year}` : "N/A"} />
              <TerminalLine label="Genre" value={selectedMedia.genre || "Unclassified"} />
              <TerminalLine label="Runtime" value={formatRuntime(selectedMedia.duration)} />
              <TerminalLine label="Checked" value={selectedMedia.verified ? "Yes" : "Not yet"} />
              <TerminalLine label="Favorite" value={selectedMedia.favorite ? "Yes" : "No"} />
            </div>
            {selectedMedia.overview && <p className="mt-4 rounded border border-cyan-300/10 bg-black/30 p-3 text-xs leading-6 text-cv-subtext">{selectedMedia.overview}</p>}
            <CopiesList item={selectedMedia} onPlayCopy={(copy) => handlePlayCopy(selectedMedia, copy)} />
            {!IS_STORE_SAFE && selectedMedia.media_type === "adult" && <AdultChapterArtwork filePath={selectedMedia.file_path} />}
            <div className="mt-4 grid gap-2">
              <button type="button" onClick={() => void handlePlay(selectedMedia)} className="cyber-button"><Play size={14} /> Play</button>
              <button type="button" onClick={() => window.dispatchEvent(new CustomEvent("cinavault:premiere", { detail: selectedMedia }))} className="cyber-button" aria-label={`Premiere ${selectedMedia.title}`}>Premiere</button>
              <button type="button" onClick={() => void handleVerify(selectedMedia)} className="cyber-button"><CheckCircle size={14} /> Mark as verified</button>
              <button type="button" onClick={() => void handleCheckMetadata(selectedMedia)} disabled={metadataCheckId === selectedMedia.id} className="cyber-button is-amber disabled:opacity-60">{metadataCheckId === selectedMedia.id ? <RefreshCw size={14} className="animate-spin" /> : <Sparkles size={14} />} Check Metadata</button>
              <button type="button" onClick={() => handleLookup(selectedMedia)} disabled={cardActionId === selectedMedia.id || metadataCheckId === selectedMedia.id} className="cyber-button is-amber disabled:opacity-60" aria-label={`Lookup metadata for ${selectedMedia.title}`}><Sparkles size={14} /> Lookup Metadata</button>
              <button type="button" onClick={() => void handleUnmatch(selectedMedia)} disabled={cardActionId === selectedMedia.id} className="cyber-button disabled:opacity-60" aria-label={`Unmatch ${selectedMedia.title}, keeps the file`}><Unlink size={14} /> Unmatch (keep file)</button>
              <button type="button" onClick={() => setPendingDelete(selectedMedia)} disabled={cardActionId === selectedMedia.id} className="cyber-button is-danger disabled:opacity-60" aria-label={`Delete ${selectedMedia.title}`}><Trash2 size={14} /> Delete</button>
              <WatchlistButton item={selectedMedia} className="cyber-button" />
            </div>
            <MoreLikeThis item={selectedMedia} skin="holo" onSelect={setSelectedMedia} />
            <DetailExtras item={selectedMedia} onSelect={setSelectedMedia} />
          </motion.aside>
        )}
        </AnimatePresence>
      </section>

      {autoLoadingLibrary && !loading && (
        <div className="holo-loading-strip holo-glass-panel"><span className="flex items-center gap-3"><OrbitalSpinner size={22} label="Loading your full library" /> Loading your full library ({displayableMediaItems.length.toLocaleString()} loaded / {inventoryLabel} total)</span><HoloProgressBar label="Library compile progress" value={displayableMediaItems.length} max={unifiedView ? null : authoritativeCount} /></div>
      )}
      {libraryHasMore && !loading && !autoLoadingLibrary && (
        <div className="flex justify-center"><button type="button" onClick={() => void loadMoreMedia()} disabled={loadingMore} className="cyber-button">{loadingMore ? <RefreshCw size={14} className="animate-spin" /> : <ChevronDown size={14} />} {loadingMore ? "Loading" : `Load Next ${LIBRARY_PAGE_SIZE}`}</button></div>
      )}

      {lookupItem && (
        <MetadataLookupDialog
          key={lookupItem.id ?? lookupItem.title}
          item={lookupItem}
          onClose={() => setLookupItem(null)}
          onApplied={handleLookupApplied}
        />
      )}

      {pendingDelete && (
        <div className="fixed inset-0 z-[120] flex items-center justify-center bg-black/70 p-4" role="dialog" aria-modal="true" aria-labelledby="cv-delete-title" onKeyDown={(event) => { if (event.key === "Escape") setPendingDelete(null); }}>
          <button type="button" tabIndex={-1} aria-label={`Close, keep ${pendingDelete.title}`} className="absolute inset-0 h-full w-full cursor-default bg-transparent" onClick={() => setPendingDelete(null)} />
          <div className="cyber-panel relative w-full max-w-md rounded-[18px] p-5">
            <h3 id="cv-delete-title" className="text-lg font-black uppercase tracking-[0.12em] text-cv-text">Delete “{pendingDelete.title}”?</h3>
            <p className="mt-2 text-sm text-cv-subtext">Choose how far to remove it. Deleting the file sends it to your system trash, so it can be restored.</p>
            <div className="mt-5 grid gap-2">
              <button type="button" autoFocus onClick={() => void handleConfirmDelete(pendingDelete, false)} disabled={cardActionId === pendingDelete.id} className="cyber-button is-amber disabled:opacity-60" aria-label={`Remove ${pendingDelete.title} from the library only`}><Trash2 size={14} /> Remove from library only</button>
              <button type="button" onClick={() => void handleConfirmDelete(pendingDelete, true)} disabled={cardActionId === pendingDelete.id} className="cyber-button is-danger disabled:opacity-60" aria-label={`Delete ${pendingDelete.title} and send the file to trash`}><Trash2 size={14} /> Also send the file to trash</button>
              <button type="button" onClick={() => setPendingDelete(null)} className="cyber-button" aria-label="Cancel delete"><X size={14} /> Cancel</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function AdultChapterArtwork({ filePath }: { filePath: string }): JSX.Element | null {
  const [thumbs, setThumbs] = useState<ChapterThumb[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "empty" | "error">("loading");

  useEffect(() => {
    const normalized = filePath.replace(/\\/g, "/");
    const slash = normalized.lastIndexOf("/");
    const dot = normalized.lastIndexOf(".");
    const directory = `${normalized.slice(0, slash + 1)}${normalized.slice(slash + 1, dot > slash ? dot : normalized.length)}_chapters`;
    let active = true;
    setStatus("loading");
    void invoke<ChapterThumb[]>("get_chapter_thumbs", { chapterDir: directory })
      .then((result) => {
        if (!active) return;
        setThumbs(result);
        setStatus(result.length ? "ready" : "empty");
      })
      .catch(() => {
        if (active) setStatus("error");
      });
    return () => { active = false; };
  }, [filePath]);

  if (status === "empty") return <p className="mt-4 text-[10px] text-cv-subtext">No chapter artwork has been generated for this item yet.</p>;
  if (status === "error") return <p role="status" className="mt-4 text-[10px] text-amber-200">Chapter artwork could not be loaded. Generate chapter images and try again.</p>;
  if (status === "loading") return <p className="mt-4 text-[10px] text-cv-subtext">Loading chapter artwork…</p>;
  return <section className="mt-4 border-t border-cyan-300/15 pt-3" aria-label="Chapter artwork"><div className="mb-2 flex items-center justify-between"><span className="text-[10px] font-bold uppercase tracking-[0.16em] text-cyan-100">Chapter artwork</span><span className="text-[10px] text-cv-subtext">{thumbs.length} frames</span></div><div className="grid grid-cols-3 gap-2">{thumbs.slice(0, 9).map((thumb) => <figure key={thumb.path} className="overflow-hidden rounded border border-cyan-300/15 bg-black/30"><img src={resolveMediaImageSrc(thumb.path)} alt={`Chapter at ${thumb.label}`} className="aspect-video w-full object-cover" loading="lazy" /><figcaption className="px-1.5 py-1 text-[9px] text-cv-subtext">{thumb.label}</figcaption></figure>)}</div></section>;
}

function TerminalLine({ label, value }: { label: string; value: string }): JSX.Element {
  return <div className="terminal-line"><span>{label}</span><strong>{value}</strong></div>;
}

function MediaCard({ item, visionFlagged, index, selected, checking, busy, onSelect, onFocusItem, onPlay, onCheckMetadata, onUnmatch, onDelete, onLookup }: Readonly<{ item: MediaItem; visionFlagged?: boolean; index: number; selected: boolean; checking: boolean; busy: boolean; onSelect: () => void; onFocusItem?: () => void; onPlay: () => void; onCheckMetadata: () => void; onUnmatch: () => void; onDelete: () => void; onLookup: () => void }>): JSX.Element {
  return (
    <HoloCard
      label={`${item.title}${item.year ? ` (${item.year})` : ""}`}
      index={index}
      selected={selected}
      onSelect={onSelect}
      onFocusItem={onFocusItem}
      onDeleteKey={onDelete}
      cornerMenu={
        <CardCornerMenu
          itemTitle={item.title}
          disabled={checking || busy}
          onUnmatch={onUnmatch}
          onMatch={onCheckMetadata}
          onLookup={onLookup}
        />
      }
      media={<MediaPosterImage path={item.poster_path || item.backdrop_path} alt={item.title} fallbackClassName="flex h-full w-full items-center justify-center" />}
      badges={
        <>
          <span className="flex flex-col items-start gap-1">
            <CopyCountBadge item={item} />
            {item.resolution && <span className="holo-badge is-res">{item.resolution}</span>}
            <MediaBadges item={item} />
          </span>
          <span className="holo-badge-stack">
            {item.verified && <span className="holo-badge is-verified" title="Checked by Vision ID"><CheckCircle size={12} /></span>}
            {visionFlagged && <span className="holo-badge is-flagged" title="Vision ID flagged this poster for review"><AlertTriangle size={12} /></span>}
            {item.favorite && <span className="holo-badge is-favorite" title="Favorite"><Heart size={12} /></span>}
          </span>
        </>
      }
      info={
        <>
          <PosterPreview item={item} />
          <h4 className="holo-card__title">{item.title}</h4>
          <div className="holo-card__meta">
            {item.year && <span>{item.year}</span>}
            <span>{item.media_type}</span>
            {item.rating ? <span className="is-accent">★ {item.rating}</span> : null}
          </div>
        </>
      }
      actions={
        <>
          <button type="button" onClick={(event) => { event.stopPropagation(); onPlay(); }} className="holo-action is-primary" title={`Play ${item.title}`} aria-label={`Play ${item.title}`}><Play size={12} /> Play</button>
          <button type="button" onClick={(event) => { event.stopPropagation(); onCheckMetadata(); }} disabled={checking} className="holo-action" title={`Check metadata for ${item.title}`} aria-label={`Check metadata for ${item.title}`}>{checking ? <RefreshCw size={12} className="animate-spin" /> : <Search size={12} />}<span className="metadata-action-label">{checking ? "Checking" : "Metadata"}</span></button>
          <button type="button" onClick={(event) => { event.stopPropagation(); onUnmatch(); }} disabled={busy} className="holo-action" title={`Unmatch ${item.title} (keeps file)`} aria-label={`Unmatch ${item.title}, keeps the file`}><Unlink size={12} /><span className="metadata-action-label">Unmatch</span></button>
          <button type="button" onClick={(event) => { event.stopPropagation(); onDelete(); }} disabled={busy} className="holo-action is-danger" title={`Delete ${item.title}`} aria-label={`Delete ${item.title}`}><Trash2 size={12} /><span className="metadata-action-label">Delete</span></button>
          <WatchlistButton item={item} compact className="holo-action" />
        </>
      }
    />
  );
}
