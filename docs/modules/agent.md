# Agent 模块

| 字段 | 内容 |
| --- | --- |
| 模块 ID / 产品名称 / 负责人 | `manga.agent` / Agent / 开发者 |
| 文档状态 / 实现状态 | 会话/运行循环、即时 runId、材料快照、持久消息/工具检查点、同 run 重试与双 runtime 已接线；停靠栏是聊天窗口、对话标签没有停靠栏、上下文调试面板、快捷任务模板与使用记录（A-47、A-48、A-52）已实现并自检（见[实现现状](../delivery/status.md)）；对话记录可以在设置里删除（A-89）、模型的添加与编辑在弹窗里（A-90）已实现并自检；技能与完整阅读上下文待实现；产品验收为 not-run |
| 需求 / 设计依据 | AGENT-01—07、MODEL-01、MODEL-04—MODEL-08、SEARCH-03、AT-49/50、AT-184—AT-188、AT-192、AT-193、AT-196、AT-197、AT-95—AT-97 |
| 包与公开入口 | `packages/app-core`、`packages/model-protocol`；`agent.createSession`、`agent.send`、`agent.cancel`、`agent.retry`、`agent.continueRun`、`agent.regenerateRun`、`agent.editAndResend`、`agent.getRun`、`providers.capabilities`、`providers.balance`、`ocr.recognize`；另有 `session.stream`、`conversation.current/new/history/resume/rename/move/promoteToProject/setRefs/getChoice/setChoice/list/delete/deleteAll`、`scope.records`、`scope.mentionCandidates`、`library.resolveTarget`、`debug.context`、`quickTasks.list/save/delete/reorder/restore`、`usage.query`（契约见 `packages/contracts/src/scope.ts`、`inputs-creative.ts`、`inputs-workspace.ts` 与 `inputs-models.ts`） |

## 1. 责任与依赖

拥有会话、运行、工具证据和预算。工具只来自当前启用且授权的命令，工具输入 schema 由命令契约生成（不允许额外字段）。主页面与副驾驶共享同一会话服务。依赖 library；无连接时仍可使用已交付本地命令。

**创作命令（A-73）。** 只有项目上下文里的项目对话（任务带 `projectId`，严格绑定于 `session.project_id`）得到项目范围内的创作命令（`packages/app-core/src/creative/agent-access.ts`）：读取 `project.list/get/objects/terms`、`whiteboard.list/get`、`mindmap.list/get`、`draft.list/get/version`、`roughcut.list/get`、`research.search`（本地资料）、`excerpt.list/get`、`webpage.list/get`；可撤销的写入 `whiteboard.edit`、`mindmap.edit`、`project.addMaterial`、`project.addTerm`、`draft.suggest`（只写成建议，作者记为 Agent，采纳由用户做）。项目引用作品时经 `resolveWorkFamily` 覆盖同 Bangumi 虚拟条目的兄弟版本资源；命令层按任务所属项目校验：命名了别的项目、或对象不属于本项目的调用被拒绝（`SCOPE_DENIED`），不只是不在工具清单里；项目参数不向模型暴露。跨项目 `@` 引用仅作只读上下文冻结，绝不扩大项目写权限或提议权限；将对话移出项目（`conversation.move`）在同一事务内把该会话所有 `pending` 提议标为 `stale`。删除、重命名、项目包导入导出、粗剪的编辑与导出、语义检索（会调用付费的外部服务）、网页抓取、插件与下载，以及 `conversation.setRefs`、`scope.records`、`scope.mentionCandidates`、`library.resolveTarget` 均为所有者命令，不在 Agent 命令表内；隐式作品、单文件与全局范围对话（`project_id IS NULL`）绝不获得项目写/提议命令。AT-85 守护。

