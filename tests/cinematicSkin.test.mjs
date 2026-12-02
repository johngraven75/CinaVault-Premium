import test from "node:test";
import assert from "node:assert/strict";

import {
  PREVIEW_DWELL_MS,
  accentCssFromColor,
  contrastRatio,
  createDwellTimer,
  deriveMediaBadges,
  dominantColorFromPixels,
  dynamicAccentVars,
  heroScrimGradient,
  hslToRgb,
  isDynamicAccentEnabled,
  isTvModeEnabled,
  navDirectionForKey,
  nextFocusIndex,
  parseCastList,
  relativeLuminance,
  rgbToCss,
  scrimAlphaForLuminance,
} from "../src/services/cinematicSkin.ts";

const item = (overrides) => ({
  title: "Untitled",
  file_path: "/media/untitled.mkv",
  media_type: "movie",
  verified: false,
  watched: true,
  favorite: false,
  date_added: "2026-01-01",
  ...overrides,
});

// ── Dominant color ───────────────────────────────────────────────────────

test("dominant color averages the winning bucket of poster pixels", () => {
  // 4 red pixels, 1 blue pixel, 1 transparent pixel (ignored).
  const data = new Uint8ClampedArray([
    200, 30, 30, 255, 210, 40, 40, 255, 190, 20, 20, 255, 205, 35, 35, 255,
    20, 20, 220, 255, 0, 0, 0, 0,
  ]);
  const color = dominantColorFromPixels(data, 1);
  assert.ok(color);
  assert.ok(color.r > 180 && color.g < 60 && color.b < 60, JSON.stringify(color));
  assert.equal(dominantColorFromPixels(new Uint8ClampedArray(0)), null);
  assert.equal(rgbToCss({ r: 1, g: 2, b: 3 }), "rgb(1, 2, 3)");
  assert.equal(rgbToCss({ r: 1, g: 2, b: 3 }, 0.5), "rgba(1, 2, 3, 0.5)");
});

// ── Contrast / scrim ─────────────────────────────────────────────────────

test("the hero scrim guarantees WCAG AA contrast for white text", () => {
  for (const lum of [0, 0.1, 0.3, 0.6, 1]) {
    const alpha = scrimAlphaForLuminance(lum);
    const effective = (1 - alpha) * lum;
    assert.ok(contrastRatio(1, effective) >= 4.5 - 1e-9, `lum ${lum} alpha ${alpha}`);
  }
  assert.equal(relativeLuminance({ r: 0, g: 0, b: 0 }), 0);
  assert.ok(Math.abs(relativeLuminance({ r: 255, g: 255, b: 255 }) - 1) < 1e-6);
  assert.match(heroScrimGradient(null), /linear-gradient/);
  assert.match(heroScrimGradient({ r: 240, g: 240, b: 240 }), /rgba\(3,4,8,0\./);
  // The solved alpha is held flat across the hero-copy area: the stop at
  // 46% and the stop at 68% carry the same alpha, and the fade comes after.
  assert.match(
    heroScrimGradient({ r: 240, g: 240, b: 240 }),
    /rgba\(3,4,8,(0\.\d+)\) 46%, rgba\(3,4,8,\1\) 68%/,
  );
  // A vertical layer holds the same solved alpha across the bottom band
  // (the 82% stop), so bottom-anchored copy keeps AA contrast even where
  // a wide title crosses the horizontal fade.
  const gradient = heroScrimGradient({ r: 240, g: 240, b: 240 });
  const verticalAlpha = gradient.match(/180deg, rgba\(3,4,8,0\) 34%, rgba\(3,4,8,(0\.\d+)\) 82%\)/);
  assert.ok(verticalAlpha, gradient);
  const horizontalAlpha = gradient.match(/rgba\(3,4,8,(0\.\d+)\) 46%/);
  assert.ok(horizontalAlpha, gradient);
  assert.equal(verticalAlpha[1], horizontalAlpha[1]);
});

