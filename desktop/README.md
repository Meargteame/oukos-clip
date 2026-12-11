# farmclip Desktop App (Tauri v2 + Node Sidecar)

A standalone Windows desktop application wrapping the **farmclip / oukos-clip** AI video clipping pipeline in a lightweight Rust/Tauri v2 shell.

Paste YouTube links → get vertical 9:16, square 1:1, or wide 16:9 clips with burned-in word-level captions ready for TikTok, YouTube Shorts, and Instagram Reels.

---

## Architecture

```
┌────────────────────────────────────────────────────────┐
│              Tauri v2 Rust Shell (src-tauri/)          │
│  Window · System Tray · Single Instance · Dialogs ·    │
│  Notifications · Device Auth · Settings (%APPDATA%)    │
└──────────────────────────┬─────────────────────────────┘
                           │
        ┌──────────────────┴──────────────────┐
        ▼                                     ▼
┌──────────────────────────────┐   ┌──────────────────────────────┐
│        Tauri WebView2        │   │    Node Engine Sidecar       │
│  (desktop/ui/)               │   │  (desktop/backend/*.js)      │
│  Calls Rust via invoke()     │   │  Spawned on random localhost │
│  Streams MP4s via HTTP Range │   │  Runs yt-dlp, ffmpeg, Gemini,│
└──────────────────────────────┘   │  ONNX YuNet face tracking    │
                                   └──────────────────────────────┘
```

- **Nothing to install for users**: `stage-engine.mjs` bundles `node.exe`, `ffmpeg.exe`, `yt-dlp.exe`, the face model, and `win32-x64` `onnxruntime-node` into `engine-dist/` for the NSIS installer.
- **Generated backend**: `scripts/build-backend.mjs` strips TypeScript types from `../web/src/*.ts` into `backend/`. Always edit `../web/src/`, never `backend/`.
- **Self-updating `yt-dlp.exe`**: on first launch, bundled `yt-dlp.exe` is copied to `%APPDATA%\farmclip\bin\` and updated in the background (`-U`).
- **Cloud AI or Own Key**: link a farmclip account on the Account screen to clip through `/api/ai/pick`, or supply your own Gemini API key in Settings.
- **Platform URL**: the desktop app uses `https://www.farmclip.site` for account linking and cloud AI. Set `FARMCLIP_SITE` to a local or alternate deployment URL for development.

---

## Development

Prerequisites (developer machine only):
- Rust toolchain (`rustup` / `cargo`)
- Node.js `>= 22.13` & `pnpm`
- `desktop/bin/ffmpeg.exe`, `desktop/bin/yt-dlp.exe`, `desktop/bin/node.exe` for installer builds (dev falls back to `PATH` for `node`, `ffmpeg`, `yt-dlp`)

```sh
cd desktop
pnpm install
pnpm dev
```

## Building the Windows NSIS Installer

```sh
cd desktop
pnpm build:installer
```

Produces `desktop/src-tauri/target/release/bundle/nsis/farmclip_0.2.0_x64-setup.exe`.
