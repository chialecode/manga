# 插件模块

| 字段 | 内容 |
| --- | --- |
| 模块 ID / 产品名称 / 负责人 | `manga.plugins` / 插件 / 开发者 |
| 文档状态 / 实现状态 | 已实现并自检（产品验收 not-run，见[实现现状](../delivery/status.md)）；信任边界与手动流程见`needs-user` issue |
| 需求 / 设计依据 | PLUG-01—08、AT-201、AT-34、AT-45、AT-47、AT-48；[Agent 与插件协议](../design/agent-and-plugins.md)、[外部扩展设计](../design/external-providers-and-acquisition.md)、[数据与安全](../dev-rules/data-and-security.md) |
| 包与公开入口 | `packages/app-core/src/plugins/`（`package.ts` 包格式与签名、`trust.ts` 信任库、`service.ts` 安装与启停、`runtime.ts` 进程与消息、`spawn-node.ts`）；契约 `packages/contracts/src/plugin.ts`、`inputs-plugins.ts`；桌面端进程启动 `apps/desktop/src/main/plugin-process.ts`；命令 `plugin.list`、`bundled`、`inspect`、`install`、`enable`、`disable`、`rollback`、`uninstall`、`exportData`、`deleteData`、`trust.list`、`trust.add`、`trust.remove`；界面 `apps/desktop/src/renderer/pages/settings/plugins-page.tsx`、`plugin-dialogs.tsx` |

## 1. 责任与依赖

拥有可安装的插件包：包格式、签名与信任、安装/升级/回退/卸载、各插件的启停与独立进程的运行。插件用来给应用的“位置”（slot）补上一个提供者，并在启用期间打开对应的界面部分（facet）。契约当前提供四个位置：声明式站点适配 `site.integration`（PLUG-08）、声明式的 `model.provider`（模型提供者，PLUG-07，随包提供 `manga.provider-deepseek`）、声明式的 `acquisition.source`（下载搜索来源，A-161，随包提供 `manga.source-dmhy`），以及可执行槽位 `acquisition.engine`（官方 BitTorrent 下载已按 A-160 迁为内置可启停模块，不再随包提供 `manga.acquisition-bt` 插件，启动恢复 `restore()` 会静默退役旧版已装的 `manga.acquisition-bt` 登记而不触碰下载记录与资源库文件）。不拥有插件提供的业务（下载的搜索、计划、发布与入库归[下载模块](acquisition.md)）。

Feature `plugins`；Facet `service`/`ui`；无硬依赖。关闭本功能会停掉所有插件进程，已安装的包与数据保留；重新打开与应用启动时，把用户启用过的重新启动（`restore`）。

**信任边界（Q-06）。** 插件包是一个 zip：`manifest.json`、`signature.json` 和 `payload/` 下的文件。签名（Ed25519）覆盖清单的字节，以及每个载荷文件的名字、大小与 SHA-256，所以包里任何内容改动都使签名失败。只有签名密钥在信任库里的包才能安装：信任库由随应用带来的第一方公钥（不可移除）和用户自己选择信任的公钥组成。信任是用到时才查的，不记在已安装的插件上，所以移除一把密钥会停止它签过的所有插件（`reconcileTrust`）。未签名或签名不符、密钥不被信任的包一概拒绝，不提供“仍然安装”的入口。

**进程是故障边界，不是沙箱。** 每个可执行插件在自己的进程里运行（桌面端是 Electron 的 utility process，没有窗口，只用消息与应用通信）。进程可以崩溃、挂起或刷屏而不拖垮应用，但操作系统并不限制它能做什么；因此可执行插件只接受受信任发布者的包。宿主自己只做两件事：不启动不被信任的；只在“插件向宿主提出的请求”这一道门上检查用户确认过的权限（`network`、`files`、`library-import`）。目前宿主开放给插件的请求只有 `log`（无需权限）；插件所声明的权限由用户在安装时逐项确认，并记录在案，但插件进程自己的网络与文件读写不经宿主，由发布者负责。这一点已在安装界面与 `needs-user` issue 中如实写明。

## 2. 数据与公开能力

