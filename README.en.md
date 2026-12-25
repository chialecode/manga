<div align="center">

<img src="apps/desktop/assets/icon.png" width="96" alt="MANGA">

# MANGA

### Read, note, and create in one place.

**Bring your local novels, comics, and anime into a single workspace where every note stays anchored to its exact page or frame.**<br>
Stop bouncing between readers, note apps, whiteboards, and chat windows—ideas and source material flow straight into one creative pipeline.<br>
Local-first with no account required; your original files and notes always stay on your own drive.

[![License](https://img.shields.io/badge/license-MIT-111111)](LICENSE) [![CI](https://img.shields.io/github/actions/workflow/status/manga/ci.yml?branch=main&label=CI&color=111111)](本地工程记录) ![Windows 11](https://img.shields.io/badge/Windows_11-0078D4?logo=windows&logoColor=white)

**[Quick Start](#quick-start)** &nbsp;·&nbsp; **[Guide (zh-CN)](docs/guides/quick-start.md)** &nbsp;·&nbsp; **[Reference (zh-CN)](docs/reference/cli-and-env.md)** &nbsp;·&nbsp; **[Changelog](CHANGELOG.md)** &nbsp;·&nbsp; **Discussions** &nbsp;·&nbsp; [简体中文](README.md) · **English**

<br>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/hero-workspace-dark.png">
  <img src="docs/assets/hero-workspace-light.png" width="900" alt="MANGA main workspace: project and recent works sidebar on the left, novel reading view in the center, and contextual right dock showing tagged anchored notes and quick-note capture">
</picture>

</div>

<br>

## Is MANGA for you?

After finishing a light novel volume or a few manga chapters, screenshots live in one folder, quotes sit in a scratchpad, and plot theories vanish inside chat history. MANGA brings reading, capturing, and creative synthesis into one calm desktop window:

- **One shelf for three media**: Manage local novels, comics, and anime together with seamless resume—without touching or reorganizing your original files.
- **Anchored capture while you read**: Jot notes, grab screenshots, or mark video clips in the right dock, automatically linked back to the exact chapter, page, or timestamp.
- **Turn fragments into finished work**: Pull notes directly onto project whiteboards, mind maps, and long-form drafts without breaking your train of thought.
- **AI that helps without overstepping**: Bring your own API keys; the assistant reads only what you authorize and asks for explicit confirmation before renaming, deleting, or editing project assets.

If you read novels, comics, or watch anime and love tracking foreshadowing, archiving references, or writing essays, MANGA is built for you. If you only open an occasional ebook or single episode, a lightweight standalone reader or video player will be simpler.

First-class target is Windows 11 (64-bit). Prebuilt public installers are not published yet; you can run the full app directly from source today.

## Quick Start

**1 · Clone and launch.**

```bash
git clone 本地工程记录
cd manga
pnpm install
pnpm dev
```

<sub>Running from source requires Node.js 24.19+ and pnpm 11.24.0 (desktop built with Electron 45 and React 19). `pnpm dev` uses an isolated development profile by default (or pass `--isolated` to stay inside the repository) so your main data is never touched; placing an empty `.manga-portable` marker next to the executable activates portable mode inside a sibling `data/` directory. To fetch optional local tools for video playback, subtitle fonts, offline dictation, or the built-in download engine, follow the [Quick Start Guide (zh-CN)](docs/guides/quick-start.md).</sub>

**2 · Link your local folders.** Open **Settings › Library** and authorize the folders containing your novels, comics, or anime. MANGA indexes them in place without moving or altering original files.

**3 · Read, capture, and connect models on demand.** Open any title to take tagged notes in the right dock; whenever you want AI assistance or web search, add your own provider keys under **Settings › Models**.

Use **Settings › Plugins** to install or remove Bangumi, DanDanPlay, web clipping, speech model downloads, public trackers, online updates, DeepSeek and DMHY individually. The right dock menu switches between notes, screenshots, clips, recordings and chat.

## Features

### Unified Library & Focused Reading

Your local collection is cleanly organized across novels, comics, and anime with covers, reading progress, and shelf status at a glance. The multi-tab reader offers customizable typography, reading themes, and distraction-free flow.

<img src="docs/assets/library-shelf.png" width="900" alt="MANGA unified library shelf showing categorized novel and comic covers, reading progress bars, and shelf status badges">

| | |
| :-- | :-- |
| **Ready for common formats** | Reads TXT (with automatic GBK/GB18030 chapter splitting), EPUB, MOBI, PDF, CBZ, and image folders |
| **Zero file intrusion** | Scans authorized folders in place while keeping covers, progress, and tags neatly separated |
| **Fast filtering & metadata** | Filter by reading state or search instantly, with optional Bangumi metadata linking |
| **Context-aware progress** | Reading positions stay independent across creative projects so research never overwrites leisure reading |

### Creative Projects & Visual Canvas

When a work deserves a deeper dive, spin up a creative project: gather works, anchored notes, screenshots, and clips under one scope, arrange plotlines on an infinite canvas, and grow them into outlines and essays.

<img src="docs/assets/creative-whiteboard.png" width="900" alt="MANGA creative whiteboard displaying color-coded story groups, clue cards, a live referenced note card, and labeled connections">

| | |
| :-- | :-- |
| **Infinite whiteboard** | Organize cards, groups, and labeled edges freely, and insert notes straight from the contextual right dock |
| **Live references, never copies** | Referenced cards stay linked to their source notes and works so updates stay automatically in sync |
| **Mind maps, drafts & rough cuts** | Move effortlessly between mind maps, versioned long-form drafts, and timeline video rough cuts inside one project |
| **Portable project bundles** | Export an entire project with its layout and reference snapshots for backup or sharing |

### Auditable BYOK AI Assistant

Connect your preferred LLM provider to cross-check plot threads, summarize project notes, or polish drafts against your real local sources. Everything the assistant reads, thinks, and proposes stays completely transparent.

<img src="docs/assets/agent-chat-audit.png" width="900" alt="MANGA auditable AI conversation showing model badge, collapsible reasoning trace, structured note-backed analysis, and an interactive rename proposal card with confirm and reject buttons">

| | |
| :-- | :-- |
| **Strict scope boundaries** | The assistant sees only the currently authorized work or project—never unrelated folders on your disk |
| **Approval before writes** | Destructive or structural edits always appear as reviewable proposal cards waiting for your click |
| **Full inspection trail** | Review collapsible reasoning traces, tool steps, token/cache stats, and full request logs anytime |
| **Bring your own keys** | Works with OpenAI-compatible endpoints and declarative provider plugins; keys stay encrypted in OS credential storage |

### Built-in Downloads & Source Plugins

A built-in BitTorrent engine and clean transfer queue let you download directly into authorized library folders, then automatically verify, publish, and link completed files straight onto your shelf.

<img src="docs/assets/downloads-manager.png" width="900" alt="MANGA built-in downloads manager showing engine readiness, speed controls, and queued, paused, and completed transfers linked directly to library works">

| | |
| :-- | :-- |
| **All-in-one transfer queue** | Supports magnet links and `.torrent` files, folder-tree file selection, bandwidth limits, and automatic library import |
| **Linked to your shelf** | Completed transfers stay attached to their works so you can open or reveal them in one click |
| **Extensible discovery** | Dual tasks and search views with optional declarative source plugins enabled only when you choose |

### Also

- **Anime playback, subtitles & danmaku**: Local video player with crisp ASS subtitle rendering, optional DanDanPlay danmaku matching, A-B clip saving, and a 7-source rough-cut clip bin.
- **Offline voice dictation**: Fully local speech recognition with custom ACG term correction so your voice never leaves the machine.
- **Instant light preview**: Open a standalone local video or comic via `--manga-light` in a split second without loading the full library, plugins, or AI runtime.
- **In progress**: Core reading, anchored notes, creative studio, auditable AI proposals, offline dictation, and built-in downloads are all merged on `main`; public signed installers and cross-platform support remain in progress—see [Implementation Status (zh-CN)](docs/delivery/status.md) and [Roadmap & Acceptance (zh-CN)](docs/delivery/roadmap-and-acceptance.md).

## Documentation

| | |
| :-- | :-- |
| **[Quick Start Guide (zh-CN)](docs/guides/quick-start.md)** | Environment setup, fetching bundled tools, isolated runs, and troubleshooting |
| **[CLI, Env & Shortcuts Reference (zh-CN)](docs/reference/cli-and-env.md)** | Launch flags, directory layout, environment variables, and default keybindings |
| **[Implementation Status (zh-CN)](docs/delivery/status.md)** | Current module readiness, verification coverage, and known limits |
| **[Full Documentation Index (zh-CN)](docs/README.md)** | Complete directory of user guides, product requirements, design docs, and module specs |
| **[Architecture & Contributing (zh-CN)](docs/design/architecture.md)** | System architecture design, repository layout, and [Contributing Guide](CONTRIBUTING.md) |

## Privacy & Data

MANGA runs locally by default with no account sign-in and zero telemetry. Your media stays inside the folders you choose, while notes, progress, and indexes live in a local SQLite database with automatic safety backups. Model API keys are encrypted via Windows OS credential storage and never written in plaintext to configs or logs. Enabling the offline privacy lock (`MANGA_OFFLINE_LOCK=1`) blocks all outbound network requests at the transport layer for guaranteed zero-byte offline operation. Please report security issues privately via [SECURITY.md](SECURITY.md).

## Community & License

Questions, feature ideas, or bug reports? Join **Discussions** or open an **Issue**; contributors can start with [CONTRIBUTING.md](CONTRIBUTING.md).

Released under the [MIT](LICENSE) license; third-party notices live in [THIRD-PARTY-NOTICES.txt](THIRD-PARTY-NOTICES.txt).
