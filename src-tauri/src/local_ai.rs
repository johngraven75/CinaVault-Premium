// CinaVault Premium — local AI provider (Ollama).
//
// The out-of-the-box chat agent. It runs a free, open-weight, uncensored
// (abliterated) vision + thinking model on the user's own PC through
// Ollama — no account, no API key, no credits. The Hugging Face router
// stays available as an alternative when a token is configured (see
// ai.rs::ai_inference for the routing), but it is no longer the default:
// free HF accounts get $0 monthly Inference credits, so the router can
// never be the free out-of-the-box path.
//
// Model: huihui_ai/qwen3-vl-abliterated:8b-thinking
//   * Uncensored: abliterated build of Qwen3-VL-8B-Thinking (the publisher
//     abliterated the text stack; the vision stack is the base model's).
//   * Vision: Qwen3-VL — text + image input, 256K context.
//   * Thinking: the Qwen3-VL "Thinking" reasoning edition.
//   * Tool calling: the Ollama registry lists this family as tool-capable,
//     which the web tools below rely on.
//   Verified against the live Ollama registry (ollama.com /
//   registry.ollama.com, huihui_ai/qwen3-vl-abliterated tags page): the
//   :8b-thinking tag exists, digest bda3299c5a28, 6.1 GB download — the
//   same digest as :8b and :latest. The publisher asks for Ollama
//   v0.12.7 or later.
//   The weights are NOT bundled in the installer: 6.1 GB would multiply
//   the installer size ~40x and a single asset that large exceeds
//   GitHub's 2 GiB per-asset release limit. Instead the model is pulled
//   automatically on first use (local_ai_pull) with progress, cancel, and
//   resume — Ollama keeps completed layers, so re-running a pull resumes
//   where it stopped.
//
// Web access is an APP-layer capability, not a model trait: the chat loop
// below offers the model two tools, web_search and web_fetch, and the app
// runs them (DuckDuckGo's keyless HTML endpoint for search, a plain GET +
// HTML-to-text for fetch). The model itself never browses.

use serde::Serialize;
use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use tauri::ipc::Channel;

pub const OLLAMA_BASE_URL: &str = "http://127.0.0.1:11434";
pub const DEFAULT_LOCAL_MODEL: &str = "huihui_ai/qwen3-vl-abliterated:8b-thinking";
/// Registry-listed download size of the default model, in GB.
pub const LOCAL_MODEL_DOWNLOAD_GB: f64 = 6.1;

/// Plain-words message used when Ollama itself is not running. The user
/// asked for a free local agent; without Ollama there is nothing to run
/// it on, so the app must say exactly that instead of hanging.
pub const OLLAMA_UNAVAILABLE_MESSAGE: &str = "The free local AI runs through Ollama, which isn't running on this PC. Install Ollama free from https://ollama.com and open it, then ask again — CinaVault downloads the AI model automatically. (Or add a Hugging Face token in AI Configure to use the cloud model instead.)";

/// Plain-words message used when Ollama runs but the model is not
/// downloaded yet. The frontend treats this as a cue to pull with
/// progress and retry; a direct caller still gets an honest explanation.
pub const LOCAL_MODEL_MISSING_MESSAGE: &str = "The free local AI model isn't downloaded yet. It downloads automatically the first time you use the assistant (about 6.1 GB, one time only).";

const MAX_TOOL_ROUNDS: usize = 4;
const MAX_WEB_TEXT_CHARS: usize = 8_000;

static PULL_CANCELLED: AtomicBool = AtomicBool::new(false);

#[derive(Debug, Clone)]
pub struct LocalAiProbe {
    pub reachable: bool,
    pub model_installed: bool,
    pub models: Vec<String>,
}

fn http_client(timeout: Duration) -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(timeout)
        .build()
        .map_err(|e| e.to_string())
}

/// True for the tag spellings that all name the same registry digest:
/// the explicit thinking tag, the plain size tag, and :latest.
fn is_default_model_name(name: &str) -> bool {
    matches!(
        name,
        "huihui_ai/qwen3-vl-abliterated:8b-thinking"
            | "huihui_ai/qwen3-vl-abliterated:8b"
            | "huihui_ai/qwen3-vl-abliterated:latest"
            | "huihui_ai/qwen3-vl-abliterated"
    )
}