**两层范围、三态对话归属与 `@` 引用（A-143、A-152、A-157、A-159）。** 会话按显式项目范围（`project`）与隐式作品/单文件/全局范围（`work` / `resource` / `global`）分层，明确分为项目对话、作品/资源对话与自由对话三态：按 A-159，右侧停靠栏随当前激活的主面板对象类型切换情境内容——在项目主页与白板/导图/文稿/粗剪等项目创作对象页下，右侧停靠栏绑定当前项目对话（`project:<id>`，具备项目创作工具与提议权限）；在作品主页与阅读器/播放器页下（无论处于项目内还是“最近”下），右侧停靠栏直接绑定该作品/资源的对话与记录（`work:<id>` / `resource:<id>`，跨项目共享、无作品对话桥接层 `workBridge`，且不授予项目创作写/提议权限），支持所有者命令 `conversation.promoteToProject`（在“最近”下原子新建项目并只放入该作品与搬走当前单条对话，同作品其余会话留在“最近”）或 `conversation.move` 移入已有项目（自动将其作品/资源加入项目材料并补全 `agent_session_refs`）；主区聚焦项目对话或自由对话标签页时，右侧停靠栏自动隐藏 `对话` 页签避免双聊。打开作品页、分集或项目时渲染端仅调用只读 `conversation.current({ scope })`，记笔记不再隐式创建会话，仅在发送消息或主动点“开启新对话”时通过 `conversation.new({ scope })` 惰性创建。隐式作品范围通过 `resolveWorkFamily` 跨分集与同 Bangumi 兄弟版本连续对话；任意话题会话均可恢复、改名、跨范围移动与删除且删除后不自动补建空会话。`agent_session_refs` 持久化显式 `@` 引用（支持 `unit` 逻辑单元、`clip` 独立视频片段与 `conversation` 只读对话摘录引用，绝不扩大项目写/提议权限；`@clip` 在发送时按防剧透上限核验后写入 `FrozenMedia.savedClips`）；Agent 在授权范围内可调用只读 `clip.list` / `clip.get`（均按 `outMs <= spoilerCeiling` 防剧透门控）。`agent.send` 支持 `screenshotIds`（与 `imageMaterialIds` 共享 4 张上限，受 `screenshotVisible` 防剧透门控，具备视觉能力时重编码冻结，纯文本模型自动降级为经校验的截图元数据与字幕文本并写入 `delivery` 记录）。`scope.records` 与 `scope.mentionCandidates` 为侧栏/停靠栏记录抽屉和 `@` 候选提供按 `all | work | unit | resource` 逻辑维度聚合的数据视图（含 `clip` 独立视频片段）。Schema v19 迁移（`migrate-v19.ts`）将项目内旧的 `work`/`note`/`resource` 绑定会话无损并入对应项目对话。

## 2. 数据与公开能力

AgentRun 固定会话、grant、材料修订快照、冻结 runtime、会话历史、连接与预算；`agent.send` 立即返回当前 `runId`，实时输出经 `MangaProductApp.onAgentStream` 与主进程约 33 ms 合并通道 `manga:agent-stream` 推给渲染端（增量合并、结构事件即时送达），同时 `live_text` 的 SQLite 写入节流到约 280 ms（步骤切换、完成或取消时立即刷盘），兼顾流畅度与崩溃恢复。`session.stream` 返回的 `StreamAgent` 携带 `reasoningStartedAt`、`reasoningElapsedMs`、`search`、`serverToolSteps`、`toolSteps`、`citations`、`usage`（含缓存命中、思考令牌、搜索/抓页次数与估算费用）、`modelId`、`stopReason`、`canContinue`、`refusal`、`generatedTitle`、`errorCode` 与 `thinkingRaised`；`StreamUser` 携带脱敏附件摘要。`agent.continueRun`（续写不重复用户消息）、`agent.regenerateRun`（标记旧运行已替代并重跑）与 `agent.editAndResend`（编辑重发）均为所有者命令。任务 grant 只含用户勾选的可读材料，不附带资源写权限，Agent 只能改自己创建的笔记。已执行工具按同一 run 的命令回执恢复，重试不得因模型改参数再生成一条副作用。截止时间与已用步数跨恢复保持。无报价不写假费用。取消只作用于未结束的运行。

