// CinaVault Premium — responsive external-drive media scanner
use crate::db::{MediaItem, MediaSource};
use crate::library_artifacts::{
    is_generated_chapter_image_path, is_sidecar_artwork_image, sidecar_poster_path_for_video,
};
use crate::AppState;
use rusqlite::OptionalExtension;
use std::collections::{BTreeSet, HashSet};
#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use tauri::State;
use walkdir::WalkDir;

static SCANNING: AtomicBool = AtomicBool::new(false);
static SCAN_TOTAL: AtomicU64 = AtomicU64::new(0);
static SCAN_CURRENT: AtomicU64 = AtomicU64::new(0);
static CANCEL_FLAG: AtomicBool = AtomicBool::new(false);

/// F5: files per scanner transaction chunk (`BEGIN IMMEDIATE` / `COMMIT`).
/// The DB lock is held for one chunk only, so the UI still interleaves
/// between chunks.
const SCAN_TX_CHUNK: usize = 500;
#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

struct ScanGuard;
impl Drop for ScanGuard {
    fn drop(&mut self) {
        SCANNING.store(false, Ordering::Relaxed);
    }
}

#[derive(Debug, Default)]
struct ScanFileCollection {
    files: Vec<(String, String, u64)>,
    errors: Vec<String>,
}

#[derive(Debug, Default)]
struct ScanDirectoryReport {
    found: u64,
    added: u64,
    updated: u64,
    nfo_applied: u64,
    added_ids: Vec<i64>,
    /// Rows already in the library that still have no poster or no provider
    /// match, so the post-scan lookup tries them again.
    retry_ids: Vec<i64>,
    /// Rows for this source whose file is gone and which carried no user
    /// data, so the scan deleted them (see `purge_missing_files`).
    missing_purged: u64,
    /// Rows for this source whose file is gone but which carry user data,
    /// so the scan kept them; their ids are in `missing_kept_ids`.
    missing_kept: u64,
    missing_kept_ids: Vec<i64>,
    errors: Vec<String>,
}

/// Switches that change how files become library rows.
#[derive(Debug, Clone, Copy, Default)]
struct ScanOptions {
    smart_match: bool,
    nfo_import: bool,
}

impl ScanOptions {
    fn read(db: &crate::db::Database) -> Self {
        Self {
            smart_match: crate::feature_flags::is_enabled(db, "smart_match"),
            nfo_import: crate::feature_flags::is_enabled(db, "nfo_import"),
        }
    }
}

/// What the scanner already knows about a file it has indexed before.
/// (No row id: the upsert returns it directly, so the rescan never reads
/// it back — F5.)
#[derive(Debug, Default)]
struct ExistingRow {
    title: String,
    poster_path: Option<String>,
    /// Verified by the user, or filled by a metadata lookup: a rescan keeps
    /// its title instead of resetting it to the file name.
    curated: bool,
}

/// Whether a row that a rescan found again should go back through the
/// post-scan metadata lookup: it has no artwork (even after this scan's
/// sidecar check) or no provider match yet. Without this, a lookup that never
/// finished (app closed, provider offline) was never retried.
fn needs_metadata_retry(row: &ExistingRow, sidecar_attached: bool) -> bool {
    let has_poster = sidecar_attached
        || row
            .poster_path
            .as_deref()
            .is_some_and(|value| !value.trim().is_empty());
    !has_poster || !row.curated
}

/// smart_match: cleaned title, "episode" for SxxEyy names, and the year.
/// With the switch off the scanner keeps `title_from_filename` and no year.
fn scanned_identity(path: &Path, base_type: &str) -> (String, String, Option<i32>) {
    let parsed = crate::title_clean::parse_path(path);
    let media_type = if parsed.is_episode() && base_type == "movie" {
        "episode"
    } else {
        base_type
    };
    (parsed.display_title(), media_type.to_string(), parsed.year)
}

const VIDEO_EXTS: &[&str] = &[
    "mp4", "mkv", "avi", "mov", "wmv", "flv", "webm", "m4v", "mpg", "mpeg", "ts", "m2ts", "vob",
    "ogv", "3gp", "divx", "rm", "rmvb", "asf",
];
const AUDIO_EXTS: &[&str] = &[
    "mp3", "flac", "aac", "ogg", "wma", "wav", "m4a", "opus", "alac", "aiff",
];
const IMAGE_EXTS: &[&str] = &["jpg", "jpeg", "png", "gif", "bmp", "webp", "tiff", "svg"];

fn detect_media_type(ext: &str) -> Option<&'static str> {
    let ext = ext.to_ascii_lowercase();
    if VIDEO_EXTS.contains(&ext.as_str()) {
        Some("movie")
    } else if AUDIO_EXTS.contains(&ext.as_str()) {
        Some("music")
    } else {
        None
    }
}