/// Probe Ollama: is it running, and is the default model installed?
/// A short timeout keeps the check from ever stalling the chat path.
pub async fn probe() -> LocalAiProbe {
    let unreachable = LocalAiProbe {
        reachable: false,
        model_installed: false,
        models: Vec::new(),
    };
    let client = match http_client(Duration::from_secs(2)) {
        Ok(client) => client,
        Err(_) => return unreachable,
    };
    let response = match client
        .get(format!("{OLLAMA_BASE_URL}/api/tags"))
        .send()
        .await
    {
        Ok(response) if response.status().is_success() => response,
        _ => return unreachable,
    };
    let data: Value = match response.json().await {
        Ok(data) => data,
        Err(_) => return unreachable,
    };
    let models: Vec<String> = data
        .get("models")
        .and_then(|m| m.as_array())
        .map(|entries| {
            entries
                .iter()
                .filter_map(|entry| {
                    entry
                        .get("name")
                        .and_then(|n| n.as_str())
                        .map(str::to_string)
                })
                .collect()
        })
        .unwrap_or_default();
    let model_installed = models.iter().any(|name| is_default_model_name(name));
    LocalAiProbe {
        reachable: true,
        model_installed,
        models,
    }
}

#[tauri::command]
pub async fn local_ai_status() -> Result<Value, String> {
    let probe = probe().await;
    Ok(json!({
        "reachable": probe.reachable,
        "modelInstalled": probe.model_installed,
        "model": DEFAULT_LOCAL_MODEL,
        "models": probe.models,
        "downloadGb": LOCAL_MODEL_DOWNLOAD_GB,
        "baseUrl": OLLAMA_BASE_URL,
    }))
}

#[derive(Debug, Clone, Serialize)]
pub struct PullProgress {
    pub status: String,
    pub percent: Option<f64>,
    pub completed: Option<u64>,
    pub total: Option<u64>,
}

/// Pull the default model, streaming progress to the frontend channel.
/// Progress events carry Ollama's own status text plus byte counts; the
/// frontend turns them into a percentage. Cancelling drops the request —
/// Ollama keeps the layers it already fetched, so the next pull resumes
/// instead of starting over.
#[tauri::command]
pub async fn local_ai_pull(on_progress: Channel<PullProgress>) -> Result<Value, String> {
    PULL_CANCELLED.store(false, Ordering::SeqCst);
    let client = reqwest::Client::builder()
        .build()
        .map_err(|e| e.to_string())?;
    let mut response = client
        .post(format!("{OLLAMA_BASE_URL}/api/pull"))
        .json(&json!({ "model": DEFAULT_LOCAL_MODEL, "stream": true }))
        .send()
        .await
        .map_err(|e| format!("Could not reach Ollama to download the model: {e}"))?;
    if !response.status().is_success() {
        let status = response.status();
        let body = response.text().await.unwrap_or_default();
        return Err(format!(
            "Ollama refused the model download (HTTP {status}): {body}"
        ));
    }
    let mut buffer = String::new();
    loop {
        if PULL_CANCELLED.load(Ordering::SeqCst) {
            return Ok(json!({ "status": "cancelled", "model": DEFAULT_LOCAL_MODEL }));
        }
        let chunk = response
            .chunk()
            .await
            .map_err(|e| format!("Model download interrupted: {e}"))?;
        let Some(chunk) = chunk else { break };
        buffer.push_str(&String::from_utf8_lossy(&chunk));
        while let Some(newline) = buffer.find('\n') {
            let line: String = buffer.drain(..=newline).collect();
            let line = line.trim();
            if line.is_empty() {
                continue;
            }
            let event: Value = match serde_json::from_str(line) {
                Ok(event) => event,
                Err(_) => continue,
            };
            if let Some(error) = event.get("error").and_then(|e| e.as_str()) {
                return Err(format!("Ollama could not download the model: {error}"));
            }
            let total = event.get("total").and_then(|v| v.as_u64());
            let completed = event.get("completed").and_then(|v| v.as_u64());
            let percent = match (total, completed) {
                (Some(total), Some(completed)) if total > 0 => {
                    Some((completed as f64 / total as f64) * 100.0)
                }
                _ => None,
            };
            let _ = on_progress.send(PullProgress {
                status: event
                    .get("status")
                    .and_then(|s| s.as_str())
                    .unwrap_or("downloading")
                    .to_string(),
                percent,
                completed,
                total,
            });
        }
    }
    if PULL_CANCELLED.load(Ordering::SeqCst) {
        return Ok(json!({ "status": "cancelled", "model": DEFAULT_LOCAL_MODEL }));
    }
    let probe = probe().await;
    if probe.model_installed {
        Ok(json!({ "status": "success", "model": DEFAULT_LOCAL_MODEL }))
    } else {
        Err("The model download ended but the model is not installed. Try again — the download resumes where it stopped.".to_string())
    }
}

