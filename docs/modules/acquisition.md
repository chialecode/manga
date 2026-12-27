# 下载模块

| 字段 | 内容 |
| --- | --- |
| 模块 ID / 产品名称 / 负责人 | `manga.acquisition` / 下载 / 开发者 |
| 文档状态 / 实现状态 | 已实现并自检（产品验收 not-run，见[实现现状](../delivery/status.md)）；公网与真实资源未测（只在本机回环地址上测过），手动检查见`needs-user` issue |
| 需求 / 设计依据 | ACQ-01、ACQ-02、ACQ-03、AT-42、AT-43、AT-46、AT-47、AT-56；[外部扩展设计](../design/external-providers-and-acquisition.md)、[数据与安全](../dev-rules/data-and-security.md) |
| 包与公开入口 | `packages/app-core/src/acquisition/`（`service.ts` 任务与流水线、`settings.ts` 宽容设置读写、`files.ts` 发布与目标名、`engine-port.ts` 传输引擎接口、`locate-rqbit.ts` 二进制定位、`rqbit/` 受管 `rqbit` 客户端、子进程与公共 Tracker 目录 `trackers.ts`、`sources/` 声明式下载来源注册表、HTML/RSS/JSON 适配器与中文番剧分面解析）；契约 `packages/contracts/src/acquisition.ts`、`inputs-acquisition.ts`、`acquisition-source.ts`；随包锁定 `scripts/tools/rqbit.lock.json`（`resources/rqbit/`）与随包可选来源插件 `plugins/source-dmhy/`；命令 `acquisition.list`、`get`、`add`、`addBatch`、`select`、`updateFiles`、`pause`、`resume`、`cancel`、`remove`、`retryPublish`、`retryImport`、`restart`、`setSeeding`、`inspect`、`getSettings`、`updateSettings`、`revealEntry`、`sources`、`search`、`setSourceConfig`；界面 `apps/desktop/src/renderer/pages/downloads/`（含 `search-view.tsx`）与 `apps/desktop/src/renderer/pages/settings/downloads-page.tsx` |

