// CinaVault Premium — AI Diagnostics Module (HuggingFace Inference)
use crate::enrichment::{classify_library_item, LibraryItemRecord, SourceKind};
use crate::AppState;
use std::collections::BTreeSet;
#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;
use std::path::Path;
use std::process::Command;
use tauri::{AppHandle, State};

// Uncensored agent default for the Hugging Face router path: abliterated
// Qwen2.5-7B — quick and responsive for an agent default, and it does not
// refuse adult metadata/poster work the way aligned models can.
// NOTE: the router still needs a token plus purchased credits or PRO —
// free HF accounts get $0 monthly Inference Providers credits — so that
// path fails fast with the exact enablement step (see
// router_error_message) instead of hanging. The DEFAULT chat path no
// longer needs any of it: ai_inference routes model-less calls to the
// free local Ollama provider first (see local_ai.rs), and the router is
// the fallback for explicit model choices or when Ollama is absent and a
// token exists.
const DEFAULT_MODEL: &str = "huihui-ai/Qwen2.5-7B-Instruct-abliterated-v2";
const ROUTING_MODEL: &str = "katanemo/Arch-Router-1.5B:hf-inference";
const HF_BASE_URL: &str = "https://router.huggingface.co/v1/chat/completions";
#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

fn read_hf_token_file(path: &Path) -> Option<String> {
    let token = std::fs::read_to_string(path).ok()?;
    let token = token.trim();
    if token.starts_with("hf_") && token.len() > 20 {
        Some(token.to_string())
    } else {
        None
    }
}

fn cached_hf_token() -> Option<String> {
    let token_path = dirs::home_dir()?
        .join(".cache")
        .join("huggingface")
        .join("token");
    read_hf_token_file(&token_path)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum AiQueryRoute {
    NetworkDiagnostics,
    AdultMetadataGather,
    SourceDiscovery,
    LibraryAutomation,
    SourceCheck,
    ProviderCheck,
    Inference,
}

fn classify_ai_query_prompt(prompt: &str) -> AiQueryRoute {
    let lower = prompt.to_lowercase();

    if lower.contains("network")
        || lower.contains("ping")
        || lower.contains("dns")
        || lower.contains("connection")
    {
        return AiQueryRoute::NetworkDiagnostics;
    }
    if lower.contains("adult metadata")
        || lower.contains("gather metadata")
        || lower.contains("chapter images")
        || lower.contains("adult providers")
    {
        return AiQueryRoute::AdultMetadataGather;
    }
    if lower.contains("discover sources")
        || lower.contains("discover media")
        || lower.contains("find media folders")
        || lower.contains("locate media folders")
    {
        return AiQueryRoute::SourceDiscovery;
    }

    let requests_library_change = [
        "enrich",
        "normalize",
        "clean up",
        "cleanup",
        "rename",
        "poster",
        "nfo",
        "duplicate",
        "tag",
    ]
    .iter()
    .any(|term| lower.contains(term));
    if requests_library_change
        && (lower.contains("metadata")
            || lower.contains("title")
            || lower.contains("filename")
            || lower.contains("library")
            || lower.contains("media"))
    {
        return AiQueryRoute::LibraryAutomation;
    }

    if lower.contains("source")
        || lower.contains("folder")
        || lower.contains("media")
        || lower.contains("library")
    {
        return AiQueryRoute::SourceCheck;
    }
    if lower.contains("provider") || lower.contains("api") || lower.contains("metadata") {
        return AiQueryRoute::ProviderCheck;
    }

    AiQueryRoute::Inference
}

fn automation_tasks_from_prompt(prompt: &str) -> Vec<String> {
    let lower = prompt.to_lowercase();
    let mut tasks = BTreeSet::new();

    if lower.contains("scan") {
        tasks.insert("scan".to_string());
    }
    if lower.contains("metadata") || lower.contains("enrich") {
        tasks.insert("enrich".to_string());
        tasks.insert("posters".to_string());
        tasks.insert("nfo".to_string());
        tasks.insert("tags".to_string());
    }
    if lower.contains("title")
        || lower.contains("filename")
        || lower.contains("normalize")
        || lower.contains("rename")
        || lower.contains("clean up")
        || lower.contains("cleanup")
    {
        tasks.insert("enrich".to_string());
        tasks.insert("normalize".to_string());
    }
    if lower.contains("duplicate") {
        tasks.insert("duplicates".to_string());
    }

    if tasks.is_empty() {
        tasks.insert("enrich".to_string());
    }
    tasks.into_iter().collect()
}

#[allow(dead_code)]
pub(crate) fn is_adult_gather_candidate(media_type: &str, file_path: &str) -> bool {
    let path_lower = file_path.replace('/', "\\").to_lowercase();
    let is_video = [
        ".mp4", ".mkv", ".avi", ".mov", ".wmv", ".flv", ".webm", ".m4v", ".mpg", ".mpeg", ".ts",
        ".m2ts", ".vob", ".ogv", ".3gp", ".divx", ".rm", ".rmvb", ".asf",
    ]
    .iter()
    .any(|ext| path_lower.ends_with(ext));

    if !is_video {
        return false;
    }

    if path_lower.contains("_chapters\\chapter_") {
        return false;
    }

    matches!(media_type, "adult" | "movie" | "video")
}

#[allow(dead_code)]
fn normalize_adult_provider_key(provider: &str) -> String {
    match provider.trim().to_lowercase().as_str() {
        "theporndb" | "tpdb" => "tpdb".to_string(),
        other => other.to_string(),
    }
}

#[allow(dead_code)]
fn normalize_provider_key(provider: &str) -> String {
    match provider.trim().to_lowercase().as_str() {
        "themoviedb" | "themoviedb_images" | "tmdb_images" | "tmdb" => "tmdb".to_string(),
        "theporndb" | "tpdb" => "tpdb".to_string(),
        "open_movie_db" | "openmoviedb" | "omdb" => "omdb".to_string(),
        other => other.to_string(),
    }
}

#[allow(dead_code)]
fn is_adult_library_item(
    media_type: &str,
    title: &str,
    file_path: &str,
    source_name: Option<&str>,
    source_path: Option<&str>,
) -> bool {
    if !is_adult_gather_candidate(media_type, file_path) {
        return false;
    }

    let item = LibraryItemRecord {
        id: 0,
        title: title.to_string(),
        file_path: file_path.to_string(),
        media_type: media_type.to_string(),
        overview: None,
        poster_path: None,
        year: None,
        rating: None,
        genre: None,
        tmdb_id: None,
        imdb_id: None,
        source_name: source_name.map(str::to_string),
        source_path: source_path.map(str::to_string),
    };

    classify_library_item(&item) == SourceKind::AdultVideo
}

#[allow(dead_code)]
fn title_from_filename(path: &Path) -> String {
    path.file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "Unknown".to_string())
        .replace(['_', '.'], " ")
}

