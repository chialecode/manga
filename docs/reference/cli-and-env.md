# 命令、环境变量与快捷键参考

本文整理 MANGA 的常用工作区命令、桌面端启动参数、目录分区、`MANGA_*` 环境变量与默认快捷键（唯一源码事实源：`package.json`、`apps/desktop/src/main/bootstrap.ts`、`packages/app-core/src/locations.ts`、`packages/contracts/src/key-bindings.ts`）。

## 1. 工作区与门禁命令

| 命令 | 说明 |
| --- | --- |
| `pnpm install --frozen-lockfile` | 按锁文件安装全部工作区依赖 |
| `pnpm dev` | 自动校验 Electron SQLite ABI 后以开发通道（`manga-dev`）启动桌面应用 |
| `pnpm dev --isolated` | 将全部 Profile、文档与下载隔离在 `dist/desktop/development/` 下运行 |
| `pnpm test:fast` | 运行核心快速 Vitest 项目（`unit-node`、`unit-isolated`、`media-parallel`、`media-serial`、`update`） |
| `pnpm test` | 运行全部 Vitest 测试项目 |
| `pnpm typecheck` | 执行根目录与 `apps/desktop` 的 `tsc --noEmit` 类型检查 |
| `pnpm verify` | 统一离线检查入口（等价于 `node scripts/verify.mjs`）：语法、文档、公开卫生、工作流、工具锁、依赖边界、`knip`、类型与全量测试 |
| `node scripts/quick-gate.mjs [--phases a,b] [--all-tests]` | 日常快速门禁：`verify --skip-tests` + 变更相关测试 + 可选点名打包烟测阶段 |
| `node scripts/stage.mjs <gate\|test\|package\|installer\|bench\|report\|release>` | 整套发布级门禁与本地发布演练入口（详情见[质量门禁](../dev-rules/quality-gates.md)） |
| `node scripts/check-docs.mjs` | 仅运行 Gen-2 文档布局、链接、锚点、需求追踪与代码-文档新鲜度检查 |
| `node scripts/check-publication.mjs` | 扫描工作区与 Git 暂存区的路径、密钥、私有文件与同级 `.git` 仓库泄漏 |
| `node scripts/check-workflows.mjs` | 静态校验 `.github/workflows/{ci,release}.yml` 与 `.github/actions-policy.json` |
| `node scripts/deps.mjs [--audit\|--check-notices]` | 依赖版本与可升级盘点（当前 `minimumReleaseAge: 0`，无等待期）；`--audit` 执行漏洞与豁免审计；`--check-notices` 校验运行期依赖与 `THIRD-PARTY-NOTICES.txt` 一致性及许可证策略 |
| `node scripts/generate-icons.mjs [--check]` | 从 `icon.svg`/`icon-dev.svg` 生成多尺寸 PNG/ICO；`--check` 离线校验提交产物与矢量母版一致 |

## 2. 桌面可执行文件启动参数

以下参数由引导入口 `apps/desktop/src/main/bootstrap.ts` 及对应主进程处理：

| 参数 | 行为 |
| --- | --- |
| `--manga-light <文件路径>` | 路由至独立轻量进程（`light-main.cjs`），直接打开视频、`.cbz` 或图片文件；独立单实例锁，不加载主资料库、插件、Agent 与更新器 |
| `--background` | 仅在系统托盘后台启动，不弹出主窗口 |
| `--quit-for-update` | 请求同通道运行中的实例保存工作区、草稿与播放位置后优雅退出（用于静默覆盖更新） |

## 3. 数据目录分区与通道隔离

目录计算正本为 `packages/app-core/src/locations.ts`。各通道名称全小写，彼此互不读写：

