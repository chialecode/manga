# 实现现状

核对日期：2026-12-10。用例定义与需求追踪矩阵仅在[交付计划](roadmap-and-acceptance.md)维护；本页汇总实际状态并链接证据。本页不按阶段、不按轮次追加：只写已实现的能力、验证基线、已知限制和原 LOOP 条目的去向；正在做和待做的事在 [GitHub Issues](https://github.com/chialecode/manga/issues)（A-138）。以前阶段的过程文档不在工作树里，需要时用固定的 Git 链接回看（[文档治理第 8 节](../governance/documentation-policy.md#stage-cleanup)）。

开发顺序按 A-39：先贯通[全部基本功能 MVP](roadmap-and-acceptance.md#mvp-loop)，再根据反馈循环迭代。全部基本功能的 MVP 已合入 main：[chialecode/manga#5](https://github.com/chialecode/manga/pull/5) 于 2026-10-15 squash 合并为 `b72b508`（含推送后修复一个只在没有媒体前置的 CI 上失败的用例的追加提交）。MVP 那一阶段的三轮试用反馈与返工、A 的审查与复核、真实服务契约与真实 Profile 迁移的重放，见[归档的阶段报告](https://github.com/chialecode/manga/blob/b72b508/docs/delivery/stage-report.md)。随后的单一工作区（A-94—A-102：不分模式、按项目组织、标签页与分屏、图标栏按功能切换侧栏）已合入 main：[chialecode/manga#6](https://github.com/chialecode/manga/pull/6) 于 2026-10-24 squash 合并为 `b94b33a`，CI 第一次运行就通过；它的审查、试用反馈的返工与复核见[归档的阶段报告](https://github.com/chialecode/manga/blob/b94b33a/docs/delivery/stage-report.md)。体验与代码整理（A-103—A-116，范围见 A-106：视图与主区联动、侧栏的列表与封面、拖动收起、图标栏排序、播放器、资源库位置与扫描、小说按页阅读、命令注册的拆分）已合入 main：[chialecode/manga#7](https://github.com/chialecode/manga/pull/7) 于 2026-11-03 squash 合并为 `66b6413`，CI 第一次运行在一个测试的时序上失败，以追加提交修复后通过；它的审查与复核见[归档的阶段报告](https://github.com/chialecode/manga/blob/66b6413/docs/delivery/stage-report.md)。依赖升级与 Agent 工程循环（A-117—A-119：Electron 45、pi-ai 1.x、长对话虚拟列表、任务图像保留、PDF 与视频原生输入、小写 `manga` 数据位置与按用户安装包）已合入 main：[chialecode/manga#8](https://github.com/chialecode/manga/pull/8) 于 2026-11-06 squash 合并为 `fd32430`；它的审查与复核见[归档的阶段报告](https://github.com/chialecode/manga/blob/fd32430/docs/delivery/stage-report.md)。Agent 的待审操作与门禁提速（A-120、A-121：删除、重命名、项目包导出、粗剪的编辑与导出由 Agent 提出、用户确认后执行，schema v14；窗口走查改为条件等待）已合入 main：[chialecode/manga#9](https://github.com/chialecode/manga/pull/9) 于 2026-11-08 squash 合并为 `c79f49a`，CI 第一次运行就通过；它的审查与复核见[归档的阶段报告](https://github.com/chialecode/manga/blob/c79f49a/docs/delivery/stage-report.md#a-review)。安装与自动更新（A-124—A-126：版本号、开发版本机自动更新、正式版联网更新与 Ed25519 校验、每周正式版构建检查工作流）已合入 main：[chialecode/manga#10](https://github.com/chialecode/manga/pull/10) 于 2026-11-09 squash 合并为 `cfe76d4`，CI 第一次运行有三个只能在 Windows 上运行的更新器用例在 Linux 上失败，以追加提交改为只在 Windows 上运行后通过；它的审查与复核见[归档的阶段报告](https://github.com/chialecode/manga/blob/cfe76d4/docs/delivery/stage-report.md#a-review)。正式版链路、更新的退路与轻量打开（A-127—A-129：发布流水线修复、更新后启动失败的退路、轻量打开、紧凑录音悬浮框、从“最近”移除与资源库最远进度，schema v15）已合入 main：[chialecode/manga#11](https://github.com/chialecode/manga/pull/11) 于 2026-11-12 squash 合并为 `f9aea92`；流水线在 GitHub 运行器上暴露的问题以 #12—#20 追加修复到 `3b9d498`（当时验证性创建的 `v0.1.1` GitHub Release 与标签后已清除，当前尚无对外正式版，A-142）；它的审查与复核见[归档的阶段报告](https://github.com/chialecode/manga/blob/f9aea92/docs/delivery/stage-report.md#a-review)。类 Typeless 的听写（A-130、A-131：应用内六处输入的听写、采集前端与去除静默、本地 `sherpa-onnx` 推理与外部转录、本地模型下载、词库与音近纠错、润色、听写记录与学词，schema v16）已合入 main：[chialecode/manga#21](https://github.com/chialecode/manga/pull/21) 于 2026-11-14 squash 合并为 `92d1b0b`；它的审查与复核见[归档的阶段报告](https://github.com/chialecode/manga/blob/92d1b0b/docs/delivery/stage-report.md#a-review)。DeepSeek 插件（A-133、A-134、A-136、A-137：声明式提供者插件、从 DeepSeek 加入模型与 schema v17、思考与工具循环、联网搜索、DeepSeek 语音识别、回答与小说朗读、类 Obsidian 标题栏与常驻托盘、对话页选择模型）已合入 main：[chialecode/manga#28](https://github.com/chialecode/manga/pull/28) 于 2026-11-21 squash 合并为 `3e9a9af`，CI 一次通过；新增基准：回答朗读的第一声 p95 42 ms（门槛 300），小说段间静默 p95 0 ms（门槛 150）；它的审查、试用反馈修复与依赖盘点见[归档的阶段报告](https://github.com/chialecode/manga/blob/3e9a9af/docs/delivery/stage-report.md#a-review)。此后开发改为 issue 驱动的小 PR（A-138），不再有阶段计划与阶段报告。产品验收没有任何一项被自动标为通过。

用户需要做的事（待决定、人工检查、授权与外部配置）是带 [`needs-user`](https://github.com/chialecode/manga/issues?q=is%3Aissue+is%3Aopen+label%3Aneeds-user) 标签的 issue。两边互不等待：人工检查和非阻塞决定不阻塞开发，可以顺延（A-138）。DeepSeek 插件那一批的人工检查 H-112—H-123 仍为 not-run（[#63](https://github.com/chialecode/manga/issues/63)、[#64](https://github.com/chialecode/manga/issues/64)）。

## 已实现的能力

“已实现”指现在的产品里有，并附验证状态。验证状态一律限定被测版本（阶段分支的最终源码，源码指纹见证据）和合成数据：自动化 = 该源码上的 Vitest 用例与打包窗口观察；人工检查未执行的，产品验收保持 not-run。

| 能力 | 范围 | 验证状态 |
| --- | --- | --- |
| 数据与存储 | better-sqlite3 + Drizzle，单写入宿主；schema v22（v22 幂等为 `acquisition_jobs` 新增 `work_id`、`source_id`、`external_ref`、`external_url`、`queue_position` 及 `idx_acquisition_jobs_work`/`idx_acquisition_jobs_queue` 索引，升级 `PROJECT_PACKAGE_DATA_VERSION = 22` 并兼容导入 v21 及更早资料包，在 `schema_meta['acquisition.settings']` 持久化下载设置；v21 幂等新增独立视频片段表 `video_clips` 及 `(work_id, created_at)` / `(resource_id, in_ms)` 索引，升级 `PROJECT_PACKAGE_DATA_VERSION = 21` 并兼容导入 v20 及更早资料包，新增 `clip.{create,update,delete,tags,list,get}` 命令、通知 `clip.changed` 与 7 源 `roughcut.candidates` + `roughcut.changed`，接入 `scope.records`、`scope.mentionCandidates`、`records.batchTags` 与 `@clip` 防剧透冻结上下文，A-159；v20 为 `screenshots` 与 `capture_sessions` 幂等新增 `tags_json`，以 `schema_meta['tags.recent']` 维护 MRU 最近标签队列，新增所有者命令 `screenshot.tags`、`capture.tags`、`tags.recent` 与原子批量打标 `records.batchTags`，扩展 `scope.records` 支持 `filter.tag` 与 `availableTags` 跨作品标签聚合；v19 无损统一项目内历史 `work`/`note`/`resource` 会话归属为项目对话并幂等种子 `agent_session_refs`，新增 `conversation` 只读对话引用、所有者命令 `notes.setWork` 与 `conversation.promoteToProject`；v18 新增五张表的虚拟条目逻辑坐标列与 `entry_preferences`、`version_time_offsets`、`agent_session_refs` 三张表；v17 新增 `provider_accounts` 提供者账户与 `service_usage` 服务用量，`provider_connections` 增 `account_id`、`provider_model`；v16 扩展 `dictionary_terms` 新增 `category`、`disabled`、`blocked_json` 并保留 `heard` 兼容旧资料包，新增 `dictionary_aliases` 别名读音表、`dictionary_suggestions` 60 秒学词建议表、`dictation_history` 听写记录表与 `bangumi_details` 详情缓存表；v15 新增 `recent_dismissals` 移除表及作品/资源删除清理触发器、`progress_furthest` 各上下文最远进度视图；v14 新增 `agent_proposals` 待审操作提议表与索引；v13 起任务图像按内容哈希存 `agent_media` 并带保留期；v12 起阅读观看进度按工作上下文分开、每个上下文的标签与布局存库、对话归项目或“最近”、项目材料标记来源；v10 起资源位置是“资源库位置 + 相对路径”，有作品内容文件夹与文件、截图、弹幕匹配与缓存、Agent 调用记录；v11 起资源可以不属于任何作品，文件夹按条目与资源文件放，删除条目后作品级内容保留删除前的标题），迁移前备份副本（`premigrate` 与更新前的 `preupdate` 备份均经 `copyForBackup` 剔除 `dictation_history` 与 `agent_requests` 并执行 `VACUUM` 擦除空闲页）、失败回滚、可中断后重复执行、较新版本的资料不被旧版本打开；文件重排与补写笔记文件是启动后的后台任务，可中断后重做；CJK 检索在返回前按范围过滤；位置迁移的逐文件所有权与写入屏障；资料包导入的引用校验、先发布后提交与失败清理，不相容组合在写入前拒绝；Electron `safeStorage` 异步凭据保险库 | 自动化 passed（覆盖 v7 → v22 的迁移回归场景，含 `tests/library/schema-v16-migration.test.ts`、`tests/library/schema-v17-migration.test.ts`、`tests/library/schema-v18-migration.test.ts`、`tests/library/schema-v19-migration.test.ts`、`tests/library/schema-v20-migration.test.ts`、`tests/library/schema-v21-migration.test.ts`、`tests/library/schema-v22-migration.test.ts` 的备份、回滚、中断续跑与旧版拒开，以及打包观察 `migrated-profile`、`dictation-settings`）；真实 Profile 已在 v11，v12 迁移在副本上重放待授权（[ACT-11](https://github.com/chialecode/manga/issues/54)）；v10 → v11 的重放结果见[归档的阶段报告 21.6](https://github.com/chialecode/manga/blob/b72b508/docs/delivery/stage-report.md#a-recheck-3) |
| 授权与组合运行时 | 宿主 `ScopeGrant`、幂等回执绑定操作者与会话、UI Facet 与模块启停（50 次启停）、旧代次结果被拒、解析 worker 随模块停用与重建；自研 kernel（ADR-0005） | 自动化 passed；第三方插件的执行隔离未做（Q-06） |
| Agent | Chat Completions 与 Responses 两套协议、流式工具参数重组、multipart 转录；取消与重试；pi-ai 1.7.0 与自研 native 双 runtime（run 冻结所选 runtime）；LLM、Embedding、ASR 用不同连接，用途错配零网络；材料快照与同任务重试；防剧透；视觉能力缺失时如实回答；创作命令按风险开放（A-73、A-74、A-121）：项目会话在本项目范围内可读取项目、白板、导图、文稿、摘录与网页版本，可做可撤销的写入（白板与导图编辑、添加材料与术语、文稿建议，执行者记为 Agent）；删除与重命名（白板、导图、文稿、粗剪；项目只重命名）、项目包导出、粗剪的编辑与导出由项目里的 Agent 通过 `proposal.*` 提出为对话里的提议卡片，用户确认时条件更新原子消费、核对对象修订并以 提议编号 为幂等键经所有者命令执行，启动时按 `operations` 回执恢复 `applying` 提议，拒绝与失效结果在下一轮带给 Agent 一次；工具栏的“联网”开关按次同时授权 `metadata.search`、`webpage.fetch`（只在项目对话，项目外不授予）与 `web.search`，`semantic.search` 在“+”里单独勾选（A-146；重试沿用，不放宽资料范围，模块关闭时拒绝）；项目包导入、删除项目、插件与下载仍只由所有者操作；每个连接有模型档案（上下文窗口、最大输出、输入类型、能力、推理等级），上下文按 Token 预算组装，超出时先截旧工具结果、再把早期对话压缩成摘要（连续失败 3 次才报错），步数与时长上限可设；连接可逐个测试，显示延迟与回复，失败给出分类的中文原因；最后一轮只有空白的回答记为可重试的失败，无参数工具的空参数按 `{}` 处理；Chat Completions 只发一条在最前的 system 消息，之后的作为以 `System:` 开头的用户消息发送；每次模型请求、工具调用与压缩有调用记录（计时、首字时间、Token、发送内容；脱敏，可只记大小、可清除、可复制为 JSON，不进备份与资料包） | 自动化 passed（两个 runtime；含 `tests/agent/proposals.test.ts`、`tests/shell/proposals-ui.test.tsx`）；窗口 `agent-trace-timeline`、`proposal-delete-rename`、`proposal-stale-once`、`proposal-roughcut`、`proposal-export-project`、`proposal-restart`、`agent-opt-in` passed；真实模型契约 passed（2026-10-09，合成内容：连接测试、文本模型直接看图、用工具查书、整理录音、压缩长对话，[阶段报告第 19 节](https://github.com/chialecode/manga/blob/b72b508/docs/delivery/stage-report.md#live-contracts)）；单独的视觉连接与 Responses 的真实端点 not-run；[H-43](https://github.com/chialecode/manga/issues/58)、[H-44](https://github.com/chialecode/manga/issues/58)、[H-88](https://github.com/chialecode/manga/issues/60)—[H-91](https://github.com/chialecode/manga/issues/60) 需要用户自己的模型连接 |
| 阅读与笔记 | TXT、MOBI 与可重排的 EPUB 默认翻页（一章一个多栏容器，改排版后停在原处，章末接下一章，很长的一章分段排版），“滚动”是设置项；目录、查找与书签在阅读器左侧（A-115、A-116）。TXT、EPUB、MOBI、PDF（PDF.js 6.5.438）；三种阅读器都占满主面板、没有顶栏（标题在栏顶，屏幕全屏、窗口全屏、截图、区域、阅读设置、页码与翻页都在底栏），底栏没有常驻的“下一话/下一集”按钮（视频播完、漫画末页的结束卡片在有下一集/下一卷时提供点击切换按钮，不倒计时、不自动播放，最后一集/最后一卷不显示，A-150）；页码与时间点击后可编辑；小说阅读器是常规阅读器（带阅读设置面板），调试信息在调试面板；屏幕全屏（按钮、`F`、`Esc`）与窗口全屏（按钮、`W`：阅读器铺满应用窗口，栏顶与底栏以高透深色半透明毛玻璃悬浮，约 58% 不透明度，A-141，可再进入屏幕全屏）；阅读器是标签：切到别的标签或页面时仍留在页面里（视频暂停），最近用过的 2 个不可见的阅读器保持载入，更早的保存位置后卸载，回来时从阅读器最后报告的位置载入；位置恢复、已读区间、书签、搜索跳转、样式；块文档笔记（Tiptap 与 CodeMirror 共用块状态与输入法屏障）；选区 → 笔记 → 来源卡片跳转与返回，失效来源可重新指定；笔记另外写成 Markdown 文件放在所属的内容文件夹里（单向，数据库是正本，改文件不改笔记）；10 MiB TXT 与 30 MiB EPUB 末段可读 | 自动化 passed；窗口 passed；H-01 复核与真实输入法之外的人工检查见[`needs-user` issue](https://github.com/chialecode/manga/issues?q=is%3Aissue+is%3Aopen+label%3Aneeds-user) |
| 漫画 | 图片目录、CBZ（ComicInfo、路径穿越/压缩炸弹/加密条目拒绝）、全图片 PDF/EPUB/MOBI；三种窗口 × 三种适配的缩放与页面几何不变量；方向与双页；滚轮翻页（一次手势一页，放大后先滚页面再翻页）与 Ctrl 加滚轮以指针为中心缩放（Q-24）；框选区域成为对话栏引用标签，也可以保存为截图（当前页、双页的当前跨页或框选区域，原图分辨率）；末页结束卡片在有下一卷时提供点击切换的“下一卷”按钮（最后一卷不显示，A-150）；键位在“设置 › 键盘快捷键” | 自动化 passed；窗口观察 passed；手感 not-run（[H-08](https://github.com/chialecode/manga/issues/56)、[H-31](https://github.com/chialecode/manga/issues/57)、[H-37](https://github.com/chialecode/manga/issues/58)、[H-39](https://github.com/chialecode/manga/issues/58)） |
| 动画 | 全屏下按住方向键只显示提示、不唤出底栏，按住 → 每次都进入临时倍速（A-112）。Chromium 原生播放 + FFmpeg 8.1 LGPL 探测/重封装/播放副本；导入只做容器探测与抽样指纹，帧时间表在第一次需要帧号时（逐帧操作，或画面暂停约 0.6 s 后显示帧号）才在后台建（一次一个，可取消；暂停引起的构建在继续播放或标签页切到后台时取消）；JASSUB 绘制 ASS（可选择保留自带样式或按标准覆盖），默认字体是随包的开源中文字体，样式字体缺失时中文不画成方块；文本字幕自绘层按国标版式（双语、次字幕、上方位置标记、宽银幕下沿）；VFR 与非零起点按时间戳处理；可编辑的时间显示，按“分:秒.毫秒”跳到包含该时刻的帧，落点经呈现帧核实；短按方向键跳 5 秒、按住 → 临时倍速、按住 ← 连续快退；音轨与字幕切换；时间在走而没有解码帧、或 2 秒没有第一帧时显示状态并提供播放副本，调试面板有“视频播放”一行；自动下一集（默认关，底栏无常驻“下一集”按钮；播放结束卡片在有下一集时提供点击切换的“下一集”，不倒计时、最后一集不显示，A-150）；字幕（一个按钮、菜单分主字幕与次字幕两组）、音轨、选集、倍速菜单在底栏，窄窗收进“…”，所有菜单在最上层弹出（原生 popover 加锚点定位），音量是点击弹出的竖条；屏幕全屏与窗口全屏时画面不随底栏缩放，底栏是高透深色半透明毛玻璃层（约 58% 不透明度，A-141）、字幕随之抬高；倍速列表与自定义倍速在“设置 › 阅读与播放”编辑，键位只在“设置 › 键盘快捷键”（一份键位表同时驱动按键和设置页，默认 R 切换自定义倍速、S 截图、D 开关弹幕、W 窗口全屏）；截图（视频当前画面的原始分辨率，带时间点，默认带着画面上的主字幕与次字幕，在“设置 › 阅读与播放”可关；记录里有当时显示的字幕文本与合成了什么）；A-B 区间支持在动作条与画面右键菜单一键“存为片段”（`video_clips`，支持打标签、备注、批量打标、一键加入粗剪与 `@clip` 防剧透引用，A-159）；播放结束的提示与浮出的栏顶、底栏互相避让，播放结束时底栏保持显示；弹幕（见下一行） | 自动化 passed；支持矩阵在真实窗口实测；开发者本机真实库的只读试验见下文；无硬件 HEVC 的副本播放未实测（[H-12](https://github.com/chialecode/manga/issues/56)）；菜单、全屏与快捷键的手感 not-run（[H-37](https://github.com/chialecode/manga/issues/58)、[H-38](https://github.com/chialecode/manga/issues/58)、[H-54](https://github.com/chialecode/manga/issues/58)—[H-56](https://github.com/chialecode/manga/issues/58)） |
| 弹幕 | 弹幕层的顶端与宽度是整个播放区，带弹幕的截图只合成与画面重叠的部分（A-111）。弹弹play 开放 API v2 与 `danmaku` 2.0.10 的 canvas 引擎，在播放器里显示，底栏按钮与 `D` 开关；已关联 Bangumi 的作品自动匹配剧集，未关联的先征得同意才发送文件信息，也可以搜索选择；评论缓存分三档过期，手动刷新每集每分钟一次；显示设置（不透明度、字号、速度、速度是否跟随倍速、显示区域、类型、屏蔽词与正则、来源、简繁、相似合并）与偏移微调；凭据在构建时从环境变量注入主进程，设置里可以填自己的覆盖，渲染进程、日志与证据里没有；Agent 只能读缓存里已看过位置附近的评论 | 自动化 passed（假服务）；窗口 `danmaku-layer`、`danmaku-privacy`、`danmaku-network` passed；基准 `danmaku3000LateFramePct`；真实接口契约 passed（2026-10-09，AppId 审核通过后 5 个请求：搜索、Bangumi 映射、读一集弹幕、编造的文件不命中，[阶段报告第 19 节](https://github.com/chialecode/manga/blob/b72b508/docs/delivery/stage-report.md#live-contracts)；[ACT-10](https://github.com/chialecode/manga/issues/55) 的 10 个请求用了 8 个）；观感 not-run（[H-42](https://github.com/chialecode/manga/issues/58)、[H-53](https://github.com/chialecode/manga/issues/58)） |
| 元数据 | Bangumi 只读（搜索、详情、关联、剧集、角色与声优、人员）；匹配只从作品主页手动发起，可按条目编号或链接关联，差异预览；封面原图、角色与人员存入数据库，关联或重匹配后选用同步的竖版封面并在缩略图缓存命中时保留纵向宽高比例；`local-file` 来源；字段锁定与恢复来源值 | 自动化 passed（含 `tests/metadata/bangumi-portrait-cover.test.ts`）；真实只读契约 9 个请求 passed；真实收藏与断网重启 not-run（[H-07](https://github.com/chialecode/manga/issues/56)） |
| 语音听写与录音定位 | **应用内听写（A-130、A-131，VOICE-10—VOICE-17）：** 覆盖对话栏输入框、笔记、文稿、白板卡片、导图节点与 `Ctrl+K` 搜索框六处可编辑区；物理右 `Alt` 按住 `≥ 250 ms` 说话松手出字、`< 350 ms` 双击免提锁定、`Esc` 取消、输入法组合屏障；对话栏麦克风按模式分流（`agent` 模式为听写填字不自动发送，`note` 模式保持带位置录音笔记）；底部居中 `DictationCapsule`（无设备名，`prefers-reduced-motion` 双态提示，`aria-live`）与插入后 `10 s` 内联 `DictationPill`（一键恢复原文、查看词库替换依据、确认/忽略 `60 s` 内手动改词生成的学词建议）及分步 `Ctrl+Z` 撤销；采集默认 `echoCancellation: true`、`noiseSuppression: false`、`autoGainControl: true`，可选 Windows 应用外放回声消除与随包 GTCRN `0.75 * wet + 0.25 * dry` 环境降噪；`SilenceTrimmer` 首尾裁剪、两侧留 `300 ms`、`> 1 s` 停顿压至 `400 ms`、全静音拦截并诊断小音量/削顶与回显；统一 `AsrEngine`（绝不静默切换引擎，失败保留临时音频供同次重试），支持外部 OpenAI 兼容 `/audio/transcriptions` 与 `/chat/completions` `input_audio`，以及独立 `utilityProcess`（`asr-host.cjs` + `MessagePort`，闲置 10 分钟卸载、崩溃自动隔离）运行 `sherpa-onnx-node` 本地离线 CPU 推理；三个官方 Apache-2.0 模型目录（`qwen3-asr-0.6B-int8`、`sense-voice-funasr-nano-int8`、`funasr-nano-int8`）按需确认下载、HTTPS 重定向白名单、Range 断点续传、`System32\tar.exe` 两步安全检查、双重 SHA-256 核验与离线文件导入；Schema v16 词库别名/拼音/罗马音与 Bangumi 角色声优最多 60 请求串行补全缓存；`asr-hotword` TS 移植 2-gram 音近确定性替换（`≥ 0.9`）与候选召回（`0.75–0.9`）；三档 LLM 润色四道防线与 `opencc-js` 简繁转换（保护词典正名区间）；30 天听写记录与可选 24 小时音频重转写（`OWNER_COMMANDS`，备份与资料包剔除，Agent 不可见）；五分区“设置 › 语音转录”。**录音笔记：** 采集与位置事件、Silero VAD 筛人声、分块转写、保留音频与分段回顾、时间线映射、对话栏语音气泡/录音回顾/记录管理页一致的醒目“清理音频”（删音频留文字）、录音标签编辑与按标签筛选（`capture.tags`、`capture.list({ tag })`，A-154）与所有者专属永久删除（`capture.delete`）、固定 `116×36` 紧凑录音悬浮框（整数 DIP 拖动记忆、音量深浅、无设备名，A-129） | 自动化（`tests/voice/*.test.*`，含 `252` 对真实模型纠错回归集：召回 `0.9521`、误改 `0%`）与打包观察 `voice-overlay`、`dictation-insert`、`dictation-local`、`dictation-revert`、`dictation-settings`、`dictation-boundary` passed（见[当前阶段报告](https://github.com/chialecode/manga/blob/92d1b0b/docs/delivery/stage-report.md)）；既有 ASR 契约 3 个请求 passed，Bangumi 详情与 `input_audio` 真实契约 [ACT-21](https://github.com/chialecode/manga/issues/52) not-run；真实麦克风、实体右 `Alt` 与外网模型下载手感 not-run（[H-11](https://github.com/chialecode/manga/issues/56)、[H-102](https://github.com/chialecode/manga/issues/62)、[H-104](https://github.com/chialecode/manga/issues/62)—[H-111](https://github.com/chialecode/manga/issues/62)） |
| 轻量打开 | 极薄引导入口 `main.cjs` 按 `--manga-light` 路由到独立 `light-main.cjs` + `preload-light.cjs` + `light_window`，业务侧仅依赖无数据库的 `@manga/app-core/light`（10 条共享媒体命令，静态 `checkLightClosure` 与打包 `light-boundary` 双重禁止数据库、插件、Agent 与更新器）；轻量视频播放器（直出与征得同意后的 2 GiB LRU 播放副本、多音轨、内嵌与外挂字幕、逐帧、倍速、全屏、同目录上下集）与轻量漫画阅读器（CBZ/ZIP、图片文件夹、点击单张图片按所在文件夹自然排序并定位、单页/双页/条漫、方向、缩放、页码跳转、同父目录上下卷）；数据严格限在 `<应用数据根>\light\`（`positions.json` 以 `SHA-256` 记 500 条位置、零明文路径，零联网）；`userData` 在单实例锁前设置，与完整应用并存不抢锁、单进程多窗口、关完即退；按用户 `HKCU` 注册 21 个扩展名的“打开方式”与“默认应用”候选（绝不写扩展名默认值，卸载清干净） | 自动化 passed（`tests/light/*.test.ts`、打包 `light` 阶段 45 项观察与 `installer` 注册表快照检查，见[归档的阶段报告第 12 节](https://github.com/chialecode/manga/blob/f9aea92/docs/delivery/stage-report.md#gate)）；人工检查 [H-96](https://github.com/chialecode/manga/issues/61)—[H-101](https://github.com/chialecode/manga/issues/61) not-run |
| 资源库与壳 | 各列表只列资源库位置里的资源，库外资源集中在“设置 › 资源库”的一节、可以移除记录且用户内容保留；“未归入作品”可以重新识别；扫描时作品导入完就显示（A-113、A-114）；资源库卡片、“按进度”排序与作品主页按所有上下文里看得最远的进度（`progress_furthest`）显示并列出各处当前位置（A-129）。资源库只来自资源库路径（没有独立的“导入”入口，下载目录默认也是资源库路径）与后台扫描（遍历在 worker，有进度、可取消）；资源的位置是“资源库位置 + 相对路径”，读取、打开、重新定位和恢复资料包都经同一个解析函数，库外的文件不读取，打开前统一核对（库外与文件丢失的资源不进阅读器：库外时提示把所在文件夹加为资源库位置，文件丢失时提示“重新定位…”，都可以查看笔记与记录；继续阅读、作品主页、侧栏、来源跳转、对话绑定的资源与视频选集都经同一个检查，重启恢复遇到时停在列表页；各媒介的读取命令同样拒绝，有播放副本的视频也一样；移除资源库位置时打开着的阅读器关闭、媒体句柄作废）；资源库位置可以更改路径（抽样核对内容指纹一致后只改位置记录，资源与用户内容全部保留）；“重新定位…”只接受资源库位置下的文件；文件不在时资源标为不可用，笔记、书签、录音、对话与词典都保留，作品主页有“资源不可用”视图与“重新定位…”，同指纹文件回来后自动重新关联，作品的文件都不在了而作品里有用户写的内容时也保留作品；关联到同一个 Bangumi 条目的同一媒介作品显示为一个入口，阅读时选版本、默认上次的版本；作品主页（匹配 Bangumi 用一个统一的搜索框）；窗口外壳与工作区见下一行；上下文调试面板；19 个设置页；用户内容文件夹按条目放（关联了条目的资源在 `<媒介>/<条目名>/`，同条目共用；其余在 `未分类/<资源文件名>/`；子目录截图、录音、粗剪、导出、笔记；关联、取消关联、删除条目、归入作品时文件跟着移动，不覆盖同名文件，旧文件夹在后台重排）；删除条目（总览、媒介页与作品主页的“删除条目…”：保留资源与文件、笔记、录音、截图、对话，资源成为“未归入作品”，可以打开、归入作品或匹配条目，扫描不再把它们分组）；记录（笔记、录音，以及可以逐个、多选或全部删除的对话）、日志、使用记录；可配置快捷任务 | 自动化与窗口观察 passed（见下文验证基线与 `recent-remove`）；视觉评审（Q-08）与手感 not-run（[H-28](https://github.com/chialecode/manga/issues/57)、[H-29](https://github.com/chialecode/manga/issues/57)、[H-36](https://github.com/chialecode/manga/issues/58)、[H-40](https://github.com/chialecode/manga/issues/58)、[H-41](https://github.com/chialecode/manga/issues/58)、[H-46](https://github.com/chialecode/manga/issues/58)—[H-52](https://github.com/chialecode/manga/issues/58)、[H-57](https://github.com/chialecode/manga/issues/58)、[H-103](https://github.com/chialecode/manga/issues/62)；其中 H-46、H-47 需重测） |
| 工作区 | 单一工作区（A-94），没有模式。切换视图时侧栏、主区与对话栏一起换，每个上下文里每个视图一份布局（工作区状态 version 2，A-107）；图标可以拖动换位置（A-108）；设置、看不见的标签与视图用同一个隐藏层。窗口没有横贯的一行（A-136，类 Obsidian）：各栏从窗口顶边开始，最上面 36 px 合成标题栏——图标栏顶部是侧栏开关，主区的标签就在标题栏里，空白处是拖动区，右端（调试面板开关、停止、对话栏开关与应用绘制的窗口按钮）停靠栏常驻时在它的顶部、否则在主区标签条右端；没有后退、前进按钮与菜单（后退前进用 `Alt+←/→` 与鼠标侧键，版本信息在“设置 › 更新”）。从左到右是图标栏（主页、对话、小说、漫画、动漫、笔记、白板、导图、文稿、粗剪、下载，下载为默认启用的内置可启停模块，A-160；“…”收着隐藏的与放不下的图标，右键隐藏、图钉放回；设置在底部，没有搜索与记录的图标）、侧栏（A-157：主页/媒介/创作对象视图平铺列出全部活跃项目作为可折叠文件夹，当前上下文高亮且默认展开，“项目”标题旁提供“+”新建项目，无顶部下拉切换器、无“仅本项目 / 不属于作品”分区、无主页作品展开树与底部“已隐藏 N 部”；点击项目名或“最近”标题切换整个工作区（侧栏高亮、主区标签与分屏、右侧停靠栏一起换）；主页严格只列顶层实体——每个活跃项目按最近活动纯混排项目对象、项目对话与作品/资源，“最近”只纯混排项目外打开过的作品/独立资源与自由对话，不出现任何笔记与作品/资源对话，挂在引导线下、行尾类型胶囊对齐、每组先列 8 项 + 更多；笔记视图按作品分组（合并同 Bangumi 虚拟条目家族、跨项目去重）加底部“随手记”（空时隐藏）并配 `全部 / 当前项目` 筛选，点击在当前工作区打开笔记；对话视图按最近活跃时间平铺列表并带项目名/作品名归属标记与 `全部 / 项目 / 作品 / 自由` 筛选；白板/导图/文稿/粗剪视图按全部活跃项目分组列出且在“最近”下亦可见，小说/漫画/动漫视图按全部活跃项目分组加“最近”列出并默认封面网格，不显示“自动”标（A-155），主页点项目对话与全部项目创作对象均直接在主区标签页打开（A-159），库外作品仍可经笔记/对话视图直达作品主页（A-156），编辑作品笔记时在独立笔记页与右侧停靠栏内联编辑器提示跨处同步修改；“最近”中作品与独立资源按作品合并并支持右键“从最近移除”与撤销提示 `已从“最近”移除《…》` 而不删进度或笔记，从资源库或搜索再次打开自动回来（A-129、A-157）；拖过最窄即收起，底色是介于窗框与主区之间的侧栏色；侧栏收起时悬停图标浮出同样的卡片）、标签页主区与右侧的对话停靠栏（界面里叫“对话栏”）；搜索是 `Ctrl+K` 或侧栏的搜索按钮弹出的框，设置是工作区之外的视图（侧栏换成设置目录、工作区保持挂载）；栏间是可拖动调宽的细分隔线（双击恢复默认），宽窗常驻，窄窗先把停靠栏、再把侧栏收成浮层。每个页面是一个标签（资源库、阅读器、笔记、项目主页、白板、导图、文稿、粗剪、对话、记录、对象管理、下载；搜索与设置不是标签）：同一目标不重复打开，每个标签有自己的后退前进，关闭只关视图（会话、进度、草稿保留），可重新打开最近关闭的 10 个。分屏有单栏、左右两栏、三栏、四宫格四种布局（dockview-react），标签可在栏间拖动或拖到栏边形成新栏，播放中的视频移动后不重新加载。工作上下文是一个项目或“最近”，各自保存标签、布局、对话与阅读观看进度，重启回到上次的上下文；同一个文件在不同上下文里各有一份进度，在新上下文第一次打开别处看过的文件时从头开始并提示“在「某上下文」看到某位置，跳过去”。在项目里显式打开作品或分集/资源会将所属作品（散文件为该资源）直接加入项目材料（移除后被动恢复不再回流，再次显式打开则重新加入），写笔记、录音、截图也会自动加入项目材料。右侧情境停靠栏按 A-159 随主区激活对象类型自适应切换，取消顶层“对话/资料”二层切换并将全部页签展平为同级（≤4 项单行均分，5–6 项 3×2 网格零溢出）：在动漫/漫画/小说作品页与阅读器下（无论处于项目内还是“最近”），停靠栏直接绑定该作品的记录与作品对话（动漫 6 项 `全部 / 笔记 / 截图 / 片段 / 录音 / 对话`，漫画/小说 5 项无 `片段`，移除 `workBridge` 折叠条，跨项目共享且“最近”保留一键“转为新项目”与“移入项目”）；在粗剪标签页下，停靠栏切为 `片段`（默认，7 源可加入视频片段池，一键加入当前粗剪实时同步）与 `对话`（项目对话）；在项目主页下，停靠栏绑定项目跨作品记录与项目对话（项目主页“笔记”页签禁用直接写笔记并提示去“随手记”，对历史无作品项目笔记展示“有 N 条笔记待处理”供用户显式“关联作品…”或“转为文稿”，绝不自动转换）；在白板、导图、文稿独立标签页下，停靠栏保持项目范围与平等平铺页签并在范围头下方显示紧凑目标条（`dock-creative-target`，导图附带当前选中节点胶囊与内联 `换节点…` 选择器），四类记录卡片与批量动作条均跳过选择弹窗直接一键 `+ 加入当前白板`（`已在白板` 去重、视口居中网格排布）、`+ 挂到当前导图`（`已挂载` 去重与 20 项上限保护）或 `+ 插入当前文稿`（格式化 Markdown 引用块并经 live TipTap 桥接单步 `Ctrl+Z` 可撤销插入，无 `REVISION_CONFLICT`），同时在文稿顶栏提供可收起的建议与版本栏开关（`draft-side-toggle`，默认展开，A-159）；在项目对话、自由对话、资源库与工具页下自动隐藏 `对话` 页签避免双聊；右侧停靠栏“全部”页签提供按 MRU 排序的标签筛选条（`dock-tag-filter-bar`），在项目主页可跨作品按标签汇总查看不同作品的截图、笔记、片段与录音，截图小窗口、速记弹窗、右栏速记框与右栏笔记/截图/片段/录音卡片均支持一键点选最近标签或新建标签；同时支持右侧栏“多选”模式经 `records.batchTags` 批量增删标签，并可从右栏单条/批量与截图小窗口将笔记、截图、录音放入导图节点（支持原地新建导图与自动去重，A-154）；项目命令只给项目上下文里的项目对话。快捷键（新标签页、关闭、重新打开、切换标签、切到第几栏、单栏与左右两栏、新对话、新建项目）在单一键位表里可改。对话、速记、截图与加入粗剪是可以移到应用窗口外的小窗口，各记位置与大小，窗口全屏与屏幕全屏下 `Ctrl+Alt+B` 与把手打开对话窗口而不打开对话栏（A-149） | 自动化与窗口观察 passed（`workspace-frame`、`workspace-menu`、`tabs-open-restore`、`split-presets`、`split-move-video`、`split-focus-keys`、`context-switch`、`same-file-contexts`、`dock-follows-focus`、`rail-views`、`rail-hide-more`、`rail-hover-card`、`search-popup`、`settings-view`、`legacy-tabs-dropped`、`workspace-restart`、`migrated-profile`、`recent-remove`）；小窗口的组件与放置自动化 passed（`tests/shell/popout-window.test.tsx`、`tests/shell/popout-model.test.ts`），跨屏与全屏的实机检查 not-run；基准 9 项在目标内（见验证基线）；视觉与手感 not-run（[H-58](https://github.com/chialecode/manga/issues/59)—[H-70](https://github.com/chialecode/manga/issues/59)、[H-103](https://github.com/chialecode/manga/issues/62)） |
| 创作工作区 | 项目（材料引用、术语表、项目会话只在项目范围内读写、Agent 的创作命令按 A-73 开放、项目主页对历史无作品项目笔记展示“有 N 条笔记待处理”供“关联作品…”或“转为文稿”而不自动转换、项目主页的“白板 / 导图 / 文稿 / 粗剪”子标签页为纯对象列表且点击或新建后在独立全幅标签页打开、项目包导出与恢复，A-158）；白板、导图、文稿、粗剪四类独立对象标签页均移除内嵌左侧对象列表栏全幅显示，标题栏动态显示对象名并经 `object.changed` 通知与侧栏、对象管理页、项目主页及 Agent 待审提议实时同步重命名与删除（A-158）；白板（卡片、文字、引用含截图与视频片段 `clip`、分组、连线、撤销、`whiteboard.changed` 实时刷新、右栏一键与批量加入、PNG 导出）；思维导图（单根树、分数索引排序键、折叠、主题、键盘操作、引用含视频片段 `clip`、右栏一键与批量挂到选中节点及内联换节点、PNG/SVG/Markdown/OPML 导出）；笔记、白板、导图之间整体与局部的互嵌（跟随或快照；已删除、已停用、无权限、循环的状态与可做的事）；文稿（版本、六种建议、差异、采纳与撤销采纳、依据变化、`draft.changed` 非脏重载、右栏一键与批量光标插入及可折叠侧栏开关）；材料搜寻（个人材料统一搜索；网页取页与摘录，只经网络代理、私网与重定向受限）；截图是对象，可以嵌入笔记、放进白板与导图（支持从右侧停靠栏与截图小窗口直达指定导图节点并实时刷新已打开导图，A-154），点击回到来源 | 自动化 passed；窗口 `creative` 阶段 passed（含宽、窄、矮三种窗口）；生成走受控提供者，真实模型调用 not-run（[ACT-05](https://github.com/chialecode/manga/blob/bd03185/USER-ACTIONS.md#act-05)）；手感 not-run（[H-22](https://github.com/chialecode/manga/issues/57)、[H-23](https://github.com/chialecode/manga/issues/57)） |
| 语义检索（可选） | 嵌入索引按模型、向量长度与切法分版本，重建期间旧版本继续回答；sqlite-vec 引擎，扩展无法加载时退回 JavaScript 计算（结果与排序规则相同）；范围先于相似度，正文命中可按已读位置防剧透；默认关闭，关闭时全文搜索不受影响 | 自动化 passed（两条路径同一套用例）；打包窗口里实际加载 `vec0` 并完成最近邻查询；真实 Embedding 契约 passed（2026-10-09，合成笔记按意思搜索排第一的正确，[阶段报告第 19 节](https://github.com/chialecode/manga/blob/b72b508/docs/delivery/stage-report.md#live-contracts)） |
| 粗剪 | 单序列：添加（“加入粗剪”在区间动作条、右栏速记栏的区间标签旁与右侧把手，A-147；粗剪标签页右侧情境停靠栏默认展示 7 源可加入视频片段池 `roughcut.candidates`，覆盖独立视频片段、含时间区间笔记、视频录音转写片段、同项目其他粗剪片段、单时间点笔记、视频截图与项目视频分集，支持筛选与一键加入并经 `roughcut.changed` 实时刷新，A-159）、移动、调整、备注、撤销与重做（历史持久）；导出前计划给出请求区间与实际区间、起点是否在关键帧上、帧数；15 类不兼容或不可切的问题逐项说明；无转码导出：逐段复制、拼接、核对时长与帧数后改名放入所选目录，不覆盖，可取消，中断后清理；有帧时间表时时间轴画出关键帧刻度，可跳到上一个或下一个关键帧，切点吸附到关键帧（可关闭）；导出前可以选音轨与字幕轨，合并成一个文件（可把片段写成章节）或每段单独一个文件，默认放进作品内容文件夹，导出详情显示实际执行的 FFmpeg 参数 | 自动化 passed（真实 FFmpeg 与合成素材，含 `tests/creative/roughcut-candidates.test.ts` 与 `tests/shell/clips-and-roughcut-dock.test.tsx`）；打包窗口里导出并逐帧核对；成片手感 not-run（[H-24](https://github.com/chialecode/manga/issues/57)、[H-45](https://github.com/chialecode/manga/issues/58)） |
| 插件与下载 | 插件包（Ed25519 签名、信任库、第一方公钥内置且不可移除）；安装、升级、回退、卸载与数据保留；每个可执行插件在独立进程里运行（故障边界，不是沙箱，只收可信发布者）；BitTorrent 下载已按 A-160 迁为默认启用的内置可启停模块 `manga.acquisition`（受管 `rqbit v9.1.0` Apache-2.0 子进程，懒启动与空闲卸载，退役 `plugins/acquisition-bt/`，旧任务与插件登记启动时无损迁移）；下载深化体验（Schema v22 作品关联与队列、`maxActiveDownloads` 并发排队自动递补、`autoStartSingleFile` 单文件自动开始、内置 50+ 公共与动漫 Tracker 逐任务安全合并且对私有种子零泄漏、独立“设置 › 下载”统一管理限速/队列/Tracker/SOCKS5/UPnP/uTP、左侧状态与作品筛选栏、下载页默认隐藏右侧停靠栏、生命周期分层界面与树形智能选文件、批量粘贴与拖放 `.torrent`、三标签任务详情抽屉支持 `updateFiles` 与连接/诊断实时查看、已完成一键观看与在文件夹中显示）；每步可重复、不覆盖、可单独重试；暂停与恢复、做种（默认关）、纯 BT v2 明确拒绝提示 | 自动化 passed（回环蜂群，不连公网）；打包窗口 `plugins` 阶段验证随包 DeepSeek 插件与内置引擎下载入库及模块启停；公网与真实资源 not-run（[H-25](https://github.com/chialecode/manga/issues/57)） |
| 模型提供者、联网搜索与朗读 | 声明式提供者插件（`model.provider` 位置，不运行代码，只能引用宿主的六种接法与 `accountCapabilities`，只访问声明的 https 主机，发请求前校验主机白名单与 DNS 解析、拦截回环与局域网并放行本地代理 TUN 模式的 `198.18.0.0/15` Fake-IP 与 `100.64.0.0/10` CGNAT）；随应用提供 DeepSeek 插件：“设置 › 模型”里从 DeepSeek 加入对话模型与语音识别、语音合成、网页搜索、网页抓取（`deepseek-fetch@1`）、文档识别（`deepseek-ocr@1`）（按 `GET /models` 填配置，提供者账户共用一把密钥、支持 `/user/balance` 余额查询与 `/v1/files` 文件上传与过期自愈，启动与插件恢复时即时对账连接状态并经 `providers.capabilities` 反馈界面可用能力）；插件停用、卸载或信任移除时连接保留并标明提供者名、调用零请求。聊天界面与后端升级：主进程经 `manga:agent-stream` 实时推送（约 33 ms 增量合并、结构事件即时到达，SQLite `live_text` 写入节流至 280 ms），渲染端按帧合并并支持自适应节流 Markdown/GFM 表格、按需懒加载 PrismJS 代码块、KaTeX 公式（含 `micromark-extension-llm-math`）、严格模式 Mermaid 图表、统一思考与工具时间线、三级引用角标/悬停卡/来源栏、仅用户向上滚动释放的流式贴底、消息操作（复制、带音色切换与 WebSocket 流式合成及 Markdown 预清洗的朗读、续写 `agent.continueRun`、重新生成 `agent.regenerateRun`、内联编辑重发 `agent.editAndResend`、带引用存为笔记、调用记录与用量摘要）、直达“深度思考”与“联网搜索”胶囊、拖放/粘贴/选择附件与分类中文错误提示。DeepSeek 对话模型在两个运行时完全对等（`pi` 运行时对 DeepSeek 扩展请求走统一扩展流，解决 #90 / LOOP-47）：显式开关思考、映射推理等级、按规则回传 `reasoning_content` 与 `server_tool_calls`，未命名首轮自动内联标题与 `latest_reminder` 注入，提示词含链接自动开启 `deepseek_read_url`；“联网搜索”按次勾选，支持内置搜索的模型（`deepseek-flash`）走 `deepseek_web_search`（仅在同时提供函数工具且思考关闭时自动提至“低”），不支持内置搜索的模型（`deepseek-v4-pro`）自动回退独立 `web.search`；`webpage.fetch` 支持 `backend: "auto" | "local" | "deepseek"` 并回退本地抓取，`ocr.recognize` 接入文档识别，材料搜寻可搜索网页（支持 `needContent` 与 `siteIcon`）并抓取保存。DeepSeek 语音识别是听写与录音笔记的外部引擎（超长时按静默分段）。回答与 TXT、EPUB、MOBI 小说可以朗读（同一时间一处、支持 `stella`/`tide` 音色与 WebSocket 流式合成及 HTTP 自动回退、段间预取、高亮跟随、跨章继续、听写时暂停、音频不写盘）。使用记录列出服务用量与按价格估算的费用 | 自动化 passed（`tests/plugins/provider-plugin.test.ts`、`tests/shell/models-providers.test.tsx`、`tests/shell/chat-upgrade.test.tsx`、`tests/agent/deepseek-*.test.ts`、`tests/agent/chat-backend-upgrade.test.ts`、`tests/voice/deepseek-*.test.ts`、`tests/voice/read-aloud.test.ts`、`tests/voice/read-aloud-ws.test.ts`、`tests/research/`、`tests/library/schema-v17-migration.test.ts`；打包观察 `deepseek-plugin`、`deepseek-models`、`deepseek-chat`、`web-search`、`read-aloud`、`dictation-deepseek`、`deepseek-network`、`agent-trace-timeline`、`chat-long-session`；基准 `ttsFirstAudioP95Ms`、`readAloudGapP95Ms`、`chatOpenP95Ms`、`chatInputP95Ms`、`chatLateFramePct`、`chatOlderPageP95Ms`）；真实 DeepSeek 契约 passed（ACT-23）；人工检查 H-112—H-120 not-run |
| 安装与自动更新 | 正式版 `0.1.x`（从最高 `v0.1.*` 标签递增，无标签时从 `0.1.1` 起）与开发版 `<下一个正式版号>-dev.<UTC 年月日时分>`（写进 `resources/build.json`，不手改 `package.json`）；“设置 › 更新”显示版本、通道、提交、构建时间、许可证并提供无本机路径的“复制版本信息”（“关于 MANGA”弹窗随菜单去掉，A-136）；需要用户审核 PR 前（PR 分支上，供用户先实机测试，A-140）、每次合并进 `main` 后以及需要用户人工检查前由 Agent 执行 `stage install-dev`（支持 PR 分支与 `main` 并在回执记 `branch`/`commit`）：没装开发版时静默装到默认目录（首次安装建开始菜单与桌面快捷方式）；覆盖重装时只创建桌面快捷方式，绝不重新生成、覆写或删除开始菜单快捷方式；看得见的开发版窗口（含轻量播放窗口）开着时每 2 秒检查、最多等 10 分钟，仍开着就跳过（A-139）；装了时先以 10 秒握手请同通道轻量窗口保存位置退出，再经 `--quit-for-update` 请运行中的开发版保存草稿与工作区后退出（超时则放弃、绝不强杀）、静默覆盖安装新版本，再不论原来是否在运行都以 `--background` 在托盘打开（A-135，脱离命令的作业对象，不允许时记 `inJob`），正式版零触碰；正式版接入 `electron-updater` 6.8.11 与 `UpdateService`：启动 10 分钟后与每 6 小时检查 GitHub Releases、按 `.blockmap` 块图差分下载与断点续传、独立 Ed25519 分离签名（`.sig`，签 SHA-512 + 版本号 + 文件名）与 `app-update.yml` 的 `publisherName: ["chialecode"]` 加上纵深防御双重校验、顶部不抢焦点就绪提示与繁忙确认、退出时安装、资料库升级前提示与 `manga.sqlite.preupdate-v<旧版本>.sqlite` 自动备份、留存上一版已验签安装包并在新版本连续两次启动未完成时于第三次启动提供双重 `SHA-512` 核验的“回到上一版”退路（已升级库先改名为 `rolledback-*` 保留再恢复备份，并跳过故障版本、可在“设置 › 更新”取消跳过，A-127）、“设置 › 更新”页；`stage release` 单命令生成发布产物并完成真实的 NSIS 升级演练（无人工授权不发布）；`.github/workflows/release.yml`（`Release Build Check`，A-142）每周一 `00:00 UTC` 及无参数 `workflow_dispatch` 在 `main` 上无条件执行 `decide`（`release-decide.mjs --build-check` + 随包工具 URL 在线预检）→ `check` → `build` 三阶段隔离检查、签名、升级演练与 7 天制品留存（零 `contents: write`、不创建标签也不自动发布 GitHub Release），FFmpeg 锁定月末永久保留 LGPL 构建；多尺寸 M 字图标（SVG/PNG/ICO）、简体中文 NSIS 安装界面、按用户 `HKCU`“打开方式”注册与测试安装身份 `MANGA Test` / `MANGA Dev Test` | 自动化与打包门禁 passed（`tests/runtime/version-build.test.ts`、`tests/runtime/installer-config.test.ts`、`tests/update/*.test.ts`、`tests/shell/update-ui.test.tsx`、打包 `update` 阶段观察与 `stage installer` 的真实下载、校验、NSIS 升级演练、`update-rollback` 启动失败回退演练及 `runStageRelease` 本地发布演练，见[归档的阶段报告第 12 节](https://github.com/chialecode/manga/blob/f9aea92/docs/delivery/stage-report.md#gate)与[当前阶段报告第 9 节](https://github.com/chialecode/manga/blob/92d1b0b/docs/delivery/stage-report.md#gate)）；人工检查 [H-84](https://github.com/chialecode/manga/issues/61)、[H-85](https://github.com/chialecode/manga/issues/61)、[H-92](https://github.com/chialecode/manga/issues/61)—[H-96](https://github.com/chialecode/manga/issues/61)、[H-100](https://github.com/chialecode/manga/issues/61)、[H-101](https://github.com/chialecode/manga/issues/61) not-run |
| 工程与门禁 | 公开内容检查、依赖边界与轻量/主进程闭包检查（`check-deps.mjs`：`checkLightClosure` 与 `checkMainClosure`）、随包工具锁形态检查（`check-tool-links.mjs --pins`）、文档检查（含阶段标签规则）、GitHub Actions 工作流静态安全检查（`check-workflows.mjs`）、烟测条件等待检查（`findUncommentedSmokeSleeps`）、252 对音近纠错回归门禁（`voice-correction.json`）与 240 条离线语音评测（`scripts/voice-eval/`）、阶段门禁（`stage gate` 一条命令跑 test、package、installer、bench、report（不跑 install-dev，开发版自动安装由 Agent 另外执行），跳过结果仍有效的步骤，指纹按结果区分，窗口走查装置按谁运行它单独分组、只改走查时只重跑 package，输入不变时连续几次打包沿用同一份构建与安装包，基准记录分段用时，测试与打包前后均统计临时目录且要求剩 0 个，安装与演练使用测试身份并核对真实安装与 `HKCU` 快照前后一致）、打包烟测；基准关闭自己进程的节能降速（LOOP-13） | 自动化与阶段门禁 passed（见下文验证基线与[当前阶段报告第 9 节](https://github.com/chialecode/manga/blob/92d1b0b/docs/delivery/stage-report.md#gate)） |

## 当前事实

| 项目 | 状态 | 依据 / 下一动作 |
| --- | --- | --- |
| 技术栈 | pnpm 11 hoisted workspace；Electron 45.5.0、Vite 8.4.0、React 19.3.1、Zod 4.6.7、Vitest 5.1.2、TypeScript 7.0.2（Tiptap 3.35.1）、better-sqlite3 13.2.0 + Drizzle 0.45.4；dockview-react 8.10.0（标签页与分屏）、lucide-react 1.84.0；PDF.js 6.5.438、`@napi-rs/canvas` 1.2.1；原生 `video` + FFmpeg 8.1 LGPL + JASSUB 2.5.38；Silero VAD（onnxruntime-web 1.31.1）；`utilityProcess` 离线语音推理为 sherpa-onnx-node 2.0.3（`sherpa-onnx-win-x64` 2.0.3）+ 随包 GTCRN 增强模型，词库读音、音近召回与简繁统一采用 pinyin-pro 3.29.5、wanakana 5.3.1、`HaujetZhao/asr-hotword`（MIT TS 移植）与 opencc-js 1.4.2；创作与获取含 @xyflow/react 13.0.3、d3-hierarchy 3.1.3、sqlite-vec 0.1.9、Readability + linkedom 0.18.15、fflate 与内置受管 `rqbit` v9.1.0（Apache-2.0，A-160；`webtorrent` 3.0.21 仅留作仓库开发测试蜂群依赖，不进安装包）；双 runtime 的 pi 侧为 pi-ai 1.7.0；长对话列表用 @tanstack/react-virtual 3.14.29 与 use-stick-to-bottom 1.1.6；Windows 安装包由 electron-builder 26.18.0 的 NSIS 目标生成（简体中文界面、多尺寸图标、不签名，[阶段报告](https://github.com/chialecode/manga/blob/fd32430/docs/delivery/stage-report.md)），正式版应用内更新采用 electron-updater 6.8.11 加独立 Ed25519 分离签名校验；无用代码检查为 knip 6.49.0；运行时/宿主与双 runtime 已定稿 | [ADR-0007](../decisions/0007-technology-stack.md)（版本表、例外与复查条件） |
| 真实调用 | Bangumi 只读（9 个请求）与 ASR（合成语音 3 个请求）的有限契约测试已按 A-28/A-29 执行并通过；2026-10-09 按用户授权做了真实模型契约（文本、看图、Embedding，全部合成内容）与弹弹play 开放接口契约，最后一次运行全部通过（[阶段报告第 19 节](https://github.com/chialecode/manga/blob/b72b508/docs/delivery/stage-report.md#live-contracts)）；2026-10-15 按用户授权在上一阶段的最终源码上复测两份契约，全部通过；真实 Profile 已在 v11，用最终源码重放迁移，结果与它一致（[第 21 节](https://github.com/chialecode/manga/blob/b72b508/docs/delivery/stage-report.md#a-recheck-3)）；可选的 Bangumi 角色/人物详情与外部转录 / `input_audio` 连接真实契约（[ACT-21](https://github.com/chialecode/manga/issues/52)）、单独的视觉连接与 Responses 真实端点均为 not-run；2026-11-14 用户授权 DeepSeek 的真实 API 测试（[ACT-23](https://github.com/chialecode/manga/blob/bd03185/USER-ACTIONS.md#act-23)），A 规划时用合成内容发了 7 个探测请求（模型列表、内置联网搜索与函数工具的组合、语音合成、语音识别、网页搜索，[计划第 3 节](https://github.com/chialecode/manga/blob/bd03185/docs/delivery/stage-plan.md)），完整契约由本阶段在最终源码上运行 | [ACT-05](https://github.com/chialecode/manga/blob/bd03185/USER-ACTIONS.md#act-05)、[ACT-10](https://github.com/chialecode/manga/issues/55)、[ACT-21](https://github.com/chialecode/manga/issues/52)、[ACT-23](https://github.com/chialecode/manga/blob/bd03185/USER-ACTIONS.md#act-23) |
| 人工反馈 | 见[人工检查历史](#manual-history)；正式人工检查 H-06—H-111 与 H-01 复核全部 not-run（H-19、H-26、H-27、H-34、H-35 已作废；H-88—H-91 是待审操作的检查，H-84、H-85、H-92—H-95 是安装与自动更新的检查，H-96—H-103 是轻量打开、紧凑录音悬浮框与从“最近”移除/资源库进度的检查，H-104—H-111 是应用内听写、右 `Alt` 与输入法、本地模型下载与离线听写、Bangumi 词库对比、回声消除、学词、恢复原文与听写记录的检查） | [`needs-user` 的人工检查](https://github.com/chialecode/manga/issues?q=is%3Aissue+is%3Aopen+label%3Aneeds-user) |
| 文档治理 | 登记表有 `currentStage` 与 `retireAfter`，过期文档由检查拒绝；每周维护时按内容整理无用的文件，不论是否纳入 Git（A-56、A-138）；文档、代码、测试名不带以前阶段的标签，只区分已实现与待实现（A-57），由 `scripts/check-docs.mjs` 检查；本地功能参考索引（A-55） | [文档治理第 8 节](../governance/documentation-policy.md#stage-cleanup)、[开发流程 4.2](../dev-rules/development-workflow.md#local-reference) |
| Git、CI 与分支规则 | main 保护保持，必需检查 `repository-quality`；所有提交带 DCO 签名（A-43）；CI（Linux）跳过需要 Windows 媒体前置的用例，由本地 `verify` 与阶段入口覆盖；每周正式版构建检查工作流 `.github/workflows/release.yml`（`Release Build Check`）作为 `ci.yml` 规则的有意例外（A-126，已由 A-142 修订为只构建、签名、演练与 7 天制品留存而不自动发布，由 `scripts/check-workflows.mjs` 静态检查）；2026-11-24 起改为 issue 驱动的小 PR，Issues 对协作者开放，低风险 PR 由 Agent 在 CI 与独立审查通过后合并（A-138）；上一阶段的 PR #28 已于 2026-11-21 squash 合并为 `3e9a9af`，阶段分支已删除；上一阶段的 PR #21 已于 2026-11-14 squash 合并为 `92d1b0b`；上一阶段的 PR #11 已于 2026-11-12 squash 合并，之后的发布修复为 #12—#20；上一阶段的 PR #10 已于 2026-11-09 squash 合并；同日按 ACT-17 建了 `release` 环境（只允许 `main`，存两把签名私钥）并在 Actions 允许列表加了上传与下载 artifact 的两个官方 Action（GitHub 上“要求固定完整 SHA”的开关当时是关的，见 ACT-18；2026-11-24 核对远端已打开，与期望配置一致）；main 的历史改写为一个阶段一个提交（A-122），文档中的哈希已换成改写后的提交 | [Git 与 GitHub](../dev-rules/git-and-github.md) |
| 许可证与公开检查 | MIT；工作树/暂存检查接入统一入口；项目 [LICENSE](../../LICENSE)、汇总第三方声明 [THIRD-PARTY-NOTICES.txt](../../THIRD-PARTY-NOTICES.txt) 与随包 FFmpeg（LGPL，附许可文本与源码获取说明）、JASSUB、Silero VAD、GTCRN（MIT）、`rqbit`（Apache-2.0）的许可声明由打包脚本随安装包放入（`scripts/desktop-assets.ts`），仓内 `HaujetZhao/asr-hotword` TS 移植保留上游 MIT 版权与提交声明，分发决定为 Q-17 | [公开门禁](../dev-rules/quality-gates.md#11-公开内容检查) |
| GitBook、自动 AI reviewer | GitBook 仅准备配置；不启用自动 AI review | ADR-0002；[ACT-04](https://github.com/chialecode/manga/issues/48) |

## 验证基线

最近一次整套阶段门禁（DeepSeek 插件阶段 A 审查源码，指纹 `1468c2afba52b2f8a6e569d01afb9e1c516e8d7189ec65bcaeaa7a7ef24ed2ef`）在 Windows 开发机、Node 26.12.1、Electron 45.2.3 上通过（`2026-11-15`，详见[阶段报告第 10.3 节](https://github.com/chialecode/manga/blob/bd03185/docs/delivery/stage-report.md#a-review)），证据在 [`docs/evidence/gate/`](../evidence/gate/)（约 2.5 MiB ≤ 5 MiB）；同日合入用户试用反馈的 7 项修复后，最终源码（指纹 `8570c724047f3b7ddc30df5b862895e0707566db0f269795c519fd400c2842f5`）按[两级门禁](../dev-rules/quality-gates.md#gate-tiers)通过全量 `verify`、两轮 `quick-gate`（`deepseek,voice` 175 s 与 `--all-tests --phases window-walk,media` 276 s，共 93 项打包窗口观察）、真实 DeepSeek 密钥契约复核（9 个请求，4.68 s）与 `stage install-dev`（本机 `MANGA Dev` 静默更新到 `0.1.2-dev.202611151303`，详见[阶段报告第 11 节](https://github.com/chialecode/manga/blob/bd03185/docs/delivery/stage-report.md#user-feedback-fixes)）。该机器不是基准参考机。

| 检查 | 结果 |
| --- | --- |
| `node scripts/stage.mjs test`（整套门禁）与最终源码全量测试 | 整套门禁 passed（98 s）：Vitest 254 个文件 passed、8 个跳过，3098 passed、11 skipped；最终源码 `verify` / `quick-gate --all-tests` passed（95 s）：Vitest 260 个文件 passed、8 个跳过，3129 passed；本轮临时目录剩 0 个 |
| `node scripts/stage.mjs package`（整套门禁）与最终源码 `quick-gate --phases` | 整套门禁连续两次 passed（518、452 s，`passStreak: 2`），192 项窗口观察全部 passed；最终源码两轮 `quick-gate` 重新打包并验证受影响的 `deepseek,voice`（7 项观察，42 s）与 `window-walk,media`（86 项观察，含新增 `window-minimize-tray`，137 s），临时目录剩 0 个 |
| `node scripts/stage.mjs installer` | passed（447 s）：两个通道以测试身份（`MANGA Test` / `MANGA Dev Test`）安装、并存、覆盖、卸载，21 个扩展名 `HKCU`“打开方式”注册与默认值保护，`update-rollback` 启动失败回退演练，真实的 `electron-updater` 下载、Ed25519 校验与 NSIS 升级演练，真实安装与注册表快照前后一致 |
| `node scripts/stage.mjs bench` | passed（556 s）：全部门槛（含新增 `ttsFirstAudioP95Ms` 42 ms ≤ 300 ms、`readAloudGapP95Ms` 0 ms ≤ 150 ms）在目标内；最慢的三段是工作区 128.5 s、扫描与停靠栏 102.4 s、阅读器 74.4 s |
| `node scripts/stage.mjs report` | passed：self-check-passed，`engineeringReviewable: true`；`productAcceptance` 恒为 not-run；`docs/evidence/gate/` 约 2.5 MiB ≤ 5 MiB |
| `node scripts/stage.mjs install-dev` | passed（13.57 s）：在最终源码构建开发版按用户安装包后单独执行，运行中的 `MANGA Dev` 从 `0.1.2-dev.202611150931` 保存退出、静默更新并重新打开为 `0.1.2-dev.202611151303`（`releaseUntouched: true`） |
| 本地发布演练（`stage release`，`publish: false`） | 本特性分支门禁 `not-run`（早先在 `f9aea92` 干净工作树演练 passed 283 s，当时验证性发布的 `v0.1.1` Release 与标签后已清除，详见[归档的阶段报告第 12 节](https://github.com/chialecode/manga/blob/f9aea92/docs/delivery/stage-report.md#gate)） |
| `node scripts/verify.mjs` | passed（44 s）：类型检查、knip（零配置提示）、70 份文档与 1092 个本地链接检查、随包工具锁形态检查、发布检查、工作流静态安全检查、依赖边界与轻量/语音子进程闭包检查、烟测条件等待检查与全量 Vitest |

以下为最终源码门禁的性能结果（[`bench.json`](../evidence/gate/bench.json)，p95，单位 ms；规模 Profile 为 1 万条元数据、5 万个检索块、10 MiB TXT 与 30 MiB EPUB 尾部，每次冷启动）：

| 指标 | 结果 | 目标 |
| --- | --- | --- |
| 检索 / 上下文构建 / 已索引首屏（服务层） | 0.65 / 0.76 / 1.07 | ≤ 500 / 150 / 2000 |
| 笔记保存 / 进度保存 / 冷启动（服务层） | 1.62 / 2.48 / 70.5 | ≤ 1000 / 1000 / 5000 |
| 窗口：导航 → 页面 / 书架 → 正文可见 / 输入 → 保存回执 / 导入 → 可读 | 15 / 91 / 435 / 201 | ≤ 8000 / 2000 / 1000 / 5000 |
| 规模 Profile：启动 → 资源库可操作 / 页面切换反馈 | 582 / 17.6 | ≤ 5000 / 100 |
| 规模 Profile：10 MiB TXT 末尾 / 30 MiB EPUB 末尾 | 478.8 / 745.7 | ≤ 2000 |
| 规模 Profile：保存回执 / 后台解析期间页面切换 / 保存回执 | 579.9 / 18.2 / 615.8 | ≤ 1000 / 100 / 1000 |
| 5000 个文件的后台扫描期间：主进程事件循环延迟 p99 / 常用操作答复 | 42.9 / 40.4 | ≤ 100 / 100 |
| 创作：白板 500 张卡片打开 / 拖动 p95 / 缩放 p95 | 36.9 / 6.2 / 2.1 | ≤ 1500 / 50 / 50 |
| 创作：导图 1000 个节点折叠展开 | 42.9 | ≤ 100 |
| 创作：语义检索 1 万分段（vec0 / 无扩展的回退） | 21.1 / 66.3 | ≤ 300 |
| 粗剪 10 个片段导出：除媒体工具外的开销（最大值） | 21.7 | ≤ 2000 |
| BT 回环 200 MiB 下载：未校验的分片数 | 0 | ≤ 0 |
| 视频导入：50 个合成视频到整季列为一部作品（毫秒）/ 导入期间读遍数据包的次数 | 1700 / 0 | ≤ 10000 / 0 |
| 弹幕：一集 3000 条评论播放时晚到帧的占比（%，五次取最大） | 0 | ≤ 2 |
| 阅读器：设置盖在视频阅读器上时应用工作集的增量（MiB，三个窗口取最大） | 169.2 | ≤ 300 |
| 调用追踪：一次约 80 KiB 请求的记录开销 p95（ms） | 2.5 | ≤ 10 |
| 笔记文件：属于一个资源的 200 块笔记，改一块文字后排队写 Markdown 文件，占用主进程的时间 p95（ms） | 3.5 | ≤ 25 |
| 工作区：切换标签（目标已挂载）到内容可见 | 18.4 | ≤ 100 |
| 工作区：切换上下文到焦点标签可见（已挂载 / 重启后首次恢复） | 7.9 / 25.2 | ≤ 300 / 2000 |
| 工作区：四宫格（两路视频其一播放、漫画、项目的文稿页）播放时晚到帧的占比（%，五次取最大） | 0 | ≤ 2 |
| 工作区：四宫格相对单栏视频的应用工作集增量（MiB，三次取最大） | 58.3 | ≤ 600 |
| 工作区：打开 10 个阅读器标签并轮流切换后，挂载的阅读器数比可见栏数多几个 | 2 | ≤ 2 |
| 图标栏：点图标切换视图到侧栏列表画好（规模 Profile，每个视图四轮） | 22.8 | ≤ 100 |
| 搜索框：输入后名字结果出现（规模 Profile） | 2.7 | ≤ 200 |
| 设置：进入设置与离开设置回到工作区画好（两个方向都是样本） | 21.9 | ≤ 150 |
| 对话栏 5000 条消息：打开到最新一屏 / 输入到提交并布局 / 连续滚动晚到帧（%）/ 向上载入一页 | 61.5 / 5.9 / 0 / 24.6 | ≤ 300 / 50 / 2 / 150 |
| Agent 材料：截取 60 s 视频片段（无转码）/ 冻结 4 MB 图像 | 121.3 / 22.1 | ≤ 2000 / 200 |
| Agent 待审提议：500 个对象项目里提出删除提议（含引用查询与预览）/ 确认提议到对象与卡片更新 | 1.65 / 7.23 | ≤ 150 / 300 |
| 轻量打开：冷启动 1080p 视频首帧 / 冷启动 CBZ 首页 / 已运行轻量进程再开第二个视频首帧 | 415 / 254 / 267 | ≤ 2000 / 1500 / 800 |
| 应用内听写：本地极速模型热态下 4 s 语音松键到文字出现 / 1 万词条音近召回与替换 | 392.1 / 0.76 | ≤ 1500 / 30 |

记录项（不设门槛）：扫描吞吐 165—169 文件/秒（基准关闭节能降速后；交给 Windows 时同一台机器约 72）；v12 → v13 迁移（300 次运行、340 张图像去重为 201 份）14 ms，库 3.71 MB → 2.67 MB；v13 → v16 迁移（100 次运行、备份加建提议表、移除表/最远进度视图及词库与听写表）63.6 ms；从旧位置升级复制 501 MiB 应用数据 1.45 s；对话栏 1000 条与 5000 条时的应用内存 524 与 549 MiB；轻量进程打开单个 1080p 视频的工作集 536—588 MiB（首次冷打开 494 ms，完整应用冷启动打开同一视频首帧对照 895 ms、列表就绪 617 ms）；本地语音记录项（`records.voice`）：极速模型冷载入 795.7 ms（含子进程派生 835.0 ms）、常驻工作集 423.6 MiB / 峰值 453.1 MiB，240 条合成评测集上三个本地模型叠加音近纠错专名召回率分别为 `91.83%`（极速）、`92.48%`（Qwen3，叠加热词 A 组 `100%`）、`94.44%`（FunASR-Nano），C 组近音误改率全部 `0%`（[当前阶段报告第 8 节](https://github.com/chialecode/manga/blob/92d1b0b/docs/delivery/stage-report.md#eval)）；更新记录项（`records.update`，取自 `installer` 的真实演练）：完整下载 219.4 MB、按块图差分下载 465.5 KB（节省 99.79%），点“重启以更新”到新版本就绪 17.5 s，开发版保存、退出、安装、重开 16.1 s；`window-walk` 耗时 114 s、`dictation` 耗时 33 s、`light` 耗时 26 s、`voice` 耗时 18 s，单次 `stage package` 耗时 425—476 s（基准各段用时见 `records.sectionSeconds`，总计 531.5 s）。基准对机器状态敏感：开发机长时间运行或启动它的应用不在前台时，Windows 的节能降速会让所有指标慢 2.5—3.7 倍；现在 `stage bench` 为自己的进程与窗口关闭节流（[LOOP-13](#loop-13)），复跑时仍先确认机器空闲。结论留给参考机上的基准。

<a id="support-matrix"></a>
## 支持矩阵（动画）

在 Electron 44.9.3（Chromium 内核）真实窗口里，对合成样本逐个播放并核对帧号落点。“无硬件 HEVC”列是 `decidePlayback` 在渲染进程报告无硬件解码时的决定；开发机有硬件 HEVC，窗口里实际走原件。

| 样本 | 容器 / 视频 / 音频 / 字幕 | 无硬件 HEVC 的决定 | 有硬件 HEVC 的决定 | 窗口实测路径 |
| --- | --- | --- | --- | --- |
| `video-mkv-ass-fonts` | MKV / H.264 / AAC ×2 轨 / 内封 ASS + 附件字体 | 直接播放 | 直接播放 | 原件 / passed |
| `video-mp4-h264-aac` | MP4 / H.264 / AAC / — | 直接播放 | 直接播放 | 原件 / passed |
| `video-mkv-hevc-8bit` | MKV / HEVC 8 位 / AAC / — | 播放副本 | 直接播放 | 原件 / passed |
| `video-mkv-hevc-10bit` | MKV / HEVC Main10 / AAC / — | 播放副本 | 直接播放 | 原件 / passed |
| `video-ac3` | MKV / H.264 / AC3 / — | 播放副本（音频不支持） | 播放副本（音频不支持） | 播放副本 / passed |
| `video-vfr` | MP4 / H.264 可变帧率 / 无音频 / — | 直接播放 | 直接播放 | 原件 / passed |
| `video-nonzero-start` | MKV / H.264 / AAC / —（起始偏移 2.5 s） | 直接播放 | 直接播放 | 原件 / passed |

- 帧号落点：输入时间（或逐帧操作）跳转后，元素呈现帧的媒体时间与按帧时间戳索引算出的时间一致，且经呈现帧回调核实；VFR 与非零起点按时间戳处理。
- ASS 字幕（含内封附件字体）在 MKV 样本上用 JASSUB 绘制，样式字体缺失的中文 ASS 用随包的开源中文字体画出，不同的字是不同的字形；AC3 音轨需要播放副本，合成短样本的副本构建耗时 470 ms。
- 漫画：目录、CBZ、图片 PDF 三类样本在窗口里逐页翻页并重启恢复。
- 窗口实测耗时：漫画翻页 p50 27 / p95 32 ms；视频首帧 p50 184 / p95 636 ms（7 个样本）；帧号跳转落点 p50 29 / p95 31 ms（21 个样本）。
- 隐藏窗口不呈现帧，所以 media 阶段把窗口显示在屏幕上（不抢键盘焦点）；渲染进程崩溃会被记为该样本失败并重载继续，不会静默通过。

## 真实服务与真实库试验（聚合结果）

- **Bangumi 只读契约**（`MANGA_LIVE_BANGUMI=1`，≤ 10 个请求）：9 个请求 passed：搜索（动画、书籍）、条目详情、关联条目、剧集、角色（含声优）、人员（含职位）、封面图片；应答形状与 OpenAPI 类型一致。
- **ASR 契约**（`MANGA_LIVE_ASR=1`，≤ 10 个请求，只发合成语音）：3 个请求 passed：纯文本（相似度 1）、带时间戳（0.926）、带提示词与时间戳（1）。服务返回 1 个整块时间戳片段，所以“粗定位、待校准”是常态而非例外。
- **真实库只读试验**（仅开发者本机，环境变量开启，不进 CI，不复制文件、不记录名称与路径）：
  - 动画目录（36 个 MKV、4 个 `.7z`）：抽样探测 5 个均成功（中位约 35 ms）；格式一致为 Matroska + HEVC Main 10、1080p、AAC，均带内封字幕，其中 3 个带附件；36/36 个剧集文件名解析出集号；`.7z` 不支持。
  - 小说目录（36 个 EPUB、2 个 TXT、4 个 ZIP、1 个 `.rar`、4 个未完成下载文件）：EPUB 与 TXT 按小说规划；ZIP 以漫画方式扫描得到“无可读页面”的明确错误；`.rar` 与未完成下载文件不支持。
  - 漫画目录（1173 个 PDF、114 个 MOBI、129 个 EPUB、7 个图片目录、1 个 CBZ 等）：PDF 中位 57 MB、最大 462 MB；抽样 21 本全部可读，页数中位 182；扫描耗时中位 339 ms、p95 2.6 s、最大 6.2 s；页面句柄取图中位 1—4 ms。1173 个 PDF 中有 72 个只设置了所有者密码，现在可以打开。`.rar`、`.7z`、`.exe` 不支持。
  - 导入性能（动画目录，打包版隔离资料，只读）：67 个文件的资源库路径扫描 33.7 s 完成，第一部作品在 2.6 s 出现在书架，探测 67 次（每个文件 1 次）、读数据包 0 次，封面抽取 3 次；总读盘量约 0.95 GiB（约 14 MiB/文件，主要是抽样指纹与封面）。此前每导入一个文件都立即整读一遍数据包建帧时间表，在 USB 外置盘上冷读一个 649 MiB 的文件要约 16 s。
  - 打包版播放与截图（上一阶段的最终源码，动画目录，3 个文件夹、每个 4 集共 12 集，只读，不记录名称与路径）：首帧 77—242 ms（中位约 100 ms），4 秒解码 95 帧，丢帧 0，没有出现“没有画面”状态；字幕轨 24 条（SRT 8 条走文本字幕层、就绪 3—10 ms，ASS 16 条走 JASSUB、就绪 106—230 ms）；每集用播放器的按钮截两张图共 24 张：253—288 ms 出现记录，全部 1920×1080、与解码尺寸一致、没有缺失，截图那一刻有台词的 13 张记录都写了已合成字幕，其余 11 张取在台词之间的空档；把所选字幕轨取出来 157—439 ms（文件刚被读过之后）；此前文件没被读过时单独量到 12.6—19.9 s（10 次，[LOOP-14](#loop-14)）。
  - 打包版播放器（此前的试验，动画目录，4 个文件夹、每个 4 集共 16 集，只读，不记录名称与路径）：首帧 73—264 ms；4 秒解码 95—96 帧，丢帧 0，没有出现“没有画面”状态；ASS 轨走 JASSUB、默认字体为随包字体，选定轨到渲染器就绪 160—698 ms（一个内嵌 SRT 冷启动用了 14 s）；样式要求而本机和文件都没有的字体每集 1—8 个，中文显示为字形而不是方块。
- Silero VAD 在 30 分钟合成样本上约为实时的 94 倍；合成时间线的映射误差 0 ms。
- Agent 的有限真实短测（合成内容）：LLM（流式、工具参数）、ASR、Embedding（经应用连接探针取得真实向量）三用途 passed；Responses 真实端点未测。测试配置在被忽略的本地环境文件里，不是产品默认。
- **真实模型契约**（`MANGA_LIVE_MODEL_CONTRACT=1`，2026-10-09，全部合成内容）：走产品自己的路径，最后一次运行全部通过：连接测试测出流式、工具与图像输入；文本模型直接看图读出合成漫画页上的数字；勾选的书里用工具查到人名；整理录音；按语义搜索排第一的正确（4096 维）；把窗口调小后压缩早先对话，回答保住摘要里的事实；测试 Profile 里没有密钥。先后配置的三个模型暴露了四个产品缺陷，已修复并补用例（[阶段报告 19.3](https://github.com/chialecode/manga/blob/b72b508/docs/delivery/stage-report.md#live-contracts)）。单独的视觉连接没有真实配置，not-run。 2026-10-15 按用户授权在上一阶段的最终源码上复测，全部通过：文本 7、看图 2、Embedding 3 个请求。
- **弹弹play 开放接口契约**（`MANGA_LIVE_DANDANPLAY=1`，2026-10-09）：AppId 审核通过后 5 个请求 passed：搜索到 2 部作品；Bangumi 条目映射到同一作品（58 集）；一集弹幕 7310 条全部能解析；编造的文件描述不命中。ACT-10 的 10 个请求用了 8 个。 2026-10-15 按用户另行授权复测，5 个请求全部通过，不计入 ACT-10 的 10 个。
- **真实 Profile 迁移**（ACT-05 第（2）项，2026-10-15 授权，只记聚合）：复核开始时真实 Profile 已是 v11，迁移由 2026-10-12 启动的一个中间构建完成。用最终源码在副本上从 v10 备份重放，完整性与外键检查通过；用户内容文件的位置与真实的 v11 一致，内容逐字节相同；第二次启动不再移动任何文件。4 条截图记录中有 3 条的文件在迁移之前就已不在磁盘上；这个 Profile 没有笔记，笔记文件的写出没有在真实数据上走过（[阶段报告 21.6](https://github.com/chialecode/manga/blob/b72b508/docs/delivery/stage-report.md#a-recheck-3)）。

<a id="reader-engines"></a>
## 依赖与选型

- **A-35**：整个项目尝试采用最新稳定依赖；每次实施重新查询 npm/GitHub Releases，精确版本进入 manifest 与锁文件，不用浮动 `latest`，不默认选 beta/rc；pnpm 的最小发行龄策略不绕过，版本太新时回退，不接受自动写入的豁免。不兼容时记录尝试版本、失败命令、上游限制、保留版本和复查条件，版本表与例外在 [ADR-0007](../decisions/0007-technology-stack.md)。
- **笔记文件**：笔记写成 Markdown 用 `mdast-util-to-markdown` 2.1.2（MIT，固定精确版本；新发行的 2.1.3、2.2.0 暂不跟进，查询日期 2026-10-10，见[阶段报告 20.9](https://github.com/chialecode/manga/blob/b72b508/docs/delivery/stage-report.md#rework-3)）；自绘窗口按钮不加依赖，用 Electron 已有的窗口接口。
- **阅读与播放**：PDF.js 已采用；播放用 Chromium 原生 `video` 加 FFmpeg 8.1 LGPL 与 JASSUB；漫画用 yauzl 与 sharp。EPUB/MOBI 目前用仓内适配器，生产引擎未定（[Q-14](https://github.com/chialecode/manga/issues/48)）：候选是 epub.js、Readium Web、foliate-js（MOBI/KF8 的候选 foliate-js 接口不稳定）；2026-09-25 的官方维护查询只证明样本级活跃，不构成适配结论。
- **阅读引擎可替换的最小合同**：格式能力负责打开、页、文本、位置与资源读取，阅读界面消费能力，资源库持有永久身份；换引擎不静默创建修订，旧锚点映射失败时显示“待修复”；停用时释放任务、worker 与 object URL，并拒绝旧代次的结果。
- **bot 路线（LOOP-03，外部启用在 ACT-04）**：Dependabot 原生 npm/Actions 已生效（A-132：7 天冷却期，版本更新 PR 每周维护时按风险分级处理，告警与自动安全修复 PR 已打开，Dependabot 不自动合并）；PR 设计依据与模板检查；复核既有 DCO App；可选的建议性 AI review（先手动试跑，不向 fork 暴露 secrets）；发布前评估 CodeQL/依赖审查与签名。优先复用 GitHub 原生能力，不启用 stale、欢迎或自动标签。

<a id="defaults"></a>
## 实现中采用的默认

这些是 Agent 按推荐值实现的可逆默认，用户想改就说（需要用户拍板的另在[`needs-user` issue](https://github.com/chialecode/manga/issues?q=is%3Aissue+is%3Aopen+label%3Aneeds-user)）：

- 应用默认打开“总览”；漫画默认阅读方向从右到左（设置可改）；“移出资源库”没有提供，扫描到的不可用文件只标记，不删除；文件的记录（笔记、书签、录音、对话）一律保留，作品里有用户写的内容（词典、术语、改过的字段、笔记、对话）时，作品在文件都不在后也保留，同指纹文件回来后自动重新关联（A-67）。
- 录音：F9 按住录音、F8 切换录音（只在应用内有效，不注册全局热键）；录音与听写期间默认不处理视频播放音量（`duckPlayback: "none"`，A-141，可在“设置 › 语音转录 › 声音”改为降低至 30% `DUCK_FACTOR = 0.3` 或暂停）；默认保留音频；边界余量 300 ms。
- 视频：换到非默认音轨而画面可播时走重封装（不重新编码，原文件不动，副本在缓存可删）；“改用播放副本”开关在播放器状态区；自动下一集默认关，播放器底栏没有常驻“下一集”按钮，仅在播放结束卡片有下一集时提供点击切换的“下一集”（不倒计时、不自动播放，最后一集不显示，A-150）；短按方向键跳 5 秒，按住 → 超过 300 ms 按临时倍速（默认 2 倍）播放，按住 ← 连续快退（每秒约退 4 秒），鼠标右键只是菜单（A-71）。ASS 字幕的默认字体是随包的开源中文字体（Noto Sans CJK 简体中文子集，不含韩文），本机字体只在随包字体不可用时补位；字幕轨选定后画一次当前帧，暂停的画面也能立即看到字幕。
- Agent：`spoilerGuard` 默认关闭，开启后字幕窗口不超过已看进度的前沿；字幕窗口不超过当前位置，界面不再提供放宽（A-146；协议仍接受 `subtitleAheadMs`）；在线元数据搜索需要模块启用且任务授权包含该命令，默认关闭；视觉/OCR 路由未配置或模型不支持图像时请求返回缺少能力，不声称已理解。
- 笔记只能在打开的资源和作品主页里写，其他页面只能问 Agent；TXT 和 PDF 以文件名（扫描时为文件夹/文件名）作为书名，EPUB 与 MOBI 用书内书名。
- 后退与前进是每个标签自己的页面历史（`Alt+←/→` 与鼠标侧键，标题栏没有按钮），只记停留过片刻的页面，匆匆经过的页面不进历史；关闭标签只是关闭视图，资源会话、进度与对话保留，再次打开同一资源回到同一会话和位置；侧栏与对话栏的宽度、显隐是一份外壳偏好（不分上下文），窄窗时先把对话栏、再把侧栏收成浮层。
- 工作区（Q-33 与 A-129 的默认）：同一个上下文里同一目标只开一个标签（资源库标签可以开多个）；在项目里打开的资源、写的笔记、录的音、截的图自动加入项目材料，用户移除后在这个项目里不再自动加入，“最近”里的不加入任何项目；“最近打开”排序按最近一次访问时间（`progress_latest`），资源库卡片、“按进度”排序、作品主页与防剧透、Agent 的已看范围、字幕窗口均取所有上下文里最远的位置（`progress_furthest`）并注明来自哪个上下文；看不到的阅读器只留最近用过的 2 个载入。
- 资源库入口：关联到同一个 Bangumi 条目、同一媒介的作品合成一个入口，只合并显示、不合并数据，取消关联就拆开；入口里每个作品是一个版本，默认用上次的版本，切换时同一集内按比例对齐位置；同一个作品里同一集的两个文件仍是两个资源，不拆成版本（Q-25）。下载目录在第一次用到时登记为资源库路径（A-69）。
- 漫画滚轮：单页与双页一次手势翻一页，放大到能滚动时先滚页面、到边缘再翻页，Ctrl 加滚轮以指针为中心缩放（25%—400%），条漫模式滚轮正常滚动（Q-24）。
- 带底栏的页面里，悬浮胶囊停在右上角、标题栏之下，窄窗下阅读器顶部的标题裁切而不是重叠；60 秒内连续的视图设置变更在日志里合并成一行；日志保留 180 天或 5 万条。
- 漫画路径对只设置所有者密码的 PDF 不再预先拒绝，需要打开密码的仍以 `UNSUPPORTED_FORMAT` 拒绝；加密的压缩包、EPUB 与 MOBI 照旧拒绝。
- 带图片的 Agent 任务把图片字节（最多 4 张，每张 ≤ 1.5 MB，每任务 ≤ 4 MB）冻结在运行快照里，保证重试与继续发送同一画面；列表不读取，资料包不含运行记录，完整备份包含（[LOOP-05](#loop-05)）。
- 快捷任务是设置里可配置的提示词模板，默认仅内置一项“介绍一下这个作品”（适用作品主页、小说、漫画、动漫页面）；占位符为作品、作者、当前位置、选区、字幕窗口、用户输入，未知占位符保存时拒绝，缺内容时渲染为空并在消息里说明；运行中只挡会发送的快捷任务，附图照常可用但不进入正在运行的任务。
- 作品/资源的“媒介类型”属于资源，导入时系统给出建议、用户可改，改类型不新建修订、不搬迁锚点。
- 创作：项目会话只在项目的材料范围内读写资料；白板与导图的撤销历史属于 Profile，不进项目包；嵌入默认“跟随原对象”，快照需要主动选；笔记保存时不拒绝形成循环的嵌入（不丢用户已输入的内容），读取时判为“循环”并只提供移除；文稿版本超过 100 条时先清掉没有标签的最旧版本。
- 材料搜寻：只取用户给的那一个网址，不爬取链接、不执行页面脚本、不带 cookie；响应最多 2 MiB、15 秒、5 跳；不内置网页搜索引擎。
- 语义检索：默认关闭；默认切法 `paragraph-600`；只用用户配置的 Embedding 连接，不回退到别的连接；不同模型的向量永不比较。
- 粗剪：起点退到请求处或之前最近的关键帧，终点进到请求处或之后第一帧，实际区间永远包含请求区间；成片的容器取第一个片段的容器；核对不符时什么都不留下；视频模块关闭不影响序列的编辑与导出。
- 插件与下载：只收签名可信的包；权限逐项确认，升级带来的新权限重新确认；升级后的新版本无法启动时自动退回上一版本；卸载默认保留插件的数据；下载完成即停止做种，做种默认上传比例 1.0；引擎默认加入公共 DHT，本地发现、UPnP、NAT-PMP、WebRTC、web seed、uTP 关闭；每个任务的最严限速应用于整个引擎；磁力链接不在任何视图、通知与日志里出现。
- 安装与自动更新（[Q-38](https://github.com/chialecode/manga/issues/39) 的推荐默认）：每次合并进 `main` 后由 Agent 执行 `stage install-dev`（A-138），自动更新本机已装开发版，用户不用自己装（2026-11-13 用户要求、11-14 纠正；`stage package` 与 `stage gate` 不再自动更新；`MANGA_DEV_AUTO_INSTALL=0` 关闭），装完总以 `--background` 在托盘打开、不论原来是否开着（A-135，2026-11-16），30 秒内未退出则放弃、不强杀；正式版默认开启自动检查（启动 10 分钟后与每 6 小时）与后台自动下载，只提示“新版本已就绪 · 重启以更新”，不主动重启，未点提示直接退出应用时自动安装，更新后第一次启动显示一次“已更新到 0.1.x”；第一个正式版号为 `0.1.1`；每周一北京时间 08:00（UTC 00:00）在 `main` 上无条件执行正式版构建检查、双私钥签名、升级演练与 7 天制品留存，不自动发布 GitHub Release（A-142）；应用图标为深灰底 `#3C4043` 白色 “M”，开发版另加右下角琥珀色 “DEV” 角标、两版只差角标（2026-11-14 用户要求）。
- 轻量打开、失败退路与悬浮框（[Q-39](https://github.com/chialecode/manga/issues/38) 的推荐默认）：按用户 `HKCU` 为 21 个视频、CBZ、图片扩展名注册“打开方式”与“默认应用”候选（`.zip` 与文件夹不进系统“打开方式”，支持拖入与菜单打开），绝不改写既有默认程序；轻量播放副本缓存上限 2 GiB LRU，位置按路径+大小+修改时间的 `SHA-256` 记住最多 500 条（视频距结尾 5 秒内或 98% 以上清零），窗口默认 `960×600`；正式版更新后连续两次启动未完成才在第三次启动弹窗询问是否回到上一版（绝不自动回退，回退后自动跳过故障版本）；录音悬浮框固定 `116×36`、只记 `x, y` 坐标、麦克风图标颜色深浅反映音量、框内不显示设备名。
- 应用内听写与本地识别（[Q-40](https://github.com/chialecode/manga/issues/37) 的推荐默认）：听写只作用于 MANGA 内六处输入区（不写进外部应用，[LOOP-36](#loop-36)）；默认物理右 `Alt` 按住 `≥ 250 ms` 说话、`350 ms` 内双击免提锁定、`Esc` 取消（可在“设置 › 键盘快捷键”修改，录音笔记 `F8`/`F9` 不变）；对话栏麦克风在 `agent` 模式下填字不自动发送、`note` 模式下保持录音笔记；默认先插入原文再原地替换为“轻度”润色结果（四道防线，`5 s` 超时保留原文，插入后 `10 s` 内可一键恢复原文并支持分步 `Ctrl+Z`）；装有本地模型时优先用本地离线推理（默认推荐 `qwen3-asr-0.6B-int8`，另提供极速 `sense-voice-funasr-nano-int8` 与 `funasr-nano-int8`，从 GitHub Releases 按固定 SHA-256 下载或本地导入，在独立 `utilityProcess` 里纯 CPU 运行、闲置 10 分钟卸载）；采集默认开启回声消除与自动增益、关闭浏览器自带降噪（五档评测已确认，见[当前阶段报告第 8.2 节](https://github.com/chialecode/manga/blob/92d1b0b/docs/delivery/stage-report.md#eval)），“消除其他应用外放的声音”与“环境降噪（GTCRN `0.75` 回混）”默认关闭；去除静默两侧留 `300 ms`、超 `1 s` 停顿压至 `400 ms`；Bangumi 角色与人物别名每作品最多 60 个请求串行补全并缓存；相似度 `≥ 0.9` 直接确定性替换；文本记录本机存 30 天、音频默认不保留（可开启 24 小时重转写）、出字后 `60 s` 内改词生成建议词、结果默认统一为简体且保护个人词典正名区间。

## 已处理的审查发现（回归守护）

A 的集中审查与复核发现的缺陷都已修复，并有去掉修复即失败的用例，下表只列需要长期记住的几条：

| 现象 | 根因与修复 | 守护 |
| --- | --- | --- |
| 打包版访问 Bangumi 遇到任何重定向都报断网 | Electron 44 的 `net.fetch` 对 `redirect: "manual"` 直接抛错；改走 `net.request` 的 `redirect` 事件，白名单内逐跳检查，白名单外与私网地址拒绝 | `tests/metadata/bangumi-client.test.ts` |
| 跨主机重定向时令牌随之发出 | 只有 `url.origin` 等于 API 源时才附加令牌 | 同上 |
| 句柄表满时正在播放的句柄被淘汰 | 解析时刷新，改为最近最少使用淘汰 | `tests/media/serve.test.ts` |
| 干净检出重算的证据指纹不一致 | 工作区 CRLF 与仓库 LF；指纹按仓库保存的字节计算 | `scripts/stage-report.test.mjs` |
| 播放器偶尔永远不进入“可播放” | 换源重置在 `useEffect` 中晚于元素的 `loadedmetadata`；改为 `useLayoutEffect` | `tests/reading/video-player.test.tsx` |
| PDF 选区偶发丢失（打包烟测） | 滚动条出现改变所量宽度，重绘替换了刚选中的文本层；改为预留滚动条位置、打开宽度立即绘制并对之后的宽度变化去抖 | `tests/reading` 的页面生命周期用例；打包烟测记录绘制代次 |
| 漫画缩放后页面消失、导航回不到书架 | 舞台量自己的内容形成反馈；页面 = 适配基准 × 缩放，基准只由舞台决定；导航始终先到书架 | 漫画几何不变量用例与窗口观察 |
| 5000 个文件首次扫描让主进程循环被占住约 38 秒 | 缺两个索引（比对成了 O(n²)），任务队列不让出事件循环；加索引并在任务之间让出 | 扫描基准与 `EXPLAIN QUERY PLAN` 用例 |
| 打包版里语义检索的 `vec0` 扩展加载失败 | 主进程是 Vite 打出的 CJS，`import.meta.url` 为 undefined，`createRequire` 取到空值；改为在 CJS 里用 `__filename` | `creative-semantic-extension` 窗口观察（实际加载并做一次最近邻查询） |
| Agent 用授权内的资源加另一个资源的修订读到授权外的弹幕评论 | 授权按资源判断、评论按修订取；`danmaku.around` 先核对修订属于该资源，否则 `SCOPE_DENIED` | `tests/danmaku/danmaku-module.test.ts`（AT-94） |
| 选集与音轨菜单从没在真实窗口里被命中测试 | 窗口阶段的视频只有一个文件、一条音轨，检查对缺席的菜单静默跳过；媒体阶段改用多集与双音轨样本，在窗口与屏幕全屏下逐项命中测试并选另一项 | 媒体阶段 `menus:episodes-audio`，`package.mjs` 要求必跑必过 |
| CI（Linux）缺 Windows 媒体前置而失败 | CI 以 `MANGA_MEDIA_PREREQUISITES=absent` 声明前置缺席，只有这时相关用例记为跳过，其他环境缺前置仍然失败 | `tests/helpers/prerequisites.ts` |
| v12 迁移把 v11 删除过的项目留下的项目会话挂回不存在的项目，界面上找不到 | v11 删除项目只清空 `project_id`，迁移按 `target_id` 补回；项目已不存在的项目会话改为“最近”里的普通对话，与 v12 删除项目的处理相同 | `tests/library/schema-v12-migration.test.ts`（已删除项目的会话） |
| 侧栏不随阅读器自动加入材料、写笔记、在对象标签里改名等“背后”的变化刷新 | 列表只在对话、项目与书架变化时重新读取；`lib/lists-changed.ts` 在改变列表的命令成功后通知窗口（0.25 秒内合并），侧栏与对象管理标签据此重新读取；新增改变列表的命令要加进它的清单 | `tests/shell/sidebar-ui.test.tsx`（背后加入的一项不点就出现，连续变化只问一次） |
| Agent 能带上对它隐藏的参数（`project.addMaterial` 的 `origin`） | 对模型隐藏不等于命令层拒绝；隐藏的参数在 Agent 规则里一律以 `FORBIDDEN`（`agent-option`）拒绝 | `tests/agent/creative-tools.test.ts` |
| 轻量打开的位置文件里有明文的页面名（图片文件名、压缩包条目名） | 漫画页的 id 就是文件名；只存 id 的 SHA-256，按摘要找回，读到旧格式时改写 | `tests/light/light-open.test.ts`；`light-writes-only-its-folder` 要求键与页面都是摘要、不含任何样本名字 |
| 基准提速时改了样本数与样本间等待，几项指标随之系统性变小 | 提速只去掉重复准备与可合并的窗口启动；样本数、采样时长与样本间等待保持原值，改动前后对比相关指标 | 计划与报告的 G1 口径；`bench.json` 与上一阶段的同名指标对比 |

<a id="manual-history"></a>
## 人工检查历史

passed 一律只限定当时的版本与用户实际执行的步骤，不继承到之后的实现。

| 时间 | 版本 | 结果 |
| --- | --- | --- |
| 2026-09-19 | 旧原型（textarea 编辑） | 中文输入法、美式键盘、100%/125%/150% 缩放 passed；外接麦克风加外放的录音、保存与回放基础可用；回放进度间歇异常 failed（WebM 缺有限时长、列表重建替换播放器、Blob URL 未释放），已修复并以独立包实测；原生三点菜单不稳定，改为独立的“导出录音”入口；耳机对照、外放误收录、权限拒绝、设备断开等 not-run |
| 2026-09-20 | React 输入界面 | 中文输入法、键盘、缩放无误（用户报告，未提供包哈希或逐档步骤） |
| 2026-09-21 | Agent 与基础配置 | 本轮人工审查通过，反馈只覆盖当时交付的界面与行为 |
| 2026-10-03 | `be1d2fd` | 新编辑器的输入法组合、宽窄窗与缩放、标题栏拖动与键盘切换模式、备份与资料包导入（原 H-02—H-05）均由用户报告通过；PDF 行首与行尾拖选 failed，已修复，复核 not-run（[H-01 复核](https://github.com/chialecode/manga/issues/56)）。同时反馈：标题栏按钮没有跟随主题、页面像测试界面、PDF 撇号显示仍有问题（[LOOP-04](#loop-04)） |
| 2026-10-06 | `e09802f` | 用户整体试用，不是逐步执行的检查：漫画缩放后页面消失、打开资源后导航回不到书架、资料页空字段不可填、导入卡顿且无进度、播放器配色、标题栏与左栏的杂项，以及一批新要求（导入移到设置并后台扫描、右栏聊天窗口、调试面板、对话页无右栏、作品主页、手动匹配、设置独立界面、快捷任务）。全部已实现，窗口观察与自动化 passed；正式人工检查（H-06—H-15）not-run |

PDF 行边缘选区的两个根因（已修）：（1）Chromium 在绝对定位文本层的空白处原生拖选会跳到任意位置，端点落在容器、`<br>` 或空白处时旧实现回退为整段引文匹配而判为重复句；改用官方 `TextLayerBuilder`，端点换算为行首与行尾，普通单击拖选由产品按最近行边缘计算。（2）合成 PDF 样本给组合标记 1000 单位前进宽度且无组合定位。

## 原型 POC 的当前去向

passed 仅指注明的原型子集；原型工程已不在工作树里，表中“现在”列是它们今天由什么守护。

| 编号 | 已测范围及状态 | 现在 |
| --- | --- | --- |
| POC-01 | passed：文本解析、码点定位（UTF-8 BOM、中日文/emoji/ZWJ）、旧修订、局部 DOM 选区；重复句进入 `needs_review`，拒绝路径穿越与超大条目；非 UTF-8 实档与复杂 CFI 未测 | 由 `tests/reading`、`tests/notes` 守护；PDF.js 已采用，正式验收 not-run |
| POC-02 | passed：软件时间线映射、原件保留、回放；设备与硬件定位 not-run | 已由录音与位置映射的产品测试替代；设备项见 `needs-user` issue [H-11](https://github.com/chialecode/manga/issues/56) |
| POC-03 | passed：格式探测、H.264 实际播放、有限切/拼接；HEVC 解码 rejected 已记录 | 按“容器 × 编码 × 音频 × 字幕 × 播放路径”重测，见上文支持矩阵；切/拼接由粗剪的无转码导出测试守护 |
| POC-04 | passed：命令/代次/提交屏障、worker 重新启用 | `tests/runtime`；第三方沙箱见 Q-06 |
| POC-05 | passed：旧 textarea 编辑基础 | 新编辑器已重建；真实输入法由用户报告通过，不继承 |
| POC-06 | passed：单写入、CJK 检索、崩溃边界、备份往返 | 生产存储为 better-sqlite3 + Drizzle，`tests/library`、`tests/package`；不迁移真实 Profile |
| POC-07 | passed：候选 kernel 的已测契约（自研 kernel 通过硬门槛，不释放资源的 naive 实现被淘汰） | ADR-0005 已 accepted；`tests/runtime`；第三方执行隔离见 Q-06 |
| POC-08 | passed：假提供者关联/替换、资料包校验与往返 | 已由 Bangumi 与多来源元数据产品测试替代；资料包导入导出由 `tests/library` 守护 |
| POC-09 | passed：受控 HTTP 获取、恢复、不覆盖与两个真实卷双向验证；未验证 BT | 已由获取的产品测试替代：`tests/acquisition`（发布不覆盖、崩溃后重复执行、真实跨卷、暂停与恢复）与 BT 回环下载；原型工程已删除，BT 的结果只来自 BT 的测试，不由 HTTP 结果推定 |

## 验收记录方式

AT-01 以来的验收用例不按一次技术报告或一次总体人工反馈全量改为 passed；已测范围以各报告具体子场景和用户确认范围为准。POC passed 只指注明的原型子集。设备项只影响依赖它的录音与播放验收，不能把待开发缺口转交用户测试。

状态统一使用 not-run、running、passed、failed、blocked；blocked 必须注明阻塞与负责人，passed 必须限定实际版本和范围。变更使旧证据失效时保留历史，把当前受影响范围改为待验证。阶段报告脚本（`node scripts/stage.mjs report`）只核对证据完整且指纹匹配，`productAcceptance` 固定为 not-run，不计算阶段验收。

<a id="followup-loops"></a>
## 原 LOOP 条目的去向

Agent 侧的后续项改为 GitHub Issues（A-138）：仍未关闭的 LOOP 各迁成一个 issue（标题写问题，原编号写在正文）；已处理的只留结论，原来的影响、替代路径与复测记录见[归档的状态页](https://github.com/chialecode/manga/blob/bd03185/docs/delivery/status.md#followup-loops)。新发现的非阻塞缺陷直接建 issue，不再新增 LOOP 编号。

| 原编号 | 当时的状态 | 去向 |
| --- | --- | --- |
| <a id="loop-03"></a>LOOP-03 | 可后移 | [#48](https://github.com/chialecode/manga/issues/48) |
| <a id="loop-04"></a>LOOP-04 | 待用户复查 | [#56](https://github.com/chialecode/manga/issues/56) |
| <a id="loop-05"></a>LOOP-05 | 已处理（AT-144，schema v13） | 已处理，不再跟踪 |
| <a id="loop-07"></a>LOOP-07 | 已处理（AT-143） | 已处理，不再跟踪 |
| <a id="loop-08"></a>LOOP-08 | 已定位（上游缺陷，已缓解） | [#65](https://github.com/chialecode/manga/issues/65) |
| <a id="loop-09"></a>LOOP-09 | 已处理（AT-151—AT-156，A-120、A-121，schema v14） | 已处理，不再跟踪 |
| <a id="loop-10"></a>LOOP-10 | 已登记 | [#66](https://github.com/chialecode/manga/issues/66) |
| <a id="loop-11"></a>LOOP-11 | 已登记 | [#67](https://github.com/chialecode/manga/issues/67) |
| <a id="loop-12"></a>LOOP-12 | 已登记 | [#68](https://github.com/chialecode/manga/issues/68) |
| <a id="loop-13"></a>LOOP-13 | 已处理 | 已处理，不再跟踪 |
| <a id="loop-14"></a>LOOP-14 | 已登记 | [#69](https://github.com/chialecode/manga/issues/69) |
| <a id="loop-15"></a>LOOP-15 | 已登记 | [#70](https://github.com/chialecode/manga/issues/70) |
| <a id="loop-16"></a>LOOP-16 | 已登记 | [#71](https://github.com/chialecode/manga/issues/71) |
| <a id="loop-17"></a>LOOP-17 | PDF 与视频已处理（AT-145、AT-146）；音频与 PDF 按页截取仍登记 | [#72](https://github.com/chialecode/manga/issues/72) |
| <a id="loop-18"></a>LOOP-18 | 已登记 | [#73](https://github.com/chialecode/manga/issues/73) |
| <a id="loop-19"></a>LOOP-19 | 已处理（保留未解的部分） | [#74](https://github.com/chialecode/manga/issues/74) |
| <a id="loop-20"></a>LOOP-20 | 已处理（AT-129） | 已处理，不再跟踪 |
| <a id="loop-21"></a>LOOP-21 | 已登记（检查已收紧） | [#75](https://github.com/chialecode/manga/issues/75) |
| <a id="loop-22"></a>LOOP-22 | 已处理 | 已处理，不再跟踪 |
| <a id="loop-23"></a>LOOP-23 | 已处理（关闭窗口与退出前主进程请页面立即保存、等回执，最多 1.5 s；AT-128、`quit-saves-layout`、真的关窗再启动的 `close-saves-layout`） | 已处理，不再跟踪 |
| <a id="loop-24"></a>LOOP-24 | 已处理（AT-128、AT-147、`tab-reopen-place`、`workspace-last-tab-empty`、`library-tab-single`） | 已处理，不再跟踪 |
| <a id="loop-25"></a>LOOP-25 | 已处理（测试夹具统一带清理，阶段入口在 Vitest 前后数目录，多出来算失败） | 已处理，不再跟踪 |
| <a id="loop-26"></a>LOOP-26 | 已处理 | 已处理，不再跟踪 |
| <a id="loop-27"></a>LOOP-27 | 已处理 | 已处理，不再跟踪 |
| <a id="loop-28"></a>LOOP-28 | 已处理 | 已处理，不再跟踪 |
| <a id="loop-29"></a>LOOP-29 | 已处理 | 已处理，不再跟踪 |
| <a id="loop-30"></a>LOOP-30 | 已登记 | [#76](https://github.com/chialecode/manga/issues/76) |
| <a id="loop-31"></a>LOOP-31 | 已登记 | [#77](https://github.com/chialecode/manga/issues/77) |
| <a id="loop-32"></a>LOOP-32 | 已处理（AT-165） | 已处理，不再跟踪 |
| <a id="loop-33"></a>LOOP-33 | 已处理（AT-171） | 已处理，不再跟踪 |
| <a id="loop-34"></a>LOOP-34 | 已处理（AT-171） | 已处理，不再跟踪 |
| <a id="loop-35"></a>LOOP-35 | 已登记 | [#78](https://github.com/chialecode/manga/issues/78) |
| <a id="loop-36"></a>LOOP-36 | 已登记 | [#79](https://github.com/chialecode/manga/issues/79) |
| <a id="loop-37"></a>LOOP-37 | 已登记 | [#80](https://github.com/chialecode/manga/issues/80) |
| <a id="loop-38"></a>LOOP-38 | 已登记 | [#81](https://github.com/chialecode/manga/issues/81) |
| <a id="loop-39"></a>LOOP-39 | 已登记 | [#82](https://github.com/chialecode/manga/issues/82) |
| <a id="loop-40"></a>LOOP-40 | 已登记 | [#83](https://github.com/chialecode/manga/issues/83) |
| <a id="loop-41"></a>LOOP-41 | 已登记 | [#84](https://github.com/chialecode/manga/issues/84) |
| <a id="loop-42"></a>LOOP-42 | 已登记 | [#85](https://github.com/chialecode/manga/issues/85) |
| <a id="loop-43"></a>LOOP-43 | 已登记 | [#86](https://github.com/chialecode/manga/issues/86) |
| <a id="loop-44"></a>LOOP-44 | 已登记 | [#87](https://github.com/chialecode/manga/issues/87) |
| <a id="loop-45"></a>LOOP-45 | 已处理（聊天回答渲染升级与中文错误分类） | [#88](https://github.com/chialecode/manga/issues/88) |
| <a id="loop-46"></a>LOOP-46 | 已登记 | [#89](https://github.com/chialecode/manga/issues/89) |
| <a id="loop-47"></a>LOOP-47 | 已处理（PI 运行时经 `usesDeepSeekExtendedStream` 实现 DeepSeek 完整对等） | [#90](https://github.com/chialecode/manga/issues/90) |
| <a id="loop-48"></a>LOOP-48 | 已处理（仅在用户主动向上滚动时取消流式贴底） | [#91](https://github.com/chialecode/manga/issues/91) |
| <a id="loop-49"></a>LOOP-49 | 已处理（`providers.capabilities` 综合核验账户与插件可用性） | [#92](https://github.com/chialecode/manga/issues/92) |

已关闭：界面按参考图重做、页面/组件/数据 hooks 分离（最终视觉仍由 Q-08 评审）；Electron 44.9.3 等升级后完整回归与打包烟测通过，保留旧版的例外及复查条件见 [ADR-0007](../decisions/0007-technology-stack.md)（单一工作区那一阶段复试了 jsdom、lucide-react、pdfjs-dist、jassub 与 CodeMirror，linkedom 回退）；打包烟测里 PDF 选区的偶发失败：PDF 页只在打开宽度绘制一次、之后的宽度变化去抖，formats 阶段在 20 个线程满载下连续 10 次通过，完整 `package` 再次通过，烟测记录单次绘制且选中节点仍在文档中。
