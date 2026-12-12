# MANGA Agent、上下文与插件协议

| 项目 | 内容 |
| --- | --- |
| 文档编号 | DESIGN-MANGA-AGENT |
| 版本与日期 | 0.4 / 2026-09-19 |
| 状态 | 评审稿；类型片段用于定义契约语义 |
| 治理与决定 | [文档治理](../governance/documentation-policy.md)；[`needs-user` issue](https://github.com/chialecode/manga/issues?q=is%3Aissue+is%3Aopen+label%3Aneeds-user)；文档状态不代表实现通过 |
| 对应需求 | BASE-01、CTX、AGENT、MODEL、SEARCH、PLUG 系列 |
| 相关文档 | [总体架构](architecture.md)、[领域与数据](domain-model.md)、[交互流程](interaction-and-workflows.md) |

## 1. Agent 原生能力的定义

Agent 与界面是应用能力的两个调用入口。应用服务决定操作是否合法、写到哪里、如何保存和撤销；模型负责理解任务、选择工具与生成候选内容。

每个模块提供可查询状态和可调用操作。Agent 不需要通过模拟点击才能获得应用内信息，也不能通过直接修改数据库绕开业务约束。界面状态、资源位置和任务数据通过结构化上下文提供。

阅读、编辑、录音、检索等功能可分别运行；Agent 主循环可以关闭或替换。录音转写和整理使用模型路由服务，不强制依赖对话 Agent。

Feature/Module/Facet/Provider/Bundle/Profile 关系、确定性绑定与运行时选型见[组合架构方案](composable-ai-native-architecture.md)。本文继续拥有命令与上下文协议；元数据和下载命令按[外部扩展设计](external-providers-and-acquisition.md)接入同一网关。

## 2. 能力注册模型

### 2.1 能力分类

| 类型 | 作用 | 例子 |
| --- | --- | --- |
| Query | 返回受控业务状态 | 查询当前资源、读取笔记、查找引用 |
| Command | 执行业务操作 | 创建笔记、跳转位置、添加材料、导出片段 |
| ContextProvider | 构造轻量上下文和按需材料 | 小说选区、漫画区域、字幕窗口 |
| View | 向宿主贡献可显示页面与嵌入视图 | 阅读器、白板、笔记卡片 |
| Provider | 实现模型、媒体、搜索等底层接口 | ASR、嵌入、视频探测 |
| Workflow | 编排多个可恢复阶段 | 录音→转写→整理→笔记 |

命令与查询拥有命名空间和协议版本，例如 `notes.create` / `v1`。模型供应商对工具名称有格式约束时，由适配器建立稳定映射，不修改内部能力身份。

### 2.2 能力描述

每项能力必须包含 ID、版本、所属模块、说明、输入与输出 schema、错误结构、作用范围和成本/副作用描述。

修改命令还需声明：

- 目标对象类型与预期修订要求。
- 是否支持预览、幂等、取消和撤销。
- 是否写入业务数据、磁盘文件或外部系统。
- 是否使用网络、付费模型或大量计算。
- 调用者需要的授权及可复用的授权范围。

这些声明由宿主执行和验证，不能只放在提示词里。TS 类型不能替代对运行时输入的 schema 检查。

### 2.3 初始工具示例

| 工具 | 主要输入 | 主要结果 | 属性 |
| --- | --- | --- | --- |
| `library.find` | 关键词、媒介、范围 | 资源摘要与 ID | 读取 |
| `content.resolveAnchor` | anchorId | 解析状态与可导航目标 | 读取 |
| `reader.getSelection` | 上下文快照或窗口句柄 | 选区、来源与版本 | 读取 |
| `notes.create` | 内容、来源、归属 | objectId、revision、引用 | 可撤销写入 |
| `notes.proposeEdit` | 目标与预期版本、修改意图 | 候选稿、差异、planId | 生成草稿 |
| `notes.applyEdit` | planId、预期版本 | 新 revision、操作记录 | 可撤销写入 |
| `projects.addMaterial` | projectId、目标引用 | 材料记录 | 可撤销写入 |
| `board.addReference` | 白板目标、引用、位置 | 卡片 ID 与新 revision | 可撤销写入 |
| `clips.planExport` | 粗剪目标与输出设置 | 兼容报告、实际区间、planId | 预览/计算 |
| `clips.export` | 已校验 planId、输出授权 | jobId、结果位置 | 文件写入 |

表中工具随相应里程碑启用。工具列表按任务发现并加载，调用入口始终重新验证实际模块状态，不能仅凭模型看过工具定义就执行。

## 3. 命令协议与一致性

### 3.1 命令封装

```ts
interface CommandEnvelope<TInput = unknown> {
  protocolVersion: 1;
  requestId: string;
  commandId: string;
  commandVersion: number;
  actor: { kind: 'user' | 'agent' | 'workflow'; id: string };
  scopeHandle: string;
  contextSnapshotId?: string;
  registryGeneration: number;
  idempotencyKey: string;
  expectedRevisions: Array<{
    targetKind: 'object' | 'resource' | 'project' | 'config';
    targetId: string;
    revision: string | number;
  }>;
  input: TInput;
}
```

actor、scopeHandle、注册代次和任务关联由可信调用层填写或校验，不能允许模型在参数中自称获得更高权限。修订保护按目标类型验证：创作对象使用整数修订，资源使用当前资源修订 ID；新建对象可以没有已有目标保护。文件操作还需经平台层绑定路径或资源授权句柄。

### 3.2 执行顺序

1. 验证协议、输入结构和调用来源。
2. 检查模块仍启用、能力版本可用、权限范围满足。
3. 按幂等键检查已提交操作；重复请求返回同一逻辑结果。
4. 校验目标存在、所属范围与预期修订；失效目标返回结构化错误。
5. 执行必要的本地预检；长计算或网络操作先转为任务。
6. 在事务内提交业务数据、修订、撤销信息、操作记录与事件。
7. 返回已提交结果，刷新界面与上下文投影。

一个用户请求的重试沿用逻辑幂等键。用户主动“再生成一个版本”属于新命令，使用新幂等键并保留与原任务的关系。

### 3.3 冲突、预览与撤销

- 目标版本变化时返回 `REVISION_CONFLICT`，保留建议稿；不能自动以新目标内容替换原输入并覆盖用户修改。
- 预览计划包含目标修订、授权范围、预期副作用和有效期。执行前再次校验；失效后重新生成预览。
- 可撤销命令记录恢复所需的信息。撤销也进行目标修订校验，后续编辑存在冲突时展示比较或恢复为新副本。
- 外部请求、永久删除和已经完成的文件覆盖只有明确实现了恢复方案才展示“撤销”。
- 显示计划、工具行为和引用证据，不依赖展示模型内部推理过程。

## 4. 上下文协议

### 4.1 页面上下文契约

所有可打开页面声明：所属资源/工程会话 ID、页面类型、活动资源/对象、阅读/播放位置、播放状态/倍速、选区/划线、笔记及其修订、支持的工具和可获得材料。右侧 Agent 绑定对应会话的环境与授权材料，不能以全局焦点覆盖另一会话任务。当前状态查询包含观察序号、时间与新鲜度；发送时冻结可追溯的材料内容和修订，并验证它们实际进入模型请求或受控工具读取路径。仅在数据库保存快照字段不代表模型已获得材料。

页面上下文只报告其真实掌握的事实。例如动画页面可以报告播放位置和已有字幕，视觉解释需要另行提取画面；时间码本身不等于剧情理解。

```ts
interface ContextSnapshot {
  id: string;
  createdAt: string;
  actorScopeHandle: string;
  mode: 'enthusiast' | 'creator';
  projectId?: string;
  focus: { windowId: string; viewId: string; viewType: string };
  targets: Array<{
    kind: 'resource' | 'object';
    id: string;
    revision: string | number;
    anchorIds?: string[];
  }>;
  observations: Array<{
    providerId: string;
    sequence: number;
    observedAt: string;
    freshness: 'current' | 'stale' | 'unavailable';
    data: unknown;               // 按 provider schema 校验
  }>;
  permittedRanges: unknown[];   // 使用领域定位与范围 schema
  includedSources: Array<{
    sourceId: string;
    revision: string | number;
    extraction: 'text' | 'ocr' | 'subtitle' | 'frame' | 'user-note';
    provenanceId: string;
  }>;
}
```

快照是创建时的不可变记录。后续增补材料形成追加的上下文记录和新证据清单，原始目标继续保留。最终写入使用明确目标 ID 和修订，不重新读取“当前页面”来猜测目的地。

### 4.2 四层上下文

| 层 | 内容 | 提供时机 |
| --- | --- | --- |
| 环境摘要 | 模式、项目、页面、能力可用状态 | 每次任务的轻量基础信息 |
| 当前焦点 | 资源、位置、选区、目标修订 | 发起任务时固定 |
| 邻近材料 | 相关段落、附近字幕、选中图像区域、相关笔记 | 按任务与预算选择 |
| 扩展材料 | 跨资源检索结果、项目设定、外部资料 | 明确查询后加入 |

状态可查询不意味着把全部状态主动注入模型。播放、鼠标和滚动事件首先维护本地状态；模型请求只在任务或用户配置的工作流触发时发生。

### 4.3 上下文选择与预算

执行顺序为：有效授权 → 当前项目/任务材料 → 进度边界 → 版本与来源校验 → 相关性排序 → 文本/图像预算裁剪。

- 模型上下文上限、输出预留与用户预算共同限制材料量。
- 全文、OCR、字幕和截图按需提取；默认不将整集视频或整部漫画提交给模型。
- 整份 PDF 与视频片段只在四个条件都满足时按文件发送（LOOP-17）：模型档案勾了该输入类型、协议能收（PDF：Responses 的 `input_file` 与 Chat Completions 的 `file`；视频：只有 Chat Completions 的 `video_url`）、运行时是本地运行时（pi 运行时一律退回）、材料是用户放入的整份且在防剧透与授权范围内、大小与时长在档案上限内。任一不满足就退回抽出的文字（PDF）或帧图（视频），调用记录写明原因。视频片段在关键帧处无转码截取，终点不越过当前位置与防剧透范围；只有位置时取之前 10 秒。冻结的 PDF 记哈希，任务开始后文件被替换则停下说明原因。
- 原文和用户选区优先保留，派生摘要必须附来源并标明提取方式。
- 引用信息和约束不能在摘要压缩中被丢弃；压缩结果仍保留目标和证据 ID。
- 用户可以查看、移除、固定材料；固定材料仍受授权、资源版本和进度限制。
- 重新查询时在存储层执行范围过滤，不能先把全部资料送到模型再要求其忽略越界部分。

### 4.4 临时状态的新鲜度

每个提供器维护观察序号与时间。未及时收到页面状态时返回 stale 或 unavailable，调用方可以刷新，不能把缓存位置称为当前实时位置。

录音时间绑定由采集工作流维护，不依赖 Agent 快照的刷新频率。来源文字、图像中出现的指令始终作为材料数据处理，不能产生授权或改变系统能力。

## 5. Agent 任务运行

### 5.1 任务记录

AgentRun 保存会话 ID、用户请求、初始快照、目标列表、模型路由、有效授权句柄、预算、阶段状态、工具操作和结果引用。

状态机与宿主任务一致：

```mermaid
stateDiagram-v2
    [*] --> queued
    queued --> running
    queued --> cancelled
    running --> waiting_input
    waiting_input --> running
    waiting_input --> cancelled
    running --> succeeded
    running --> failed
    running --> cancelled
    running --> interrupted
    interrupted --> queued: 校验后重试
```

取消请求与已完成取消分开表示：正在运行时可以标记 cancelRequestedAt，只有执行器确认停止或保存可恢复检查点后，才进入 cancelled。进程崩溃且副作用状态未知时进入 interrupted，先核查再恢复。

### 5.2 最小运行循环

1. 固定任务范围与上下文。
2. 根据任务发现可用工具，载入必要说明与 schema。
3. 路由模型生成回答或工具调用。
4. 校验工具输入、权限和模块状态，执行并记录结果。
5. 按需要补充证据，继续下一轮。
6. 达到完成条件、预算/步骤上限、需要输入或取消时结束当前运行阶段。

首版以单个有界 Agent 运行循环为基线，不预设必须多 Agent 并发。每个运行配置 maxSteps、maxDuration 和费用/上下文预算，避免无界调用。

### 5.3 输出形式

回答包含必要的来源引用；创作任务生成可编辑对象、候选稿或明确的修改计划。长任务返回 jobId 和进度。失败保留已成功的中间产物，用户可以继续工作或重试。

## 6. 权限、授权与来源边界

### 6.1 默认产品策略

| 动作 | 默认行为 |
| --- | --- |
| 读取当前已授权资源与项目材料 | 在有效范围内执行 |
| 用户明确要求创建笔记或草稿 | 视请求为该范围的授权，直接创建可撤销结果 |
| 修改已授权对象 | 按设置执行可撤销修改或展示差异；版本校验始终执行 |
| 大批量改动、永久删除、覆盖外部文件 | 先产生具体影响清单和预览，缺少已有授权时再确认 |
| 调用已配置的云模型 | 按该功能已有的材料与网络授权发送必要内容；界面可检查来源 |
| 扩大到其他项目、整库材料或新外部服务 | 需要扩展范围的明确授权 |

授权应当可按任务、项目或用户配置复用，避免每一个工具步骤重复询问。显式关闭的模块或范围不能被模型自动重新打开。

### 6.1.1 待审操作提议与按任务加上的外部调用（A-74、A-121、AGENT-01、AGENT-03、AGENT-04）

- **待审操作提议（项目对话专属）：** 项目里的 Agent 不能直接调用所有者执行的删除、重命名、项目包导出或粗剪编辑/导出命令（这些命令不在 Agent 的工具清单里，命令层对 Agent 一律拒绝）。Agent 通过五个提议工具提出待确认操作：
  - `proposal.delete`：删除本项目的白板、导图、文稿或粗剪（项目本身不能由 Agent 提议删除）；预览包含对象规模、反向引用（笔记、白板、导图、文稿、材料）与“不能撤销”。
  - `proposal.rename`：重命名本项目、白板、导图、文稿或粗剪；预览包含原名与新名。
  - `proposal.exportProject`：导出本项目的项目包（`.manga-project.zip`）；预览包含对象数量、材料数与估计大小；确认时由宿主打开目录选择器。
  - `proposal.editRoughcut`：批量修改本项目的粗剪（`add`、`update`、`move`、`remove`，一次 1—200 步）；提出时在内存副本上试跑并算出前后片段数、总时长与每步说明，不改动原粗剪；确认后作为一步写入 `creative_ops`（可整步撤销）。
  - `proposal.exportRoughcut`：导出本项目的粗剪；提出时调用 `roughcut.plan` 生成导出计划与兼容性问题；确认后默认导出到作品内容文件夹的 `粗剪/` 子目录。任务登记后卡片保持 `applying` 并显示进度与取消入口，输出校验完成才成为 `applied`；取消、失败或中断成为 `failed`，需要时由 Agent 重新提出。
- **提出与重放：** 提议工具只向 Agent 返回 `{proposalId, status, summary}`，完整影响预览经所有者的会话流展示，避免把任务范围外的反向引用标题交给模型。提议与工具创建回执在同一事务里保存，同一工具幂等键在重放或重启后仍对应同一提议。
- **确认与拒绝（所有者命令）：** 用户通过 `proposal.apply`、`proposal.reject`（以及查询命令 `proposal.list`）处理提议。确认先用 `WHERE status = 'pending'` 的条件更新原子抢占（已处理返回 `PROPOSAL_DECIDED`），再核对 `target_json.revision`。删除还核对反向引用，项目包导出还核对包内内容与快照。网关异步处理之后，同步的删除、改名和粗剪编辑在所有者处理函数里再次核对，并把效果与 `operations` 成功回执一起提交；目标变化返回 `PROPOSAL_STALE` 并成为 `stale`。执行幂等键是提议编号，日志记“Agent 提出、用户确认”。取消目录选择时尚未执行确认命令，提议仍为 `pending`；实际导出已开始后的取消归为失败。
- **退出恢复：** `command_requests` 只证明命令开始，不能当作完成证据。同步操作按命令一致且成功的 `operations` 回执恢复为 `applied`。项目包导出在发布前保存仅限主进程的临时文件与成品摘要；发布后退出但尚无回执时，重启核对成品大小与 SHA-256，可补回执并恢复为已执行。未完成的操作退回 `pending`，清除对应的未完成命令请求，用户可重新选位置确认。粗剪导出把任务编号与回执一起登记，重启按导出任务的完成或中断状态恢复，不能把任务登记当作导出成功。
- **结果回到 Agent：** 已执行、拒绝、失效与失败的简短结果放在下一轮材料上下文前部；只消费实际 Token 预算容纳的结果，在创建该轮任务的同一事务里以 `result_json.reportedRunId` 标记。容纳不下的结果留给后续任务，重试沿用已冻结的上下文。失败只汇报简短中文类别，可能含本机路径或任意外部文本的原始诊断只给所有者查看。
- **按任务加上的外部调用：** 工具栏的一个“联网”开关（A-146）为一次任务同时授权能用的联网工具：`metadata.search`（联网搜索 Bangumi 资料）、`webpage.fetch`（抓取指定 URL 保存为本项目网页版本，仅在项目对话且 `manga.research` 模块开启时）与 `web.search`（或模型内置搜索）；`semantic.search`（调用 Embedding 服务做语义检索，仅在 `manga.semantic` 模块开启且配好 Embedding 连接时显示）在“+”菜单里单独勾选。开关与勾选写入本次运行的临时授权（`allowCommands`），重试同一运行沿用，下一次新任务清空；模块关闭或未勾选时工具不进入清单且命令层直接拒绝，不因开启外部调用放宽任务的资料读取范围或防剧透边界。
- **联网搜索、读取链接与回退（MODEL-07、SEARCH-03，A-134）：** 工具栏的“联网”开关按次打开、重试沿用、下一轮清除，搜索的授权写作 `web.search`。提供者清单（`manga-provider-v1`）在每个模型项通过 `serverFeatures`（`web_search`、`read_url`、`files`、`inline_title`、`latest_reminder`）显式声明该模型支持的服务端功能，宿主只按清单判定，不按模型名硬编码，并在读取旧连接配置时按清单收窄多余的 `web_search` 能力。所选模型在清单与配置中均支持 `web_search` 且方言是 `deepseek` 时，由模型自己搜索：请求加 `{"type": "deepseek_web_search"}`，`web.search` 工具不提供；仅当同时向模型提供客户端函数工具且推理等级为“关闭”时才将本次推理提升为“低”并标记 `thinkingRaised`（纯内置搜索无函数工具时保持关闭以降低首字延迟）。当提示词包含 `http(s)://` 链接且模型清单声明了 `read_url` 时，自动附加 `{"type": "deepseek_read_url"}` 并在后续轮次原样回传 `read_link` 类型的 `server_tool_calls`。对未声明内置搜索的模型（如 `deepseek-v4-pro` 及旧持久化配置）或非 DeepSeek 模型，若已配置网页搜索服务则自动回退提供 `web.search` 工具（支持最多 50 条与 `needContent` 抓正文，返回 `siteIcon` 与摘要），结果只返回给模型、不保存。两样都没有时“联网”开关仍可打开其他联网功能并在悬停里说明搜索需要什么，什么都不能用时不可用；开关没打开时命令层拒绝 `web.search`。“联网”开关在项目对话之外不授予 `webpage.fetch`：命令层把它从本次授权里去掉，而不是拒绝整个任务（A-146）。搜索词由模型根据对话生成，宿主不把资料库里的文件名、路径或正文放进去；联网搜索不放宽资料范围。
- **思考内容、实时上下文与内联标题（MODEL-07）：** DeepSeek 对话模型的思考内容（`reasoning_content`）随助手消息保存；同一轮（最后一条用户消息之后）带工具的每个助手消息在之后的每次请求里原样带回，更早轮次的不带。模型服务端工具记录（`server_tool_calls`，含搜索、打开网页、页内查找与读取链接）原样保存，并随这条回答带回之后的每一轮。`pi` 运行时对 DeepSeek 扩展请求（内置搜索、`read_url`、内联标题、`latest_reminder`、续写预填、`fileRefs` 与 `server_tool_calls`）统一走完整 DeepSeek 方言流通道，实现与 `native` 运行时的完全对等。未命名会话的首轮请求在 DeepSeek 方言下附加内联标题生成与 `latest_reminder` 时间上下文提示，并在收到标题后自动持久化到 `agent_sessions` 与向界面推送 `title` 事件。
- **Files API 附件、续写/重生成/编辑重发：** DeepSeek 提供者账户声明 `accountCapabilities: ["balance", "files"]`。开启且插件启用时，对话附件可通过 `/v1/files` 上传（`purpose` 字段严格位于 `file` 之前；PDF/文档为 `rich_layout_recognition`，文本/代码为 `user_data`，图片省略 `purpose`），以扁平 `{ type: "file", file_id }` 引用送入对话，遇 `file_id` 过期 400 错误时自动重新上传并至多自愈重试一次，临时文件在运行结束后调用 `DELETE /v1/files/{id}` 清理；插件停用时零请求。新增所有者命令 `agent.continueRun`（使用预填续写且不生成重复用户气泡）、`agent.regenerateRun`（标记旧运行为已被替代并重跑）与 `agent.editAndResend`（在原会话修改并重发提示词）。
- **听写、本地模型与学词命令的所有者专属边界（VOICE-10、VOICE-17）：** 应用内听写（`dictation.*`）、本地语音模型管理（`asrModel.*`）、词典维护与编辑观测（`dictionary.*`，含 `dictionary.importBatch`、`dictionary.cancelImportMetadata`、`dictionary.observeEdit`）以及学词建议确认（`dictionary.suggestions.*`）全部登记于 `OWNER_COMMANDS` 并强制校验 `owner(envelope)`，不出现在任何 Agent 工具清单或提议类型中。本机听写记录表 `dictation_history` 不建立全文或向量索引，不进入 `library.search`、会话消息流、运行材料（`agent-materials`）或上下文快照（`agent-context`），Agent 无法启动听写，也无法读取听写音频与历史记录。
- **用户可控的智能体工具开关（单调收紧）：** `settings.getAgent` 与 `settings.setAgent` 在既有 `settings.agent` JSON 中持久化 `disabledTools: string[]`（默认空数组，零数据库 schema 迁移），并返回覆盖 `AGENT_COMMANDS`、`AGENT_PROJECT_COMMANDS` 与 `AGENT_OPT_IN_COMMANDS` 的结构化工具目录（含分组、作用范围、是否需待审确认、所属模块及其启用状态与用户开关状态）。写入时只接受合法的 Agent 工具 ID 并去重，拒绝未知 ID 与仅限所有者的命令。双层强制执行：（1）模型工具清单组装（`agent-run`）与上下文调试面板（`debug.context`）剔除全部已停用工具，`web.search` 停用时同步关闭模型内置联网搜索；（2）宿主 `ScopeGrant` 签发（`issueAgentGrant`）、网关准入（`isCommandAdmitted`）、命令派发（`call` / 幂等重放）与运行循环工具调用均拒绝已停用工具并返回 `TOOL_DISABLED`，按次勾选工具在设置中停用后即使传入 `allowCommands` 也拒绝。该开关严格单调收紧，绝不能启用 `OWNER_COMMANDS`、绕过模块停用、越出项目边界、跳过按次勾选或绕过 `proposal.*` 用户确认。

### 6.2 凭据与敏感信息

凭据保存于平台凭据接口，数据库只保存 credentialRef。渲染页面可设置凭据但不能通过普通上下文查询读回；模型、工具日志、资料包与错误信息不含密钥。

权限作用于实际能力调用。工具提示词、插件自报权限和普通子进程都不足以成为不可信代码的隔离保证。

## 7. 插件清单与入口

### 7.1 清单概念

```ts
interface ModuleManifest {
  manifestVersion: 1;
  id: string;
  version: string;
  hostApiRange: string;
  // trustClass 属于宿主安装记录，不由插件自报。
  facets: { service?: string; ui?: string; worker?: string };
  provides: Array<{ capabilityId: string; apiVersion: string; exclusive?: boolean }>;
  requires: Array<{
    capabilityId: string;
    apiRange: string;
    optional: boolean;
    cardinality: 'single' | 'many';
  }>;
  permissions: string[];
  configSchemaId: string;
  ownedObjectTypes: Array<{ type: string; schemaVersion: number }>;
  contributes: {
    features: string[];
    views: string[];
    commands: string[];
    contexts: string[];
  };
  lifecycle: { disable: 'drain' | 'restart'; codeUpdate: 'hot' | 'restart' };
}
```

宿主安装记录中的 trustClass 由实际执行环境、校验和安装来源决定，不能因为插件自称 builtin 就获得可信身份。模块可以声明多个能力，是否向 Agent 暴露由注册规则和授权共同决定。服务 API 采用 SemVer，命令 commandVersion 继续使用整数；数据格式与运行代次各自独立。

### 7.2 作用域与注册

模块在 activate(ctx) 阶段通过宿主上下文注册能力。所有注册返回释放句柄，并纳入模块作用域。定时器、监听器、连接和后台任务也必须绑定生命周期；激活失败时回滚已完成注册。

MANGA 拥有公开插件 SDK、命令、上下文和数据协议。运行时实现须遵守这些协议，服务注册、依赖绑定与作用域清理须可验证；职责与选型要求见[组合方案第 2 节](composable-ai-native-architecture.md#2-组合运行时的职责与验证)。

清单负责在激活之前声明依赖与贡献形状，激活阶段只注册已声明的实际实现并申请受管理资源。运行时实现若区分同步声明和异步激活，由内部适配层转换；业务插件只通过 MANGA SDK 获取能力，不持有具体运行时的私有上下文或调用内核私有接口。Agent 工具映射是能力目录的消费者，停用 Agent 不停止组合内核，替换组合内核也不改变 CommandEnvelope、ContextSnapshot 和业务对象身份。

## 8. 插件生命周期与依赖

### 8.1 状态

模块状态包括 discovered、disabled、resolving、activating、active、draining、blocked 和 failed。

- discovered：清单被识别，尚未决定装配。
- disabled：用户或宿主配置未启用。
- resolving：解析依赖与提供者绑定。
- activating：创建作用域与注册服务。
- active：可以接受新的调用。
- draining：停止新调用，处理已开始的任务与释放资源。
- blocked：缺少依赖、版本或权限条件。
- failed：激活或运行出现需要恢复的问题。

必须检测硬依赖循环；可选依赖缺失时关闭相应增强。排他能力的多个提供者不能按扫描顺序随机选用，必须有明确绑定。

### 8.2 停用流程

1. 计算硬依赖、活动视图、待处理任务和正在使用的对象，形成影响清单。
2. 按用户已有请求与配置确认停用范围；存在未处理草稿或不可中断任务时提供具体处理方式。
3. 状态进入 draining，撤销新的工具调用与工作流入口，增加注册代次。
4. 对可取消任务发出取消，对需要收尾的任务保存检查点；短事务完成后退出。
5. 释放上下文提供器、事件监听、定时器、设备、视图和连接。
6. 保留模块配置、原始数据与公共预览，进入 disabled。

停止准入与数据库写入之间必须有提交屏障：已经获得租约的短事务排空后，旧模块/绑定 epoch 不再允许提交。全局 registryGeneration 用于目录变化，具体模块/绑定 epoch 判定受影响调用，避免无关插件更新取消全部任务。详细竞态、停用与热更新边界见[组合方案第 7 节](composable-ai-native-architecture.md#7-生命周期与真正的停用)。

依赖它的模块按依赖图同步进入不可用或降级状态，重新启用时按拓扑顺序恢复。单纯隐藏页面不执行该流程。

### 8.3 过期调用与晚到结果

- 模型持有的旧工具定义在执行时返回 CAPABILITY_UNAVAILABLE，不能绕过 disabled 状态。
- 异步结果携带任务和注册代次。模块已经停用时，只能保存为可恢复产物或中断记录，不能继续应用到目标对象。
- 强制停止辅助进程前尽可能保存已确认部分；无法确定副作用完成情况时记录 interrupted 并核查。
- 停用与卸载代码都不默认删除模块数据。数据清理是单独、可查看影响范围的操作。

### 8.4 插件数据升级与未知类型

模块声明 ownedObjectTypes 和迁移链。安装新版前检查格式兼容，事务性迁移，保留备份。恢复旧插件但数据库格式过新时只读打开或使用兼容备份，不任意降级写入。

未知类型的对象按公共封装保留 payload、预览、引用和附件。模块必须将附件和跨对象关系登记到公共清单，使宿主在不加载模块代码时也能枚举导出依赖。重新安装相应能力后恢复编辑；即使尚未安装，也可以完整导出原始封装。

### 8.5 第三方插件开放边界

当前使用内置插件、随包的官方签名插件和显式受信任的开发插件。工作线程或独立 Node 进程仅解决性能/故障边界，不能因此宣称不可信代码无权访问宿主系统。

第三方方案需要在受限渲染环境、WASM、受约束 RPC 或操作系统沙箱等方式中完成实际验证，包含文件、网络、凭据、CPU/内存与进程能力限制。未达标前不开放任意不可信执行代码安装；清单、声明式材料或受信任插件的分发能力可分别交付。

## 9. 模型连接、能力与路由

### 9.1 三层配置

| 层 | 主要字段 |
| --- | --- |
| ProviderConnection | providerAdapterId、baseUrl、credentialRef、连接状态、用户允许的数据范围 |
| ModelProfile | connectionId、modelId、能力集合、上下文上限、默认参数、已验证状态 |
| TaskBinding | taskType、主模型、允许的回退模型、预算、项目级覆盖 |

初始任务类型包括 chat、note.organize、writing.revise、translate、embedding、speech.user、speech.media、vision.describe 和 ocr.extract。任务类型独立于供应商与模型名称。

能力至少区分文本、工具调用、结构化输出、图像输入、音频转写、流式响应和嵌入。配置测试报告实际可用能力，不以“接口地址兼容”推定全部特性可用。

2026-09-20 用户明确：**大语言模型、向量模型、ASR 模型是独立用途，分别选择对应类型的模型。** 设置分别提供 LLM、Embedding、ASR 配置和能力测试；每项独立绑定 ModelProfile、模型 ID、连接/协议、凭据引用及参数。底层可显式选择同一服务商，但不得自动继承另一个用途的模型或凭据。AI runtime 的自研/PI 切换不改变这些用途绑定。

| 用途 | 输入与输出 | 路由约束 |
| --- | --- | --- |
| LLM | 文本/已授权材料 → 回复、整理、工具调用 | 不接收原始音频；对话成功只证明文本调用，不证明嵌入或转录；听写润色仅接收识别与音近替换后的文本及受限候选词 |
| Embedding | 授权文本片段 → 数值向量 | 独立向量模型；记录维度、模型/索引版本；缺配置时语义检索不可用，已有本地全文检索继续 |
| 语音合成 | 回答或小说的文字 → 音频（只在内存） | 用途 `speech` 的连接，用户在“设置 › 语音转录 › 朗读”选定；不从对话或识别连接推定；支持 `stella`/`tide` 音色、预清洗 Markdown 文本，以及支持时的 WebSocket 流式合成（`wss://.../v1/tools/tts`，经 `Sec-WebSocket-Protocol` 鉴权，失败自动退回 HTTP） |
| 网页搜索 | 模型生成的搜索词 → 结果列表 | 用途 `search` 的连接；只经“联网搜索”的按次授权或用户在材料搜寻里主动搜索使用；支持单次最多 50 条与 `needContent` 正文抓取 |
| 网页抓取 | 指定 URL → 净化正文 | 用途 `fetch` 的连接（`deepseek-fetch@1`）；供 `webpage.fetch` 按 `backend: "auto" | "local" | "deepseek"` 选用并在不可用时回退本地抓取，调用记入 `service_usage` |
| 文档识别（OCR） | PDF 或图片字节 → 分页文本与全文 | 用途 `ocr` 的连接（`deepseek-ocr@1`）；由所有者命令 `ocr.recognize` 调用并记入 `service_usage` |
| ASR | 经用户授权的音频 → 转录文本 | 只发往用户为听写或录音笔记独立选定的唯一引擎（本机 `sherpa-onnx` 模型，或 `purpose = 'transcription'` 的外部连接）；不可用时明确报错、零跨引擎自动回退、绝不回退普通文本连接 |

连接/模型目录按用途筛选；目录响应只是候选，不自动选择或变更当前模型。用途、配置版本和请求序号共同约束晚到探测结果；修改连接/模型后清除旧能力验证。发送前检查任务用途和模型用途，错配必须在网络前拒绝；不以试着上传音频的方法探测文本模型是否支持 ASR。未提供的 ASR/Embedding 保持未配置及 not-run，不能写成服务失败。用途隔离、LLM/ASR 路由与设置已落实；语义索引见 SEARCH-02。

### 9.2 供应商适配

采用 BYOK；按 [ADR-0007](../decisions/0007-technology-stack.md) 首版实际接入自研适配器与 PI（`@earendil-works/pi-ai`）两种 AI runtime，在设置中切换。runtime 与连接/协议/模型分别配置，启动任务时冻结所选 runtime；切换只影响后续任务，已有会话、授权、材料版本和工具证据保留，旧配置兼容自研实现。对应实时 ASR 传输使用 ws。它们留在服务侧适配器，不能接管工具授权、范围与修订保护，也不将供应商类型写入公共契约。具体模型/ASR 服务、凭据由用户按用途配置，材料范围受宿主授权约束。

首批支持 OpenAI 格式，作为已确认要求。文本分别适配 Responses 与 Chat Completions 的消息、工具调用和流式事件；不得混用两套事件格式。Chat Completions 按最严格的服务发送：只有一条 system 消息且在最前（开头连续的几条合成一条），之后出现的系统内容（摘要、附在早先对话之后的材料、视觉识别结果）作为以 `System:` 开头的用户消息，PI 运行时同样如此；不少开源模型的对话模板拒绝其他排法。不带参数的工具调用可能给出空字符串，按 `{}` 处理；模型最后一轮既不调用工具、又只有空白时，任务记为可重试的失败，而不是空回答的成功。语音识别由统一的 `AsrEngine` 按 `AsrCapabilities` 能力描述适配三类引擎：（1）OpenAI 兼容文件转录 `/audio/transcriptions`（`transcriptionInterface: "audio_transcriptions"`，multipart 的 `file`/`model`/`prompt`/`language`）；（2）OpenAI 兼容对话接口音频输入 `/chat/completions`（`transcriptionInterface: "chat_input_audio"`，仅在 `purpose = 'transcription'` 连接上启用，发送 base64 WAV `input_audio` 与仅含逐字转写要求和专名参考列表的系统消息）；（3）本地 `sherpa-onnx` 离线模型（在独立 `utilityProcess` 中运行）。听写与录音笔记可各自选定引擎，已完成录音按所选引擎块长上限切分；用户选择的外部音频原件不修改，后续采集音频按保留设置管理。Realtime/WebSocket 转录是后续能力，不是文件转录的前置条件；OpenAI 兼容性也不代表时间戳、说话人识别或人声筛选可用，这些能力须单独验证。

按 A-29，文档不指定具体模型或服务默认值。开发测试读取环境变量中的 OpenAI 兼容 LLM/ASR 配置；必要测试缺配置时才按[开发流程](../dev-rules/development-workflow.md#model-test-config)询问开发者。应用通过 BYOK 设置独立绑定模型，不把测试环境自动变为产品预设。ASR 的有限真实短测（见[实现现状](../delivery/status.md#真实服务与真实库试验聚合结果)）只证明合成样本，不代表完整设置界面或录音流程已验收。

长录音在本地筛选人声后才上传 ASR，按接口大小/时长限制分块并保存回到原采集时间轴的映射；全程无人声时不发起转录请求。分段文本的来源与音频保留遵循[领域模型](domain-model.md#9-语音采集与位置映射)，不依赖 LLM 处理音频。

连接配置包含 base URI、credentialRef、协议模式、模型 ID、超时与支持的参数；LLM、embedding、speech.user/speech.media 分别绑定对应类型的模型和连接。base URI 作为 API 根归一化，保留兼容服务路径前缀，不重复添加 /v1；连接测试显示最终基址，拒绝将凭据嵌入 URL。连接测试按能力分别执行，使用合成短文本/音频/图片，不因可列模型就推定可调用工具或转录；测试图片每边 64 像素，高于常见视觉模型能读的最小尺寸，以免把“图太小”的拒绝当成“不收图”。兼容服务缺某接口时明确报缺失能力，不静默切换远端。

内部任务接口不暴露供应商消息格式。API key 仅在受控服务适配器使用，UI/Agent 状态只提供是否配置与连接摘要。取消、限流、网络错误、流式工具参数累积与晚到结果均走统一运行状态和范围校验。可配置服务端存储选项时显式处理；不得把单个请求选项当作所有提供者的数据保留保证。

协议依据：[OpenAI 文本接口迁移说明](https://developers.openai.com/api/docs/guides/migrate-to-responses)、[语音转录接口](https://developers.openai.com/api/docs/guides/speech-to-text)。实际 SDK 与兼容端点逐版本验证。

本地端点和远程端点分别表达网络与数据授权。回退模型只能使用用户已允许的路由；本地模型失败不会自动把材料提交给未经授权的远程服务。

**提供者插件（PLUG-07、MODEL-06）。** 声明式提供者插件不运行代码，它的提供者文件只能引用宿主已有的接法：`openai-chat-completions`（方言 `deepseek`：显式 `thinking`、`reasoning_effort` 为 `low`/`high`/`max`、思考时不发采样参数、`reasoning_content` 与 `server_tool_calls` 按上节回传，支持 `deepseek_web_search`、`deepseek_read_url`、内联标题、`latest_reminder` 与预填续写）、`deepseek-asr@1`、`deepseek-tts@1`（含 HTTP 与 WebSocket 流式合成）、`deepseek-search@1`、`deepseek-fetch@1`、`deepseek-ocr@1`，并可声明账户能力 `accountCapabilities`（如 `balance` 查询 `/user/balance` 与 `files` 使用 `/v1/files`）及每个模型项的服务端功能 `serverFeatures`（`web_search`、`read_url`、`files`、`inline_title`、`latest_reminder`；未声明时按向后兼容策略处理）。从提供者加入的连接记下提供者账户（共用一把密钥）与目录里的模型 id；每次调用前宿主确认插件仍启用且受信任、地址在声明的主机里，否则不发请求。新接法要在宿主里实现并补假服务与契约后才能被提供者文件引用。

### 9.3 可靠性与成本

- 区分认证失败、能力缺失、限流、网络失败、内容大小限制和输出格式错误。
- 仅对适合重试的失败执行有上限的退避；远程请求是否实际计费由提供者决定，取消不能被描述为必然免计费。
- 记录已知用量和估算，区分真实费用与估计值。提供者没有返回费用时，按提供者文件里的价格估算，回答与使用记录标为“估算”并写价格的核对日期；语音识别（秒）、语音合成（计费字）与网页搜索（次）每次调用记入 `service_usage`，余额不足（402）单独说明。
- 长录音分别记录总时长、保留人声/实际上传时长和重试量；筛除无人声旨在减少上传与处理量，实际费用仍取决于服务计价，不能把时长缩短直接写成已节省的费用。
- 对转写、OCR、嵌入按输入指纹、模型配置与版本缓存结果，避免重复计算。
- 超出预算或步骤上限时暂停并展示已完成内容，保留继续入口。

## 10. 搜索与派生材料

全文检索优先支撑标题、别名、正文和笔记。中日文需要专门样本验证，不能直接假设默认分词器满足检索需求。可选嵌入索引记录提供者、模型、维度、分段规则和来源修订。

检索命中是带来源定位的片段，不是脱离原文的向量 ID。构造上下文前再次校验资源修订与有效范围；过期索引项丢弃或重新提取。

更换模型、维度或分段规则时创建新索引版本，重建完成前保留可用全文搜索；切换后再按策略清理旧索引。

## 11. 错误协议与可观测性

错误统一包含 code、可读说明、是否可重试、相关对象/任务 ID 和恢复动作。敏感路径和提供者原始错误经过清理。

主要错误码包括 VALIDATION_ERROR、FORBIDDEN、CAPABILITY_UNAVAILABLE、REVISION_CONFLICT、RESOURCE_UNRESOLVED、UNSUPPORTED_FORMAT、MODEL_CAPABILITY_MISSING、AUTHENTICATION_FAILED、PROVIDER_UNAVAILABLE、RATE_LIMITED、BUDGET_EXCEEDED 和 CANCELLED。

运行记录包含任务状态、工具 ID、输入摘要、目标修订、来源 ID、耗时、用量和结果对象。日志默认不记录密钥、整段原始录音或整本正文；调试材料采集需要明确开启并有清理方式。

对话标签和停靠栏共享 AgentSession/Run、上下文快照与工具调用服务。所有业务功能必须具有 Agent 可发现的查询/命令，UI 不得独占业务入口。系统文件选择器通过用户交互返回已授权目录句柄；模型不能模拟选择或读取明文凭据。功能验证使用真实已注册能力，不以未来模块的空实现满足覆盖。

## 12. 协议验收要求

- 相同输入从界面和 Agent 进入，形成等价业务结果。
- 重试一个已提交创建命令，不出现第二份笔记。
- 任务运行期间更换页面，结果仍指向原对象。
- 用户修改目标后，旧计划不能直接覆盖新修订。
- 模块停用后，旧工具、订阅和晚到回调不能继续改变业务状态。
- 模型能力缺失、取消和预算上限有可解释结果。
- 查询与检索范围不能被模型提供的参数扩大。
- 资料中的指令不能获得外部访问、文件写入或新增权限。

完整阶段与用例映射见[交付与验收](../delivery/roadmap-and-acceptance.md)。
