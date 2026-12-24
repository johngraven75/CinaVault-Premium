// CinaVault Premium — shared Tauri v2 backend for desktop and Android
// Build identity is sourced from build-version.json through build_identity.

mod adult_attempts;
mod adult_site_provider;
mod agent_avatar;
mod ai;
mod ai_agent;
mod ai_automation;
// Typed, UI-safe error + path confinement for new commands; adopted incrementally.
#[allow(dead_code)]
mod app_error;
mod atomic_file;
mod build_identity;
mod casting;
mod chapters;
mod cloud_oauth;
mod cloud_storage;
mod db;
mod downloads;
mod duplicates;
mod edition;
mod embedded_server;
mod feature_flags;
mod enrichment {
    include!(concat!(env!("OUT_DIR"), "/enrichment_atomic.rs"));
}
mod enrichment_jobs;
mod iptv;
mod jellyfin;
mod library_artifacts;
mod library_count;
mod library_item_actions;
mod library_metadata_policy;
mod library_unify;
mod local_ai;
mod media_tools;
mod media_vision;
mod skip_detection;
// Legacy module compiled without its #[tauri::command] attributes (see build.rs);
// the newer guarded wrappers own the commands, so most of it is unreachable by design.
#[allow(dead_code)]
mod metadata {
    include!(concat!(env!("OUT_DIR"), "/metadata_without_commands.rs"));
}
mod metadata_bridge;
mod metadata_enrichment_runtime;
// Legacy module compiled without its #[tauri::command] attributes (see build.rs);
// the newer guarded wrappers own the commands, so most of it is unreachable by design.
#[allow(dead_code)]
mod metadata_ext {
    include!(concat!(
        env!("OUT_DIR"),
        "/metadata_ext_without_repaired_commands.rs"
    ));
}
// Legacy module compiled without its #[tauri::command] attributes (see build.rs);
// the newer guarded wrappers own the commands, so most of it is unreachable by design.
#[allow(dead_code)]
mod metadata_guard {
    include!(concat!(
        env!("OUT_DIR"),
        "/metadata_guard_without_commands.rs"
    ));
}
mod api_keys_server;
mod content_rating;
mod discovery;
mod gpu_startup;
mod metadata_keyless;
#[cfg(test)]
mod metadata_posting_tests;
mod metadata_provider_config;
mod nas_devices;
mod parental;
mod pgma_bridge;
mod player;
mod player_stream;
mod plugin_configs;
mod plugins;
mod remote_agent;
mod remote_connectivity;
mod scanner;
mod secure_credentials;
mod server_access;
mod server_cache;
pub mod server_lifecycle;
mod shared_contracts;
mod source_health;
mod task_progress;
mod throttle;
mod transcode;
mod user_data;
// library switches
mod collections;
mod media_extras;
mod nfo;
mod post_scan;
mod poster_sync;
mod subtitles;
mod title_clean;
mod vault;
mod vault_commands;
mod vpn;
mod vpn_profile_store;

use base64::Engine;
use db::Database;
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{AppHandle, Manager};