fn has_adult_media_hint(value: &str) -> bool {
    let normalized = value
        .replace(['\\', '/', '_', '-', '.'], " ")
        .to_ascii_lowercase();
    [
        "adult",
        "porn",
        "xxx",
        "nsfw",
        "personal x",
        "x library",
        "vids x",
        "videos x",
        "erotic",
        "explicit",
        "mature",
        "adults only",
        "18+",
        "xxx rated",
        "x rated",
        "nc-17",
        "uncensored",
    ]
    .iter()
    .any(|hint| normalized.contains(hint))
}

fn scanned_media_type(source: &MediaSource, file_path: &str, detected: &str) -> String {
    if detected == "movie"
        && (source.source_type.eq_ignore_ascii_case("adult")
            || has_adult_media_hint(&source.name)
            || has_adult_media_hint(&source.path)
            || has_adult_media_hint(file_path))
    {
        "adult".to_string()
    } else {
        detected.to_string()
    }
}

fn should_index_path(path: &Path) -> bool {
    if is_generated_chapter_image_path(path) || is_sidecar_artwork_image(path) {
        return false;
    }
    path.extension()
        .and_then(|e| e.to_str())
        .map(|e| !IMAGE_EXTS.contains(&e.to_ascii_lowercase().as_str()))
        .unwrap_or(false)
}

fn title_from_filename(path: &Path) -> String {
    path.file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "Unknown".into())
        .replace(['_', '.'], " ")
}

fn normalize_source_path(raw: &str) -> PathBuf {
    let trimmed = raw.trim().trim_matches('"');
    #[cfg(target_os = "windows")]
    if trimmed.len() == 2 && trimmed.as_bytes()[1] == b':' {
        return PathBuf::from(format!("{}\\", trimmed));
    }
    PathBuf::from(trimmed)
}

fn collect_media_files(path: &Path) -> Result<ScanFileCollection, String> {
    if !path.exists() {
        return Err(format!(
            "Source path does not exist or drive is offline: {}",
            path.display()
        ));
    }
    if !path.is_dir() {
        return Err(format!(
            "Source path is not a directory: {}",
            path.display()
        ));
    }

    let mut result = ScanFileCollection::default();
    for entry in WalkDir::new(path).follow_links(false).into_iter() {
        if CANCEL_FLAG.load(Ordering::Relaxed) {
            break;
        }
        let entry = match entry {
            Ok(value) => value,
            Err(error) => {
                result.errors.push(format!("walk error: {error}"));
                continue;
            }
        };
        let current_path = entry.path();
        if !entry.file_type().is_file() || !should_index_path(current_path) {
            continue;
        }
        let Some(extension) = current_path.extension().and_then(|e| e.to_str()) else {
            continue;
        };
        let Some(media_type) = detect_media_type(extension) else {
            continue;
        };

        match entry.metadata() {
            Ok(metadata) => result.files.push((
                current_path.to_string_lossy().to_string(),
                media_type.to_string(),
                metadata.len(),
            )),
            Err(error) => result.errors.push(format!(
                "metadata error for {}: {error}",
                current_path.display()
            )),
        }
    }
    Ok(result)
}

fn extract_embedded_title(file_path: &str) -> Option<String> {
    let mut command = Command::new("ffprobe");
    command.args([
        "-v",
        "error",
        "-show_entries",
        "format_tags=title:stream_tags=title",
        "-of",
        "default=nw=1:nk=1",
        file_path,
    ]);
    #[cfg(target_os = "windows")]
    command.creation_flags(CREATE_NO_WINDOW);

    let output = command.output().ok()?;
    if !output.status.success() {
        return None;
    }

    String::from_utf8_lossy(&output.stdout)
        .lines()
        .map(str::trim)
        .find(|value| !value.is_empty())
        .map(str::to_string)
}

/// Per-source scan counts for the maintenance scan summary. Bundled so
/// `source_report_json` stays under clippy's argument-count limit.
#[derive(Default)]
struct SourceScanCounts {
    found: u64,
    added: u64,
    updated: u64,
    missing_purged: u64,
    missing_kept: u64,
}

fn source_report_json(
    source: &MediaSource,
    status: &str,
    counts: SourceScanCounts,
    errors: &[String],
) -> serde_json::Value {
    serde_json::json!({
        "source_id": source.id,
        "name": source.name,
        "path": source.path,
        "enabled": source.enabled,
        "status": status,
        "found": counts.found,
        "added": counts.added,
        "updated": counts.updated,
        "missing_purged": counts.missing_purged,
        "missing_kept": counts.missing_kept,
        "errors": errors,
    })
}

/// What reconciling one source's rows against the disk found.
#[derive(Debug, Default, PartialEq)]
struct MissingFiles {
    /// Rows deleted: missing from disk and carrying no user data.
    purged: u64,
    /// Rows kept despite a missing file, because deleting them would
    /// destroy user data (see `purge_missing_files`).
    kept_ids: Vec<i64>,
}

