# 下载模块

| 字段 | 内容 |
| --- | --- |
| 模块 ID / 产品名称 / 负责人 | `manga.acquisition` / 下载 / 开发者 |
| 文档状态 / 实现状态 | 已实现并自检（产品验收 not-run，见[实现现状](../delivery/status.md)）；公网与真实资源未测（只在本机回环地址上测过），手动检查见[`needs-user` issue](https://github.com/chialecode/manga/issues?q=is%3Aissue+is%3Aopen+label%3Aneeds-user) |
| 需求 / 设计依据 | ACQ-01、ACQ-02、ACQ-03、AT-42、AT-43、AT-46、AT-47、AT-56；[外部扩展设计](../design/external-providers-and-acquisition.md)、[数据与安全](../dev-rules/data-and-security.md) |
| 包与公开入口 | `packages/app-core/src/acquisition/`（`service.ts` 任务与流水线、`files.ts` 发布与目标名、`engine-port.ts` 传输引擎接口、`locate-rqbit.ts` 二进制定位、`rqbit/` 受管 `rqbit` 客户端与子进程）；契约 `packages/contracts/src/acquisition.ts`；随包锁定 `scripts/tools/rqbit.lock.json`（`resources/rqbit/`）；命令 `acquisition.list`、`get`、`add`、`select`、`pause`、`resume`、`cancel`、`remove`、`retryPublish`、`retryImport`、`restart`、`setSeeding`；界面 `apps/desktop/src/renderer/pages/downloads/` |

## 1. 责任与依赖

拥有“获取”：从一个来源（磁力链接或种子文件）经内置 BitTorrent 引擎（`rqbit`，A-160）取得文件，放进用户已经授权的资源库路径，并让库把它们读成资源。引擎只负责搬运字节并如实报告发生了什么；放在哪里、够不够地方、失败意味着什么、重启怎么办，全由本模块决定。已入库的资源不依赖下载模块：停用下载模块，已经入库的文件与作品照常可读（AT-42），也没有任何从阅读到下载的反向依赖。

Feature `acquisition`（默认启用，可在“设置 › 模块”启停）；自带 `acquisition` 界面部分（开箱即在图标栏显示“下载”，停用模块时图标隐藏）；模块声明无硬依赖，入库用资源库的扫描。关闭本功能把所有运行中的下载暂停并关闭受管引擎进程，不丢任务与已入库文件。

**引擎端口与懒启动。** 本模块经 `AcquisitionEngine` 端口驱动内置 `rqbit` 受管子进程（`builtin:rqbit` / `resume_format = "rqbit-v1"`）：进程按需懒启动（无待继续或做种任务时应用启动不派生子进程），无活动与做种任务时自动空闲卸载，应用关闭或停用模块时优雅结束进程并释放句柄；通过仅绑定 `127.0.0.1` 随机端口的 HTTP API 通信，认证凭据仅经环境变量传入。任务状态与 `.torrent` 文件保存在应用自己的暂存目录，所以应用能在停止或崩溃之后把同一个任务再次加入。启动时将旧版随包插件（`manga.acquisition-bt`）留下的数据库记录无损归属至 `builtin:rqbit`：已完成任务、发布记录与入库资源保持原样，未完成的旧格式（`bt-v1`）任务以 `RESUME_INCOMPATIBLE` 停下并由用户选择重新开始（`acquisition.restart`，已在库里的文件不受影响）。纯 BitTorrent v2（`urn:btmh:` 且无 `urn:btih:`）链接与种子会被明确拒绝并提示暂不支持（混合链接按 v1 哈希接受）。

## 2. 数据与公开能力

- 数据：`acquisition_jobs`（来源种类、来源引用、信息哈希、名称、状态、所在阶段、库路径、子目录、预算、已选/已下/已传字节、做种设置、错误、纪元）、`acquisition_entries`（每个文件的序号、路径、长度、是否选中、是否校验、指纹、发布状态、目标相对路径、入库状态、资源 ID、备注）、导入回执。暂存区 `<staging>/<jobId>/{data,engine}` 与保存下来的 `source.torrent`，`<staging>` 是应用数据的 `cache/acquisition`（`%LOCALAPPDATA%mangacacheacquisition`，开发版 `manga-dev`），不在“下载”目录；早先版本放在 `<下载>mangaacquisition` 的任务在启动时移过来，留下的空目录删除；来源引用不出现在任何视图、通知与日志里（磁力里可能带有 passkey）。
- 流水线与状态：`metadata → choosing → downloading → verifying → publishing → importing → done`，另有 `paused`（用户暂停，或引擎消失；记录原因与暂停前的位置）、`failed`（记录停在 `transfer`、`publish` 还是 `import`，以便给出对应的重试）、`cancelled`。每一步在做之前先写下来，所以每一步都可以在崩溃后重复，并走到同一个结果。
- 添加（`acquisition.add`）：来源是磁力链接，或用户在宿主对话框里选的种子文件（最大 8 MiB，复制进任务自己的目录）；必须指定一个已有的库路径和可选的子目录（只允许相对、安全、写得进每个系统的文件夹名）；预算可设最大字节、下行与上行速度，0 或不填表示不限。同一个信息哈希已有任务时拒绝。元数据到手后任务停在 `choosing`，由用户在种子的文件清单里选要哪些文件（`acquisition.select`）；选中的总字节超过预算以 `QUOTA_EXCEEDED` 拒绝，选中的文件加 64 MiB 余量超过目标卷可用空间以 `DISK_FULL` 拒绝。种子里每个文件的路径宿主自己再检查一遍（绝对、`..`、保留名一律拒绝），不信任引擎已经检查过。
- 校验：引擎对每个分片按种子里的哈希校验，不合格的分片丢弃重下；文件完成后宿主再算一遍整个文件的 SHA-256 作为指纹，之后的发布与入库都对着这个指纹。
- 发布（`publishing`）：暂存的文件先完整并校验，再在库路径下以最终名一步出现，之后才放掉暂存的那份；从不覆盖已有的文件。同卷用硬链接（不复制），跨卷先复制到目标旁的临时名，刷盘、与指纹核对，再链接或改名放进去；目标名被占用时看占着的是不是同一个文件（长度与指纹相同，则采用，不重复），否则取下一个空闲名 `name (2).ext`，找不到空名以 `PUBLISH_CONFLICT` 停下。崩溃在发布中间，下次从留下的状态接着做：只会留下一个带点前缀的临时文件，会被找到并清掉。
- 入库（`importing`）：对该库路径做一次扫描（扫描已经在走时会补扫一次），再把每个已发布文件与库里的记录对上，写下它成了哪个资源，或为什么没有（`not-recognized`、扫描报的错误）；所有选中的文件都读成资源后清掉暂存并标 `done`。下载成功而入库失败时只重试入库（`acquisition.retryImport`），发布失败时只重试发布（`retryPublish`），不重新下载。
- 暂停与恢复：暂停让引擎移除这个任务但保留文件，恢复时重新加入，由引擎对已有的文件重新校验后接着下；应用退出后，仍在传输的任务在下次启动时标为因引擎而暂停；因引擎而暂停的任务在引擎重新运行时自动继续（引擎的断点格式对不上的除外），用户自己暂停的不会被自动恢复。取消（`cancel`）删除暂存，不动已发布到库里的文件；移除（`remove`）只删除任务记录。
- 速度限制：每个任务的下行与上行限速取所有运行中任务里最严格的一个，应用于引擎的整个客户端（引擎的限速是全局的）。
- 做种（`acquisition.setSeeding`）：默认关闭；只有完成后，且每个选中的文件都在种子期望的位置与名字上（发布时没有改名、没有加子目录之外的偏移）才可能做种，否则以 `seed-impossible` 拒绝；可设分享率与上行速度，到达分享率后自动停止并通知。

## 3. 联网与权限边界（ACQ-03）

下载是用户发起的动作，本模块不提供给 Agent：这些命令是所有者命令，不在 Agent 的工具清单里，资料查询的权限也不会扩大成下载（AT-47）。目标目录只能是用户已经授权的库路径下的相对位置，路径越界、保留名一律拒绝。内置 BitTorrent 引擎（`rqbit`）以独立受管子进程运行：

- 联网：加入 DHT 与 PEX；本地节点发现与端口映射默认按配置关闭；仅接受常规 BT 协议 tracker，不跟随不可信 web seed；测试与窗口检查里网络仅绑定 `127.0.0.1` 回环地址，关闭公共 DHT、LSD 与 UPnP，不触碰外网。
- 随包与依赖：内置引擎为锁定版本的 `ikatson/rqbit` `v9.1.0`（Apache-2.0，单文件原生 Rust Windows x64 二进制与 `LICENSE`，SHA-256 锁定在 `scripts/tools/rqbit.lock.json`，打包时放进 `resources/rqbit/` 并登记到 `assets.manifest.json` 与 `THIRD-PARTY-NOTICES.txt`）；原第一方插件 `plugins/acquisition-bt/` 已退役（`webtorrent` 与 `bittorrent-tracker` 仅留作仓库开发依赖供回环蜂群测试 `tests/helpers/bt-swarm.mjs` 使用，不进入安装包）。
- 日志与脱敏：日志只含任务名与状态，不含磁力链接、passkey、tracker 地址、HTTP 认证凭据与文件所在位置；窗口检查专门断言页面、任务视图与日志里都找不到磁力里的密钥（`magnet-secret-never-shown-or-logged`）。

## 4. 界面

默认启用时图标栏直接显示“下载”页（无需安装插件）：添加区（粘贴磁力链接或选种子文件、选库路径与子目录、可选预算）、任务列表（名称、状态、进度、速度、已选文件）、选文件的清单（逐个勾选、显示总大小，超出预算与空间不足的提示）、每个文件发布与入库的结果、失败停在哪一阶段与对应的重试按钮、暂停/恢复/取消/移除（取消与移除先问，说明会保留什么）、做种开关与设置。内置引擎二进制缺失时明确提示重新安装应用并禁用提交；各种拒绝（含纯 BitTorrent v2 磁力/种子）都被翻成人话。键盘可完成全部操作。

## 5. 生命周期与兼容

停用本功能（设置 › 模块）：运行中的任务暂停（原因 `engine`）、受管 `rqbit` 进程结束、图标栏隐藏“下载”，记录、暂存与已入库内容完整保留；重新启用后自动继续因引擎停下而暂停的任务，用户自己暂停的任务不被自动恢复。从早先使用 `manga.acquisition-bt` 插件的版本升级时，既有数据库任务无损迁移至 `builtin:rqbit`，旧插件登记静默退役，未完成的 `bt-v1` 任务提示重新开始。任务记录在应用数据库里，暂存与种子文件不进资料包。迁移前自动备份，失败回滚。

## 6. 验证与未决

自动：`tests/acquisition/rqbit-engine.test.ts` 与 `tests/acquisition/engine.test.ts`（内置 `rqbit` 引擎在回环蜂群上：懒启动、元数据、选文件、校验、限速、做种、释放句柄）、`bt-e2e.test.ts`（内置引擎完整下载、模块启停与防越界）、`host.test.ts`（内置模块门控、纯 BT v2 拒绝、旧插件数据无损迁移、选文件与预算与空间、发布中途崩溃、真实跨卷发布、暂停与引擎异常、做种）、`tests/shell/downloads-ui.test.tsx`；回环蜂群由 `tests/helpers/bt-swarm.ts` 在独立进程里起，磁力里带 `?passkey=` 用来验证它不泄漏。窗口：`plugins`（见[插件模块](plugins.md)）里的下载部分：在打包应用里验证无插件即见“下载”页、经页面从回环蜂群下载、选文件、发布、入库为作品、暂存清空、磁力密钥未出现，以及关闭模块后隐藏入口并停止引擎进程。基准：`btLoopback`（内置 `rqbit` 本机回环 200 MB 下载，读回成品核对所有分片哈希，未校验分片数必须为 0；记录吞吐），见[实现现状](../delivery/status.md)。

限制：没有在公共 DHT 与真实 tracker 上测过；`rqbit v9.1.0` 暂不支持纯 BitTorrent v2（BEP 52 `urn:btmh:`），只支持 v1 与混合种子；速度限制是引擎客户端范围内取最严格的一个，不是按任务分别限制；只支持磁力与种子文件，不支持 HTTP 直链与其他来源；Agent 目前不能添加或管理下载；没有计划任务与带宽时间表；做种要求文件保持下载时的位置与名字，用户改名或移动后需要重新下载校验才能做种；真实资源的版权与来源合法性由用户负责，应用不提供任何来源。