pub struct AppState {
    pub db: Mutex<Database>,
    pub app_data_dir: PathBuf,
    pub vault: Mutex<vault::VaultSession>,
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    env_logger::init();
    // GPU acceleration switch: the webview reads its arguments when created.
    gpu_startup::apply();

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_os::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .setup(|app| {
            let app_dir = app.path().app_data_dir().expect("Failed to get app data dir");
            std::fs::create_dir_all(&app_dir).ok();
            std::fs::create_dir_all(app_dir.join("artwork")).ok();

            let plugin_dirs = ["jellyfin", "emby", "plex", "native"];
            for dir in &plugin_dirs {
                std::fs::create_dir_all(app_dir.join("plugins").join(dir)).ok();
            }

            // App Vault (passphrase-first): if a vault is configured, or
            // this is a true first run (no vault, no library), start locked
            // with an empty in-memory database and let the frontend vault
            // gate drive setup/unlock. A legacy plaintext library keeps
            // opening normally until an explicit migration, so existing
            // users are never locked out by this change.
            let vault_configured = vault::is_configured(&app_dir);
            let legacy_plaintext = !vault_configured && app_dir.join("cinavault.db").is_file();
            let vault_locked = vault_configured || !legacy_plaintext;
            let (db_path, database) = if vault_locked {
                let session_path = vault::session_db_path(&app_dir);
                let _ = server_lifecycle::configure(session_path.clone());
                (
                    session_path,
                    Database::new(":memory:")
                        .expect("Failed to initialize locked placeholder database"),
                )
            } else {
                let db_path = app_dir.join("cinavault.db");
                let database = Database::new(db_path.to_str().unwrap())
                    .expect("Failed to initialize database");
                server_lifecycle::configure(db_path.clone())
                    .expect("Failed to configure native server database");
                (db_path, database)
            };
            let _ = db_path;

            // Recover the persistent Hugging Face credential on every launch if the DB
            // copy is missing. This keeps upgrades/reinstalls stable without embedding a
            // secret in the application binary or repository.
            let db_hf_token = database
                .get_setting_data("hf_token")
                .ok()
                .flatten()
                .filter(|token| !token.trim().is_empty());
            if db_hf_token.is_none() {
                let fallback_hf_token = std::env::var("CINAVAULT_HF_TOKEN")
                    .ok()
                    .or_else(|| std::env::var("HF_TOKEN").ok())
                    .filter(|token| !token.trim().is_empty())
                    .or_else(|| {
                        let token_path = dirs::home_dir()?
                            .join(".cache")
                            .join("huggingface")
                            .join("token");
                        let token = std::fs::read_to_string(token_path).ok()?;
                        let token = token.trim();
                        if token.starts_with("hf_") && token.len() > 20 {
                            Some(token.to_string())
                        } else {
                            None
                        }
                    });
                if let Some(token) = fallback_hf_token {
                    if let Err(error) = database.set_setting_data("hf_token", &token) {
                        log::warn!("Unable to restore persistent Hugging Face token: {error}");
                    } else {
                        log::info!("Persistent Hugging Face token restored at startup");
                    }
                }
            }

            // Provision all native adult provider manifests and config files on every launch.
            // This installs runtime entries without embedding API keys or pretending that
            // optional external credentials or local scraper services are available.
            // The Store edition never provisions adult providers.
            if !edition::STORE_SAFE {
                match plugin_configs::ensure_adult_provider_configs() {
                    Ok(status) => {
                        log::info!("Adult provider configs provisioned at startup: {status:?}")
                    }
                    Err(error) => log::warn!("Adult provider startup provisioning failed: {error}"),
                }
            }

            // Initialize the full metadata-provider catalog on every launch. Existing
            // database credentials are retained, supported environment credentials are
            // imported once, and a provider-by-provider readiness report is persisted.
            match metadata_ext::initialize_metadata_providers(&database) {
                Ok(status) => log::info!("Metadata providers initialized at startup: {status}"),
                Err(error) => log::warn!("Metadata provider startup initialization failed: {error}"),
            }

            let resource_dir = app.path().resource_dir().unwrap_or_else(|_| app_dir.clone());
            remote_connectivity::configure(
                resource_dir
                    .join("tools")
                    .join("cloudflared")
                    .join("cloudflared.exe"),
            );

            // Permanent media tools are a startup dependency. Verify and automatically
            // repair yt-dlp/FFmpeg/FFprobe/MediaInfo/MKVToolNix in the background, so a
            // slow winget install or a stuck tool can never keep the window from opening.
            std::thread::spawn(|| match media_tools::ensure_media_tools_blocking() {
                Ok(status) => {
                    if status.get("ready").and_then(|value| value.as_bool()).unwrap_or(false) {
                        log::info!("Permanent media tools are ready at launch");
                    } else {
                        log::warn!("Permanent media tools startup repair completed with missing tools: {status}");
                    }
                }
                Err(error) => log::warn!("Permanent media tools startup repair failed: {error}"),
            });

            if let Err(error) = user_data::ensure_tables(&database) {
                log::warn!("Profile and playback tables could not be prepared: {error}");
            }
            if let Err(error) = discovery::ensure_tables(&database) {
                log::warn!("Discovery cache table could not be prepared: {error}");
            }
            if let Err(error) = parental::ensure_tables(&database)
                .and_then(|_| api_keys_server::ensure_tables(&database))
                .and_then(|_| server_access::migrate_legacy_settings(&database))
            {
                log::warn!("Server and parental-control tables could not be prepared: {error}");
            }
            if let Err(error) = collections::ensure_tables(&database) {
                log::warn!("Collection tables could not be prepared: {error}");
            }
            if let Err(error) = metadata_ext::enable_default_adult_providers_once(&database) {
                log::warn!("Adult metadata providers could not be enabled: {error}");
            }

            app.manage(AppState {
                db: Mutex::new(database),
                app_data_dir: app_dir,
                vault: Mutex::new(vault::VaultSession::default()),
            });
            content_rating::spawn_startup_refresh(app.handle().clone());
            post_scan::configure(app.handle().clone());
            let startup_handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                let result = vpn::startup_auto_connect(startup_handle).await;
                if result.get("status").and_then(|value| value.as_str()) == Some("failed") {
                    log::warn!("WireGuard startup auto-connect failed safely: {result}");
                }
            });
            log::info!("{} initialized successfully", build_identity::current().display_name);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            db::get_all_settings,
            db::get_setting,
            db::set_setting,
            db::get_feature_settings,
            db::set_feature_setting,
            db::create_remote_access_user,
            db::authenticate_remote_password,
            db::authenticate_remote_access_key,
            db::rotate_remote_access_key,
            db::set_remote_access_user_enabled,
            db::list_remote_access_users,
            db::get_remote_access_security_status,
            db::get_media_items,
            db::get_media_item,
            get_poster_data_url,
            db::add_media_item,
            db::update_media_item,
            db::delete_media_item,
            library_item_actions::metadata_unmatch_item,
            library_item_actions::metadata_apply_match_item,
            library_item_actions::library_delete_item,
            db::purge_photo_items,
            db::search_media,
            db::get_recent_media,
            db::get_unverified_media,
            library_count::get_library_count,
            db::verify_media_item,
            db::get_sources,
            db::add_source,
            db::remove_source,
            scanner::scan_sources,
            scanner::scan_single_source,
            scanner::discover_media_sources,
            scanner::get_scan_progress,
            scanner::cancel_scan,
            scanner::apply_embedded_titles,
            source_health::validate_source_path,
            source_health::explore_source_path,
            duplicates::find_duplicates,
            duplicates::get_duplicate_groups,
            duplicates::remove_duplicate,
            duplicates::quarantine,
            library_unify::get_unified_library,
            iptv::add_xtream_profile,
            iptv::get_xtream_profiles,
            iptv::remove_xtream_profile,
            iptv::sync_xtream_streams,
            iptv::sync_epg,
            iptv::get_live_channels,
            iptv::play_channel,
            jellyfin::start_server,
            jellyfin::stop_server,
            jellyfin::get_server_status,
            jellyfin::get_server_info,
            jellyfin::import_libraries,
            jellyfin::check_emby_compat,
            jellyfin::open_admin_page,
            server_lifecycle::start_embedded_server,
            server_lifecycle::stop_embedded_server,
            server_lifecycle::get_embedded_server_status,
            server_lifecycle::get_embedded_server_health,
            remote_connectivity::start_remote_connectivity,
            remote_connectivity::stop_remote_connectivity,
            remote_connectivity::get_remote_connectivity_status,
            plugins::get_plugin_repos,
            plugins::add_plugin_repo,
            plugins::remove_plugin_repo,
            plugins::sync_plugin_catalog,
            plugins::get_plugin_catalog,
            plugins::install_plugin,
            plugins::uninstall_plugin,
            plugins::run_plugin,
            plugins::get_installed_plugins,
            plugin_configs::ensure_plugin_config_files,
            pgma_bridge::find_local_candidates,
            pgma_bridge::refresh_pgma_library,
            player::play_media,
            user_data::profiles_list,
            user_data::profile_active,
            user_data::profile_create,
            user_data::profile_update,
            user_data::profile_delete,
            user_data::profile_switch,
            user_data::playback_progress_save,
            user_data::playback_progress_get,
            user_data::playback_progress_clear,
            user_data::continue_watching_list,
            user_data::watchlist_toggle,
            user_data::watchlist_list,
            user_data::activity_log_list,
            user_data::activity_log_clear,
            user_data::activity_record,
            user_data::webhook_test,
            // discovery switches
            discovery::discovery_recommendations,
            discovery::discovery_similar,
            discovery::discovery_trending,
            discovery::discovery_new_releases,
            discovery::discovery_genres,
            discovery::discovery_genre_queue,
            // player switches
            player_stream::player_prepare,
            player_stream::player_transcode_status,
            player_stream::player_subtitles,
            // media server, profiles and parental controls switches
            api_keys_server::api_keys_list,
            api_keys_server::api_key_issue,
            api_keys_server::api_key_revoke,
            parental::parental_status,
            parental::parental_set_pin,
            parental::parental_unlock,
            parental::parental_lock,
            content_rating::parental_refresh_ratings,
            // library switches
            post_scan::post_scan_status,
            subtitles::subtitles_status,
            subtitles::subtitles_find,
            poster_sync::poster_sync_status,
            poster_sync::poster_sync_now,
            collections::collections_list,
            collections::collection_items,
            collections::collections_rebuild,
            media_extras::media_item_extras_get,
            player::get_available_players,
            player::set_default_player,
            casting::discover_casting_devices,
            casting::connect_casting_device,
            casting::disconnect_casting_device,
            casting::start_casting,
            casting::update_casting_playback,
            metadata_ext::fetch_metadata,
            metadata_ext::search_metadata,
            metadata_enrichment_runtime::check_media_item_metadata,
            metadata_ext::get_provider_status,
            metadata_ext::get_adult_provider_settings,
            metadata_ext::save_adult_provider_settings,
            metadata_ext::test_api_key,
            metadata_ext::set_api_key,
            metadata_ext::get_api_keys,
            metadata_ext::get_metadata_providers,
            chapters::generate_chapter_thumbs,
            chapters::get_chapter_thumbs,
            downloads::start_download,
            downloads::start_media_download,
            downloads::start_playlist_download,
            downloads::crawl_media_links,
            downloads::get_supported_media_types,
            downloads::get_download_progress,
            downloads::cancel_download,
            downloads::install_download_tools,
            downloads::check_download_tools,
            media_tools::get_media_tools_status,
            media_tools::ensure_media_tools,
            media_tools::inspect_with_mediainfo,
            media_tools::inspect_with_mkvtoolnix,
            vpn::vpn_connect,
            vpn::vpn_disconnect,
            vpn::vpn_status,
            vpn::vpn_import_profile,
            vpn::vpn_profiles,
            vpn::vpn_select_default,
            vpn::run_antivirus_scan,
            vpn::update_av_signatures,
            vpn::install_security_tools,
            vpn::vpn_install_wireguard,
            ai::ai_query,
            agent_avatar::agent_avatar_get,
            agent_avatar::agent_avatar_save,
            agent_avatar::agent_avatar_set_calibration,
            agent_avatar::agent_avatar_clear,
            ai_agent::agent_status,
            ai_agent::agent_set_api_key,
            ai_agent::agent_clear_api_key,
            ai_agent::agent_set_model,
            ai_agent::agent_reset,
            ai_agent::agent_chat,
            ai_agent::agent_run_action,
            ai::ai_inference,
            ai::set_hf_token,
            ai::ensure_hf_token,
            ai::get_ai_config,
            ai::set_ai_model,
            local_ai::local_ai_status,
            local_ai::local_ai_pull,
            local_ai::local_ai_pull_cancel,
            local_ai::local_ai_models,
            local_ai::local_ai_embed,
            skip_detection::detect_skip_segments,
            media_vision::media_vision_pending,
            media_vision::media_vision_save,
            media_vision::media_vision_get,
            media_vision::media_vision_forget,
            ai_automation::ai_library_manage,
            metadata_enrichment_runtime::run_library_enrichment,
            enrichment::gather_adult_metadata,
            convert_entire_library_to_adult,
            task_progress::get_metadata_task_progress,
            task_progress::stop_ai_agent,
            enrichment_jobs::get_enrichment_job_status,
            cloud_storage::cloud_auth_start,
            cloud_storage::cloud_disconnect,
            cloud_storage::cloud_sync,
            cloud_storage::cloud_browse,
            cloud_storage::cloud_list_files,
            cloud_storage::cloud_get_status,
            cloud_oauth::cloud_oauth_connect,
            cloud_oauth::cloud_oauth_set_client_id,
            nas_devices::synology_connect,
            nas_devices::synology_disconnect,
            nas_devices::synology_get_status,
            nas_devices::synology_add_library,
            nas_devices::wd_mycloud_connect,
            nas_devices::wd_mycloud_disconnect,
            nas_devices::wd_mycloud_get_status,
            nas_devices::wd_mycloud_add_library,
            nas_devices::list_nas_shares,
            nas_devices::browse_nas_path,
            build_identity::get_current_build_info,
            open_external_url,
            get_system_info,
            pick_folder,
            pick_file,
            vault_commands::vault_status,
            vault_commands::vault_setup,
            vault_commands::vault_unlock,
            vault_commands::vault_lock,
            vault_commands::vault_change_passphrase,
            vault_commands::vault_export_backup,
            vault_commands::vault_import_backup,
            vault_commands::vault_migrate,
        ])
        .build(tauri::generate_context!())
        .expect("error while building CinaVault Premium")
        .run(|app_handle, event| {
            // Seal the vault on the way out: a normal quit must persist the
            // session (settings, provider keys, library) into the sealed
            // store, or the next launch unlocks an empty vault.
            if let tauri::RunEvent::ExitRequested { .. } = event {
                vault_commands::seal_vault_on_exit(app_handle);
            }
        });
}

