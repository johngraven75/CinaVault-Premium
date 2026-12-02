// Tauri commands for the app vault. These live in a separate file so the
// core cryptography in vault.rs stays free of Tauri types and testable
// without a frontend. The commands are registered in lib.rs.
//
// IMPORTANT: the live database connection is swapped, never duplicated.
// vault_unlock replaces the in-memory locked database with the session
// database; vault_lock checkpoints it, seals it, and replaces it with a
// fresh empty in-memory database. Library commands therefore see no real
// data while locked — they see empty tables, and the frontend gate blocks
// the library UI entirely.
//
// THREADING (Beta 5 freeze fix): every command that derives keys, seals
// or decrypts whole files, or talks to the OS keyring is `async` and runs
// its blocking body through `tauri::async_runtime::spawn_blocking`. In
// Tauri 2 a synchronous command executes on the main thread; the old
// synchronous vault_unlock decrypted the whole database and then every
// sealed artwork file before returning, so the window could not pump
// messages for the whole duration and Windows flagged the app
// "Not Responding". Unlock now returns as soon as the session database
// is live; provider initialisation and artwork restoration continue in
// a post-unlock background phase (see `start_post_unlock_phase`).

use crate::db::Database;
use crate::vault::{
    change_passphrase as core_change_passphrase, export_backup as core_export_backup,
    import_backup as core_import_backup, is_configured, lock_vault_files,
    migrate_vault as core_migrate, read_metadata, restore_artwork_file, sealed_artwork_files,
    setup_vault as core_setup, unlock_vault_files, vault_status as core_status, VaultStatus,
};
use std::path::PathBuf;
use tauri::{AppHandle, Manager, State};

use crate::AppState;

fn app_dir(state: &State<AppState>) -> PathBuf {
    state.app_data_dir.clone()
}

/// Run a blocking vault body on Tauri's blocking thread pool and await
/// its result. The closure receives the `AppHandle` so it can resolve
/// `AppState` locally (the state borrow never escapes the closure).
async fn await_blocking<T>(
    app: &AppHandle,
    work: impl FnOnce(&AppHandle) -> Result<T, String> + Send + 'static,
) -> Result<T, String>
where
    T: Send + 'static,
{
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || work(&handle))
        .await
        .map_err(|e| format!("Vault background task failed: {e}"))?
}

/// Post-unlock background phase: work that used to sit on the unlock
/// critical path (or did not run at all) and must not delay the unlock
/// response.
///
/// * Metadata-provider initialisation performs OS keyring round-trips
///   per stored key; a stalled Credential Manager could previously block
///   the unlock for seconds per key. It runs here instead, under the db
///   lock, exactly as the old inline call did.
/// * Artwork restoration decrypts the sealed posters a file at a time,
///   publishing progress through the shared metadata-task progress slot
///   and honouring the global stop flag between files. Each file is
///   restored while holding the vault session lock, so a restore can
///   never interleave with `lock_vault_files` sealing: the file is
///   either restored before the lock takes the mutex (and is then sealed
///   again by the lock) or the pass observes the locked session and
///   stops. Files still sealed when the pass ends are simply restored
///   later — by the next unlock's pass or lazily on first display.
fn start_post_unlock_phase(app: &AppHandle, include_provider_init: bool) {
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let state = handle.state::<AppState>();
        if include_provider_init {
            match state.db.lock() {
                Ok(db) => {
                    if let Err(e) = crate::metadata_ext::initialize_metadata_providers(&db) {
                        log::warn!(
                            "Vault unlock: metadata providers could not be initialised: {e}"
                        );
                    }
                }
                Err(e) => {
                    log::warn!("Vault unlock: database unavailable for provider init: {e}")
                }
            }
        }
        restore_artwork_in_background(&state);
    });
}

fn restore_artwork_in_background(state: &AppState) {
    let dir = state.app_data_dir.clone();
    let sealed = sealed_artwork_files(&dir);
    if sealed.is_empty() {
        return;
    }
    let total = sealed.len();
    let guard = crate::task_progress::MetadataTaskGuard::start(
        "vault_artwork_restore",
        "Restoring artwork",
        total,
        "Restoring sealed artwork in the background…",
    );
    let mut restored = 0usize;
    for sealed_path in &sealed {
        if crate::task_progress::stop_requested() {
            log::info!(
                "Artwork restore stopped by user: {restored} of {total} restored; \
                 the rest stay sealed and restore on demand"
            );
            break;
        }
        let outcome = {
            let session = match state.vault.lock() {
                Ok(session) => session,
                Err(_) => break,
            };
            if !session.unlocked {
                break;
            }
            match session.key.as_deref() {
                Some(key) => restore_artwork_file(key, sealed_path),
                None => break,
            }
        };
        match outcome {
            Ok(true) => {
                restored += 1;
                guard.update(restored, format!("Restoring artwork {restored} of {total}"));
            }
            Ok(false) => {}
            Err(e) => log::warn!("Artwork restore: {e}"),
        }
    }
    guard.finish(format!(
        "Artwork restore finished: {restored} of {total} files restored"
    ));
}

