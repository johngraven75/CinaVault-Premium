// Conversational library search (UX review F2), answered locally: a plain
// phrase like "something funny from the 90s" or "unwatched horror rated 8+"
// is parsed into ordinary library filters. No model call, no network — the
// parse is deterministic and unit-tested.
import type { MediaItem } from "../store/appStore";

export interface ParsedNaturalQuery {
  text: string;
  genres: string[];
  mediaTypes: string[];
  decade: { start: number; end: number } | null;
  minRating: number | null;
  unwatchedOnly: boolean;
  favoritesOnly: boolean;
}

const GENRE_ALIASES: Record<string, string> = {
  funny: "Comedy",
  comedy: "Comedy",
  comedies: "Comedy",
  scary: "Horror",
  horror: "Horror",
  romantic: "Romance",
  romance: "Romance",
  action: "Action",
  adventure: "Adventure",
  animated: "Animation",
  animation: "Animation",
  cartoon: "Animation",
  cartoons: "Animation",
  crime: "Crime",
  documentary: "Documentary",
  documentaries: "Documentary",
  drama: "Drama",
  family: "Family",
  fantasy: "Fantasy",
  mystery: "Mystery",
  "sci-fi": "Sci-Fi",
  scifi: "Sci-Fi",
  "science fiction": "Sci-Fi",
  thriller: "Thriller",
  war: "War",
  western: "Western",
};

const FILLER = new Set([
  "something", "anything", "a", "an", "the", "from", "in", "of", "to", "watch",
  "show", "me", "find", "with", "for", "please", "movies", "movie", "films",
  "film", "titles", "title",
]);

export function parseNaturalQuery(raw: string): ParsedNaturalQuery {
  let text = ` ${raw.toLowerCase().trim()} `;
  const parsed: ParsedNaturalQuery = {
    text: "",
    genres: [],
    mediaTypes: [],
    decade: null,
    minRating: null,
    unwatchedOnly: false,
    favoritesOnly: false,
  };

  // Decade: "the 90s", "90s", "1990s", "2000s".
  const decadeMatch = text.match(/\b(?:the\s+)?((?:19|20)\d{2}s|\d{2}s)\b/);
  if (decadeMatch) {
    let start: number | null = null;
    if (/^(?:19|20)\d{2}s$/.test(decadeMatch[1])) {
      const year = Number(decadeMatch[1].slice(0, 4));
      start = year - (year % 10);
    } else {
      const two = Number(decadeMatch[1].slice(0, 2));
      if (Number.isFinite(two)) start = two >= 30 ? 1900 + two : 2000 + two;
    }
    if (start !== null) {
      parsed.decade = { start, end: start + 9 };
      text = text.replace(decadeMatch[0], " ");
    }
  }

  // Media type.
  if (/\b(movie|movies|film|films)\b/.test(text)) {
    parsed.mediaTypes = ["movie"];
    text = text.replace(/\b(movie|movies|film|films)\b/g, " ");
  }
  if (/\b(show|shows|series|tv)\b/.test(text)) {
    parsed.mediaTypes = ["tvshow", "episode"];
    text = text.replace(/\b(show|shows|series|tv)\b/g, " ");
  }

  // Rating: "rated 8+", "rating over 7.5", or "highly rated" (= 8+).
  const ratingMatch = text.match(/\brated\s+(?:over\s+|above\s+)?(\d+(?:\.\d+)?)\s*\+?/);
  if (ratingMatch) {
    parsed.minRating = Number(ratingMatch[1]);
    text = text.replace(ratingMatch[0], " ");
  } else if (/\bhighly rated\b/.test(text)) {
    parsed.minRating = 8;
    text = text.replace(/\bhighly rated\b/g, " ");
  }

  if (/\b(unwatched|not watched|haven't watched|never watched)\b/.test(text)) {
    parsed.unwatchedOnly = true;
    text = text.replace(/\b(unwatched|not watched|haven't watched|never watched)\b/g, " ");
  }
  if (/\b(favorites?|favourites?)\b/.test(text)) {
    parsed.favoritesOnly = true;
    text = text.replace(/\b(favorites?|favourites?)\b/g, " ");
  }

  // Genres (longest phrases first so "science fiction" wins over fragments).
  for (const alias of Object.keys(GENRE_ALIASES).sort((a, b) => b.length - a.length)) {
    const pattern = new RegExp(`\\b${alias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "g");
    if (pattern.test(text)) {
      const genre = GENRE_ALIASES[alias];
      if (!parsed.genres.includes(genre)) parsed.genres.push(genre);
      text = text.replace(pattern, " ");
    }
  }

  parsed.text = text
    .split(/\s+/)
    .filter((word) => word && !FILLER.has(word))
    .join(" ")
    .trim();
  return parsed;
}

/** True when the phrase carried any structured intent beyond plain text. */
export function hasNaturalIntent(parsed: ParsedNaturalQuery, raw: string): boolean {
  return (
    parsed.genres.length > 0 ||
    parsed.mediaTypes.length > 0 ||
    parsed.decade !== null ||
    parsed.minRating !== null ||
    parsed.unwatchedOnly ||
    parsed.favoritesOnly ||
    parsed.text !== raw.toLowerCase().trim()
  );
}

function itemGenres(item: MediaItem): string[] {
  return (item.genre || "")
    .split(/[,/]/)
    .map((genre) => genre.trim().toLowerCase())
    .filter(Boolean);
}

export function applyNaturalQuery(
  items: readonly MediaItem[],
  parsed: ParsedNaturalQuery,
): MediaItem[] {
  return items.filter((item) => {
    if (parsed.text) {
      const haystack = [item.title, item.genre || "", item.resolution || "", item.codec || ""]
        .join(" ")
        .toLowerCase();
      if (!haystack.includes(parsed.text)) return false;
    }
    if (parsed.genres.length > 0) {
      const genres = itemGenres(item);
      if (!parsed.genres.some((genre) => genres.includes(genre.toLowerCase()))) return false;
    }
    if (parsed.mediaTypes.length > 0 && !parsed.mediaTypes.includes(item.media_type)) {
      return false;
    }
    if (parsed.decade) {
      if (!item.year || item.year < parsed.decade.start || item.year > parsed.decade.end) {
        return false;
      }
    }
    if (parsed.minRating !== null && (item.rating ?? 0) < parsed.minRating) return false;
    if (parsed.unwatchedOnly && item.watched) return false;
    if (parsed.favoritesOnly && !item.favorite) return false;
    return true;
  });
}