/// Deletes this source's rows whose file no longer exists, but only when
/// the row carries no user data: unwatched, not a favorite, no playback
/// progress and not on any watchlist. A missing file on a row the user
/// watched, favorited, saved or resumed is kept — deleting it would
/// silently destroy that history — and its id is reported so the scan
/// result surfaces it instead of hiding it. Rows found by this scan are
/// never stat-checked: the walk just proved they exist.
fn purge_missing_files(
    db: &crate::db::Database,
    source_id: i64,
    found: &HashSet<String>,
) -> Result<MissingFiles, String> {
    let rows: Vec<(i64, String, bool, bool)> = {
        let mut stmt = db
            .conn
            .prepare(
                "SELECT id, file_path, watched, favorite FROM media_items
                 WHERE source_id = ?1 ORDER BY id",
            )
            .map_err(|error| error.to_string())?;
        let rows = stmt
            .query_map(rusqlite::params![source_id], |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, bool>(2)?,
                    row.get::<_, bool>(3)?,
                ))
            })
            .map_err(|error| error.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|error| error.to_string())?
    };
    let mut out = MissingFiles::default();
    for (id, file_path, watched, favorite) in rows {
        if found.contains(&file_path) || Path::new(&file_path).exists() {
            continue;
        }
        let has_user_data = watched
            || favorite
            || db
                .conn
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM playback_progress WHERE media_id = ?1)
                     OR EXISTS(SELECT 1 FROM watchlist WHERE media_id = ?1)",
                    rusqlite::params![id],
                    |row| row.get::<_, bool>(0),
                )
                .map_err(|error| error.to_string())?;
        if has_user_data {
            out.kept_ids.push(id);
            continue;
        }
        db.conn
            .execute(
                "DELETE FROM media_items WHERE id = ?1",
                rusqlite::params![id],
            )
            .map_err(|error| error.to_string())?;
        out.purged += 1;
    }
    Ok(out)
}

fn looks_like_media_directory(path: &Path) -> bool {
    let name = path
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    [
        "movie",
        "film",
        "cinema",
        "video",
        "tv",
        "television",
        "series",
        "show",
        "music",
        "audio",
        "media",
        "adult",
        "personal vids",
    ]
    .iter()
    .any(|keyword| name.contains(keyword))
}

fn discover_media_directories(roots: &[PathBuf]) -> Vec<PathBuf> {
    let mut found = BTreeSet::new();
    for root in roots {
        if !root.is_dir() {
            continue;
        }

        // Check if root itself is a media directory or contains media files directly
        let root_has_media_files = std::fs::read_dir(root)
            .ok()
            .into_iter()
            .flatten()
            .filter_map(Result::ok)
            .any(|entry| {
                entry
                    .path()
                    .extension()
                    .and_then(|value| value.to_str())
                    .and_then(detect_media_type)
                    .is_some()
            });

        if looks_like_media_directory(root) || root_has_media_files {
            found.insert(root.clone());
        }

        // Also check immediate subdirectories for media directories
        let Ok(entries) = std::fs::read_dir(root) else {
            continue;
        };
        for entry in entries.filter_map(Result::ok) {
            let path = entry.path();
            if path.is_dir() && looks_like_media_directory(&path) {
                found.insert(path);
            }
        }
    }
    found.into_iter().collect()
}

fn platform_discovery_roots() -> Vec<PathBuf> {
    let mut roots = BTreeSet::new();

    #[cfg(target_os = "windows")]
    for drive in b'C'..=b'Z' {
        let path = PathBuf::from(format!("{}:\\", drive as char));
        if path.is_dir() {
            roots.insert(path);
        }
    }

    #[cfg(not(target_os = "windows"))]
    roots.insert(PathBuf::from("/"));

    if let Some(path) = dirs::home_dir() {
        roots.insert(path);
    }
    if let Some(path) = dirs::video_dir() {
        roots.insert(path);
    }
    if let Some(path) = dirs::audio_dir() {
        roots.insert(path);
    }
    roots.into_iter().collect()
}

fn discover_and_add_sources(
    db: &crate::db::Database,
    roots: &[PathBuf],
) -> Result<(Vec<String>, usize), String> {
    let candidates = discover_media_directories(roots);
    let existing = db
        .get_sources_data()
        .map_err(|error| error.to_string())?
        .into_iter()
        .map(|source| source.path.to_ascii_lowercase())
        .collect::<HashSet<_>>();
    let mut paths = Vec::new();
    let mut added = 0;

    for path in candidates {
        let value = path.to_string_lossy().to_string();
        paths.push(value.clone());
        if existing.contains(&value.to_ascii_lowercase()) {
            continue;
        }

        let name = path
            .file_name()
            .and_then(|value| value.to_str())
            .unwrap_or("Discovered Media")
            .to_string();
        db.add_source_data(&MediaSource {
            id: None,
            path: value,
            source_type: "folder".into(),
            name,
            enabled: true,
            last_scanned: None,
            item_count: 0,
        })
        .map_err(|error| error.to_string())?;
        added += 1;
    }

    Ok((paths, added))
}