#[tauri::command]
pub fn vault_status(state: State<AppState>) -> Result<VaultStatus, String> {
    let session = state.vault.lock().map_err(|e| e.to_string())?;
    Ok(core_status(&app_dir(&state), &session))
}

#[tauri::command]
pub async fn vault_setup(
    app: AppHandle,
    passphrase: String,
    confirm: String,
) -> Result<VaultStatus, String> {
    let status = await_blocking(&app, move |handle| {
        let state = handle.state::<AppState>();
        let dir = app_dir(&state);
        let mut session = state.vault.lock().map_err(|e| e.to_string())?;
        core_setup(&dir, &mut session, &passphrase, &confirm)?;
        // Setup immediately unlocks the fresh vault into a session database,
        // so first-run setup does not end in a locked, empty app. On the next
        // launch the passphrase is required again.
        let session_path = unlock_vault_files(&dir, &mut session, &passphrase)?;
        drop(session);
        let mut db = state.db.lock().map_err(|e| e.to_string())?;
        *db = Database::new(session_path.to_str().unwrap())
            .map_err(|e| format!("Could not open session database: {e}"))?;
        let session = state.vault.lock().map_err(|e| e.to_string())?;
        Ok(core_status(&dir, &session))
    })
    .await?;
    start_post_unlock_phase(&app, false);
    Ok(status)
}

#[tauri::command]
pub async fn vault_unlock(app: AppHandle, passphrase: String) -> Result<VaultStatus, String> {
    let dir = {
        let state = app.state::<AppState>();
        app_dir(&state)
    };
    if !is_configured(&dir) {
        return Err("No vault is set up for this library".into());
    }
    let status = await_blocking(&app, move |handle| {
        let state = handle.state::<AppState>();
        let dir = app_dir(&state);
        // Phase progress for the gate screen: the messages are the only
        // part of this the user sees while the blocking work runs.
        let progress = crate::task_progress::MetadataTaskGuard::start(
            "vault_unlock",
            "Unlocking vault",
            2,
            "Verifying passphrase and restoring your library…",
        );
        let session_path = {
            let mut session = state.vault.lock().map_err(|e| e.to_string())?;
            unlock_vault_files(&dir, &mut session, &passphrase)?
        };
        progress.update(1, "Preparing library tables…");
        let mut db = state.db.lock().map_err(|e| e.to_string())?;
        let new_db = Database::new(session_path.to_str().unwrap())
            .map_err(|e| format!("Could not open session database: {e}"))?;
        *db = new_db;
        // Re-run the table setup the startup path runs for a normal launch.
        if let Err(e) = crate::user_data::ensure_tables(&db) {
            log::warn!("Vault unlock: profile tables could not be prepared: {e}");
        }
        if let Err(e) = crate::discovery::ensure_tables(&db) {
            log::warn!("Vault unlock: discovery tables could not be prepared: {e}");
        }
        if let Err(e) = crate::collections::ensure_tables(&db) {
            log::warn!("Vault unlock: collection tables could not be prepared: {e}");
        }
        drop(db);
        // Provider initialisation is intentionally not re-run here: it
        // moved to the post-unlock background phase so its keyring
        // round-trips can no longer stall the unlock (see
        // `start_post_unlock_phase`).
        let session = state.vault.lock().map_err(|e| e.to_string())?;
        let status = core_status(&dir, &session);
        progress.finish("Vault unlocked");
        Ok(status)
    })
    .await?;
    start_post_unlock_phase(&app, true);
    Ok(status)
}

#[tauri::command]
pub async fn vault_lock(app: AppHandle) -> Result<VaultStatus, String> {
    await_blocking(&app, move |handle| {
        let state = handle.state::<AppState>();
        let dir = app_dir(&state);
        // Checkpoint WAL into the session file before sealing it.
        {
            let db = state.db.lock().map_err(|e| e.to_string())?;
            let _ = db.conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
        }
        let mut session = state.vault.lock().map_err(|e| e.to_string())?;
        let was_unlocked = session.unlocked;
        lock_vault_files(&dir, &mut session)?;
        drop(session);
        if was_unlocked {
            let mut db = state.db.lock().map_err(|e| e.to_string())?;
            *db = Database::new(":memory:")
                .map_err(|e| format!("Could not open locked placeholder database: {e}"))?;
        }
        let session = state.vault.lock().map_err(|e| e.to_string())?;
        Ok(core_status(&dir, &session))
    })
    .await
}