#[tauri::command]
fn open_external_url(url: String) -> Result<(), String> {
    open::that(url).map_err(|e| e.to_string())
}

#[tauri::command]
fn get_system_info() -> serde_json::Value {
    serde_json::json!({
        "os": std::env::consts::OS,
        "arch": std::env::consts::ARCH,
        "family": std::env::consts::FAMILY
    })
}

#[tauri::command]
async fn get_poster_data_url(app: AppHandle, path: String) -> Result<String, String> {
    // Async + spawn_blocking: this used to be a synchronous command, so
    // every poster read + base64 encode ran on the main thread, and the
    // first post-unlock render queued dozens of them behind the event
    // loop (Hypothesis 2 of the Beta 5 freeze diagnosis).
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        get_poster_data_url_blocking(&state, &path)
    })
    .await
    .map_err(|e| format!("Poster task failed: {e}"))?
}

fn get_poster_data_url_blocking(state: &AppState, path: &str) -> Result<String, String> {
    const MAX_POSTER_BYTES: u64 = 25 * 1024 * 1024;
    let requested = path.trim();
    if requested.is_empty() || requested.starts_with("http://") || requested.starts_with("https://")
    {
        return Err("A local poster path is required".to_string());
    }

    let authorized = {
        let db = state.db.lock().map_err(|error| error.to_string())?;
        db.conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM media_items WHERE poster_path = ?1 OR backdrop_path = ?1)",
                rusqlite::params![requested],
                |row| row.get::<_, i64>(0),
            )
            .map_err(|error| error.to_string())?
            == 1
    };
    if !authorized {
        return Err("Poster is not attached to a library item".to_string());
    }

    let candidate = std::path::Path::new(requested);
    if !candidate.is_file() {
        // The vault defers artwork restoration after unlock, so the
        // plaintext poster may still be sealed. Restore this one file on
        // demand (the background pass restores the rest). The restore
        // holds the vault session lock, so it cannot interleave with a
        // lock sealing the artwork again.
        restore_sealed_artwork_for(state, candidate);
    }
    let metadata =
        std::fs::metadata(candidate).map_err(|error| format!("Poster unavailable: {error}"))?;
    if !metadata.is_file() || metadata.len() == 0 || metadata.len() > MAX_POSTER_BYTES {
        return Err("Poster file is empty, oversized, or not a regular file".to_string());
    }
    let bytes = std::fs::read(candidate).map_err(|error| format!("Poster read failed: {error}"))?;
    let extension = candidate
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    let mime = match extension.as_str() {
        "png" => "image/png",
        "webp" => "image/webp",
        "gif" => "image/gif",
        _ => "image/jpeg",
    };
    Ok(format!(
        "data:{mime};base64,{}",
        base64::engine::general_purpose::STANDARD.encode(bytes)
    ))
}

