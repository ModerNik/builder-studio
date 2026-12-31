<p align="center">
  <img src=".github/assets/hero.svg" alt="Builder Studio: design Minecraft builds with code and AI" width="100%">
</p>

<p align="center">
  <a href="https://github.com/ModerNik/builder-studio/releases/latest"><img src="https://img.shields.io/badge/Download_for_Windows-x64_installer-2563eb?style=for-the-badge&logo=windows&logoColor=white" alt="Download for Windows"></a>
  <a href="src/renderer/src/pages/docs/content/README.md"><img src="https://img.shields.io/badge/Documentation-Read_the_docs-334155?style=for-the-badge&logo=readthedocs&logoColor=white" alt="Read the docs"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-AGPL--3.0--only-0f766e?style=for-the-badge" alt="License: AGPL-3.0-only"></a>
</p>

<p align="center">
  <b>Builder Studio</b> is a Windows desktop workstation for designing Minecraft builds with code and AI.<br>
  Describe a build, inspect and edit it in 3D, mark what to change, and export a ready-to-paste schematic.
</p>

<p align="center">
  <a href="#how-it-works">How it works</a> ·
  <a href="#features">Features</a> ·
  <a href="#get-started">Get started</a> ·
  <a href="#documentation">Documentation</a> ·
  <a href="#development">Development</a> ·
  <a href="#contributing">Contributing</a> ·
  <a href="#license">License</a>
</p>

---

## How it works

<p align="center">
  <img src=".github/assets/workflow.svg" alt="Brief, Draft, Edit, Review, Export, then the next iteration goes back to Draft" width="100%">
</p>

Every build is a small Python script executed by a dedicated build engine. Because the geometry lives in code, builds stay exact, editable, and repeatable: change a roof pitch, wall height, or material palette and regenerate in seconds.

You can write and edit the script yourself, collaborate with an AI assistant directly inside the app, or connect an external agent over MCP. Builder Studio is where you inspect every version in 3D, make hand edits, compare drafts, record feedback, and export safely to your game.

---

## Features

### 🧱 Live 3D view and hand editor

Inspect every version in a live Three.js 3D viewport rendered with your own Minecraft textures, complete with an interactive axis gizmo, a vertical Y-level clip slider to see inside, and preview render sheets. Switch to the **Editor** panel to modify blocks directly by hand — place, erase, pick, brush, paint, fill, stamp shapes, sculpt terrain, transform selections, measure with the ruler, and undo or redo every edit. Compare any two versions side by side or highlight added, removed, and changed blocks in 3D. Open **Render Studio** (`Ctrl+Shift+E`) to craft showcase renders with lighting and dimension presets, your own Iris or OptiFine shader packs, aspect framing, multi-angle sheets and up to 4K export.

### 🤖 Built-in AI assistant (optional)

Work with **Claude** (Claude Code account), **Codex** (ChatGPT sign-in), **Antigravity** (Google sign-in), **OpenCode** (the model providers you connect to it), or a local **Ollama** model in a docked side panel. The assistant edits build scripts, runs drafts, and displays results directly in the transcript. Setup detects installed CLIs and offers to install the missing ones. Permission modes, parallel variants and rewind support vary by provider. AI is completely optional — every other feature works without it.

### 📌 Visual reviews

Compare up to four versions side by side, pick a favorite, approve finished parts so later drafts preserve them, and drop numbered pins directly on blocks or preview sheets with notes. Saving a review writes structured feedback (`round_N.json` + `DESIGN.md` gist) and sends it straight back to the assistant.

### 🔀 Parallel variants (experimental)

Off by default while it is being reworked: turn it on in **Settings → Experimental**. Explore 2 to 6 directions simultaneously from a single brief or review. Each lane runs in isolation on its own script copy, and you can send every finished variant into one Review to pick the winner.

### 🗺️ Fit builds to your world

Pick a Minecraft save in **Build location** to explore the Overworld, Nether, or End in an interactive 3D world map (**3D**, **Iso**, or **2D**). Scout a terrain footprint before drafting or preview your live 3D `.litematic` build directly on the terrain with position handles, ground snap, and 90° rotation, then save `terrain.npz`, `site.json`, and `ORIGIN = (x, y, z)` in `build.py` with one click. World saves are always read through copies — Builder Studio never writes to your Minecraft world.

### 🧩 Parts, checks, and materials

Browse builds by named parts, color-code or isolate parts in 3D, send selected parts to the assistant with their exact coordinates and code lines, run optional structural lint checks with per-rule and 3D highlight toggles (floating blocks, missing support, gravity blocks, dark areas, fire risk, invalid states, and more), and inspect full material counts.

### 🎨 Reference board and Labs

Keep a per-build reference board (paste screenshots, drop images, save links and notes, filter by type, zoom images in a lightbox, and attach them to chat prompts) and read each build's **Design Log** as a scannable journal of its status, brief, decisions, reviews and exports. Use **Labs** to explore block palettes, color gradients with shade checks, kit catalogs, and prefab libraries.

### 🚀 One-click automatic export

