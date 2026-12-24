import test from "node:test";
import assert from "node:assert/strict";

import {
  applyNaturalQuery,
  parseNaturalQuery,
} from "../src/services/naturalSearch.ts";

const item = (overrides) => ({
  title: "Untitled",
  file_path: "/media/untitled.mkv",
  media_type: "movie",
  verified: true,
  watched: false,
  favorite: false,
  date_added: "2026-01-01",
  ...overrides,
});

test("'something funny from the 90s' parses to Comedy + 1990s + movies", () => {
  const parsed = parseNaturalQuery("something funny from the 90s");
  assert.deepEqual(parsed.genres, ["Comedy"]);
  assert.deepEqual(parsed.decade, { start: 1990, end: 1999 });
  assert.equal(parsed.text, "");
});

test("decades resolve both centuries", () => {
  assert.deepEqual(parseNaturalQuery("80s horror").decade, { start: 1980, end: 1989 });
  assert.deepEqual(parseNaturalQuery("2000s drama").decade, { start: 2000, end: 2009 });
});

test("rating, unwatched and type phrases parse", () => {
  const parsed = parseNaturalQuery("unwatched horror shows rated 8+");
  assert.equal(parsed.unwatchedOnly, true);
  assert.equal(parsed.minRating, 8);
  assert.deepEqual(parsed.genres, ["Horror"]);
  assert.deepEqual(parsed.mediaTypes, ["tvshow", "episode"]);
});

test("applyNaturalQuery filters by genre, decade, rating and watched state", () => {
  const items = [
    item({ title: "Laugh Track", genre: "Comedy", year: 1994, rating: 7.4 }),
    item({ title: "Modern Laughs", genre: "Comedy", year: 2021, rating: 8.1 }),
    item({ title: "Old Drama", genre: "Drama", year: 1995, rating: 9.0 }),
    item({ title: "Seen It", genre: "Comedy", year: 1992, rating: 8.8, watched: true }),
  ];
  const result = applyNaturalQuery(items, parseNaturalQuery("unwatched funny from the 90s"));
  assert.deepEqual(result.map((entry) => entry.title), ["Laugh Track"]);
});

test("plain text still matches titles", () => {
  const items = [item({ title: "The Matrix" }), item({ title: "Other" })];
  const result = applyNaturalQuery(items, parseNaturalQuery("matrix"));
  assert.deepEqual(result.map((entry) => entry.title), ["The Matrix"]);
});