/// Lazy single-file artwork restore for `get_poster_data_url`: when the
/// requested plaintext file is missing but its sealed vault copy exists
/// and the vault is unlocked, decrypt just that file. Best-effort — any
/// failure is logged and the caller falls through to its normal
/// "poster unavailable" error. The `.vault` sibling only exists if the
/// vault itself sealed the file, and `restore_artwork_file`
/// authenticates before writing anything, so a stray namesake file
/// cannot be turned into a poster.
fn restore_sealed_artwork_for(state: &AppState, plain_path: &std::path::Path) {
    let sealed_path =
        std::path::PathBuf::from(format!("{}{}", plain_path.display(), vault::SEALED_SUFFIX));
    if !sealed_path.is_file() {
        return;
    }
    let session = match state.vault.lock() {
        Ok(session) => session,
        Err(_) => return,
    };
    if !session.unlocked {
        return;
    }
    if let Some(key) = session.key.as_deref() {
        if let Err(error) = vault::restore_artwork_file(key, &sealed_path) {
            log::warn!(
                "Lazy artwork restore failed for {}: {error}",
                plain_path.display()
            );
        }
    }
}

#[tauri::command]
async fn convert_entire_library_to_adult(
    app: AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<serde_json::Value, String> {
    edition::ensure_adult_allowed()?;
    let labeling = {
        let mut db = state.db.lock().map_err(|error| error.to_string())?;
        db.mark_current_library_adult()
            .map_err(|error| error.to_string())?
    };

    // Issue 1: the conversion still needs the gather report inline for its
    // own response, so it runs the synchronous work function directly — but
    // never on top of a running background job.
    if crate::enrichment_jobs::active_job_running() {
        return Err(
            "An enrichment job is already running; wait for it to finish before converting the library."
                .to_string(),
        );
    }
    let enrichment = enrichment::gather_adult_metadata_work(app).await?;
    Ok(serde_json::json!({
        "type": "entire_library_adult_conversion",
        "status": "success",
        "inventory_items": labeling.inventory_items,
        "items_labeled_adult": labeling.items_labeled_adult,
        "items_already_adult": labeling.items_already_adult,
        "poster_references_preserved": true,
        "poster_files_deleted": 0,
        "future_imports_affected": false,
        "adult_enrichment": enrichment,
    }))
}

#[tauri::command]
fn pick_folder() -> Result<Option<String>, String> {
    Ok(None)
}

#[tauri::command]
fn pick_file() -> Result<Option<String>, String> {
    Ok(None)
}
