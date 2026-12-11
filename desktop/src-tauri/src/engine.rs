//! The clip engine as a local sidecar.
//!
//! The engine is the tested Node pipeline (yt-dlp, Gemini, ffmpeg, face tracking) that lives in the
//! `web` package and ships compiled to `desktop/backend/` (and bundled in `engine-dist/`). Rather
//! than re-implement it in Rust, the desktop app spawns it as a child process on a private localhost
//! port and the Tauri job commands proxy HTTP to it. Settings and account credentials are passed as
//! environment variables matching `web/src/config.ts`.

use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::{Child, Command};
use std::sync::atomic::{AtomicBool, AtomicU16, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use serde_json::Value;

/// Holds the running engine so it can be restarted (settings/auth change) and killed (app exit).
#[derive(Default)]
pub struct Engine {
    pub port: AtomicU16,
    child: Mutex<Option<Child>>,
    ytdlp_checked: AtomicBool,
}

/// A free localhost port, chosen by binding to :0 and reading back the assignment.
fn free_port() -> u16 {
    TcpListener::bind("127.0.0.1:0")
        .ok()
        .and_then(|l| l.local_addr().ok())
        .map(|a| a.port())
        .unwrap_or(4321)
}

/// The Node executable to run the engine with. A bundled `node.exe` wins; otherwise `node` from PATH.
fn node_bin(resource_dir: &Path) -> PathBuf {
    let candidates = [
        resource_dir.join("node.exe"),
        PathBuf::from("../bin/node.exe"),
        PathBuf::from("../../bin/node.exe"),
    ];
    candidates
        .into_iter()
        .find(|p| p.exists())
        .unwrap_or_else(|| PathBuf::from("node"))
}

/// The engine entry script: `backend/server.js` bundled beside the app, or the repo copy in dev.
fn engine_entry(resource_dir: &Path) -> Option<PathBuf> {
    let candidates = [
        resource_dir.join("backend").join("server.js"),
        PathBuf::from("../backend/server.js"),
        PathBuf::from("../../backend/server.js"),
        PathBuf::from("../../../backend/server.js"),
    ];
    candidates.into_iter().find(|p| p.exists())
}

/// Directory containing bundled `ffmpeg.exe` / `yt-dlp.exe`, if present.
fn bin_dir(resource_dir: &Path) -> Option<PathBuf> {
    let candidates = [
        resource_dir.join("bin"),
        PathBuf::from("../bin"),
        PathBuf::from("../../bin"),
    ];
    candidates
        .into_iter()
        .find(|d| d.join("ffmpeg.exe").exists() || d.join("yt-dlp.exe").exists())
}

/// Keep a writable copy of `yt-dlp.exe` in `%APPDATA%/farmclip/bin` and self-update it once per run
/// in the background, because Program Files is read-only for normal users and YouTube changes often.
fn resolve_ytdlp(resource_dir: &Path, data_dir: &Path, checked: &AtomicBool) -> Option<PathBuf> {
    let bundled = bin_dir(resource_dir)
        .map(|d| d.join("yt-dlp.exe"))
        .filter(|p| p.exists())?;
    let user_copy = data_dir.join("bin").join("yt-dlp.exe");
    let target = if let Some(parent) = user_copy.parent() {
        if std::fs::create_dir_all(parent).is_ok() {
            if !user_copy.exists() {
                let _ = std::fs::copy(&bundled, &user_copy);
            }
            if user_copy.exists() {
                user_copy
            } else {
                bundled
            }
        } else {
            bundled
        }
    } else {
        bundled
    };

    if !checked.swap(true, Ordering::Relaxed) {
        let mut updater = Command::new(&target);
        updater.arg("-U");
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            updater.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        }
        let _ = updater.spawn();
    }
    Some(target)
}

/// Resolve APP_ROOT so `models/face_detection_yunet_2023mar.onnx` exists in both packaged and dev runs.
fn resolve_app_root(resource_dir: &Path, entry: &Path, fallback: &Path) -> PathBuf {
    let model = "models/face_detection_yunet_2023mar.onnx";
    let mut candidates = vec![resource_dir.to_path_buf()];
    if let Some(base) = entry.parent().and_then(|p| p.parent()) {
        candidates.push(base.to_path_buf());
        candidates.push(base.join("engine-dist"));
        candidates.push(base.join("..").join("web"));
    }
    candidates
        .into_iter()
        .find(|dir| dir.join(model).exists())
        .unwrap_or_else(|| fallback.to_path_buf())
}

/// Resolve bundled `onnxruntime-node` in packaged builds (dev falls back to `node_modules`).
fn ort_dir(resource_dir: &Path, app_root: &Path) -> Option<PathBuf> {
    let candidates = [
        resource_dir.join("onnxruntime-node"),
        app_root.join("onnxruntime-node"),
        PathBuf::from("../node_modules/onnxruntime-node"),
        PathBuf::from("../../node_modules/onnxruntime-node"),
    ];
    candidates.into_iter().find(|p| p.exists())
}