#[tauri::command]
pub fn local_ai_pull_cancel() -> Result<(), String> {
    PULL_CANCELLED.store(true, Ordering::SeqCst);
    Ok(())
}

// ── Model registry (config-driven) ──────────────────────────────────────
//
// The provider reads its model from this registry, mirroring
// src/services/modelRegistry.ts (tests pin the two to the same default
// id). Adding or swapping a model is a registry edit: id, display name,
// capabilities (vision / thinking / tools) and download size. The first
// entry is the out-of-the-box default.

#[derive(Debug, Clone, Serialize)]
pub struct LocalModelEntry {
    pub id: &'static str,
    #[serde(rename = "displayName")]
    pub display_name: &'static str,
    pub vision: bool,
    pub thinking: bool,
    pub tools: bool,
    #[serde(rename = "downloadGb")]
    pub download_gb: f64,
    pub notes: &'static str,
}

pub fn model_registry() -> Vec<LocalModelEntry> {
    vec![
        LocalModelEntry {
            id: "huihui_ai/qwen3-vl-abliterated:8b-thinking",
            display_name: "Qwen3-VL 8B Thinking (abliterated)",
            vision: true,
            thinking: true,
            tools: true,
            download_gb: 6.1,
            notes: "Default. Free, open-weight, uncensored (abliterated) — vision, thinking and tool calling in one model; verified on the Ollama registry.",
        },
        LocalModelEntry {
            id: "huihui_ai/qwen2.5-abliterated:7b",
            display_name: "Qwen2.5 7B (abliterated)",
            vision: false,
            thinking: false,
            tools: true,
            download_gb: 4.7,
            notes: "Text-only fallback for machines that cannot run the vision build. No poster/vision features while this is the active model.",
        },
    ]
}

pub fn default_model_entry() -> LocalModelEntry {
    model_registry()
        .into_iter()
        .next()
        .expect("registry always has a default entry")
}

#[tauri::command]
pub fn local_ai_models() -> Result<Value, String> {
    let entries = model_registry();
    Ok(json!({
        "default": default_model_entry().id,
        "models": entries,
    }))
}

// ── Embeddings (semantic search) ────────────────────────────────────────

/// Embed texts with the local model via Ollama's /api/embed endpoint.
/// Returns the same structured shape as the chat path: on failure a
/// status:"error" value with a machine-readable code
/// (ollama_unavailable / local_model_missing) instead of an Err, so the
/// frontend degrades to plain text search without parsing prose.
#[tauri::command]
pub async fn local_ai_embed(inputs: Vec<String>) -> Result<Value, String> {
    let probe = probe().await;
    if !probe.reachable {
        return Ok(json!({
            "status": "error",
            "code": "ollama_unavailable",
            "message": OLLAMA_UNAVAILABLE_MESSAGE,
        }));
    }
    if !probe.model_installed {
        return Ok(json!({
            "status": "error",
            "code": "local_model_missing",
            "message": LOCAL_MODEL_MISSING_MESSAGE,
        }));
    }
    if inputs.is_empty() {
        return Ok(json!({ "status": "success", "model": DEFAULT_LOCAL_MODEL, "embeddings": [] }));
    }
    let client = http_client(Duration::from_secs(120))?;
    let response = client
        .post(format!("{OLLAMA_BASE_URL}/api/embed"))
        .json(&json!({ "model": DEFAULT_LOCAL_MODEL, "input": inputs }))
        .send()
        .await
        .map_err(|e| format!("Embedding request failed: {e}"))?;
    if !response.status().is_success() {
        let status = response.status();
        let body = response.text().await.unwrap_or_default();
        return Ok(json!({
            "status": "error",
            "code": "embed_failed",
            "message": format!("Ollama could not embed the text (HTTP {status}): {body}"),
        }));
    }
    let data: Value = response.json().await.map_err(|e| e.to_string())?;
    let embeddings = data.get("embeddings").cloned().unwrap_or_else(|| json!([]));
    Ok(json!({
        "status": "success",
        "model": DEFAULT_LOCAL_MODEL,
        "embeddings": embeddings,
    }))
}