#[tauri::command]
pub async fn discover_media_sources(
    state: State<'_, AppState>,
) -> Result<serde_json::Value, String> {
    let roots = platform_discovery_roots();
    let db = state.db.lock().map_err(|error| error.to_string())?;
    let (paths, added) = discover_and_add_sources(&db, &roots)?;
    Ok(serde_json::json!({
        "type": "source_discovery",
        "status": "success",
        "roots_checked": roots.len(),
        "discovered": paths.len(),
        "added": added,
        "existing": paths.len().saturating_sub(added),
        "paths": paths,
    }))
}

fn scan_directory(
    state: &State<AppState>,
    source: &MediaSource,
) -> Result<ScanDirectoryReport, String> {
    let options = {
        let db = state.db.lock().map_err(|error| error.to_string())?;
        ScanOptions::read(&db)
    };
    let path = normalize_source_path(&source.path);
    let collection = collect_media_files(&path)?;
    SCAN_TOTAL.store(collection.files.len() as u64, Ordering::Relaxed);
    let now = chrono::Utc::now().to_rfc3339();
    let mut report = ScanDirectoryReport {
        found: collection.files.len() as u64,
        errors: collection.errors,
        ..Default::default()
    };

    // F5: files are written in chunks of SCAN_TX_CHUNK inside one
    // `BEGIN IMMEDIATE` / `COMMIT` transaction per chunk, with the DB lock
    // held for the chunk only, so the UI still interleaves between chunks.
    // Per-file autocommit (3–4 statements per file, each its own
    // transaction) was the chatter; batching also makes the scan far
    // cheaper on slow or networked DB locations.
    let mut index = 0usize;
    for chunk in collection.files.chunks(SCAN_TX_CHUNK) {
        if CANCEL_FLAG.load(Ordering::Relaxed) {
            break;
        }
        let db = state.db.lock().map_err(|error| error.to_string())?;
        db.conn
            .execute_batch("BEGIN IMMEDIATE")
            .map_err(|error| error.to_string())?;
        let chunk_result = (|| -> Result<(), String> {
            for (file_path, media_type, file_size) in chunk {
                if CANCEL_FLAG.load(Ordering::Relaxed) {
                    break;
                }
                SCAN_CURRENT.store(index as u64 + 1, Ordering::Relaxed);
                index += 1;

                let sidecar = sidecar_poster_path_for_video(Path::new(file_path))
                    .map(|path| path.to_string_lossy().to_string());
                let existing = db
                    .conn
                    .query_row(
                        "SELECT title, poster_path,
                                COALESCE(verified, 0) = 1
                                OR trim(COALESCE(overview, '')) <> ''
                                OR trim(COALESCE(tmdb_id, '')) <> ''
                                OR trim(COALESCE(imdb_id, '')) <> ''
                         FROM media_items WHERE file_path = ?1",
                        rusqlite::params![file_path],
                        |row| {
                            Ok(ExistingRow {
                                title: row.get(0)?,
                                poster_path: row.get(1)?,
                                curated: row.get(2)?,
                            })
                        },
                    )
                    .optional()
                    .map_err(|error| error.to_string())?;
                let poster_path = if existing
                    .as_ref()
                    .and_then(|row| row.poster_path.as_deref())
                    .map(str::trim)
                    .filter(|value| !value.is_empty())
                    .is_some()
                {
                    None
                } else {
                    sidecar
                };
                let retry_metadata = existing
                    .as_ref()
                    .is_some_and(|row| needs_metadata_retry(row, poster_path.is_some()));

                let mut item = MediaItem {
                    id: None,
                    title: title_from_filename(Path::new(file_path)),
                    file_path: file_path.clone(),
                    media_type: scanned_media_type(source, file_path, media_type),
                    year: None,
                    rating: None,
                    overview: None,
                    poster_path,
                    backdrop_path: None,
                    genre: None,
                    duration: None,
                    file_size: Some(*file_size as i64),
                    resolution: None,
                    codec: None,
                    verified: false,
                    watched: false,
                    favorite: false,
                    date_added: now.clone(),
                    last_played: None,
                    tmdb_id: None,
                    imdb_id: None,
                    source_id: source.id,
                };
                if options.smart_match {
                    let (title, media_type, year) =
                        scanned_identity(Path::new(file_path), &item.media_type);
                    item.title = title;
                    item.media_type = media_type;
                    item.year = year;
                }
                if let Some(row) = existing
                    .as_ref()
                    .filter(|row| row.curated && !row.title.trim().is_empty())
                {
                    item.title = row.title.clone();
                }

                // F5: the upsert returns the row id directly
                // (`last_insert_rowid` on insert), so no re-SELECT is needed.
                let row_id = match db.upsert_scanned_media_item_data(&item) {
                    Ok((true, id)) => {
                        report.added += 1;
                        report.added_ids.extend(id);
                        id
                    }
                    Ok((false, id)) => {
                        report.updated += 1;
                        if retry_metadata {
                            report.retry_ids.extend(id);
                        }
                        id
                    }
                    Err(error) => {
                        report
                            .errors
                            .push(format!("library upsert failed for {file_path}: {error}"));
                        None
                    }
                };
                if let (true, Some(id)) = (options.nfo_import, row_id) {
                    match crate::nfo::import_for_item(&db, id, Path::new(file_path)) {
                        Ok(applied) if applied.nfo_found => report.nfo_applied += 1,
                        Ok(_) => {}
                        Err(error) => report
                            .errors
                            .push(format!("nfo import for {file_path}: {error}")),
                    }
                }
            }
            Ok(())
        })();
        match chunk_result {
            Ok(()) => {
                db.conn
                    .execute_batch("COMMIT")
                    .map_err(|error| error.to_string())?;
            }
            Err(error) => {
                let _ = db.conn.execute_batch("ROLLBACK");
                return Err(error);
            }
        }
    }

    // Reconcile this source's rows against the disk: files deleted or moved
    // since the last scan otherwise keep appearing on the shelves. Skipped
    // when the scan was cancelled, because the found set is then partial
    // and rows not yet visited would look missing.
    if !CANCEL_FLAG.load(Ordering::Relaxed) {
        if let Some(source_id) = source.id {
            let db = state.db.lock().map_err(|error| error.to_string())?;
            let found: HashSet<String> = collection
                .files
                .iter()
                .map(|(file_path, _, _)| file_path.clone())
                .collect();
            match purge_missing_files(&db, source_id, &found) {
                Ok(missing) => {
                    report.missing_purged = missing.purged;
                    report.missing_kept = missing.kept_ids.len() as u64;
                    report.missing_kept_ids = missing.kept_ids;
                }
                Err(error) => report.errors.push(format!(
                    "missing-file reconciliation failed for {}: {error}",
                    source.name
                )),
            }
        }
    }

    let result = {
        let db = state.db.lock().map_err(|error| error.to_string())?;
        db.conn.execute(
            "UPDATE media_sources SET last_scanned = ?1, item_count = ?2 WHERE id = ?3",
            rusqlite::params![now, report.found as i64, source.id],
        )
    };
    if let Err(error) = result {
        report
            .errors
            .push(format!("source status update failed: {error}"));
    }

    Ok(report)
}

