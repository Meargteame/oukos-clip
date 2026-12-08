//! The clip engine as a local sidecar.
//!
//! The engine is the tested Node pipeline (yt-dlp, Gemini, ffmpeg, face tracking) that lives in the
//! `web` package and ships compiled to `desktop/backend/`. Rather than re-implement it in Rust, the
//! desktop app spawns it as a child process on a private localhost port and the Tauri job commands
//! proxy HTTP to it. Settings chosen in the UI are passed to the engine as environment variables,
//! matching the names its `config.ts` reads.

use std::net::TcpListener;
use std::path::PathBuf;
use std::process::{Child, Command};
use std::sync::atomic::{AtomicU16, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use serde_json::Value;

/// Holds the running engine so it can be restarted (settings change) and killed (app exit).
#[derive(Default)]
pub struct Engine {
    pub port: AtomicU16,
    child: Mutex<Option<Child>>,
}

/// A free localhost port, chosen by binding to :0 and reading back the assignment.
fn free_port() -> u16 {
    TcpListener::bind("127.0.0.1:0")
        .ok()
        .and_then(|l| l.local_addr().ok())
        .map(|a| a.port())
        .unwrap_or(4321)
}

/// The Node executable to run the engine with. A bundled `node.exe` (next to the app) wins; otherwise
/// `node` from PATH, which is the dev setup.
fn node_bin(resource_dir: &PathBuf) -> PathBuf {
    let bundled = resource_dir.join("node.exe");
    if bundled.exists() {
        bundled
    } else {
        PathBuf::from("node")
    }
}

/// The engine entry script: `backend/server.js` bundled beside the app, or the repo copy in dev.
fn engine_entry(resource_dir: &PathBuf) -> Option<PathBuf> {
    let candidates = [
        resource_dir.join("backend").join("server.js"),
        // dev: src-tauri/target/<profile>/ -> ../../../backend/server.js
        PathBuf::from("../backend/server.js"),
        PathBuf::from("../../backend/server.js"),
    ];
    candidates.into_iter().find(|p| p.exists())
}

/// Directory for bundled ffmpeg.exe / yt-dlp.exe, if present (else the engine uses PATH).
fn bin_dir(resource_dir: &PathBuf) -> Option<PathBuf> {
    let dir = resource_dir.join("bin");
    if dir.join("ffmpeg.exe").exists() {
        Some(dir)
    } else {
        None
    }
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

    /// Spawn (or respawn) the engine with the current settings. Kills a previous instance first.
    pub fn start(&self, resource_dir: &PathBuf, data_dir: &PathBuf, settings: &Value) {
        self.stop();

        let Some(entry) = engine_entry(resource_dir) else {
            eprintln!("engine: server.js not found; clip commands will be unavailable");
            return;
        };
        let port = free_port();
        let node = node_bin(resource_dir);
        let engine_data = data_dir.join("engine");
        let _ = std::fs::create_dir_all(&engine_data);

        let mut cmd = Command::new(node);
        cmd.arg(&entry)
            .env("PORT", port.to_string())
            .env("DATA_DIR", &engine_data)
            // The app root the engine resolves its defaults against is the script's parent's parent.
            .env(
                "APP_ROOT",
                entry.parent().and_then(|p| p.parent()).unwrap_or(&engine_data),
            );
        for (k, v) in settings_env(settings) {
            cmd.env(k, v);
        }
        if let Some(bin) = bin_dir(resource_dir) {
            cmd.env("FFMPEG_PATH", bin.join("ffmpeg.exe"));
            cmd.env("YTDLP_PATH", bin.join("yt-dlp.exe"));
        }
        // Bundled face-detection runtime (pruned onnxruntime-node). In dev it resolves from node_modules.
        let ort = resource_dir.join("onnxruntime-node");
        if ort.exists() {
            cmd.env("ORT_PATH", &ort);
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
