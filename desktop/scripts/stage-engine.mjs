// Assemble everything the bundled app's clip-engine sidecar needs into desktop/engine-dist/, so
// tauri.conf.json can ship it as one set of resources. Run after build-backend.mjs.
//
//   engine-dist/
//     backend/        compiled engine (.js)
//     onnxruntime-node/  pruned to win32-x64 (ORT_PATH points here)
//     models/         the face model
//     node.exe        the runtime that runs the engine
//     bin/            ffmpeg.exe, yt-dlp.exe
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const desktop = path.resolve(here, "..");
const repo = path.resolve(desktop, "..");
const out = path.join(desktop, "engine-dist");

const need = (p, what) => {
  if (!existsSync(p)) throw new Error(`stage-engine: missing ${what} at ${p}. ${hint(what)}`);
  return p;
};
const hint = (what) =>
  what === "node.exe"
    ? "Download it to desktop/bin/node.exe (see Sprint 2)."
    : what.startsWith("ffmpeg") || what.startsWith("yt-dlp")
      ? "Place the exe in desktop/bin/."
      : what === "backend"
        ? "Run: node scripts/build-backend.mjs"
        : "";

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

// 1. The compiled engine.
cpSync(need(path.join(desktop, "backend"), "backend"), path.join(out, "backend"), { recursive: true });

// 2. onnxruntime-node, pruned to win32-x64 (drops ~250MB of other platforms).
const ortSrc = need(path.join(desktop, "node_modules", "onnxruntime-node"), "onnxruntime-node");
const ortOut = path.join(out, "onnxruntime-node");
cpSync(ortSrc, ortOut, {
  recursive: true,
  filter: (src) => {
    const rel = path.relative(ortSrc, src).replaceAll("\\", "/");
    if (!rel.startsWith("bin/")) return true; // keep all JS/package files
    // Inside bin/, keep only win32/x64 (and the folders leading to it).
    const parts = rel.split("/"); // bin / napi-vN / <os> / <arch> / ...
    if (parts.length <= 2) return true;
    if (parts[2] !== "win32") return false;
    if (parts.length >= 4 && parts[3] !== "x64") return false;
    return true;
  },
});

// 3. Face model.
mkdirSync(path.join(out, "models"), { recursive: true });
cpSync(
  need(path.join(repo, "web", "models", "face_detection_yunet_2023mar.onnx"), "face model"),
  path.join(out, "models", "face_detection_yunet_2023mar.onnx"),
);

// 4. Node runtime.
cpSync(need(path.join(desktop, "bin", "node.exe"), "node.exe"), path.join(out, "node.exe"));

// 5. ffmpeg + yt-dlp.
mkdirSync(path.join(out, "bin"), { recursive: true });
for (const exe of ["ffmpeg.exe", "yt-dlp.exe"]) {
  cpSync(need(path.join(desktop, "bin", exe), exe), path.join(out, "bin", exe));
}

const mb = (p) => {
  let total = 0;
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const f = path.join(d, e.name);
      if (e.isDirectory()) walk(f);
      else total += statSync(f).size;
    }
  };
  walk(p);
  return Math.round(total / 1e6);
};
console.log(`stage-engine: wrote ${out} (~${mb(out)} MB)`);
