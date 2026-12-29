# 快速上手指南

本指南面向首次在 Windows 11 上从源码运行、试用或评估 MANGA 的用户与开发者。命令行参数、环境变量与快捷键完整速查见 [命令与配置参考](../reference/cli-and-env.md)。

在「设置 › 插件」按需安装并启用随包插件。Bangumi、弹弹play、网页抓取、公共 Tracker、语音模型下载和在线更新可逐个卸载。右侧栏用顶部下拉按钮切换功能。

## 1. 环境准备

运行桌面应用前请确认本机满足以下条件：

- **操作系统**：Windows 11 x64（首版完整支持目标；Linux 仅用于 CI 静态检查与无媒体前置单测）。
- **Node.js**：`24.19.0` 或更高版本（锁定版本见仓库根目录 `.node-version`）。
- **pnpm**：`11.24.0`（可通过 Corepack 启用：`corepack enable && corepack prepare pnpm@11.24.0 --activate`）。

在仓库根目录安装锁定依赖：

```powershell
pnpm install --frozen-lockfile
```

## 2. 拉取随包媒体、语音与下载工具

基础小说阅读、笔记、白板、导图和资料库功能安装依赖后即可启动；若要使用 **视频探测/转码/粗剪、ASS 字幕中文字体、录音人声筛选（Silero VAD）、语音降噪（GTCRN）或内置 BitTorrent 下载（`rqbit`）**，请先按锁文件拉取并校验工具至 `dist/tools/`：

```powershell
node scripts/tools/fetch-ffmpeg.mjs         # FFmpeg 8.1 LGPL（探测、重封装、播放副本、无转码粗剪）
node scripts/tools/fetch-mpv.mjs            # MPV 0.42.0 LGPL（原文件播放）
node scripts/tools/fetch-subtitle-font.mjs  # Noto Sans CJK 简体中文子集（ASS 默认回退字体）
node scripts/tools/fetch-silero-vad.mjs     # Silero VAD 人声筛选模型
node scripts/tools/fetch-gtcrn.mjs          # GTCRN 16 kHz 语音增强模型
node scripts/tools/fetch-rqbit.mjs          # rqbit v9.1.0（Apache-2.0，内置 BitTorrent 下载引擎）
```

每个脚本都会核对 `scripts/tools/*.lock.json` 中锁定的发布标签、字节数与 SHA-256 哈希；下载物位于被 Git 忽略的 `dist/tools/` 下，不会污染仓库。

## 3. 安装正式版或从源码运行

```powershell
pnpm dev                # 从源码调试，使用独立目录
pnpm dev --isolated     # 完全隔离：全部数据、文档与下载写入仓库内 dist/desktop/development/
```

启动脚本 `scripts/dev-desktop.mjs` 会先执行 `scripts/verify-electron-sqlite.mjs` 自动校验并准备与当前 Electron ABI 匹配的 `better-sqlite3` 原生绑定，无需手动执行 `rebuild`，也不会破坏供 Node / Vitest 使用的原生模块。

Windows x64 本机更新从干净的 `local` 运行 `python scripts/local_install.py install`。全新电脑确认没有旧资料后，可从已验证的 `local` 运行一次 `node scripts/stage.mjs install-local`，首次启动后用 `python scripts/local_install.py init` 建立基线。通过开始菜单打开应用，在“设置 › 更新”中核对版本与提交。原 MANGA Dev 的资料保留在原路径。

## 4. 首次配置建议

启动后可按需完成以下 4 步（所有基础阅读、观看与记录能力均无需账号登录）：