#[allow(dead_code)]
fn should_refresh_title_from_embedded(current_title: &str, file_path: &str) -> bool {
    let trimmed = current_title.trim();
    if trimmed.is_empty() {
        return true;
    }

    let filename_title = title_from_filename(Path::new(file_path));
    trimmed.eq_ignore_ascii_case(&filename_title)
}

#[allow(dead_code)]
fn extract_embedded_title(file_path: &str) -> Option<String> {
    let mut cmd = Command::new("ffprobe");
    cmd.args([
        "-v",
        "error",
        "-show_entries",
        "format_tags=title:stream_tags=title",
        "-of",
        "default=nw=1:nk=1",
        file_path,
    ]);
    #[cfg(target_os = "windows")]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let output = cmd.output().ok()?;
    if !output.status.success() {
        return None;
    }

    String::from_utf8_lossy(&output.stdout)
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .map(|line| line.to_string())
}

/// Issue 1: ffprobe is a blocking subprocess; call sites use this
/// `spawn_blocking` wrapper instead of calling the sync helper directly
/// on an async worker thread.
/// Issue 2: the dead `gather_adult_metadata_assets` whole-library pass that
/// used to sit below was deleted (it was never routed: no command or
/// `ai_query` route called it). The live adult gather is
/// `enrichment::gather_adult_metadata`, and it does not generate posters
/// or chapter images — it saves provider posters and, as a fallback,
/// promotes an existing chapter frame. The quick-action prompt below was
/// corrected to say so.
#[allow(dead_code)]
async fn extract_embedded_title_async(file_path: &str) -> Option<String> {
    let owned = file_path.to_string();
    tokio::task::spawn_blocking(move || extract_embedded_title(&owned))
        .await
        .ok()
        .flatten()
}

#[tauri::command]
pub async fn ai_query(
    app: AppHandle,
    state: State<'_, AppState>,
    prompt: String,
) -> Result<serde_json::Value, String> {
    match classify_ai_query_prompt(&prompt) {
        AiQueryRoute::NetworkDiagnostics => run_network_diagnostics().await,
        // Adult inventory must never fall through to the general-film gatherer.  The
        // dedicated command owns the provider allow-list, artwork persistence, and
        // sidecar contract used by the adult library UI.
        // Issue 1: the adult route used to await the whole-library gather
        // inline, which is the lockup this fix removes. It now starts a
        // background job and returns the job start immediately; the
        // frontend polls get_enrichment_job_status for the final report.
        AiQueryRoute::AdultMetadataGather => {
            serde_json::to_value(crate::enrichment_jobs::start_adult_metadata_job(&app))
                .map_err(|error| error.to_string())
        }
        AiQueryRoute::SourceDiscovery => crate::scanner::discover_media_sources(state).await,
        AiQueryRoute::LibraryAutomation => {
            let tasks = automation_tasks_from_prompt(&prompt);
            // Issue 1: the enrichment step used to be awaited inline for the
            // whole library, which is the lockup this fix removes. Enrichment
            // work now starts a background job and returns the job start
            // immediately; the frontend polls get_enrichment_job_status for
            // progress and the final report (same pattern as adult gather).
            // Scan/duplicates-only prompts stay on the synchronous path.
            if library_automation_needs_enrichment_job(&tasks) {
                let rename_files = tasks.iter().any(|task| task == "normalize");
                let start =
                    crate::enrichment_jobs::start_library_enrichment_job(&app, rename_files);
                serde_json::to_value(&serde_json::json!({
                    "type": "ai_library_manage_job",
                    "status": start.status,
                    "job_id": start.job_id,
                    "kind": start.kind,
                    "message": start.message,
                    "tasks_run": tasks,
                }))
                .map_err(|error| error.to_string())
            } else {
                crate::ai_automation::ai_library_manage(state, Some(tasks)).await
            }
        }
        AiQueryRoute::SourceCheck => check_sources(state).await,
        AiQueryRoute::ProviderCheck => check_providers(state).await,
        AiQueryRoute::Inference => ai_inference(state, prompt, None, None).await,
    }
}

/// Maps a Hugging Face router HTTP status to a short plain-words error.
/// The raw router body is never shown to the user: it is verbose, technical,
/// and never says what to do next. 401/402/404 get the exact enablement step.
fn router_error_message(status: u16, model: &str, body: &str) -> String {
    match status {
        401 => "Hugging Face sign-in needed: add a free HF token in AI Configure (or set CINAVAULT_HF_TOKEN). The chat agent cannot run without a token.".to_string(),
        402 => "Hugging Face credits needed: free HF accounts get $0 monthly Inference credits. Buy Inference credits or use a PRO account, then try again.".to_string(),
        404 => format!(
            "The model {model} is not served by the Hugging Face router right now. Pick another model in AI Configure."
        ),
        _ => {
            let snippet: String = body.chars().take(200).collect();
            format!("Hugging Face router returned HTTP {status}: {snippet}")
        }
    }
}

