# farmclip / oukos-clip

Monorepo for the **farmclip** AI video clipper — paste YouTube links, get short vertical/square/wide clips with face-tracked reframing and burned-in captions.

| Folder | Stack | Start |
|--------|-------|-------|
| `my-platform/` | React + Vite + TanStack Start (landing, auth, account, cloud AI proxy) | `npm run dev` |
| `web/`         | Node.js + TypeScript (clip engine + standalone browser UI) | `pnpm start` |
| `desktop/`     | Rust + Tauri v2 desktop app (embeds Node clip engine sidecar) | `pnpm dev` |

## Quick Start

```sh
# Website / Cloud API
cd my-platform && npm install && npm run dev

# Web engine standalone
cd web && pnpm install && pnpm start

# Desktop app (Tauri dev)
cd desktop && pnpm install && pnpm dev

# Windows NSIS installer
cd desktop && pnpm build:installer
```
