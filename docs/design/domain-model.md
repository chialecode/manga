# MANGA 领域模型与数据设计

| 项目 | 内容 |
| --- | --- |
| 文档编号 | DESIGN-MANGA-DATA |
| 版本与日期 | 0.2 / 2026-09-19 |
| 状态 | 评审稿；以下类型表达协议语义，尚非应用源码 |
| 治理与决定 | [文档治理](../governance/documentation-policy.md)；[`needs-user` issue](https://github.com/chialecode/manga/issues?q=is%3Aissue+is%3Aopen+label%3Aneeds-user)；文档状态不代表实现通过 |
| 对应需求 | LIB、READ、NOTE、VOICE、CTX、CRE、CLIP、DATA 系列 |
| 相关文档 | [总体架构](architecture.md)、[Agent 与插件](agent-and-plugins.md) |

## 1. 建模原则

- 业务 ID 标识对象；路径用于找到文件；内容指纹用于确认版本和重复内容。
- 原始内容、用户记录、AI 派生内容和搜索索引分别保存。
- 来源引用固定资源版本；创作对象的引用明确选择实时或快照语义。
- 所有跨模块引用使用公开身份与定位协议，不能依赖 DOM 节点、组件地址或当前屏幕页码。
- 一个模块拥有自己内容的语义，公共登记层只管理身份、范围、修订、引用和可移植封装。
- 本地作品身份独立于外部数据库。外部 ID、字段候选与用户覆盖分别保存；下载产物沿用标准 Resource/ResourceRevision/FileLocation，不另建与本地库冲突的身份体系。

0.2 新增的 ExternalIdentity、MetadataSnapshot、MetadataFieldSelection、UserMetadataOverride、ProviderInstance、AcquisitionPlan/Job、ArtifactRecord 与 ImportReceipt 由[外部数据库与下载扩展](external-providers-and-acquisition.md)定义。元数据插件停用后基础库仍保存已确认资料、用户覆盖和来源摘要；换源不改变本地进度和锚点。

## 2. 主要实体与关系

```mermaid
erDiagram
    Work ||--o{ Edition : editions
    Edition |o--o{ Resource : resources
    Resource ||--|{ ResourceRevision : versions
    ResourceRevision ||--o{ ParsedRepresentation : parsed_views
    Resource ||--o{ FileLocation : locations
    ResourceRevision ||--o{ Anchor : anchors
    ResourceRevision ||--o{ Progress : progress
    ContentObject ||--o{ Reference : outgoing
    Reference }o--o| Anchor : source_target
    Reference }o--o| ContentObject : object_target
    Project ||--o{ ProjectMaterial : materials
    Project |o--o{ ContentObject : owns
    CaptureSession ||--o{ Transcript : transcripts
    CaptureSession ||--o{ CapturePositionEvent : positions
    ContentObject ||--o{ ObjectRevision : history
```

图中外部网页和独立素材可以直接成为 Resource，无需强制创建作品与版本。Reference 的目标为锚点或创作对象之一，不能同时指向两者。个人范围的 ContentObject 不属于 Project。

### 2.1 实体职责

| 实体 | 职责与关键字段 |
| --- | --- |
| Work | 一部特定媒介作品的元数据：ID、标题/别名、媒介、关系、来源；小说与改编动画用关系连接 |
| Edition | 同一作品的语言、译本、发行版或资源版本集合；不同译本/剪辑版本可以独立管理 |
| Resource | 可打开的逻辑资源，例如一本书、一卷漫画、一集视频或网页资料；含类型、所属版本、当前修订 |
| ResourceRevision | 不可变的资源内容版本：内容指纹、原始文件清单、稳定源条目身份和原始媒体信息 |
| ParsedRepresentation | 同一原始修订的一种解析表示：解析器版本、规范化规则、结构与位置映射；正文等大体积派生内容可重建 |
| FileLocation | 逻辑资源对应的磁盘位置与校验结果；一个资源可有多个已验证副本 |
| Anchor | 指向某个资源修订内的位置或范围；含定位器、恢复信息和解析状态 |
| Progress | 本地用户在资源修订上的最后位置、已消费区间、完成状态与历史 |
| ContentObject | 笔记、白板、思维导图、粗剪等创作对象的公共封装 |
| Reference | 从创作对象或其局部指向资源锚点或另一对象/局部，表达引用、嵌入与关联 |
| Project / ProjectMaterial | 创作目标、范围、术语与材料引用集合 |
| CaptureSession | 原始录音片段、采集设备信息、时钟映射、内容位置和处理状态 |
| Transcript | 转写原文、分段时间、提供者信息、语言与修订历史 |
| DerivedArtifact | AI 或提取任务的结果与来源：输入引用、配置、生成时间、结果修订 |
| ObjectRevision | 创作对象的历史修订或可恢复检查点，用于差异、冲突与撤销 |

## 3. 身份、范围与版本

### 3.1 公共约定

- ID 使用应用生成的稳定 UUID 或等价无路径标识，跨导出导入尽可能保持。
- 时间点以 UTC 时间保存；录音同步另用单调采集时钟，不能用墙上时间推算媒体进度。
- 创作对象修订 `revision` 是单调递增整数；成功修改后增加。
- `schemaVersion` 表示载荷格式，`resourceRevisionId` 表示原始内容版本，二者不能混用。
- 文件内容指纹、解析器版本与规范化版本共同决定解析表示是否有效；重排页面或升级解析器不会伪造一个原始内容变化。
- 对象的归属范围为个人资源库或一个创作项目。另一个项目通过材料引用复用，不隐式转移所有权。

```ts
type ObjectScope =
  | { kind: 'library' }
  | { kind: 'project'; projectId: string };

interface ContentObject<TPayload = unknown> {
  id: string;
  type: string;                 // notes.document / board.canvas / mindmap.tree 等
  ownerModuleId: string;
  scope: ObjectScope;
  schemaVersion: number;
  revision: number;
  title: string;
  payload: TPayload;
  attachmentIds: string[];      // 公共可枚举清单，支持未知模块备份与导出
  preview: { text?: string; thumbnailAttachmentId?: string };
  createdAt: string;
  updatedAt: string;
  deletedAt?: string;
}
```

公共封装持久保存 payload、预览和附件引用。所有用户附件必须在公共 attachmentIds/附件引用表登记，跨对象引用必须进入公共 reference 表，不能只藏在私有 payload 中。模块停用或未知时，宿主能保留和导出载荷，但不擅自解释或修改其私有结构。

### 3.2 四种变化的不同处理

| 变化 | 处理 |
| --- | --- |
| 文件改名/移动，内容一致 | 更新 FileLocation，业务 ID 和来源版本保持 |
| 文件内容改变 | 产生新 ResourceRevision，已有 Anchor 继续固定旧版本 |
| 笔记正文或白板布局改变 | 增加 ContentObject.revision，按需保存历史与撤销信息 |
| 插件数据结构升级 | 增加 schemaVersion，执行版本迁移并保留迁移前备份 |

## 4. 资源导入与内容版本

### 4.1 导入步骤

1. 用户选择文件或目录，平台层确定允许访问的根与有效路径。
2. 识别资源候选，枚举有限范围的容器条目，探测格式与大小。
3. 使用文件大小、时间等快速信息进行初筛，后台内容指纹确认重复或变化。
4. 建立 Resource 与不可变 ResourceRevision，保存源条目身份；生成 ParsedRepresentation、结构清单与可用性状态。
5. 将已解析段落、页面或字幕片段送入派生索引，保存来源版本与定位器。

快速指纹不能独立证明两个资源完全相同。疑似重复项可以等待完整校验或由用户处理，不能仅以同名文件合并记录。

### 4.2 结构清单

- 小说清单包含正文部件、章节层级、规范化文本规则和源文档位置映射。
- 漫画清单包含稳定页面 ID、原始条目、图像指纹、尺寸、方向和顺序。
- 视频清单包含持续时间、流信息、时间基、起始时间偏移、字幕附件和可选关键帧信息。
- 网页资料保存 URL、获取时间、提取正文、内容指纹与本地快照；后续重新抓取属于新修订。

解析器升级产生新的 ParsedRepresentation；如果新的规范化规则影响文本偏移，需要保留旧规则标识并提供定位转换，不能直接以新偏移覆盖旧锚点。被锚点引用的解析表示元数据、源条目身份和必要位置映射必须保留，不随普通缓存清理删除；大体积解析正文可在相应规则可用时重新生成。

EPUB/MOBI 的重排正文进入规范化文本表示，固定版式和 PDF 页面保留稳定页面身份与页到文本/图像映射。可选文本层使用 text 定位并绑定表示版本；扫描页/漫画区域使用 image 定位，不伪造字符偏移。原文件指纹与位置映射独立于渲染缓存，解析器或页面顺序变化后可校验恢复。视频清单保留音轨/字幕轨 ID，VFR 按时间戳定位，不按固定帧率推算时间。

### 4.3 媒介类型、作品序列、封面与书架状态

本节是媒介类型、作品、序列、封面与书架状态的领域语义正本；具体表结构由实现决定。

- **媒介类型属于资源。** 取值 novel、comic、video（保留 audio、file）。EPUB/PDF/MOBI 既可能是小说也可能是漫画，类型由用户导入时选择、系统按内容给建议，之后可改。改类型不新建修订、不搬迁锚点；已有锚点按定位类型在支持它的阅读器中解析。
- **作品含有序资源。** 一部作品可包含多个资源（卷、话、集、SP），每个资源有序号标签和排序键；目录导入为一部作品，按自然排序与文件名解析排序。资源可移到另一部作品，资源 ID、修订、锚点和进度不变。
- **漫画图片按需读取。** 页面清单只保存身份与尺寸等元数据，图片字节从原件按需读取；显示用的缩小图和切片是可重建缓存，不以 BLOB 写入数据库。
- **封面分权威与可重建两类。** 从 Bangumi 下载或用户指定的封面原图是权威数据（进入备份与资料包），从文件提取的封面与所有缩略图属于缓存。作品记录当前选用的封面；用户选择或锁定后自动刷新不得替换。按 A-51（Q-20），权威封面原图按内容哈希存入数据库的独立图片表，不再放附件目录；列表查询不读取图片字节，显示经媒体协议句柄读取，缩略图仍在缓存。
- **书架状态属于作品。** 取值无、想读、在读、已读、搁置，由用户设置；首次打开可由“无/想读”自动变为“在读”。它与 Progress 的完成状态分别保存：书架状态表达用户意图，Progress 记录实际消费。
- **作品进度是汇总。** 列表显示的“当前话/页、百分比、已看集数”由各资源 Progress 计算，不另存第二份进度。
- **播放副本是派生缓存。** 无硬件 HEVC 或音轨不受支持时生成的本地播放副本记录对应原件修订、生成原因和编码器版本；锚点、进度与帧号始终基于原件时间线，副本可删除重建。
- **资料来源可有多个。** 提供者实例至少包括在线的 Bangumi 和读取文件内置资料（EPUB OPF、ComicInfo.xml、容器标签）的本地实例；字段投影按外部扩展 4.3 的优先级，每个字段的候选与来源可解释。“相关作品”只由有来源的结果组成（外部关联条目、本库标签相近），不是模型生成。
- **网络同步的资料都在数据库（A-51）。** 关联或刷新一个条目时，保存条目快照、关联条目、剧集、角色（名称、关系、简介、声优列表）与制作人员（名称、职务、参与集数）；角色头像等小图与封面原图一样存入图片表。外部关联只在用户确认后建立；刷新得到新快照后，先与当前投影比较，用户确认后才更新，用户覆盖与锁定始终优先。快照不保存凭据，也不保存整份原始响应。

### 4.4 资源库路径与后台扫描

本节对应 A-50。

- **资源库路径。** 记录路径、媒介、是否参与自动扫描、创建时间与上次扫描结果。路径下的文件只建立索引、不复制不移动；移除路径后不再扫描，它下面的资源不能再打开（A-86），已有作品、进度和记录保留，加回路径即可恢复。资源库的内容由资源库路径下的文件决定（A-69），没有可以挑选任意位置文件的独立“导入”；以前单独导入、不在任何路径下的资源标为“库外”（A-80：位置的 `library_path_id` 为空），提示把所在文件夹加为路径。下载目录在第一次用到时登记为路径。
- **资源位置（A-80）。** 文件位置是“资源库路径 + 相对路径”（`file_locations.library_path_id`、`relative_path`，相对路径统一用 `/`，`.` 为路径本身），只有 `packages/app-core/src/library-locations.ts` 把它换成磁盘路径；库外位置只把旧路径留作文字（`legacy_path`），资源不能打开阅读，但它的笔记、书签、录音与对话仍可见。资源库路径可以换文件夹（核对抽样指纹一致后只改路径记录），`managed = 1` 的路径是应用管理的，跟随资源分区，存放粘贴的文本和恢复的媒体。
- **作品划分。** 路径下的每个子文件夹是一部作品，文件夹内可识别的文件（漫画的图片文件夹视为一个资源）按相对路径自然排序成卷/话/集；直接放在路径下的文件各自是一部作品。作品以文件夹名或文件名命名；TXT 与 PDF 没有书名元数据，首行通常是章节标题，所以资源也以文件名命名，EPUB/MOBI 用书内元数据的书名。用户之后可移动资源或合并作品，再次扫描不撤销用户的调整。
- **增量扫描。** 保存每个文件的相对路径、大小与修改时间；三者不变时跳过，不重新计算指纹。新文件按重复规则处理（同指纹已存在则只登记新位置）；内容变化按修订规则生成新修订；文件消失时把位置标为不可用，保留作品、锚点和记录，不删除；同指纹出现在新路径时重新关联位置（只对最新修订、不对应用托管的副本；原文件仍在则视为第二份拷贝，照常导入）。挂在资源上的笔记、书签、录音和资源会话的对话不随文件消失，作品主页上不可用的资源仍能打开它的“内容视图”，并可手动“重新定位”到另一个文件。资源被移走而作品空了时：只要作品持有用户写的东西（术语、作品词典、改过的字段、笔记、对话），作品就留着，作为没有资源的作品；只持有文件与在线条目资料的空作品才清除（A-67）。
- **版本（A-68）。** 版本不是新实体，而是派生：关联到同一个 Bangumi 条目、同一媒介、至少有一个资源的作品归为一组，书架与总览每组只列一个入口（取最近打开的版本），作品主页的“版本”选择器列出同组作品，切换时在另一个版本里找同一集或同一卷并按位置比例对齐进度。取消关联即拆开，数据没有合并或移动；没有关联的作品各自显示。同一个作品里同一集的两个文件仍是两个资源。
- **扫描任务。** 阶段为发现文件、比对、计算指纹、读取清单或探测、提取封面；记录已处理与总数、当前项、开始与结束时间、取消与失败原因。目录遍历、指纹与探测不在主进程同步执行，写入按小批次事务提交；取消后已提交的批次保留。扫描不访问网络。

## 5. 来源锚点协议

### 5.1 数据结构

```ts
type SourceLocator =
  | {
      kind: 'text';
      partId: string;
      representationId: string;
      normalizationVersion: string;
      range: { start: number; end: number };
      quote?: { exact: string; prefix?: string; suffix?: string };
      sourceCfi?: string;
    }
  | {
      kind: 'image';
      pageId: string;
      region?: { x: number; y: number; width: number; height: number };
    }
  | {
      kind: 'temporal';
      startMs: number;
      endMs?: number;
      trackId?: string;
    };

interface Anchor {
  id: string;
  resourceId: string;
  resourceRevisionId: string;
  locator: SourceLocator;
  preview?: { text?: string; attachmentId?: string };
  createdAt: string;
}
```

锚点的目标版本不可被后台任务偷偷替换。显式重新定位可以创建新锚点，并记录 `replacesAnchorId` 和修复原因；使用它的引用在确认后迁移。

### 5.2 文本定位

- 内部文本范围使用规范化文本上的 Unicode 码点偏移，采用左闭右开 `[start, end)`；起止相同可表示书签位置。
- DOM、CFI 和内部文本的偏移分别进行转换与测试，避免中文、组合字符和 emoji 造成错位。
- 规范化规则必须版本化，明确换行、空白、隐藏内容与段落分隔处理。
- EPUB CFI 可作为源结构定位信息；渲染清理后的 DOM 通过源映射连接到规范化结构。
- 同时保存适量原文与前后文，用于核对与恢复；出现多个同等匹配时交由用户选择。
- 页码与滚动比例用于显示和快速恢复，不承担永久引用身份。

文本范围和引用片段必须明确定位语义。内部规范化规则独立保存并版本化，不能假设不同格式的偏移编码天然一致。

### 5.3 图像定位

- 页面 ID 由资源清单维护；阅读方向、单双页和重排仅改变展示。
- 实现：`ImageLocator` 只解析到它所属的资源修订；页面清单（页 ID 序列、尺寸、哈希、是否可读）在 `resource_revisions.layout_json`，坏页保留为不可读而不使整本失败。
- 区域坐标基于处理原始方向后的完整页面，取值在 `[0, 1]`；宽高为正，区域不超出页面。
- 翻转、缩放、裁边等视图操作要映射回源页面坐标。
- 页面图像重复时，内容指纹可能相同，因此恢复还需要原始条目和邻近清单信息。

### 5.4 媒体定位

- 时间以资源的规范化呈现时间轴表示，单位毫秒；保存底层流起始偏移和时间基用于转换。
- 实现：规范化时间轴为“原件容器时间减去容器起始偏移”，探测结果保存偏移；帧号从 1 开始，按帧时间戳索引换算（VFR 与非零起点都按时间戳）。起止超出总时长 1 s 以上的定位被拒绝；播放副本不改变这条时间轴（逐帧比较偏差 ≤ 1 ms）。
- 时间区间采用左闭右开，`endMs > startMs`；点引用可以只保存 startMs。
- 播放倍速不改变来源时间；导出后新文件的时间轴不能直接替代来源时间轴。
- 不同剪辑版、重新编码或片头增减后的文件要重新校验，不能仅因时长相近而自动复用时间锚点。

### 5.5 锚点解析结果

解析接口返回 `resolved`、`needs_review`、`missing_resource`、`missing_revision`、`missing_capability` 或 `unresolved`，并附匹配依据。

文本解析结果的 `codePointRange` 是规范化文本上的已解析码点范围，供分窗读取和来源高亮使用；兼容保留的 `utf16Range` 只供 DOM 偏移转换。引文恢复成功时两者对应同一个新位置；`needs_review` 的多个候选不得由界面自动选择首项。此字段增补不改写已保存 locator 或资源修订。

顺序为：确认身份与版本 → 验证直接定位 → 使用受限的恢复信息匹配 → 返回精确结果或待确认候选。没有可靠匹配时明确失效，保留记录内容与修复入口。

### 5.6 打开会话的状态边界

视图会话 ID 关联资源或工程及其版本；活动位置、选区、划线、笔记修订与播放状态由所属业务模块提供。界面展示位置、Agent 会话 ID、AgentRun 和 Profile 不共用一个身份。发送任务冻结原会话和目标，切换/休眠不改变已有授权。未播放媒体可以释放解码器和缓存，但进度与用户记录作为持久数据保留；恢复需重新核对资源版本。协议新鲜度与材料预算见 [Agent 协议](agent-and-plugins.md#4-上下文协议)。

## 6. 进度与防剧透边界

Progress 至少保存 `resourceId`、`resourceRevisionId`、`lastLocator`、`consumedRanges`、`completionState`、`lastInteractionAt` 和历史修订。

- 小说使用文本部件/区间，漫画使用页面及必要区域，视频使用来源时间区间。
- 阅读展示、播放经过和用户明确标记产生进度；跳转中间的范围不自动计入。
- 完成状态为用户可修正的业务状态，不以打开结尾一次作为唯一判断。
- 进度写入可合并相邻区间，保持足够精度与合理大小；保留明确的版本关联。
- 已读约束和用户设置的防剧透边界分别保存；用户可以主动允许某章或某集内容进入上下文。
- 检索首先按允许资源和允许范围筛选，再排序与摘要；后续材料提取也必须重复检查范围。

### 6.1 工作上下文与按上下文的进度（A-94、A-96）

工作上下文是“在哪里工作”：一个项目，或“最近”。上下文的编号是项目编号，“最近”在数据库里是空字符串、在命令的参数里是 `null`。标签与布局、对话、阅读观看进度、对话停靠栏显示哪段对话按上下文分开；资源、作品、笔记、录音、截图、书签、词典与项目对象不分上下文，各只有一份。

`progress` 的主键是（`context_id`、`resource_id`、`resource_revision_id`）：同一个资源修订在每个上下文里各有一份最后位置、已消费区间与完成状态。视图 `progress_latest` 给出每个修订在所有上下文里最近一次互动的那份；视图 `progress_furthest`（A-129，schema v15）给出每个修订在所有上下文里看得最远的那份（任何一处 `completion_state = 'completed'` 即优先取已完成，否则取 `percent` 最大的一行，相同时取较新互动）。此外，“最近”媒介列表的移除记录存在 `recent_dismissals(key PRIMARY KEY, dismissed_at)`（`work:<id>` 或 `resource:<id>`），只隐藏最后互动不晚于 `dismissed_at` 的“最近”列表项，不删 `progress` 与用户内容。读进度的地方分四类，同一个文件在多个上下文里打开时各取其所需：

| 用途 | 取哪份 | 读取处 |
| --- | --- | --- |
| 阅读器恢复与保存位置、`progress.get` / `progress.set`、已读区间、续读续看、手动标记与重置 | 当前上下文的 | `progress-service`、`reading-service`、`product-app`（会话打开） |
| 资源库卡片的百分比与“已读/已看”、按进度排序、作品主页展示的总进度 | 所有上下文里看得最远的（`progress_furthest`；任何一处读完就算读完）；不是当前上下文的，注明来自哪一处；作品主页另列出各上下文各自的位置 | `works-service`、`works-versions`、`resource-content` |
| “最近打开”排序与侧栏“最近”分组 | 所有上下文（或“最近”上下文）里最近一次互动的（`progress_latest` / `last_interaction_at`） | `works-service`、`works-delete`、`sidebar-service` |
| 防剧透的已看前沿、Agent 的已看范围、字幕窗口 | 所有上下文里最远的 | `progress-service` 的 `frontierConsumed` 与 `frontierProgress`，经 `agent-materials`、`reading-service`（`rangeConsumed`）与截图的已看检查调用 |

在一个上下文里第一次打开别处看过的资源，从头开始，标签顶部提示“在「某上下文」看到某位置，跳过去”；跳过去后按当前上下文记录。重复报告相同的位置不抬高“最近一次”的时间（`last_interaction_at` 只在位置、已消费区间或完成状态变化时更新），所以在上下文之间来回切换不会改变排序或来源标注。

## 7. 笔记、白板和思维导图

### 7.1 笔记

笔记 payload 由有序块构成。每个块具有稳定 `blockId`、类型和内容；块 ID 在移动和编辑时保持，在复制时重新生成。首版围绕标题、段落、列表、引用、代码/纯文本和嵌入块实现。

原文摘录、用户评论、转写原文和 AI 整理稿有不同来源标签。用户编辑整理稿形成新修订，后续重跑模型生成候选结果，不能覆盖用户已编辑的版本。

停靠栏的笔记气泡（A-48）就是普通笔记：一次发送创建一个笔记对象，正文为输入的文字，发送时的选区、页面区域、时间点或区间作为锚点，所属作品与资源会话一并记录；作品主页发出的笔记只关联作品。停靠栏消息流按时间合并该会话的笔记、录音（CaptureSession 与转写段）和 Agent 消息，不复制任何一方的数据。

### 7.2 白板

白板 payload 包含卡片、连线、分组和布局。卡片的 occurrence ID 标识本次摆放；其 referenceId 标识所引用的内容。相同笔记可以在白板出现多次，每次有自己的位置和尺寸。

移动卡片只修改白板布局；通过卡片编辑源笔记则调用笔记命令，并更新源笔记修订。两类操作分别进入对应对象的撤销记录。

### 7.3 思维导图

思维导图 payload 包含稳定节点 ID、文本或引用、parentId、同级顺序、折叠状态和布局设置。父子关系必须形成单根树，节点只能有一个结构父节点，不能移入自己的后代。

节点可附加跨对象关联，但这些关联不改变树的父子结构。引用同一材料的两个节点仍是两个独立节点。

### 7.4 引用与嵌入

```ts
type ReferenceTarget =
  | { kind: 'anchor'; anchorId: string }
  | { kind: 'object'; objectId: string; partId?: string };

interface Reference {
  id: string;
  sourceObjectId: string;
  sourcePartId?: string;
  target: ReferenceTarget;
  relation: 'quote' | 'embed' | 'related' | 'material';
  presentation: 'link' | 'card' | 'inline';
  versionPolicy:
    | { kind: 'live' }
    | {
        kind: 'snapshot';
        targetRevision:
          | { kind: 'resource'; resourceRevisionId: string }
          | { kind: 'object'; revision: number };
        snapshotAttachmentId: string;
      };
}
```

来源 Anchor 自身已经固定资源修订；对它选择 live 只表示展示当前解析状态，不允许切换来源版本。创作对象 live 引用展示最新可访问修订，snapshot 展示固定快照。快照的 targetRevision 类型必须与引用目标相符，资源修订 ID 与对象整数修订不能互换。

- 默认嵌入为实时引用，复制通过独立命令创建新对象。
- 公共引用表维护正向与反向关系；对象 payload 引用 referenceId，修改二者在同一事务提交。
- 渲染时传递祖先对象链并设置展开深度，默认最大 3 层；遇到循环显示链接卡片。
- 模块不可用时展示公共预览和来源信息；不执行未知载荷。
- 部分引用跨项目时，需要明确加入当前材料范围；建立链接本身不会扩大 Agent 授权。

## 8. 项目与材料范围

Project 保存名称、目标、状态、术语表引用、默认工作区和默认模型路由覆盖。ProjectMaterial 保存目标资源/锚点/对象、加入时间、标签和排序。

项目材料关联和对象所有权分别维护。删除项目先进入可恢复状态，项目拥有的对象按明确规则归档；外部引用的个人资源和个人笔记不随之删除。

首版没有多用户权限体系，但 Agent 仍有按项目和任务计算的有效范围：用户授权与任务材料范围的交集，并扣除进度、对象状态等限制。

## 9. 语音采集与位置映射

### 9.1 时间数据

CaptureSession 保存采集时钟域、录音起点、设备选择、采样信息、采集时的音频保留选择和实际存储状态；音频附件可为长期保留、处理暂存或已清理。会话、转录与位置身份不能依赖音频文件仍然存在。CapturePositionEvent 记录：

```ts
interface CapturePositionEvent {
  captureOffsetMs: number;       // 相对真实采集起点
  clockDomainId: string;
  resourceId?: string;
  resourceRevisionId?: string;
  locator?: SourceLocator;
  playing?: boolean;
  playbackRate?: number;
  reason: 'start' | 'speech_start' | 'sample' | 'seek' | 'pause'
    | 'resume' | 'rate_change' | 'resource_change' | 'stop';
}
```

音频使用采样偏移或采集时间戳建立映射，不能使用上传完成、音频 chunk 到达或模型返回的时间。跨时钟域时保存校准关系与误差，无法满足精度时允许用户手动修正。

### 9.2 绑定规则

1. 启动录音时立刻记录资源与位置，保证即使没有识别结果也有初始来源。
2. 每个可核实的语音区间按原始采集起止偏移建立引用。缺分段时间时只能给已知采集片段的粗粒度来源，明确标为待校准/可调整；不能把 ASR 返回时间或均分文本当作精确时间戳。
3. 播放期间记录定期样本和暂停、跳转、倍速等事件，按分段时间映射来源区间。
4. 同一个连续播放区间可用来源时间起点与倍速插值；遇到跳转或切换资源必须切段。
5. ASR 段落匹配录音偏移，生成一个或多个来源锚点，不把不连续片段合成虚假的连续区间。
6. 小说取片段当时的资源修订与语义位置/选区，不用排版页码代替稳定定位；漫画保存页面身份与对应清单修订，展示页码只是视图。翻页与资源切换同样产生事件，一个语音段跨事件时拆段或保留多个锚点。

### 9.3 人声筛选与分段映射

一次录音可持续几十分钟。先在本地识别人声活动区间，保留必要边界余量以避免截断语音，再按 ASR 的格式、时长和大小限制准备上传块；无人声录音不上传。音乐、静音与噪声的筛选效果必须实测，不将背景对白识别等同于用户口述识别，也不预设具体筛选库或模型。

映射链为：**原始采集区间 → 人声片段/上传块 → 转录段 → 来源锚点**。人声片段有稳定身份及原始起止偏移；上传块保存自身偏移到原始区间的映射，拼接后的间隙、边界余量和重叠部分可追溯。返回段时间先转换到原始采集轴，再结合 CapturePositionEvent 解析小说位置、漫画页或动画播放时间。筛掉十分钟静音不能把其后的原始采集位置前移十分钟；去重也不能重复创建笔记或丢失锚点。

提供者仅返回纯文本时，可采用独立且已有时间映射的语音块建立块级转录，或经验证的对齐能力补时间；不能伪造句/词级时间戳。一个块跨多个来源边界时保留多锚点并标明粒度，无法精确对应的部分允许手动校准，不计作精确分段验收通过。取消、重试和晚到结果固定原会话、片段和映射修订，不绑定返回时的阅读焦点。

### 9.4 原文、整理与修订

录音 → Transcript 原文 → DerivedArtifact 整理候选 → 用户可编辑的笔记。各阶段保存输入和输出关系。

保留音频时，原始片段成为受保护附件，可按原始区间回放。选择不保留时，处理所需音频仅暂存；成功路径必须先确认转录文本、原始区间、分段身份和来源映射持久化，再清理暂存与上传派生音频。全程无人声仍保存会话结果与位置记录，再按策略清理。清理失败显示待清理并支持重试，不能提前显示已删除。

失败/取消不删除已确认长期保存的片段。临时音频按明确的失败/取消清理策略显示可恢复、待清理或已清理；具体时机见 Q-05，尚未定稿前原型不自动删除。重新识别或整理形成新尝试/新修订，只有音频可用时才承诺无需重新录制的 ASR 重试。音频清理后，笔记与转写仍保留原始时间间隔、来源和修订，并明确“未保留/已清理”，不能显示可播放的假入口。设置变更只影响后续采集，不追溯删除既有附件；本地清理不承诺远端服务同步删除。

本节新增筛选、保留与回顾契约属于 A-30，已实现（自检结果与限制见[实现现状](../delivery/status.md)，产品验收见 AT-57—59）。实现取舍：筛选使用 Silero VAD（见 [语音模块](../modules/voice.md)）；ASR 只返回整块文本时整块是一个“粗定位、待校准”片段；暂停不开新锚点，翻页、选区变化、跳转与资源/集切换开新锚点。

### 9.5 应用内听写、词库扩展与听写记录

应用内听写（`VOICE-10`—`VOICE-17`，A-130、A-131）面向 MANGA 内的可输入控件直接输入文字，与带来源锚点的长录音笔记（`CaptureSession`）是两条独立链路：听写不写 `capture_sessions` 或 `capture_position_events`，不生成位置锚点，单次最长 5 分钟，PCM 采样默认只在内存中流转并随本次会话结束释放。

听写会话状态机为：

`recording` → `trimming` → `recognizing` → `correcting` → `polishing` → `done` | `no_speech` | `failed` | `cancelled`

（当所选本地离线模型尚未驻留推理子进程时，界面额外提示正在载入模型 `loadingModel: true`）。`trimming` 在本地用 Silero VAD 裁除首尾静音（两侧保留 300 ms 余量）并将超过 1 s 的句中停顿压缩为 400 ms 静音，整段无人声直接进入 `no_speech` 且零外部请求；`recognizing` 经统一的 `AsrEngine` 送往用户选定的唯一引擎（本地 `sherpa-onnx` 子进程、OpenAI 兼容 `/audio/transcriptions` 或 `/chat/completions` `input_audio`），识别结果若仅复述提示或热词则判为无效结果；`correcting` 基于全局与作品词库及多读音倒排索引执行确定性高把握替换并召回低把握候选词；`polishing` 按档位（`raw`、`light`、`formal`）决定是否调用文本模型润色及简繁统一，违背四道防过度纠错约束或超时/报错时退回 `correctedText` 并记录 `fallbackReason`。

词库在 `dictionary_terms` 基础上拆出 `dictionary_aliases` 一对多读音与别名表（支持 `alias`、`heard`、`kana`、`romaji`、`english`），增加类别（`character`、`actor`、`work`、`term`、`other`）、停用标记与误改屏蔽列表 `blocked_json`，同时保留原 `heard` 列以维持资料包严格 schema 兼容。Bangumi 角色与人物详情缓存于可重建的 `bangumi_details` 表，提取的中文名、别名、假名与罗马字写入自动别名且不覆盖手写词条。用户插入后 60 秒内在同一输入处修改专名产生的候选写入 `dictionary_suggestions`（`pending` / `accepted` / `ignored`），经用户确认才进入正式词典。每次完成听写写入仅限本机保留 30 天的 `dictation_history`（仅当用户在设置开启“保留最近 24 小时的听写音频”时把 WAV 写入 `<应用数据根>\dictation-audio\` 并在 `audio_expires_at` 到期后自动清理）。`dictation_history`、`dictionary_suggestions` 与 `bangumi_details` 均对 Agent 不可见，且不进入可移植资料包与项目包；`dictation_history` 在升级与迁移备份中一并剔除。

## 10. 粗剪项目

粗剪作为 ContentObject 的一个类型，payload 保存有序 ClipSegment：来源资源与修订、请求区间、排列顺序、备注和引用 ID。首版使用单个串行序列，不引入复杂多轨合成。

导出生成独立 ExportPlan，包含输出容器、流选择、兼容性报告、每段请求区间、计划实际区间和是否重编码。无转码计划必须通过后端探测；不满足时返回明确原因。

导出结果保存实际处理区间、来源到输出的时间映射、输出指纹与任务记录。用户确认的片段标记继续保留原请求值，以免为适应关键帧而失去最初意图。

## 11. SQLite 与文件存储

正式存储适配采用 [ADR-0007](../decisions/0007-technology-stack.md) 选定的 better-sqlite3 + Drizzle（产品已使用，当前库结构版本 16）。驱动/ORM 替换须保持本文对象身份、修订、事务事件、迁移与资料包协议，不能因更换库重建用户数据或直接采用其他产品的数据表。

### 11.1 建议逻辑表

| 分组 | 表/集合 | 数据性质 |
| --- | --- | --- |
| 资源 | work、edition、resource、resource_revision、file_location、progress | 权威业务数据 |
| 解析元数据 | parsed_representation 与被引用的位置映射 | 需保留的定位元数据；大体积派生正文与可重建缓存分开 |
| 内容 | content_object、object_revision、anchor、reference | 权威业务数据 |
| 项目 | project、project_material | 权威业务数据 |
| 采集 | capture_session、capture_position_event、transcript、derived_artifact | 原始记录与明确来源的派生结果 |
| 语音词库与听写 | dictionary_terms、dictionary_aliases、dictionary_suggestions、dictation_history、bangumi_details | 个人与作品词库（权威业务数据）、待确认学词建议、仅存本机的 30 天听写记录与 Bangumi 详情缓存 |
| 运行 | agent_session、agent_run、agent_proposal、job、job_attempt、operation、domain_event | 运行恢复与审计 |
| 配置 | module_config、provider_connection、model_profile、task_binding | 不含明文凭据的配置 |
| 附件 | attachment、attachment_reference | 文件身份与引用关系 |
| 索引 | text_fragment、fts_index、embedding_index_metadata | 可重建投影 |

**库结构增量（版本 6 → 7）。** 版本 6 追加书签与资源附属资产（外挂字幕、字体）。版本 7 是一次只增不改的迁移，旧库保留所有行与锚点：

| 分组 | 新增或扩展 | 说明 |
| --- | --- | --- |
| 作品与资源 | `works` 增媒介类型、书架状态、作者、封面选择与状态、最近资源与打开时间、字段投影；`resources` 增序号标签/数值/类型与排序键；`resource_revisions` 增 `layout_json`（页 ID 序列或毫秒时间轴）；`progress` 增百分比 | 迁移时媒介类型由首个资源推出；其余列取默认值 |
| 封面 | `covers`（来源 file/bangumi/user、内容哈希、尺寸、所在区域） | 原图在附件区，缩略图在缓存区（4.3） |
| 元数据 | `work_links` 增命名空间、条目类型、关联状态、匹配依据；`metadata_snapshots` 增抓取时间、来源地址、API 版本、是否脱离；`metadata_candidates` 增外部 ID、搜索 ID、状态 | 候选不保存远端图片地址 |
| 视频 | `media_probes`（探测与帧索引缓存，按修订）、`play_copies`（原因、状态、编码器、时间戳检查） | 播放副本是可重建缓存（4.3） |
| 采集 | `capture_sessions` 增模式、保留策略、音频状态、阶段、时长、VAD 摘要、错误；`capture_events` 增偏移与原因、资源及修订；`transcript_segments`、`capture_drafts`、`work_terms` | 9.2—9.4 的存储形态 |

**库结构增量（版本 7 → 8）。** 版本 7 尚未发布，但 `e09802f` 稳定包已创建过版本 7 的资料，所以以版本 8 追加，不改写版本 7。正式发布时 v6 → v7 → v8 在一次启动内连续执行，只备份一次。只增不改：

| 分组 | 新增或扩展 | 说明 |
| --- | --- | --- |
| 资源库路径 | 资源库路径表（路径、媒介、自动扫描、扫描结果）；文件登记表（路径 ID、相对路径、大小、修改时间、资源与修订）；扫描任务记录；`resource_revisions(resource_id, created_at)` 与 `file_locations(resource_revision_id)` 两个索引 | 4.4；索引由 5000 文件扫描的规模基准发现缺失后补入，v8 新库与迁移库一致 |
| 网络资料 | 图片表（内容哈希主键、MIME、尺寸、字节、来源地址与抓取时间，不含凭据）；角色、制作人员表（外部 ID、关系、声优或职务、头像哈希）；`covers` 改为引用图片表 | 4.3；迁移时把已有封面原图文件导入图片表并校验哈希，原文件按附件引用规则处理 |
| 快捷任务 | 快捷任务表（名称、模板、适用页面、附带画面、发送方式、排序、启用、是否内置） | A-52 |
| 操作日志 | 日志表（时间、操作者、类别、动作、对象、摘要键与参数、结果、请求 ID） | 保留约 180 天或 5 万条，取先到者；进入备份，不进入资料包，不含凭据与正文 |
| 运行用量 | `agent_runs` 的用量记录增加模型、输入/输出令牌、耗时 | 服务未提供的值为空，界面显示“未提供” |
| 笔记 | 笔记与作品、资源会话的关联（如尚无） | 7.1 的气泡映射 |

**库结构增量（版本 9 → 10）。** 该版本的所有改动合成一次迁移；沿用既有做法：迁移前备份、DDL 与版本发布同一事务、失败回滚、中断后重做。

| 分组 | 新增或扩展 | 说明 |
| --- | --- | --- |
| 资源位置 | `file_locations` 增 `library_path_id`、`legacy_path`，`relative_path` 改为相对资源库路径的路径；`library_paths` 增 `managed`；`capture_sessions` 增 `audio_file_id` | 迁移为每条位置找包含它的资源库路径并换算；找不到的标为库外，旧路径存入 `legacy_path`；托管在附件目录的媒体在 `file_moves` 里记一条“复制进应用管理的位置”，逐个校验大小，原文件不删 |
| 迁移日志 | `file_moves`（类型、起止路径、状态、错误、时间） | 被中断或失败的复制保持 pending 并写明原因，下次启动继续 |
| 作品内容 | `work_folders`（归属：条目或作品、媒介、相对目录、标题，目录唯一）、`work_files`（文件夹、作品、资源、类型、子目录、文件名、关联对象、大小，同一子目录下文件名唯一） | A-79；已有录音按录音会话找到资源与作品迁移进来 |
| 截图 | `screenshots`（资源与修订、作品、媒介、时间与帧、页与区域、尺寸、格式、字幕文本、其余元数据 JSON）；`content_objects` 增 `screenshot` 类型 | 数据库是正本，PNG 内另嵌同样的文本 |
| 弹幕 | `danmaku_matches`（按资源修订：来源、番剧与剧集编号、标题、偏移、方法、是否用户确认）、`danmaku_cache`（来源、剧集、获取与过期时间、条数、压缩内容）、`danmaku_consent`（按作品：是否允许发送文件信息） | 屏蔽规则与显示设置在元数据键 `danmaku.settings` |
| 模型配置 | `provider_connections` 增 `profile_json`、`last_test_json` | 每个模型的窗口、输出、输入类型、能力、推理等级；最近一次测试结果 |
| 调用追踪 | `agent_requests`（运行、步骤、类型、状态、开始/首字/结束时间、连接与模型、协议、脱敏后压缩的请求与响应、用量、错误、字节数、是否截断） | 按保留期限与大小清理；不进备份与资料包，迁移前的数据库副本里也先删去 |

迁移前的数据库副本是整个数据库文件的复制（`manga.sqlite.premigrate-v<升级前的版本>`，从 v9 升级时是 `-v9`、从 v10 升级时是 `-v10`），复制完成后才改名；其中不含 `agent_requests`。回滚是恢复这份副本，同一迁移可以再次运行；比应用新的库被拒绝。

**库结构增量（版本 10 → 11）。** v10 已经出现在用户试用的 Profile 里，所以该版本的所有表改动合成新的一次迁移，不改 v10 的定义；做法同上：迁移前备份（`manga.sqlite.premigrate-v10`）、DDL 与版本发布同一事务、失败回滚、中断后重做，迁移只改表，不移动任何文件。

| 分组 | 新增或扩展 | 说明 |
| --- | --- | --- |
| 资源 | `resources` 增 `left_work_at`（离开作品的时间，空表示从未离开）；`work_id` 在条目删除后为空 | 删除条目（A-87）时资源留下、作品为空，并记下时间；扫描与导入看到 `left_work_at` 不为空的资源时不把它重新分组（Q-30）；“归入作品”或“匹配条目”把它放回作品并清空这一列 |
| 已删除的作品 | `removed_works`（作品标识、删除前的标题、媒介、删除时间） | 只挂在作品上的内容（作品级笔记、作品会话、作品词典）的 `work_id` 仍指向这一行，所以它们带着删除前的标题，在记录标签（笔记管理）与词典里找得到；这是改动最小的做法，不给这些内容表各加一列标题 |
| 作品内容 | `work_files.work_id` 可以为空（SQLite 重建表，数据与索引原样复制）；文件类型增 `note`；`work_folders` 的归属增 `resource`（每个没有关联条目的资源文件一个文件夹） | A-88；一个文件属于它的资源，作品为空时仍有地方放；归属是条目（`subject`）、作品（`work`）或资源（`resource`），同一归属与媒介只有一个文件夹 |
| 截图 | `screenshots.work_id` 可以为空（重建表） | 资源离开作品后，它的截图仍在 |
| 重排标记 | 元数据键 `workLayout`：升级时已有数据的库为 `pending`，新库与重排完成后为 `settled` | 文件重排与补写笔记文件是启动后的后台任务（不在迁移事务里）：按批进行（每批 50 个文件），每批之间让出事件循环，每个移动先记进 `file_moves` 再做，做完才把标记改为 `settled`；中途停止或失败，下次启动从标记继续，已经就位的不再动，笔记文件不重复写 |

资料包与备份带这两处（资料包清单有 `removedWorks` 与资源的 `left_work_at`，早于 v11 的包照常导入）。

迁移的用例（`tests/library/schema-v11-migration.test.ts`，合成资料）：v10 资料（含关联与没关联的作品、截图、录音、笔记）升级后内容一致、文件按新规则就位；v9 → v10 → v11 连续升级；在事务内与重排做到一半时中断后重做；失败时回滚到 v10；备份与恢复往返。

**库结构增量（版本 11 → 12，A-94、A-96）。** 一次迁移完成，迁移前备份副本，单事务，失败回滚并提示原因，可中断后重复执行，第二次启动不再改动：

| 分组 | 新增或改动 | 说明 |
| --- | --- | --- |
| 进度 | `progress` 重建，主键（`context_id`、`resource_id`、`resource_revision_id`），`context_id` 非空；索引（`resource_id`、`last_interaction_at`）；视图 `progress_latest` | 已有记录全部归入“最近”（空字符串） |
| 对话 | `agent_sessions` 以 `project_id` 为上下文，`mode` 只在迁移时读取；元数据键 `conversation.current.recent` 与 `conversation.current.project.<编号>` | `project` 类补齐 `project_id`；项目在 v11 已删除的项目会话成为“最近”里的普通对话（与现在删除项目的处理相同）；其余归入“最近”；两种模式下同一（kind、target）各有一段对话时，较新的一段是它在“最近”里的对话，另一段成为“最近”里的普通对话，标题后注明原模式；运行、消息与工具事件不动 |
| 录音 | `capture_sessions.mode` 不再使用 | 录音的上下文按所属会话推出，没有会话的归入“最近” |
| 外壳偏好 | `shell.layout` 升到 version 2：一份 `{ sidebar, dock }` 的宽度与显隐，加 `lastContext`；可选字段：图标栏的顺序、三个媒介视图的“封面 / 列表”，已存的记录照常读 | 读到 version 1 时取原娱乐模式的左右栏值转换并写回 |
| 标签与布局 | `workspace_contexts(context_id PRIMARY KEY, state_json, updated_at)` | `state_json` 经 Zod 校验（version 2，`packages/contracts/src/workspace-state.ts`）：标签（类型、目标、标题、视图状态）与关闭过的标签（最多 10 个，带关闭时所在的视图、栏与位置）属于上下文；顶层的 `preset`、`layout`、`focusedTab` 是主页的布局，`views` 是各功能视图各自的一份（A-107）。读到 version 1 时原布局成为主页的布局，每个功能视图的布局是它那一类标签按原顺序放在单栏里，写回时存 version 2。单条不超过 256 KiB，超出时先丢最早关闭的标签与看不见的视图里轻量页面的视图状态，再丢功能视图的布局，主页的布局最后丢；未知的标签类型原样保留；原两种模式已打开的资源成为“最近”的标签，工作模式里打开过的项目各有一个只含项目主页的布局 |
| 项目材料 | `project_materials.origin`（`manual` / `auto`）与 `project_material_exclusions(project_id, kind, target_id)` | 在项目里打开资源、写笔记、录音、截图时自动加入材料；用户移除后在这个项目里不再自动加入 |
| 资料包与项目包 | 资料包带按上下文的进度，项目包带该项目的进度与布局 | 旧版本导出的包照常导入，进度归入“最近” |

迁移的用例（`tests/library/schema-v12-migration.test.ts`，合成资料，v11 资料由 `tests/helpers/legacy-v11.ts` 在应用从未见过它的状态下造出）：转换结果、已删除项目留下的项目会话归入“最近”、第二次启动不再改动、在版本发布前中断后重试得到同一结果且只有一份备份、用备份还原后再迁移结果相同、较新版本的资料被拒绝且不被改动、v10 一次启动升到 v12、新库不带待转换的内容、迁移后的应用里上下文与对话与位置都在新外壳找的地方。

**库结构增量（版本 12 → 13，LOOP-05、LOOP-17）。** 一次迁移完成，做法同上（迁移前备份 `manga.sqlite.premigrate-v12`、分批的事务、失败回滚、中断后重做、较旧的版本拒绝打开）：

| 分组 | 新增或改动 | 说明 |
| --- | --- | --- |
| 任务图像 | `agent_media(hash PRIMARY KEY, mime, width, height, size, bytes, created_at)` 与 `agent_run_media(run_id, hash, ordinal)` | 内容按 SHA-256 存一份，运行按引用；运行快照里的图像只留哈希、来源、尺寸与提取方式（不再有内联的 base64）。已结束的运行过了保留期（“设置 › 智能体”的“结束后保留天数”，默认 30 天，可以设为一直保留）后去掉引用，快照里的图像标为 `expired`，没人引用的内容删除；重试过期的运行按来源与修订重新提取，来源变了就停下并说明原因 |
| 发送记录 | `agent_requests.delivery_json` | 这次请求里每份材料按什么发送（`file`、`video`、`frames`、`text`）、大小、页数或秒数与退回的原因，不含内容 |
| 视频片段 | 运行快照的 `media.clip`（资源、修订、起止、字节、哈希、来源的大小与修改时间），字节存进 `agent_media` | 片段同样受保留期约束 |
| 模型档案 | `profile_json.limits`（PDF 上限、视频片段的大小与时长上限） | 输入类型勾了 PDF 或视频时生效，旧档案读为默认值 |

迁移的用例（`tests/library/schema-v13-migration.test.ts`，v12 资料由 `tests/helpers/legacy-v12.ts` 造出）：迁移后被引用的图像的哈希多重集合与迁移前相同、备份就是原样的 v12、第二次启动不再改动、第一批之后中断能续上、写入被拒时回滚、v14 的资料被拒绝打开；打包观察 `migrate-v13` 在打包产物上重做一遍，并重试一次旧运行，核对发送的字节。

**库结构增量（版本 13 → 14，A-74、A-121、LOOP-09）。** 一次迁移完成，做法同上（迁移前备份 `manga.sqlite.premigrate-v13`、单事务、失败回滚、中断后重做、较旧的版本拒绝打开）：

| 分组 | 新增或改动 | 说明 |
| --- | --- | --- |
| 待审操作提议 | `agent_proposals(id PRIMARY KEY, session_id, run_id, project_id, kind, command_id, input_json, preview_json, target_json, reason, status, result_json, created_at, decided_at)`；索引 `agent_proposals_session_status(session_id, status, created_at)` | 项目里的 Agent 提出的待确认操作（`delete`、`rename`、`exportProject`、`editRoughcut`、`exportRoughcut`）。状态为 `pending` → `applying` → `applied` / `failed`，或 `pending` → `rejected` / `stale`；确认时目标变化也可由 `applying` 进入 `stale`。`target_json` 记录 `{kind, targetId, title, revision}`，修订是对象行、内容与历史操作的摘要字符串；删除附加反向引用摘要，项目导出附加包内数据与快照摘要。同步操作的修订核对、效果与 `operations` 回执一起提交。`result_json` 保存结果、原因与下一轮已汇报标记 `reportedRunId`；导出期间可保存主进程私有的 `_exportIntent`，不进入公开卡片，粗剪保存导出任务关联，实际完成后才记为已执行。创建回执与提议一起保存，结果只在上下文实际容纳时消费。同一对话最多 20 条 `pending`（Q-37 默认值）。删除对话或项目连同提议一并清除；提议进入完整备份，不进项目包（`.manga-project.zip`） |

迁移的用例（`tests/library/schema-v14-migration.test.ts`，v13 资料由 `tests/helpers/legacy-v12.ts` 建出后补入项目、会话与创作对象并去掉 v14 产物）：迁移前有 `manga.sqlite.premigrate-v13` 备份、迁移后 `agent_proposals` 表与索引存在且其余数据不变、中断后再次启动能完成、写入失败回滚到 v13、第二次启动不再改动、v15 的资料被拒绝打开；打包观察 `migrate-v14` 在打包产物上验证。

**库结构增量（版本 14 → 15，A-129）。** 一次迁移完成，做法同上（迁移前备份 `manga.sqlite.premigrate-v14`、单事务、失败回滚、中断后重做、较旧的版本拒绝打开）：

| 分组 | 新增或改动 | 说明 |
| --- | --- | --- |
| “最近”移除记录 | `recent_dismissals(key TEXT PRIMARY KEY, dismissed_at TEXT NOT NULL)`；删除触发器 `recent_dismissals_work_gone`、`recent_dismissals_resource_gone` | `key` 与侧栏列表项的键相同（`work:<id>` 或 `resource:<id>`）。“最近”媒介列表只列最后动作时间晚于 `dismissed_at` 的项，撤销移除或再次在“最近”里产生新的阅读观看动作后恢复显示；不影响进度、笔记、截图、录音、对话、项目列表与资源库。作品或资源从数据库删除时由 `AFTER DELETE` 触发器一并清掉对应的移除行 |
| 看得最远的进度视图 | 视图 `progress_furthest` | 对每个（`resource_id`、`resource_revision_id`）按 `(completion_state = 'completed') DESC, percent DESC, last_interaction_at DESC, context_id` 取第一行，供资源库卡片百分比、“已读/已看”标记、按进度排序与作品主页展示使用；`progress_latest` 保留供按最近打开排序等场景使用 |

迁移的用例（合成 v14 资料升级到 v15）：迁移前有 `manga.sqlite.premigrate-v14` 备份、迁移后 `recent_dismissals` 表与删除触发器及 `progress_furthest` 视图存在且既有数据不变、中断后再次启动完成、失败回滚到 v14、第二次启动不再改动、v16 的资料被拒绝打开。

**库结构增量（版本 15 → 16，A-130、A-131）。** 一次迁移完成，做法同上（迁移前生成已剔除 `agent_requests` 与 `dictation_history` 的备份 `manga.sqlite.premigrate-v15`、单事务、失败回滚、中断后重做、较旧的版本拒绝打开 v17 及以上的资料）：

| 分组 | 新增或改动 | 说明 |
| --- | --- | --- |
| 词条扩展 | `dictionary_terms` 增 `category TEXT NOT NULL DEFAULT 'other'`、`disabled INTEGER NOT NULL DEFAULT 0`、`blocked_json TEXT NOT NULL DEFAULT '[]'`；保留 `heard` 列以维持资料包严格 schema 向后兼容 | 迁移按已有 `source` 回填类别（`metadata:%:character:%` → `character`，`actor`/`person` → `actor`，`work` → `work`，`manual` → `term`，其余 `other`），并把非空 `heard` 同步写入 `dictionary_aliases(kind='heard')`，保留既有词条、来源与“手写优先”语义 |
| 多读音与别名 | `dictionary_aliases(id PRIMARY KEY, term_id REFERENCES dictionary_terms(id) ON DELETE CASCADE, alias, kind, source, created_at)`；唯一索引 `dictionary_aliases_unique(term_id, alias, kind)` 与词条索引 | `kind` 支持 `alias`、`heard`、`kana`、`romaji`、`english`；随所属词条删除级联清除；资料包（`library-package`）在保留既有字段的基础上可选携带 `category`、`disabled`、`blocked` 与 `aliases` |
| 从修改中学词 | `dictionary_suggestions(id PRIMARY KEY, scope, work_id REFERENCES works(id) ON DELETE CASCADE, term, heard, score, status, created_at, updated_at)`；唯一表达式索引 `(scope, IFNULL(work_id, ''), term, heard)` | 记录听写插入后 60 秒内用户编辑产生的专名建议（`pending`、`accepted`、`ignored`）；忽略后同一组不再提示；不进入资料包与项目包 |
| 听写记录 | `dictation_history(id PRIMARY KEY, work_id REFERENCES works(id) ON DELETE SET NULL, engine_kind, engine_id, model_id, polish_mode, raw_text, corrected_text, final_text, fallback_reason, timings_json, replacements_json, audio_rel_path, audio_expires_at, created_at)` | 仅限本机保留最近 30 天记录（定期清理过期项与超过 24 小时的可选音频）；作品删除时 `work_id` 置空保留记录；迁移备份（`premigrate`）、更新前备份（`preupdate`）、资料包与项目包一律剔除 |
| Bangumi 详情缓存 | `bangumi_details(kind, external_id, name, infobox_json, payload_json, fetched_at, PRIMARY KEY (kind, external_id))` | 缓存 Bangumi 角色与人物详情响应以提取别名、假名与罗马字，避免重复请求，不进入资料包与项目包 |

迁移的用例（`tests/library/schema-v16-migration.test.ts`，合成 v15 资料含手写词条、带 `heard` 词条与自动词条）：迁移前有 `manga.sqlite.premigrate-v15` 备份、迁移后新增列与四张表及索引齐全、`category` 与 `dictionary_aliases` 回填准确且手写优先不变、中断后再次启动完成、失败回滚到 v15、第二次启动幂等、v17 资料被拒绝打开。

**库结构增量（版本 16 → 17，A-133、A-134）。** 一次迁移完成，做法同上（迁移前备份 `manga.sqlite.premigrate-v16`、单事务、失败回滚、中断后重做、只认识 v16 的版本拒绝打开 v17 的资料）。

| 分组 | 新增或改动 | 说明 |
| --- | --- | --- |
| 提供者账户 | `provider_accounts(id PRIMARY KEY, provider_ref, label, credential_ref, created_at)` | 一个提供者插件（`provider_ref` = 插件 id / 提供者 id）下的一把密钥。密钥本身在凭据保险库里，表里只有引用；账户下所有连接引用同一个凭据，改一次全部生效；最后一个连接删除时账户与凭据一起删除 |
| 连接归属 | `provider_connections` 增 `account_id`、`provider_model`（可空），索引 `provider_connections_account`；旧连接的 `adapter_id` 回填为 `openai-http` | 从提供者加入的连接记下账户与它在提供者目录里的模型 id，地址与模型由提供者文件决定、不能改成别的；手动添加的连接两列为空、行为不变。用途新增 `speech`（语音合成）与 `search`（网页搜索） |
| 服务用量 | `service_usage(id PRIMARY KEY, connection_id, model_id, service, task, unit, quantity, cost_usd, status, error_code, run_id, created_at)`，索引 `service_usage_created` | 语音识别（秒）、语音合成（计费字数）、网页搜索（次）每次调用一行，按提供者文件的价格估算费用；不记识别的文字、朗读的文字与搜索词。只在本机，不进资料包与项目包 |

对话模型的回答另在 `agent_messages.payload_json` 里保存思考内容（`reasoning`）、服务自己的搜索（`serverToolCalls`，原样）、搜索进度与引用来源；它们是这条回答的一部分，随会话删除，不新增表。朗读的音频只在内存里，不写盘。

迁移的用例（`tests/library/schema-v17-migration.test.ts`，合成 v16 资料含手动添加的连接与它们的密钥）：迁移前有 `manga.sqlite.premigrate-v16` 备份、迁移后新增列、两张表与索引齐全、连接与密钥一条不少、中断后再次启动完成、第二次启动不再改动、新建资料与迁移结果结构一致、只认识 v16 的版本拒绝打开。

**库结构增量（版本 17 → 18，A-143）。** 一次迁移完成，迁移前按同样规则生成已剔除 `agent_requests` 与 `dictation_history` 的备份 `manga.sqlite.premigrate-v17`，单事务执行、中断可重做、失败回滚，拒绝打开 v19 及以上的资料：

| 分组 | 新增或改动 | 说明 |
| --- | --- | --- |
| 虚拟条目与逻辑单元坐标 | `anchors` 增 `work_id`、`unit_kind`、`unit_type`、`unit_number`、`unit_label`、`source_duration_ms`、`source_page_index`、`source_page_count`、`source_page_hash`；`bookmarks` 增前 8 列（不含 `source_page_hash`）；`screenshots` 增 `unit_kind`、`unit_type`、`unit_number`、`unit_label`、`source_duration_ms`、`source_page_index`、`source_page_count`、`source_page_hash`；`capture_events` 与 `rough_cut_clips` 各增 `work_id`、`unit_kind`、`unit_type`、`unit_number`、`unit_label`、`source_duration_ms`；五张表均建 `(work_id, unit_kind, unit_type, unit_number)` 索引 | 迁移在同一事务内按既有 `resources` / `resource_revisions` / `media_probes` 幂等回填（有话/卷序号时 `unit_kind='ordinal'`，单文件作品无序号时 `unit_kind='sole'`）；新建锚点、书签、截图、录音定位事件（及 `SegmentAnchor` JSON）与粗剪片段双写虚拟坐标。资料包与项目包（`PROJECT_PACKAGE_DATA_VERSION = 18`）兼容旧包导入并自动回填虚拟坐标 |
| 版本偏好与时间偏移 | `entry_preferences(entry_key TEXT PRIMARY KEY, preferred_work_id TEXT NOT NULL, updated_at TEXT NOT NULL)`；`version_time_offsets(from_key TEXT NOT NULL, to_key TEXT NOT NULL, offset_ms INTEGER NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (from_key, to_key))` | 记录虚拟条目（`bgm:<mediaKind>:<externalId>`、`work:<workId>`、`solo:<resourceId>`）的用户偏好版本，以及跨版本视频时间轴校准偏移（绝不做线性比例缩放） |
| 显式会话引用与两层范围迁移 | `agent_session_refs(id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES agent_sessions(id) ON DELETE CASCADE, kind TEXT NOT NULL, target_id TEXT NOT NULL, work_id TEXT, unit_kind TEXT, ordinal_type TEXT, ordinal_number REAL, ordinal_label TEXT, added_at TEXT NOT NULL)`，索引 `idx_agent_session_refs_session`；迁移清理 0 轮旧绑定会话（`kind IN ('resource','work','note')` 且无 `agent_runs`），将有历史轮次的旧绑定会话无损转为规范范围（`project` / `work` / `resource` / `shared`）并按原目标写入 `agent_session_refs` | 统一会话模型：项目上下文下所有标签归项目范围，项目外按隐式虚拟作品（经 `resolveWorkFamily` 聚合 Bangumi 同条目兄弟版本）或单文件/全局范围惰性建会话；`@` 引用以逻辑单元或对象身份持久化，随会话删除级联清理 |

迁移与虚拟解析用例（`tests/library/schema-v18-migration.test.ts`、`tests/library/virtual-entry-resolver.test.ts`）：验证 `premigrate-v17` 备份与敏感表脱敏、五张表坐标回填、0 轮绑定会话清理、非空旧会话无损转换与 `agent_session_refs` 种子、中断重试幂等、失败回滚、v19 拒绝打开、旧版资料包与项目包导入回填，以及同目录换字幕组、Bangumi 跨目录换版本、已删旧作保留在家族、单文件 `sole` 配对、视频时间偏移（不线性缩放）、漫画页哈希/比例投影、小说引文精确与前后文消歧、粗剪 `exact` 模式拒绝静默替换并返回重连候选。

**库结构增量（版本 18 → 19，A-152、A-157）。** 一次迁移完成，迁移前按同样规则生成已剔除 `agent_requests` 与 `dictation_history` 并执行 `VACUUM` 的备份 `manga.sqlite.premigrate-v18`，单事务执行、中断可重做、失败回滚，拒绝打开 v20 及以上的资料：

| 分组 | 新增或改动 | 说明 |
| --- | --- | --- |
| 对话三态归属迁移 | `packages/storage-drizzle/src/migrate-v19.ts`：把项目内旧的 `work`/`note`/`resource` 绑定会话（`project_id IS NOT NULL`）无损转为该项目对话（`kind = 'project'`, `target_id = project_id`）；清理项目外残留的 `kind = 'note'` 或所属项目已删除的会话并校正 `conversation.current.%` 指针 | 完整保留全部 `agent_runs`、`agent_messages`、`agent_tool_events`、`agent_proposals` 与 `conversation.choice.<sessionId>`；原目标标题幂等附注为 `（原：<原目标名>）` 并向 `agent_session_refs` 写入幂等引用（`ref_v19_<sessionId>`），此后 Agent 按项目范围读取；重复执行严格幂等（0 改动） |
| 只读对话引用与一键立项 | `agent_session_refs.kind` 新增 `conversation`；所有者命令 `conversation.promoteToProject` 与增强的 `conversation.move`；所有者命令 `notes.setWork` | 在项目对话中可通过 `conversation` 类型引用项目外作品对话的只读对话摘录（上限 4000 字符，绝不扩大项目写权限或提议权限）；`conversation.promoteToProject` 在单事务内新建项目、仅添加该作品或资源为 `manual` 材料、仅搬走该单条会话并设为新项目当前对话，同作品其余会话留在“最近”不受影响；`conversation.move` 将作品/资源对话移入项目时自动将其作品/资源加入项目材料并补全引用；`notes.setWork` 允许所有者显式调整无作品笔记的归属作品 |
| 项目无作品笔记待处理与资料包版本 | `ProjectService.get` 计算并返回 `pendingNotes`；`PROJECT_PACKAGE_DATA_VERSION = 19` | `pendingNotes` 列出项目材料中 `kind = 'note'` 且 `work_id IS NULL`、无资源归属及锚点引用的现存笔记；这些笔记留在“随手记”且保留项目材料引用，绝不自动转换为文稿，由用户在项目主页按条“关联作品…”或“转为文稿”。项目包与整库资料包兼容导入旧版本（如 v18）并拒绝更新数据版本的包 |

迁移与归属用例（`tests/library/schema-v19-migration.test.ts`、`tests/agent/ownership-and-promote.test.ts`）：验证 `premigrate-v18` 备份与敏感表脱敏、项目内 `work`/`note`/`resource` 会话无损并入项目并保留消息与提议、项目外残留 `note` 与已删项目会话规范化、中断重试幂等、失败回滚、与新建 v19 库结构一致、v20 拒绝打开、旧版 v18 项目包与资料包导入及 v20 包拒读，以及 `notes.setWork` 权限边界、`conversation.promoteToProject` 单会话隔离、`conversation.move` 自动加材料与 `conversation` 只读摘录边界。

**库结构增量（版本 19 → 20，A-154）。** 一次迁移完成，迁移前按同样规则生成已剔除 `agent_requests` 与 `dictation_history` 并执行 `VACUUM` 的备份 `manga.sqlite.premigrate-v19`，单事务执行、中断可重做、失败回滚，拒绝打开 v21 及以上的资料：

| 分组 | 新增或改动 | 说明 |
| --- | --- | --- |
| 截图与录音标签列 | `packages/storage-drizzle/src/migrate-v20.ts`：`screenshots` 与 `capture_sessions` 各自幂等新增 `tags_json TEXT NOT NULL DEFAULT '[]'` | 既有截图与录音行自动默认空标签数组 `'[]'`；截图保存（`screenshot.save`）可选写入初始标签并同时写入 PNG `iTXt` 元数据；`records.list`、`screenshot.list`、`capture.list` 与 `scope.records` 统一返回解析后的标签数组并支持按标签筛选与关键字搜索 |
| 最近使用标签与跨作品标签汇总 | `schema_meta['tags.recent']`（上限 100 条 MRU 列表）；所有者命令 `screenshot.tags`、`capture.tags`（随 `manga.voice` 门控）、`tags.recent`；`scope.records` 扩展 `filter.tag` 与响应 `availableTags` | 仅在新增标签时把新标签顶至 MRU 队列最前（移除标签不误提未改动标签），升级后首次读取合并既有笔记/截图/录音上的现存标签；`scope.records` 先在范围+关键词过滤结果上统计 `availableTags`（按 MRU 优先、其次频次排序），再应用 `filter.tag` 计算 `counts` 与条目，支撑项目主页右侧栏跨作品按标签汇总 |
| 资料包与项目包兼容 | `PROJECT_PACKAGE_DATA_VERSION = 20`；`LibraryPackageManifestSchema.captures` 新增可选 `tags_json` | 兼容导入缺失 `tags_json` 的旧版（v19 及以前）资料包并默认写 `'[]'`，v20 整库资料包完整保留录音标签；兼容导入旧版（如 v19）项目包并拒绝 v21+ 更高版本包 |

迁移与标签用例（`tests/library/schema-v20-migration.test.ts`、`tests/library/media-tags-and-filter.test.ts`、`tests/shell/dock-panel.test.tsx`）：验证 `premigrate-v19` 备份与敏感表脱敏、旧截图/录音默认 `'[]'` 与旧笔记标签自动出现在 `tags.recent`、中断重试幂等、失败回滚、与新建 v20 库结构一致、v21 拒绝打开、旧版 v19 资料包/项目包兼容导入与 v20 往返保真、MRU 排序与删标签不误提、项目主页跨作品标签筛选、所有者命令防 Agent 越权、Agent 截图标签读取防剧透与停用语音模块门控。

**库结构增量（版本 20 → 21，A-159）。** 一次迁移完成，迁移前按同样规则生成已剔除 `agent_requests` 与 `dictation_history` 并执行 `VACUUM` 的备份 `manga.sqlite.premigrate-v20`，单事务执行、中断可重做、失败回滚，拒绝打开 v22 及以上的资料：

| 分组 | 新增或改动 | 说明 |
| --- | --- | --- |
| 独立视频片段池 | `packages/storage-drizzle/src/migrate-v21.ts`：幂等创建 `video_clips` 表（16 列，含 `work_id`、`resource_id`、`resource_revision_id`、`in_ms`、`out_ms`、`title`、`note`、`tags_json`、v18 虚拟条目逻辑坐标列及 `CHECK (in_ms >= 0 AND out_ms > in_ms)`）与 3 个索引（`idx_video_clips_work_unit`、`idx_video_clips_resource_created`、`idx_video_clips_updated`） | 作品/资源级独立资产（与截图、录音一致），在动漫右侧停靠栏 `片段` 页签管理，并在引用该作品的所有项目与粗剪素材箱中自动共享；支持统一标签、MRU 最近标签、批量打标（`records.batchTags`）与 `@` 引用（`agent_session_refs.kind = 'clip'`） |
| 粗剪候选聚合与实时同步 | 所有者命令 `roughcut.candidates`（`manga.roughcut`）与 `roughcut.changed` / `clip.changed` 通知 | 聚合项目关联作品/资源的 7 类视频片段候选（独立片段、A–B 笔记、映射至视频时间线的录音转写段、同项目其他粗剪片段、点位笔记默认 10 s 窗、视频截图默认 10 s 窗、项目剧集），标记 `alreadyInCut`，从粗剪右侧栏一键加入后实时刷新主区粗剪 |
| 资料包与项目包兼容 | `PRODUCT_SCHEMA_VERSION = 21`、`BUILD_SCHEMA_VERSION = 21`、`PROJECT_PACKAGE_DATA_VERSION = 21`；`LibraryPackageManifestSchema` 新增可选 `videoClips` 数组与 `PACKAGE_ROW_KINDS` 增 `"clip"` | 整库资料包导出/校验/导入 `videoClips`（支持 `skip`/`replace`/`duplicate` 冲突策略与 ID 重映射），兼容导入缺失 `videoClips` 的 v20 及更早资料包；项目包为引用的 `clip` 写入可读快照并兼容导入 v20 及更早项目包、拒绝 v22+ 包 |

迁移与片段用例（`tests/library/schema-v21-migration.test.ts`、`tests/library/video-clips.test.ts`、`tests/creative/roughcut-candidates.test.ts`、`tests/shell/clips-and-roughcut-dock.test.tsx`）：验证 `premigrate-v20` 备份与敏感表脱敏、表/索引/时间约束、中断续跑与失败回滚、新旧库结构一致、v22 拒绝打开、v20 资料包/项目包向后兼容与 v21 往返、`clip.*` 权限与防剧透 `outMs` + 标签探测防线、`manga.video` 模块停用门控、7 源候选聚合及 `roughcut.changed` 实时刷新。

创作对象的规范载荷初期可以保存在 content_object 的版本化 JSON 中，附件另存文件；文本块和检索关系建立派生投影。以后迁移为规范化子表时，保持公共对象和导出格式兼容。

reference 是权威关系表，载荷仅保存关联 ID。对象修订和关系变化在统一事务内提交。列表查询只读取摘要，不加载所有大载荷。

### 11.2 文件分区

- `data`：数据库与配置元数据。
- `works`：作品内容文件夹（A-79，A-88）：关联了条目的资源在 `<媒介>/<条目名>/`，没有关联条目的在 `未分类/<资源文件名>/`，子文件夹是 `{截图,录音,粗剪,导出,笔记}`；用户为作品产出的文件与笔记的 Markdown 文件都在这里，数据库的 `work_files` 记录其中的内容；不得与资源库路径重叠。
- `resources`：应用管理的资源库路径（`managed`）所在，存放粘贴的文本和恢复的媒体。
- `attachments`：用户附图、原始引用快照与其他不可随意丢弃的附件（用户录音已移到 `works`）。网络同步的资料与封面原图存数据库（A-51），不在此分区。
- `cache`：缩略图、可重建 OCR/解析缓存和临时预览。
- `jobs`：尚未完成的导出临时文件与检查点。
- `backups`：用户触发或策略生成的备份。
- `models`（`<应用数据根>\models\`）：按需下载或本地导入的离线语音识别模型（`asr/<modelId>/`、已装登记 `installed.json` 与校验通过前隔离的下载暂存 `.staging/`），绝不打入安装包；用户可在“设置 › 语音转录”随时删除释放空间。
- `dictation-audio`（`<应用数据根>\dictation-audio\`）：仅当用户显式开启“保留最近 24 小时的听写音频”时存放 16 kHz 单声道 WAV 供重新识别，超过 24 小时或删除对应听写记录时立即清理。

这些是逻辑分区，不要求固定在同一物理目录。用户可配置资源（小说/漫画/视频）、工程（笔记/剪辑等）、数据库与配置、附件/录音、下载/暂存、缓存/索引、日志/崩溃报告、备份、导出与运行时下载资产的根位置。默认分两个根与一个下载位置（A-118）：应用自己的数据（`data`、`cache`、`logs`、`backups`、`runtime`，含 Electron 的 userData/sessionData 与崩溃转储）在 `%LOCALAPPDATA%\manga`（开发版 `manga-dev`）；用户的文件（`works`、`projects`、`attachments`、`resources`、`exports`）在系统登记的“文档”下的 `manga`（开发版 `manga-dev`）；下载在系统登记的“下载”下的 `manga`（开发版 `manga-dev`），这个目录在第一次真的把东西存到那里时才建立，启动不在“下载”里建任何目录；下载过程中的暂存在应用数据的 `cacheacquisition`。所有路径统一用小写的 `manga`，已有的大写 `MANGA` 目录在启动时自动改名为小写。启动指针在 `<应用数据根>\launcher\pointer.json`，记着根、通道、修订与分区覆盖。测试通道没有默认位置，必须给出独立的临时根。安装目录只放程序文件（按用户安装时默认 `%LOCALAPPDATA%\Programs\manga`，A-119）。

以前的版本把整个 Profile 放在 `<文档>\manga\<通道>`。新版本第一次启动时（没有新指针、有旧 Profile）只把应用数据复制到新位置、核对文件数与大小后写新指针；用户文件的分区记成指向原处的覆盖，不搬；旧根写下 `RELOCATED.json` 与数据库里的 `relocatedRoot`，旧版本按旧指针打开时跟着标记到新位置。复制失败或空间不够时这次照常用旧位置、不写新指针，下次再试；中途结束后，下次先清掉复制了一半的分区再来。旧位置的应用数据只在用户于设置里点“清理旧位置”后删除。

位置配置记录配置修订、发布通道、逻辑分区、目录句柄和实际解析位置；默认根与分区覆盖均在设置可见、可改。系统 Documents 可能重定向或不可用，不能猜测用户目录或静默改写到另一个位置；不可写时提供选目录/重试入口。凭据用系统保护机制加密，应用拥有的密文载荷随所配置 Profile 存放，开发/正式使用独立命名空间；不承诺迁移平台密钥本身。

改变托管位置是可恢复迁移：暂停相关写入、生成计划和检查点、验证复制后的指纹/一致性，再切换位置配置；失败保留旧数据和回退入口，不自动删除旧文件。仅索引的外部原件不会因改变默认根而移动。资源 ID、引用、任务与修订保持不变，路径变化不能创建重复资源。

启动定位在 Electron 初始化前确定所有写入目录，涵盖 userData/sessionData、缓存、日志和崩溃转储（`resolveLaunchLayout`）。可用 `MANGA_PROFILE_ROOT` 与 `MANGA_POINTER_FILE` 定位 Profile，`LOCALAPPDATA`、`MANGA_DOCUMENTS_DIR`、`MANGA_DOWNLOADS_DIR` 替换系统位置（测试与门禁用临时目录）；启动指针的位置在设置里展示，不暗中固定一个不可配置的业务副本。附件清理继续按引用、任务状态与用户保留策略执行。

轻量打开（`--manga-light`，A-128）不读取也不写入上述资料库分区与启动指针，全部运行时与缓存固定在 `<应用数据根>\light\`（`runtime`、`positions.json`、`window.json`、`cache`、`logs`），详见[数据与安全](../dev-rules/data-and-security.md#light-open-isolation)。

## 12. 资料包、备份与迁移

### 12.1 可移植资料包

`.manga-bundle` 是带 manifest 的容器，初始版本为 `bundleVersion: 1`，可表示选择内容或完整项目。逻辑内容为：

```text
manifest.json                 包版本、kind、根对象、模块格式与文件校验清单
objects/                      创作对象封装与必要历史/固定快照
references.json               正反关系所需的引用记录
sources.json                  资源身份、修订、锚点与文件指纹
representations/              被引用的解析表示元数据与必要位置映射
scopes.json                   对象归属所需的最小范围描述
provenance/                   必要转写原文、采集位置与派生结果的来源关系
progress.json                 用户选择导出的进度
attachments/                  必要附件与用户选择附带的媒体
project.json                  kind=project 时的项目和材料集合
```

导出闭包包含维持根对象引用所需的目标身份、锚点、定位元数据、快照及必要派生依据。对语音笔记，按输出对象/修订关系纳入转写原文和来源时间；是否附带原始音频由用户选择，未附带时保留明确状态。跨项目对象至少携带所需范围描述；是否展开为完整目标内容由导出选择决定，不自动打包整个关联项目。未包含的实时目标以可识别的引用描述保留。可以不附带大型媒体，但必须保留缺失媒体的描述与重新定位依据。固定快照和用户生成附件默认纳入闭包。

- 包内只使用安全相对路径和内容清单，不把绝对路径当作跨设备定位依据。
- 普通资料包不包含凭据和完整会话私密历史；是否附带材料和录音由导出范围决定。
- 导入先校验格式、大小、路径和指纹，再暂存与预览，最后事务性提交元数据。
- 相同 ID、相同内容可以合并；相同 ID、不同修订不能静默覆盖，需保留分支或重新映射并同步修改所有引用。
- 未知模块对象按原封装保留，可以查看预览和再次导出。

### 12.2 备份与恢复

备份保存一致数据库快照、模块配置和被引用的用户附件。Agent 调用记录（`agent_requests`）与本机听写记录（`dictation_history`）只存本机，在升级前备份（`premigrate`）与更新前备份（`preupdate`）中清除并执行 `VACUUM`，且不进资料包与项目包（学词建议 `dictionary_suggestions` 与 Bangumi 详情缓存 `bangumi_details` 同样不进资料包与项目包）。外部媒体可以单独备份或保留位置描述，界面明确覆盖范围。凭据由系统凭据存储管理，恢复后按需重新绑定。

恢复在隔离暂存位置检查，成功后再切换；失败时保留现有工作数据。完整恢复与“把资料包导入当前库”是两种不同操作。

### 12.3 数据迁移

全局数据库结构版本、模块 schemaVersion、文本规范化版本和索引版本分别维护。每次升级声明输入/输出版本和验证规则，升级前生成备份；迁移失败不会将半成品视为成功。

存在 `config` 表里的 JSON 偏好加字段时不升版本号，旧记录靠新字段的默认值照常读。反过来，较早的版本也要读得了较新版本写的记录（更新失败后回到上一版，或换回较早的开发版）：外壳偏好 `shell.layout` 读不通时，丢掉不认识的字段，某一部分里读不了的值（以后加的主题、图标等）换成该字段的默认值或从列表里去掉，仍读不了的部分整块用默认值，其余照常保留，而不是整份回到默认值（`readShellPreference`）；写入仍按严格校验。版本号不同的记录不这样拼凑。

重构可以替换代码与内部存储，但需要通过样本包验证 ID、引用、进度和用户内容的保留。无法自动迁移的内容进入明确的只读恢复流程。

## 13. 导航与失效引用

内部导航使用 `openReference(referenceId)` 或目标句柄，由宿主查找对应模块并打开。外部深链接只携带经过校验的逻辑 ID，经路由重新校验资源与范围，不能包含可执行命令或获得任意磁盘访问权。

独立应用通过相同目标协议与资料包恢复引用；具体 URL scheme 属于宿主，不写入领域对象作为唯一身份。

失效引用应保留标题、类型、原始摘录或缩略图、失效原因和修复入口。源对象被放入回收站时可以恢复；永久删除前需展示受影响引用，删除后维持可识别的失效记录。

## 14. 关键数据用例

- 同一本书改变字号后，从笔记跳回同一句文本。
- CBZ 内页面顺序变化后，旧引用维持旧修订，修复时按页面身份核对。
- 录音跨暂停、两倍速与跳转，生成分别对应正确来源的片段引用。
- 同一笔记在两个白板出现，修改源文更新两个视图，移动一张卡片不改变另一张的位置。
- 导出包含循环关系的对象集合，在未知模块环境导入后仍可完整再次导出。
- 替换嵌入模型后重建索引，原始正文、笔记和锚点保持可用。

这些用例的验收门槛由[交付与验收文档](../delivery/roadmap-and-acceptance.md)定义，实际执行状态由[执行台账](../delivery/status.md)链接证据。