1. **添加资源库位置**：打开「设置 › 资源库」，添加本地小说、漫画或动漫所在文件夹，后台工作线程会自动扫描并按作品整理；文件从磁盘移走后笔记与截图仍完整保留，同指纹文件回归即自动重新关联。
2. **体验轻量打开（`--manga-light`）**：安装打包版本后，右键任意视频、`.cbz` 漫画或图片选择「打开方式 › MANGA」即可直达独立轻量窗口（不加载主资料库、插件与 Agent，进度按文件摘要存于 `<应用数据根>\light\`，零联网），安装过程不会更改你原有的默认播放器或看图软件。
3. **配置离线听写（可选）**：打开「设置 › 语音转录」，启用语音模型下载插件后可从官方 Apache-2.0 目录下载本地 `sherpa-onnx` 模型（`Qwen3-ASR-0.6B`、`SenseVoice-FunASR-Nano` 或 `Fun-ASR-Nano`），或通过「从文件导入」离线载入已下载的模型压缩包；在对话、笔记、文稿、白板、导图或 `Ctrl+K` 搜索框中按住右 `Alt` 说话（双击可锁定免提），松手即上屏并支持一步恢复原文。
4. **配置 BYOK 模型与 DeepSeek 插件（可选）**：打开「设置 › 模型」，可手动添加任意 OpenAI 兼容的文本、视觉、Embedding 或转录连接；若已启用随包 DeepSeek 声明式插件，只需填写一次 API 密钥即可自动接入对话、思考、联网搜索、语音识别、`deepseek-fetch@1` 网页抓取与 `deepseek-ocr@1` 文档识别，且可在「自研」与 `pi-ai` 双运行时之间切换。凭据全部经 Electron `safeStorage` 加密存储于本机，绝不落明文。

### 换机或重装时迁移资料

1. 在原设备的「设置 › 存储与备份 › 备份与导出」点「导出资料包」，选择一个空文件夹。等导出完成后，复制整个文件夹（`manifest.json` 和 `attachments/`）。资料包包含库内作品、笔记及来源、进度、保留的录音和转录、截图原图及定位、项目资料。外部媒体和自行导出的成品请另外保留。
2. 在新设备上先用空库打开「预览资料包」，选择含 `manifest.json` 的文件夹，核对笔记、录音、截图数量以及缺失附件提示。若有缺件，先从原设备重新复制。点击「按此策略导入」，再去「设置 › 资源库」添加媒体文件夹。用支持截图导入的版本（0.1.3 起）读取含截图的资料包。旧资料包缺少的截图需从原库重新导出。
3. 目标库已有内容时先另存一份目标库资料包。「跳过现有项」保留同编号的本地记录，「覆盖现有项」采用包内记录，「新建副本」会生成新编号。先扫描后导入可能遇到同指纹、不同编号的资源，这些资源会单独入库。遇到提示可取消导入，避免重复。
4. 在作品中打开笔记来源、录音和截图，核对项目引用与进度。`works/` 下的 Markdown 由笔记生成，复制作品文件夹无法重建数据库里的记录和关联。迁移核对完成前请保留原库。

## 5. 本地验证与常见排障

### 验证命令

```powershell
pnpm test:fast && pnpm typecheck   # 运行核心单测与全仓 TypeScript 类型检查
pnpm verify                        # 运行完整离线质量门禁（文档、公开卫生、工作流、依赖、knip、类型与测试）
node scripts/quick-gate.mjs        # 变更驱动的日常快速门禁
```

### 常见排障

| 现象 | 排查与处理 |
| --- | --- |
| 首次 `pnpm dev` 提示缺少原生模块或 SQLite ABI 不匹配 | 确认使用 Node 24.19+ 且不要手工替换 `node_modules/` 下的 `better-sqlite3` 文件；重新执行 `node scripts/verify-electron-sqlite.mjs` 查看具体原因。 |
| 播放器提示运行时缺失、粗剪不可用或 ASS 中文显示方块 | 执行第 2 节中的 `fetch-mpv.mjs`、`fetch-ffmpeg.mjs` 和 `fetch-subtitle-font.mjs`，确认 `dist/tools/` 下工具完整；也可通过 `MANGA_FFMPEG_DIR` 指定已存在的 LGPL FFmpeg 目录。 |
| 希望彻底重置本地试用数据 | 使用 `pnpm dev --isolated` 启动后，关闭应用并删除 `dist/desktop/development/` 即可回到全新初始状态，不影响常规通道数据。 |
| 更新后连续启动失败 | 正式版第三次启动会自动弹出回退向导，提供经 `SHA-512` 双重核验的「回到上一版」并恢复更新前自动备份的数据库，旧库会改名留存以便人工核查。 |