/// Records the scan in the activity log and hands new items to post_scan.
fn finish_scan(
    state: &State<AppState>,
    report: &ScanDirectoryReport,
    status: &str,
) -> serde_json::Value {
    let follow_up = if CANCEL_FLAG.load(Ordering::Relaxed) {
        "cancelled"
    } else {
        "scheduled"
    };
    if let Ok(db) = state.db.lock() {
        crate::user_data::emit(
            &db,
            "scan.finished",
            &format!(
                "Library scan: {} new, {} updated",
                report.added, report.updated
            ),
            serde_json::json!({
                "status": status,
                "found": report.found,
                "added": report.added,
                "updated": report.updated,
                "nfoApplied": report.nfo_applied,
                "errors": report.errors.len(),
            }),
        );
    }
    if follow_up == "scheduled" {
        crate::post_scan::schedule(report.added_ids.clone(), report.retry_ids.clone());
    }
    serde_json::json!({
        "new_items": report.added_ids.len(),
        "retry_items": report.retry_ids.len(),
        "follow_up": follow_up
    })
}

#[tauri::command]
pub async fn scan_sources(state: State<'_, AppState>) -> Result<serde_json::Value, String> {
    if SCANNING.swap(true, Ordering::Relaxed) {
        return Err("Scan already in progress".into());
    }

    let _guard = ScanGuard;
    CANCEL_FLAG.store(false, Ordering::Relaxed);
    SCAN_CURRENT.store(0, Ordering::Relaxed);
    SCAN_TOTAL.store(0, Ordering::Relaxed);

    let sources = {
        let db = state.db.lock().map_err(|error| error.to_string())?;
        db.get_sources_data().map_err(|error| error.to_string())?
    };
    let enabled = sources.iter().filter(|source| source.enabled).count() as u64;
    let mut totals = ScanDirectoryReport::default();
    let mut scanned = 0u64;
    let mut failed = 0u64;
    let mut skipped = 0u64;
    let mut reports = Vec::new();

    for source in &sources {
        if CANCEL_FLAG.load(Ordering::Relaxed) {
            break;
        }
        if !source.enabled {
            skipped += 1;
            reports.push(source_report_json(
                source,
                "disabled",
                SourceScanCounts::default(),
                &[],
            ));
            continue;
        }
        if crate::edition::source_type_blocked(&source.source_type) {
            skipped += 1;
            reports.push(source_report_json(
                source,
                "store_edition_excluded",
                SourceScanCounts::default(),
                &[],
            ));
            continue;
        }

        match scan_directory(&state, source) {
            Ok(report) => {
                scanned += 1;
                totals.found += report.found;
                totals.added += report.added;
                totals.updated += report.updated;
                totals.nfo_applied += report.nfo_applied;
                totals.added_ids.extend(report.added_ids.iter().copied());
                totals.retry_ids.extend(report.retry_ids.iter().copied());
                totals.missing_purged += report.missing_purged;
                totals.missing_kept += report.missing_kept;
                totals
                    .missing_kept_ids
                    .extend(report.missing_kept_ids.iter().copied());
                totals.errors.extend(
                    report
                        .errors
                        .iter()
                        .map(|error| format!("{}: {error}", source.name)),
                );
                reports.push(source_report_json(
                    source,
                    if report.errors.is_empty() {
                        "success"
                    } else {
                        "partial"
                    },
                    SourceScanCounts {
                        found: report.found,
                        added: report.added,
                        updated: report.updated,
                        missing_purged: report.missing_purged,
                        missing_kept: report.missing_kept,
                    },
                    &report.errors,
                ));
            }
            Err(error) => {
                failed += 1;
                totals.errors.push(format!("{}: {error}", source.name));
                reports.push(source_report_json(
                    source,
                    "failed",
                    SourceScanCounts::default(),
                    &[error],
                ));
            }
        }
    }

    let status = if failed == 0 && totals.errors.is_empty() {
        "success"
    } else if scanned > 0 {
        "partial"
    } else {
        "failed"
    };

    let post_scan = finish_scan(&state, &totals, status);
    Ok(serde_json::json!({
        "status": status,
        "total_found": totals.found,
        "total_added": totals.added,
        "total_updated": totals.updated,
        "total_missing_purged": totals.missing_purged,
        "total_missing_kept": totals.missing_kept,
        "missing_kept_ids": totals.missing_kept_ids,
        "nfo_applied": totals.nfo_applied,
        "post_scan": post_scan,
        "sources_total": sources.len(),
        "sources_enabled": enabled,
        "sources_scanned": scanned,
        "sources_failed": failed,
        "sources_skipped_disabled": skipped,
        "errors": totals.errors,
        "source_reports": reports,
    }))
}