// ── Web tools (app layer) ────────────────────────────────────────────────

fn web_tool_definitions() -> Value {
    json!([
        {
            "type": "function",
            "function": {
                "name": "web_search",
                "description": "Search the web for current or external information. Returns the top results with titles, URLs and snippets.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "query": { "type": "string", "description": "The search query." }
                    },
                    "required": ["query"]
                }
            }
        },
        {
            "type": "function",
            "function": {
                "name": "web_fetch",
                "description": "Fetch a web page and return its readable text. Use after web_search to read a result in full.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "url": { "type": "string", "description": "The http(s) URL to fetch." }
                    },
                    "required": ["url"]
                }
            }
        }
    ])
}

fn percent_encode(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for byte in text.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(byte as char)
            }
            _ => out.push_str(&format!("%{byte:02X}")),
        }
    }
    out
}

fn percent_decode(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(hex) = std::str::from_utf8(&bytes[i + 1..i + 3]) {
                if let Ok(value) = u8::from_str_radix(hex, 16) {
                    out.push(value);
                    i += 3;
                    continue;
                }
            }
        }
        out.push(if bytes[i] == b'+' { b' ' } else { bytes[i] });
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

/// Find `needle` in `haystack` at or after `from`, comparing ASCII letters
/// case-insensitively. Indices are always into the original string, so
/// they stay valid for slicing (unlike a lowercased copy, whose byte
/// length can differ on non-ASCII text).
fn find_ascii_ci(haystack: &str, needle: &str, from: usize) -> Option<usize> {
    let h = haystack.as_bytes();
    let n = needle.as_bytes();
    if n.is_empty() || from > h.len() {
        return None;
    }
    let mut i = from;
    while i + n.len() <= h.len() {
        if h[i..i + n.len()]
            .iter()
            .zip(n.iter())
            .all(|(a, b)| a.eq_ignore_ascii_case(b))
        {
            return Some(i);
        }
        i += 1;
    }
    None
}

/// Strip HTML down to readable text: drop script/style bodies, turn tags
/// into spaces, decode the common entities, collapse whitespace.
fn html_to_text(html: &str) -> String {
    let mut kept = String::with_capacity(html.len());
    let mut rest = html;
    loop {
        let script = find_ascii_ci(rest, "<script", 0);
        let style = find_ascii_ci(rest, "<style", 0);
        let (start, close) = match (script, style) {
            (Some(a), Some(b)) => {
                if a < b {
                    (a, "</script>")
                } else {
                    (b, "</style>")
                }
            }
            (Some(a), None) => (a, "</script>"),
            (None, Some(b)) => (b, "</style>"),
            (None, None) => break,
        };
        kept.push_str(&rest[..start]);
        kept.push(' ');
        match find_ascii_ci(rest, close, start) {
            Some(end) => {
                rest = &rest[end + close.len()..];
            }
            None => {
                rest = "";
                break;
            }
        }
    }
    kept.push_str(rest);

    let mut text = String::with_capacity(kept.len());
    let mut in_tag = false;
    for ch in kept.chars() {
        match ch {
            '<' => {
                in_tag = true;
                text.push(' ');
            }
            '>' => in_tag = false,
            _ => {
                if !in_tag {
                    text.push(ch);
                }
            }
        }
    }
    let text = text
        .replace("&nbsp;", " ")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&#x27;", "'");
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn truncate_chars(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        return text.to_string();
    }
    let mut out: String = text.chars().take(max).collect();
    out.push_str("… [truncated]");
    out
}

