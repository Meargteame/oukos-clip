//! farmclip desktop backend (Tauri shell + command surface).
//!
//! Manages window lifecycle, system tray, native dialogs, notifications, device-account linking,
//! and the local Node clip-engine sidecar (`engine.rs`) that runs yt-dlp, Gemini, ffmpeg, and ONNX
//! face tracking.

mod engine;

use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};

use serde_json::{json, Value};
use tauri::menu::{MenuBuilder, MenuItemBuilder};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{Manager, State, WindowEvent};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_opener::OpenerExt;

use engine::Engine;

#[derive(Default)]
struct AppLifecycle {
    quitting: AtomicBool,
    notified_tray: AtomicBool,
}

/// Resource dir beside the installed app; falls back to the exe dir in dev.
fn resource_dir(app: &tauri::AppHandle) -> PathBuf {
    app.path()
        .resource_dir()
        .ok()
        .or_else(|| std::env::current_exe().ok().and_then(|p| p.parent().map(PathBuf::from)))
        .unwrap_or_else(|| PathBuf::from("."))
}

/// (Re)start the engine with the saved settings and active account credentials.
fn start_engine(app: &tauri::AppHandle) {
    let eng = app.state::<Engine>();
    let token = account_token();
    let ai_url = format!("{}/api/ai/pick", site());
    eng.start(
        &resource_dir(app),
        &data_dir(),
        &get_settings(),
        Some(ai_url.as_str()),
        token.as_deref(),
    );
}

fn show_main_window(app: &tauri::AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
    }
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

/// The website that hosts accounts and the device-link / AI proxy APIs.
/// Override with FARMCLIP_SITE for local development or an alternate deployment URL.
fn site() -> String {
    std::env::var("FARMCLIP_SITE")
        .unwrap_or_else(|_| "https://www.farmclip.site".into())
        .trim_end_matches('/')
        .to_string()
}

/// Identifies this computer to the website when linking or syncing.
fn computer_name() -> String {
    std::env::var("COMPUTERNAME").unwrap_or_else(|_| "This computer".into())
}

fn device_info() -> Value {
    json!({ "name": computer_name(), "os": "Windows", "appVersion": env!("CARGO_PKG_VERSION") })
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
    Network,
}

/// Ask the website who this device's token belongs to and what the plan allows.
async fn fetch_me(token: &str) -> Result<Value, MeError> {
    let resp = reqwest::Client::new()
        .get(format!("{}/api/device/me", site()))
        .bearer_auth(token)
        .send()
        .await
        .map_err(|_| MeError::Network)?;
    if resp.status().as_u16() == 401 {
        return Err(MeError::Unauthorized);
    }
    if !resp.status().is_success() {
        return Err(MeError::Network);
    }
    resp.json::<Value>().await.map_err(|_| MeError::Network)
}