/// True when the requested library tasks include enrichment work. Those tasks
/// run the whole-library enrichment loop, so they must go through a
/// background job (start_library_enrichment_job) instead of being awaited
/// inline. Scan/duplicates-only prompts stay on the synchronous path.
fn library_automation_needs_enrichment_job(tasks: &[String]) -> bool {
    tasks.iter().any(|task| {
        matches!(
            task.as_str(),
            "enrich" | "posters" | "nfo" | "normalize" | "tags" | "metadata"
        )
    })
}

#[tauri::command]
pub async fn ai_inference(
    state: State<'_, AppState>,
    input: String,
    model: Option<String>,
    image_url: Option<String>,
) -> Result<serde_json::Value, String> {
    let token = {
        let db = state.db.lock().map_err(|e| e.to_string())?;
        db.get_setting_data("hf_token")
            .map_err(|e| e.to_string())?
            .filter(|t| !t.trim().is_empty())
            .or_else(|| std::env::var("CINAVAULT_HF_TOKEN").ok())
            .or_else(|| std::env::var("HF_TOKEN").ok())
            .or_else(cached_hf_token)
    };

    let caller_named_model = model.is_some();
    let model_id = model.unwrap_or_else(|| {
        let db = state.db.lock().ok();
        db.and_then(|d| d.get_setting_data("ai_model").ok().flatten())
            .unwrap_or_else(|| DEFAULT_MODEL.to_string())
    });

    // Local-first routing: a call that did not name a model (the HoloAgent
    // chat via ai_query) runs on the free local Ollama model whenever it
    // is ready — no account, no key, no credits. Calls that named a model
    // keep going to the router they named, and so does a chat call when
    // the user picked a non-default HF model in the HF Models tab and has
    // a token to run it with.
    if !caller_named_model {
        let user_picked_hf = token.is_some() && model_id != DEFAULT_MODEL;
        if !user_picked_hf {
            let probe = crate::local_ai::probe().await;
            if probe.reachable && probe.model_installed {
                return crate::local_ai::chat(&input, image_url.as_deref()).await;
            }
            if probe.reachable {
                // Ollama is up but the model is not downloaded yet. The
                // frontend turns this code into an automatic download with
                // progress, then asks again.
                return Ok(serde_json::json!({
                    "status": "error",
                    "code": "local_model_missing",
                    "message": crate::local_ai::LOCAL_MODEL_MISSING_MESSAGE,
                    "model": crate::local_ai::DEFAULT_LOCAL_MODEL,
                    "provider": "local",
                }));
            }
            if token.is_none() {
                // No local provider and no cloud credential: say exactly
                // what is needed instead of sending a doomed request.
                return Ok(serde_json::json!({
                    "status": "error",
                    "code": "ollama_unavailable",
                    "message": crate::local_ai::OLLAMA_UNAVAILABLE_MESSAGE,
                    "model": crate::local_ai::DEFAULT_LOCAL_MODEL,
                    "provider": "local",
                }));
            }
            // Ollama absent but a token exists: fall through to the router.
        }
    }

    // Fail fast with the exact enablement step when there is no token: the
    // router requires an access token, so sending the request unauthenticated
    // would only come back 401 after a wasted round trip.
    let token = match token {
        Some(token) if !token.trim().is_empty() => token,
        _ => {
            return Ok(serde_json::json!({
                "status": "error",
                "code": 401,
                "message": router_error_message(401, &model_id, ""),
                "model": model_id,
            }));
        }
    };

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .map_err(|e| e.to_string())?;

    let user_content = if let Some(url) = image_url.filter(|url| !url.trim().is_empty()) {
        serde_json::json!([
            { "type": "text", "text": input },
            { "type": "image_url", "image_url": { "url": url } }
        ])
    } else {
        serde_json::json!(input)
    };

    let inference_url = HF_BASE_URL;
    let mut req = client.post(inference_url).json(&serde_json::json!({
        "model": model_id,
        "messages": [
            {
                "role": "system",
                "content": "You are CineVault Premium's AI assistant for media server operations, metadata workflows, and diagnostics. Give concise, practical answers."
            },
            {
                "role": "user",
                "content": user_content
            }
        ],
        "temperature": 0.2,
        "max_tokens": 512
    }));

    req = req.header("Authorization", format!("Bearer {token}"));

    let resp = req
        .send()
        .await
        .map_err(|e| format!("AI request failed: {}", e))?;
    let status = resp.status();

    if !status.is_success() {
        let body = resp.text().await.unwrap_or_default();
        return Ok(serde_json::json!({
            "status": "error",
            "code": status.as_u16(),
            "message": router_error_message(status.as_u16(), &model_id, &body),
            "model": model_id,
        }));
    }

    let data: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    let content = data
        .get("choices")
        .and_then(|c| c.get(0))
        .and_then(|c| c.get("message"))
        .and_then(|m| m.get("content"))
        .cloned()
        .unwrap_or(serde_json::Value::Null);

    Ok(serde_json::json!({
        "status": "success",
        "model": model_id,
        "message": content,
        "result": data,
    }))
}