/// Keyless web search through DuckDuckGo's HTML endpoint. Parses the
/// result anchors and snippets out of the page; if the layout ever
/// changes, this returns an honest error instead of junk.
async fn web_search(query: &str) -> Result<String, String> {
    let query = query.trim();
    if query.is_empty() {
        return Err("web_search needs a query".to_string());
    }
    let client = http_client(Duration::from_secs(20))?;
    let html = client
        .get(format!(
            "https://html.duckduckgo.com/html/?q={}",
            percent_encode(query)
        ))
        .header(
            "User-Agent",
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) CinaVaultPremium/2.1",
        )
        .send()
        .await
        .map_err(|e| format!("Web search request failed: {e}"))?
        .text()
        .await
        .map_err(|e| format!("Web search response failed: {e}"))?;

    let mut results = Vec::new();
    let mut rest = html.as_str();
    while results.len() < 5 {
        let Some(a_pos) = rest.find("result__a") else {
            break;
        };
        let anchor = &rest[a_pos..];
        let Some(href_start) = anchor.find("href=\"") else {
            break;
        };
        let after_href = &anchor[href_start + 6..];
        let Some(href_end) = after_href.find('"') else {
            break;
        };
        let href = &after_href[..href_end];
        let Some(tag_end) = after_href.find('>') else {
            break;
        };
        let after_tag = &after_href[tag_end + 1..];
        let Some(close) = after_tag.find("</a>") else {
            break;
        };
        let title = html_to_text(&after_tag[..close]);
        // The target URL hides in DuckDuckGo's uddg redirect parameter.
        let url = match href.find("uddg=") {
            Some(start) => {
                let raw = &href[start + 5..];
                let raw = raw.split('&').next().unwrap_or(raw);
                percent_decode(raw)
            }
            None if href.starts_with("http") => href.to_string(),
            None => String::new(),
        };
        let snippet = match after_tag[close..].find("result__snippet") {
            Some(s_pos) => {
                let snip = &after_tag[close + s_pos..];
                match snip.find('>') {
                    Some(gt) => {
                        let body = &snip[gt + 1..];
                        let end = body.find("</a>").unwrap_or(body.len().min(600));
                        html_to_text(&body[..end])
                    }
                    None => String::new(),
                }
            }
            None => String::new(),
        };
        if !title.is_empty() && !url.is_empty() {
            results.push(format!("{}. {title}\n{url}\n{snippet}", results.len() + 1));
        }
        rest = after_tag;
    }
    if results.is_empty() {
        return Err(
            "Web search returned no readable results (the search service may be rate-limiting or its page layout changed). Try again in a moment."
                .to_string(),
        );
    }
    Ok(results.join("\n\n"))
}

async fn web_fetch(url: &str) -> Result<String, String> {
    let url = url.trim();
    if !url.starts_with("http://") && !url.starts_with("https://") {
        return Err("web_fetch only fetches http(s) URLs".to_string());
    }
    let client = http_client(Duration::from_secs(25))?;
    let response = client
        .get(url)
        .header(
            "User-Agent",
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) CinaVaultPremium/2.1",
        )
        .send()
        .await
        .map_err(|e| format!("Web fetch failed: {e}"))?;
    if !response.status().is_success() {
        return Err(format!("Web fetch returned HTTP {}", response.status()));
    }
    let body = response
        .text()
        .await
        .map_err(|e| format!("Web fetch response failed: {e}"))?;
    let text = html_to_text(&body);
    if text.is_empty() {
        return Err("The page had no readable text".to_string());
    }
    Ok(truncate_chars(&text, MAX_WEB_TEXT_CHARS))
}