#[tauri::command]
pub async fn scan_single_source(
    state: State<'_, AppState>,
    source_id: i64,
) -> Result<serde_json::Value, String> {
    if SCANNING.swap(true, Ordering::Relaxed) {
        return Err("Scan already in progress".into());
    }

    let _guard = ScanGuard;
    CANCEL_FLAG.store(false, Ordering::Relaxed);
    SCAN_CURRENT.store(0, Ordering::Relaxed);

    let source = {
        let db = state.db.lock().map_err(|error| error.to_string())?;
        db.get_sources_data()
            .map_err(|error| error.to_string())?
            .into_iter()
            .find(|source| source.id == Some(source_id))
            .ok_or("Source not found")?
    };
    if !source.enabled {
        return Err("Source is disabled".into());
    }

    let report = scan_directory(&state, &source)?;
    let status = if report.errors.is_empty() {
        "success"
    } else {
        "partial"
    };
    let post_scan = finish_scan(&state, &report, status);
    Ok(serde_json::json!({
        "status": status,
        "total_found": report.found,
        "total_added": report.added,
        "total_updated": report.updated,
        "missing_purged": report.missing_purged,
        "missing_kept": report.missing_kept,
        "missing_kept_ids": report.missing_kept_ids,
        "nfo_applied": report.nfo_applied,
        "post_scan": post_scan,
        "errors": report.errors,
    }))
}

#[tauri::command]
pub fn get_scan_progress() -> serde_json::Value {
    serde_json::json!({
        "scanning": SCANNING.load(Ordering::Relaxed),
        "total": SCAN_TOTAL.load(Ordering::Relaxed),
        "current": SCAN_CURRENT.load(Ordering::Relaxed),
    })
}

#[tauri::command]
pub fn cancel_scan() -> Result<(), String> {
    CANCEL_FLAG.store(true, Ordering::Relaxed);
    Ok(())
}

/// Outcome of one ffprobe probe in `apply_embedded_titles` (F4).
enum ProbeOutcome {
    /// File no longer on disk.
    Missing,
    /// No embedded title, or it matches the stored title.
    Unchanged,
    /// A new non-empty title to write.
    Changed(i64, String),
}

