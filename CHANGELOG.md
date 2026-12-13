# 变更日志

本文件记录 MANGA 面向用户与开发者的主要变更。当前项目处于开发期，尚未对外发布正式 GitHub Release，所有已合入 `main` 的能力汇总在 `Unreleased` 中。完整功能状态与自动化验证基线见 [实现现状](docs/delivery/status.md)。

## Unreleased

### 新增能力

- **声明式下载来源插件槽与随包 DMHY 插件（旧记录 264）**：新增零代码 `acquisition.source` 插件槽（`manga-acquisition-source-v1`）与宿主适配器（`html-table@1`、`rss-torrent@1`、`json-api@1`），随包提供可选签名 DMHY 插件，支持双层智能分面筛选及作品主页「搜索资源」一键携带中/繁/日/别名候选跳转搜索。
- **内置 `rqbit` BitTorrent 下载模块与深度下载体验（Schema v22，旧记录 262、旧记录 265）**：将 BitTorrent 下载迁为默认启用的内置可启停模块（受管 `rqbit v9.1.0` Apache-2.0 子进程，懒启动与空闲卸载，无损迁移旧任务并退役 `plugins/acquisition-bt/`）；新增 Schema v22 作品关联与并发队列、50+ 公共/动漫 Tracker 加速（私有种子零泄漏）、独立「设置 › 下载」（共 19 个设置页）、树形智能选文件与三标签任务详情抽屉。
- **模型提供者清单声明式 `serverFeatures`（旧记录 280）**：将 `web_search`、`read_url`、`files`、`inline_title`、`latest_reminder` 收敛为 `manga-provider-v1` 模型项声明字段，宿主按清单驱动服务端能力并自动收窄旧连接多余能力。
- **视频片段与 7 源粗剪素材箱（Schema v21，旧记录 233）**：新增独立视频片段表 `video_clips` 与 `clip.*` 命令，支持在播放器 A-B 区间一键存为片段、跨作品打标与 `@clip` 防剧透引用；粗剪标签页右侧停靠栏汇聚 7 类项目视频素材源并实时同步。
- **右侧平级情境停靠栏与创作直插（旧记录 237）**：展平右侧停靠栏为同级页签（随作品页、阅读器、项目主页、白板/导图/文稿与粗剪标签页自适应切换），支持一键与批量直插白板、挂载至指定导图节点，以及经 TipTap 桥接单步可撤销插入文稿。
- **跨作品 MRU 标签与批量打标（旧记录 217、旧记录 219）**：为截图、录音、笔记与视频片段统一提供按最近使用排序的标签筛选条与多选批量增删标签能力，并支持从右栏与截图小窗口直达指定导图节点。
- **TXT 中文编码自动识别与智能切章（旧记录 238）**：小说阅读器新增 GBK / GB18030 编码自动检测与章节自动拆分。
- **全部设置页设计系统升级（旧记录 240、旧记录 243、旧记录 244、旧记录 246、旧记录 265）**：引入共享设置设计系统与薄壳页结构，完成全部 19 个设置页（含新增「设置 › 下载」）的视觉与交互重构。
- **统一项目对话与侧栏结构（旧记录 216、旧记录 227）**：无损统一项目内对话归属（Schema v19），侧栏按活跃项目与“最近”平铺展示；白板、导图、文稿、粗剪四类独立标签页全幅展示对象编辑区。
- **DeepSeek 声明式提供者插件、联网搜索与朗读（旧记录 28）**：新增零代码声明式提供者插件协议与随包 DeepSeek 插件，覆盖对话、思考、内置与独立联网搜索、语音识别、回答与小说朗读合成、`deepseek-fetch@1` 网页抓取及 `deepseek-ocr@1` 文档识别；同步升级聊天流式渲染（KaTeX、PrismJS、严格模式 Mermaid）。
- **应用内离线听写与二次元词库（旧记录 21）**：支持物理右 `Alt` 按住听写 / 双击免提锁定、独立 `utilityProcess` 本地 `sherpa-onnx` 推理与 GTCRN 降噪、Bangumi 角色声优词库与音近纠错、可选润色及一步恢复原文。
- **极速轻量打开（`--manga-light`）与更新退路（旧记录 10、旧记录 11）**：支持按用户 `HKCU` 注册 21 种扩展名“打开方式”（不篡改默认应用）直达零数据库轻量播放器与漫画阅读器；正式版接入 `electron-updater` 差分下载、Ed25519 分离签名校验与连续两次启动失败自动回退上一版。
- **核心阅读、观影、创作与可审计 Agent**：内置 TXT/EPUB/MOBI/PDF/CBZ/图片目录阅读、原生视频 + FFmpeg 8.1 LGPL + JASSUB 字幕 + `danmaku` 弹幕、Bangumi 只读元数据、自研与 `@earendil-works/pi-ai` 双运行时 Agent 提议卡片确认、可选 `sqlite-vec` 语义检索与内置 `rqbit` BitTorrent 下载。

### 工程与安全

- **Gen-2 自动化文档治理与双语对齐**：退役手工 `document-registry.json` 与未启用的 `.gitbook.yaml` / `docs/SUMMARY.md`，以 `docs/README.md` 为唯一导航正本；拆分 3 份超 100 KB 巨型文档；新增 4 项代码-文档新鲜度守卫（工具链锁、SQLite Schema 版本、防幽灵依赖、中英 `README.md` / `README.en.md` 1:1 镜像一致）。
- **CI 与公开卫生门禁加固**：PR CI（`ci.yml`）最前端无条件执行 DCO `Signed-off-by` 校验；`scripts/check-publication.mjs` 新增动态发现上级同级 `.git` 仓库的零硬编码泄漏拦截（覆盖工作区与 Git 暂存区双快照）；审计并加固 NSIS 宏错误位清理。
- **CI、内核与代码卫生维护（旧记录 218、旧记录 259、旧记录 261、旧记录 272、旧记录 275–旧记录 279）**：引入纯文档 PR 快速路径（`scripts/ci-scope.mjs`）与每周一只读 `Release Build Check` 空闲周跳过重型 Windows 构建；取消依赖 7 天冷却期改为每日检查（`minimumReleaseAge: 0`）；新增内核 `ctx.onActive` 回调、按主题强类型通知负载，并清理全部历史阶段标签。
- **依赖与运行时维护（旧记录 220、旧记录 222、旧记录 223、旧记录 235、旧记录 247）**：升级 `@xyflow/react` 至 13.x、`Electron` 至 `45.6.1`、`Vite` 至 `8.4.1`、`dockview-react` 至 `8.11.0`、`@earendil-works/pi-ai` 至 `1.8.0`、`knip` 至 `6.50.0` 及其他同主版本依赖（完整精确版本见根与各子包 `package.json`）。
- **文档体验优化**：重写 `README.md` 与 `README.en.md` 并沉淀 5 张稳定界面截图至 `docs/assets/`，新增[快速上手指南](docs/guides/quick-start.md)与[命令与配置参考](docs/reference/cli-and-env.md)，统一安全与发布策略口径。