pub(crate) async fn run_network_diagnostics() -> Result<serde_json::Value, String> {
    let mut results = serde_json::Map::new();

    // F8: nslookup and ping are blocking subprocesses (seconds on DNS
    // failure) — run them on the blocking pool, concurrently, so neither
    // stalls a Tauri async worker thread.
    let dns_task = tokio::task::spawn_blocking(|| {
        std::process::Command::new("nslookup")
            .arg("google.com")
            .output()
    });
    let ping_task = tokio::task::spawn_blocking(|| {
        #[cfg(target_os = "windows")]
        let output = std::process::Command::new("ping")
            .args(["-n", "3", "8.8.8.8"])
            .output();
        #[cfg(not(target_os = "windows"))]
        let output = std::process::Command::new("ping")
            .args(["-c", "3", "8.8.8.8"])
            .output();
        output
    });
    let (dns, ping) = tokio::join!(dns_task, ping_task);
    let dns = dns.map_err(|error| error.to_string())?;
    let ping = ping.map_err(|error| error.to_string())?;

    // DNS check
    results.insert(
        "dns".to_string(),
        serde_json::json!({
            "test": "DNS Resolution",
            "target": "google.com",
            "success": dns.as_ref().map(|o| o.status.success()).unwrap_or(false),
            "output": dns.ok().map(|o| String::from_utf8_lossy(&o.stdout).to_string()),
        }),
    );

    // Ping check
    results.insert(
        "ping".to_string(),
        serde_json::json!({
            "test": "Ping (Google DNS)",
            "target": "8.8.8.8",
            "success": ping.as_ref().map(|o| o.status.success()).unwrap_or(false),
            "output": ping.ok().map(|o| String::from_utf8_lossy(&o.stdout).to_string()),
        }),
    );

    // HTTP check
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(5))
        .build()
        .map_err(|e| e.to_string())?;
    let http = client.get("https://www.google.com").send().await;
    results.insert(
        "http".to_string(),
        serde_json::json!({
            "test": "HTTPS Connectivity",
            "target": "https://www.google.com",
            "success": http.as_ref().map(|r| r.status().is_success()).unwrap_or(false),
        }),
    );

    Ok(serde_json::json!({
        "type": "network_diagnostics",
        "results": results,
    }))
}

pub(crate) async fn check_sources(state: State<'_, AppState>) -> Result<serde_json::Value, String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    let sources = db.get_sources_data().map_err(|e| e.to_string())?;

    let mut checks = Vec::new();
    for source in &sources {
        let exists = std::path::Path::new(&source.path).exists();
        checks.push(serde_json::json!({
            "name": source.name,
            "path": source.path,
            "exists": exists,
            "enabled": source.enabled,
            "items": source.item_count,
        }));
    }

    Ok(serde_json::json!({
        "type": "source_check",
        "total_sources": sources.len(),
        "results": checks,
    }))
}

pub(crate) async fn check_providers(
    state: State<'_, AppState>,
) -> Result<serde_json::Value, String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    let mut stmt = db
        .conn
        .prepare("SELECT provider, api_key FROM api_keys")
        .map_err(|e| e.to_string())?;
    let rows: Vec<(String, String)> = stmt
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(|e| e.to_string())?
        .filter_map(|r| r.ok())
        .collect();
    drop(stmt);
    drop(db);
    Ok(provider_check_report(&rows, |provider, stored| {
        crate::metadata_ext::resolve_stored_provider_key(provider, stored)
            .ok()
            .flatten()
            .is_some()
    }))
}

/// Counts a provider as configured only when its key can actually be read
/// (a keychain marker whose secret is missing does not count), and reports
/// how many providers are ready, keyless ones included, so this check and the
/// provider list agree.
fn provider_check_report(
    rows: &[(String, String)],
    key_resolves: impl Fn(&str, &str) -> bool,
) -> serde_json::Value {
    let mut configured: Vec<String> = Vec::new();
    let mut missing: Vec<String> = Vec::new();
    for (provider, stored) in rows {
        let key = crate::metadata_ext::normalize_provider_key(provider);
        if key_resolves(&key, stored) {
            configured.push(key);
        } else {
            missing.push(key);
        }
    }
    configured.sort();
    configured.dedup();
    let providers = crate::metadata_ext::get_metadata_providers();
    let ready = providers
        .iter()
        .filter(|provider| !provider.requires_key || configured.contains(&provider.key))
        .count();
    let message = if missing.is_empty() {
        format!(
            "{ready} of {} metadata providers are ready; {} have a saved key.",
            providers.len(),
            configured.len()
        )
    } else {
        format!(
            "{ready} of {} metadata providers are ready; {} have a saved key. Re-enter the key for: {}.",
            providers.len(),
            configured.len(),
            missing.join(", ")
        )
    };
    serde_json::json!({
        "type": "provider_check",
        "configured_providers": configured,
        "total_configured": configured.len(),
        "ready_providers": ready,
        "total_providers": providers.len(),
        "keys_missing": missing,
        "message": message,
    })
}

#[allow(dead_code)]
fn detect_local_poster(file_path: &str) -> Option<String> {
    let media = std::path::Path::new(file_path);
    let parent = media.parent()?;
    let stem = media.file_stem()?.to_string_lossy();
    let candidates = [
        parent.join("poster.jpg"),
        parent.join("folder.jpg"),
        parent.join("cover.jpg"),
        parent.join(format!("{stem}.jpg")),
        parent.join(format!("{stem}.png")),
        parent.join(format!("{stem}-poster.jpg")),
    ];
    candidates
        .iter()
        .find(|p| p.exists())
        .map(|p| p.to_string_lossy().to_string())
}

#[allow(dead_code)]
fn chapter_dir_for(file_path: &str) -> Option<String> {
    let p = std::path::Path::new(file_path);
    let parent = p.parent()?;
    let stem = p.file_stem()?.to_string_lossy();
    Some(
        parent
            .join(format!("{stem}_chapters"))
            .to_string_lossy()
            .to_string(),
    )
}

