import test from "node:test";
import assert from "node:assert/strict";

import {
  isMetadataVerificationAutopilotEnabled,
  selectMetadataVerificationCandidates,
} from "../src/services/metadataVerificationAutopilot.ts";

const item = (id, extra = {}) => ({
  id,
  title: `Film ${id}`,
  file_path: `/m/${id}.mkv`,
  media_type: "movie",
  verified: false,
  watched: false,
  favorite: false,
  date_added: "2026-10-01",
  poster_path: `/m/${id}.jpg`,
  ...extra,
});

test("isMetadataVerificationAutopilotEnabled is on unless explicitly turned off", () => {
  assert.equal(isMetadataVerificationAutopilotEnabled(null), true);
  assert.equal(isMetadataVerificationAutopilotEnabled(undefined), true);
  assert.equal(isMetadataVerificationAutopilotEnabled(""), true);
  assert.equal(isMetadataVerificationAutopilotEnabled("true"), true);
  assert.equal(isMetadataVerificationAutopilotEnabled(" FALSE "), false);
  assert.equal(isMetadataVerificationAutopilotEnabled("false"), false);
});

test("selectMetadataVerificationCandidates keeps items with an id and a poster", () => {
  const items = [
    item(1),
    item(2, { poster_path: "" }),
    item(3, { poster_path: "   " }),
    item(4, { poster_path: undefined }),
    { ...item(5), id: undefined },
    item(6, { verified: true }),
    item(7, { poster_path: "https://example.invalid/poster.jpg" }),
  ];
  // Verified items stay in: this pass re-checks titles against posters,
  // unlike the poster autopilot which only hunts unverified items.
  assert.deepEqual(selectMetadataVerificationCandidates(items).map((entry) => entry.id), [1, 6, 7]);
  assert.deepEqual(selectMetadataVerificationCandidates([]), []);
});