可选[公共 Tracker 插件](plugins.md)在任务启动时提供附加地址，受私有种子和网络设置约束。签名包内置初始地址，并提供 [ngosang](https://cdn.jsdelivr.net/gh/ngosang/trackerslist@master/trackers_best.txt)、[XIU2](https://cf.trackerslist.com/best.txt)、[newTrackon](https://newtrackon.com/api/stable) 三个公开列表（2026-12-27）。启用后每日更新，可在下载设置选择或自填 HTTPS 列表，手动刷新调用 `acquisition.refreshTrackers`。过滤、去重后最多采用 256 个地址，各列表失败时保留上次有效结果。

搜索条件、结果、页码、滚动位置和进行中的查询在当前窗口保留。下载与订阅确认窗口通过 `acquisition.space` 读取所选根目录下已有的子目录，单集可采用去集号的发布名或作品名。合集默认留空。

## 1. 责任与依赖

拥有“获取”：从一个来源（磁力链接或种子文件）经内置 BitTorrent 引擎（`rqbit`，A-160）取得文件，放进用户已经授权的资源库路径，并让库把它们读成资源。引擎只负责搬运字节并如实报告发生了什么；放在哪里、够不够地方、失败意味着什么、重启怎么办，全由本模块决定。已入库的资源不依赖下载模块：停用下载模块，已经入库的文件与作品照常可读（AT-42），也没有任何从阅读到下载的反向依赖。

Feature `acquisition`（默认启用，可在“设置 › 模块”启停）；自带 `acquisition` 界面部分（开箱即在图标栏显示“下载”，停用模块时图标隐藏）；模块声明无硬依赖，入库用资源库的扫描。关闭本功能把所有运行中的下载暂停并关闭受管引擎进程，不丢任务与已入库文件。

**引擎端口与懒启动。** 本模块经 `AcquisitionEngine` 端口驱动内置 `rqbit` 受管子进程（`builtin:rqbit` / `resume_format = "rqbit-v1"`）：进程按需懒启动（无待继续或做种任务时应用启动不派生子进程），无活动与做种任务时自动空闲卸载，应用关闭或停用模块时优雅结束进程并释放句柄；通过仅绑定 `127.0.0.1` 随机端口的 HTTP API 通信，认证凭据仅经环境变量传入。任务状态与 `.torrent` 文件保存在应用自己的暂存目录，所以应用能在停止或崩溃之后把同一个任务再次加入。启动时将旧版随包插件（`manga.acquisition-bt`）留下的数据库记录无损归属至 `builtin:rqbit`：已完成任务、发布记录与入库资源保持原样，未完成的旧格式（`bt-v1`）任务以 `RESUME_INCOMPATIBLE` 停下并由用户选择重新开始（`acquisition.restart`，已在库里的文件不受影响）。纯 BitTorrent v2（`urn:btmh:` 且无 `urn:btih:`）链接与种子会被明确拒绝并提示暂不支持（混合链接按 v1 哈希接受）。

## 2. 数据与公开能力

- 数据：`acquisition_jobs`（Schema v22 幂等新增 `work_id`、`source_id`、`external_ref`、`external_url`、`queue_position` 及 `idx_acquisition_jobs_work`/`idx_acquisition_jobs_queue` 索引，连同来源种类、来源引用、信息哈希、名称、状态、所在阶段、库路径、子目录、预算、已选/已下/已传字节、做种设置、错误、纪元）、`acquisition_entries`（每个文件的序号、路径、长度、是否选中、是否校验、指纹、发布状态、目标相对路径、入库状态、资源 ID、备注）、导入回执，以及存在 `schema_meta['acquisition.settings']` 的统一下载设置（宽容读取剔除未知键，写入走严格 Zod 校验）。暂存区 `<staging>/<jobId>/{data,engine}` 与保存下来的 `source.torrent`，`<staging>` 是应用数据的 `cache/acquisition`（`%LOCALAPPDATA%\MANGA\cache\acquisition`，源码运行使用沙箱），不在“下载”目录；早先版本放在 `<下载>\MANGA\acquisition` 的任务在启动时移过来，留下的空目录删除；来源引用不出现在任何视图、通知与日志里（磁力里可能带有 passkey）。
- 流水线与状态：`metadata → choosing → queued（可选） → downloading → verifying → publishing → importing → done`，另有 `paused`（用户暂停，或引擎消失；记录原因与暂停前的位置）、`failed`（记录停在 `transfer`、`publish` 还是 `import`，以便给出对应的重试）、`cancelled`。支持并发队列上限（`maxActiveDownloads`，默认 3）：超出上限的新任务进入 `queued` 并维护连续 `queue_position`，当活跃任务完成、暂停、取消或调大上限时自动递补。单文件种子默认启用 `autoStartSingleFile: true`（解析后自动选中并进入下载或排队）；多文件合集仍停留在 `choosing` 供树形选文件。每一步在做之前先写下来，所以每一步都可以在崩溃后重复，并走到同一个结果。
- 桌面入口与自动下载采用[预览和确认契约](../design/external-providers-and-acquisition.md)。搜索、链接粘贴、拖放、本地种子都先预览文件，再选目录并确认。订阅由 `subscriptions.ts` 在下载模块启用时恢复，使用持久化的起止时间、检查间隔、来源与本地过滤规则，自动选择全部、视频、视频和字幕或指定路径关键词的文件。
- 兼容命令（`acquisition.add`、`acquisition.addBatch`）：来源是单条或多行批量磁力链接，或用户在宿主对话框/拖放选中的种子文件（最大 8 MiB，复制进任务自己的目录）；必须指定一个已有的库路径和可选的子目录（只允许相对、安全、写得进每个系统的文件夹名）与可选关联作品（`workId`）及来源元数据（`sourceId`、`externalRef`、`externalUrl`）。同一个信息哈希已有任务时拒绝。元数据到手后在 `choosing` 经 `acquisition.select` 选择文件，或在 `choosing`/`queued`/`paused`/`downloading` 经 `acquisition.updateFiles` 调整选中文件；选中的总字节超过预算以 `QUOTA_EXCEEDED` 拒绝，选中的文件加 64 MiB 余量超过目标卷可用空间以 `DISK_FULL` 拒绝。种子里每个文件的路径宿主自己再检查一遍（绝对、`..`、保留名一律拒绝），不信任引擎已经检查过。
- 校验：引擎对每个分片按种子里的哈希校验，不合格的分片丢弃重下；文件完成后宿主再算一遍整个文件的 SHA-256 作为指纹，之后的发布与入库都对着这个指纹。
- 发布（`publishing`）：暂存的文件先完整并校验，再在库路径下以最终名一步出现，之后才放掉暂存的那份；从不覆盖已有的文件。同卷用硬链接（不复制），跨卷先复制到目标旁的临时名，刷盘、与指纹核对，再链接或改名放进去；目标名被占用时看占着的是不是同一个文件（长度与指纹相同，则采用，不重复），否则取下一个空闲名 `name (2).ext`，找不到空名以 `PUBLISH_CONFLICT` 停下。崩溃在发布中间，下次从留下的状态接着做：只会留下一个带点前缀的临时文件，会被找到并清掉。
- 入库（`importing`）：对该库路径做一次扫描（扫描已经在走时会补扫一次），再把每个已发布文件与库里的记录对上，写下它成了哪个资源，或为什么没有（`not-recognized`、扫描报的错误）；所有选中的文件都读成资源后清掉暂存并标 `done`。下载成功而入库失败时只重试入库（`acquisition.retryImport`），发布失败时只重试发布（`retryPublish`），不重新下载。完成后支持通过 `acquisition.revealEntry` 在系统文件管理器中定位已发布文件/目录（仅限已授权资源库路径内，渲染进程不接触原始 OS 路径）。
- 暂停与恢复：暂停让引擎移除这个任务但保留文件，恢复时重新加入，由引擎对已有的文件重新校验后接着下；应用退出后，仍在传输的任务在下次启动时标为因引擎而暂停；因引擎而暂停的任务在引擎重新运行时自动继续（引擎的断点格式对不上的除外），用户自己暂停的不会被自动恢复。取消（`cancel`）删除暂存，不动已发布到库里的文件；移除（`remove`）只删除任务记录。
- 统一设置、速度限制与 Tracker 加速（`acquisition.getSettings` / `acquisition.updateSettings`）：在“设置 › 下载”统一管理全局上下行限速（即时热生效，并与单任务更严预算取最小值）、默认资源库路径、并发队列上限、资源来源与镜像、默认做种与分享率上限、内置 50+ 公共与动漫 Tracker 加速列表（默认开）及自定义附加 Tracker、SOCKS5 代理（`socks5://`/`socks5h://`）、UPnP 端口映射（默认开）、uTP 实验监听（默认关）、固定监听端口与单任务最大连接数；修改启动期参数时自动优雅重启 `rqbit` 并重新接管活跃任务。所有内置/自定义公共 Tracker 均按任务逐条合并（绝不通过全局 `--trackers-filename` 泄漏给 BEP 27 `private: 1` 私有种子或带凭据磁力），且在离线回环测试（`dht === false`）下完全禁用。
- 诊断（`acquisition.inspect`）：按任务实时返回脱敏后的 Tracker 列表（剥离 userinfo、查询参数与路径口令）、DHT 节点数、连接分布（`live`/`seeders`/`connecting`/`dead`）、活跃节点明细（含 TCP/uTP/SOCKS 协议标识、客户端名、收发字节与校验块数）、单文件进度以及停滞提示（`queued`/`paused`/`dht-bootstrapping`/`no-peers`）。
- 做种（`acquisition.setSeeding`）：默认关闭（可在“设置 › 下载”改为完成后默认开启）；只有完成后，且每个选中的文件都在种子期望的位置与名字上（发布时没有改名、没有加子目录之外的偏移）才可能做种，否则以 `seed-impossible` 拒绝；可设分享率与上行速度，到达分享率后自动停止并通知。
- 下载来源搜索（`acquisition.sources`、`acquisition.search`、`acquisition.setSourceConfig`，A-161）：经声明式 `acquisition.source` 插件槽按需接入（不自动安装），统一实现宿主 `AcquisitionSource` 接口（保留未来可执行适配器扩展口）。宿主经 `createNetFetch`（遵循 Windows 系统代理与 TUN Fake-IP 放行）、逐跳重定向检查、4 MiB / 15 s 上限、有界短缓存与礼貌限流执行抓取，并基于内置 `linkedom`、`anitomy`、`opencc-js` 提取纯文本结果与本地智能筛选分面（字幕组、分辨率、简/繁/双语/内封/内嵌/生肉、MKV/MP4、合集/单集与集号）；遇人机验证（Cloudflare/Turnstile）绝不绕过，返回 `site-challenge` 与浏览器打开链接；支持为允许自定义镜像的来源持久化 `https://` 镜像地址（容错读取 `schema_meta`）；确认下载时携带关联作品 `workId` 与来源字段（`sourceId`、`externalRef`、`externalUrl`）写入 Schema v22 任务记录。

## 3. 联网与权限边界（ACQ-03）

下载是用户发起的动作，本模块不提供给 Agent：这些命令是所有者命令，不在 Agent 的工具清单里，资料查询的权限也不会扩大成下载（AT-47）。目标目录只能是用户已经授权的库路径下的相对位置，路径越界、保留名一律拒绝。内置 BitTorrent 引擎（`rqbit`）以独立受管子进程运行：

- 联网：加入 DHT 与 PEX；本地节点发现与端口映射默认按配置关闭；仅接受常规 BT 协议 tracker，不跟随不可信 web seed；测试与窗口检查里网络仅绑定 `127.0.0.1` 回环地址，关闭公共 DHT、LSD 与 UPnP，不触碰外网。
- 随包与依赖：内置引擎为锁定版本的 `ikatson/rqbit` `v9.1.0`（Apache-2.0，单文件原生 Rust Windows x64 二进制与 `LICENSE`，SHA-256 锁定在 `scripts/tools/rqbit.lock.json`，打包时放进 `resources/rqbit/` 并登记到 `assets.manifest.json` 与 `THIRD-PARTY-NOTICES.txt`）；原第一方插件 `plugins/acquisition-bt/` 已退役（`webtorrent` 与 `bittorrent-tracker` 仅留作仓库开发依赖供回环蜂群测试 `tests/helpers/bt-swarm.mjs` 使用，不进入安装包）。
- 日志与脱敏：日志只含任务名与状态，不含磁力链接、passkey、tracker 地址、HTTP 认证凭据与文件所在位置；窗口检查专门断言页面、任务视图与日志里都找不到磁力里的密钥（`magnet-secret-never-shown-or-logged`）。

## 4. 界面

默认启用时图标栏直接显示“下载”页（无需安装插件），下载页全宽展示且默认隐藏右侧停靠栏（`dockScopeOfTab` 返回 `null`）。左侧栏作为下载导航与筛选面板：顶部提供“全部任务”与“搜索资源”入口，下方提供 7 项带实时计数的任务状态筛选（全部 / 进行中 / 排队中 / 已暂停 / 做种中 / 已完成 / 出错与已取消）、关联作品筛选分区（存在关联作品任务时显示）以及底部“下载设置…”直达按钮。主区支持「下载任务 / 搜索资源 / 下载订阅」视图切换并按任务生命周期分层呈现：

- 顶部工具栏：视图切换（下载任务 / 搜索资源 / 下载订阅）、引擎状态指示与“+ 添加任务”按钮；支持全页拖放 `.torrent` 文件直接打开添加弹窗；弹窗支持单条与多行批量磁力链接粘贴、剪贴板磁力提示、`.torrent` 文件选择、目标库路径（预选默认路径或一键创建默认下载目录）、子目录与可选关联作品。
- `choosing`（待选择文件）：内嵌文件夹树形选文件器，提供智能预设（仅视频与字幕 / 排除特典与字体 / 全选 / 全不选）、文件名筛选框、已选文件数与总大小统计以及“开始下载”主按钮。
- `downloading` / `queued` / `paused` / `verifying` / `publishing` / `importing`：紧凑下载管理行，采用主题语义色进度条（无原生绿条）、百分比、已下载/总量、上下行速率、预计剩余时间（ETA）、连接数、排队位次与紧凑操作（暂停/继续、详情、取消），不再在下载中混入选文件按钮。
- `done`（已完成）：清晰呈现入库统计、总大小、关联作品标签（可点击跳转）与一键“观看 / 打开”“在文件夹中显示”“做种”“详情”“移除记录”。
- 任务详情抽屉（点击任务或“详情”打开）：三标签页——**文件**（树形结构 + 单文件进度条 + 显式“修改选中文件”模式调用 `acquisition.updateFiles` + 已完成单文件直开/定位）、**连接**（实时节点表与 TCP/uTP/SOCKS 协议标识）与**Tracker 与诊断**（InfoHash、DHT 节点数、连接分布、脱敏 Tracker 列表、停滞诊断提示、分阶段重试与做种设置）。
- 搜索视图（`search-view.tsx`，A-161）：接入已启用的下载来源插件（未安装时引导前往「设置 › 插件」），提供服务端筛选（分类、`季度全集` 快捷切换、排序、动态点击字幕组、翻页）、客户端即时智能筛选（字幕组、分辨率、字幕、封装、合集/单集、仅看有种、简繁无关二次过滤与本地排序）、复制链接或确认文件和目录后下载（写入 `workId` / `sourceId` / `externalRef` / `externalUrl`）与挑战页浏览器打开兜底；作品主页动作条提供「搜索资源」按钮携中文名/繁体变体/日文原名/别名候选与已有分集序号一键跳转。
- 独立“设置 › 下载”页：集中管理默认下载位置、最大同时下载数、资源来源与镜像、全局上下行限速、默认做种与分享率、内置与自定义 Tracker 加速、SOCKS5 代理、UPnP/uTP、监听端口与单任务连接数上限。

内置引擎二进制缺失时明确提示重新安装应用并禁用提交；各种拒绝（含纯 BitTorrent v2 磁力/种子）都被翻成人话。键盘可完成全部操作。

## 5. 生命周期与兼容

停用本功能（设置 › 模块）：运行中的任务暂停（原因 `engine`）、受管 `rqbit` 进程结束、图标栏隐藏“下载”，记录、暂存与已入库内容完整保留；重新启用后自动继续因引擎停下而暂停的任务，用户自己暂停的任务不被自动恢复。从早先使用 `manga.acquisition-bt` 插件的版本升级时，既有数据库任务无损迁移至 `builtin:rqbit`，旧插件登记静默退役，未完成的 `bt-v1` 任务提示重新开始。任务记录在应用数据库里，暂存与种子文件不进资料包。迁移前自动备份，失败回滚。

## 6. 验证与未决

自动：`tests/acquisition/rqbit-engine.test.ts`（内置 `rqbit` 引擎在回环蜂群上：懒启动、元数据、选文件、校验、限速、做种、释放句柄）、`bt-e2e.test.ts`（内置引擎完整下载、资源来源与镜像、模块启停与防越界）、`host.test.ts`（内置模块门控、纯 BT v2 拒绝、旧插件数据无损迁移、选文件与预算与空间、发布中途崩溃、真实跨卷发布、暂停与引擎异常、做种）、`deep-downloads.test.ts`（50+ 公共 Tracker 与脱敏、宽容设置读写与热/冷生效、并发队列递补、`addBatch`/`updateFiles`/`inspect`/`revealEntry` 与侧栏摘要）、`tests/acquisition/dmhy-source.test.ts`（DMHY HTML/RSS 解析、翻页、动态 `team_id`、人机验证分类、重定向与私网/TUN Fake-IP 边界与中文分面）、`tests/plugins/source-plugin.test.ts`、`tests/library/schema-v22-migration.test.ts`；回环蜂群由 `tests/helpers/bt-swarm.ts` 在独立进程里起，磁力里带 `?passkey=` 用来验证它不泄漏。窗口：`plugins`（见[插件模块](plugins.md)）里的下载部分：在打包应用里验证无插件即见“下载”页、经页面从回环蜂群下载、选文件、发布、入库为作品、暂存清空、磁力密钥未出现，以及关闭模块后隐藏入口并停止引擎进程。基准：`btLoopback`（内置 `rqbit` 本机回环 200 MB 下载，读回成品核对所有分片哈希，未校验分片数必须为 0；记录吞吐），见[实现现状](../delivery/status.md)。

限制：没有在公共 DHT 与真实 tracker 及公网 DMHY 站点上跑自动化验证；`rqbit v9.1.0` 暂不支持纯 BitTorrent v2（BEP 52 `urn:btmh:`），只支持 v1 与混合种子；速度限制是引擎客户端范围内取最严格的一个，不是按任务分别限制；只支持磁力与种子文件，不支持 HTTP 直链与其他传输协议；Agent 目前不能添加、搜索或管理下载；没有计划任务与带宽时间表；做种要求文件保持下载时的位置与名字，用户改名或移动后需要重新下载校验才能做种；真实资源的版权与来源合法性由用户负责，下载来源插件默认不自动安装。
