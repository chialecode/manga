<div align="center">

<img src="apps/desktop/assets/icon.png" width="88" alt="MANGA">

# MANGA

### 本地优先的 ACG 阅读观影、素材摘录、白板创作与可审计 BYOK Agent 工作台

**读小说、看漫画、追动漫、做摘录与剪粗剪，全部留在同一个本地桌面工作区。**<br>
以 Electron、React、SQLite WAL（Schema v22）与双进程隔离构建，基础阅读播放完全离线可用。<br>
自带模型密钥（BYOK）的内置 Agent 共用同一业务命令层，高风险改动一律经对话提议卡片确认后执行。

[![License](https://img.shields.io/badge/license-MIT-111111)](LICENSE) [![CI](https://img.shields.io/github/actions/workflow/status/manga/ci.yml?label=CI&color=111111)](本地工程记录) [![Stack](https://img.shields.io/badge/Electron_45_%C2%B7_React_19-111111)](#整体架构) [![Schema](https://img.shields.io/badge/SQLite-Schema_v22-111111)](#数据安全与隐私)<br>
![Windows](https://img.shields.io/badge/Windows_11_x64-0078D4?logo=windows&logoColor=white)

**[快速开始](#快速开始)** &nbsp;·&nbsp; **[使用指南](docs/guides/quick-start.md)** &nbsp;·&nbsp; **[命令与配置参考](docs/reference/cli-and-env.md)** &nbsp;·&nbsp; **[文档索引](docs/README.md)** &nbsp;·&nbsp; **[变更日志](CHANGELOG.md)** &nbsp;·&nbsp; **讨论区** &nbsp;·&nbsp; **简体中文** &nbsp;·&nbsp; **[English](README.en.md)**

<br>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/models-settings-dark.png">
  <img src="docs/assets/models-settings-light.png" width="880" alt="MANGA 桌面端「设置 › 模型」亮暗双主题界面：左侧为应用图标栏与设置目录，右侧展示 AI 运行时切换及 DeepSeek 声明式插件自动发现的对话、语音识别与语音合成连接">
</picture>

</div>

<br>

## 是否适合你？

MANGA 取自 **Manga、Anime、Novel、Game、Agent**。看小说、看漫画、追番、截台词、写笔记、整理时间线与剪辑素材通常分散在七八个软件里，原作出处与创作草稿很快断链。MANGA 用单一多栏工作区把消费与创作收拢到同一套内容引用模型中：

- **同一工作区内的连续工作流**：项目与“最近”各自保存标签页、分屏布局、阅读进度与对话，阅读器、笔记、截图、视频片段、白板、导图、文稿与粗剪共享稳定锚点。
- **离线优先与低门槛轻量打开**：基础阅读、播放、笔记、听写（可选本地离线 `sherpa-onnx` 模型）与无转码粗剪全部本地运行，无需账号登录；通过资源管理器“打开方式”可直达零数据库的 `--manga-light` 极速看图看片窗口。
- **可审计的 BYOK Agent 与声明式扩展**：自研与 `@earendil-works/pi-ai` 双运行时对等切换，防剧透按已读位置过滤；删除、重命名、粗剪修改与项目包导出只由提议卡片发起，经人工确认后原子执行。
- **数据主权与通道隔离**：正式版 `MANGA` 与开发版 `MANGA Dev` 物理隔离，数据库与凭据不混用；不提供云端托管，也不内置任何盗版资源或外部片源索引。

如果你只需要一个独立的轻量看图/视频播放器或纯文本编辑器，系统自带工具或单一用途软件更合适；MANGA 面向愿意在 Windows 11 本地沉淀个人资料库与深度二次元创作流的用户。

## 当前进度与能力边界

> 本仓库处于积极开发期（当前版本 `0.1.x`，尚未对外发布公开 GitHub Release，人工实机验收尚未完成）。下表严格区分 **当前 `main` 已实现能力** 与 **规划中能力**（详见[实现现状](docs/delivery/status.md)）：

| 能力域 | 状态 | 当前说明 |
| --- | :---: | --- |
| **阅读与观影** | 已实现 | TXT（含 GBK/GB18030 自动编码识别与自动切章）、EPUB、MOBI、PDF（PDF.js）、图片目录、CBZ；原生视频 + FFmpeg 8.1 LGPL + JASSUB ASS/国标文本字幕 + `danmaku` 弹幕；`--manga-light` 独立轻量打开窗口 |
| **摘录、标签与听写** | 已实现 | 位置锚点笔记（Tiptap / CodeMirror 6）、原图截图、独立视频片段（`video_clips`）、跨作品 MRU 标签与批量打标；物理右 `Alt` 听写（独立子进程 `sherpa-onnx` + GTCRN 降噪 + 二次元词库音近替换 + 可选润色） |
| **创作与无损粗剪** | 已实现 | `dockview-react` 多栏分屏、右侧平级情境停靠栏与一键直插白板/导图/文稿、`@xyflow/react` 白板与思维导图、三者互嵌、文稿版本/建议/差异、7 源粗剪素材箱与关键帧对齐无转码粗剪 |
| **Agent、下载与插件** | 已实现 | 自研与 `@earendil-works/pi-ai` 双运行时、提议卡片审批、KaTeX/Mermaid/PrismJS 聊天渲染；DeepSeek 声明式插件（按清单 `serverFeatures` 声明对话/思考/搜索/ASR/TTS/`deepseek-fetch@1`/`deepseek-ocr@1`）、内置可启停 `rqbit` BitTorrent 下载（Schema v22 队列/作品关联/50+ 公共 Tracker 加速与「设置 › 下载」）、声明式 `acquisition.source` 槽与随包可选 DMHY 插件、Bangumi 只读元数据与可选 `sqlite-vec` 语义检索 |
| **第三方插件沙箱 / 跨平台 / EPUB 引擎定稿** | 规划中 | 可执行插件当前以独立 `utilityProcess` 作为故障边界（仅收可信签名发布者，完整权限沙箱待定）；首版仅面向 Windows 11 x64；EPUB/MOBI 生产引擎选型待最终定稿 |

## 快速开始

**1 · 克隆并启动开发宿主**

```powershell
git clone 本地工程记录
cd manga
pnpm install --frozen-lockfile
pnpm dev                              # 启动开发通道（独立数据目录 manga-dev，不触碰正式版）
```

<sub>前置条件：Windows 11 x64、Node.js 24.19+（见 `.node-version`）与 `pnpm 11.24.0`（`package.json` 锁定）。如需将开发数据完全限制在仓库内 `dist/desktop/development/`，执行 `pnpm dev --isolated`。首次使用视频播放、字幕渲染、语音增强或内置 BitTorrent 下载前，请先运行 `node scripts/tools/fetch-ffmpeg.mjs`、`fetch-silero-vad.mjs`、`fetch-gtcrn.mjs`、`fetch-subtitle-font.mjs`、`fetch-rqbit.mjs` 拉取校验锁定的随包工具（完整步骤与排障见[快速上手指南](docs/guides/quick-start.md)）。</sub>

**2 · 常用验证命令**

```powershell
pnpm dev --isolated                   # 在仓库内 dist/desktop/development 完全隔离运行
pnpm test:fast && pnpm typecheck      # 运行核心 Vitest 套件与全仓 TypeScript 类型检查
pnpm verify                           # 运行完整离线质量门禁（文档、公开卫生、工作流、依赖、knip、类型与测试）
```

<sub>如需打包每用户 Windows NSIS 安装包（默认安装至 `%LOCALAPPDATA%\Programs\manga`，卸载自动保留用户数据），或了解维护者流程与质量门禁分层，请参阅 [`CONTRIBUTING.md`](CONTRIBUTING.md) 与 [质量门禁](docs/dev-rules/quality-gates.md)。</sub>

## 整体架构

MANGA 采用多进程隔离的本地模块化单体：`main.cjs` 按启动参数分流完整工作区与零数据库轻量进程；重型原生离线语音推理与可执行插件运行在独立 `utilityProcess` 中；渲染进程严格锁定 `contextIsolation`、`sandbox` 与受限 `preload` 桥接，所有持久化写入收敛于单写者 SQLite WAL。

```mermaid
flowchart LR
  Boot["bootstrap (main.cjs)"] -->|常规启动| Full["Electron Main (full-main.cjs)"]
  Boot -->|--manga-light| Light["Light Main (light-main.cjs)"]

  Full <-->|受限 Preload IPC| UI["Renderer (React 19 · dockview · @xyflow/react)"]
  Full <-->|MessagePort| ASR["ASR utilityProcess (asr-host.cjs · sherpa-onnx)"]
  Full <-->|按需受管子进程| BT["Builtin rqbit (BitTorrent · Apache-2.0)"]
  Full <-->|签名进程边界| Plug["Plugins (utilityProcess / 声明式 JSON · Ed25519)"]

  Full --> Core["@manga/app-core · @manga/kernel · @manga/model-protocol"]
  Core --> DB["@manga/storage-drizzle (SQLite v22 · FTS5 · sqlite-vec)"]
  Core --> Net["BYOK / DeepSeek / DMHY / Bangumi / 弹幕"]

  Light --> LightCore["@manga/app-core/light (零数据库媒体子入口)"]
```

## 核心功能

### 单工作区阅读、摘录与情境停靠栏

阅读器与播放器直接作为工作区标签页运行，支持多栏分屏且跨栏拖拽视频不中断播放；右侧平级情境停靠栏随当前激活对象自动切换，可在作品页、阅读器与创作对象之间一键完成摘录、打标与直插。

<table>
<tr>
<td width="50%">
<picture>
  <img src="docs/assets/workspace-novel-reading.png" alt="MANGA 小说阅读工作区：左侧为项目与最近导航，中间为多标签翻页阅读器与朗读逐段高亮，右侧为情境停靠栏与快捷任务入口">
</picture>
</td>
<td width="50%">
<picture>
  <img src="docs/assets/workspace-research-web.png" alt="MANGA 项目材料搜寻界面：支持在作品、笔记、录音、摘录与网页间按字面或语义检索，并联动网页搜索与正文抓取保存">
</picture>
</td>
</tr>
</table>

| | |
| :-- | :-- |
| **多格式阅读与观影** | TXT（自动识别 UTF-8 / GBK / GB18030 并智能切章）、EPUB、MOBI、PDF（PDF.js）、图片目录与 CBZ；原生视频 + FFmpeg 8.1 LGPL 探测/重封装/播放副本、JASSUB ASS 特效与国标双语文本字幕、`danmaku` 弹幕叠加与过滤 |
| **锚点摘录与独立视频片段** | Tiptap / CodeMirror 6 块笔记、原图分辨率截图（含可选字幕与弹幕合成）、A-B 区间一键存为独立视频片段（`video_clips`）、跨作品 MRU 最近标签筛选与批量打标 |
| **离线应用内听写** | 物理右 `Alt` 按住说话 / 双击免提锁定，覆盖对话、笔记、文稿、白板、导图与 `Ctrl+K` 搜索框；`SilenceTrimmer` 静默裁剪 + GTCRN 降噪 + `sherpa-onnx` 本地 CPU 推理 + 二次元角色/声优词库音近替换 + 一步恢复原文与学词 |
| **极速轻量打开 (`--manga-light`)** | 通过 `HKCU` 注册 21 种音视频/CBZ/图片扩展名的“打开方式”候选（绝不篡改默认应用）；独立单实例锁与 `%LOCALAPPDATA%\manga\light` 隔离存储，不加载数据库、插件或 Agent |

### 创作画布、7 源无损粗剪与可审计 Agent

在白板、思维导图、文稿与粗剪独立标签页下，右侧停靠栏直接展示当前项目素材池与目标条，支持一键加入白板、挂到指定导图节点、单步可撤销插入文稿，或从 7 类来源汇聚视频片段进入无转码粗剪序列。

<div align="center">
<picture>
  <img src="docs/assets/agent-chat-sources.png" width="760" alt="MANGA 内置 Agent 对话界面：展示可折叠思考过程、联网搜索引用来源角标、回答朗读与可审计的调用记录入口">
</picture>
</div>

| | |
| :-- | :-- |
| **创作工作区与互嵌** | `@xyflow/react` 白板卡片/分组/连线与 `d3-hierarchy` 单根思维导图、笔记/白板/导图双向互嵌与失效态追踪、文稿多版本与 6 类差异建议 |
| **7 源粗剪素材箱与无转码导出** | 汇聚视频片段、时间区间笔记、录音转写、同项目粗剪、单点笔记、视频截图与项目分集；关键帧刻度吸附、导出前切点与 15 类问题核对、FFmpeg 无转码逐段拼接并按时长与帧数校验 |
| **双运行时 BYOK Agent** | 自研适配器与 `@earendil-works/pi-ai` 运行时对等切换；支持 KaTeX 数学公式、PrismJS 代码高亮与严格模式 Mermaid 图表；敏感写操作通过提议卡片经人工确认后原子消费 |
| **内置下载与声明式扩展** | 内置可启停 BitTorrent 模块（受管 `rqbit v9.1.0` 懒启动与空闲卸载、Schema v22 作品关联与并发队列、50+ 公共 Tracker 加速、独立「设置 › 下载」）；随包 DeepSeek 声明式插件按 `serverFeatures` 声明对话/思考/搜索/ASR/TTS/`deepseek-fetch@1`/`deepseek-ocr@1`；声明式 `acquisition.source` 槽与随包可选 DMHY 插件支持双层智能分面与作品主页一键跳转搜索；可选 `sqlite-vec` 语义检索与 Bangumi 只读元数据 |

### 其他特性

- **按已读位置防剧透**：全文搜索、语义检索与 Agent 上下文快照均可按各上下文已读进度裁剪，避免跨卷剧透。
- **Bangumi 元数据与本地身份解耦**：支持按条目 ID/链接手动匹配、差异预览、字段锁定与竖版封面原图去重存储；文件移走后笔记、录音、截图与词典完整保留，同指纹文件回归即自动重连。
- **按用户 NSIS 双通道安装**：无需管理员权限（默认装入 `%LOCALAPPDATA%\Programs\manga` 与 `manga-dev`），正式版与开发版共用机器互不干扰，卸载自动保留应用数据与个人文件。
- **小窗口与朗读跟随**：对话、速记、截图与加入粗剪支持移出主窗口独立停靠；回答与 TXT/EPUB/MOBI 小说支持逐段高亮朗读与翻页跟随，开始听写时自动暂停。

<details>
<summary><b>展开查看：仓库目录速览与轻量/工具命令</b></summary>
<br>

| 路径 | 职责 |
| --- | --- |
| `apps/desktop` | Electron 宿主：引导入口、主进程、轻量进程、`asr-host` 子进程、预加载桥接与 React 渲染层 |
| `packages/*` | 共用业务包：`contracts`、`kernel`、`plugin-sdk`、`storage-drizzle`、`model-protocol`、`app-core`、`i18n` |
| `plugins/*` | 第一方随包声明式插件源码：`provider-deepseek`（DeepSeek 模型提供者）与 `source-dmhy`（可选 DMHY 下载源，默认不自动安装；BitTorrent 引擎已内置于 `manga.acquisition` 模块） |
| `scripts/` | 验证门禁（`verify.mjs`、`quick-gate.mjs`、`check-*.mjs`）、打包发布（`stage.mjs`）与随包工具锁（`tools/`） |
| `tests/` | 按能力分目录的 Vitest 回归套件（`reading`、`comic`、`video`、`danmaku`、`voice`、`creative`、`agent`、`light`、`update` 等） |

常用专项命令（全量参数与环境变量见 [命令与配置参考](docs/reference/cli-and-env.md)）：

```powershell
node scripts/quick-gate.mjs           # 日常快速门禁（静态检查 + 变更相关测试 + 可选 --phases 打包烟测）
node scripts/tools/check-tool-links.mjs --pins   # 离线校验随包工具锁文件引脚规范
node scripts/check-publication.mjs    # 扫描工作区与 Git 暂存区的路径、密钥与跨仓泄漏
```

</details>

## 文档导航

| | |
| :-- | :-- |
| **[快速上手指南](docs/guides/quick-start.md)** | 首次环境准备、拉取随包工具、隔离运行、轻量打开与离线听写模型配置 |
| **[命令与配置参考](docs/reference/cli-and-env.md)** | CLI 启动参数、全部常用 `MANGA_*` 环境变量、数据目录布局与默认快捷键速查 |
| **[实现现状](docs/delivery/status.md)** | 当前已实现能力明细、自动化测试基线、已知限制与待实机人工检查清单 |
| **[总体架构与技术选型](docs/design/architecture.md)** | 多进程边界、模块职责与存储不变量（基础技术栈演进见 [ADR-0007](docs/decisions/0007-technology-stack.md)） |
| **[开发者与 Agent 入口](AGENTS.md)** | 工程协作规范、质量门禁、仓库地图与模块规格（完整目录见 [文档索引](docs/README.md)） |

## 数据、安全与隐私

- **目录分区与双通道隔离**：正式版应用数据存于 `%LOCALAPPDATA%\manga`（开发版 `manga-dev`），用户内容与下载分别存于系统“文档”与“下载”下的 `manga`（开发版 `manga-dev`），所有目录可配置且通道间互不读写；`--manga-light` 仅读写 `<应用数据根>\light\`，以摘要记进度且零联网。
- **凭据与备份安全**：API 密钥与弹幕凭据经 Electron 异步 `safeStorage` 加密保管，绝不以明文写入配置或导出资料包；数据库迁移前（`premigrate`）与更新前（`preupdate`）自动备份，并剔除 `dictation_history` 与 `agent_requests` 后执行 `VACUUM` 清理空闲页。
- **网络边界与零遥测**：应用不发送任何遥测数据；联网仅限于用户主动触发的模型、Bangumi、弹幕、网页抓取或更新检查，外部抓取与声明式提供者均经过主机白名单、DNS 解析与私网/回环拦截校验。
- **签名校验与启动退路**：第一方插件与正式版更新包均采用独立 Ed25519 分离签名校验；若更新后连续两次启动未完成，第三次启动将提供经 `SHA-512` 双重核验的“回到上一版”退路。安全漏洞请通过 [SECURITY.md](SECURITY.md) 私下报告。

## 参与贡献与许可证

- 提问、缺陷反馈与功能建议请前往 **GitHub Discussions**（Issues 与 PR 仅对协作者开放，详见 [`CONTRIBUTING.md`](CONTRIBUTING.md) 与 [`REVIEW.md`](REVIEW.md)；提交需遵循 Conventional Commits、DCO `Signed-off-by` 并通过本地验证门禁）。
- 仓库每周一在 `main` 上执行只读 `Release Build Check`（[release.yml](.github/workflows/release.yml)）：无新提交的空闲周仅运行轻量工具链接与依赖漏洞审计并跳过重型 Windows 构建，绝不自动发布公开 GitHub Release。
- 本项目采用 **[MIT](LICENSE)** 许可证；随包的 FFmpeg（LGPL）、JASSUB、Silero VAD、GTCRN、`rqbit`（Apache-2.0）等第三方组件及其开源许可声明见 [`THIRD-PARTY-NOTICES.txt`](THIRD-PARTY-NOTICES.txt)。
