# Agent Guidelines for PlayCanvas Editor

## Project

- TypeScript frontend for the PlayCanvas web-based 3D editor
- Build: Rollup + SWC | Styles: SASS | Lint: ESLint 9 + Stylelint 16 | Test: Mocha + Chai
- Node >=22.x (see `.nvmrc`)
- Commands: `npm run build`, `npm run dev`, `npm run lint`, `npm run fmt`, `npm test`, `npm run typecheck`

## How the Editor Loads

- A backend server renders an HTML shell via Mustache templates
- Injects `var config = {...}` (user, project, flags, URLs) into a `<script>` tag
- Frontend bundle loaded from a configurable base URL; `window.config` drives all runtime behavior
- Page variants:
    - **Editor** — `src/editor/index.ts` → `editor.js` (full editor)
    - **Projects** — `src/projects/index.ts` → `projects.js` (project/scene selection)
    - **Code Editor** — `src/code-editor/index.ts` → `code-editor.js` (Monaco)
    - **Launch** — `src/launch/index.ts` → `launch.js` (app preview)
    - **Local** — the same editor, launch and code editor bundles, loaded by the `static/*.html` shells after a local backend bootstrap (`src/backend/{editor,launch,code-editor}.ts` → `js/backend/*.js`) that sets `config` and routes REST, realtime, messenger and relay traffic to the `js/backend/worker.js` SharedWorker (in-memory ShareDB plus a small REST router, shared by all local pages); `js/backend/api.sw.js` relays native `/api/*` loads back to the page; the Vite preview plugin in `vite.config.mjs` routes the shells
- Builds: `npm run build`, `npm run dev` and `npm run serve` build or serve the page bundles plus the local backend and shells in `dist/`; append `-- --mode online` to leave the local backend and shells out (the monorepo's image)
- The page bundles never know which backend they run on: a hosted page talks to the real services, a local shell installs `src/backend/*` before the page bundle loads; the frontend only checks which services `backend()` supplies

## Architecture

- Class hierarchy: `Caller` → `Editor<T>` (`src/common/editor.ts`) → `MainEditor` (`src/editor/editor.ts`)
- **Caller pattern** — cross-module communication via `this.call('method:name', ...args)` / `this.method('method:name', handler)`
- **Side-effect imports** — `src/editor/index.ts` registers all modules on import; do not remove imports unless removing a feature
- **editor-api** — `@playcanvas/editor-api` at `src/editor-api/`, exposes `api.globals.*` (history, selection, assets, entities, realtime); `editor` global injected via Rollup footer
- **Backend** — `src/common/backend.ts`: `backend().transport` for every backend request and socket (editor-api reads `api.globals.transport`); optional feature services (`backend().publishing`, `.branches`, ...) are absent when unsupported, so gate controls and Caller entry points on them (`supports()` in `src/common/supports.ts`) and call their operations instead of `api.globals.rest` for those features

## Conventions

- Path aliases: `@/*` → `./src/*`
- Naming: PascalCase classes, camelCase functions, UPPER_SNAKE_CASE constants, kebab-case files
- Strict TypeScript — all public APIs must have proper type annotations
- Only fix lint issues in code you are modifying
- Styles live in `sass/`, compiled via `compile-sass.mjs`
- Heavy work (texture convert, search, console) goes in Web Workers (`src/workers/`)

## Things to Avoid

- Don't edit `dist/` — generated output
- Don't remove side-effect imports from `index.ts` without understanding consequences
- Don't bypass the Caller pattern for cross-module communication
- Don't add heavy synchronous work to the main thread — use Web Workers
- Don't introduce circular dependencies
- Don't hardcode URLs or config values — use `window.config`
- Don't call `fetch`, `new XMLHttpRequest` or `new WebSocket` for backend traffic — use the backend transport; frontend files and third-party APIs stay native

When in doubt, look at similar existing code or ask.
