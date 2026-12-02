//! Local intro / credits detection.
//!
//! Heuristic, fully on-device: ffmpeg samples the head and tail of the
//! file with the `blackdetect` and `silencedetect` filters. Broadcast
//! intros are bracketed by black frames and (usually) a quiet dip; end
//! credits begin with a long black or near-silent stretch near the tail.
//! The pure segment logic below turns those detections into skip
//! segments with a confidence; it never claims certainty — the player
//! offers the skip, the user decides.
//!
//! The command is bounded: short head/tail windows and a hard timeout,
//! run on a blocking thread so the UI never waits on ffmpeg.

use serde::Serialize;
use serde_json::{json, Value};
use std::process::Command;
use std::time::Duration;

#[derive(Debug, Clone, Serialize)]
pub struct SkipSegment {
    pub kind: String,
    #[serde(rename = "startSeconds")]
    pub start_seconds: f64,
    #[serde(rename = "endSeconds")]
    pub end_seconds: f64,
    pub confidence: f64,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Detection {
    pub start: f64,
    pub end: f64,
}

const HEAD_WINDOW_SECONDS: f64 = 300.0;
const TAIL_WINDOW_SECONDS: f64 = 300.0;
const MIN_INTRO_SECONDS: f64 = 5.0;
const MAX_INTRO_SECONDS: f64 = 240.0;

/// Parse `black_start:12.3 black_end:14.0 black_duration:1.7` lines (and
/// the silence equivalents) out of ffmpeg's stderr.
pub fn parse_detections(stderr: &str, kind: &str) -> Vec<Detection> {
    let start_key = format!("{kind}_start:");
    let end_key = format!("{kind}_end:");
    // ffmpeg prints blackdetect values attached (`black_start:12.5`) but
    // silencedetect pads them (`silence_start: 13.0`) — normalise first.
    let normalized = stderr
        .replace(&format!("{start_key} "), &start_key)
        .replace(&format!("{end_key} "), &end_key);
    let mut detections = Vec::new();
    let mut pending_start: Option<f64> = None;
    for token in normalized.split(|c: char| c.is_whitespace() || c == '[' || c == ']') {
        if let Some(value) = token.strip_prefix(&start_key) {
            pending_start = value.parse::<f64>().ok();
        } else if let Some(value) = token.strip_prefix(&end_key) {
            if let (Some(start), Ok(end)) = (pending_start.take(), value.parse::<f64>()) {
                if end > start {
                    detections.push(Detection { start, end });
                }
            }
        }
    }
    detections
}

fn overlaps(a: &Detection, b: &Detection) -> bool {
    a.start <= b.end && b.start <= a.end
}

/// Pure heuristic: given the file duration and the head/tail detections
/// (times relative to each window's start), produce skip segments.
///
/// - Intro: the last head black frame that a silence overlaps, ending
///   between MIN/MAX intro bounds — the classic "fade to black, theme
///   ends" boundary. Confidence rises when silence confirms the cut.
/// - Credits: the first tail black stretch of ≥ 3 s (or silence of ≥ 5 s)
///   in the final window; its start is the credits start.
pub fn segments_from_detections(
    duration: f64,
    head_blacks: &[Detection],
    head_silences: &[Detection],
    tail_blacks: &[Detection],
    tail_silences: &[Detection],
) -> Vec<SkipSegment> {
    let mut segments = Vec::new();
    if duration <= 0.0 {
        return segments;
    }

    let head_limit = HEAD_WINDOW_SECONDS.min(duration * 0.25);
    let mut intro_end: Option<(f64, f64)> = None; // (end, confidence)
    for black in head_blacks {
        if black.start > head_limit
            || black.end < MIN_INTRO_SECONDS
            || black.end > MAX_INTRO_SECONDS
        {
            continue;
        }
        let confirmed = head_silences.iter().any(|s| overlaps(s, black));
        let confidence = if confirmed { 0.9 } else { 0.6 };
        if intro_end.map(|(end, _)| black.end > end).unwrap_or(true) {
            intro_end = Some((black.end, confidence));
        }
    }
    if let Some((end, confidence)) = intro_end {
        segments.push(SkipSegment {
            kind: "intro".to_string(),
            start_seconds: 0.0,
            end_seconds: end,
            confidence,
        });
    }

    let tail_offset = (duration - TAIL_WINDOW_SECONDS.min(duration * 0.25)).max(0.0);
    let mut credits_start: Option<(f64, f64)> = None;
    for black in tail_blacks {
        if black.end - black.start < 3.0 {
            continue;
        }
        let start = tail_offset + black.start;
        if start < duration * 0.7 {
            continue;
        }
        let confirmed = tail_silences.iter().any(|s| overlaps(s, black));
        let confidence = if confirmed { 0.85 } else { 0.6 };
        if credits_start.map(|(s, _)| start < s).unwrap_or(true) {
            credits_start = Some((start, confidence));
        }
    }
    if credits_start.is_none() {
        for silence in tail_silences {
            if silence.end - silence.start < 5.0 {
                continue;
            }
            let start = tail_offset + silence.start;
            if start < duration * 0.7 {
                continue;
            }
            credits_start = Some((start, 0.5));
            break;
        }
    }
    if let Some((start, confidence)) = credits_start {
        segments.push(SkipSegment {
            kind: "credits".to_string(),
            start_seconds: start,
            end_seconds: duration,
            confidence,
        });
    }
    segments
}

fn tool_path(name: &str) -> String {
    crate::media_tools::resolve_executable(name)
        .to_string_lossy()
        .to_string()
}

fn probe_duration(file_path: &str) -> Result<f64, String> {
    let out = Command::new(tool_path("ffprobe"))
        .args([
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "csv=p=0",
            file_path,
        ])
        .output()
        .map_err(|e| format!("ffprobe failed: {e}"))?;
    String::from_utf8_lossy(&out.stdout)
        .trim()
        .parse::<f64>()
        .map_err(|_| "Could not determine video duration".to_string())
}

fn run_detection(file_path: &str, start: f64, window: f64) -> (Vec<Detection>, Vec<Detection>) {
    let out = Command::new(tool_path("ffmpeg"))
        .args([
            "-hide_banner",
            "-ss",
            &start.to_string(),
            "-i",
            file_path,
            "-t",
            &window.to_string(),
            "-vf",
            "blackdetect=d=0.5:pix_th=0.10",
            "-af",
            "silencedetect=n=-50dB:d=1.5",
            "-f",
            "null",
            "-",
        ])
        .output();
    match out {
        Ok(out) => {
            let stderr = String::from_utf8_lossy(&out.stderr).to_string();
            (
                parse_detections(&stderr, "black"),
                parse_detections(&stderr, "silence"),
            )
        }
        Err(_) => (Vec::new(), Vec::new()),
    }
}

fn detect_blocking(file_path: &str) -> Result<Value, String> {
    let duration = probe_duration(file_path)?;
    if duration < 60.0 {
        return Ok(json!({
            "status": "success",
            "durationSeconds": duration,
            "segments": [],
            "message": "Too short for intro/credits detection.",
        }));
    }
    let head_window = HEAD_WINDOW_SECONDS.min(duration * 0.25);
    let (head_blacks, head_silences) = run_detection(file_path, 0.0, head_window);
    let tail_window = TAIL_WINDOW_SECONDS.min(duration * 0.25);
    let tail_start = (duration - tail_window).max(0.0);
    let (tail_blacks, tail_silences) = run_detection(file_path, tail_start, tail_window);
    let segments = segments_from_detections(
        duration,
        &head_blacks,
        &head_silences,
        &tail_blacks,
        &tail_silences,
    );
    Ok(json!({
        "status": "success",
        "durationSeconds": duration,
        "segments": segments,
    }))
}

/// Detect intro/credits segments for one file. Bounded by a hard
/// timeout; the caller runs passes over many items as a background loop.
#[tauri::command]
pub async fn detect_skip_segments(file_path: String) -> Result<Value, String> {
    let owned = file_path.clone();
    let task = tauri::async_runtime::spawn_blocking(move || detect_blocking(&owned));
    match tokio::time::timeout(Duration::from_secs(180), task).await {
        Ok(Ok(result)) => result,
        Ok(Err(e)) => Err(format!("Skip detection failed: {e}")),
        Err(_) => Ok(json!({
            "status": "error",
            "message": "Skip detection timed out.",
            "segments": [],
        })),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn det(start: f64, end: f64) -> Detection {
        Detection { start, end }
    }

    #[test]
    fn parses_black_and_silence_lines() {
        let stderr = "[blackdetect @ 0x1] black_start:12.5 black_end:14 black_duration:1.5\n[silencedetect @ 0x2] silence_start: 13.0\nsilence_end: 15.25 | silence_duration: 2.25";
        // blackdetect tokens carry no spaces after the colon.
        let blacks = parse_detections(stderr, "black");
        assert_eq!(blacks, vec![det(12.5, 14.0)]);
        let silences = parse_detections(stderr, "silence");
        assert_eq!(silences, vec![det(13.0, 15.25)]);
    }

    #[test]
    fn intro_needs_a_plausible_boundary() {
        let segments =
            segments_from_detections(3600.0, &[det(40.0, 42.0)], &[det(41.0, 43.0)], &[], &[]);
        assert_eq!(segments.len(), 1);
        assert_eq!(segments[0].kind, "intro");
        assert_eq!(segments[0].end_seconds, 42.0);
        assert!(segments[0].confidence >= 0.9);
        // A black frame at 2 s is a leader, not an intro boundary.
        let none = segments_from_detections(3600.0, &[det(0.5, 2.0)], &[], &[], &[]);
        assert!(none.is_empty());
    }

    #[test]
    fn credits_come_from_the_tail_window() {
        let segments =
            segments_from_detections(3600.0, &[], &[], &[det(120.0, 130.0)], &[det(118.0, 140.0)]);
        assert_eq!(segments.len(), 1);
        assert_eq!(segments[0].kind, "credits");
        // Tail window starts at 3600 - 300 = 3300; +120 = 3420.
        assert_eq!(segments[0].start_seconds, 3420.0);
        assert_eq!(segments[0].end_seconds, 3600.0);
    }

    #[test]
    fn short_files_have_no_segments() {
        assert!(segments_from_detections(0.0, &[], &[], &[], &[]).is_empty());
    }
}
