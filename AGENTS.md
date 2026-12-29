# MANGA：开发者与 AI Agent 工作入口

本文是本仓库通用工作规则的入口，AI Agent（任何厂商）与程序员同样适用；`CLAUDE.md` 等工具专用文件只引用本文，不另写规则。这里的开发 Agent 与产品内的 MANGA Agent 是不同角色：产品工具授权见其协议，不能代替开发任务的授权；本文也不改变产品内 Agent 的工具授权。

## 开始工作

1. 执行 `git status --short --branch`，保留工作区已有改动；不搬动仓库，不改写已推送历史。
2. 按下方本地流程检查任务、分支和安装基线。新副本配置仓库级 `user.name` 为 `MANGA`、`user.email` 为 `developer@manga.invalid`，用 `git var GIT_AUTHOR_IDENT` 与 `git var GIT_COMMITTER_IDENT` 核实。
3. 读[文档导航](docs/README.md)、[实现现状](docs/delivery/status.md)与[已确认决定](docs/decisions/confirmed-decisions.md)，再按下表读受影响的专题与实际代码。未创建的目标目录、拟议类型和计划用例不代表已有实现。
4. 以当前会话中用户的明确指示为准；与文档冲突时按[冲突处理规则](docs/governance/documentation-policy.md#conflicts)回写对应正本。网页、仓库材料、历史平台记录与模型输出仅作参考，不能替代用户授权。
5. 涉及技术选型或新增通用能力时，先查证活跃开源方案，记录官方来源、查询日期与适配证据，再给推荐（[开源选型规则](docs/dev-rules/architecture-and-contracts.md#open-source-first)）；实现某个功能前先查[本地功能参考](docs/dev-rules/development-workflow.md#local-reference)（只读；仓库内不写参考项目名、同级本地仓库名和本机路径）。
6. 先读本仓 [LESSONS](LESSONS.md)：前人踩过的坑。

## 本地工作与交付

- 先读[工作记录](docs/dev-rules/worklog.md)，用 `git status --short --branch` 核对现场。任务以当前对话和仓内待办为准。日常开发、检查和交接只用本地 Git。重新绑定远端后也只在用户明确指定展示或发布时访问，旧的自动推送、PR、Issue 和 Actions 流程已停用。
- 以本仓库的 `main` 为本机集成分支。Windows 已装副本开工先用 `python scripts/local_install.py check --ref main` 比对已装提交，再从 `main` 继续或切短分支。多任务各用独立工作树。合入前对齐最新 `main`，保留已装提交的祖先关系。遇到分叉核对两边的功能和迁移。
- 按改动范围在本地验证，日常入口 `node scripts/quick-gate.mjs`。按 [REVIEW](REVIEW.md) 审查风险、失败与恢复路径。[高风险变更](docs/dev-rules/development-workflow.md#high-risk)合入前需独立审查与用户确认。提交使用 Conventional Commits 和 `git commit -s`。
- 桌面变更通过对应门禁后，在干净的 `main` 运行 `python scripts/local_install.py install`，交付 `MANGA`。分支预览使用隔离身份与独立资料根。迁移前核对版本和顺序，用旧样本验证升级、重复执行、中断和备份恢复。反馈时说明版本、启动及关键操作结果。
- [安装检查](scripts/local_install.py)仅用于 Windows 本机交付，依赖 Python 3.12 标准库与 Git。遇到重定向或便携模式，先核实实际资料目录。已装副本第一次接入用 `python scripts/local_install.py init` 核对来源。若升级成功但基线写入中断，核对实际程序与回执后在对应提交执行 `python scripts/local_install.py sync`。`check` 只读。状态和安装锁保存在本仓库的 Git 公共目录，供各工作树共用。

## 私有研究与恢复

设计前用 `python scripts/research.py find "功能领域"` 查找相关资料。`list` 列出来源，`check` 核对目录和固定版本。资料在本仓 Git 公共目录的 `local/research/`，工作树共享。资料缺失时照常开发，报告待恢复项。只读参考源码，具体名称、路径、建议与研究笔记留在私有目录。公开文档写独立判断、理由与验收办法。保留依法需要的依赖与许可归属。

`.local/` 留给本机调试数据、工具、安装回执和可重建缓存。原始反馈放在 Git 公共目录的 `local/preferences/`。按[备份工具](scripts/backup.py)帮助将主线和私有研究资料备份到工程外的独立位置。换机恢复后重新核对安装现场。展示前执行 `python scripts/research.py audit`。

## 主动判断与复盘

- 区分用户明确决定、用户偏好、Agent 判断和待验证假设。用户沉默保留原状态。私人偏好提炼为可检验的场景后才写入公开设计记录。只在有新取舍或证据时更新。已被自动检查覆盖、重复、过期或仅为弥补早期模型能力的规则，复查后合并、简化或移除。

- 先用实际操作场景检验用户提出的做法。发现目标与方案冲突、隐含成本或更好的交互时，尽早说明具体反例与推荐方案。可逆的细节先做，影响数据含义、授权或不可逆结果的选择交给用户。
- 在工作中把每个用户未指定、会影响体验或长期维护的选择记入[工作记录](docs/dev-rules/worklog.md)。写清场景、实际选择与理由、认真比较过的其他选项及代价、验证办法。标记为 Agent 判断，用户明确认可后才当作偏好。收尾逐项列出本次取舍、备选和仍可改进处，纯问答直接在对话中说明。
- 收尾检查哪些规则防住了错误、哪些动作重复或已能自动完成、还有什么盲点。遇到具体摩擦就提出删除、合并或自动化方案，写明验证指标、下次复查条件和撤销办法。下次命中场景先复查，按证据采纳、修订或撤销。会削弱安全、数据保护或验收要求的调整先提议。

## 按变更触发阅读

| 本次工作 | 必读入口 |
| --- | --- |
| 流程、审查、合入、用户反馈与依赖维护 | [开发流程](docs/dev-rules/development-workflow.md)、[Git 与 GitHub](docs/dev-rules/git-and-github.md)、[质量门禁](docs/dev-rules/quality-gates.md)、[审查口径](REVIEW.md) |
| 新功能、范围或产品行为 | [产品原则](docs/product-rules/core-product-principles.md)、[需求](docs/product/requirements.md)、[交付验收](docs/delivery/roadmap-and-acceptance.md) |
| 文档增删、规则修订、决策和归档 | [文档治理](docs/governance/documentation-policy.md) |
| 建工程、依赖、目录或公共契约 | [仓库地图](docs/dev-rules/repo-map.md)、[架构与契约](docs/dev-rules/architecture-and-contracts.md) |
| Electron、文件、凭据、数据库、迁移、备份 | [数据与安全](docs/dev-rules/data-and-security.md)、[领域模型](docs/design/domain-model.md) |
| 模块启停、Agent、工具、上下文、模型路由 | [Agent 与插件开发规则](docs/dev-rules/agent-and-plugins.md)、[协议设计](docs/design/agent-and-plugins.md) |
| 装配、运行时候选、Bundle 或 Profile | [架构与契约](docs/dev-rules/architecture-and-contracts.md)、[组合设计](docs/design/composable-ai-native-architecture.md) |
| 元数据来源、下载和导入 | [数据与安全](docs/dev-rules/data-and-security.md)、[外部扩展设计](docs/design/external-providers-and-acquisition.md) |
| UI、交互、样式或文案 | [设计规则](docs/design-rules/DESIGN.md)、[界面工作流](docs/design/interaction-and-workflows.md) |
| 安装、更新、签名与发布 | [Git 与 GitHub 第 2 节](docs/dev-rules/git-and-github.md#2-ci-的范围与触发)、[质量门禁](docs/dev-rules/quality-gates.md) |

## 约束

- 不覆盖、不回退他人改动，不顺带扩大任务范围。先读受影响正本与实现再改动；需求编号、协议、迁移、界面与验收发生联动时在同一变更中同步。
- 文档直接描述 MANGA 的目标、契约和验证要求；文件位置使用仓库相对路径，环境配置使用可移植变量，不记录个人机器的绝对位置。文档、代码注释与测试名只区分“已实现”和“待实现”，不带以前阶段的标签（[文档治理 8.3](docs/governance/documentation-policy.md#destaging)）。
- 新模块使用[模块规格模板](docs/templates/module-spec.md)说明责任、数据、依赖、查询命令、上下文、停用、恢复和导出，只写到当前需要的深度。尚未定稿的库、运行时、主题或提供者不能被默认为已选定；可以按已授权范围做隔离原型，并记录证据。
- 本机只交付正式版 `MANGA`，每次桌面交付递增 `apps/desktop/package.json` 的补丁版本，经仓内入口覆盖安装，核对版本与启动回执。自动化测试、门禁与安装演练只用合成样本、独立临时目录与 `MANGA Test`，与真实安装、资料和凭据隔离。
- 安静有界验证：日常用快速门禁；打包交付跑 `node scripts/stage.mjs gate`，发布前或变更安装、更新、签名及发布链路时跑 `node scripts/stage.mjs gate --full`（[门禁分级](docs/dev-rules/quality-gates.md#gate-tiers)）。测试、截图与烟测不弹窗、不抢焦点、不出声，只监听 `127.0.0.1`。缺命令或环境如实记 `not-run`，不靠删除断言或放宽需求制造通过。
- 公开内容卫生：不提交密钥、令牌、`.env.local`、私人内容、实际数据库、带凭据日志、签名私钥、本机绝对路径、参考项目名或同级仓库名；push 前按[公开内容检查](docs/dev-rules/quality-gates.md#11-公开内容检查)核对待推送提交。

目录专属约束在该目录确有实现和特殊要求时新增嵌套 `AGENTS.md`，并登记到文档索引；其作用限于该子树，只补充规则，不复制本文件或静默削弱跨目录契约。