#[tauri::command]
pub async fn apply_embedded_titles(
    state: State<'_, AppState>,
) -> Result<serde_json::Value, String> {
    let rows: Vec<(i64, String, String)> = {
        let db = state.db.lock().map_err(|error| error.to_string())?;
        let mut statement = db
            .conn
            .prepare("SELECT id, file_path, title FROM media_items ORDER BY id")
            .map_err(|error| error.to_string())?;
        let rows = statement
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
            .map_err(|error| error.to_string())?;
        rows.filter_map(Result::ok).collect()
    };
    let checked = rows.len() as u64;

    // F4: ffprobe is a blocking subprocess per file — probe concurrently
    // (bounded), one `spawn_blocking` task per row; the DB writes below
    // stay sequential in a single transaction. Semantics unchanged: only
    // rows with a non-empty embedded title different from the stored title
    // are updated. (The optional extra — skipping rows whose title already
    // differs from the raw filename — changes semantics and needs a user
    // decision, so it is deliberately not done here.)
    let semaphore = std::sync::Arc::new(tokio::sync::Semaphore::new(
        crate::enrichment::ENRICHMENT_CONCURRENCY,
    ));
    let mut tasks = tokio::task::JoinSet::new();
    for (id, file_path, current_title) in rows {
        let semaphore = semaphore.clone();
        tasks.spawn(async move {
            let _permit = semaphore
                .acquire_owned()
                .await
                .map_err(|error| error.to_string())?;
            let outcome = tokio::task::spawn_blocking(move || {
                if !Path::new(&file_path).exists() {
                    return ProbeOutcome::Missing;
                }
                match extract_embedded_title(&file_path) {
                    Some(title)
                        if !title.trim().is_empty()
                            && !title.eq_ignore_ascii_case(&current_title) =>
                    {
                        ProbeOutcome::Changed(id, title)
                    }
                    _ => ProbeOutcome::Unchanged,
                }
            })
            .await
            .map_err(|error| error.to_string())?;
            Ok::<_, String>(outcome)
        });
    }
    let mut updated = 0u64;
    let mut missing_files = 0u64;
    let mut changed: Vec<(i64, String)> = Vec::new();
    while let Some(joined) = tasks.join_next().await {
        match joined {
            Ok(Ok(outcome)) => match outcome {
                ProbeOutcome::Missing => missing_files += 1,
                ProbeOutcome::Changed(id, title) => changed.push((id, title)),
                ProbeOutcome::Unchanged => {}
            },
            Ok(Err(error)) => return Err(error),
            Err(error) => return Err(format!("embedded title task failed: {error}")),
        }
    }

    if !changed.is_empty() {
        let db = state.db.lock().map_err(|error| error.to_string())?;
        db.conn
            .execute_batch("BEGIN IMMEDIATE")
            .map_err(|error| error.to_string())?;
        let write_result = (|| -> Result<(), rusqlite::Error> {
            let mut stmt = db
                .conn
                .prepare("UPDATE media_items SET title = ?1 WHERE id = ?2")?;
            for (id, title) in &changed {
                stmt.execute(rusqlite::params![title, id])?;
            }
            Ok(())
        })();
        match write_result {
            Ok(()) => {
                db.conn
                    .execute_batch("COMMIT")
                    .map_err(|error| error.to_string())?;
                updated = changed.len() as u64;
            }
            Err(error) => {
                let _ = db.conn.execute_batch("ROLLBACK");
                return Err(error.to_string());
            }
        }
    }

    Ok(serde_json::json!({
        "checked": checked,
        "updated": updated,
        "missing_files": missing_files,
    }))
}

#[cfg(test)]
mod tests {
    use super::{
        collect_media_files, discover_and_add_sources, needs_metadata_retry, purge_missing_files,
        scanned_identity, scanned_media_type, should_index_path, title_from_filename, ExistingRow,
    };
    use crate::db::{Database, MediaSource};
    use std::path::{Path, PathBuf};

    #[test]
    fn media_filter_excludes_artwork() {
        assert!(should_index_path(Path::new("movie.mkv")));
        assert!(!should_index_path(Path::new("poster.jpg")));
    }

    #[test]
    fn smart_match_off_keeps_the_raw_file_name_title() {
        let path = Path::new("/tv/Breaking.Bad.S01E02.720p_WEB-DL.mkv");
        assert_eq!(title_from_filename(path), "Breaking Bad S01E02 720p WEB-DL");
        assert_eq!(
            scanned_identity(path, "movie"),
            (
                "Breaking Bad - S01E02".to_string(),
                "episode".to_string(),
                None
            )
        );
        assert_eq!(
            scanned_identity(Path::new("/m/Heat.1995.1080p.BluRay.x264-GRP.mkv"), "movie"),
            ("Heat".to_string(), "movie".to_string(), Some(1995))
        );
        // Adult rows keep their type even with an episode-like marker.
        assert_eq!(
            scanned_identity(Path::new("/x/Scene.S01E01.mkv"), "adult").1,
            "adult"
        );
    }

    #[test]
    fn rescans_retry_rows_that_never_got_metadata() {
        let row = |poster: Option<&str>, curated: bool| ExistingRow {
            title: "Heat".to_string(),
            poster_path: poster.map(str::to_string),
            curated,
        };
        // A lookup that never ran (or failed) leaves no poster and no match.
        assert!(needs_metadata_retry(&row(None, false), false));
        assert!(needs_metadata_retry(&row(Some("  "), true), false));
        // Matched but the poster never saved: try again for the artwork.
        assert!(needs_metadata_retry(&row(None, true), false));
        // A local sidecar poster with no provider match still needs the lookup.
        assert!(needs_metadata_retry(&row(None, false), true));
        // Fully saved rows are left alone, so rescans stay cheap.
        assert!(!needs_metadata_retry(
            &row(Some(r"C:\art\1\poster.jpg"), true),
            false
        ));
        assert!(!needs_metadata_retry(&row(None, true), true));
    }