- 数据：`plugins`（当前版本、上一版本、是否启用、已确认的权限、最近一次错误）、`plugin_versions`（版本、签名密钥、清单、各文件哈希）、`plugin_leftovers`（已卸载但留有数据的插件）；包文件解到 `<profile>/plugins/<id>/<version>/`，插件自己的数据在 `<profile>/plugin-data/<id>/`。
- 包的限制：整个包 256 MiB，解开后单个文件 128 MiB、总计 512 MiB，最多 4096 个文件，清单 64 KiB，名字 200 字符；解包在内存里进行，路径含 `..`、绝对路径、保留名或指向载荷之外的一概拒绝（`unsafe`）；读包从不执行其中任何东西，也不写盘。
- 清单（`manga-plugin-v1`）：`id`、`name`、`version`（三个数字）、`publisher`、`description`、`host.min/max`（应用版本范围）、`permissions`、`entry`（载荷里的 `.mjs/.cjs/.js`；`null` 表示只声明不运行）、`provides`（slot 与 id）、`facets`。没有 `entry` 的包不能填 slot。
- 检查（`plugin.inspect`）：不改任何东西地说明安装会发生什么：动作（安装/升级/同版本/更旧）、信任类别与密钥指纹、签名是否成立、宿主是否兼容、新增的权限，以及若被拒绝的原因与说明（`PLUGIN_REFUSALS`：`format`、`size`、`unsafe`、`manifest`、`entry`、`unsigned`、`signature`、`untrusted`、`incompatible`、`permissions`、`same-version`、`older`、`unknown`、`disabled`、`integrity`、`no-previous`、`running`、`key`、`source`、`provider`、`source-file`）。
- 安装（`plugin.install`）：来源是用户在宿主对话框里选的文件，或随应用带来的包（`bundledId`）；清单里声明的每一项权限都要由调用方确认，缺任何一项以 `FORBIDDEN` 拒绝，不会静默生效，升级带来的新权限同样需要重新确认。先写进暂存目录、从磁盘再校验一遍、再原子地移到位置并写入记录；应用在安装中途退出时暂存目录在下次启动被清掉，不算安装。同一时间只做一个变更。
- 升级与回退：升级保留被替换的版本；升级后的新版本若无法启动，自动退回上一版本并说明原因；`plugin.rollback` 在用户需要时回到保留的上一版本。升级前在运行的插件升级后继续运行；新安装时可选“安装后启用”（界面默认勾选）。
- 启停：`plugin.enable` 启动进程并等待它报告就绪（10 秒）；每 5 秒探测一次，连续 3 次无响应则结束；停止时给 3 秒优雅退出；调用默认等 30 秒；每秒超过 5000 条消息或单条超过 4 MiB 即被结束；自行退出的插件在 5 分钟内最多重启 3 次，间隔 0.5 秒起按倍数增长，用尽后标为 `failed` 并保留原因。每次启动都再按签名与信任校验一遍已安装的文件。停用后再启用，不需要重新安装。
- 卸载（`plugin.uninstall`）：默认保留插件自己的数据，在列表里以“残留”显示，用户可以导出（`plugin.exportData`，写到所选目录，不覆盖已有文件）或删除（`plugin.deleteData`）；勾选删除数据时一并删除。再次安装同一插件会接回保留的数据。
- 声明式提供者插件（PLUG-07，A-134）：清单的 `entry` 为 `null`，`provides` 只有一项 `model.provider`，`provider` 指向载荷里的提供者文件（`manga-provider-v1`，≤ 64 KiB，契约 `packages/contracts/src/provider.ts`），权限必须含 `network`。提供者文件写明名称、`baseUrl`（https）、允许的主机（≤ 8 个，地址必须在其中）、取得密钥的网址、模型列表接口（`openai-models`）、账户级能力（`accountCapabilities`）、模型目录（窗口、输出、输入类型、能力、模型级服务端功能 `serverFeatures`、推理等级、默认勾选、价格）与服务（语音识别、网页搜索、网页抓取、文档识别：限制、价格与价格的核对日期）。宿主按模型项声明的 `serverFeatures` 判定内置搜索、读链、文件上传、内联标题与时间提示，并在读取旧连接配置时按清单收窄多余的 `web_search` 能力。每个模型与服务只能引用宿主的接法：`openai-chat-completions`（方言 `deepseek`）、`deepseek-asr@1`、`deepseek-search@1`、`deepseek-fetch@1`、`deepseek-ocr@1`。引用未知接法、非 https 地址、未声明的主机、文件缺失或无效、文件声明的提供者与清单不符、缺少网络权限的包，`inspect` 以拒绝原因 `provider` 说明（文件问题），安装被拒。它不启动进程：启用与应用启动恢复（`restore`）时先加载声明式提供者文件并注册到提供者注册表（`packages/app-core/src/providers/registry.ts`），清除已恢复提供者连接上过期的 `"provider"` 测试错误，“设置 › 模型”无需重启即同步更新；停用、卸载或信任被移除时注册撤销，它加入的连接保留并标明清单中的提供者名称与“插件已停用”，所有调用在发请求之前以原因拒绝，进行中的请求被取消；连接测试按真实错误类型分类，不会把网络或鉴权失败误记为插件停用；重新启用即恢复。随应用带来的第一个是 `plugins/provider-deepseek/`（`manga.provider-deepseek`，只提供、不自动安装）。
- 声明式下载来源插件（A-161）：清单的 `entry` 为 `null`，`provides` 只有一项 `acquisition.source`，`source` 指向载荷里的来源描述文件（`manga-acquisition-source-v1`，≤ 64 KiB，契约 `packages/contracts/src/acquisition-source.ts`，与 `provider` 字段互斥），权限必须含 `network`。文件声明站点 `baseUrl`（公网 https）、域名白名单（≤ 8 个）、可选自定义镜像开关、白名单适配器（`html-table@1`、`rss-torrent@1`、`json-api@1`）、搜索路径/翻页模板、筛选器与线性无 ReDoS 提取规则；校验失败以独立拒绝原因 `source-file` 拒绝。同样不启动进程，启用与启动恢复时在 `PluginService` 验证签名后缓存并由 `AcquisitionSourceRegistry` 读取；停用、卸载或移除信任立即中止进行中的搜索并清空缓存。随应用提供的首个声明式下载来源插件为 `plugins/source-dmhy/`（`manga.source-dmhy`，只提供、不自动安装）。
- 日志：安装、停用、卸载与删除数据记入操作日志（分类“插件”），按插件的名字记录，不含任何文件所在位置；包内容与密钥不进日志。

