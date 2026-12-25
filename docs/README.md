# MANGA 文档导航

| 项目 | 内容 |
| --- | --- |
| 文档版本 | 1.2（用户与开发分层导航；各设计文档独立版本） |
| 编写日期 | 2026-09-19；2026-12-12 更新 |
| 状态 | 导航与治理入口生效；产品与设计细化仍按各文档状态 |
| 产品主线 | 围绕二次元内容，让阅读观看、随手记录、素材整理和辅助创作形成连续的工作流 |
| 实现状态 | 小说（含 GBK/GB18030 自动切章）、漫画、动漫阅读播放、弹幕、笔记与离线听写（`sherpa-onnx` + GTCRN）、Bangumi 元数据、双运行时 Agent 与提议卡片、右侧下拉式情境停靠栏与独立视频片段/7 源粗剪、白板/导图/文稿与互嵌、跨作品 MRU 标签、重构后的全部 19 个设置页、DeepSeek 声明式插件与可选站点插件、内置可启停 `rqbit` BitTorrent 下载（Schema v22）与声明式 `acquisition.source`（随包可选 DMHY 插件）、轻量打开（`--manga-light`）与自动更新退路均已合入 `main`；当前按 issue 驱动的小 PR 持续演进（A-138），尚未发布对外正式版，详细状态与验证基线见[实现现状](delivery/status.md) |

## 1. 用户与运维文档

面向首次评估、源码试用与日常使用的入口（无需先读内部架构设计）：

| 文档 | 内容 |
| --- | --- |
| [项目主页 (README)](../README.md) / [English README](../README.en.md) | 产品定位、双主题主工作区预览、快速开始与核心功能导览（中英 1:1 对齐） |
| [快速上手指南](guides/quick-start.md) | Windows 11 环境准备、随包工具拉取、隔离运行、轻量打开、离线听写与排障 |
| [命令、环境变量与快捷键参考](reference/cli-and-env.md) | 工作区脚本、桌面 CLI 参数、正式安装与隔离目录布局、`MANGA_*` 环境变量与默认键位表 |
| [变更日志](../CHANGELOG.md) | 已合入 `main` 的主要能力演进与工程加固摘要 |
| [安全报告](../SECURITY.md) | 私密漏洞上报路径、发布构建检查策略与维护范围 |
| [实现现状](delivery/status.md) / [基准与历史台账](delivery/benchmarks-and-history.md) | 精简当前实现概览、验证基线与 9 项 POC 追踪；完整演进详录、30 项性能基准与历史记录见拆分台账 |

## 2. 架构、规范与开发正本

开始开发或协作提交 PR 前，先读根 [AGENTS.md](../AGENTS.md) 和 [实现现状](delivery/status.md)，再按变更范围进入对应正本。

### 2.1 治理、规则与决策

