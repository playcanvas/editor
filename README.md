# PlayCanvas Editor

[![Status](https://img.shields.io/github/actions/workflow/status/playcanvas/editor/.github%2Fworkflows%2Ftest-suite-run.yml?label=test%20suite)](https://github.com/playcanvas/editor/actions/workflows/test-suite-run.yml)
[![Github Release](https://img.shields.io/github/v/release/playcanvas/editor)](https://github.com/playcanvas/editor/releases)
[![License](https://img.shields.io/github/license/playcanvas/editor)](https://github.com/playcanvas/editor/blob/main/LICENSE)
[![Discord](https://img.shields.io/badge/Discord-5865F2?style=flat&logo=discord&logoColor=white&color=black)](https://discord.gg/RSaMRzg)
[![Reddit](https://img.shields.io/badge/Reddit-FF4500?style=flat&logo=reddit&logoColor=white&color=black)](https://www.reddit.com/r/PlayCanvas)
[![X](https://img.shields.io/badge/X-000000?style=flat&logo=x&logoColor=white&color=black)](https://x.com/intent/follow?screen_name=playcanvas)

| [User Manual](https://developer.playcanvas.com/user-manual/editor) | [API Reference](https://api.playcanvas.com/editor) | [Blog](https://blog.playcanvas.com) | [Forum](https://forum.playcanvas.com) |

The PlayCanvas Editor is a visual editing environment for building WebGL, WebGPU and WebXR apps. It can be accessed at https://playcanvas.com. This repository is the Editor's frontend. It also runs on its own in your browser, with no account or server.

![Editor](https://raw.githubusercontent.com/playcanvas/editor/refs/heads/main/images/editor.png)

You can see more projects built using the Editor on the [PlayCanvas website](https://playcanvas.com/explore).

> [!TIP]
> **AI-assisted development:** The Editor includes a built-in [Model Context Protocol (MCP) integration](https://github.com/playcanvas/editor-mcp-server), allowing AI assistants to inspect and modify projects directly through an open Editor session.

## Developing with AI

Coding agents: start from the [Editor guides index](https://developer.playcanvas.com/user-manual/editor/llms.txt) and the [Editor API index](https://api.playcanvas.com/editor/llms.txt), which link a Markdown version of every page.

## Quick start

You need [Node.js](https://nodejs.org/) 22.22 or later (see `.nvmrc`).

```sh
git clone https://github.com/playcanvas/editor.git
cd editor
npm install
npm run dev
```

Open http://localhost:3487/editor/scene/1. The Editor loads a sample project that lives in your browser.

## Two ways to run your build

|                                         |           Local mode            |              Hosted, with your frontend               |
| --------------------------------------- | :-----------------------------: | :---------------------------------------------------: |
| Open at                                 | `localhost:3487/editor/scene/1` | `playcanvas.com/editor/scene/<id>?use_local_frontend` |
| **Setup**                               |                                 |                                                       |
| Works without an account                |                ✓                |                           ✗                           |
| Works without the PlayCanvas backend    |                ✓                |                           ✗                           |
| Works offline                           |                ✓                |                           ✗                           |
| Opens your own projects                 |                ✗                |                           ✓                           |
| Keeps changes after the last tab closes |                ✗                |                           ✓                           |
| **Editing**                             |                                 |                                                       |
| Edit scenes and entities                |                ✓                |                           ✓                           |
| Create, duplicate and delete scenes     |                ✓                |                           ✓                           |
| Import models, textures and fonts       |                ✓                |                           ✓                           |
| Compress textures to Basis              |                ✓                |                           ✓                           |
| Templates                               |                ✓                |                           ✓                           |
| Scripts and the code editor             |                ✓                |                           ✓                           |
| Launch                                  |                ✓                |                           ✓                           |
| **Hosted services**                     |                                 |                                                       |
| Asset store                             |                ✗                |                           ✓                           |
| Publish and download builds             |                ✗                |                           ✓                           |
| Version control                         |                ✗                |                           ✓                           |
| Project import and export               |                ✗                |                           ✓                           |
| Collaborate with other users            |                ✗                |                           ✓                           |
| Manage projects, teams and accounts     |                ✗                |                           ✓                           |

Locally, the asset store offers only the Ammo, Basis and Draco modules.

### Hosted, with your frontend

Open a scene on [playcanvas.com](https://playcanvas.com) and add the `use_local_frontend` query parameter:

```
https://playcanvas.com/editor/scene/<YOUR_SCENE_ID>?use_local_frontend
```

The page loads the frontend from `http://localhost:3487` instead of the production build. The code editor and launch page support the same parameter.

## Testing

### Unit tests

`npm test` runs the Mocha tests in `test/`, covering the local backend, shared code, editor modules and scripting. `npm run test:api` builds the Editor API tests and runs them in Karma.

### End-to-end tests

The [Playwright](https://playwright.dev/) suite in `test-suite/` runs the Editor, code editor and launch page against a real backend. [test-suite/README.md](test-suite/README.md) covers setup, running single specs and writing tests.

To run the whole suite with [Docker](https://www.docker.com/):

1. Copy [.env.template](.env.template) to `.env` and fill in the hosts and session cookie. The account must have the `testSuite` flag. Set `PC_HEADER_NAME` and `PC_HEADER_VALUE` if the environment needs an access header.
2. Run `docker compose up`. Add `--build` to build the image from source instead of pulling it.
3. Run `docker compose down --remove-orphans` when you're done.

## Working on dependent libraries

The Editor is built on these open source libraries:

| Library                                                   | Details                                     |
| --------------------------------------------------------- | ------------------------------------------- |
| [PlayCanvas Engine](https://github.com/playcanvas/engine) | Powers the Editor's 3D View and Launch Page |
| [Observer](https://github.com/playcanvas/observer)        | Data binding and history                    |
| [PCUI](https://github.com/playcanvas/pcui)                | Front-end component library                 |
| [PCUI-Graph](https://github.com/playcanvas/pcui-graph)    | PCUI plugin for rendering node-based graphs |

To test a local copy of one with the Editor, use [npm link](https://docs.npmjs.com/cli/v9/commands/npm-link):

```sh
cd <library>
npm link
cd ../editor
npm link <library>
```
