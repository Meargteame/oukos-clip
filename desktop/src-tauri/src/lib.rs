//! farmclip desktop backend (Tauri commands).
//!
//! This is the shell + command surface the UI (desktop/ui) calls through `invoke()`.
//! The clip engine (yt-dlp, Gemini, ffmpeg, face detection) is ported in over the
//! following stages; for now the job/account commands are stubs that keep the UI live,
//! while settings already persist to disk.

mod engine;

use std::fs;
use std::path::PathBuf;
use std::process::Command;

use serde_json::{json, Value};
use tauri::{Manager, State};

use engine::Engine;

/// Resource dir beside the installed app (holds backend/, bin/, node.exe); the exe's folder in dev.
fn resource_dir(app: &tauri::AppHandle) -> PathBuf {
    app.path()
        .resource_dir()
        .ok()
        .or_else(|| std::env::current_exe().ok().and_then(|p| p.parent().map(PathBuf::from)))
        .unwrap_or_else(|| PathBuf::from("."))
}

/// (Re)start the engine with the settings saved on disk.
fn start_engine(app: &tauri::AppHandle) {
    let eng = app.state::<Engine>();
    eng.start(&resource_dir(app), &data_dir(), &get_settings());
}

/// %APPDATA%/farmclip (created on demand).
fn data_dir() -> PathBuf {
    let base = std::env::var("APPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(|_| std::env::temp_dir());
    let dir = base.join("farmclip");
    let _ = fs::create_dir_all(&dir);
    dir
}

fn settings_path() -> PathBuf {
    data_dir().join("settings.json")
}

fn account_path() -> PathBuf {
    data_dir().join("account.json")
}

/// The website that hosts accounts and the device-link API. Override with FARMCLIP_SITE for dev.
fn site() -> String {
    std::env::var("FARMCLIP_SITE")
        .unwrap_or_else(|_| "http://127.0.0.1:8099".into())
        .trim_end_matches('/')
        .to_string()
}

/// Identifies this computer to the website when linking.
fn device_info() -> Value {
    let name = std::env::var("COMPUTERNAME").unwrap_or_else(|_| "This computer".into());
    json!({ "name": name, "os": "Windows", "appVersion": env!("CARGO_PKG_VERSION") })
}

fn load_account() -> Option<Value> {
    fs::read_to_string(account_path())
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
}

fn save_account(value: &Value) {
    let _ = fs::write(
        account_path(),
        serde_json::to_string_pretty(value).unwrap_or_default(),
    );
}

fn clear_account() {
    let _ = fs::remove_file(account_path());
}

fn account_token() -> Option<String> {
    load_account().and_then(|a| a.get("token").and_then(Value::as_str).map(String::from))
}

enum MeError {
    Unauthorized,
    Network(String),
}

/// Ask the website who this device's token belongs to and what the plan allows.
async fn fetch_me(token: &str) -> Result<Value, MeError> {
    let resp = reqwest::Client::new()
        .get(format!("{}/api/device/me", site()))
        .bearer_auth(token)
        .send()
        .await
        .map_err(|e| MeError::Network(e.to_string()))?;
    if resp.status().as_u16() == 401 {
        return Err(MeError::Unauthorized);
    }
    if !resp.status().is_success() {
        return Err(MeError::Network(format!("status {}", resp.status())));
    }
    resp.json::<Value>()
        .await
        .map_err(|e| MeError::Network(e.to_string()))
}

fn default_settings() -> Value {
    json!({
        "geminiApiKey": "",
        "outputHeight": 1280,
        "clipsPerVideo": 5,
        "minClipSeconds": 20,
        "maxClipSeconds": 75,
        "reframe": "auto",
        "aspect": "9:16",
        "burnCaptions": true,
        "captionTemplate": "classic",
        "captionTranslateTo": "",
        "encoder": "auto",
        "outputDir": output_dir_default(),
    })
}

fn output_dir_default() -> String {
    let base = std::env::var("USERPROFILE").unwrap_or_else(|_| ".".into());
    PathBuf::from(base)
        .join("Videos")
        .join("farmclip")
        .to_string_lossy()
        .into_owned()
}

#[tauri::command]
fn get_settings() -> Value {
    match fs::read_to_string(settings_path()) {
        Ok(text) => {
            let mut merged = default_settings();
            if let (Value::Object(base), Ok(Value::Object(saved))) =
                (&mut merged, serde_json::from_str::<Value>(&text))
            {
                for (k, v) in saved {
                    base.insert(k, v);
                }
            }
            merged
        }
        Err(_) => default_settings(),
    }
}

#[tauri::command]
fn save_settings(app: tauri::AppHandle, settings: Value) -> Result<Value, String> {
    let mut current = get_settings();
    if let (Value::Object(base), Value::Object(patch)) = (&mut current, settings) {
        for (k, v) in patch {
            base.insert(k, v);
        }
    }
    fs::write(
        settings_path(),
        serde_json::to_string_pretty(&current).unwrap_or_default(),
    )
    .map_err(|e| format!("Could not save settings: {e}"))?;
    // Restart the engine so a new Gemini key, output folder or encoder takes effect immediately.
    start_engine(&app);
    Ok(current)
}

#[tauri::command]
async fn account_state() -> Value {
    let Some(token) = account_token() else {
        return json!({ "signedIn": false });
    };
    match fetch_me(&token).await {
        Ok(me) => {
            // Refresh the local cache so a later offline launch can still show who's signed in.
            save_account(&json!({
                "token": token,
                "user": me.get("user").cloned().unwrap_or(Value::Null),
                "plan": me.get("plan").cloned().unwrap_or(Value::Null),
                "dashboardUrl": me.get("dashboardUrl").cloned().unwrap_or(Value::Null),
            }));
            json!({ "signedIn": true, "user": me.get("user"), "plan": me.get("plan") })
        }
        Err(MeError::Unauthorized) => {
            // The website signed this computer out (or the account is gone).
            clear_account();
            json!({ "signedIn": false })
        }
        Err(MeError::Network(_)) => {
            // Offline: trust the cached identity so the app still works.
            let cached = load_account().unwrap_or(Value::Null);
            json!({
                "signedIn": true,
                "offline": true,
                "user": cached.get("user").cloned().unwrap_or(Value::Null),
                "plan": cached.get("plan").cloned().unwrap_or(Value::Null),
            })
        }
    }
}

#[tauri::command]
fn sign_out() -> Value {
    clear_account();
    json!({ "ok": true })
}

/// The engine's localhost base URL, so the UI can load clip videos from it.
#[tauri::command]
fn engine_port(engine: State<Engine>) -> Value {
    json!({ "port": engine.port.load(std::sync::atomic::Ordering::Relaxed), "base": engine.base() })
}

#[tauri::command]
async fn health(engine: State<'_, Engine>) -> Result<Value, String> {
    engine::get(&engine.base(), "/api/health").await
}

#[tauri::command]
async fn usage_summary(engine: State<'_, Engine>) -> Result<Value, String> {
    engine::get(&engine.base(), "/api/usage").await
}

#[tauri::command]
async fn list_jobs(engine: State<'_, Engine>) -> Result<Value, String> {
    engine::get(&engine.base(), "/api/jobs").await
}

#[tauri::command]
async fn add_jobs(engine: State<'_, Engine>, urls: String, prompt: Option<String>) -> Result<Value, String> {
    let mut body = json!({ "urls": urls });
    if let Some(p) = prompt.filter(|p| !p.trim().is_empty()) {
        body["prompt"] = json!(p);
    }
    engine::send(&engine.base(), reqwest::Method::POST, "/api/jobs", body).await
}

#[tauri::command]
async fn delete_job(engine: State<'_, Engine>, job_id: String) -> Result<Value, String> {
    engine::send(&engine.base(), reqwest::Method::DELETE, &format!("/api/jobs/{job_id}"), Value::Null).await
}

#[tauri::command]
async fn retry_job(engine: State<'_, Engine>, job_id: String) -> Result<Value, String> {
    engine::send(&engine.base(), reqwest::Method::POST, &format!("/api/jobs/{job_id}/retry"), Value::Null).await
}

#[tauri::command]
async fn review_clip(
    engine: State<'_, Engine>,
    job_id: String,
    clip_id: String,
    review: String,
) -> Result<Value, String> {
    engine::send(
        &engine.base(),
        reqwest::Method::POST,
        &format!("/api/jobs/{job_id}/clips/{clip_id}/review"),
        json!({ "review": review }),
    )
    .await
}

/// Step 1: ask the website for a code to show the user, then open the approval page.
#[tauri::command]
async fn link_start() -> Result<Value, String> {
    let resp = reqwest::Client::new()
        .post(format!("{}/api/device/code", site()))
        .json(&device_info())
        .send()
        .await
        .map_err(|e| format!("Can't reach farmclip ({e}). Check your connection."))?;
    if !resp.status().is_success() {
        return Err(format!("farmclip returned {}.", resp.status()));
    }
    resp.json::<Value>().await.map_err(|e| e.to_string())
}

/// Step 2: poll until the user approves (or denies) the code on the website.
#[tauri::command]
async fn link_poll(device_code: String) -> Value {
    let result = reqwest::Client::new()
        .post(format!("{}/api/device/token", site()))
        .json(&json!({ "deviceCode": device_code }))
        .send()
        .await;
    let Ok(resp) = result else {
        return json!({ "status": "pending" });
    };
    let body: Value = resp.json().await.unwrap_or_else(|_| json!({ "status": "pending" }));
    if body.get("status").and_then(Value::as_str) == Some("approved") {
        if let Some(token) = body.get("token").and_then(Value::as_str) {
            save_account(&json!({ "token": token }));
        }
    }
    body
}

/// Open a URL in the user's default browser (used for sign-in and account links).
#[tauri::command]
fn open_external(url: String) {
    if url.starts_with("http://") || url.starts_with("https://") {
        let _ = Command::new("cmd").args(["/C", "start", "", &url]).spawn();
    }
}

#[tauri::command]
fn pick_output_folder() -> Value {
    // Native folder picker needs the dialog plugin (added with the engine); keep the current path for now.
    get_settings()
        .get("outputDir")
        .cloned()
        .unwrap_or(Value::Null)
}

#[tauri::command]
fn open_output_folder() -> Value {
    if let Some(dir) = get_settings().get("outputDir").and_then(Value::as_str) {
        let _ = fs::create_dir_all(dir);
        let _ = Command::new("explorer").arg(dir).spawn();
    }
    json!({ "ok": true })
}

pub fn run() {
    tauri::Builder::default()
        .manage(Engine::default())
        .setup(|app| {
            // Spawn the clip engine as soon as the app starts so the first screen has live data.
            start_engine(app.handle());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_settings,
            save_settings,
            account_state,
            sign_out,
            engine_port,
            health,
            usage_summary,
            list_jobs,
            add_jobs,
            delete_job,
            retry_job,
            review_clip,
            link_start,
            link_poll,
            open_external,
            pick_output_folder,
            open_output_folder,
        ])
        .build(tauri::generate_context!())
        .expect("error while building farmclip")
        .run(|app, event| {
            // Kill the engine child when the app exits, so no node process is left running.
            if let tauri::RunEvent::Exit = event {
                app.state::<Engine>().stop();
            }
        });
}