#[allow(dead_code)]
fn count_existing_chapter_images(chapter_dir: &str) -> usize {
    let dir = std::path::Path::new(chapter_dir);
    if !dir.exists() {
        return 0;
    }
    std::fs::read_dir(dir)
        .ok()
        .into_iter()
        .flatten()
        .filter_map(|e| e.ok())
        .filter(|e| {
            e.path()
                .extension()
                .map(|ext| ext == "jpg" || ext == "png" || ext == "webp")
                .unwrap_or(false)
        })
        .count()
}

#[allow(dead_code)]
fn metadata_sidecar_path(file_path: &str) -> Option<std::path::PathBuf> {
    let media = std::path::Path::new(file_path);
    let parent = media.parent()?;
    let stem = media.file_stem()?.to_string_lossy();
    Some(parent.join(format!("{stem}.cinavault.json")))
}

#[allow(dead_code, clippy::too_many_arguments)]
fn write_metadata_sidecar(
    file_path: &str,
    title: &str,
    overview: Option<&String>,
    poster_path: Option<&String>,
    year: Option<i32>,
    rating: Option<f64>,
    genre: Option<&String>,
    tmdb_id: Option<&String>,
    imdb_id: Option<&String>,
) -> Result<bool, String> {
    let sidecar_path = metadata_sidecar_path(file_path).ok_or("Unable to resolve sidecar path")?;
    let payload = serde_json::json!({
        "source_file": file_path,
        "title": title,
        "overview": overview,
        "poster_path": poster_path,
        "year": year,
        "rating": rating,
        "genre": genre,
        "tmdb_id": tmdb_id,
        "imdb_id": imdb_id,
        "written_at_utc": chrono::Utc::now().to_rfc3339(),
    });
    let body = serde_json::to_string_pretty(&payload).map_err(|e| e.to_string())?;
    std::fs::write(sidecar_path, body).map_err(|e| e.to_string())?;
    Ok(true)
}

#[allow(dead_code)]
#[derive(Default, Debug, Clone)]
struct RemoteMetadata {
    title: Option<String>,
    overview: Option<String>,
    poster_path: Option<String>,
    year: Option<i32>,
    rating: Option<f64>,
    genre: Option<String>,
    tmdb_id: Option<String>,
    imdb_id: Option<String>,
}

#[allow(dead_code)]
fn non_empty_string(value: Option<&str>) -> Option<String> {
    value
        .map(|v| v.trim())
        .filter(|v| !v.is_empty() && *v != "N/A")
        .map(|v| v.to_string())
}

#[allow(dead_code)]
fn parse_year_prefix(value: Option<&str>) -> Option<i32> {
    let text = value?.trim();
    if text.len() < 4 {
        return None;
    }
    text[..4].parse::<i32>().ok()
}

#[allow(dead_code)]
fn should_prefer_remote_poster(current_poster: Option<&str>) -> bool {
    match current_poster.map(str::trim).filter(|v| !v.is_empty()) {
        None => true,
        Some(path) => {
            if path.starts_with("http://")
                || path.starts_with("https://")
                || path.starts_with("data:")
                || path.starts_with("asset:")
            {
                return false;
            }
            let lower = path.replace('/', "\\").to_lowercase();
            lower.ends_with("-poster.jpg")
                || lower.ends_with("-poster.png")
                || lower.ends_with("\\poster.jpg")
                || lower.ends_with("\\cover.jpg")
                || lower.ends_with("\\folder.jpg")
        }
    }
}

#[allow(dead_code)]
async fn fetch_tmdb_metadata(
    client: &reqwest::Client,
    api_key: &str,
    query: &str,
) -> Option<RemoteMetadata> {
    let encoded = percent_encoding::utf8_percent_encode(query, percent_encoding::NON_ALPHANUMERIC);
    let url = format!(
        "https://api.themoviedb.org/3/search/multi?api_key={api_key}&query={encoded}&include_adult=true&page=1"
    );
    let data = client
        .get(url)
        .send()
        .await
        .ok()?
        .json::<serde_json::Value>()
        .await
        .ok()?;
    let first = data.get("results")?.as_array()?.first()?;

    let title = non_empty_string(first.get("title").and_then(|v| v.as_str()))
        .or_else(|| non_empty_string(first.get("name").and_then(|v| v.as_str())));
    let overview = non_empty_string(first.get("overview").and_then(|v| v.as_str()));
    let poster_path = first
        .get("poster_path")
        .and_then(|v| v.as_str())
        .filter(|v| !v.trim().is_empty())
        .map(|p| format!("https://image.tmdb.org/t/p/w500{p}"));
    let year = parse_year_prefix(first.get("release_date").and_then(|v| v.as_str()))
        .or_else(|| parse_year_prefix(first.get("first_air_date").and_then(|v| v.as_str())));
    let rating = first
        .get("vote_average")
        .and_then(|v| v.as_f64())
        .filter(|v| *v > 0.0);
    let tmdb_id = first
        .get("id")
        .and_then(|v| v.as_i64())
        .map(|id| id.to_string());

    Some(RemoteMetadata {
        title,
        overview,
        poster_path,
        year,
        rating,
        genre: None,
        tmdb_id,
        imdb_id: None,
    })
}