    #[test]
    fn missing_drive_reports_clear_error() {
        let error = collect_media_files(Path::new("/path/that/does/not/exist")).unwrap_err();
        assert!(error.contains("offline") || error.contains("does not exist"));
    }

    #[test]
    fn adult_sources_and_paths_are_labeled_at_ingestion() {
        let source = MediaSource {
            id: Some(1),
            name: "Adult Library".to_string(),
            path: r"D:\\Media\\Adult".to_string(),
            source_type: "local".to_string(),
            enabled: true,
            last_scanned: None,
            item_count: 0,
        };
        assert_eq!(
            scanned_media_type(&source, r"D:\\Media\\Adult\\scene.mkv", "movie"),
            "adult"
        );

        let standard = MediaSource {
            id: Some(2),
            name: "Movies".to_string(),
            path: r"D:\\Movies".to_string(),
            source_type: "local".to_string(),
            enabled: true,
            last_scanned: None,
            item_count: 0,
        };
        assert_eq!(
            scanned_media_type(&standard, r"D:\\Movies\\Feature.mkv", "movie"),
            "movie"
        );
    }

    #[test]
    fn discovery_adds_real_database_sources_from_media_directories() {
        let root =
            std::env::temp_dir().join(format!("cinavault-source-discovery-{}", std::process::id()));
        let movies = root.join("Movies");
        std::fs::create_dir_all(&movies).expect("create test media directory");
        std::fs::write(movies.join("Feature.mkv"), b"test media").expect("create test media file");

        let database = Database::new(":memory:").expect("create in-memory database");
        let (paths, added) = discover_and_add_sources(&database, &[PathBuf::from(&root)])
            .expect("discover media sources");
        let sources = database
            .get_sources_data()
            .expect("read discovered sources");

        assert_eq!(added, 1);
        assert_eq!(paths, vec![movies.to_string_lossy().to_string()]);
        assert_eq!(sources.len(), 1);
        assert_eq!(sources[0].path, movies.to_string_lossy());

        std::fs::remove_dir_all(root).ok();
    }
    #[test]
    fn rescan_purges_only_missing_rows_without_user_data() {
        let root = std::env::temp_dir().join(format!("cinavault-missing-{}", std::process::id()));
        std::fs::create_dir_all(&root).expect("create test media directory");
        let kept_path = root.join("Kept.mkv");
        std::fs::write(&kept_path, b"test media").expect("create test media file");

        let database = Database::new(":memory:").expect("create in-memory database");
        crate::user_data::ensure_tables(&database).expect("create user tables");
        database
            .conn
            .execute(
                "INSERT INTO media_sources (id, path, source_type, name) VALUES (1, ?1, 'folder', 'Movies'), (2, ?2, 'folder', 'Other')",
                rusqlite::params![root.to_string_lossy(), "/nonexistent-root"],
            )
            .expect("insert test sources");
        let insert = |title: &str, file_path: &str, watched: bool, source_id: i64| -> i64 {
            database
                .conn
                .execute(
                    "INSERT INTO media_items (title, file_path, media_type, watched, date_added, source_id) VALUES (?1, ?2, 'movie', ?3, '2026-01-01T00:00:00Z', ?4)",
                    rusqlite::params![title, file_path, watched, source_id],
                )
                .expect("insert test row");
            database.conn.last_insert_rowid()
        };
        let present = insert("Kept", &kept_path.to_string_lossy(), false, 1);
        let gone = insert("Gone", "/nonexistent/Gone.mkv", false, 1);
        let watched = insert("Watched", "/nonexistent/Watched.mkv", true, 1);
        let in_progress = insert("In Progress", "/nonexistent/Progress.mkv", false, 1);
        let saved = insert("Saved", "/nonexistent/Saved.mkv", false, 1);
        // A missing row on another source is not this scan's business.
        let other_source = insert("Other", "/nonexistent/Other.mkv", false, 2);
        crate::user_data::save_progress(&database, 1, in_progress, 60.0, 600.0)
            .expect("save progress");
        crate::user_data::toggle_watchlist(&database, 1, saved).expect("save watchlist");

        let mut found = std::collections::HashSet::new();
        found.insert(kept_path.to_string_lossy().to_string());
        let missing = purge_missing_files(&database, 1, &found).expect("reconcile");
        assert_eq!(missing.purged, 1);
        assert_eq!(missing.kept_ids, vec![watched, in_progress, saved]);

        let remaining: Vec<i64> = {
            let mut stmt = database
                .conn
                .prepare("SELECT id FROM media_items ORDER BY id")
                .expect("prepare remaining query");
            let rows = stmt
                .query_map([], |row| row.get::<_, i64>(0))
                .expect("query remaining");
            rows.collect::<Result<Vec<_>, _>>()
                .expect("collect remaining")
        };
        assert!(
            !remaining.contains(&gone),
            "untouched missing row must be gone"
        );
        assert_eq!(
            remaining,
            vec![present, watched, in_progress, saved, other_source]
        );

        std::fs::remove_dir_all(root).ok();
    }
}