**Export** (`Ctrl+7`, at the end of the build tabs) builds the schematic and saves it to your schematics folder from one button, then updates `DESIGN.md` and commits `builds/<name>` locally. Open **Options** to change the format (`.litematic`, `.schem`, `.nbt`, or `.schematic`) or the folder.

### 🌐 Publish your builds (beta)

Share a finished build on the Builder Studio site with up to 10 pictures, a description, tags and the schematic, then update or remove it from the app. **Publish** appears when the site takes builds and needs a free account. Your build script, chats, references and worlds are never uploaded.

### 📜 Plain files, Git history, and external agents (MCP)

There is no proprietary database and no vendor lock-in: builds are plain files in a workspace folder you choose, with local Git history for every build. Want to use **Claude Code**, **Codex CLI**, or **Claude Desktop** outside the app (including with a Claude subscription)? Builder Studio exposes a loopback-only MCP server at `http://127.0.0.1:7341/mcp` so external agents can view builds and open reviews directly inside the app.

---

## Get started

### Install

1. Download the latest Windows installer (`builder-studio-<version>-setup.exe`) from [GitHub Releases](https://github.com/ModerNik/builder-studio/releases/latest).
2. Run the installer. It installs per user into `%LOCALAPPDATA%\Programs\builder-studio` (no administrator rights required).
   > **Note:** Releases are not code-signed yet, so Windows SmartScreen may show a one-time prompt: select **More info → Run anyway**.
3. Follow the first-run setup guide to choose your workspace, prepare the managed build tools, detect your Minecraft installation, and optionally connect an AI assistant.
4. Click **New build** and press `Ctrl+Enter` to generate your first draft.

Installed copies check for new releases automatically and update in the background.

### Requirements

| Requirement       | Details                                                                                                                                                                                           |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **OS**            | Windows 10 or 11 (x64)                                                                                                                                                                            |
| **Minecraft**     | Minecraft Java Edition **1.12 – 26.3** (default `26.3`) for block textures, plus [Litematica](https://modrinth.com/mod/litematica) / WorldEdit to paste exports                                   |
| **AI (optional)** | A Claude Code account, a ChatGPT account, an eligible Google account, OpenCode with any model provider, a local Ollama server, or an external MCP client (Claude Code, Codex CLI, Claude Desktop) |

---

## Documentation

Full documentation lives in [`src/renderer/src/pages/docs/content/`](src/renderer/src/pages/docs/content/README.md) and is also built into the app under **Settings → Advanced → Documentation**.

| Guide                                                                                     | Covers                                                                                            |
| ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| [Getting started](src/renderer/src/pages/docs/content/getting-started.md)                 | Installation, first-run setup, build tools, updates                                               |
| [Workspace and files](src/renderer/src/pages/docs/content/workspace.md)                   | Workspace layout, build files, `DESIGN.md`, Git history, importing builds                         |
| [Building and viewing](src/renderer/src/pages/docs/content/building.md)                   | Gallery, 3D viewer, hand editor, Compare/Diff, Parts, Checks, keyboard shortcuts                  |
| [Review, design log and export](src/renderer/src/pages/docs/content/review-and-export.md) | Visual reviews, block pins, Design log, automatic 1-button Export                                 |
| [Planning tools](src/renderer/src/pages/docs/content/planning-tools.md)                   | Build location (site picker), References board, Variants (experimental), Labs                     |
| [Providers](src/renderer/src/pages/docs/content/ai-assistant.md)                          | Claude, Codex, Antigravity, OpenCode, Ollama, permissions, sessions, slash commands, studio tools |
| [External agents (MCP)](src/renderer/src/pages/docs/content/external-agents.md)           | Loopback MCP server setup for Claude Code, Codex CLI, and Claude Desktop                          |
| [Settings reference](src/renderer/src/pages/docs/content/settings.md)                     | Every Settings section, override, and `settings.json` key with its default                        |

---

## Development

### Prerequisites

- **Node.js 24+** and **npm**
- **Windows 10/11 x64** (for running the Electron app and packaging)
- **Python 3.14+** (only required when assembling a verified engine runtime archive)

### Running and testing locally

You can work on the Electron shell, 3D viewer, hand editor, UI kit, docs, and unit tests directly from this repository without engine source access:

```bash
npm install
npm run typecheck
npm run lint
npm test
npm run dev
```

| Command                      | Description                                                                    |
| ---------------------------- | ------------------------------------------------------------------------------ |
| `npm run dev`                | Start Electron + Vite dev server with hot reload (includes the `/kit` UI view) |
| `npm run typecheck`          | Run `typecheck:node` (main/preload) and `typecheck:web` (renderer)             |
| `npm run lint`               | Run ESLint (including Feature-Sliced Design layer and design-system checks)    |
| `npm test`                   | Run the Vitest unit test suite (`*.test.ts`)                                   |
| `npm run format`             | Format the repository with Prettier                                            |
| `npm run build`              | Typecheck and compile main, preload, and renderer bundles                      |
| `npm run build:renderer-lib` | Build the standalone Three.js renderer ES module (`out/bs-renderer/`)          |

To run against an isolated Electron profile without modifying your real profile, point `BS_USER_DATA` at a throwaway folder under `out/` and delete it afterwards. In development (including linked git worktrees), an empty `BS_USER_DATA` profile automatically inherits your local `%APPDATA%\builder-studio\settings.json` and `.env*` overrides so engine and Minecraft paths work immediately. **It opens your real workspace too:** set `BS_WORKSPACE` to a separate copy, and `BS_SCHEMATICS` to a separate export folder, before you change or export builds:

```powershell
$env:BS_USER_DATA = 'out/test-profile'; npx electron-vite dev -- --remote-debugging-port=9223
```

Add `$env:BS_CLEAN_PROFILE = '1'` when you want a completely unconfigured first-run profile; only `BS_USER_DATA` is then read from `.env*`. To override specific paths or settings across all worktrees (such as pointing `BS_WORKSPACE` at a separate dev workspace), copy [`.env.example`](.env.example) to `.env` (gitignored) in the primary checkout. Development `.env*` files are loaded only when running unpackaged (`npm run dev` / `npm start`) and never in packaged releases or unit tests.

### Assembling a runtime and packaging (maintainers)

Official installers pair this application with a pinned, checksum-verified Windows x64 engine distribution (`runtime/engine.json`):

```bash
python scripts/build-runtime.py --engine-archive <verified-archive.zip>
npm run prepare:delivery
npm run build:win
```

In **Settings → Advanced**, set **Python runtime** to `out/runtime/engine/runtime/python.exe` (or set `BS_ENGINE_PYTHON` in your environment to enable engine-backed tests).

Pushing a `v*` tag (`npm version <patch|minor|major> && git push --follow-tags`) makes `.github/workflows/release.yml` build the release from `main` and upload it as a draft GitHub release. Publish the draft by hand as a full release marked latest: installed copies only update from the latest published release. Sign the tag (`git config --global tag.gpgSign true`, with the signing key added to GitHub): GitHub shows an unsigned annotated tag without the **Verified** badge.

---

## Project structure

```text
├── docs/
│   └── DESIGN.md                  # UI design system, tokens, and component specifications
├── legal/                         # AGPL section 7 terms/permissions, licensing map, shadcn MIT notice
├── runtime/                       # Pinned engine & portable Git source manifests
├── scripts/                       # Runtime assembly, license auditing, and packaging checks
└── src/
    ├── main/                      # Electron main process (IPC, workspace, engine bridge, agents, MCP, updater)
    ├── preload/                   # Context-isolated preload bridge
    ├── shared/                    # Shared Zod schemas, IPC types, Minecraft version definitions
    └── renderer/src/              # React 19 + Tailwind CSS v4 UI (Feature-Sliced Design)
        ├── app/                   # Shell, router, global styles & theme tokens (main.css)
        ├── pages/                 # Route screens (gallery, workspace, review, ship, settings, docs, dev /kit)
        ├── widgets/               # Composite blocks (workbench-shell, block-editor, version-compare)
        ├── features/              # Cross-page actions (agent-chat, block-tools, schematic/project import)
        ├── entities/              # Domain models & Three.js viewer
        └── shared/                # UI kit primitives, IPC client, domain-free utilities
```

---

## Contributing & Security

- **Contributing:** See [CONTRIBUTING.md](CONTRIBUTING.md) for development guidelines, Feature-Sliced Design rules, UI kit workflow ([docs/DESIGN.md](docs/DESIGN.md)), and commit/PR conventions.
- **Security:** See [SECURITY.md](SECURITY.md) for reporting vulnerabilities and details on local sandboxing and credential handling.

---

## Related

- **BS Engine:** Separately licensed proprietary build engine (source is private), distributed only in compiled form through official Builder Studio releases.

---

## License

Builder Studio application and renderer source code is licensed under **AGPL-3.0-only**, with the integration permission in [legal/ADDITIONAL_PERMISSIONS.md](legal/ADDITIONAL_PERMISSIONS.md) and the attribution and naming terms in [legal/ADDITIONAL_TERMS.md](legal/ADDITIONAL_TERMS.md). See [LICENSE](LICENSE), [NOTICE](NOTICE), and the [component license map](legal/licensing.md) for full details.

- **Copyleft:** Anyone who distributes a modified version must publish its complete Corresponding Source under AGPL-3.0-only, use a different name and icon, clearly note that it was changed, and credit `"Based on Builder Studio by ModerNik"`.
- **BS Engine:** Separately proprietary and licensed only as part of official Builder Studio releases; this repository grants no engine redistribution or integration rights. Forks may implement the documented engine contract or obtain separate permission.
- **3D Renderer & Textures:** The 3D viewer is Builder Studio's own Three.js renderer built on permissively licensed dependencies. Minecraft textures are never bundled — they are extracted locally from your own Minecraft installation.

> **NOT AN OFFICIAL MINECRAFT PRODUCT. NOT APPROVED BY OR ASSOCIATED WITH MOJANG OR MICROSOFT.**