test("dynamic accent clamps any poster color into the vivid band", () => {
  const accent = accentCssFromColor({ r: 30, g: 30, b: 34 });
  const match = accent.match(/hsl\((\d+), (\d+)%, (\d+)%\)/);
  assert.ok(match, accent);
  assert.ok(Number(match[2]) >= 55);
  // Lightness starts at 62% but is walked up until dark foreground text
  // on the accent keeps WCAG AA contrast — a blue-heavy hue like this
  // one needs the raise, so 62% exactly is no longer guaranteed.
  assert.ok(Number(match[3]) >= 62);
  const accentRgb = hslToRgb(Number(match[1]), Number(match[2]) / 100, Number(match[3]) / 100);
  assert.ok(
    contrastRatio(relativeLuminance(accentRgb), relativeLuminance({ r: 3, g: 4, b: 8 })) >= 4.5,
    accent,
  );
  const vars = dynamicAccentVars({ r: 200, g: 40, b: 40 });
  assert.equal(vars["--cv-accent"], accentCssFromColor({ r: 200, g: 40, b: 40 }));
  assert.equal(vars["--cv-neon-2"], vars["--cv-accent"]);
});

// ── Honest badges ────────────────────────────────────────────────────────

test("badges come only from stored metadata fields", () => {
  assert.deepEqual(deriveMediaBadges(item({ resolution: "3840x2160" })).map((b) => b.id), ["4k"]);
  assert.deepEqual(deriveMediaBadges(item({ resolution: "2160p" })).map((b) => b.id), ["4k"]);
  assert.deepEqual(deriveMediaBadges(item({ resolution: "1920x1080" })).map((b) => b.id), []);
  assert.deepEqual(deriveMediaBadges(item({})).map((b) => b.id), []);
  const hdr = deriveMediaBadges(item({ file_path: "/media/Movie.2024.HDR10+.mkv", watched: false }));
  assert.deepEqual(hdr.map((b) => b.id), ["hdr", "unwatched"]);
  // Plain HDR10 (no plus) earns the badge too.
  const hdr10 = deriveMediaBadges(item({ file_path: "/media/Movie.2024.HDR10.mkv" }));
  assert.deepEqual(hdr10.map((b) => b.id), ["hdr"]);
  // …including as the final suffix of a path, with nothing after it.
  const hdrSuffix = deriveMediaBadges(item({ file_path: "/media/Movie.hdr10" }));
  assert.deepEqual(hdrSuffix.map((b) => b.id), ["hdr"]);
  const hdrPlusSuffix = deriveMediaBadges(item({ file_path: "/media/Movie.HDR10+" }));
  assert.deepEqual(hdrPlusSuffix.map((b) => b.id), ["hdr"]);
  const dv = deriveMediaBadges(item({ file_path: "/media/Movie.Dolby Vision.mkv" }));
  assert.deepEqual(dv.map((b) => b.id), ["hdr"]);
  // A watched 1080p SDR title earns no badges at all — nothing invented.
  assert.deepEqual(deriveMediaBadges(item({ resolution: "1080p", codec: "h264" })), []);
});

// ── Cast parsing ─────────────────────────────────────────────────────────

test("cast lists parse arrays and delimited strings, never invent names", () => {
  assert.deepEqual(parseCastList(["  Ada Lovelace ", "Alan Turing"]), ["Ada Lovelace", "Alan Turing"]);
  assert.deepEqual(parseCastList("Ada Lovelace, Alan Turing; Grace Hopper"), ["Ada Lovelace", "Alan Turing", "Grace Hopper"]);
  assert.deepEqual(parseCastList(undefined), []);
  assert.deepEqual(parseCastList(null), []);
  assert.deepEqual(parseCastList(""), []);
});

// ── Dwell ────────────────────────────────────────────────────────────────

test("the preview dwell fires once after the delay and cancel prevents it", () => {
  assert.equal(PREVIEW_DWELL_MS, 600);
  const scheduled = [];
  const timers = {
    setTimeout: (fn, ms) => { const h = { fn, ms }; scheduled.push(h); return h; },
    clearTimeout: (h) => { h.fn = null; },
  };
  let fired = 0;
  const dwell = createDwellTimer(600, () => { fired += 1; }, timers);
  dwell.arm();
  assert.equal(dwell.pending, true);
  assert.equal(scheduled[0].ms, 600);
  scheduled[0].fn();
  assert.equal(fired, 1);
  assert.equal(dwell.pending, false);
  dwell.arm();
  dwell.cancel();
  assert.equal(dwell.pending, false);
  assert.equal(scheduled[1].fn, null);
  assert.equal(fired, 1);
});

// ── TV spatial navigation ────────────────────────────────────────────────