| 通道 | 安装目录（默认） | 应用数据（库/凭据/缓存/日志/备份） | 用户内容（笔记/截图/导出） | 下载目录（默认） |
| --- | --- | --- | --- | --- |
| 正式版 `MANGA` | `%LOCALAPPDATA%\Programs\manga` | `%LOCALAPPDATA%\manga` | `<文档>\manga` | `<下载>\manga` |
| 开发版 `MANGA Dev` | `%LOCALAPPDATA%\Programs\manga-dev` | `%LOCALAPPDATA%\manga-dev` | `<文档>\manga-dev` | `<下载>\manga-dev` |
| 隔离开发模式（`pnpm dev --isolated`） | 源码运行 | `dist/desktop/development/profile` | `dist/desktop/development/documents` | `dist/desktop/development/downloads` |
| 便携模式（可执行文件旁放常规空文件 `.manga-portable`） | 任意目录（拒绝符号链接/重解析点） | `<可执行文件目录>\data`（含全部分区与 `launcher\pointer.json`，绕过 `%LOCALAPPDATA%` 与旧版迁移） | `<可执行文件目录>\data` | `<可执行文件目录>\data\downloads` |
| 轻量窗口（`--manga-light`） | 同所属通道 | `<应用数据根>\light\` | 不写入 | 不写入 |

## 4. 常用环境变量

### 4.1 路径、通道与运行时覆盖

| 变量 | 用途 |
| --- | --- |
| `MANGA_CHANNEL` | 指定运行通道：`release`、`development` 或 `test` |
| `MANGA_PROFILE_ROOT` | 覆盖应用数据根目录（数据库、缓存、日志、运行时、备份）；最高优先级，高于 `.manga-portable` |
| `MANGA_ISOLATED=1` | 非打包运行时启用源码目录沙箱 `<cwd>\.manga-isolated`（第 3 级优先级，位于 `.manga-portable` 与 `%LOCALAPPDATA%` 之间） |
| `MANGA_OFFLINE_LOCK=1` | 传输层 0-Byte 离线隐私锁：在 DNS 解析与出站 `fetch`/`net` 之前拦截全部外部网络请求 |
| `MANGA_POINTER_FILE` | 覆盖启动定位指针 `pointer.json` 路径 |
| `MANGA_DOCUMENTS_DIR` | 覆盖用户文档基础目录 |
| `MANGA_DOWNLOADS_DIR` | 覆盖用户下载基础目录 |
| `MANGA_PLUGINS_DIR` | 指定随包第一方插件目录（开发运行默认指向 `dist/plugins`） |
| `MANGA_FFMPEG_DIR` | 指定本地 FFmpeg（LGPL）目录，覆盖默认 `dist/tools` 查找 |
| `MANGA_SUBTITLE_FONT_DIR` | 指定 ASS 字幕回退字体目录 |
| `MANGA_VAD_DIR` / `MANGA_GTCRN_DIR` | 指定 Silero VAD / GTCRN 语音模型目录 |
| `MANGA_RQBIT_BIN` / `MANGA_RQBIT_PATH` / `MANGA_RQBIT_DIR` | 指定内置 `rqbit` BitTorrent 引擎二进制路径或所在目录，覆盖默认随包/`dist/tools/rqbit` 查找 |
| `MANGA_ASR_IDLE_MS` | 覆盖离线语音推理子进程 `asr-host` 闲置卸载毫秒数（默认 10 分钟） |
| `MANGA_PLAYCOPY_BUDGET_BYTES` | 覆盖视频播放副本缓存预算字节数 |

### 4.2 验证、门禁与开发运维开关

| 变量 | 用途 |
| --- | --- |
| `MANGA_QUIET=1` | 统一静默运行开关（测试/CI）：隐藏窗口不抢焦点、静音音频、非活跃 popout 并抑制原生弹窗 |
| `MANGA_MEDIA_PREREQUISITES=absent` | 声明环境无 Windows 媒体前置（Linux CI 使用，标记相关用例为跳过） |
| `MANGA_LARGE_FILES=1` | 开启大文件回归用例（如 10 MiB TXT 与 30 MiB EPUB） |
| `MANGA_PRE_PUSH_FULL=1` | 强制 `pre-push` 钩子运行完整 `node scripts/verify.mjs` 而非仅受影响测试 |
| `MANGA_DEV_AUTO_INSTALL=0` | 禁用维护者在本地执行的 `stage install-dev` 自动覆盖安装 |
| `MANGA_PLUGIN_SIGNING_KEY` / `MANGA_UPDATE_SIGNING_KEY` | 指定第一方插件或正式版更新 Ed25519 私钥路径（绝不入库） |
| `MANGA_TEST_LLM_*` / `MANGA_TEST_ASR_*` / `MANGA_TEST_EMBEDDING_*` | 本地真实模型短测配置（仅从被忽略的本地环境文件读取，详见[开发流程 4.1](../dev-rules/development-workflow.md#model-test-config)） |

## 5. 默认快捷键

全部快捷键由单一键位表 `packages/contracts/src/key-bindings.ts` 驱动，可在「设置 › 键盘快捷键」中自定义（`Esc` 为固定键）：

### 全局与工作区

| 动作 | 默认快捷键 |
| --- | --- |
| 搜索弹窗 / 设置视图 | `Ctrl+K` / `Ctrl+,` |
| 新建标签页 / 关闭标签页 / 重新打开最近关闭标签页 | `Ctrl+T` / `Ctrl+W` / `Ctrl+Shift+T` |
| 切换下一个 / 上一个标签页 | `Ctrl+Tab` / `Ctrl+Shift+Tab` |
| 聚焦第 1–4 分屏栏 / 切换分屏 | `Ctrl+1`–`Ctrl+4` / `Ctrl+\` |
| 开关左侧栏 / 开关右侧对话停靠栏 | `Ctrl+B` / `Ctrl+Alt+B` |
| 新建对话 / 新建项目 / 速记 | `Ctrl+N` / `Ctrl+Shift+N` / `N` 或 `Alt+N` |
| 应用内语音听写（按住说话 / 双击锁定） | `右 Alt` |
| 录音笔记（按住 / 切换） | `F9` / `F8` |
| 窗口全屏 / 调试面板 / 关闭顶层浮层 | `W` / `Ctrl+Shift+D` / `Esc`（固定） |

### 播放器与阅读器

| 范围 | 动作 | 默认快捷键 |
| --- | --- | --- |
| **视频** | 播放或暂停 / 前后跳转 5 秒 / 音量增减 / 静音 | `Space` 或 `K` / `←` `→` / `↑` `↓` / `M` |
| **视频** | 上一帧与下一帧 / 变速与自定义倍速 / 标记 A-B 区间 | `,` `.` / `[` `]` 与 `R` / `I` `O` |
| **视频** | 回到开头 / 跳转时间 / 截图 / 弹幕开关 / 屏幕全屏 | `Home` / `T` / `S` / `D` / `F` |
| **漫画** | 左右方向 / 翻页 / 首末页 / 缩放与重置 / 截图 / 全屏 | `←` `→` / `PageDown` `Space` `PageUp` `Shift+Space` / `Home` `End` / `Ctrl+=` `Ctrl+-` `Ctrl+0` / `S` / `F` |
| **小说** | 下一页 / 上一页 / 屏幕全屏 | `→` `PageDown` `Space` / `←` `PageUp` `Shift+Space` / `F` |
