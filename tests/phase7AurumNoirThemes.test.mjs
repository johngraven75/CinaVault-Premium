import test from "node:test";
import assert from "node:assert/strict";

import {
  DEFAULT_THEME_ID,
  THEME_PRESETS,
  resolveTheme,
} from "../src/themes.ts";

// Phase 7 — the three showpiece skins from the approved skin-options
// demo. Aurum Noir is the default look; Neon Dynasty and Aurora Royale
// ship as selectable themes alongside the existing presets.
const EXPECTED_COLOR_KEYS = [
  "bg", "panel", "panel-2", "panel-3", "text", "subtext",
  "accent", "accent-2", "accent-3", "gold", "row-a", "row-b",
  "danger", "neon-1", "neon-2", "neon-3",
];

const SHOWPIECE_SKINS = [
  { id: "aurum_noir", name: "Aurum Noir" },
  { id: "neon_dynasty", name: "Neon Dynasty" },
  { id: "aurora_royale", name: "Aurora Royale" },
];

test("Phase 7 showpiece skins exist with complete palettes", () => {
  for (const skin of SHOWPIECE_SKINS) {
    const preset = THEME_PRESETS.find((t) => t.id === skin.id);
    assert.ok(preset, `missing theme preset ${skin.id}`);
    assert.equal(preset.name, skin.name);
    assert.deepEqual(
      Object.keys(preset.colors).sort(),
      [...EXPECTED_COLOR_KEYS].sort(),
      `${skin.id} must define exactly the 16 theme color keys`,
    );
    for (const key of EXPECTED_COLOR_KEYS) {
      assert.equal(
        typeof preset.colors[key],
        "string",
        `${skin.id}.${key} must be a string`,
      );
      assert.ok(
        preset.colors[key].length > 0,
        `${skin.id}.${key} must not be empty`,
      );
    }
  }
});

test("Aurum Noir is the default theme", () => {
  assert.equal(DEFAULT_THEME_ID, "aurum_noir");
  assert.equal(resolveTheme(DEFAULT_THEME_ID).id, "aurum_noir");
  // An unknown id falls back to the default rather than crashing.
  assert.equal(resolveTheme("no_such_theme").id, "aurum_noir");
});

test("Existing presets remain available after Phase 7", () => {
  for (const id of ["obsidian", "vidhub_flagship", "cinema", "midnight_gold"]) {
    assert.ok(
      THEME_PRESETS.some((t) => t.id === id),
      `existing preset ${id} must remain selectable`,
    );
  }
});
