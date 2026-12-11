# Bundled engine binaries

Place these standalone Windows executables here before building the Tauri installer:

- `ffmpeg.exe` — download from https://www.gyan.dev/ffmpeg/builds/ (release-essentials build)
- `yt-dlp.exe` — download from https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe
(Python is not needed: face tracking runs in the app via onnxruntime-node.)

### How this works:
- **In Development**: The engine uses the bundled binaries when present and otherwise falls back to tools on `PATH`.
- **In Packaged Distribution**: `scripts/stage-engine.mjs` copies these into `engine-dist/bin/`, which Tauri bundles into the standalone NSIS installer.
