# oukos-clip

Three standalone packages — each has its own pnpm node_modules.

| Folder | Stack | Start |
|--------|-------|-------|
| `entry-point/` | React + Vite + TanStack (landing page) | `pnpm dev` |
| `web/`         | Node.js + TypeScript (clip engine + UI) | `pnpm start` |
| `desktop/`     | Electron wrapper | `pnpm start` |

## Quick Start

```sh
# Landing page
cd entry-point && pnpm install && pnpm dev

# Web engine
cd web && pnpm install && pnpm start

# Desktop
cd desktop && pnpm install && pnpm start
```
