# 实现现状

核对日期：2026-12-25。用例定义与需求追踪矩阵仅在[交付计划](roadmap-and-acceptance.md)维护；本页提供精简的当前实现概览、验证基线与 9 项 POC 追踪。正在做与待做的事项见 GitHub Issues（需要用户决定、人工检查、授权与外部配置的事项带 `needs-user` 标签，A-138）。

> **详录与历史台账**：原单文件里的完整历史合并记录（旧记录 5–旧记录 28）、14 项能力完整演进明细、30 项性能基准表、动画支持矩阵、真实服务与真实库试验、依赖选型记录、实现默认项、已处理审查发现、人工检查历史与原 LOOP 去向已拆分至 [实现详录、性能基准与历史台账](benchmarks-and-history.md)（正文零删减）。

当前全部基本功能 MVP、单一工作区、右侧下拉式情境停靠栏、独立视频片段与 7 源粗剪素材箱、Schema v22 内置受管 `rqbit v9.1.0` BitTorrent 下载与声明式 `acquisition.source`（随包可选 DMHY 插件）、应用内离线听写、DeepSeek 声明式插件与可选站点插件、轻量打开（`--manga-light`）及正式版更新退路已在当前源码实现；此后按 issue 驱动的小 PR 持续演进（A-138），尚未对外发布正式 GitHub Release，产品验收没有任何一项被自动标为通过（DeepSeek 插件批次的人工检查 H-112—H-123 仍为 not-run，见 旧记录 63、旧记录 64）。

本次变更（A-165、A-166）将六个站点功能保留为独立安装的签名插件，并把源码与 MANGA 本体置于同一工程。桌面发行同步更新已安装的第一方站点插件，保留安装选择、授权、停用与手动回退。A-165 移除语音合成与界面单测。下方历史门禁记录对应当时的版本，本次人工验收待执行。

## 已实现的能力