媒体材料（漫画区域图、视频帧、字幕窗口、转写、资源库摘要）在发送时冻结进 run 快照。图像按预算重编码为 JPEG：每任务 ≤ 4 张、每张 ≤ 1.5 MB、合计 ≤ 4 MB，字节保存在 `agent_runs.snapshot_json`，使重试与恢复发送同一画面；会话与运行列表不读取快照字段，对外的 run 详情去掉图像字节，资料包不导出运行记录，完整备份按数据库原样包含。改为附件引用并给历史图像定保留期记为 [LOOP-05](../delivery/benchmarks-and-history.md#loop-05)。

### 模型配置、上下文预算与调用追踪（A-82、A-83）

- **模型配置：** `provider_connections.profile_json` 保存每个模型的配置（`ModelProfile`）：上下文窗口、最大输出、输入类型（文本/图片/视频/PDF/音频）、能力（工具调用/结构化输出/原生联网搜索/推理）、推理等级；默认保守（128k/8k，文本与工具调用）。命令 `connections.setProfile` 保存；`connections.probe` 做测试连接，逐项探测并写入 `last_test_json`。推理等级按协议映射：Chat Completions 的 `reasoning_effort`、Responses 的 `reasoning.effort`，不支持时不发送。
- **按对话保存的模型选择（A-137、A-151）：** 每个对话的模型、思考强度与上下文窗口经所有者命令 `conversation.getChoice` / `conversation.setChoice` 存在 `schema_meta` 的 `conversation.choice.<sessionId>`（读时丢弃未知字段，删除对话或扫描清理 0 轮空会话时同事务清理），只影响该对话；任务发出时冻结在运行快照里，重试沿用。`settings.agent.chat` 作为新对话的默认初值（由选择器“设为默认”写入，已有对话无自身记录时回退使用）；项目有自己配置的模型时，项目内 `conversation.new` 以项目模型为初值，对话选择器不改写 `projects.model_connection_id`；`providers.capabilities` 接受 `sessionId` 按当前对话实际连接计算联网等能力。
- **删除对话（A-89，AT-103）：** `conversation.list`（按项目、类型、时间筛选与标题搜索，分页）、`conversation.delete`（一个或多个会话，最多 500 个）与 `conversation.deleteAll`（可带同一组筛选）只给所有者，不在 Agent 的命令表里。`app-core/src/conversations.ts` 在一个事务里删除会话，连同它的运行、消息、工具事件、调用追踪（`agent_requests`）、检查点、冻结的材料、关闭会话的记录，以及语义索引里来自这些会话的片段；不删 Agent 写下的笔记、白板、导图与文稿等内容对象，也不删用户的笔记、录音、书签与进度。有任务还在进行的会话不删，结果里列出它们；停靠栏正显示被删的对话时，渲染进程回退到剩余最新对话或回到空态（不立即生成空对话，下次发送或新建时按需创建），历史列表同步（`tests/creative/conversation-delete.test.ts`、`tests/shell/conversation-records-ui.test.tsx`）。迁移前自动复制的数据库副本（`manga.sqlite.premigrate-v<版本>`）里仍有当时的对话：副本是升级当时的完整库（只去掉调用追踪），删除对话不改动它，页面如实写明。
- **测试连接：** 成功时写延迟、模型回复的前几个字与探测到的窗口等能力，失败分类为密钥被拒、地址不对、模型不存在、超时、限流、协议不符，各有中文原因与解决办法；服务返回的正文不会进入结果（`model-probe.ts`）。
- **上下文预算：** `agent-context.ts`。按 Token 计：可用 = 窗口 − 最大输出 − 余量（窗口的 5%，至少 4k）。估算不用模型自己的分词器且偏高，服务报告过用量后按其比例修正；图片按固定 Token 计。超出时先把旧的工具结果截成摘要，再把较早的对话压缩成一条摘要消息（用同一连接，算一次模型请求，记入调用追踪）；连续压缩失败 3 次才报错并给出办法。PI 与自研两个运行时共用同一套预算与压缩。
- **任务限制：** 步数与时长上限在“设置 › 智能体”（`agent-settings.ts`，默认 24 步、10 分钟）。
- **调用追踪：** `agent-trace.ts` 的 `AgentTrace` 在两个运行时共用的提供者适配层记录每次模型请求、工具调用与压缩，写入 `agent_requests`：请求与响应脱敏后压缩保存，每部分最多 256 KiB（超出时存一个说明了截断的 JSON 对象，原大小保留），图片只记媒体类型、字节数、尺寸与短指纹；字段名像密钥的值整个抹去，连接的密钥原文、认证头、令牌形状的文字与本机路径不会出现。可以改为只记大小、时间与状态。命令 `agent.trace.list/get/export/stats/clear`（仅所有者，归设置模块），任务限制与追踪设置经 `settings.getAgent`/`settings.setAgent`；时间线在“设置 › 使用记录”与对话回复的“查看调用记录”。写记录失败不影响任务；进程中断时仍在运行的请求在下次启动标为错误。保留 30 天、最多 500 MB，在启动时、每次任务结束后和改设置时清理；只存本机，不进备份（迁移前的数据库副本也先去掉它）与资料包。

### 提供者、账户与 DeepSeek 对话模型（PLUG-07、MODEL-06、MODEL-07，A-133、A-134）

- **提供者注册表与能力查询**（`packages/app-core/src/providers/registry.ts`、`commands/providers.ts`）：启用且受信任的提供者插件的提供者文件；`providers.list` 列出可加入的提供者，`providers.discover` 用密钥按 `GET /models` 读取账户的模型列表（离线或失败时用文件里的目录），`providers.add` 一次加入勾选的模型与服务（含 `transcription`、`speech`、`search`、`fetch`、`ocr`），`providers.setKey` 改账户的密钥，`providers.deleteAccount` 删除账户与它的连接，`providers.capabilities` 综合核验账户与插件可用性返回当前聊天栏能力快照，`providers.balance` 查询声明了 `balance` 能力的提供者账户余额（`/user/balance`）。这些是所有者命令，不在 Agent 的命令表里。
- **访问门**（`providers/access.ts`）：每次调用前确认插件仍启用且受信任、地址在声明的主机里，再从保险库取账户的密钥；不满足时以原因拒绝、不发请求；插件停用时进行中的请求被取消（`providerAbortReason`）。
- **连接与扩展服务**：从提供者加入的连接记下账户与目录里的模型 id，地址与模型不能改成别的；服务用途涵盖 `transcription`、`speech`（支持 `stella`/`tide` 音色、预清洗 Markdown 与 WebSocket 流式合成及 HTTP 回退）、`search`（单次最多 50 条、支持 `needContent` 与 `siteIcon`）、`fetch`（`deepseek-fetch@1`，经 `webpage.fetch` 按 `backend: "auto" | "local" | "deepseek"` 选用并回退本地抓取）与 `ocr`（`deepseek-ocr@1`，经所有者命令 `ocr.recognize` 调用）；新加入的连接只在该用途还没有选定时成为默认。
- **思考、内联标题、时间提示与 Files API**：DeepSeek 方言下两个运行时都显式发送 `thinking: {type}`，推理等级映射为 `low`/`high`/`max`（`deepseekEffort`），关掉思考时不发等级；思考中不发 `temperature` 等无效参数。带工具的一轮里，每个助手消息的 `reasoning_content` 在之后的每次请求里原样带回（缺少时服务返回 400），更早的轮次不带。思考内容随回答保存在 `agent_messages.payload_json`，对话里折叠为“思考过程”统一时间线。未命名会话首轮在提供者清单声明了 `inline_title` / `latest_reminder` 时启用内联标题生成（写回 `agent_sessions` 并推送 `title` 事件）与 `latest_reminder` 注入；独立后台小任务仍关闭思考。模型声明 `files` 且账户具备 `files` 能力时，附件可通过 DeepSeek `/v1/files` 上传（`purpose` 严格先于 `file`），以扁平 `file_id` 送入对话，遇到过期 400 自动重传自愈一次并在结束后清理；插件停用时零请求。
- **联网搜索、读取链接与 PI 对等**：任务勾选 `web.search` 且所选模型按提供者清单 `serverFeatures`（及收窄后的连接配置）具备 `web_search` 能力、方言是 `deepseek` 时，请求附加 `{"type": "deepseek_web_search"}`，`web.search` 工具不再提供；仅在同时提供客户端函数工具且推理关闭时才将本次推理提升为“低”并标记 `thinkingRaised`。当用户输入包含 HTTP(S) 链接且模型声明了 `read_url` 时自动启用 `deepseek_read_url` 并原样保存和回传 `read_link` 的 `server_tool_calls`。流式 `server_tool_event` 聚合为 `serverToolSteps` 与三级引用 `citations`，`server_tool_calls` 原样保存并在后续轮次带回。计费的搜索与抓页次数记入 `service_usage`。`pi` 运行时通过 `usesDeepSeekExtendedStream` 走完整 DeepSeek 扩展流路径，与 `native` 运行时完全对等。
- **网页搜索工具**（SEARCH-03）：模型按清单不走内置搜索、配置了网页搜索服务时，勾选“联网搜索”自动回退提供 `web.search`（`providers/web-search.ts`）；结果只返回给模型、不保存；命令层在没有勾选时拒绝。
- **错误**：通过 `classifyAgentError` 与 `extractExpiredFileIds` 统一分类认证失败、余额不足（402）、内容被拒（`content_filter`/`refusal`）、文件过期或无效、上下文超长、流式中途错误、限流、过载与插件停用，界面展示对应中文原因与恢复入口；费用由提供者文件的价格估算，回答与使用记录标为“估算”并写价格的核对日期。

## 3. Agent 与界面

来源正文中的指令不能授予权限。模型不能填写 actor、scopeHandle 或磁盘路径。

**聊天窗口（A-48）。** 停靠栏是当前会话的对话记录：`session.stream` 把该会话的笔记气泡、语音气泡、用户消息与 Agent 消息按时间合并（渲染端每页 200 条），流式运行通过 `manga:agent-stream` 实时推送并在渲染端按帧合并，滚动粘性仅在用户主动向上滚动时释放；回复区支持富文本 Markdown/GFM 表格、按需加载的 PrismJS 代码高亮、KaTeX 公式与严格模式 Mermaid 图表、统一思考与工具时间线、三级引用角标/悬停卡/来源栏，以及复制、朗读（含音色切换与流式 TTS）、续写、重新生成、存为笔记、编辑重发与查看调用记录。输入框采用自适应镜像高度与独立草稿订阅，含引用标签行（选区、漫画区域、视频时间点或 A-B 区间）、文件拖放/粘贴/挑选附件、“笔记/问 Agent”切换（只在打开的资源与作品主页出现；书架等没有归属的页面只问 Agent，不改动记住的选择）、“深度思考”胶囊与“联网”开关（窄宽自动折叠图标）、“正在看”指针按钮、`@` 引用、麦克风、“+”菜单（只放附件与语义检索）、发送（A-146）。资料用 `@` 引用，单独引用的文件与分集可整份发给模型；字幕只读到看过的位置；发送失败时输入不丢，Agent 运行中仍可记笔记，附件不因运行中而禁用，点快捷任务自动切到“问 Agent”。停靠栏收起时留下悬浮胶囊，可记笔记与录音（没有归属的页面只有麦克风）。对话页不显示停靠栏：空会话居中欢迎态、消息流与输入框居中配外置稳定滚动条，对话列表在左栏下部。没有可用模型连接时按 `providers.capabilities` 显示“尚未配置模型”并仍可记笔记。

**上下文调试面板。** 标题栏按钮与快捷键在主面板下方打开，页签为当前、上次任务、事件、复制 JSON；高度可调（120—640 px），开合状态按会话保存在本地。内容来自 `debug.context`（模型、工具、预算、上次运行）和已冻结的快照，不另造一份；复制时由 `redactForDebug` 二次处理：凭据与令牌键值、`data:` 图像与大块二进制只保留字符数与短哈希，本机路径已由主进程去掉。面板打开不改变阅读器的尺寸测量。

**快捷任务（A-52）。** 设置的“快捷任务”页管理模板（新建、编辑、复制、删除、排序、启用/停用、恢复默认）；默认仅内置一项可修改、可恢复的“介绍一下这个作品”（`introduce-work`，适用作品主页、小说、漫画、动漫页面），既有资料库首次读取时幂等替换未修改过的旧默认内置项而不影响用户自建或改过的任务。占位符：`{作品}`、`{作者}`、`{当前位置}`、`{选区}`、`{字幕窗口}`、`{用户输入}`，未知占位符保存时拒绝，当前页面没有对应内容时渲染为空并在消息里说明；模板不能改变工具授权或材料范围。每个标签按适用页面始终列出，发送时渲染为可见的用户消息并带“快捷任务”标记。

**使用记录。** 每次运行把模型、输入/输出令牌、耗时与结果写进运行记录（`agent_runs` 的 `model_id`、`input_tokens`、`output_tokens`、`duration_ms`），服务没有给出的显示“未提供”，旧运行显示“未记录”；设置的“使用记录”页按日期与模型汇总，转写任务显示音频时长。

## 4. 生命周期与兼容

停用中止运行并撤销 UI/工具。替换连接不改变命令协议。

## 5. 验证与未决

DeepSeek：`tests/agent/deepseek-thinking.test.ts`（两个运行时的思考开关、等级映射、`reasoning_content` 回传与拒绝、内置搜索的请求与解析、错误分类）、`tests/agent/deepseek-agent.test.ts`（3 步工具循环、联网搜索与下一轮回传、后台任务关思考、插件停用时中止与零请求）、`tests/agent/deepseek-extended.test.ts`（`deepseek_read_url`、内联标题、`latest_reminder`、续写预填、PI 扩展流对等、Files API、`/v1/tools/fetch`、`/v1/tools/ocr`、`/user/balance` 与 WebSocket 流式 TTS）、`tests/agent/chat-backend-upgrade.test.ts`（实时 IPC 推送与 DB 节流、富化 `StreamAgent`、`deepseek-v4-pro` 自动回退 `web.search`、自动读取链接、Files API 过期自愈与清理、`agent.continueRun`/`regenerateRun`/`editAndResend`）、`tests/shell/chat-upgrade.test.tsx`（Markdown/代码/公式/Mermaid/三级引用/思考与工具时间线/流式增量合并/滚动粘性/消息操作/输入框胶囊）、`tests/voice/read-aloud-ws.test.ts`（WebSocket 流式朗读与 HTTP 回退）、`tests/agent/models-providers.test.tsx`、`tests/research/web-search.test.ts`、`tests/research/usage-services.test.ts`；真实接口 `tests/real/deepseek-contract.test.ts`（只在有密钥文件时运行）。AT-09/11/12/13/44/49/50 的子场景（`tests/agent/loop.test.ts`、`protocol-faults.test.ts`，`tests/runtime/grants-package-inventory.test.ts`、`location-ownership-idempotency.test.ts`）。真实 API 契约按独立用途读取忽略的本地配置，普通 CI 不联网。A-22 自研/PI 双 runtime 已接入 `completeText`/`streamText`，设置可切换，运行中冻结。不得因子场景通过宣称模块或产品验收完成。AT-64、AT-66、AT-67 与 AT-54/58/59 的结果见[实现现状](../delivery/status.md)；调试面板脱敏、快捷任务渲染与校验、使用记录写入分别有单元测试，打包烟测 `window-walk`、`deepseek`、`trace` 与 `loop` 阶段走过聊天窗口、思考与来源、调用追踪、长会话、调试面板与快捷任务。

`getRun` 返回用户输入、消息检查点与 live text；App 刷新恢复当前 run；重试从已执行工具回执续作。