test("spatial navigation moves in rows and columns and stops at edges", () => {
  // 2x2 grid of 100x140 cards, 16px gaps.
  const rects = [
    { left: 0, top: 0, width: 100, height: 140 },
    { left: 116, top: 0, width: 100, height: 140 },
    { left: 0, top: 156, width: 100, height: 140 },
    { left: 116, top: 156, width: 100, height: 140 },
  ];
  assert.equal(nextFocusIndex(rects, 0, "right"), 1);
  assert.equal(nextFocusIndex(rects, 0, "down"), 2);
  assert.equal(nextFocusIndex(rects, 3, "left"), 2);
  assert.equal(nextFocusIndex(rects, 3, "up"), 1);
  assert.equal(nextFocusIndex(rects, 0, "left"), 0);
  assert.equal(nextFocusIndex(rects, 0, "up"), 0);
  assert.equal(nextFocusIndex(rects, -1, "right"), -1);
  assert.equal(navDirectionForKey("ArrowDown"), "down");
  assert.equal(navDirectionForKey("Enter"), null);
});

import {
  buildTasteProfile,
  rankMoreLikeThis,
} from "../src/services/tasteProfile.ts";

const media = (overrides) => ({
  title: "Untitled",
  file_path: "/media/untitled.mkv",
  media_type: "movie",
  verified: false,
  watched: false,
  favorite: false,
  date_added: "2026-01-01",
  ...overrides,
});

test("more-like-this ranks genre overlap and falls back gracefully without a profile", () => {
  const seed = media({ title: "Seed", genre: "Horror, Thriller", file_path: "/media/seed.mkv" });
  const horror = media({ title: "Horror Pick", genre: "Horror", file_path: "/media/horror.mkv" });
  const comedy = media({ title: "Comedy Pick", genre: "Comedy", file_path: "/media/comedy.mkv" });
  const ranked = rankMoreLikeThis(null, seed, [comedy, horror, seed]);
  assert.deepEqual(ranked.map((entry) => entry.title), ["Horror Pick"]);
  // No profile and no shared genre anywhere: empty, never fabricated.
  assert.deepEqual(rankMoreLikeThis(null, seed, [comedy]), []);
  // A taste profile that loves comedy surfaces it after the genre match.
  const profile = buildTasteProfile([media({ genre: "Comedy", watched: true, file_path: "/media/old.mkv" })]);
  const withTaste = rankMoreLikeThis(profile, seed, [comedy, horror]);
  assert.equal(withTaste[0].title, "Horror Pick");
  assert.ok(withTaste.some((entry) => entry.title === "Comedy Pick"));
});

test("more-like-this never lets taste outrank a genre match, even adversarially", () => {
  // A stored profile with extreme affinities (deep love of comedy, deep
  // dislike of horror) plus a same-type bonus for the non-matching
  // candidate: under a pure combined-score sort the comedy would win on
  // taste alone. Overlap is the primary sort key, so the genre match
  // must still rank first.
  const seed = media({ title: "Seed", genre: "Horror", media_type: "movie", file_path: "/media/seed2.mkv" });
  const horrorShow = media({ title: "Horror Show", genre: "Horror", media_type: "show", file_path: "/media/hs.mkv" });
  const comedyMovie = media({ title: "Comedy Movie", genre: "Comedy", media_type: "movie", file_path: "/media/cm.mkv" });
  const adversarial = {
    genreAffinity: { comedy: 200, horror: -200 },
    typeAffinity: {},
    decadeAffinity: {},
    watchedCount: 40,
    builtAt: "",
  };
  const ranked = rankMoreLikeThis(adversarial, seed, [comedyMovie, horrorShow]);
  assert.deepEqual(ranked.map((entry) => entry.title), ["Horror Show", "Comedy Movie"]);
});

// ── Settings gates ───────────────────────────────────────────────────────

test("tv mode and dynamic accent read their persisted settings", () => {
  assert.equal(isTvModeEnabled({ tv_mode: "true" }), true);
  assert.equal(isTvModeEnabled({ tv_mode: "false" }), false);
  assert.equal(isTvModeEnabled({}), false);
  assert.equal(isDynamicAccentEnabled({ dynamic_accent: "true" }), true);
  assert.equal(isDynamicAccentEnabled({}), false);
});
