<div align="center">

<img src="apps/desktop/assets/icon.png" width="88" alt="MANGA">

# MANGA

### Local-first ACG reader, player, excerpting, canvas creation, and auditable BYOK Agent workbench

**Read novels, browse manga, watch anime, take excerpts, and assemble rough cuts inside one local desktop workspace.**<br>
Built with Electron, React, SQLite WAL (Schema v22), and multi-process isolation so core reading and playback work completely offline.<br>
Its Bring-Your-Own-Key (BYOK) Agent shares the exact same business command layer, gating high-risk mutations behind in-chat proposal approval cards.

[![License](https://img.shields.io/badge/license-MIT-111111)](LICENSE) [![CI](https://img.shields.io/github/actions/workflow/status/manga/ci.yml?label=CI&color=111111)](本地工程记录) [![Stack](https://img.shields.io/badge/Electron_45_%C2%B7_React_19-111111)](#architecture) [![Schema](https://img.shields.io/badge/SQLite-Schema_v22-111111)](#data-security-and-privacy)<br>
![Windows](https://img.shields.io/badge/Windows_11_x64-0078D4?logo=windows&logoColor=white)

**[Quick Start](#quick-start)** &nbsp;·&nbsp; **[User Guide (zh-CN)](docs/guides/quick-start.md)** &nbsp;·&nbsp; **[CLI & Env Reference (zh-CN)](docs/reference/cli-and-env.md)** &nbsp;·&nbsp; **[Docs Index (zh-CN)](docs/README.md)** &nbsp;·&nbsp; **[Changelog](CHANGELOG.md)** &nbsp;·&nbsp; **Discussions** &nbsp;·&nbsp; **[简体中文](README.md)** &nbsp;·&nbsp; **English**

<br>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/models-settings-dark.png">
  <img src="docs/assets/models-settings-light.png" width="880" alt="MANGA Desktop Settings › Models in light and dark themes: left icon rail and settings directory, right AI runtime switcher and auto-discovered DeepSeek declarative plugin connections for chat, ASR, and TTS">
</picture>

</div>

<br>

## Is MANGA for You?

MANGA stands for **Manga, Anime, Novel, Game, Agent**. Reading novels, viewing comics, watching anime, capturing lines, writing notes, organizing timelines, and clipping footage normally span seven or eight disconnected apps, quickly breaking provenance links back to source material. MANGA consolidates consumption and creation into a single multi-pane workspace backed by a unified content-reference model:

- **Continuous workflow inside one workspace**: Each project and the "Recent" context independently persist their own tabs, split layouts, reading progress, and conversations, while readers, notes, screenshots, video clips, whiteboards, mind maps, drafts, and rough cuts share stable source anchors.
- **Offline-first with instant lightweight open**: Core reading, playback, note-taking, dictation (with optional local offline `sherpa-onnx` models), and stream-copy rough cuts run locally with no account sign-in; Explorer "Open with" launches a zero-database `--manga-light` window for instant image and video viewing.
- **Auditable BYOK Agent and declarative extensions**: Switch symmetrically between the native adapter and `@earendil-works/pi-ai` runtime, with spoiler guards clipped to read progress; deletions, renames, rough-cut edits, and project-package exports are only proposed via approval cards and executed atomically after explicit human confirmation.
- **Data sovereignty and channel isolation**: Production `MANGA` and development `MANGA Dev` are physically isolated with separate databases and encrypted credentials; no cloud hosting, piracy resources, or external content indexes are bundled.

If you only need a standalone image/video viewer or a plain text editor, built-in OS tools or single-purpose utilities are lighter; MANGA is built for Windows 11 users cultivating a personal local library and deep ACG creative workflow.

## Current Status and Capability Boundaries

> This repository is under active development (version `0.1.x`, no public GitHub Release published yet, and manual hardware acceptance is pending). The table below strictly separates **implemented capabilities on `main`** from **planned work** (see [Implementation Status (zh-CN)](docs/delivery/status.md)):

| Capability Area | Status | Current Scope |
| --- | :---: | --- |
| **Reading & Playback** | Implemented | TXT (auto UTF-8 / GBK / GB18030 detection and chapter splitting), EPUB, MOBI, PDF (PDF.js), image folders, CBZ; native video + FFmpeg 8.1 LGPL + JASSUB ASS and broadcast-style text subtitles + `danmaku` overlay; `--manga-light` zero-database viewer |
| **Excerpts, Tags & Dictation** | Implemented | Anchored block notes (Tiptap / CodeMirror 6), full-resolution screenshots, standalone video clips (`video_clips`), cross-work MRU tags and batch tagging; physical Right `Alt` in-app dictation (`sherpa-onnx` isolated `utilityProcess` + GTCRN denoise + ACG phonetic lexicon + optional polish) |
| **Creation & Lossless Rough Cut** | Implemented | `dockview-react` multi-pane splits, flat contextual right dock with one-click insert into whiteboard/mind map/draft, `@xyflow/react` whiteboards and mind maps, mutual embeds, draft revisions/suggestions/diffs, 7-source clip bin, and keyframe-snapped stream-copy rough cuts |
| **Agent, Downloads & Plugins** | Implemented | Native and `@earendil-works/pi-ai` dual runtimes, proposal approval cards, KaTeX/Mermaid/PrismJS chat rendering; declarative DeepSeek plugin (manifest-driven `serverFeatures` for chat/reasoning/web search/ASR/TTS/`deepseek-fetch@1`/`deepseek-ocr@1`), built-in toggleable `rqbit` BitTorrent downloads (Schema v22 queues/work links/50+ public trackers & Settings › Downloads), declarative `acquisition.source` slot with bundled optional DMHY plugin, read-only Bangumi metadata, and optional `sqlite-vec` semantic search |
| **3rd-Party Plugin Sandbox / Cross-Platform / Final EPUB Engine** | Planned | Executable plugins currently use a separate `utilityProcess` as a fault boundary (trusted signed publishers only; full permission sandbox TBD); initial release targets Windows 11 x64 only; final production EPUB/MOBI engine selection remains open |

## Quick Start

**1 · Clone and launch the development host**

```powershell
git clone 本地工程记录
cd manga
pnpm install --frozen-lockfile
pnpm dev                              # Launch dev channel (isolated manga-dev data dir; never touches production)
```

<sub>Prerequisites: Windows 11 x64, Node.js 24.19+ (see `.node-version`), and `pnpm 11.24.0` (pinned in `package.json`). Pass `pnpm dev --isolated` to keep all dev data inside `dist/desktop/development/`. Before first use of video playback, subtitle rendering, voice enhancement, or built-in BitTorrent downloads, fetch pinned bundled tools via `node scripts/tools/fetch-ffmpeg.mjs`, `fetch-silero-vad.mjs`, `fetch-gtcrn.mjs`, `fetch-subtitle-font.mjs`, and `fetch-rqbit.mjs` (full setup and troubleshooting in [Quick Start Guide (zh-CN)](docs/guides/quick-start.md)).</sub>

**2 · Common verification commands**

```powershell
pnpm dev --isolated                   # Run completely isolated inside dist/desktop/development
pnpm test:fast && pnpm typecheck      # Run core Vitest suites and workspace TypeScript typecheck
pnpm verify                           # Run full offline quality gate (docs, publication, workflows, deps, knip, types, tests)
```

<sub>To build a per-user Windows NSIS installer (installs to `%LOCALAPPDATA%\Programs\manga` by default and preserves user data on uninstall) or review maintainer workflows and gate tiers, see [`CONTRIBUTING.md`](CONTRIBUTING.md) and [Quality Gates (zh-CN)](docs/dev-rules/quality-gates.md).</sub>

## Architecture

MANGA is structured as a multi-process local modular monolith: `main.cjs` routes standard launches to the full workspace and `--manga-light` launches to a zero-database process; heavy offline speech inference and executable plugins run in dedicated `utilityProcess` workers; renderers enforce `contextIsolation`, `sandbox`, and narrowed `preload` bridges, converging all writes into a single-writer SQLite WAL database.

```mermaid
flowchart LR
  Boot["bootstrap (main.cjs)"] -->|Standard launch| Full["Electron Main (full-main.cjs)"]
  Boot -->|--manga-light| Light["Light Main (light-main.cjs)"]

  Full <-->|Narrow Preload IPC| UI["Renderer (React 19 · dockview · @xyflow/react)"]
  Full <-->|MessagePort| ASR["ASR utilityProcess (asr-host.cjs · sherpa-onnx)"]
  Full <-->|Managed subprocess| BT["Builtin rqbit (BitTorrent · Apache-2.0)"]
  Full <-->|Signed boundary| Plug["Plugins (utilityProcess / Declarative JSON · Ed25519)"]

  Full --> Core["@manga/app-core · @manga/kernel · @manga/model-protocol"]
  Core --> DB["@manga/storage-drizzle (SQLite v22 · FTS5 · sqlite-vec)"]
  Core --> Net["BYOK / DeepSeek / DMHY / Bangumi / Danmaku"]

  Light --> LightCore["@manga/app-core/light (Zero-DB media entry)"]
```

## Key Features

### Unified Reading, Excerpting, and Context Dock

Readers and video players run directly as workspace tabs with multi-pane splitting and uninterrupted playback when dragging video across panes. The flat contextual right dock adapts automatically to the active object so excerpting, tagging, and direct insertion work seamlessly across works, readers, and creative canvases.

<table>
<tr>
<td width="50%">
<picture>
  <img src="docs/assets/workspace-novel-reading.png" alt="MANGA novel reading workspace: left project and recent sidebar, center multi-tab paginated reader with sentence-level read-aloud highlighting, right contextual dock and quick task entry">
</picture>
</td>
<td width="50%">
<picture>
  <img src="docs/assets/workspace-research-web.png" alt="MANGA project research view: literal and semantic search across works, notes, voice recordings, excerpts, and saved web captures">
</picture>
</td>
</tr>
</table>

| | |
| :-- | :-- |
| **Multi-Format Reading & Video** | TXT (auto UTF-8 / GBK / GB18030 detection and chapter splitting), EPUB, MOBI, PDF (PDF.js), image folders, and CBZ; native video + FFmpeg 8.1 LGPL probe/remux/play-copy, JASSUB ASS styling and bilingual text subtitles, `danmaku` overlay and filtering |
| **Anchored Excerpts & Video Clips** | Tiptap / CodeMirror 6 block notes, native-resolution screenshots (with optional subtitle and danmaku compositing), one-click A–B range saving to standalone `video_clips`, cross-work MRU tag filtering, and batch tagging |
| **Offline In-App Dictation** | Physical Right `Alt` hold-to-talk / double-tap hands-free lock across chat, notes, drafts, whiteboards, mind maps, and `Ctrl+K` search; `SilenceTrimmer` + GTCRN denoise + local CPU `sherpa-onnx` + ACG character/VA phonetic replacement + one-click revert and vocabulary learning |
| **Instant Light Open (`--manga-light`)** | Registers per-user `HKCU` "Open with" candidates for 21 media/CBZ/image extensions (never hijacks file defaults); separate single-instance lock and `%LOCALAPPDATA%\manga\light` storage without loading SQLite, plugins, or Agent |

### Creative Canvases, 7-Source Lossless Rough Cut, and Auditable Agent

When focusing a standalone whiteboard, mind map, draft, or rough-cut tab, the right dock presents the current project's asset pool and target bar for one-click insertion into whiteboards, mind map nodes, single-undo draft insertions, or 7-source clip assembly for stream-copy rough cuts.

<div align="center">
<picture>
  <img src="docs/assets/agent-chat-sources.png" width="760" alt="MANGA built-in Agent chat interface: collapsible reasoning trace, cited web search source badges, answer read-aloud, and auditable call-trace entry">
</picture>
</div>

| | |
| :-- | :-- |
| **Creative Canvases & Mutual Embeds** | `@xyflow/react` whiteboard cards/groups/edges and `d3-hierarchy` single-root mind maps, bidirectional embeds across notes/whiteboards/mind maps with broken-state tracking, multi-version drafts and 6 suggestion categories |
| **7-Source Clip Bin & Stream-Copy Export** | Aggregates video clips, time-ranged notes, voice transcripts, sibling rough cuts, point notes, video screenshots, and project episodes; keyframe snapping, pre-export cut plan with 15 diagnostic checks, and verified FFmpeg stream-copy concatenation |
| **Dual-Runtime BYOK Agent** | Symmetric switching between native adapters and `@earendil-works/pi-ai`; KaTeX math, PrismJS syntax highlighting, and strict-mode Mermaid rendering; sensitive writes require explicit human approval via atomic proposal cards |
| **Built-in Downloads & Declarative Extensions** | Built-in toggleable BitTorrent module (managed `rqbit v9.1.0` with lazy start/idle unload, Schema v22 work links & queues, 50+ public trackers, dedicated Settings › Downloads); bundled zero-code DeepSeek plugin using manifest `serverFeatures` (chat, reasoning, web search, ASR, TTS, `deepseek-fetch@1`, `deepseek-ocr@1`); declarative `acquisition.source` slot & optional bundled DMHY plugin with two-tier smart facets and work-homepage jump-to-search; optional `sqlite-vec` semantic search and read-only Bangumi metadata |

### Also Included

- **Progress-based spoiler guard**: Full-text search, semantic retrieval, and Agent context snapshots can clip strictly to each context's furthest read/watched position.
- **Bangumi metadata decoupled from local identity**: Manual match by ID or URL, diff previews, per-field locking, and deduplicated portrait covers; notes, recordings, screenshots, and glossaries survive moved files and auto-reconnect on fingerprint match.
- **Per-user dual-channel NSIS installers**: No admin rights required (defaults to `%LOCALAPPDATA%\Programs\manga` and `manga-dev`), production and dev channels coexist cleanly, and uninstalling preserves user data and files.
- **Popout mini-windows and read-aloud follow**: Chat, quick note, screenshot, and add-to-roughcut detach into independent windows; answer and TXT/EPUB/MOBI novel read-aloud highlight paragraph-by-paragraph and pause automatically when dictation starts.

<details>
<summary><b>Expand: Repository layout and specialized tooling commands</b></summary>
<br>

| Path | Responsibility |
| --- | --- |
| `apps/desktop` | Electron host: bootstrap router, full main, light main, `asr-host` worker, preload bridges, and React renderer |
| `packages/*` | Shared business packages: `contracts`, `kernel`, `plugin-sdk`, `storage-drizzle`, `model-protocol`, `app-core`, `i18n` |
| `plugins/*` | First-party bundled declarative plugin sources: `provider-deepseek` (DeepSeek model provider) and `source-dmhy` (optional DMHY acquisition source, not auto-installed; BitTorrent engine is now built into `manga.acquisition`) |
| `scripts/` | Verification gates (`verify.mjs`, `quick-gate.mjs`, `check-*.mjs`), packaging/release (`stage.mjs`), and pinned tools (`tools/`) |
| `tests/` | Capability-organized Vitest regression suites (`reading`, `comic`, `video`, `danmaku`, `voice`, `creative`, `agent`, `light`, `update`, etc.) |

Common specialized checks (full flags and environment variables in [CLI & Env Reference (zh-CN)](docs/reference/cli-and-env.md)):

```powershell
node scripts/quick-gate.mjs           # Daily fast gate (static checks + related tests + optional --phases smoke)
node scripts/tools/check-tool-links.mjs --pins   # Offline check for pinned bundled tool lockfile formats
node scripts/check-publication.mjs    # Scan worktree and Git index for paths, secrets, and cross-repo leaks
```

</details>

## Documentation

| | |
| :-- | :-- |
| **[Quick Start Guide (zh-CN)](docs/guides/quick-start.md)** | Environment setup, fetching pinned tools, isolated dev mode, light open, and offline dictation models |
| **[CLI & Env Reference (zh-CN)](docs/reference/cli-and-env.md)** | Desktop CLI flags, `MANGA_*` environment variables, data directory layout, and default keybindings |
| **[Implementation Status (zh-CN)](docs/delivery/status.md)** | Current capability overview, verification baseline, 9 POC proofs, and [Benchmarks & History (zh-CN)](docs/delivery/benchmarks-and-history.md) |
| **[Architecture & Tech Stack (zh-CN)](docs/design/architecture.md)** | Process boundaries, module ownership, and storage invariants (stack evolution in [ADR-0007 (zh-CN)](docs/decisions/0007-technology-stack.md)) |
| **[Developer & Agent Entry (zh-CN)](AGENTS.md)** | Collaboration rules, quality gates, repository map, and module specs (complete index in [Docs Index (zh-CN)](docs/README.md)) |

## Data, Security, and Privacy

- **Partitioned directories & dual-channel isolation**: Production app data lives under `%LOCALAPPDATA%\manga` (dev: `manga-dev`), while user content and downloads live under system Documents/Downloads `manga` (`manga-dev` for dev). All paths are configurable and channels never cross-read; `--manga-light` writes only `<appDataRoot>\light\` using hashed progress keys with zero network calls.
- **Credential and backup hygiene**: API keys and danmaku credentials are encrypted via Electron async `safeStorage` and never written in plaintext to config or exported packages; automatic `premigrate` and `preupdate` database backups strip `dictation_history` and `agent_requests` before running `VACUUM`.
- **Network boundaries & zero telemetry**: MANGA sends zero telemetry. Network requests occur only on explicit user actions (models, Bangumi, danmaku, web fetch, or update checks), with host allowlists, DNS validation, and loopback/private-network blocking enforced on fetches and declarative providers.
- **Signature verification & startup rollback**: First-party plugins and release installers are verified with separate Ed25519 detached signatures; if two consecutive launches fail after an update, the third launch offers a `SHA-512`-verified rollback to the previous version. Report security vulnerabilities privately via [SECURITY.md](SECURITY.md).

## Contributing and License

- Ask questions, report bugs, or propose features in **GitHub Discussions** (Issues and PRs are collaborators-only; see [`CONTRIBUTING.md`](CONTRIBUTING.md) and [`REVIEW.md`](REVIEW.md) — commits follow Conventional Commits, require DCO `Signed-off-by`, and must pass local verification gates).
- Every Monday on `main`, a read-only `Release Build Check` runs ([release.yml](.github/workflows/release.yml)): idle weeks run lightweight tool-link and dependency-audit checks while skipping heavy Windows builds, and the workflow never auto-publishes public GitHub Releases.
- Licensed under the **[MIT](LICENSE)** license; third-party notices for bundled FFmpeg (LGPL), JASSUB, Silero VAD, GTCRN, `rqbit` (Apache-2.0), and other components are listed in [`THIRD-PARTY-NOTICES.txt`](THIRD-PARTY-NOTICES.txt).
