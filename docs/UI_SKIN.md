# Cinematic Skin (Windows)

The forward-facing UI overhaul for the home experience. All logic that
can be pure lives in `src/services/cinematicSkin.ts` and is covered by
`tests/cinematicSkin.test.mjs`; components only wire it to the screen.

## Pieces

- **Cinematic hero** — `src/components/experience/CinematicBackdrop.tsx`.
  The home hero's backdrop crossfades (two stacked layers, opacity
  transition) to the artwork of the title the pointer or keyboard focus
  rests on (cards report focus via `onFocusItem`). A 32×32 canvas sample
  of the artwork yields the dominant color: it tints an ambient glow and
  drives the scrim, whose alpha is computed to keep white hero text at
  WCAG AA contrast (≥ 4.5) over any art. Remote art that taints the
  canvas simply yields no color and the safe default scrim.
- **Agent presence** — the HoloAgent's persistent corner orb shows an
  animated five-bar waveform while the agent is speaking or listening
  (its existing mood state) with a pulse ring; clicking expands the
  existing agent panel, closing returns to the orb.
- **TV mode** — Settings → Appearance → Cinematic Skin → *TV Mode*.
  Persisted as the `tv_mode` setting. While on, `html.cv-tv` scales type
  and cards, gives focus a strong accent ring, and arrow keys move focus
  spatially across visible controls (pure model: `nextFocusIndex`).
  Escape exits. Arrows are never taken from text fields.
- **Poster shimmer** — while artwork resolves, poster slots render a
  shimmer at the poster's aspect ratio instead of a blank tile or the
  fallback icon; the fallback now means "no art / failed", only.
- **Hover preview bloom** — resting the pointer or keyboard focus on a
  discovery card for 600 ms (`createDwellTimer`) opens a glass panel
  over the poster: synopsis, key facts, honest badges, Continue Watching
  progress, and Play / Details / Watchlist actions. It is not a dialog —
  focus is never trapped; leaving the card closes it. Gated by the
  existing Poster Hover Preview feature switch.
- **Honest badges** — `deriveMediaBadges` reads only stored fields:
  resolution (4K), HDR tokens in resolution/codec/file path (HDR), and
  the watched flag (New). No field, no badge.
- **Detail extras** — `src/components/discovery/DetailExtras.tsx`: a
  cast rail that renders only when metadata carries cast names (the
  back end does not produce cast yet, so it stays hidden rather than
  inventing people), and a "More like this" row ranked by
  `rankMoreLikeThis` — genre overlap with the open title, tie-broken by
  the on-device taste profile (`src/services/tasteProfile.ts`). With no
  profile and no overlap, the row renders nothing.
- **Themes** — three curated presets join the theme list in
  `src/themes.ts` (Obsidian, Cinema, Midnight Gold), selectable and
  persisted through the existing Settings → Appearance theme grid.
  *Dynamic Accent from Poster* (the `dynamic_accent` setting) overrides
  `--cv-accent` with a vivid-band clamp of the focused poster's dominant
  color while on Home; leaving or disabling restores the theme.

## Accessibility

Keyboard focus triggers the same hero focus and bloom as the pointer;
the bloom never moves or traps focus; TV mode provides a full
remote-style navigation model with a visible focus ring; shimmer,
waveform, and crossfade animations are disabled under
`prefers-reduced-motion` and the app's own reduce-motion switch.