async fn run_web_tool(name: &str, arguments: &Value) -> String {
    let args: Value = if arguments.is_string() {
        serde_json::from_str(arguments.as_str().unwrap_or("{}")).unwrap_or(json!({}))
    } else {
        arguments.clone()
    };
    let result = match name {
        "web_search" => web_search(args.get("query").and_then(|q| q.as_str()).unwrap_or("")).await,
        "web_fetch" => web_fetch(args.get("url").and_then(|u| u.as_str()).unwrap_or("")).await,
        other => Err(format!("Unknown tool {other}")),
    };
    match result {
        Ok(text) => text,
        Err(error) => format!("Tool error: {error}"),
    }
}

// ── Chat ─────────────────────────────────────────────────────────────────

const LOCAL_SYSTEM_PROMPT: &str = "You are CinaVault Premium's AI assistant, running locally on the user's own computer as a free, open-weight model (no account, no cloud). Answer directly, concisely and practically — help with media server operations, metadata, posters, diagnostics and general questions. You have two web tools: web_search finds current or external information, and web_fetch reads a page in full. Use them whenever an answer needs information you do not have or that may have changed. You do not browse yourself — the app runs the tools and hands you the results. If a web tool fails, say what you could not check instead of guessing.";

/// Extract the base64 payload from a data: URL, if that is what we got.
fn image_base64_from_data_url(url: &str) -> Option<String> {
    let rest = url.strip_prefix("data:")?;
    let (_, payload) = rest.split_once(";base64,")?;
    let payload = payload.trim();
    if payload.is_empty() {
        None
    } else {
        Some(payload.to_string())
    }
}

/// Thinking models sometimes leave a <think> block inside content when a
/// server does not split it out; Ollama normally reports it separately,
/// but never speak raw reasoning tags to the user.
fn strip_think_block(content: &str) -> String {
    let trimmed = content.trim();
    if let Some(start) = trimmed.find("<think>") {
        if let Some(end) = trimmed.find("</think>") {
            let before = &trimmed[..start];
            let after = &trimmed[end + "</think>".len()..];
            return format!("{before}{after}").trim().to_string();
        }
    }
    trimmed.to_string()
}

