# Changelog

## Unreleased

### Added

- **60-second promo video** (2026-12-23). Published as the [`promo-60s`](https://github.com/johngraven75/CinaVault-Premium/releases/tag/promo-60s) GitHub release; the README header now carries the promo poster and a watch link.

- **Automatic vision metadata verification (PR #226, merged 2026-12-23).** Wires the existing vision-verified metadata pass (`src/services/metadataVerification.ts`) into an idle-time boot autopilot and adds AI Diagnostics controls (an automatic-verification toggle and a Run Vision ID Check Now button). The app starts that pass automatically at boot; it ships in v2.1.7 Beta 7.

- **Cinematic skin for the home experience** (see `docs/UI_SKIN.md`). A cinematic home hero whose backdrop crossfades to the focused title's artwork with an ambient glow sampled from the poster's dominant color and a WCAG-AA contrast scrim; the agent as a persistent corner orb with speaking/listening waveform states; a lean-back TV mode (persisted toggle, spatial arrow-key navigation, Escape exits); poster shimmer while artwork loads; a dwell-triggered hover preview bloom with synopsis, facts, progress and quick actions; honest 4K/HDR/New badges derived only from stored metadata; detail pages with a cast rail and a taste-profile "More like this" row; and three curated themes (Obsidian, Cinema, Midnight Gold) plus an optional dynamic accent derived from the focused poster.

- **The local AI now acts on the library, searches by meaning, and verifies itself** (see `docs/AI_FEATURES.md`). Six capabilities, all on-device and free (local inference):
  - **Library-action agent tools** — plain-language requests perform real operations: library search/filter, user collections (create/add/list), and a cancellable background metadata-fix queue, wired into the HoloAgent.
  - **Semantic search** — the local model embeds library items (title/metadata + poster descriptions) via Ollama `/api/embed`; queries rank by cosine similarity, with structured fallback to text search when the model is unavailable.
  - **Vision-verified metadata** — a background pass checks each poster against its stored title/year with the local vision model; mismatches are flagged with confidence and a reason for review.
  - **Local intro/credits detection** — ffmpeg black/silence detection over head/tail windows produces per-item skip segments with confidence for the player layer.
  - **On-device taste profile** — recommendations from your own watch history (genre/type/decade affinities), computed and stored locally; no network calls.
  - **Config-driven model registry** — local models are registry entries (capabilities + size) in the front end and the Rust provider; swapping the default model is configuration, not code.

## v2.1.7 Beta 7 · Build 219

### Added

- **The redesign (Phases 1–6, PRs #229, #235–#239).** Plain-language
  navigation (Browse / System) and a slim heading; a discovery-first Home
  with an "All titles" browse; one design system — Obsidian default,
  Quantum Neon reduced to a single accent, tokenized sidebar, appearance
  mode and text scale, a visible focus ring, offline fonts, and a Windows
  11 Mica backdrop; settings search; a Household step in the setup wizard,
  a who's-watching gate, and TV-mode suggestions; the flagship cinematic
  layer — Living Hero, Premiere Mode, an idle Attract Loop, a Verification
  Reveal rail, and conversational search (a deterministic local parser).
- **Vision ID on the marquee.** A Vision ID card on Home, a Vision ID
  section in Settings, and "Checked by Vision ID" badges on media cards.
- **Automatic vision metadata verification (PR #226).** The metadata
  verification pass now runs automatically on idle, with a toggle and a
  Run Vision ID Check Now button in AI Diagnostics.

### Changed

- **First-launch adult providers default to ThePornDB and StashDB only.**
  The remaining adult providers (fallback chain) are no longer switched on
  by the one-time first-launch migration; installs that already saved a
  provider list are untouched, and the setup wizard's adult opt-in enables
  the same two providers.

## v2.1.7 Beta 6 · Build 218

### Fixed

- **The app no longer freezes after vault password entry.** Beta 5 sealed
  the database and all artwork on every quit (the fix that stopped settings
  and provider keys being wiped), but its unlock then decrypted the whole
  database and every artwork file inline, inside a synchronous command on
  the window's own thread — a populated library sat at "Not Responding" for
  minutes. Unlock, lock, setup, passphrase change and backup export/import
  now run on a background thread, and the vault screen shows live unlock
  progress. Artwork restores after unlock as a cancellable background pass,
  and any poster restores itself on first display; each file is written to
  a temporary file and swapped in atomically, so an interrupted restore
  leaves every file recoverable. Metadata-provider setup (credential-store
  round-trips) moved out of the unlock path into the post-unlock background
  phase.

### Changed

- **The Rust build is warning-free.** The local-AI model registry's default
  entry is now consumed by the production `local_ai_models` command instead
  of only by its test; the WireGuard MSI download constants and hash/signature
  helpers are scoped to the Windows build and tests that actually use them
  (the Windows WireGuard installer flow is unchanged); two never-called
  non-Windows stub functions were removed. No behavior change.

## v2.1.7 Beta 5 · Build 217

### Fixed

- **AI features no longer stall or lock up the app.** Every AI action now
  completes with results or fails fast with a plain-words error: the local
  vision loader has a 60-second timeout with retry, poster/vision passes
  yield to the UI thread between items and can be stopped, the HoloAgent
  and AI Diagnostics actions have a 45-second timeout with Cancel, and the
  library-automation query starts a background job and polls for progress
  instead of awaiting whole-library enrichment inline. The boot poster
  autopilot and vision pass wait for true idle instead of firing 8 seconds
  after launch.
- **Chat agent defaults to an uncensored model.**
  `huihui-ai/Qwen2.5-7B-Instruct-abliterated-v2` replaces the aligned
  Qwen3-4B default, so the agent no longer refuses adult metadata/poster
  work. Router errors (401/402/404) are reported in plain words with the
  exact enablement step instead of the raw error body.
- **Version identity is consistent again.** `build-version.json`, the Tauri
  window title, the platform-parity contract and the release workflows all
  read Beta 5 (earlier releases shipped with the in-code cycle still
  reading "Beta 1").

### Changed

- **The chat agent needs a token plus Inference credits or PRO.** Free
  Hugging Face accounts get $0 monthly Inference Providers credits, so a
  free token alone cannot run the chat agent — it now fails fast with that
  explanation instead of hanging. The local CLIP vision path is still
  fully offline with no token (see [docs/LOCAL_AI.md](docs/LOCAL_AI.md)).

## v2.1.7 Beta 1 · Build 217

### Changed

- **A stuck background task can no longer lock up the progress panel.** If a metadata or AI task crashed while updating its progress, the progress panel and the Stop button could fail afterwards. They now keep working.
- **Fewer hard crashes in metadata, download-tool and VPN-profile handling.** A missing provider key, a missing yt-dlp, ffmpeg or ffprobe install, or a malformed WireGuard profile now produces a normal message or is skipped, instead of stopping the app.

## v1.0.5 Public Beta · Build 105

### New

- **AI vision reads your posters for free.** After each scan, CinaVault looks at every new poster with a free AI model that runs on your computer and fills in a missing genre (and, with a free Hugging Face token, a missing year printed on the poster). Genres and years from TMDB, OMDb, NFO files or your own edits are never replaced. Adult artwork is only ever read on your computer.
- **The agent can look at pictures without an Anthropic key.** Attach or paste an image in the agent panel and it describes what it sees. With a free Hugging Face token it can also answer questions about the image, like what title is printed on a poster.

### Changed

- **The library only uses adult metadata providers now.** On the full edition, library scans and metadata updates read from ThePornDB, StashDB and the adult fallbacks (Porn Site Nuxt, IAFD, PhoenixAdult, PGMA). TMDB, OMDb, Cinemeta and TVMaze are never called, and first-run setup only asks for the adult provider keys. The Microsoft Store edition keeps the regular providers.

### Fixed

- **Parental-control ratings survive a refresh that finds nothing.** A forced content-rating refresh used to write an empty rating over every title that had no sidecar NFO rating, which wiped ratings already in your library on the full edition. A refresh that finds no rating now only marks unchecked titles as checked and never clears one you already have. The Plugins and Auto Metadata screens also name the providers each edition actually uses.

## v1.0.4 Pre-Beta · Build 104

### New

- **Your phone can talk to the agent.** The CinaVault Android and iOS apps can now chat with the agent through your server once they're signed in. From a phone the agent can search and describe what's in the library, but it can't play, rename or change anything. It uses the API key on your computer, which never leaves it. Each account gets 40 messages an hour, and phones also get your agent face, if you've set one up.

### Fixed

- **API keys you enter now stay saved.** Every pre-beta build accepted TMDB, OMDb, ThePornDB, StashDB and other provider keys, and the agent's Anthropic key, but never actually stored them in the Windows Credential Manager, so they were gone right away. That is why the provider check said 0 providers were configured and why lookups that need a key found nothing. Keys are now saved in the Credential Manager and checked after saving. **Please enter your provider keys once more** after updating, since keys saved in earlier builds were not kept. The provider check now also says how many providers are ready, including the ones that need no key, and names any key that has to be re-entered.
- **Scanned titles now keep their metadata and posters.** A title whose lookup never finished, for example because the app was closed while it ran in the background or the provider was offline, was never looked up again, so it stayed without a poster or details however many times you rescanned. Every scan now retries those titles. Posters from TMDB and OMDb are saved in CinaVault's own artwork folder instead of being kept as web links, and when a poster can't be written next to the video (a read-only drive, a NAS share or a protected Windows folder) it is saved in that artwork folder instead of being dropped.

## v1.0.3 Pre-Beta · Build 103

### New

- **The holographic agent can wear your face.** In the agent panel, open the gear icon and choose **Use my photo** under "Agent face", then drag the three markers onto your eyes and mouth. The agent's head becomes your photo, animated on your computer: it blinks, turns slightly, raises its brows while listening, looks up while thinking and moves its jaw as it answers. The photo is saved in the app's data folder with location data removed and is never uploaded. **Remove photo** brings back the hologram head.

## v1.0.2 Pre-Beta · Build 102

### New

- **The holographic agent can now use Claude.** Add your Anthropic API key under the gear icon in the agent panel and pick Opus, Sonnet or Haiku. It searches your library, looks at posters and images you attach or paste, runs source, provider and network checks, and offers buttons to play, rename, refresh metadata, mark watched, add discovered folders or organize the library. Nothing changes until you press a button. Your key stays in the system keychain and never reaches the app window. Without a key, the agent keeps its offline answers.
- **Each profile gets its own agent conversation**, and the agent only sees titles the active profile's parental controls allow.

### Fixed

- **MediaInfo no longer freezes the app or pops up on screen.** On Windows the startup tool check could open the MediaInfo desktop program and wait until you closed it. CinaVault now only uses the hidden command-line version, runs every media tool in the background with a time limit, and opens the window without waiting for tool setup to finish.

## v1.0.1 Pre-Beta · Build 101

The first pre-beta of CinaVault Premium for Windows.

### New

- **Every Feature Matrix switch works.** All 40 switches in Settings > Advanced change real behavior, each has its own settings panel where it needs one, and a test fails the build if any switch is left unwired.
- **Built-in player.** It plays files directly when it can and transcodes on the fly (with NVENC, Quick Sync or AMF) when it can't. It adds resume, skip intro and credits, a Next Up countdown, gapless playback, audio crossfade, cinema mode and buffering control.
- **Discovery shelves:** Continue Watching, Watchlist, Trending, Recommendations, Similar Titles, Genre Radio and New Releases.
- **Library automation:** smart title matching, Kodi `.nfo` import, metadata lookup after scans, OpenSubtitles downloads, chapter thumbnails, a poster sync folder and automatic collections.
- **Subtitles in the built-in player:** `.srt` and `.vtt` files next to a title, including ones Auto Subtitle Download saves, show up behind a CC button, and stay in sync after seeking a transcoded stream.
- **Households:**
  - Profiles with their own progress and watchlist, plus a profile switcher.
  - Parental controls based on content ratings, behind a PIN.
  - An activity log and webhooks.
- **Media server:**
  - A Remote Access switch, and API keys you can issue and revoke.
  - A per-stream bandwidth cap and a cache layer for artwork and the library.
  - A GPU acceleration setting for the app window.
- **Holographic 3D AI agent** that can search, play and manage the library.
- **Offline vision model** that identifies films and checks posters with no key or network.
- **Unified library engine**, which shows each work once across every source, and a first-run wizard for provider keys.

### Changed

- The paywall has been removed, so every feature is available.
- Installers are signed with Azure Artifact Signing once the signing secrets are configured, and are unsigned until then.

### Fixed

- Rescans no longer reset the titles of verified or already-identified items to the filename.
- Windows CI now checks out text files with LF line endings, which fixed source-reading tests that failed on Windows.
- The SonarCloud workflow file was invalid and failed on every run. It now skips cleanly when SonarCloud isn't configured.

### Repository

- Docs are organized under `docs/`, with an index, and past build reports are moved to `docs/history/`.
- A new README with architecture, scan, playback and release diagrams.
- Old installers, build artifacts, test logs and one-off release workflows from builds 140 to 170 are removed; they remain in git history.

## Unreleased — adult providers enabled by default (PR #183)

### Added

- **Per-item Check metadata, Unmatch, and Delete buttons on every library card.** Each poster card now has three controls you can reach while browsing (and from the detail panel): Check metadata re-fetches this one title through every enabled adult provider and updates the card in place; Unmatch clears the current match and falls the title back to its filename so the next scan can match it fresh, without touching the file; Delete removes it from the library, with a choice to also send the file to your system trash (recoverable). The buttons are keyboard-accessible, and pressing Delete on a focused card opens the delete prompt.

### Fixed

- **All adult metadata providers now enabled by default; existing installs are migrated once on upgrade.** The adult metadata scan previously only queried ThePornDB and StashDB, which need an API key, so a library with no keys got nothing even though every provider showed as enabled. The scan now runs the full enabled chain, including the keyless providers (IAFD, PhoenixAdult, PGMA, Porn Site Nuxt). Installs from an earlier build re-enable every adult provider once on next launch, without overriding any provider you deliberately turned off.