### 站点集成（PLUG-08，A-165、A-166）

`site.integration` 插件使用独立 ID、第一方 Ed25519 签名及 `network` 权限，不能含执行入口。清单中的 `site.kind`、槽位 ID 与包名 `manga.site-<kind>` 必须匹配。主程序和插件源码在 MANGA 的同一工作区，发行时给各插件生成独立签名包。主程序与插件按当前契约开发，无旧版适配承诺。

| 插件目录（相对 `plugins/`） | 包内可独立更新的内容 | 停用或卸载后 |
| --- | --- | --- |
| `site-bangumi` | 元数据、封面、分集与词典的接口域名、路径模板及响应字段映射 | 已保存的资料、词条与图片仍可用 |
| `site-dandanplay` | 弹弹play 匹配、搜索、条目和弹幕接口及响应字段映射 | 保留本地弹幕与已缓存内容 |
| `site-webpage` | 本机网页抓取与正文提取阈值 | 可查看已保存网页与摘录，云端抓取由提供者插件单独控制 |
| `site-asr` | 语音识别模型下载来源 | 可离线识别和从本机导入模型 |
| `site-trackers` | 公共 Tracker 列表 | 新启动的下载仅使用种子、磁力链接与用户指定的来源，在运行的任务按启动时的列表运行 |
| `site-updates` | 主程序更新源 | 停止自动检查，手动检查提示安装对应插件 |

宿主管理网络边界、账户密钥、签名、协议校验、持久化与升级安装。站点包的 `responseFields` 按接口名将目标字段映射到响应中的属性路径，例如 `{"search":{"data":["result","items"]}}` 将列表交给原有的结构校验。新协议、全新业务能力或新的信任范围需要更新宿主。停用、替换或卸载会撤销对应站点绑定并取消相关请求。关闭整个插件模块也撤销提供者和站点能力。