/// Chat with the local model, running the web tool loop when the model
/// asks for it. Returns the same JSON shape ai_inference has always
/// returned ({status, model, message, ...}) so existing callers keep
/// working. Provider problems come back as {status:"error", code:...}
/// values, never as hangs.
pub async fn chat(input: &str, image_url: Option<&str>) -> Result<Value, String> {
    let probe = probe().await;
    if !probe.reachable {
        return Ok(json!({
            "status": "error",
            "code": "ollama_unavailable",
            "message": OLLAMA_UNAVAILABLE_MESSAGE,
            "model": DEFAULT_LOCAL_MODEL,
            "provider": "local",
        }));
    }
    if !probe.model_installed {
        return Ok(json!({
            "status": "error",
            "code": "local_model_missing",
            "message": LOCAL_MODEL_MISSING_MESSAGE,
            "model": DEFAULT_LOCAL_MODEL,
            "provider": "local",
        }));
    }

    let client = http_client(Duration::from_secs(300))?;
    let mut user_message = json!({ "role": "user", "content": input });
    if let Some(image) = image_url.and_then(image_base64_from_data_url) {
        user_message["images"] = json!([image]);
    }
    let mut messages = vec![
        json!({ "role": "system", "content": LOCAL_SYSTEM_PROMPT }),
        user_message,
    ];
    let mut tools_used: Vec<String> = Vec::new();

    for _round in 0..=MAX_TOOL_ROUNDS {
        let response = client
            .post(format!("{OLLAMA_BASE_URL}/api/chat"))
            .json(&json!({
                "model": DEFAULT_LOCAL_MODEL,
                "messages": messages,
                "tools": web_tool_definitions(),
                "stream": false,
                "options": { "num_predict": 1024 },
            }))
            .send()
            .await
            .map_err(|e| format!("Local AI request failed: {e}"))?;
        if !response.status().is_success() {
            let status = response.status();
            let body = response.text().await.unwrap_or_default();
            return Ok(json!({
                "status": "error",
                "code": status.as_u16(),
                "message": format!("The local AI model returned HTTP {status}: {}", truncate_chars(&body, 200)),
                "model": DEFAULT_LOCAL_MODEL,
                "provider": "local",
            }));
        }
        let data: Value = response.json().await.map_err(|e| e.to_string())?;
        let message = data.get("message").cloned().unwrap_or(json!({}));
        let tool_calls = message
            .get("tool_calls")
            .and_then(|calls| calls.as_array())
            .cloned()
            .unwrap_or_default();
        if tool_calls.is_empty() {
            let content = message
                .get("content")
                .and_then(|c| c.as_str())
                .unwrap_or_default();
            return Ok(json!({
                "status": "success",
                "provider": "local",
                "model": DEFAULT_LOCAL_MODEL,
                "message": strip_think_block(content),
                "tools_used": tools_used,
                "result": data,
            }));
        }
        messages.push(message);
        for call in &tool_calls {
            let function = call.get("function").cloned().unwrap_or(json!({}));
            let name = function
                .get("name")
                .and_then(|n| n.as_str())
                .unwrap_or_default()
                .to_string();
            let arguments = function.get("arguments").cloned().unwrap_or(json!({}));
            tools_used.push(name.clone());
            let output = run_web_tool(&name, &arguments).await;
            messages.push(json!({ "role": "tool", "content": output }));
        }
    }
    Ok(json!({
        "status": "error",
        "code": "tool_rounds_exceeded",
        "message": "The local AI kept asking for web lookups without reaching an answer. Try a more specific question.",
        "model": DEFAULT_LOCAL_MODEL,
        "provider": "local",
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_model_tag_spellings_match() {
        assert!(is_default_model_name(
            "huihui_ai/qwen3-vl-abliterated:8b-thinking"
        ));
        assert!(is_default_model_name("huihui_ai/qwen3-vl-abliterated:8b"));
        assert!(is_default_model_name(
            "huihui_ai/qwen3-vl-abliterated:latest"
        ));
        assert!(!is_default_model_name(
            "huihui_ai/qwen3-vl-abliterated:4b-thinking"
        ));
        assert!(!is_default_model_name("llama3.2:3b"));
    }

    #[test]
    fn html_to_text_strips_markup_scripts_and_entities() {
        let html = "<html><head><style>.a{color:red}</style><script>var x=1;</script></head>\
                    <body><h1>Hello &amp; welcome</h1><p>Some&nbsp;text</p></body></html>";
        let text = html_to_text(html);
        assert!(text.contains("Hello & welcome"), "got: {text}");
        assert!(text.contains("Some text"), "got: {text}");
        assert!(!text.contains("var x"), "script body leaked: {text}");
        assert!(!text.contains("color:red"), "style body leaked: {text}");
    }

    #[test]
    fn percent_codec_round_trips() {
        let encoded = percent_encode("star wars 1977 & more");
        assert_eq!(encoded, "star%20wars%201977%20%26%20more");
        assert_eq!(
            percent_decode("https%3A%2F%2Fexample.com%2Fa+b"),
            "https://example.com/a b"
        );
    }

    #[test]
    fn think_blocks_are_stripped_from_content() {
        assert_eq!(
            strip_think_block("<think>reasoning</think>The answer."),
            "The answer."
        );
        assert_eq!(strip_think_block("  plain answer  "), "plain answer");
    }

    #[test]
    fn data_url_images_extract_base64() {
        assert_eq!(
            image_base64_from_data_url("data:image/png;base64,iVBORw0KGgo="),
            Some("iVBORw0KGgo=".to_string())
        );
        assert_eq!(
            image_base64_from_data_url("https://example.com/x.png"),
            None
        );
    }

    #[test]
    fn registry_default_matches_the_provider_constant() {
        let entry = default_model_entry();
        assert_eq!(entry.id, DEFAULT_LOCAL_MODEL);
        assert!(entry.vision && entry.thinking && entry.tools);
        assert_eq!(entry.download_gb, LOCAL_MODEL_DOWNLOAD_GB);
        // Every registry id is unique — a duplicate would make model
        // resolution ambiguous.
        let registry = model_registry();
        let mut ids: Vec<&str> = registry.iter().map(|e| e.id).collect();
        ids.sort_unstable();
        ids.dedup();
        assert_eq!(ids.len(), registry.len());
    }
}