/// Seal the vault as the app exits, so a normal quit persists everything
/// the session wrote — settings, provider-key markers, the library — into
/// the sealed store. Quitting used to skip the seal entirely, and the next
/// unlock then had no sealed database to restore, which is why first-run
/// setup and saved API keys never survived a relaunch.
///
/// Only an unlocked session is sealed. Quitting at the lock screen must
/// leave a not-yet-unlocked session copy untouched so the next unlock can
/// recover it, so a locked session returns without touching any file.
///
/// This stays synchronous on purpose: it runs from the ExitRequested
/// handler, where the seal must complete before the process goes away.
pub fn seal_vault_on_exit(app: &tauri::AppHandle) {
    let state = match app.try_state::<AppState>() {
        Some(state) => state,
        None => return,
    };
    let dir = state.app_data_dir.clone();
    let should_seal = {
        let session = match state.vault.lock() {
            Ok(session) => session,
            Err(_) => return,
        };
        session.unlocked && session.key.is_some()
    };
    if !should_seal {
        return;
    }
    // Same order as vault_lock: checkpoint under the db lock, seal under
    // the vault lock, then swap the live connection to the placeholder.
    {
        let db = match state.db.lock() {
            Ok(db) => db,
            Err(_) => return,
        };
        let _ = db.conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
    }
    let mut session = match state.vault.lock() {
        Ok(session) => session,
        Err(_) => return,
    };
    if let Err(error) = lock_vault_files(&dir, &mut session) {
        log::warn!("Vault seal on exit failed: {error}");
        return;
    }
    drop(session);
    {
        let mut db = match state.db.lock() {
            Ok(db) => db,
            Err(_) => return,
        };
        if let Ok(placeholder) = Database::new(":memory:") {
            *db = placeholder;
        }
    }
}

#[tauri::command]
pub async fn vault_change_passphrase(
    app: AppHandle,
    old_passphrase: String,
    new_passphrase: String,
    new_confirm: String,
) -> Result<VaultStatus, String> {
    await_blocking(&app, move |handle| {
        let state = handle.state::<AppState>();
        let dir = app_dir(&state);
        let mut session = state.vault.lock().map_err(|e| e.to_string())?;
        core_change_passphrase(
            &dir,
            &mut session,
            &old_passphrase,
            &new_passphrase,
            &new_confirm,
        )?;
        Ok(core_status(&dir, &session))
    })
    .await
}

#[tauri::command]
pub async fn vault_export_backup(
    app: AppHandle,
    passphrase: String,
    export_path: String,
) -> Result<String, String> {
    await_blocking(&app, move |handle| {
        let state = handle.state::<AppState>();
        let dir = app_dir(&state);
        let session = state.vault.lock().map_err(|e| e.to_string())?;
        let path = PathBuf::from(&export_path);
        core_export_backup(&dir, &session, &passphrase, &path)?;
        Ok(format!(
            "Vault backup written to {}. It still requires your passphrase to restore; \
             the backup file alone cannot unlock anything.",
            path.display()
        ))
    })
    .await
}

#[tauri::command]
pub async fn vault_import_backup(
    app: AppHandle,
    passphrase: String,
    backup_path: String,
    overwrite: bool,
) -> Result<VaultStatus, String> {
    await_blocking(&app, move |handle| {
        let state = handle.state::<AppState>();
        let dir = app_dir(&state);
        core_import_backup(&dir, &passphrase, &PathBuf::from(&backup_path), overwrite)?;
        let session = state.vault.lock().map_err(|e| e.to_string())?;
        Ok(core_status(&dir, &session))
    })
    .await
}

#[tauri::command]
pub async fn vault_migrate(
    app: AppHandle,
    passphrase: String,
    confirm: String,
    backup_path: String,
) -> Result<VaultStatus, String> {
    let status = await_blocking(&app, move |handle| {
        let state = handle.state::<AppState>();
        let dir = app_dir(&state);
        let mut session = state.vault.lock().map_err(|e| e.to_string())?;
        core_migrate(
            &dir,
            &mut session,
            &passphrase,
            &confirm,
            &PathBuf::from(&backup_path),
        )?;
        // Migration sealed the library; unlock it into a session database now.
        let session_path = unlock_vault_files(&dir, &mut session, &passphrase)?;
        drop(session);
        let mut db = state.db.lock().map_err(|e| e.to_string())?;
        *db = Database::new(session_path.to_str().unwrap())
            .map_err(|e| format!("Could not open migrated session database: {e}"))?;
        let session = state.vault.lock().map_err(|e| e.to_string())?;
        let _ = read_metadata(&dir);
        Ok(core_status(&dir, &session))
    })
    .await?;
    start_post_unlock_phase(&app, false);
    Ok(status)
}