#[allow(dead_code)]
async fn fetch_omdb_metadata(
    client: &reqwest::Client,
    api_key: &str,
    query: &str,
) -> Option<RemoteMetadata> {
    let encoded = percent_encoding::utf8_percent_encode(query, percent_encoding::NON_ALPHANUMERIC);
    let url = format!("https://www.omdbapi.com/?apikey={api_key}&t={encoded}&plot=full");
    let data = client
        .get(url)
        .send()
        .await
        .ok()?
        .json::<serde_json::Value>()
        .await
        .ok()?;
    if data.get("Response").and_then(|v| v.as_str()) != Some("True") {
        return None;
    }

    let title = non_empty_string(data.get("Title").and_then(|v| v.as_str()));
    let overview = non_empty_string(data.get("Plot").and_then(|v| v.as_str()));
    let poster_path = non_empty_string(data.get("Poster").and_then(|v| v.as_str()));
    let year = parse_year_prefix(data.get("Year").and_then(|v| v.as_str()));
    let rating = data
        .get("imdbRating")
        .and_then(|v| v.as_str())
        .and_then(|s| s.parse::<f64>().ok())
        .filter(|v| *v > 0.0);
    let genre = non_empty_string(data.get("Genre").and_then(|v| v.as_str()));
    let imdb_id = non_empty_string(data.get("imdbID").and_then(|v| v.as_str()));

    Some(RemoteMetadata {
        title,
        overview,
        poster_path,
        year,
        rating,
        genre,
        tmdb_id: None,
        imdb_id,
    })
}

