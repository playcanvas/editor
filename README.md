# PlayCanvas Editor

[![Status](https://img.shields.io/github/actions/workflow/status/playcanvas/editor/.github%2Fworkflows%2Ftest-suite-run.yml?label=test%20suite)](https://github.com/playcanvas/editor/actions/workflows/test-suite-run.yml)
[![Github Release](https://img.shields.io/github/v/release/playcanvas/editor)](https://github.com/playcanvas/editor/releases)
[![License](https://img.shields.io/github/license/playcanvas/editor)](https://github.com/playcanvas/editor/blob/main/LICENSE)
[![Discord](https://img.shields.io/badge/Discord-5865F2?style=flat&logo=discord&logoColor=white&color=black)](https://discord.gg/RSaMRzg)
[![Reddit](https://img.shields.io/badge/Reddit-FF4500?style=flat&logo=reddit&logoColor=white&color=black)](https://www.reddit.com/r/PlayCanvas)
[![X](https://img.shields.io/badge/X-000000?style=flat&logo=x&logoColor=white&color=black)](https://x.com/intent/follow?screen_name=playcanvas)

| [User Manual](https://developer.playcanvas.com/user-manual/editor) | [API Reference](https://api.playcanvas.com/editor) | [Blog](https://blog.playcanvas.com) | [Forum](https://forum.playcanvas.com) |

The PlayCanvas Editor is a visual editing environment for building WebGL/WebGPU/WebXR apps. It can be accessed at https://playcanvas.com.

![Editor](https://raw.githubusercontent.com/playcanvas/editor/refs/heads/main/images/editor.png)

You can see more projects built using the Editor on the [PlayCanvas website](https://playcanvas.com/explore).

> [!TIP]
> **AI-assisted development:** The Editor includes a built-in [Model Context Protocol (MCP) integration](https://github.com/playcanvas/editor-mcp-server), allowing AI assistants to inspect and modify projects directly through an open Editor session.

## Developing with AI

Coding agents: start from the [Editor guides index](https://developer.playcanvas.com/user-manual/editor/llms.txt) and the [Editor API index](https://api.playcanvas.com/editor/llms.txt), which link a Markdown version of every page.

## Local Development

To initialize a local development environment for the Editor Frontend, ensure you have [Node.js](https://nodejs.org/) 18 or later installed. Follow these steps:

1. Clone the repository:

    ```sh
    git clone https://github.com/playcanvas/editor.git
    cd editor
    ```

2. Install dependencies:

    ```sh
    npm install
    ```

3. Build the Editor frontend and start a local web server:

    ```sh
    npm run dev
    ```

4. Open the Editor at [playcanvas.com](https://playcanvas.com) and append the query parameter `use_local_frontend` to load the development build:

    ```
    https://playcanvas.com/editor/scene/<YOUR_SCENE_ID>?use_local_frontend
    ```

    This will load the Editor frontend from `http://localhost:3487` instead of the production build.

> [!NOTE]
> This query parameter is also supported in the code editor and launch page

## Local mode

`npm run dev` also serves the standalone editor, launch page and code editor, which need no backend: open `http://localhost:3487/editor/scene/1`, `http://localhost:3487/launch/1` or `http://localhost:3487/editor/code/1`. Tabs share one temporary in-memory project. Closing the last local tab discards the session. Close every local tab after changing worker code so the next tab starts the updated worker.

The local pages load their own bundles (`editor-local.js`, `launch-local.js`, `code-editor-local.js`), built from the same entries as the hosted ones (`editor.js`, `projects.js`, `launch.js`, `code-editor.js`) but with the local backend. The backend is fixed when each bundle is built, so one server can serve both sets at once.

`npm run build` writes both sets to `dist/`, emptying it first, and `npm run serve` serves it. `npm run build`, `npm run dev` and `npm run serve` all take an optional mode: `-- --mode online` for the hosted bundles alone (what the monorepo deploys) or `-- --mode offline` for the local pages alone. Leave a space before the mode name rather than writing `--mode=online`. Local mode requires HTTPS or localhost for its service worker and still loads the launch engine from the PlayCanvas CDN.

The Vite preview plugin supplies the routes; a plain static host needs equivalent rewrites:

- `/editor/code/*` → `/code-editor.html`
- `/editor/scene/*` and `/editor/project/*` → `/index.html`
- `/launch/*` → `/launch.html`
- `/editor/scene/js/url-map.sw.js` → `/js/local-api.sw.js`, with the response header `Service-Worker-Allowed: /` (this rule takes priority over the scene shell).

Missing `/api/*` requests must return 404, rather than an HTML fallback. The service worker forwards browser asset loads to an open local page, which connects to the SharedWorker.

## Backends

Each page entry selects one backend before any shared module runs (`src/common/backend.ts`):

- **Online** (`src/backend/online.ts`): native `fetch`, `XMLHttpRequest` and `WebSocket` to the server-provided URLs, plus a service for each hosted feature.
- **Local** (`src/backend/local.ts`): the same clients over the `local-backend` SharedWorker (`src/local/`), with no optional hosted feature services (only `tips.refresh`).

The backend has a transport and a set of feature services:

- **Transport:** existing clients keep their protocols and ask the transport for requests and sockets. That includes `Ajax`, asset uploads and `fetch` calls, `RealtimeConnection`, `Messenger`, `RelayServer`, and the launch and code-editor realtime modules. editor-api uses `api.globals.transport`, which defaults to the native one.
- **Feature services:** these include scene management, publishing, version control, the store, project and team management, and import/export. Each is a set of REST operations the backend may supply. A missing service means the backend doesn't support that feature. Controls and Caller entry points check for the service; server permissions and disconnections still arrive as errors from supported operations.

The engine's own loaders and native `<script>`, module and `<img>` loads can't take a transport. Locally, `installRestShim()` answers them by patching the global `fetch` and `XMLHttpRequest` and relaying service worker requests.

The standalone backend implements the same REST, ShareDB, messenger and relay protocols as the hosted services. Add behavior behind those contracts so both modes keep using the same frontend feature code. To support a feature locally, supply its service from the local adapter once the worker implements its routes.

Chat and scene/document presence use the existing `RelayServer` client. Its request and response types live in `src/common/relay-protocol.ts`; `src/local/relay.ts` implements rooms in memory. The contract covers membership, broadcasts, direct messages and keepalive. `test/local/relay.test.ts` checks delivery, room isolation, identity and disconnect behavior. All standalone tabs currently share one local user; chat messages are live and are not replayed to newly opened tabs.

## Library integration testing

The Editor is built on the following open source libraries:

| Library                                                   | Details                                     |
| --------------------------------------------------------- | ------------------------------------------- |
| [PlayCanvas Engine](https://github.com/playcanvas/engine) | Powers the Editor's 3D View and Launch Page |
| [Observer](https://github.com/playcanvas/observer)        | Data binding and history                    |
| [PCUI](https://github.com/playcanvas/pcui)                | Front-end component library                 |
| [PCUI-Graph](https://github.com/playcanvas/pcui-graph)    | PCUI plugin for rendering node-based graphs |

To test the integration of these libraries, use [npm link](https://docs.npmjs.com/cli/v9/commands/npm-link). Follow these steps:

1. Create a global link from source

    ```sh
    cd <library>
    npm link
    ```

2. Create a link to the global link

    ```sh
    cd editor
    npm link <library>
    ```

## Test Suite

The test suite for the PlayCanvas Editor uses [Playwright](https://playwright.dev/) for end-to-end testing.

![Playwright](./test-suite/images/playwright.png)

### Tests

Tests are split into two categories:

- `test-suite/test/api` - tests for the Editor API behavior
- `test-suite/test/ui` - tests for the Editor UI behavior

### Running Tests

To run the test suite ensure you have [Docker](https://www.docker.com/) installed. Follow these steps:

1. Create a `.env` file based on the [template](.env.template)

    ```env
    PC_HOST=playcanvas.com
    PC_LOGIN_HOST=login.playcanvas.com
    PC_LAUNCH_HOST=launch.playcanvas.com
    PC_LOCAL_FRONTEND=<true|false>
    PC_COOKIE_NAME=pc_auth
    PC_COOKIE_VALUE=<playcanvas-cookie>
    ```

> [!IMPORTANT]
> The account used must be an existing account. Create one [here](https://login.playcanvas.com)

2. Run the container with Docker compose

    ```sh
    docker compose up
    ```

3. Stop the container with Docker compose

    ```sh
    docker compose down --remove-orphans
    ```

> [!NOTE]
> To build the image from source instead of pulling from the registry append the `--build` flag

### Test Suite Local Development

To create new tests, ensure you have [Node.js](https://nodejs.org/) 18 or later installed. Follow these steps:

1. Install dependencies:

    ```sh
    cd test-suite
    npx playwright install --with-deps
    npm install
    ```

2. Create tests and put them into the respective folders. For dynamic recording of tests run this command:

    ```sh
    npm run codegen
    ```

> [!NOTE]
> Run `npm run` for the full list of npm scripts