/// Map the saved settings onto the engine's environment variable names (see web/src/config.ts).
fn settings_env(settings: &Value) -> Vec<(String, String)> {
    let mut env = Vec::new();
    let mut put = |k: &str, v: String| env.push((k.to_string(), v));
    let s = |key: &str| settings.get(key).and_then(Value::as_str).map(String::from);
    let n = |key: &str| settings.get(key).and_then(Value::as_i64);

    if let Some(v) = s("geminiApiKey") {
        put("GEMINI_API_KEY", v);
    }
    if let Some(v) = s("geminiModel").filter(|v| !v.trim().is_empty()) {
        put("GEMINI_MODEL", v);
    }
    if let Some(v) = n("outputHeight") {
        put("OUTPUT_HEIGHT", v.to_string());
    }
    if let Some(v) = n("clipsPerVideo") {
        put("CLIPS_PER_VIDEO", v.to_string());
    }
    if let Some(v) = n("minClipSeconds") {
        put("MIN_CLIP_SECONDS", v.to_string());
    }
    if let Some(v) = n("maxClipSeconds") {
        put("MAX_CLIP_SECONDS", v.to_string());
    }
    if let Some(v) = s("reframe") {
        put("REFRAME", v);
    }
    if let Some(v) = s("aspect") {
        put("OUTPUT_ASPECT", v);
    }
    if let Some(v) = s("encoder") {
        put("ENCODER", v);
    }
    if let Some(v) = s("captionTemplate") {
        put("CAPTION_TEMPLATE", v);
    }
    if let Some(v) = s("captionLanguage") {
        put("CAPTION_LANGUAGE", v);
    }
    if let Some(v) = s("captionTranslateTo") {
        put("CAPTION_TRANSLATE_TO", v);
    }
    if let Some(v) = settings.get("burnCaptions").and_then(Value::as_bool) {
        put("BURN_CAPTIONS", v.to_string());
    }
    if let Some(v) = s("outputDir") {
        put("OUTPUT_DIR", v);
    }
    env
}

impl Engine {
    /// The engine's base URL, e.g. http://127.0.0.1:49321. Empty until started.
    pub fn base(&self) -> String {
        format!("http://127.0.0.1:{}", self.port.load(Ordering::Relaxed))
    }

    /// Spawn (or respawn) the engine with the current settings and cloud credentials.
    pub fn start(
        &self,
        resource_dir: &Path,
        data_dir: &Path,
        settings: &Value,
        cloud_ai_url: Option<&str>,
        cloud_ai_token: Option<&str>,
    ) {
        self.stop();

        let Some(entry) = engine_entry(resource_dir) else {
            eprintln!("engine: server.js not found; clip commands will be unavailable");
            return;
        };
        let port = free_port();
        let node = node_bin(resource_dir);
        let engine_data = data_dir.join("engine");
        let _ = std::fs::create_dir_all(&engine_data);
        let app_root = resolve_app_root(resource_dir, &entry, &engine_data);

        let mut cmd = Command::new(node);
        cmd.arg(&entry)
            .env("PORT", port.to_string())
            .env("DATA_DIR", &engine_data)
            .env("APP_ROOT", &app_root)
            .env_remove("FARMCLIP_AI_URL")
            .env_remove("FARMCLIP_AI_TOKEN");

        for (k, v) in settings_env(settings) {
            cmd.env(k, v);
        }
        if let (Some(url), Some(tok)) = (cloud_ai_url, cloud_ai_token) {
            if !url.is_empty() && !tok.is_empty() {
                cmd.env("FARMCLIP_AI_URL", url);
                cmd.env("FARMCLIP_AI_TOKEN", tok);
            }
        }
        if let Some(bin) = bin_dir(resource_dir) {
            let ffmpeg = bin.join("ffmpeg.exe");
            if ffmpeg.exists() {
                cmd.env("FFMPEG_PATH", ffmpeg);
            }
        }
        if let Some(ytdlp) = resolve_ytdlp(resource_dir, data_dir, &self.ytdlp_checked) {
            cmd.env("YTDLP_PATH", ytdlp);
        }
        if let Some(ort) = ort_dir(resource_dir, &app_root) {
            cmd.env("ORT_PATH", ort);
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        }

        match cmd.spawn() {
            Ok(child) => {
                self.port.store(port, Ordering::Relaxed);
                *self.child.lock().unwrap() = Some(child);
            }
            Err(e) => eprintln!("engine: failed to spawn ({e})"),
        }
    }

    pub fn stop(&self) {
        if let Some(mut child) = self.child.lock().unwrap().take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

/// A reqwest client with a short timeout; the engine is local so requests are fast.
fn client() -> reqwest::Client {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        .build()
        .unwrap_or_default()
}

/// GET a path on the engine, retrying briefly so the first call after launch doesn't fail while it boots.
pub async fn get(base: &str, path: &str) -> Result<Value, String> {
    let url = format!("{base}{path}");
    let c = client();
    let mut last = String::new();
    for attempt in 0..20 {
        match c.get(&url).send().await {
            Ok(resp) if resp.status().is_success() => {
                return resp.json::<Value>().await.map_err(|e| e.to_string());
            }
            Ok(resp) => last = format!("engine returned {}", resp.status()),
            Err(e) => last = e.to_string(),
        }
        if attempt < 19 {
            tokio::time::sleep(Duration::from_millis(250)).await;
        }
    }
    Err(format!("The clip engine isn't responding. {last}"))
}

/// Send a JSON body with the given method to the engine.
pub async fn send(base: &str, method: reqwest::Method, path: &str, body: Value) -> Result<Value, String> {
    let url = format!("{base}{path}");
    let resp = client()
        .request(method, &url)
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("The clip engine isn't responding. {e}"))?;
    let ok = resp.status().is_success();
    let value = resp.json::<Value>().await.unwrap_or(Value::Null);
    if ok {
        Ok(value)
    } else {
        let msg = value
            .get("error")
            .and_then(Value::as_str)
            .unwrap_or("engine request failed");
        Err(msg.to_string())
    }
}