fn default_settings() -> Value {
    json!({
        "geminiApiKey": "",
        "geminiModel": "",
        "outputHeight": 1280,
        "clipsPerVideo": 5,
        "minClipSeconds": 20,
        "maxClipSeconds": 75,
        "reframe": "auto",
        "aspect": "9:16",
        "burnCaptions": true,
        "captionTemplate": "classic",
        "captionLanguage": "",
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
async fn account_state(app: tauri::AppHandle) -> Value {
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
            start_engine(&app);
            json!({ "signedIn": false })
        }
        Err(MeError::Network) => {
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
fn sign_out(app: tauri::AppHandle) -> Value {
    clear_account();
    start_engine(&app);
    json!({ "ok": true })
}

/// The engine's localhost base URL, so the UI can load clip videos from it.
#[tauri::command]
fn engine_port(engine: State<Engine>) -> Value {
    json!({ "port": engine.port.load(Ordering::Relaxed), "base": engine.base() })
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

/// Extract a 6-20 char YouTube video id from a URL when present.
fn youtube_id(url: &str) -> Option<String> {
    if let Some(rest) = url.split("v=").nth(1) {
        let id = rest.split(['&', '#']).next().unwrap_or("");
        if !id.is_empty() {
            return Some(id.to_string());
        }
    }
    if let Some(rest) = url.split("youtu.be/").nth(1).or_else(|| url.split("/shorts/").nth(1)) {
        let id = rest.split(['?', '&', '#', '/']).next().unwrap_or("");
        if !id.is_empty() {
            return Some(id.to_string());
        }
    }
    None
}

/// Format an epoch millisecond timestamp as YYYY-MM-DD (UTC).
fn format_ymd(ms: i64) -> String {
    let days = ms.div_euclid(86_400_000) + 719_468;
    let era = days.div_euclid(146_097);
    let doe = days.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    format!("{y:04}-{m:02}-{d:02}")
}

/// Sync clipped video counts (never the clip files) to the website dashboard when signed in.
#[tauri::command]
async fn sync_videos(engine: State<'_, Engine>) -> Result<Value, String> {
    let Some(token) = account_token() else {
        return Ok(json!({ "ok": false, "synced": 0 }));
    };
    let jobs = engine::get(&engine.base(), "/api/jobs").await?;
    let health = engine::get(&engine.base(), "/api/health").await.unwrap_or(Value::Null);
    let encoder = health.get("encoder").and_then(Value::as_str).unwrap_or("");

    let videos: Vec<Value> = jobs
        .as_array()
        .map(|arr| {
            arr.iter()
                .filter(|j| j.get("status").and_then(Value::as_str) == Some("done"))
                .filter_map(|j| {
                    let url = j.get("url").and_then(Value::as_str)?;
                    let clips = j.get("clips").and_then(Value::as_array);
                    let picked = clips.map(|c| c.len()).unwrap_or(0);
                    let reviewed = clips
                        .map(|c| {
                            c.iter()
                                .filter(|x| x.get("review").and_then(Value::as_str) != Some("unreviewed"))
                                .count()
                        })
                        .unwrap_or(0);
                    let kept = clips
                        .map(|c| {
                            c.iter()
                                .filter(|x| x.get("review").and_then(Value::as_str) == Some("kept"))
                                .count()
                        })
                        .unwrap_or(0);
                    let created_at = j.get("createdAt").and_then(Value::as_i64).unwrap_or(0);
                    Some(json!({
                        "youtubeId": youtube_id(url),
                        "url": url,
                        "title": j.get("title").and_then(Value::as_str).unwrap_or(url),
                        "channel": j.get("channel").and_then(Value::as_str).unwrap_or(""),
                        "duration": j.get("duration").and_then(Value::as_f64).unwrap_or(0.0).round() as i64,
                        "clippedOn": format_ymd(created_at),
                        "picked": picked,
                        "reviewed": reviewed,
                        "kept": kept,
                    }))
                })
                .collect()
        })
        .unwrap_or_default();

    let resp = reqwest::Client::new()
        .post(format!("{}/api/device/sync", site()))
        .bearer_auth(token)
        .json(&json!({
            "name": computer_name(),
            "appVersion": env!("CARGO_PKG_VERSION"),
            "encoder": encoder,
            "videos": videos,
        }))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("sync failed ({})", resp.status()));
    }
    resp.json::<Value>().await.map_err(|e| e.to_string())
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
async fn link_poll(app: tauri::AppHandle, device_code: String) -> Value {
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
            // Restart the engine immediately so it picks up FARMCLIP_AI_TOKEN.
            start_engine(&app);
        }
    }
    body
}

/// Open a URL safely in the user's default browser via tauri-plugin-opener.
#[tauri::command]
fn open_external(app: tauri::AppHandle, url: String) {
    if url.starts_with("http://") || url.starts_with("https://") {
        let _ = app.opener().open_url(url, None::<&str>);
    }
}

/// Native folder picker using tauri-plugin-dialog.
#[tauri::command]
async fn pick_output_folder(app: tauri::AppHandle) -> Option<String> {
    let picked = tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_title("Select output folder")
            .blocking_pick_folder()
    })
    .await
    .ok()
    .flatten()?;
    picked
        .into_path()
        .ok()
        .map(|p| p.to_string_lossy().into_owned())
}

#[tauri::command]
fn open_output_folder(app: tauri::AppHandle) -> Value {
    if let Some(dir) = get_settings().get("outputDir").and_then(Value::as_str) {
        let _ = fs::create_dir_all(dir);
        let _ = app.opener().open_path(dir, None::<&str>);
    }
    json!({ "ok": true })
}

#[tauri::command]
fn notify(app: tauri::AppHandle, title: String, body: String) {
    let _ = app.notification().builder().title(title).body(body).show();
}

fn setup_tray(app: &tauri::App) -> tauri::Result<()> {
    let show_item = MenuItemBuilder::with_id("show", "Show / Hide").build(app)?;
    let folder_item = MenuItemBuilder::with_id("open_folder", "Open Output Folder").build(app)?;
    let quit_item = MenuItemBuilder::with_id("quit", "Quit").build(app)?;
    let menu = MenuBuilder::new(app)
        .items(&[&show_item, &folder_item])
        .separator()
        .item(&quit_item)
        .build()?;

    let mut builder = TrayIconBuilder::with_id("main-tray")
        .tooltip("farmclip")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "show" => {
                if let Some(win) = app.get_webview_window("main") {
                    if win.is_visible().unwrap_or(false) {
                        let _ = win.hide();
                    } else {
                        show_main_window(app);
                    }
                }
            }
            "open_folder" => {
                let _ = open_output_folder(app.clone());
            }
            "quit" => {
                app.state::<AppLifecycle>().quitting.store(true, Ordering::Relaxed);
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main_window(tray.app_handle());
            }
        });

    if let Some(icon) = app.default_window_icon().cloned() {
        builder = builder.icon(icon);
    }
    builder.build(app)?;
    Ok(())
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_main_window(app);
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_opener::init())
        .manage(Engine::default())
        .manage(AppLifecycle::default())
        .setup(|app| {
            // Spawn the clip engine as soon as the app starts so the first screen has live data.
            start_engine(app.handle());
            setup_tray(app)?;
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() != "main" {
                return;
            }
            if let WindowEvent::CloseRequested { api, .. } = event {
                let app = window.app_handle();
                let life = app.state::<AppLifecycle>();
                if !life.quitting.load(Ordering::Relaxed) {
                    api.prevent_close();
                    let _ = window.hide();
                    if !life.notified_tray.swap(true, Ordering::Relaxed) {
                        let _ = app
                            .notification()
                            .builder()
                            .title("farmclip is still running")
                            .body("Clips keep working in the background. Click the tray icon to reopen, or right-click > Quit.")
                            .show();
                    }
                }
            }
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
            sync_videos,
            link_start,
            link_poll,
            open_external,
            pick_output_folder,
            open_output_folder,
            notify,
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