#[allow(dead_code)]
async fn fetch_stashdb_metadata(
    client: &reqwest::Client,
    api_key: &str,
    query: &str,
) -> Option<RemoteMetadata> {
    let body = serde_json::json!({
        "query": "query($title:String!){ queryScenes(input:{title:$title, per_page:1, page:1, direction:DESC, sort:DATE}) { scenes { title details release_date images { url width height } tags { name } urls { url } } } }",
        "variables": {
            "title": query
        }
    });

    let data = client
        .post("https://stashdb.org/graphql")
        .header("Content-Type", "application/json")
        .header("ApiKey", api_key)
        .json(&body)
        .send()
        .await
        .ok()?
        .json::<serde_json::Value>()
        .await
        .ok()?;

    if data.get("errors").is_some() {
        return None;
    }

    let first = data
        .get("data")
        .and_then(|v| v.get("queryScenes"))
        .and_then(|v| v.get("scenes"))
        .and_then(|v| v.as_array())
        .and_then(|items| items.first())?;

    let title = non_empty_string(first.get("title").and_then(|v| v.as_str()));
    let overview = non_empty_string(first.get("details").and_then(|v| v.as_str()));
    let poster_path = first
        .get("images")
        .and_then(|v| v.as_array())
        .and_then(|images| images.first())
        .and_then(|img| img.get("url"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .map(|v| v.to_string());
    let year = parse_year_prefix(first.get("release_date").and_then(|v| v.as_str()));
    let genre = first
        .get("tags")
        .and_then(|v| v.as_array())
        .map(|tags| {
            tags.iter()
                .filter_map(|tag| tag.get("name").and_then(|v| v.as_str()))
                .filter(|name| !name.trim().is_empty())
                .take(5)
                .collect::<Vec<_>>()
                .join(", ")
        })
        .filter(|g| !g.trim().is_empty());

    Some(RemoteMetadata {
        title,
        overview,
        poster_path,
        year,
        rating: None,
        genre,
        tmdb_id: None,
        imdb_id: None,
    })
}

#[allow(dead_code)]
fn merge_remote_metadata(
    primary: Option<RemoteMetadata>,
    secondary: Option<RemoteMetadata>,
) -> Option<RemoteMetadata> {
    let mut merged = primary.or(secondary.clone())?;
    if let Some(extra) = secondary {
        if merged.title.is_none() {
            merged.title = extra.title;
        }
        if merged.overview.is_none() {
            merged.overview = extra.overview;
        }
        if merged.poster_path.is_none() {
            merged.poster_path = extra.poster_path;
        }
        if merged.year.is_none() {
            merged.year = extra.year;
        }
        if merged.rating.is_none() {
            merged.rating = extra.rating;
        }
        if merged.genre.is_none() {
            merged.genre = extra.genre;
        }
        if merged.tmdb_id.is_none() {
            merged.tmdb_id = extra.tmdb_id;
        }
        if merged.imdb_id.is_none() {
            merged.imdb_id = extra.imdb_id;
        }
    }
    Some(merged)
}

#[cfg(test)]
mod tests {
    use super::{
        automation_tasks_from_prompt, classify_ai_query_prompt, is_adult_gather_candidate,
        is_adult_library_item, library_automation_needs_enrichment_job, metadata_sidecar_path,
        normalize_adult_provider_key, normalize_provider_key, provider_check_report,
        router_error_message, should_prefer_remote_poster, AiQueryRoute,
    };

    #[test]
    fn provider_check_only_counts_keys_that_can_be_read() {
        let rows = vec![
            ("TMDB".to_string(), "__secure_store__".to_string()),
            ("omdb".to_string(), "__secure_store__".to_string()),
        ];
        // The keychain lost the OMDb secret: it is not configured, and the
        // report says which key to re-enter instead of claiming it works.
        let report = provider_check_report(&rows, |provider, _| provider == "tmdb");
        assert_eq!(report["total_configured"], 1);
        assert_eq!(report["configured_providers"][0], "tmdb");
        assert_eq!(report["keys_missing"][0], "omdb");
        let ready = report["ready_providers"].as_u64().unwrap();
        let total = report["total_providers"].as_u64().unwrap();
        assert!(
            ready >= 1 && ready <= total,
            "keyless providers count as ready"
        );
        let message = report["message"].as_str().unwrap();
        assert!(message.contains("Re-enter the key for: omdb"), "{message}");
    }

    #[test]
    fn accepts_real_video_candidates_for_adult_gather() {
        assert!(is_adult_gather_candidate("adult", r"E:\Videos\scene.mp4"));
        assert!(is_adult_gather_candidate("movie", r"E:\Videos\scene.mkv"));
    }

    #[test]
    fn adult_metadata_prompt_routes_to_adult_gather_before_generic_media_checks() {
        assert_eq!(
            classify_ai_query_prompt("Run adult metadata gather for installed providers and save provider posters and metadata"),
            AiQueryRoute::AdultMetadataGather
        );
    }

    #[test]
    fn operational_prompts_route_to_real_side_effect_commands() {
        assert_eq!(
            classify_ai_query_prompt("Enrich metadata and clean up titles"),
            AiQueryRoute::LibraryAutomation
        );
        assert_eq!(
            classify_ai_query_prompt("AI discover sources"),
            AiQueryRoute::SourceDiscovery
        );
        let tasks = automation_tasks_from_prompt("Enrich metadata and clean up titles");
        assert!(tasks.iter().any(|task| task == "enrich"));
        assert!(tasks.iter().any(|task| task == "normalize"));
        assert!(tasks.iter().any(|task| task == "posters"));
        assert!(tasks.iter().any(|task| task == "nfo"));
    }

    #[test]
    fn rejects_generated_images_and_non_video_assets_for_adult_gather() {
        assert!(!is_adult_gather_candidate(
            "photo",
            r"E:\Videos\scene_chapters\chapter_0001.jpg"
        ));
        assert!(!is_adult_gather_candidate("photo", r"E:\Videos\poster.jpg"));
    }

    #[test]
    fn treats_items_from_adult_named_sources_as_adult_library_candidates() {
        assert!(is_adult_library_item(
            "movie",
            "2024-08-31 141950",
            r"E:\Personal Vids X\Media\2024-08-31\2024-08-31_141950.mp4",
            Some("Personal Vids X"),
            Some(r"E:\Personal Vids X")
        ));
        assert!(is_adult_library_item(
            "movie",
            "clip",
            r"D:\Library\clip.mp4",
            Some("Personal X Library"),
            Some(r"D:\Personal X Library")
        ));
    }

    #[test]
    fn normalizes_theporndb_alias_for_adult_provider_detection() {
        assert_eq!(normalize_adult_provider_key("theporndb"), "tpdb");
        assert_eq!(normalize_adult_provider_key("tpdb"), "tpdb");
        assert_eq!(normalize_adult_provider_key("stashdb"), "stashdb");
    }

    #[test]
    fn normalizes_legacy_provider_aliases_for_backward_compatibility() {
        assert_eq!(normalize_provider_key("themoviedb_images"), "tmdb");
        assert_eq!(normalize_provider_key("tmdb_images"), "tmdb");
        assert_eq!(normalize_provider_key("theporndb"), "tpdb");
    }

    #[test]
    fn derives_sidecar_path_next_to_media_file() {
        let path = metadata_sidecar_path(r"E:\Adult\scene-01.mp4")
            .expect("sidecar path should resolve")
            .to_string_lossy()
            .replace('/', "\\");
        assert!(path.ends_with(r"E:\Adult\scene-01.cinavault.json"));
    }

    #[test]
    fn router_errors_are_plain_words_not_raw_bodies() {
        let model = "huihui-ai/Qwen2.5-7B-Instruct-abliterated-v2";
        let unauthorized = router_error_message(401, model, "{\"error\":\"invalid token\"}");
        assert!(unauthorized.contains("HF token"), "{unauthorized}");
        assert!(!unauthorized.contains("invalid token"), "{unauthorized}");
        let payment = router_error_message(402, model, "{\"error\":\"credits exhausted\"}");
        assert!(payment.contains("credits"), "{payment}");
        assert!(!payment.contains("credits exhausted"), "{payment}");
        let not_found = router_error_message(404, model, "");
        assert!(not_found.contains(model), "{not_found}");
        assert!(not_found.contains("not served"), "{not_found}");
        let other = router_error_message(500, model, "Internal Server Error");
        assert!(other.contains("500"), "{other}");
    }

    #[test]
    fn library_automation_job_covers_enrichment_tasks_only() {
        let enrichment = vec!["enrich".to_string(), "posters".to_string()];
        assert!(library_automation_needs_enrichment_job(&enrichment));
        let normalize = vec!["normalize".to_string()];
        assert!(library_automation_needs_enrichment_job(&normalize));
        let scan_only = vec!["scan".to_string()];
        assert!(!library_automation_needs_enrichment_job(&scan_only));
        let duplicates_only = vec!["duplicates".to_string()];
        assert!(!library_automation_needs_enrichment_job(&duplicates_only));
        let empty: Vec<String> = vec![];
        assert!(!library_automation_needs_enrichment_job(&empty));
    }

    #[test]
    fn remote_poster_preferred_for_local_placeholder_files_only() {
        assert!(should_prefer_remote_poster(None));
        assert!(should_prefer_remote_poster(Some(
            r"E:\Library\video-poster.jpg"
        )));
        assert!(should_prefer_remote_poster(Some(r"E:\Library\poster.jpg")));
        assert!(!should_prefer_remote_poster(Some(
            "https://example.com/poster.jpg"
        )));
    }
}

#[tauri::command]
pub fn set_hf_token(state: State<AppState>, token: String) -> Result<(), String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    db.set_setting_data("hf_token", &token)
        .map_err(|e| e.to_string())
}

/// Checks DB, environment variables, and the persistent Hugging Face CLI cache.
/// A valid fallback credential is copied into the app DB so subsequent calls are stable.
/// Returns availability status and source so the UI can show the correct state.
#[tauri::command]
pub fn ensure_hf_token(state: State<AppState>) -> Result<serde_json::Value, String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    // 1. Check DB
    if let Some(t) = db.get_setting_data("hf_token").ok().flatten() {
        if !t.trim().is_empty() {
            return Ok(serde_json::json!({
                "available": true,
                "source": "db",
                "model": DEFAULT_MODEL,
            }));
        }
    }
    // 2. Import a valid environment or Hugging Face CLI cached credential.
    let (source, fallback_token) = if let Some(token) = std::env::var("CINAVAULT_HF_TOKEN")
        .ok()
        .or_else(|| std::env::var("HF_TOKEN").ok())
        .filter(|token| !token.trim().is_empty())
    {
        ("env_auto_seeded", Some(token))
    } else {
        ("hf_cache_auto_seeded", cached_hf_token())
    };
    if let Some(token) = fallback_token {
        db.set_setting_data("hf_token", &token)
            .map_err(|error| error.to_string())?;
        return Ok(serde_json::json!({
            "available": true,
            "source": source,
            "model": DEFAULT_MODEL,
        }));
    }
    Ok(serde_json::json!({
        "available": false,
        "source": "missing",
        "model": DEFAULT_MODEL,
        "get_token_url": "https://huggingface.co/settings/tokens",
        "hint": "Sign in with the Hugging Face CLI, enter a token in AI Configure, or set CINAVAULT_HF_TOKEN",
    }))
}

