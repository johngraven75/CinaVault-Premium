// CinaVault Premium — on-device taste profile + recommendations.
//
// Recommendations are computed entirely on this PC from the user's own
// watch history: genre / media-type / decade affinities are scored from
// watched items, persisted only in the local app database, and used to
// rank unwatched titles. No network calls, no cloud profile — the
// privacy contrast with mainstream media servers is the feature.
//
// Pure scoring is import-free of Tauri for node tests.
import { invoke } from "@tauri-apps/api/core";

import type { MediaItem } from "../store/appStore";

export const TASTE_PROFILE_SETTING = "ai_taste_profile_v1";

export interface TasteProfile {
  genreAffinity: Record<string, number>;
  typeAffinity: Record<string, number>;
  decadeAffinity: Record<string, number>;
  watchedCount: number;
  builtAt: string;
}

export function splitGenres(genre: string | null | undefined): string[] {
  if (!genre) return [];
  return genre
    .split(/[,;/|]/)
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean);
}

export function decadeOf(year: number | null | undefined): string | null {
  if (!year || year < 1900) return null;
  return `${Math.floor(year / 10) * 10}s`;
}

function bump(map: Record<string, number>, key: string | null, weight: number) {
  if (!key) return;
  map[key] = (map[key] ?? 0) + weight;
}

/**
 * Build the profile from watch history. Favorites count double;
 * a high user rating reinforces, a low one dampens (when present).
 */
export function buildTasteProfile(items: MediaItem[], now = new Date()): TasteProfile {
  const profile: TasteProfile = {
    genreAffinity: {},
    typeAffinity: {},
    decadeAffinity: {},
    watchedCount: 0,
    builtAt: now.toISOString(),
  };
  for (const item of items) {
    if (!item.watched) continue;
    profile.watchedCount += 1;
    let weight = 1;
    if (item.favorite) weight += 1;
    if (typeof item.rating === "number") {
      if (item.rating >= 8) weight += 0.5;
      if (item.rating > 0 && item.rating <= 4) weight -= 0.5;
    }
    for (const genre of splitGenres(item.genre)) bump(profile.genreAffinity, genre, weight);
    bump(profile.typeAffinity, item.media_type, weight * 0.5);
    bump(profile.decadeAffinity, decadeOf(item.year), weight * 0.25);
  }
  return profile;
}

/** Score one candidate against the profile; higher is a better fit. */
export function scoreCandidate(profile: TasteProfile, item: MediaItem): number {
  let score = 0;
  for (const genre of splitGenres(item.genre)) score += profile.genreAffinity[genre] ?? 0;
  score += (profile.typeAffinity[item.media_type] ?? 0) * 0.5;
  const decade = decadeOf(item.year);
  if (decade) score += (profile.decadeAffinity[decade] ?? 0) * 0.25;
  // Mild quality prior so equal-affinity ties prefer better-rated titles.
  if (typeof item.rating === "number") score += item.rating * 0.05;
  return score;
}

export interface Recommendation {
  item: MediaItem;
  score: number;
  because: string;
}

export function recommendFromProfile(profile: TasteProfile, items: MediaItem[], limit = 20): Recommendation[] {
  if (profile.watchedCount === 0) return [];
  return items
    .filter((item) => !item.watched)
    .map((item) => {
      const topGenre = splitGenres(item.genre)
        .sort((a, b) => (profile.genreAffinity[b] ?? 0) - (profile.genreAffinity[a] ?? 0))[0];
      return {
        item,
        score: scoreCandidate(profile, item),
        because: topGenre && (profile.genreAffinity[topGenre] ?? 0) > 0
          ? `Because you watch ${topGenre}`
          : "From your library",
      };
    })
    .filter((rec) => rec.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

export function parseTasteProfile(raw: string | null | undefined): TasteProfile | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as TasteProfile;
    if (!parsed || typeof parsed !== "object" || typeof parsed.watchedCount !== "number") return null;
    return {
      genreAffinity: parsed.genreAffinity ?? {},
      typeAffinity: parsed.typeAffinity ?? {},
      decadeAffinity: parsed.decadeAffinity ?? {},
      watchedCount: parsed.watchedCount,
      builtAt: parsed.builtAt ?? "",
    };
  } catch {
    return null;
  }
}

/** Rebuild + persist the profile from the current library, then rank. */
export async function refreshRecommendations(limit = 20): Promise<Recommendation[]> {
  const items = await invoke<MediaItem[]>("get_media_items", { mediaType: null, limit: 2000, offset: 0 }).catch(
    () => [] as MediaItem[],
  );
  const profile = buildTasteProfile(items);
  await invoke("set_setting", { key: TASTE_PROFILE_SETTING, value: JSON.stringify(profile) }).catch(() => undefined);
  return recommendFromProfile(profile, items, limit);
}

export async function loadTasteProfile(): Promise<TasteProfile | null> {
  const raw = await invoke<string | null>("get_setting", { key: TASTE_PROFILE_SETTING }).catch(() => null);
  return parseTasteProfile(raw);
}

/**
 * "More like this" for a seed title: genre overlap with the seed does the
 * similar-title work; the taste profile (when one exists) breaks ties
 * toward what this viewer actually watches. Ranking sorts by overlap
 * first and uses the combined score only within an overlap tier, so
 * taste structurally cannot outrank a genre match. With no profile,
 * genre overlap alone ranks — and with neither signal the result is
 * empty rather than a fabricated list.
 */
export function rankMoreLikeThis(
  profile: TasteProfile | null,
  seed: MediaItem,
  items: MediaItem[],
  limit = 8,
): MediaItem[] {
  const seedGenres = new Set(splitGenres(seed.genre));
  if (seedGenres.size === 0 && !profile) return [];
  return items
    .filter((candidate) =>
      candidate !== seed &&
      candidate.file_path !== seed.file_path &&
      (candidate.id == null || seed.id == null || candidate.id !== seed.id),
    )
    .map((candidate) => {
      const overlap = splitGenres(candidate.genre).filter((genre) => seedGenres.has(genre)).length;
      const rawTaste = profile ? scoreCandidate(profile, candidate) : 0;
      // Squash the taste signal into (-1, 1) so it can only break ties:
      // one shared genre is worth 2, and taste plus the 0.5 same-type
      // bonus stays below 1.5 combined, so taste can never outweigh a
      // single genre overlap no matter how strong the profile is.
      const taste = rawTaste / (1 + Math.abs(rawTaste));
      const sameType = candidate.media_type === seed.media_type ? 0.5 : 0;
      return { candidate, score: overlap * 2 + taste + sameType, overlap };
    })
    .filter(({ overlap, score }) => overlap > 0 || score > 0.5)
    // Overlap is the primary key: a candidate sharing a genre with the
    // seed always ranks above one that does not, whatever the profile
    // says. The combined score (with its squashed taste term) only
    // orders candidates inside the same overlap tier.
    .sort((a, b) => b.overlap - a.overlap || b.score - a.score)
    .slice(0, limit)
    .map(({ candidate }) => candidate);
}