桌面发行版本决定站点插件的签名包版本，映射规则为 `M.m.p` → `(M+1).m.p`（例如 `0.1.6` 对应 `1.1.6`，以高于原独立站点包的 `1.0.0` 版本号）。打包时按 `MANGA_BUILD_VERSION` 或 `apps/desktop/package.json` 的纯数字三段式版本覆盖 `plugins/site-*/plugin.json` 中的 `version` 字段；非纯数字或带前导零的版本会在打包时报错，并在启动自动同步时跳过。发行时，`node scripts/pack-plugin.mjs plugins/site-bangumi`（其余插件替换目录名）读取同一目录下的源码，由第一方签名并生成 `.manga-plugin` 文件。桌面包和独立插件包使用同一份源码和同一映射规则。已经安装并启用第一方站点插件的资料库，在下一版 MANGA 启动时（且未停用“插件”模块）依据随包签名自动升级插件。升级保留该插件原有的已授权权限、启用状态和上一版本，并记入操作日志（异常时记录不含路径的诊断信息，不阻塞启动）。手动回退后，本版启动不会自动覆盖回退结果，后续 MANGA 版本再提供新包时恢复自动更新。用户已经卸载的插件不会重新安装。插件仍可在设置页单独安装、启停、回退与卸载。

## 3. 界面与 Agent

界面：设置里的“插件”页，列出已安装的插件（版本、发布者、信任类别、权限、状态、错误、占用）、随应用带来但未安装的包（“只提供，不自动安装”）、信任的密钥（第一方的不可移除）、卸载后留下的数据。首次安装对话框显示 `inspect` 的结果（谁签的、要什么权限、新增什么权限、会发生什么），权限逐项勾选确认后才能确认安装。随桌面版本更新的已安装第一方站点插件在启动时自动升级，保留原许可与启用状态，无需再次确认。键盘可完成全部操作。

Agent 不能安装、启用或信任插件：插件管理的命令是所有者命令，不在 Agent 的工具清单里，技能也不能授予插件权限或启用插件（AT-44），这一点是有意的、不计划放开。

## 4. 生命周期与兼容

停用本功能：所有插件进程停止，插件提供的位置撤销，已安装的包、数据与用户的启用意愿保留；重新启用后恢复。内置下载模块不依赖插件功能（A-160）。应用关闭时先停掉全部插件。数据目录与资料包的关系：插件数据不进资料包，用 `plugin.exportData` 导出。迁移前自动备份，失败回滚。

## 5. 验证与未决

自动：`tests/plugins/site-integration.test.ts`（站点升级、独立装卸、权限和请求撤销）、`tests/package/bundled-plugins.test.ts`（随桌面版本签包、已安装插件自动更新、保留启停与回退、卸载后不重装）、`tests/plugins/provider-plugin.test.ts`（提供者文件的校验与拒绝原因、声明式位置、启停与零网络、账户与密钥、卸载后再装）、`tests/plugins/source-plugin.test.ts`（`acquisition.source` 声明式校验、`source-file` 拒绝原因、启停中止在途搜索与自定义镜像持久化）、`tests/plugins/plugin-package.test.ts`（包格式、签名、解包限制、路径安全）、`plugin-service.test.ts`（信任、权限确认、升级回退、启停与进程、宿主请求的门、行为异常的插件、随应用的包、操作日志与半写的安装）。窗口：`plugins`（打包应用里的 18 步：随包的 `manga.provider-deepseek` 与 `manga.source-dmhy` 被提供但没有自己装上、无插件即见内置“下载”入口、安装对话框在权限被确认之前不能确认、安装后启用并以第一方信任生效、内置引擎对回环蜂群做一次完整下载并入库、在设置页停用再启用插件，最后关闭并重开内置下载模块验证图标与引擎进程启停；下载部分见[下载模块](acquisition.md)）。卸载保留数据、信任移除与升级回退由自动测试覆盖，窗口里没有走。

限制：进程不是沙箱，只收可信发布者；第一方签名私钥由构建者持有，不在仓库里，没有私钥无法生成可安装的随包插件（见`needs-user` issue里的备份事项）；清单没有 `needs` 字段，插件之间与对应用模块的依赖不由清单表达；宿主开放的请求只有 `log`，`network`、`files`、`library-import` 的门还没有对应的宿主方法；当前有 `acquisition.engine` 与声明式的 `model.provider`、`acquisition.source`、`site.integration` 四个位置，新增位置要改契约；不支持网络安装和网络更新发现。随包第一方站点插件随 MANGA 同步升级，其他插件用用户选择的本机签名包安装或升级。