“已实现”指当前源码已包含对应实现并附自动化验证状态；人工检查未执行的，产品验收保持 `not-run`。各领域完整演进明细与逐项测试列表见[已实现能力详录](benchmarks-and-history.md#capability-history)。

| 能力 | 当前状态摘要 | 验证状态 |
| --- | --- | --- |
| 数据与存储 | `better-sqlite3` + Drizzle 单写入宿主，SQLite **Schema v22**（`acquisition_jobs` 作品关联/队列字段与 `acquisition.settings` 设置、独立视频片段 `video_clips`、跨作品 MRU 标签与批量打标、统一项目对话、虚拟条目坐标、提供者账户与用量、词库别名/听写记录、待审提议、任务图像去重与保留期）；迁移前/更新前自动脱敏备份并 `VACUUM`，Electron 异步 `safeStorage` 凭据保险库 | 自动化 passed（覆盖 v7 → v22 迁移与旧版拒开回归）；真实 Profile 迁移重放待授权（ACT-11） |
| 授权与组合运行时 | 宿主 `ScopeGrant`、幂等回执、UI Facet、模块启停与旧代次结果拒绝；自研 `kernel` 定稿（[ADR-0005](../decisions/0005-composition-runtime.md)） | 自动化 passed；第三方插件沙箱未定（Q-06） |
| Agent | Chat Completions / Responses 双协议、自研与 `@earendil-works/pi-ai` 双运行时对等切换；防剧透、材料快照、高风险操作走 `proposal.*` 提议卡片审批后原子消费；工具栏按次授权联网/抓取/搜索；调用记录脱敏可复制 | 自动化与窗口观察 passed；真实模型契约 passed；人工模型体验 not-run（旧记录 58、旧记录 60） |
| 阅读与笔记 | TXT（含 GBK/GB18030 自动编码识别与自动切章，PR `旧记录 238`）、EPUB、MOBI、PDF（PDF.js）；默认翻页、窗口全屏高透深色毛玻璃与屏幕全屏、最近 2 个不可见阅读器常驻；Tiptap / CodeMirror 6 块笔记、来源跳转与单向 Markdown 镜像文件 | 自动化与窗口 passed；实机与输入法人工检查 not-run（见 `needs-user` issues） |
| 漫画 | 图片目录、CBZ（ComicInfo、安全解压）、全图片 PDF/EPUB/MOBI；单页/双页/条漫、滚轮翻页与 `Ctrl+滚轮` 指针缩放、原图分辨率框选截图与末页下一卷卡片 | 自动化与窗口观察 passed；手感 not-run（旧记录 56—旧记录 58） |
| 动画 | libmpv 0.42.0（electron-libmpv 1.2.6）直接播放原文件；FFmpeg 8.1 LGPL 保留探测、帧时间表与显式恢复副本；MPV 渲染 ASS / SSA / PGS，SRT / WebVTT 使用 MANGA 国标排版；A–B 区间一键存为 `video_clips`、带字幕/弹幕原图截图、短按/长按倍速与快退 | 打包窗口的原件播放、帧落点、字幕与截图通过；详见[支持矩阵](benchmarks-and-history.md#support-matrix)；软件 HEVC 的持续播放性能与实机手感待验证（旧记录 56、旧记录 58） |
| 弹幕 | 弹弹play 开放 API v2 + `danmaku` canvas 引擎、Bangumi 自动匹配剧集与三档缓存、显示设置与过滤；签名凭据仅留主进程、Agent 仅读已看进度附近缓存 | 自动化、窗口观察与 3000 弹幕帧率基准 passed；真实接口契约 passed；观感 not-run（旧记录 58） |
| 元数据 | Bangumi 只读（搜索、详情、关联、剧集、角色声优、人员）、按 ID/链接手动匹配、差异预览、字段锁定与竖版封面原图去重存储；`local-file` 来源与离线保留 | 自动化 passed；真实只读契约 9 请求 passed；断网重启人工检查 not-run（旧记录 56） |
| 语音听写与录音定位 | 物理右 `Alt` 应用内六处输入听写（按住说话 / 双击免提 / `Esc` 取消）、`DictationCapsule` 与 10 s 恢复原文 `DictationPill`、`SilenceTrimmer` + 随包 GTCRN 降噪 + 独立 `asr-host` `utilityProcess`（`sherpa-onnx` 离线 CPU 推理）与三款 Apache-2.0 按需下载模型、二次元词库音近替换、四道防线润色；录音笔记 + Silero VAD + `116×36` 紧凑悬浮框 | 自动化（252 对纠错回归集召回 `0.9521`、误改 `0%`）与打包观察 passed；真麦与外网模型下载手感 not-run（旧记录 56、旧记录 62） |
| 轻量打开 | 极薄 `main.cjs` 按 `--manga-light` 路由至独立 `light-main.cjs` + `@manga/app-core/light`（静态与打包双重隔离数据库/插件/Agent/更新器）；轻量视频与漫画查看、`<应用数据根>\light\` 摘要进度存储、零联网与按用户 `HKCU` 21 扩展名“打开方式”注册 | 自动化、45 项 `light` 打包观察与 `installer` 注册表快照检查 passed；人工检查 not-run（旧记录 61） |
| 资源库与壳 | 资源库路径后台 worker 扫描与指纹重连、库外资源隔离、`progress_furthest` 跨上下文最远进度、作品主页（含「搜索资源」一键跳转下载检索）与删除条目保留内容；19 个共享设计系统设置页（PR `旧记录 240`/`旧记录 243`/`旧记录 244`/`旧记录 246`/`旧记录 265`，含独立“设置 › 下载”）、记录/日志/用量与快捷任务 | 自动化与窗口观察 passed；视觉评审与手感 not-run（旧记录 57、旧记录 58、旧记录 62） |
| 工作区 | 单一多栏工作区（`dockview-react` 1–4 栏与无重载拖移视频）、类 Obsidian 36 px 顶栏与常驻托盘、平铺项目侧栏（A-157）、右侧下拉式情境停靠栏（按作品/项目/创作对象/粗剪自适应切换，一键直插白板/导图/文稿与批量打标，A-159）、可移出小窗口 | 自动化、窗口观察与 9 项工作区基准 passed；视觉与跨屏手感 not-run（旧记录 59、旧记录 62） |
| 创作工作区与粗剪 | 项目材料与项目包、独立全幅标签页（`@xyflow/react` 白板、`d3-hierarchy` 导图、多版本/6 类建议文稿、三者互嵌）、材料搜寻与受限网页抓取；7 源粗剪素材箱（`roughcut.candidates`）、关键帧刻度吸附、15 类切点核对与 FFmpeg 无转码逐段拼接 | 自动化与 `creative` 打包观察 passed；真模型生成与成片手感 not-run（旧记录 57、旧记录 58） |
| 插件、下载、提供者与更新 | Ed25519 签名插件包与独立 `utilityProcess`；默认启用的内置可启停 BitTorrent 下载模块（受管 `rqbit v9.1.0` Apache-2.0、Schema v22 队列/作品关联/50+ 公共 Tracker 加速、“设置 › 下载”，A-160）与声明式下载来源槽 `acquisition.source`（随包可选 DMHY 插件、双层智能分面筛选、复制链接、预览选文件及按发布时间自动下载订阅，A-161）；随包声明式 DeepSeek 插件（按清单 `serverFeatures` 声明对话/思考/搜索/ASR/`deepseek-fetch@1`/`deepseek-ocr@1`）、KaTeX/Mermaid/PrismJS 渲染；按用户 NSIS 正式版安装、`electron-updater` + Ed25519 分离签名、连续两次启动失败退路与每周只读 `Release Build Check` | 自动化、打包观察、回环 BT 与离线 DMHY 夹具、`installer` 真实 NSIS 升级/回退演练与 DeepSeek 真实契约 passed；公网下载与更新手感 not-run（旧记录 57、旧记录 61、旧记录 63） |

## 当前事实

| 项目 | 状态 | 依据 / 下一动作 |
| --- | --- | --- |
| 技术栈 | pnpm 11 hoisted workspace（精确版本以各包 `package.json`、`.node-version` 与 `pnpm-lock.yaml` 为唯一正本，由 `scripts/check-docs.mjs` 工具链守卫自动核对）；核心栈为 Electron 45、React 19、TypeScript 7、Vite 8、`better-sqlite3` + Drizzle（Schema v22）、`dockview-react`、`@xyflow/react`、PDF.js、libmpv 0.42.0 + FFmpeg 8.1 LGPL、`danmaku`、Silero VAD + GTCRN + `sherpa-onnx-node`、内置受管 `rqbit` v9.1.0（Apache-2.0）、`@earendil-works/pi-ai`、NSIS + `electron-updater` | [ADR-0007](../decisions/0007-technology-stack.md)、[依赖与选型记录](benchmarks-and-history.md#reader-engines) |
| 真实调用 | Bangumi 只读（9 请求）、ASR（3 请求）、真实模型契约、弹弹play（5 请求）与 DeepSeek 真实契约均已通过有限合成测试；Bangumi 详情与 `input_audio`（ACT-21）及 Responses 真实端点为 `not-run` | [真实服务与真实库试验](benchmarks-and-history.md#真实服务与真实库试验聚合结果)、[质量门禁 2.1](../dev-rules/quality-gates.md#21-真实服务与本机资源默认关闭不进-ci) |
| 人工反馈 | 早期原型与试用反馈已沉淀；正式人工检查 H-06—H-123 与 H-01 复核仍为 `not-run`（已作废项见历史表） | [人工检查历史](benchmarks-and-history.md#manual-history)、`needs-user` issues |
| 文档治理 | Gen-2 自动化文档治理（已退役手工 `document-registry.json` 与未启用的 `.gitbook.yaml` / `docs/SUMMARY.md`，以 `docs/README.md` 为唯一导航正本）；`scripts/check-docs.mjs` 自动校验目录白名单、命名规范、链接/锚点、103 项需求 / 200 条用例 / 9 项 POC 追踪、去阶段标签（A-57）与 4 项代码-文档新鲜度守卫；`scripts/check-publication.mjs` 动态发现同级 `.git` 仓库并双快照拦截工作区与暂存区泄漏 | [文档治理](../governance/documentation-policy.md)、[开发流程 4.2](../dev-rules/development-workflow.md#local-reference) |
| Git、CI 与发布检查 | `main` 保护 + 必需检查 `repository-quality`（`ci.yml` 强制机械校验 DCO `Signed-off-by`）；每周只读 `Release Build Check`（`.github/workflows/release.yml`，A-142，PR `旧记录 218` 空闲周跳过重型 Windows 构建并保留外链与漏洞审计，零 `contents: write`，不自动发布 GitHub Release）；2026-11-24 起改为 issue 驱动小 PR（A-138） | [Git 与 GitHub](../dev-rules/git-and-github.md)、[历史合并记录](benchmarks-and-history.md#merge-history) |
| 许可证与公开检查 | MIT；[LICENSE](../../LICENSE)、[THIRD-PARTY-NOTICES.txt](../../THIRD-PARTY-NOTICES.txt) 与随包 FFmpeg 与 MPV（LGPL）、electron-libmpv、Silero VAD、GTCRN（MIT）、`rqbit`（Apache-2.0）许可声明由打包脚本随包放入，分发决定为 Q-17 | [公开门禁](../dev-rules/quality-gates.md#11-公开内容检查) |
| 默认项与回归历史 | 可逆实现默认项、已处理审查回归守护与原 LOOP 条目去向已单独归档，保持正本精简 | [实现中采用的默认](benchmarks-and-history.md#defaults)、[原 LOOP 去向](benchmarks-and-history.md#followup-loops) |

## 验证基线

最近一次完整阶段门禁（`2026-11-15`，证据位于 [`docs/evidence/gate/`](../evidence/gate/)，约 2.5 MiB ≤ 5 MiB）及同日 7 项试用修复后的最终源码均通过 `verify`、`quick-gate`、`installer`、`bench` 与 `install-local`。以下为各门禁入口的汇总结果，30 项详细性能基准表与分段记录项见[性能基准明细](benchmarks-and-history.md#benchmarks)：

| 检查 | 结果摘要 |
| --- | --- |
| `node scripts/stage.mjs test` / 全量测试 | 整套门禁 passed（98 s，3098 passed / 11 skipped）；最终源码全量 passed（95 s，3129 passed），临时目录剩 0 |
| `node scripts/stage.mjs package` / `quick-gate --phases` | 整套门禁连续两次 passed（`passStreak: 2`，192 项窗口观察全部 passed）；最终源码受影响阶段 93 项观察 passed，临时目录剩 0 |
| `node scripts/stage.mjs installer` | passed（447 s）：历史双测试身份安装/并存/覆盖/卸载、21 扩展名 `HKCU`“打开方式”、`update-rollback` 回退演练与真实 `electron-updater` + Ed25519 + NSIS 升级演练全部通过，真实安装快照零变化 |
| `node scripts/stage.mjs bench` | passed（556 s）：全部性能门槛（含 `ttsFirstAudioP95Ms` 42 ms ≤ 300、`readAloudGapP95Ms` 0 ms ≤ 150）达标，明细见[性能基准明细](benchmarks-and-history.md#benchmarks) |
| `node scripts/stage.mjs report` | passed：`self-check-passed`，`engineeringReviewable: true`，`productAcceptance: "not-run"` |
| `node scripts/stage.mjs install-dev`（历史基线） | passed（13.57 s）：本机 `MANGA Dev` 保存退出、静默更新并重新托盘打开，`releaseUntouched: true` |
| `node scripts/stage.mjs release`（`publish: false`） | 特性分支 `not-run`（早先于 `历史版本` 演练 passed 283 s；验证性 `v0.1.1` Release 与标签已清除，当前无公开 Release） |
| `node scripts/verify.mjs` | 持续通过：类型检查、`knip`、Gen-2 文档与新鲜度检查、工具锁引脚、公开卫生、工作流安全、依赖边界与闭包、烟测条件等待、脚本自测与全量 Vitest |

## 原型 POC 的当前去向

passed 仅指注明的原型子集；原型工程已不在工作树里，表中“现在”列是它们今天由什么守护。

| 编号 | 已测范围及状态 | 现在 |
| --- | --- | --- |
| POC-01 | passed：文本解析、码点定位（UTF-8 BOM、中日文/emoji/ZWJ）、旧修订、局部 DOM 选区；重复句进入 `needs_review`，拒绝路径穿越与超大条目；非 UTF-8 实档与复杂 CFI 未测 | 由 `tests/reading`、`tests/notes` 守护；PDF.js 已采用，正式验收 not-run |
| POC-02 | passed：软件时间线映射、原件保留、回放；设备与硬件定位 not-run | 已由录音与位置映射的产品测试替代；设备项见 `needs-user` issue H-11 |
| POC-03 | passed：格式探测、H.264 实际播放、有限切/拼接；HEVC 解码 rejected 已记录 | 按“容器 × 编码 × 音频 × 字幕 × 播放路径”重测，见[支持矩阵](benchmarks-and-history.md#support-matrix)；切/拼接由粗剪的无转码导出测试守护 |
| POC-04 | passed：命令/代次/提交屏障、worker 重新启用 | `tests/runtime`；第三方沙箱见 Q-06 |
| POC-05 | passed：旧 textarea 编辑基础 | 新编辑器已重建；真实输入法由用户报告通过，不继承 |
| POC-06 | passed：单写入、CJK 检索、崩溃边界、备份往返 | 生产存储为 better-sqlite3 + Drizzle，`tests/library`、`tests/package`；不迁移真实 Profile |
| POC-07 | passed：候选 kernel 的已测契约（自研 kernel 通过硬门槛，不释放资源的 naive 实现被淘汰） | ADR-0005 已 accepted；`tests/runtime`；第三方执行隔离见 Q-06 |
| POC-08 | passed：假提供者关联/替换、资料包校验与往返 | 已由 Bangumi 与多来源元数据产品测试替代；资料包导入导出由 `tests/library` 守护 |
| POC-09 | passed：受控 HTTP 获取、恢复、不覆盖与两个真实卷双向验证；未验证 BT | 已由获取的产品测试替代：`tests/acquisition`（发布不覆盖、崩溃后重复执行、真实跨卷、暂停与恢复）与 BT 回环下载；原型工程已删除，BT 的结果只来自 BT 的测试，不由 HTTP 结果推定 |

## 验收记录方式

AT-01 以来的验收用例不按一次技术报告或一次总体人工反馈全量改为 passed；已测范围以各报告具体子场景和用户确认范围为准。POC passed 只指注明的原型子集。设备项只影响依赖它的录音与播放验收，不能把待开发缺口转交用户测试。

状态统一使用 not-run、running、passed、failed、blocked；blocked 必须注明阻塞与负责人，passed 必须限定实际版本和范围。变更使旧证据失效时保留历史，把当前受影响范围改为待验证。阶段报告脚本（`node scripts/stage.mjs report`）只核对证据完整且指纹匹配，`productAcceptance` 固定为 not-run，不计算阶段验收。