| 开发入口 | 用途 |
| --- | --- |
| [贡献指南](../CONTRIBUTING.md) / [评审口径](../REVIEW.md) / [教训](../LESSONS.md) | 开发入门、PR 独立审查口径与踩坑沉淀（出现 3 次晋升进规则） |
| [文档治理](governance/documentation-policy.md) | 权威范围、状态、责任、更新与归档；`scripts/check-docs.mjs` 自动校验目录白名单、命名规范、链接/锚点、需求追踪与代码-文档新鲜度 |
| [产品规则](product-rules/README.md) | 已确认方向与长期承诺 |
| [开发规则](dev-rules/README.md) / [仓库地图](dev-rules/repo-map.md) | 工作流、模块/契约、数据、Agent、真实目录树与命令 |
| [开发流程](dev-rules/development-workflow.md#change-loop) / [什么时候找用户](dev-rules/development-workflow.md#user-actions) | 一个 issue 一个小 PR，CI 与独立审查后合并；需要用户的事建 `needs-user` issue |
| [设计规则](design-rules/README.md) | UI 治理、可访问性与视觉证据 |
| Issues | 需求、缺陷与后续项的唯一队列；用户需要做的事带 `needs-user` 标签 |
| [决定索引](decisions/README.md) / [基础技术栈 (ADR-0007)](decisions/0007-technology-stack.md) | 已确认决定、开源选型与边界（精确补丁版本号以各包 `package.json` 为准） |
| [模板](templates/README.md) | 提案、模块规格、决定与验证报告 |
| [最近一次门禁证据](evidence/gate/) | 最近一次整套门禁（test、package、bench、report）的脱敏结果，下一次整套门禁覆盖；稳定策划截图见 `docs/assets/` |
| [模块规格](modules/library.md) | 各内置模块的数据所有权、命令、上下文、停用与恢复：[library](modules/library.md) · [notes](modules/notes.md) · [settings](modules/settings.md) · [inventory](modules/inventory.md) · [agent](modules/agent.md) · [comic](modules/comic.md) · [video](modules/video.md) · [metadata](modules/metadata.md) · [voice](modules/voice.md) · [projects](modules/projects.md) · [whiteboard](modules/whiteboard.md) · [mindmap](modules/mindmap.md) · [embeds](modules/embeds.md) · [copywriting](modules/copywriting.md) · [research](modules/research.md) · [semantic](modules/semantic.md) · [danmaku](modules/danmaku.md) · [roughcut](modules/roughcut.md) · [plugins](modules/plugins.md) · [acquisition](modules/acquisition.md) |
| [Git 与 GitHub](dev-rules/git-and-github.md) | 本地验证、远端协作、CI DCO 校验与只读每周发布检查（`docs/README.md` 为唯一文档导航正本） |

### 2.2 产品与系统设计正本

| 文档 | 负责回答的问题 |
| --- | --- |
| [产品需求](product/requirements.md) | 为谁服务、解决什么问题、需要哪些行为、哪些属于各期范围？ |
| [总体架构](design/architecture.md) | 代码如何组织、模块如何协作、Electron 进程和本地能力如何分工？ |
| [可组合与 AI-Native 方案](design/composable-ai-native-architecture.md) | 如何使功能可拆卸，划分运行时职责，并验证不同实现是否满足 MANGA 契约？ |
| [领域与数据](design/domain-model.md) | 资源、位置、记录和引用如何表示、保存、迁移与导出？ |
| [Agent 与插件](design/agent-and-plugins.md) | 状态如何被感知、能力如何注册与执行、插件如何停用、模型如何替换？ |
| [界面与工作流](design/interaction-and-workflows.md) | 总索引与交互原则；按工作面拆分为 [壳与工作区](design/ui/shell-and-workspace.md)、[视觉与界面](design/ui/visual-and-surfaces.md)、[信息架构与上下文](design/ui/information-architecture-and-context.md)、[核心工作流与验收](design/ui/workflows-and-acceptance.md) |
| [外部数据库与下载扩展](design/external-providers-and-acquisition.md) | 如何组合动漫数据库、保留本地身份，以及后装下载能力并可靠导入？ |
| [交付与验收](delivery/roadmap-and-acceptance.md) | 先验证什么、按什么顺序交付、怎样判定需求完成？ |

产品行为以需求文档为准，基础数据语义以领域文档为准，命令与上下文契约以 Agent 与插件文档为准。组合机制、自研范围及运行时选型由可组合方案定义，外部身份、字段合并与获取协议由外部扩展文档细化；对应需求、设计入口与验收已同步。改变跨文档约束时必须同步修改对应章节与验收映射。

这里的“为准”指职责正本，不表示评审稿全部细节已获确认。文档状态、已确认部分和冲突处理见治理规则；文档定义与实际执行结果分别维护。

## 3. 已确认要求、假设与范围表达

- 长期方向的唯一摘要见 [核心产品原则](product-rules/core-product-principles.md)。本地单用户、基础功能无需登录、Windows 11 x64 首发，其他桌面系统后续独立验收；正式产品尚未验收，已实现的能力见[实现现状](delivery/status.md)。
- [已确认决定](decisions/confirmed-decisions.md)保留近期活跃决定（`A-121`–`A-161`）与职责正本（早期 `A-01`–`A-120` 归档于[历史决定归档](decisions/archive-decisions.md)）；尚需用户决定、人工检查、配置与外部授权的是带 `needs-user` 标签的 issue，Agent 侧的非阻塞后续项也是 issue（A-138）。软件先贯通[全部基本功能 MVP](delivery/roadmap-and-acceptance.md#mvp-loop)，再据反馈迭代。
- **必须 / 应当 / 可以**：分别表示发布硬约束、默认设计与可选能力；文档仅使用 **已实现 / 本阶段 / 待实现**（[文档治理 8.3](governance/documentation-policy.md#destaging)），性能与质量数字为目标而非已测指标。

## 4. 文档维护规则

以 [文档治理](governance/documentation-policy.md)为流程正本。新增/移动文档须放入允许目录并同步更新本导航（由 `scripts/check-docs.mjs` 自动校验目录规范、命名、相对链接/锚点与代码-文档新鲜度），需求或契约变化同步设计及验收映射，重要选择记录决定，实际结果进入证据和执行台账。小型纠错无需新提案或重复审批。

文档变更和推送前执行 `node scripts/verify.mjs`（含 `node scripts/check-docs.mjs`、`scripts/check-publication.mjs` 与类型检查），覆盖和限制见 [质量门禁](dev-rules/quality-gates.md)。GitHub 工作流复用同一入口。

## 5. 修订记录

| 版本 | 日期 | 说明 |
| --- | --- | --- |
| 0.1–0.8 | 2026-09-13 – 2026-09-19 | 建立产品需求、架构、数据、协议、交互、交付验收、可组合方案、外部扩展及文档治理与验证框架 |
| 0.9 | 2026-10-04 | 阶段清理（A-45）：登记表增加当前阶段与 `retireAfter`；导航只保留当前阶段计划与正本 |
| 1.0 | 2026-10-06 | 去阶段标签（A-57）：文档只区分已实现与待实现；阶段总结提炼进执行状态、确认记录与 ADR；入库的门禁证据固定在 `evidence/gate/` |
| 1.1 | 2026-11-24 | issue 驱动（A-138）：用户待办 `USER-ACTIONS.md`、阶段计划、阶段报告与交接模板退役，需要用户的事与后续项改为 GitHub Issues；执行状态改名实现现状；新增 LESSONS |
| 1.2 | 2026-12-12 | 拆分“用户与运维文档”与“架构、规范与开发正本”双区导航；新增 `CHANGELOG.md`、`docs/guides/quick-start.md`、`docs/reference/cli-and-env.md` 与稳定视觉资产目录 `docs/assets/` |
| 1.3 | 2026-12-12 | 收敛至 Gen-2 自动化文档治理（退役手工 `document-registry.json` 与 `.gitbook.yaml` / `docs/SUMMARY.md`，以 `docs/README.md` 为唯一导航正本）；拆分 3 份超 100 KB 巨型文档；落地 4 项代码-文档机械新鲜度守卫；新增 1:1 英文镜像 `README.en.md` |