#[tauri::command]
pub fn get_ai_config(state: State<AppState>) -> Result<serde_json::Value, String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    let model = db
        .get_setting_data("ai_model")
        .map_err(|e| e.to_string())?
        .filter(|m| !m.trim().is_empty())
        .unwrap_or_else(|| DEFAULT_MODEL.to_string());
    // Check DB token first, then env vars
    let db_token_present = db
        .get_setting_data("hf_token")
        .map_err(|e| e.to_string())?
        .map(|t| !t.trim().is_empty())
        .unwrap_or(false);
    let env_token_present = std::env::var("CINAVAULT_HF_TOKEN")
        .map(|t| !t.trim().is_empty())
        .unwrap_or(false)
        || std::env::var("HF_TOKEN")
            .map(|t| !t.trim().is_empty())
            .unwrap_or(false);
    let cached_token_present = cached_hf_token().is_some();
    let has_token = db_token_present || env_token_present || cached_token_present;
    Ok(serde_json::json!({
        "model": model,
        "has_token": has_token,
        "default_model": DEFAULT_MODEL,
        "inference_url": HF_BASE_URL,
        "recommended_model": DEFAULT_MODEL,
        "routing_model": ROUTING_MODEL,
        "local_model": crate::local_ai::DEFAULT_LOCAL_MODEL,
        "local_provider": "ollama",
    }))
}

#[allow(dead_code)]
/// AI-powered automated library management: runs all library functions in sequence
/// using the configured HuggingFace model. Covers: scan, enrich, poster sync,
/// NFO write-back, duplicate detection, filename normalization, genre tagging.
async fn ai_library_manage(
    state: State<'_, AppState>,
    tasks: Option<Vec<String>>,
) -> Result<serde_json::Value, String> {
    let requested = tasks.unwrap_or_else(|| {
        vec![
            "scan".to_string(),
            "enrich".to_string(),
            "posters".to_string(),
            "nfo".to_string(),
            "duplicates".to_string(),
            "normalize".to_string(),
            "tags".to_string(),
        ]
    });
    let mut results = serde_json::Map::new();
    let mut total_updated = 0u64;
    let mut errors: Vec<String> = Vec::new();

    // --- Enrich metadata + poster sync + NFO write-back ---
    if requested
        .iter()
        .any(|t| t == "enrich" || t == "posters" || t == "nfo")
    {
        match crate::enrichment::run_library_enrichment(state.clone(), false).await {
            Ok(report) => {
                total_updated += report.metadata_updated as u64;
                results.insert(
                    "enrichment".to_string(),
                    serde_json::json!({
                        "status": "ok",
                        "items_scanned": report.items_scanned,
                        "metadata_updated": report.metadata_updated,
                        "metadata_items_enriched": report.metadata_items_enriched,
                        "posters_downloaded": report.posters_downloaded,
                        "sidecars_written": report.sidecars_written,
                    }),
                );
            }
            Err(e) => {
                errors.push(format!("enrichment: {}", e));
                results.insert(
                    "enrichment".to_string(),
                    serde_json::json!({ "status": "error", "error": e }),
                );
            }
        }
    }

    // --- Duplicate detection ---
    if requested.iter().any(|t| t == "duplicates") {
        match crate::duplicates::find_duplicates(state.clone(), Some("name_size".to_string())).await
        {
            Ok(report) => {
                results.insert(
                    "duplicates".to_string(),
                    serde_json::json!({
                        "status": "ok",
                        "groups_found": report.groups.len(),
                        "total_wasted_bytes": report.total_wasted_bytes,
                        "scanned_files": report.scanned_files,
                    }),
                );
            }
            Err(e) => {
                errors.push(format!("duplicates: {}", e));
                results.insert(
                    "duplicates".to_string(),
                    serde_json::json!({ "status": "error", "error": e }),
                );
            }
        }
    }

    // --- Source health check ---
    if requested.iter().any(|t| t == "scan") {
        match check_sources(state.clone()).await {
            Ok(report) => {
                results.insert("sources".to_string(), report);
            }
            Err(e) => {
                errors.push(format!("sources: {}", e));
                results.insert(
                    "sources".to_string(),
                    serde_json::json!({ "status": "error", "error": e }),
                );
            }
        }
    }

    Ok(serde_json::json!({
        "type": "ai_library_manage",
        "status": if errors.is_empty() { "success" } else { "partial" },
        "tasks_run": requested,
        "total_updated": total_updated,
        "results": results,
        "errors": errors,
    }))
}

#[tauri::command]
pub fn set_ai_model(state: State<AppState>, model: String) -> Result<(), String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    db.set_setting_data("ai_model", &model)
        .map_err(|e| e.to_string())
}
