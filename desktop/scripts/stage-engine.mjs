// Assemble everything the bundled app's clip-engine sidecar needs into desktop/engine-dist/, so
// tauri.conf.json can ship it as one set of resources. Run after build-backend.mjs.
//
//   engine-dist/
//     backend/        compiled engine (.js)
//     onnxruntime-node/  pruned to win32-x64 + flattened runtime deps (ORT_PATH points here)
//     models/         the face model
//     node.exe        the runtime that runs the engine
//     bin/            ffmpeg.exe, yt-dlp.exe
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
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
cpSync(need(path.join(desktop, "backend"), "backend"), path.join(out, "backend"), { recursive: true, dereference: true });

// 2. onnxruntime-node, pruned to win32-x64 (drops ~250MB of other platforms) and dereferenced so
//    pnpm symlinks/junctions copy cleanly and transitive deps are bundled in ortOut/node_modules.
const ortLink = need(path.join(desktop, "node_modules", "onnxruntime-node"), "onnxruntime-node");
const ortSrc = realpathSync(ortLink);
const ortOut = path.join(out, "onnxruntime-node");
cpSync(ortSrc, ortOut, {
  recursive: true,
  dereference: true,
  filter: (src) => {
    const rel = path.relative(ortSrc, src).replaceAll("\\", "/");
    if (rel === "node_modules" || rel.startsWith("node_modules/")) return false; // copied flattened below
    if (!rel.startsWith("bin/")) return true; // keep all JS/package files
    // Inside bin/, keep only win32/x64 (and the folders leading to it).
    const parts = rel.split("/"); // bin / napi-vN / <os> / <arch> / ...
    if (parts.length <= 2) return true;
    if (parts[2] !== "win32") return false;
    if (parts.length >= 4 && parts[3] !== "x64") return false;
    return true;
  },
});

// Resolve transitive dependencies from pnpm's virtual store or hoisted node_modules.
function resolveDep(fromPkgRealDir, depName) {
  let dir = fromPkgRealDir;
  for (let i = 0; i < 6; i++) {
    const inside = path.join(dir, "node_modules", depName);
    if (existsSync(inside)) return realpathSync(inside);
    const sibling = path.join(path.dirname(dir), depName);
    if (existsSync(sibling)) return realpathSync(sibling);
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  const top = path.join(desktop, "node_modules", depName);
  return existsSync(top) ? realpathSync(top) : null;
}

const copiedDeps = new Set();
const queue = [ortSrc];
const depsOut = path.join(ortOut, "node_modules");
mkdirSync(depsOut, { recursive: true });
while (queue.length) {
  const pkgDir = queue.shift();
  const pkgJsonPath = path.join(pkgDir, "package.json");
  if (!existsSync(pkgJsonPath)) continue;
  const pkg = JSON.parse(readFileSync(pkgJsonPath, "utf8"));
  for (const depName of Object.keys(pkg.dependencies || {})) {
    const depReal = resolveDep(pkgDir, depName);
    if (!depReal || copiedDeps.has(depName)) continue;
    copiedDeps.add(depName);
    cpSync(depReal, path.join(depsOut, depName), {
      recursive: true,
      dereference: true,
      filter: (src) => path.basename(src) !== "node_modules",
    });
    queue.push(depReal);
  }
}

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
console.log(`stage-engine: wrote ${out} (~${mb(out)} MB, ${copiedDeps.size} runtime deps)`);
